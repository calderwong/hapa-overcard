import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CANONICAL_OVERCARD_RENDERER_ORIGINS,
  ensureLocalOvercardHost,
  opaqueRendererCredentialPath,
  overcardDiscoveryPath,
  probeOvercardHost,
  readOvercardHostDiscovery,
  readOvercardRendererOriginRegistry,
} from '../dist/host/index.js';
import { OvercardHttpClient } from '../dist/host/client.js';

test('canonical supervisor starts, discovers, reuses, persists, and closes only its owned host', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-supervisor-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const first = await ensureLocalOvercardHost({ dataRoot, baseUrl: 'http://127.0.0.1:0', nodeId: 'supervisor-test', allowedOrigins: ['http://127.0.0.1:5178'] });
  assert.equal(first.mode, 'embedded');
  assert.notEqual(first.baseUrl, 'http://127.0.0.1:0');
  assert.equal((await readOvercardHostDiscovery(dataRoot)).baseUrl, first.baseUrl);
  assert.doesNotMatch(await readFile(first.discoveryPath, 'utf8'), /token|password|secret/i);

  const client = new OvercardHttpClient({ baseUrl: first.baseUrl });
  await client.command({ type: 'state.upsert', idempotencyKey: 'supervisor-card', expectedRevision: 0, actor: 'test', record: { kind: 'card', id: 'one', value: { label: 'One' } } });
  const second = await ensureLocalOvercardHost({ dataRoot });
  assert.equal(second.mode, 'external');
  assert.equal(second.baseUrl, first.baseUrl);
  await second.close();
  assert.equal((await client.snapshot()).revision, 1);
  await first.close();
  assert.equal(await readOvercardHostDiscovery(dataRoot), null);

  const restarted = await ensureLocalOvercardHost({ dataRoot, baseUrl: first.baseUrl, nodeId: 'supervisor-test' });
  assert.equal((await new OvercardHttpClient({ baseUrl: restarted.baseUrl }).snapshot()).revision, 1);
  await restarted.close();
});

test('probe and ensure reject wrong services and unsafe origins without widening trust', async (t) => {
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, service: 'not-overcard' })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  assert.equal((await probeOvercardHost(baseUrl)).status, 'wrong-service');
  await assert.rejects(ensureLocalOvercardHost({ dataRoot: await mkdtemp(join(tmpdir(), 'overcard-wrong-')), baseUrl }), /wrong-service/);
  await assert.rejects(ensureLocalOvercardHost({ dataRoot: await mkdtemp(join(tmpdir(), 'overcard-origin-')), baseUrl: 'http://127.0.0.1:0', allowedOrigins: ['https://example.com'] }), /exact loopback origin/);

  const unauthorizedServer = createServer((_request, response) => response.writeHead(401).end());
  await new Promise((resolve) => unauthorizedServer.listen(0, '127.0.0.1', resolve));
  t.after(() => { unauthorizedServer.closeAllConnections(); return new Promise((resolve) => unauthorizedServer.close(resolve)); });
  const unauthorizedAddress = unauthorizedServer.address();
  assert.equal((await probeOvercardHost(`http://127.0.0.1:${unauthorizedAddress.port}`)).status, 'unauthorized');

  const incompatibleServer = createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ schema: 'hapa.overcard-capabilities.v1', protocol: 'hapa.overcard.v1', running: true, compatible: true, packageVersion: '9.9.9' })));
  await new Promise((resolve) => incompatibleServer.listen(0, '127.0.0.1', resolve));
  t.after(() => { incompatibleServer.closeAllConnections(); return new Promise((resolve) => incompatibleServer.close(resolve)); });
  const incompatibleAddress = incompatibleServer.address();
  assert.equal((await probeOvercardHost(`http://127.0.0.1:${incompatibleAddress.port}`)).status, 'incompatible');

  const compatibleWithoutCors = createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ schema: 'hapa.overcard-capabilities.v1', protocol: 'hapa.overcard.v1', running: true, compatible: true, packageVersion: '0.1.1' })));
  await new Promise((resolve) => compatibleWithoutCors.listen(0, '127.0.0.1', resolve));
  t.after(() => { compatibleWithoutCors.closeAllConnections(); return new Promise((resolve) => compatibleWithoutCors.close(resolve)); });
  const compatibleAddress = compatibleWithoutCors.address();
  const requiredOrigin = 'http://127.0.0.1:51991';
  const originProbe = await probeOvercardHost(`http://127.0.0.1:${compatibleAddress.port}`, { requiredOrigins: [requiredOrigin] });
  assert.equal(originProbe.status, 'origin-blocked');
  assert.deepEqual(originProbe.missingOrigins, [requiredOrigin]);
  await assert.rejects(
    ensureLocalOvercardHost({ dataRoot: await mkdtemp(join(tmpdir(), 'overcard-cors-blocked-')), baseUrl: `http://127.0.0.1:${compatibleAddress.port}`, allowedOrigins: [requiredOrigin] }),
    /origin-blocked.*51991/,
  );
});

