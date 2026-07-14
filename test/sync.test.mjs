import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { FileOvercardRepository, startOvercardServer } from '../dist/host/index.js';
import {
  OvercardConflictError,
  OvercardQueuedCommandError,
  OvercardSyncAdapter,
  OvercardUnavailableError,
} from '../dist/react/index.js';
import { createTestEntity } from '../dist/testing/index.js';

function uiCommand(id, entity) {
  return {
    schema: 'hapa.overcard-ui-command.v1',
    id,
    type: 'state.upsert',
    at: '2026-07-11T11:00:00.000Z',
    payload: {
      record: {
        kind: 'entity-ref',
        id: entity.entityId,
        value: entity,
        summary: entity.label,
      },
    },
  };
}

test('two app adapters sync live, replay, conflict visibly, and never imply offline commit', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-sync-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({
    eventLogPath: join(directory, 'events.ndjson'),
    snapshotPath: join(directory, 'snapshot.json'),
  });
  const running = await startOvercardServer({ repository, token: 'sync-token' });
  const options = { baseUrl: running.url, token: 'sync-token', actor: 'sync-test', reconnect: { initialMs: 50, maxMs: 100 } };
  const first = new OvercardSyncAdapter(options);
  const second = new OvercardSyncAdapter(options);
  assert.equal((await first.load()).revision, 0);
  assert.equal((await second.load()).revision, 0);

  const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
  let resolveRed;
  const redPatch = new Promise((resolve) => { resolveRed = resolve; });
  const stopSecond = second.subscribe((patch) => {
    if (patch.catalog?.red) resolveRed(patch);
  });
  const firstPatch = await first.commit(uiCommand('put-red', red));
  assert.equal(firstPatch.catalog.red.label, 'Red');
  const livePatch = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for live sync.')), 1000);
    redPatch.then((patch) => { clearTimeout(timer); resolve(patch); }, reject);
  });
  assert.equal(livePatch.catalog.red.label, 'Red');
  assert.equal(livePatch.sync.lastEventRevision, 1);

  const third = new OvercardSyncAdapter(options);
  const fourth = new OvercardSyncAdapter(options);
  await third.load();
  await fourth.load();
  const blue = createTestEntity({ entityType: 'avatar', entityId: 'blue', label: 'Blue' });
  await third.commit(uiCommand('put-blue', blue));
  const green = createTestEntity({ entityType: 'avatar', entityId: 'green', label: 'Green' });
  await assert.rejects(
    fourth.commit(uiCommand('put-green-stale', green)),
    (error) => error instanceof OvercardConflictError && error.expectedRevision === 1 && error.actualRevision === 2,
  );
  assert.equal(fourth.pendingCommands()[0].status, 'conflict');
  assert.equal(fourth.pendingCommands()[0].recordKey, 'entity-ref:green');
  const rebased = await fourth.retryPending('pending:put-green-stale', { rebase: true });
  assert.equal(rebased.catalog.green.label, 'Green');
  assert.deepEqual(fourth.pendingCommands(), []);

  stopSecond();
  await running.close();
  const offline = createTestEntity({ entityType: 'avatar', entityId: 'offline', label: 'Offline' });
  await assert.rejects(
    first.commit(uiCommand('put-offline', offline)),
    (error) => error instanceof OvercardQueuedCommandError && error.queueId === 'pending:put-offline',
  );
  const pending = first.pendingCommands();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, 'queued');
  assert.equal(pending[0].error.includes('explicit retry or discard'), true);
  assert.equal(pending[0].recordKey, 'entity-ref:offline');
  assert.equal(first.discardPending(pending[0].queueId), true);
});

test('reject queue policy never implies a shared mutation while the host is unavailable', async () => {
  const adapter = new OvercardSyncAdapter({ baseUrl: 'http://127.0.0.1:1', actor: 'offline-test', queuePolicy: 'reject' });
  const entity = createTestEntity({ entityType: 'avatar', entityId: 'offline-reject', label: 'Offline Reject' });
  await assert.rejects(adapter.commit(uiCommand('reject-offline', entity)), (error) => error instanceof OvercardUnavailableError);
  assert.deepEqual(adapter.pendingCommands(), []);
});

test('an idle stream reports online after host restart without waiting for a new event', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-idle-reconnect-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({
    eventLogPath: join(directory, 'events.ndjson'),
    snapshotPath: join(directory, 'snapshot.json'),
  });
  const port = await availablePort();
  const firstHost = await startOvercardServer({ repository, port });
  const adapter = new OvercardSyncAdapter({ baseUrl: firstHost.url, actor: 'idle-reconnect', reconnect: { initialMs: 50, maxMs: 50 } });
  await adapter.load();

  let sawReconnect = false;
  let resolveOnline;
  const onlineAgain = new Promise((resolve) => { resolveOnline = resolve; });
  const stop = adapter.subscribe((patch) => {
    if (patch.sync?.connection === 'reconnecting') sawReconnect = true;
    if (sawReconnect && patch.sync?.connection === 'online') resolveOnline(patch);
  });
  await firstHost.close();
  await waitFor(() => sawReconnect, 1_000);
  const secondHost = await startOvercardServer({ repository, port });
  t.after(() => secondHost.close());
  const patch = await Promise.race([
    onlineAgain,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Idle adapter never returned online after host restart.')), 1_500)),
  ]);
  assert.equal(patch.status, 'ready');
  assert.equal(patch.sync.connection, 'online');
  assert.equal(patch.sync.lastEventRevision, 0);
  stop();
});

test('repeated gap failures abort the prior stream before reconnecting', async (t) => {
  let snapshotCalls = 0;
  let activeStreams = 0;
  let maxActiveStreams = 0;
  let streamCount = 0;
  const server = createServer((request, response) => {
    if (request.url === '/snapshot') {
      snapshotCalls += 1;
      if (snapshotCalls > 1) return response.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"snapshot_unavailable"}');
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        schema: 'hapa.overcard-host-snapshot.v1', revision: 0, lastHash: 'GENESIS', generatedAt: '2026-07-11T00:00:00.000Z', records: {}, snapshotHash: 'test',
      }));
    }
    if (request.url?.startsWith('/events')) {
      streamCount += 1;
      activeStreams += 1;
      maxActiveStreams = Math.max(maxActiveStreams, activeStreams);
      let cleaned = false;
      const cleanup = () => { if (!cleaned) { cleaned = true; activeStreams -= 1; } };
      request.once('close', cleanup);
      response.once('close', cleanup);
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write(`event: overcard\ndata: ${JSON.stringify({ revision: 2 })}\n\n`);
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const adapter = new OvercardSyncAdapter({ baseUrl: `http://127.0.0.1:${server.address().port}`, actor: 'gap-reconnect', reconnect: { initialMs: 50, maxMs: 50 } });
  await adapter.load();
  const stop = adapter.subscribe(() => undefined);
  await waitFor(() => streamCount >= 3, 1_500);
  assert.equal(maxActiveStreams, 1);
  stop();
});

async function availablePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for reconnect state.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
