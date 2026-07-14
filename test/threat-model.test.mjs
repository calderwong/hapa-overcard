import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('threat model maps every authority boundary to gates, fallback, exclusions, and tests', async () => {
  const doc = await readFile(new URL('../docs/THREAT_MODEL.md', import.meta.url), 'utf8');
  for (const flow of ['Pick up / place', 'Attach Avatar', 'Start Hell Week', 'Memory writeback', 'Embedded Bank', 'P2P transfer', 'Migration', 'Package promotion']) assert.match(doc, new RegExp(flow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  for (const excluded of ['raw private memory', 'credential values', 'active leases', 'runtime functions', 'unredacted input/output']) assert.match(doc, new RegExp(excluded, 'i'));
  for (const evidence of ['security-recovery.test.mjs', 'policy.test.mjs', 'overcard-embedded-bridge.test.mjs', 'two-app-consumers.test.mjs', 'installer test']) assert.match(doc, new RegExp(evidence.replace('.', '\\.'), 'i'));
  assert.match(doc, /Visual placement never grants authority/);
  assert.match(doc, /process default, pause, or fail/i);
});
