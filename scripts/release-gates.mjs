#!/usr/bin/env node
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPerformanceGate } from './performance-gate.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const builderRoot = resolve(process.env.HAPA_AVATAR_BUILDER_ROOT || resolve(root, '..', 'hapa-avatar-builder'));
const devProtoRoot = resolve(process.env.HAPA_DEV_PROTO_ROOT || resolve(root, '..', 'hapa-dev-proto'));

export async function runReleaseGates() {
  const performance = await runPerformanceGate();
  const [compatibility, documentation, migrationAndRollback] = await Promise.all([
    verifyCompatibility(), verifyDocumentation(), proveMigrationAndRollback(),
  ]);
  const gates = { performance, compatibility, documentation, migration: migrationAndRollback.migration, rollback: migrationAndRollback.rollback };
  return { schema: 'hapa.overcard-release-gates.v1', ok: Object.values(gates).every((gate) => gate.ok), generatedAt: new Date().toISOString(), gates };
}

async function verifyCompatibility() {
  try {
    const [matrix, pkg, packageLock, versionModule, builderPkg, devPkg, devAdapter] = await Promise.all([
      json('docs/COMPATIBILITY_MATRIX.json'), json('package.json'), json('package-lock.json'), import('../dist/core/index.js'),
      jsonAt(builderRoot, 'package.json'), jsonAt(devProtoRoot, 'package.json'), readFile(resolve(devProtoRoot, 'src/placement/ecosystemAdapters.ts'), 'utf8'),
    ]);
    const assertions = {
      packageMatches: matrix.package === pkg.name && matrix.packageVersion === pkg.version,
      versionSourcesEqual: versionModule.OVERCARD_PACKAGE_VERSION === pkg.version && packageLock.version === pkg.version && packageLock.packages?.['']?.version === pkg.version,
      enginesMatch: matrix.runtime.node === pkg.engines.node && matrix.runtime.react === pkg.peerDependencies.react && matrix.runtime.electron === pkg.peerDependencies.electron,
      consumersDependOnCanonical: [builderPkg, devPkg].every((consumer) => Boolean(consumer.dependencies?.['@hapa/overcard'])),
      consumersPinnedInMatrix: matrix.consumers.every((consumer) => consumer.packageVersion === pkg.version),
      builderIsNotDashboard: /requiredNode: 'hapa-avatar-builder'/.test(devAdapter) && !/requiredNode: 'hapa-avatar-dashboard'/.test(devAdapter),
    };
    return { ok: Object.values(assertions).every(Boolean), assertions, matrix: 'docs/COMPATIBILITY_MATRIX.json' };
  } catch (error) { return failed(error); }
}

async function verifyDocumentation() {
  try {
    const requirements = {
      'docs/ADOPTION_DEPLOYMENT_VERSIONING.md': ['#', 'version'],
      'docs/THREAT_MODEL.md': ['#', 'Threat'],
      'docs/MIGRATION_RECOVERY_RELEASE_RUNBOOK.md': ['## Release checklist', '## Rollback checklist'],
      'docs/RELEASE_PIPELINE.md': ['# Install and release pipeline', 'performance'],
      'docs/COMPATIBILITY_MATRIX.md': ['# Compatibility matrix', 'Avatar Builder'],
      'docs/TWO_APP_CONSUMER_E2E.md': ['#', 'Builder'],
    };
    const checks = await Promise.all(Object.entries(requirements).map(async ([path, needles]) => {
      const contents = await readFile(resolve(root, path), 'utf8');
      return { path, ok: needles.every((needle) => contents.includes(needle)) };
    }));
    return { ok: checks.every((check) => check.ok), checks };
  } catch (error) { return failed(error); }
}

