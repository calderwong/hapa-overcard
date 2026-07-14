import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyTelemetryProjection, createOvercardDeepLink, parseOvercardDeepLink } from '../dist/core/index.js';

const base = { connection: 'online', status: 'ready', entries: [], projection: { present: true, revision: 4, updatedAt: '2026-07-11T20:00:00.000Z' }, now: '2026-07-11T20:00:30.000Z' };
test('telemetry absence, healthy zero, stale, offline, degraded, and activity are distinct at the same revision', () => {
  assert.equal(classifyTelemetryProjection(base).state, 'healthy-zero');
  assert.equal(classifyTelemetryProjection({ ...base, projection: { present: false, revision: 0, updatedAt: null } }).state, 'absent');
  assert.equal(classifyTelemetryProjection({ ...base, now: '2026-07-11T20:02:00.000Z' }).state, 'stale');
  assert.equal(classifyTelemetryProjection({ ...base, connection: 'offline' }).state, 'offline');
  assert.equal(classifyTelemetryProjection({ ...base, status: 'degraded' }).state, 'degraded');
  assert.equal(classifyTelemetryProjection({ ...base, entries: [{ at: base.projection.updatedAt, level: 'info' }] }).state, 'healthy');
  assert.deepEqual(classifyTelemetryProjection(base), classifyTelemetryProjection(structuredClone(base)));
});
test('source, binding, process, and evidence deep links round-trip ids and revisions', () => {
  for (const resourceType of ['source', 'binding', 'process', 'evidence']) { const href = createOvercardDeepLink({ nodeId: 'hapa-avatar-builder', resourceType, resourceId: 'red / hell-week', revision: 7, surfaceId: 'menu' }); const parsed = parseOvercardDeepLink(href); assert.equal(parsed.resourceType, resourceType); assert.equal(parsed.resourceId, 'red / hell-week'); assert.equal(parsed.revision, '7'); }
  assert.throws(() => parseOvercardDeepLink('https://evil.example/red'), /Not a Hapa Overcard/);
});
