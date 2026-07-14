import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import {
  FileOvercardRepository,
  OvercardHttpClient,
  OvercardHttpError,
  startOvercardServer,
} from '../dist/host/index.js';

test('two HTTP clients share one revisioned, subscribed, idempotent state host', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-host-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let id = 0;
  let tick = 0;
  const repository = await FileOvercardRepository.open({
    eventLogPath: join(directory, 'events.ndjson'),
    snapshotPath: join(directory, 'snapshot.json'),
    compactEvery: 2,
    idFactory: () => `event-${++id}`,
    clock: () => new Date(Date.UTC(2026, 6, 11, 5, 0, tick++)).toISOString(),
  });
  const running = await startOvercardServer({ repository, token: 'local-test-token', nodeId: 'test-node' });
  t.after(() => running.close());
  const first = new OvercardHttpClient({ baseUrl: running.url, token: 'local-test-token' });
  const second = new OvercardHttpClient({ baseUrl: running.url, token: 'local-test-token' });

  const health = await first.health();
  assert.equal(health.running, true);
  assert.equal(health.trusted, false);
  assert.equal(health.authorized, false);

  let stop = () => {};
  const received = new Promise((resolve, reject) => {
    stop = second.subscribe(resolve, { afterRevision: 0, onError: reject });
  });
  const command = {
    type: 'state.upsert',
    idempotencyKey: 'red-avatar-001',
    expectedRevision: 0,
    actor: 'calder',
    record: {
      kind: 'entity-ref',
      id: 'red',
      summary: 'Red avatar reference',
      value: { sourceSystem: 'hapa-avatar-builder', entityId: 'red', secretRef: 'keychain://red/provider' },
    },
  };
  const committed = await first.command(command);
  const streamed = await received;
  stop();
  assert.equal(streamed.hash, committed.hash);
  assert.equal(committed.revision, 1);

  const duplicate = await second.command(command);
  assert.equal(duplicate.hash, committed.hash);
  assert.equal((await first.snapshot()).revision, 1);

  await assert.rejects(
    second.command({ ...command, idempotencyKey: 'stale-write', expectedRevision: 0 }),
    (error) => error instanceof OvercardHttpError && error.status === 409,
  );
  await assert.rejects(
    second.command({
      ...command,
      idempotencyKey: 'unsafe-write',
      expectedRevision: 1,
      record: { kind: 'avatar', id: 'unsafe', value: { rawMemory: 'private memory contents' } },
    }),
    (error) => error instanceof OvercardHttpError && error.status === 422,
  );

  const secondEvent = await second.command({
    type: 'state.upsert',
    idempotencyKey: 'hell-week-process-001',
    expectedRevision: 1,
    actor: 'calder',
    record: {
      kind: 'process-ref',
      id: 'hell-week',
      value: { sourceSystem: 'hapa-dev-proto', entityId: 'hell-week' },
    },
  });
  assert.equal(secondEvent.revision, 2);
  const snapshot = await first.snapshot();
  assert.equal(snapshot.revision, 2);
  assert.equal(Object.keys(snapshot.records).length, 2);
  assert.equal(snapshot.lastHash, secondEvent.hash);

  const rebuilt = await FileOvercardRepository.open({
    eventLogPath: join(directory, 'events.ndjson'),
    snapshotPath: join(directory, 'snapshot.json'),
  });
  assert.equal(rebuilt.revision, 2);
  assert.equal(rebuilt.lastHash, snapshot.lastHash);
  assert.deepEqual(rebuilt.snapshot().records, snapshot.records);
  assert.equal(rebuilt.eventsAfter(0).length, 2);
});

test('event hash-chain and compact snapshot tampering are rejected', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-tamper-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const eventLogPath = join(directory, 'events.ndjson');
  const snapshotPath = join(directory, 'snapshot.json');
  const repository = await FileOvercardRepository.open({ eventLogPath, snapshotPath, compactEvery: 1 });
  await repository.execute({
    type: 'state.upsert', idempotencyKey: 'one', expectedRevision: 0, actor: 'test',
    record: { kind: 'card', id: 'one', value: { label: 'One' } },
  });

  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  snapshot.records['card:one'].value.label = 'Tampered';
  await writeFile(snapshotPath, JSON.stringify(snapshot));
  await assert.rejects(
    FileOvercardRepository.open({ eventLogPath, snapshotPath }),
    /Snapshot hash mismatch/,
  );
});

test('denied browser origins and non-JSON command posts cannot mutate the host', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-origin-denial-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') });
  const allowedOrigin = 'http://127.0.0.1:5173';
  const running = await startOvercardServer({ repository, allowedOrigins: [allowedOrigin] });
  t.after(() => running.close());
  const command = JSON.stringify({
    type: 'state.upsert', idempotencyKey: 'blind-browser-write', expectedRevision: 0, actor: 'hostile-page',
    record: { kind: 'card', id: 'blocked', value: { label: 'Must not commit' } },
  });

  const denied = await fetch(`${running.url}/commands`, {
    method: 'POST', headers: { origin: 'http://127.0.0.1:59999', 'content-type': 'text/plain' }, body: command,
  });
  assert.equal(denied.status, 403);
  assert.equal(repository.revision, 0);

  const wrongType = await fetch(`${running.url}/commands`, {
    method: 'POST', headers: { origin: allowedOrigin, 'content-type': 'text/plain' }, body: command,
  });
  assert.equal(wrongType.status, 415);
  assert.equal(wrongType.headers.get('access-control-allow-origin'), allowedOrigin);
  assert.equal(repository.revision, 0);
});

test('host close is bounded while an idle SSE subscriber is connected', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-sse-close-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') });
  const running = await startOvercardServer({ repository });
  const response = await fetch(`${running.url}/events?afterRevision=0`);
  assert.equal(response.status, 200);
  await Promise.race([
    running.close(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Host close remained blocked by an SSE subscriber.')), 500)),
  ]);
  await response.body?.cancel().catch(() => undefined);
  await running.close();
});

test('late subscribers replay every revision after a gap in order', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-replay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') });
  const running = await startOvercardServer({ repository });
  t.after(() => running.close());
  const client = new OvercardHttpClient({ baseUrl: running.url });
  await client.command({ type: 'state.upsert', idempotencyKey: 'gap-one', expectedRevision: 0, actor: 'test', record: { kind: 'card', id: 'one', value: { label: 'One' } } });
  await client.command({ type: 'state.upsert', idempotencyKey: 'gap-two', expectedRevision: 1, actor: 'test', record: { kind: 'card', id: 'two', value: { label: 'Two' } } });
  const revisions = [];
  await new Promise((resolve, reject) => {
    const stop = client.subscribe((event) => {
      revisions.push(event.revision);
      if (revisions.length === 2) { stop(); resolve(); }
    }, { afterRevision: 0, onError: reject });
  });
  assert.deepEqual(revisions, [1, 2]);
});
