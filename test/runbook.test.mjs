import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('runbook restores migrations/cards and maps failures to automated and human release evidence', async () => {
  const doc = await readFile(new URL('../docs/MIGRATION_RECOVERY_RELEASE_RUNBOOK.md', import.meta.url), 'utf8');
  for (const recovery of ['Restore pre-migration state', 'Held/stuck card', 'Detach + return', 'Recover all', 'Offline queued command', 'Concurrent conflict']) assert.match(doc, new RegExp(recovery.replace(/[+]/g, '\\+'), 'i'));
  for (const signature of ['overcard_queued', 'overcard_conflict', 'HTTP 401', 'HTTP 422', 'Snapshot hash mismatch', 'Event hash chain mismatch', 'origin_denied', 'unsupported schema major']) assert.ok(doc.includes(signature));
  for (const gate of ['Automated evidence', 'Human evidence', 'Rollback checklist', 'canary-report.json', 'append-only board']) assert.match(doc, new RegExp(gate, 'i'));
  assert.match(doc, /never silently last-write-wins/i); assert.match(doc, /never edit or truncate/i);
});
