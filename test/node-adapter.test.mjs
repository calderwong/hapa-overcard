import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  negotiateCapabilities,
  validateNodeAdapterManifest,
} from '../dist/core/index.js';

const builderManifestPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'hapa-avatar-builder', 'overcard-adapter.json');

test('Builder canonical adapter validates and requires hapa-overcard rather than a mismatched avatar node', async () => {
  const manifest = JSON.parse(await readFile(builderManifestPath, 'utf8'));
  const result = validateNodeAdapterManifest(manifest);
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues));
  assert.deepEqual(manifest.requiredNodes, ['hapa-overcard']);
  assert.equal(manifest.requiredNodes.includes('hapa-avatar-node'), false);
  assert.equal(manifest.capabilities.trusted, false);
  assert.equal(manifest.capabilities.authorized, false);
});

test('HTTP, Electron, P2P, and UI discovery never imply trust or authorization', async () => {
  const manifest = JSON.parse(await readFile(builderManifestPath, 'utf8'));
  const envelope = negotiateCapabilities(manifest, {
    installed: true,
    running: true,
    compatible: true,
    discoveredVia: ['http', 'electron', 'p2p', 'ui'],
  });
  assert.equal(envelope.installed, true);
  assert.equal(envelope.running, true);
  assert.equal(envelope.compatible, true);
  assert.equal(envelope.trusted, false);
  assert.equal(envelope.authorized, false);
  assert.ok(envelope.reasons.some((reason) => reason.includes('discovery grants no authority')));
});

test('trust and authorization require explicit node-matched grants', async () => {
  const manifest = JSON.parse(await readFile(builderManifestPath, 'utf8'));
  const wrongNode = negotiateCapabilities(manifest, {
    installed: true,
    running: true,
    compatible: true,
    trustGrant: { granted: true, nodeId: 'another-node', grantId: 'trust-1' },
    authorizationGrant: { granted: true, nodeId: 'another-node', grantId: 'auth-1' },
  });
  assert.equal(wrongNode.trusted, false);
  assert.equal(wrongNode.authorized, false);

  const granted = negotiateCapabilities(manifest, {
    installed: true,
    running: true,
    compatible: true,
    trustGrant: { granted: true, nodeId: 'hapa-avatar-builder', grantId: 'trust-2' },
    authorizationGrant: { granted: true, nodeId: 'hapa-avatar-builder', grantId: 'auth-2' },
  });
  assert.equal(granted.trusted, true);
  assert.equal(granted.authorized, true);
  assert.deepEqual(granted.renderers, manifest.renderers.map((renderer) => renderer.id));
});

test('static manifests cannot pre-claim authority', async () => {
  const manifest = JSON.parse(await readFile(builderManifestPath, 'utf8'));
  manifest.capabilities.authorized = true;
  const result = validateNodeAdapterManifest(manifest);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === 'implicit_authority'));
});
