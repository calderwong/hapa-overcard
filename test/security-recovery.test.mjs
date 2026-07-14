import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { FileOvercardRepository, startOvercardServer } from '../dist/host/index.js';
import { OvercardQueuedCommandError, OvercardSyncAdapter } from '../dist/react/index.js';

const at = '2026-07-11T19:00:00.000Z';
const command = (id, value) => ({ schema: 'hapa.overcard-ui-command.v1', id, type: 'state.upsert', at, payload: { record: { kind: 'security-proof', id, value } } });

test('unsafe payloads fail before transport or offline queue and preserve source state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'overcard-security-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = { eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') };
  const repository = await FileOvercardRepository.open(paths); const running = await startOvercardServer({ repository, token: 'fixture-token' });
  const adapter = new OvercardSyncAdapter({ baseUrl: running.url, token: 'fixture-token', actor: 'security-test' }); await adapter.load(); await running.close();
  for (const value of [{ rawMemory: 'synthetic-private-fixture' }, { apiKey: 'synthetic-key' }, { nested: { accessToken: 'synthetic-token' } }]) {
    await assert.rejects(adapter.commit(command(`unsafe-${Object.keys(value)[0]}`, value)), /Unsafe Overcard command/);
  }
  assert.deepEqual(adapter.pendingCommands(), []); assert.equal(repository.revision, 0); assert.deepEqual(repository.snapshot().records, {});
});

test('degraded safe writes remain explicitly pending and retry into one auditable event', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'overcard-recovery-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = { eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') };
  let repository = await FileOvercardRepository.open(paths); let running = await startOvercardServer({ repository, token: 'fixture-token' });
  const port = Number(new URL(running.url).port); const adapter = new OvercardSyncAdapter({ baseUrl: running.url, token: 'fixture-token', actor: 'security-test' }); await adapter.load(); await running.close();
  await assert.rejects(adapter.commit(command('safe-offline', { label: 'Synthetic safe context', secretRef: 'keychain://fixture/not-a-value' })), (error) => error instanceof OvercardQueuedCommandError);
  const pending = adapter.pendingCommands(); assert.equal(pending.length, 1); assert.equal(pending[0].status, 'queued'); assert.match(pending[0].error, /explicit retry or discard/);
  repository = await FileOvercardRepository.open(paths); running = await startOvercardServer({ repository, token: 'fixture-token', port });
  await adapter.retryPending(pending[0].queueId, { rebase: true }); assert.deepEqual(adapter.pendingCommands(), []); assert.equal(repository.revision, 1);
  const events = (await readFile(paths.eventLogPath, 'utf8')).trim().split('\n').map(JSON.parse); assert.equal(events.length, 1); assert.equal(events[0].actor, 'security-test'); assert.equal(events[0].provenance.traceId, 'safe-offline'); assert.equal(events[0].payload.record.value.secretRef, 'keychain://fixture/not-a-value');
  await running.close();
});

test('canonical JSON fixtures contain references and synthetic labels, not credential or private-memory values', async () => {
  const fixture = await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8');
  assert.doesNotMatch(fixture, /"(?:password|passphrase|apiKey|accessToken|refreshToken|rawMemory|memoryContent)"\s*:/i);
  const parsed = JSON.parse(fixture); assert.ok(parsed.binding.secretRefs.every((value) => /^(?:keychain|hapa-secret|hapa-keys):/i.test(value)));
  assert.equal(JSON.stringify(parsed).includes('BEGIN PRIVATE KEY'), false);
});