async function proveMigrationAndRollback() {
  const directory = await mkdtemp(join(tmpdir(), 'overcard-release-gate-'));
  try {
    const { FileOvercardRepository, runFileMigration } = await import('../dist/host/index.js');
    const eventLogPath = join(directory, 'events.ndjson');
    const snapshotPath = join(directory, 'snapshot.json');
    const repository = await FileOvercardRepository.open({ eventLogPath, snapshotPath, compactEvery: 0, clock: () => '2026-07-11T00:00:00.000Z' });
    await repository.execute({ type: 'state.upsert', idempotencyKey: 'baseline-hand', expectedRevision: 0, actor: 'release-gate', record: { kind: 'collection-ledger', id: 'global', value: { schema: 'hapa.collection-ledger.v1', hand: ['red'] } } });
    await repository.compact();
    const baseline = repository.snapshot();
    const baselineEvents = join(directory, 'baseline.events.ndjson');
    const baselineSnapshot = join(directory, 'baseline.snapshot.json');
    await Promise.all([copyFile(eventLogPath, baselineEvents), copyFile(snapshotPath, baselineSnapshot)]);

    const legacyPath = join(directory, 'legacy.json');
    await writeFile(legacyPath, JSON.stringify({ schema: 'legacy.release-gate.v1', id: 'portable', items: ['card-a'] }));
    const adapter = { id: 'release-gate', version: 1, sourceSchemas: ['legacy.release-gate.v1'], inspect: () => ({ supported: true }), convert: (source) => [{ kind: 'collection', id: source.value.id, value: { schema: 'hapa.collection.v1', id: source.value.id, members: source.value.items } }] };
    const receipt = await runFileMigration({ migrationId: 'release-gate', version: 1, sources: [{ id: 'legacy', path: legacyPath }], adapters: [adapter], repository, evidenceDirectory: join(directory, 'migration-evidence'), actor: 'release-gate', clock: () => '2026-07-11T00:00:01.000Z' });
    const rerun = await runFileMigration({ migrationId: 'release-gate', version: 1, sources: [{ id: 'legacy', path: legacyPath }], adapters: [adapter], repository, evidenceDirectory: join(directory, 'migration-evidence'), actor: 'release-gate', clock: () => '2026-07-11T00:00:02.000Z' });

    const restoreEventLog = join(directory, 'restored', 'events.ndjson');
    const restoreSnapshot = join(directory, 'restored', 'snapshot.json');
    const restored = await FileOvercardRepository.open({ eventLogPath: restoreEventLog, snapshotPath: restoreSnapshot });
    await Promise.all([copyFile(baselineEvents, restoreEventLog), copyFile(baselineSnapshot, restoreSnapshot)]);
    const reopened = await FileOvercardRepository.open({ eventLogPath: restoreEventLog, snapshotPath: restoreSnapshot });
    const restoredSnapshot = reopened.snapshot();
    const migrationAssertions = { applied: receipt.status === 'applied' && receipt.applied.length === 1, idempotentReceipt: JSON.stringify(receipt) === JSON.stringify(rerun), backupChecksummed: Boolean(receipt.backups[0]?.checksum), rollbackInstructionsPresent: receipt.rollback.retainUntilReleaseAcceptance === true };
    const rollbackAssertions = { candidateChangedRevision: repository.revision > baseline.revision, restoredRevision: reopened.revision === baseline.revision, restoredHash: reopened.lastHash === baseline.lastHash, restoredRecords: JSON.stringify(restoredSnapshot.records) === JSON.stringify(baseline.records), cleanDestinationStartedEmpty: restored.revision === 0 };
    return { migration: { ok: Object.values(migrationAssertions).every(Boolean), assertions: migrationAssertions, receipt: { status: receipt.status, applied: receipt.applied.length } }, rollback: { ok: Object.values(rollbackAssertions).every(Boolean), assertions: rollbackAssertions, baseline: { revision: baseline.revision, lastHash: baseline.lastHash }, candidateRevision: repository.revision } };
  } catch (error) { return { migration: failed(error), rollback: failed(error) }; }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function json(path) { return JSON.parse(await readFile(resolve(root, path), 'utf8')); }
async function jsonAt(base, path) { return JSON.parse(await readFile(resolve(base, path), 'utf8')); }
function failed(error) { return { ok: false, error: error instanceof Error ? error.stack || error.message : String(error) }; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runReleaseGates();
  const outputIndex = process.argv.indexOf('--output');
  if (outputIndex >= 0) await writeFile(resolve(process.argv[outputIndex + 1]), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
}
