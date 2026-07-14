import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const ROOT = new URL('../', import.meta.url);

async function json(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, ROOT), 'utf8'));
}

test('package and node manifests name one canonical Overcard root', async () => {
  const packageManifest = await json('package.json');
  const nodeManifest = await json('hapa-node.json');

  assert.equal(packageManifest.name, '@hapa/overcard');
  assert.equal(packageManifest.overcard.canonicalSource, '.');
  assert.equal(packageManifest.overcard.compatibilityAlias, '@hapa/placement-sdk');
  assert.equal(nodeManifest.id, 'hapa-overcard');
  assert.equal(nodeManifest.sourceTruth.sharedBehavior, packageManifest.overcard.canonicalSource);
  assert.equal(nodeManifest.sourceTruth.referenceConsumer, '../hapa-dev-proto');
  assert.equal(nodeManifest.sourceTruth.firstIndependentConsumer, '../hapa-avatar-builder');
});

test('ownership ADR prohibits copied shared feature behavior', async () => {
  const adr = await readFile(new URL('docs/decisions/ADR-0001-CANONICAL-OVERCARD-OWNERSHIP.md', ROOT), 'utf8');

  assert.match(adr, /one independent canonical codebase/i);
  assert.match(adr, /temporary compatibility alias/i);
  assert.match(adr, /receives no new schemas, validators, reducers, or feature behavior/i);
  assert.match(adr, /Copy the feature into Avatar Builder[\s\S]*Rejected/i);
});

test('safety manifest rejects implicit authority and sensitive value storage', async () => {
  const nodeManifest = await json('hapa-node.json');

  assert.equal(nodeManifest.safety.visualPlacementGrantsAuthority, false);
  assert.equal(nodeManifest.safety.storesRawPrivateMemory, false);
  assert.equal(nodeManifest.safety.storesCredentialValues, false);
});
