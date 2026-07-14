import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SCHEMAS, validateCanonical } from '../dist/core/index.js';

test('canonical docs name ownership, truth status, deletion, rollback, and authority boundaries', async () => {
  const [readme, ownership, adr, operator] = await Promise.all(['../README.md', '../docs/DATA_OWNERSHIP.md', '../docs/decisions/ADR-0002-VISUAL-PROXIMITY-IS-NOT-AUTHORITY.md', '../docs/OPERATOR_GUIDE.md'].map((path) => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.match(readme, /private pre-release/); assert.match(ownership, /Implemented versus intended/); assert.match(ownership, /Delete or rollback owner/); assert.match(adr, /cannot grant execution authority/); assert.match(operator, /Detach \+ return/);
});

test('protocol reference covers every shipped schema/state/transport and its JSON example validates', async () => {
  const reference = await readFile(new URL('../docs/PROTOCOL_REFERENCE.md', import.meta.url), 'utf8');
  for (const schema of Object.values(SCHEMAS)) assert.match(reference, new RegExp(schema.replaceAll('.', '\\.')));
  for (const state of ['staged', 'active', 'paused', 'revoked', 'degraded', 'conflict', 'fallback']) assert.match(reference, new RegExp(`\\b${state}\\b`, 'i'));
  for (const term of ['/commands', '/events', 'hapa-overcard:command', 'application/vnd.hapa.overcard.entity+json']) assert.ok(reference.includes(term));
  const json = reference.match(/```json\n([^\n]+)\n```/)?.[1]; assert.ok(json); const example = JSON.parse(json); assert.equal(validateCanonical(SCHEMAS.entityRef, example).ok, true);
  assert.doesNotMatch(reference, /sk-[A-Za-z0-9]{10}|BEGIN PRIVATE KEY/);
});
