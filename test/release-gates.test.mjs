import assert from 'node:assert/strict';
import test from 'node:test';
import { runReleaseGates } from '../scripts/release-gates.mjs';

test('promotion gates prove bounded consumers, compatibility, docs, migration, and rollback', async () => {
  const report = await runReleaseGates();
  assert.equal(report.ok, true, JSON.stringify(report, null, 2));
  assert.deepEqual(Object.keys(report.gates).sort(), ['compatibility', 'documentation', 'migration', 'performance', 'rollback']);
  assert.equal(report.gates.performance.results.length, 4);
  assert.equal(report.gates.rollback.assertions.restoredHash, true);
});