test('simultaneous consumers converge on one host and exact-origin CORS', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-race-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const origins = ['http://127.0.0.1:5178', 'http://127.0.0.1:5173'];
  const handles = await Promise.all([
    ensureLocalOvercardHost({ dataRoot, baseUrl, nodeId: 'builder-race', allowedOrigins: origins }),
    ensureLocalOvercardHost({ dataRoot, baseUrl, nodeId: 'devproto-race', allowedOrigins: origins }),
  ]);
  t.after(async () => { for (const handle of handles) await handle.close(); });
  assert.equal(handles.filter((handle) => handle.mode === 'embedded').length, 1);
  assert.equal(handles.filter((handle) => handle.mode === 'external').length, 1);
  assert.equal(new Set(handles.map((handle) => handle.baseUrl)).size, 1);
  const allowed = await fetch(`${baseUrl}/health`, { headers: { origin: origins[0] } });
  const denied = await fetch(`${baseUrl}/health`, { headers: { origin: 'https://example.com' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), origins[0]);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  await handles.find((handle) => handle.mode === 'external').close();
  assert.equal((await probeOvercardHost(baseUrl)).status, 'compatible');
});

test('Builder-first and Dev-Proto-first launches admit both consumers and dynamically register a later exact origin', async (t) => {
  const builderOrigin = 'http://127.0.0.1:8797';
  const devProtoOrigin = 'http://127.0.0.1:5173';
  const lateOrigin = 'http://127.0.0.1:51991';
  assert.equal(CANONICAL_OVERCARD_RENDERER_ORIGINS.includes(lateOrigin), false);

  for (const [firstOrigin, secondOrigin] of [[builderOrigin, devProtoOrigin], [devProtoOrigin, builderOrigin]]) {
    const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-launch-order-'));
    t.after(() => rm(dataRoot, { recursive: true, force: true }));
    const baseUrl = `http://127.0.0.1:${await availablePort()}`;
    const first = await ensureLocalOvercardHost({ dataRoot, baseUrl, allowedOrigins: [firstOrigin] });
    const second = await ensureLocalOvercardHost({ dataRoot, baseUrl, allowedOrigins: [secondOrigin] });
    const late = await ensureLocalOvercardHost({ dataRoot, baseUrl, allowedOrigins: [lateOrigin] });
    t.after(async () => { await late.close(); await second.close(); await first.close(); });

    assert.equal(first.mode, 'embedded');
    assert.equal(second.mode, 'external');
    assert.equal(late.mode, 'external');
    const registry = await readOvercardRendererOriginRegistry(dataRoot);
    assert.ok(registry.origins.includes(lateOrigin));
    for (const origin of [builderOrigin, devProtoOrigin, lateOrigin]) {
      const snapshot = await fetch(`${baseUrl}/snapshot`, { headers: { origin } });
      assert.equal(snapshot.status, 200);
      assert.equal(snapshot.headers.get('access-control-allow-origin'), origin);
      const preflight = await fetch(`${baseUrl}/commands`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    }
  }
});

test('a late packaged renderer gets dynamic opaque-origin auth without exposing or weakening the host', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-opaque-origin-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const baseUrl = `http://127.0.0.1:${await availablePort()}`;
  const owner = await ensureLocalOvercardHost({
    dataRoot,
    baseUrl,
    nodeId: 'non-opaque-owner',
    allowedOrigins: ['http://127.0.0.1:5178'],
  });
  t.after(() => owner.close());

  const beforeRegistration = await fetch(`${baseUrl}/snapshot`, { headers: { origin: 'null' } });
  assert.equal(beforeRegistration.status, 403);

  const packaged = await ensureLocalOvercardHost({ dataRoot, baseUrl, allowedOrigins: ['null'] });
  assert.equal(packaged.mode, 'external');
  assert.ok(packaged.opaqueRendererCredential);
  const credential = packaged.opaqueRendererCredential;

  const preflight = await fetch(`${baseUrl}/commands`, {
    method: 'OPTIONS',
    headers: { origin: 'null', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'null');

  const unauthenticatedRead = await fetch(`${baseUrl}/snapshot`, { headers: { origin: 'null' } });
  assert.equal(unauthenticatedRead.status, 401);
  const unauthenticatedWrite = await fetch(`${baseUrl}/commands`, {
    method: 'POST',
    headers: { origin: 'null', 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'state.upsert', idempotencyKey: 'opaque-denied', expectedRevision: 0, actor: 'opaque-test',
      record: { kind: 'card', id: 'denied', value: { label: 'Must not commit' } },
    }),
  });
  assert.equal(unauthenticatedWrite.status, 401);

  const authenticatedRead = await fetch(`${baseUrl}/snapshot`, {
    headers: { origin: 'null', authorization: `Bearer ${credential}` },
  });
  assert.equal(authenticatedRead.status, 200);
  assert.equal((await authenticatedRead.json()).revision, 0);
  const authenticatedWrite = await fetch(`${baseUrl}/commands`, {
    method: 'POST',
    headers: { origin: 'null', authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'state.upsert', idempotencyKey: 'opaque-allowed', expectedRevision: 0, actor: 'opaque-test',
      record: { kind: 'card', id: 'allowed', value: { label: 'Allowed' } },
    }),
  });
  assert.equal(authenticatedWrite.status, 200);
  assert.equal((await authenticatedWrite.json()).revision, 1);

  const credentialDetails = await stat(opaqueRendererCredentialPath(dataRoot));
  assert.equal(credentialDetails.mode & 0o777, 0o600);
  const repeatedPackaged = await ensureLocalOvercardHost({ dataRoot, baseUrl, allowedOrigins: ['null'] });
  assert.equal(repeatedPackaged.opaqueRendererCredential, credential);
  assert.equal(JSON.stringify(packaged).includes(credential), false);
  assert.equal((await readFile(packaged.discoveryPath, 'utf8')).includes(credential), false);
  assert.equal((await readFile(join(dataRoot, 'renderer-origins.json'), 'utf8')).includes(credential), false);
  assert.equal((await readFile(join(dataRoot, 'overcard-events.ndjson'), 'utf8')).includes(credential), false);
  await repeatedPackaged.close();
  await packaged.close();
});

