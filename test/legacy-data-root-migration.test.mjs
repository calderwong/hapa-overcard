import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  FileOvercardRepository,
  legacyOvercardDataMigrationReceiptPath,
  migrateLegacyOvercardDataRoot,
  overcardDiscoveryPath,
} from '../dist/host/index.js';

test('legacy data-root migration copies without deleting, records a receipt, and reruns idempotently', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-legacy-migration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacyDataRoot = join(root, 'legacy');
  const dataRoot = join(root, 'canonical');
  await seedLegacy(legacyDataRoot);
  const sourceEvents = await readFile(join(legacyDataRoot, 'overcard-events.ndjson'), 'utf8');

  const first = await migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot, clock: () => '2026-07-11T20:00:00.000Z' });
  assert.equal(first.status, 'migrated');
  assert.deepEqual(first.copied.sort(), ['overcard-events.ndjson', 'overcard-snapshot.json']);
  assert.equal(await readFile(join(legacyDataRoot, 'overcard-events.ndjson'), 'utf8'), sourceEvents);
  assert.equal(await readFile(join(dataRoot, 'overcard-events.ndjson'), 'utf8'), sourceEvents);
  assert.equal(JSON.parse(await readFile(first.receiptPath, 'utf8')).schema, 'hapa.overcard-legacy-data-root-migration-receipt.v1');

  const second = await migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot });
  assert.equal(second.status, 'already-migrated');
  assert.deepEqual(second.copied, []);
});

test('legacy migration never overwrites an occupied canonical root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-legacy-occupied-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacyDataRoot = join(root, 'legacy');
  const dataRoot = join(root, 'canonical');
  await seedLegacy(legacyDataRoot);
  await mkdir(dataRoot, { recursive: true });
  await writeFile(join(dataRoot, 'overcard-events.ndjson'), 'canonical-data-must-survive\n');

  const result = await migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot });
  assert.equal(result.status, 'target-in-use');
  assert.match(result.reason, /different data/);
  assert.equal(await readFile(join(dataRoot, 'overcard-events.ndjson'), 'utf8'), 'canonical-data-must-survive\n');
  assert.ok((await readFile(join(legacyDataRoot, 'overcard-events.ndjson'), 'utf8')).length > 0);
});

test('completed migration receipts fail closed when a target is missing or tampered', async (t) => {
  for (const failure of ['missing', 'tampered']) {
    const root = await mkdtemp(join(tmpdir(), `overcard-legacy-${failure}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const legacyDataRoot = join(root, 'legacy');
    const dataRoot = join(root, 'canonical');
    await seedLegacy(legacyDataRoot);
    await migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot });
    if (failure === 'missing') await rm(join(dataRoot, 'overcard-events.ndjson'));
    else await writeFile(join(dataRoot, 'overcard-events.ndjson'), 'tampered\n');
    await assert.rejects(
      migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot }),
      failure === 'missing' ? /target is missing or unreadable/ : /no longer contains the migrated source prefix/,
    );
  }
});

test('stale discovery does not block migration, while a live owner fails closed', async (t) => {
  for (const [pid, expected] of [[999_999_999, 'migrated'], [process.pid, 'target-in-use']]) {
    const root = await mkdtemp(join(tmpdir(), `overcard-legacy-discovery-${expected}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const legacyDataRoot = join(root, 'legacy');
    const dataRoot = join(root, 'canonical');
    await seedLegacy(legacyDataRoot);
    await mkdir(dataRoot, { recursive: true });
    await writeFile(overcardDiscoveryPath(dataRoot), JSON.stringify({
      schema: 'hapa.overcard-host-discovery.v1', baseUrl: 'http://127.0.0.1:1', nodeId: 'discovery-test',
      packageVersion: '0.1.1', protocol: 'hapa.overcard.v1', ownerInstanceId: `owner-${pid}`, pid,
      updatedAt: '2026-07-11T20:00:00.000Z',
    }));
    const result = await migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot });
    assert.equal(result.status, expected);
  }
});

test('missing legacy roots are reported without creating durable state', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-legacy-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await migrateLegacyOvercardDataRoot({ legacyDataRoot: join(root, 'missing'), dataRoot: join(root, 'canonical') });
  assert.equal(result.status, 'source-missing');
  await assert.rejects(readFile(join(root, 'canonical', 'overcard-events.ndjson')), /ENOENT/);
});

test('truncated legacy event logs fail repository validation before copy or receipt', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'overcard-legacy-truncated-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacyDataRoot = join(root, 'legacy');
  const dataRoot = join(root, 'canonical');
  await seedLegacy(legacyDataRoot);
  const valid = await readFile(join(legacyDataRoot, 'overcard-events.ndjson'), 'utf8');
  await writeFile(join(legacyDataRoot, 'overcard-events.ndjson'), `${valid.slice(0, Math.floor(valid.length / 2))}\n`);

  await assert.rejects(
    migrateLegacyOvercardDataRoot({ legacyDataRoot, dataRoot }),
    /Legacy Overcard state failed event-chain\/snapshot integrity validation/,
  );
  await assert.rejects(readFile(join(dataRoot, 'overcard-events.ndjson')), /ENOENT/);
  await assert.rejects(readFile(legacyOvercardDataMigrationReceiptPath(legacyDataRoot, dataRoot)), /ENOENT/);
});

async function seedLegacy(dataRoot) {
  const repository = await FileOvercardRepository.open({
    eventLogPath: join(dataRoot, 'overcard-events.ndjson'),
    snapshotPath: join(dataRoot, 'overcard-snapshot.json'),
    compactEvery: 0,
    clock: () => '2026-07-11T19:59:00.000Z',
    idFactory: () => 'legacy-event-1',
  });
  await repository.execute({
    type: 'state.upsert', idempotencyKey: 'legacy-card-1', expectedRevision: 0, actor: 'legacy-test',
    record: { kind: 'card', id: 'legacy-one', value: { label: 'Legacy one' } },
  });
  await repository.compact();
}
