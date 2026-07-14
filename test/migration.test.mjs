import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { planLegacyMigration } from '../dist/core/index.js';
import { FileOvercardRepository, runFileMigration } from '../dist/host/index.js';

const adapter = {
  id: 'legacy-hand', version: 1, sourceSchemas: ['legacy.hand.v1'],
  inspect: (source) => ({ supported: Array.isArray(source.value.items), ...(source.value.lossy ? { reviewReason: 'lossy_record' } : {}) }),
  convert: (source) => [{ kind: 'collection', id: source.value.id, value: { schema: 'hapa.collection.v1', id: source.value.id, members: source.value.items } }],
};
const checksum = async (value) => JSON.stringify(value, Object.keys(value ?? {}).sort());

test('planner is deterministic and turns conflicts or lossy records into review', async () => {
  const source = { id: 'hand', location: 'memory', schema: 'legacy.hand.v1', value: { id: 'personal', items: ['red'] } };
  const first = await planLegacyMigration({ migrationId: 'm1', version: 1, sources: [source], adapters: [adapter], checksum });
  const second = await planLegacyMigration({ migrationId: 'm1', version: 1, sources: [source], adapters: [adapter], checksum });
  assert.deepEqual(first, second);
  assert.equal(first.writes.length, 1);
  const conflict = await planLegacyMigration({ migrationId: 'm1', version: 1, sources: [source], adapters: [adapter], checksum, existing: { 'collection:personal': { kind: 'collection', id: 'personal', value: { different: true } } } });
  assert.equal(conflict.writes.length, 0);
  assert.equal(conflict.review[0].reason, 'target_conflict');
  const lossy = await planLegacyMigration({ migrationId: 'm1', version: 1, sources: [{ ...source, value: { ...source.value, lossy: true } }], adapters: [adapter], checksum });
  assert.equal(lossy.review[0].reason, 'lossy_record');
});

test('file migration backs up, checksums, commits once, and returns immutable receipt on rerun', async () => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-migration-'));
  const sourcePath = join(root, 'hand.json');
  await writeFile(sourcePath, JSON.stringify({ schema: 'legacy.hand.v1', id: 'personal', items: ['red'] }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(root, 'events.ndjson'), snapshotPath: join(root, 'snapshot.json') });
  const options = { migrationId: 'devproto-hand', version: 1, sources: [{ id: 'hand', path: sourcePath }], adapters: [adapter], repository, evidenceDirectory: join(root, 'evidence'), actor: 'test', clock: () => '2026-07-10T00:00:00.000Z' };
  const first = await runFileMigration(options);
  assert.equal(first.status, 'applied');
  assert.equal(first.applied.length, 1);
  assert.equal(repository.revision, 1);
  assert.equal(first.rollback.retainUntilReleaseAcceptance, true);
  assert.equal(await readFile(first.backups[0].backupPath, 'utf8'), await readFile(sourcePath, 'utf8'));
  const second = await runFileMigration(options);
  assert.deepEqual(second, first);
  assert.equal(repository.revision, 1);
});

test('review-required file plan preserves backups and writes nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-migration-review-'));
  const sourcePath = join(root, 'hand.json');
  await writeFile(sourcePath, JSON.stringify({ schema: 'legacy.hand.v1', id: 'personal', items: [], lossy: true }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(root, 'events.ndjson'), snapshotPath: join(root, 'snapshot.json') });
  const receipt = await runFileMigration({ migrationId: 'review', version: 1, sources: [{ id: 'hand', path: sourcePath }], adapters: [adapter], repository, evidenceDirectory: join(root, 'evidence'), actor: 'test' });
  assert.equal(receipt.status, 'review_required');
  assert.equal(repository.revision, 0);
  assert.equal(receipt.plan.review[0].reason, 'lossy_record');
  assert.ok(receipt.backups[0].checksum);
});