test('opaque-renderer credential provisioning rejects precreated symlinks', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-opaque-symlink-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const outside = join(dataRoot, 'outside-value');
  await writeFile(outside, 'do-not-follow\n', { mode: 0o600 });
  await symlink(outside, opaqueRendererCredentialPath(dataRoot));

  await assert.rejects(
    ensureLocalOvercardHost({ dataRoot, baseUrl: 'http://127.0.0.1:0', allowedOrigins: ['null'] }),
    /regular file, not a symlink/,
  );
  assert.equal(await readFile(outside, 'utf8'), 'do-not-follow\n');
});

test('stale discovery is replaced and durable state survives an owned host crash/restart boundary', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'overcard-stale-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  await mkdir(dataRoot, { recursive: true });
  await writeFile(overcardDiscoveryPath(dataRoot), JSON.stringify({ schema: 'hapa.overcard-host-discovery.v1', baseUrl, nodeId: 'stale', packageVersion: '0.1.1', protocol: 'hapa.overcard.v1', ownerInstanceId: 'dead-owner', pid: 1, updatedAt: '2026-07-10T00:00:00.000Z' }));
  const first = await ensureLocalOvercardHost({ dataRoot });
  assert.equal(first.mode, 'embedded');
  const client = new OvercardHttpClient({ baseUrl: first.baseUrl });
  await client.command({ type: 'state.upsert', idempotencyKey: 'durable-race', expectedRevision: 0, actor: 'test', record: { kind: 'card', id: 'durable', value: { label: 'Durable' } } });
  await first.close();
  const restarted = await ensureLocalOvercardHost({ dataRoot, baseUrl });
  assert.equal((await new OvercardHttpClient({ baseUrl }).snapshot()).records['card:durable'].value.label, 'Durable');
  await restarted.close();
});

test('data-root startup lock reclaims dead owners but never steals an aged lock from a live process', async (t) => {
  const deadRoot = await mkdtemp(join(tmpdir(), 'overcard-dead-lock-'));
  const liveRoot = await mkdtemp(join(tmpdir(), 'overcard-live-lock-'));
  t.after(() => Promise.all([rm(deadRoot, { recursive: true, force: true }), rm(liveRoot, { recursive: true, force: true })]));
  const deadLock = join(deadRoot, '.overcard-data-root.lock');
  await writeFile(deadLock, JSON.stringify({ ownerId: 'dead-owner', pid: 999_999_999, createdAt: '2026-07-10T00:00:00.000Z' }));
  const deadRecovered = await ensureLocalOvercardHost({ dataRoot: deadRoot, baseUrl: 'http://127.0.0.1:0' });
  await deadRecovered.close();

  const liveLock = join(liveRoot, '.overcard-data-root.lock');
  await writeFile(liveLock, JSON.stringify({ ownerId: 'live-owner', pid: process.pid, createdAt: '2026-07-10T00:00:00.000Z' }));
  const old = new Date(Date.now() - 60_000);
  await utimes(liveLock, old, old);
  let settled = false;
  const waiting = ensureLocalOvercardHost({ dataRoot: liveRoot, baseUrl: 'http://127.0.0.1:0' }).then((handle) => { settled = true; return handle; });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(settled, false);
  assert.equal(JSON.parse(await readFile(liveLock, 'utf8')).ownerId, 'live-owner');
  await rm(liveLock);
  const liveReleased = await waiting;
  await liveReleased.close();
});

async function availablePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
