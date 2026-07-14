import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HAND_PRESENTATION_SCHEMA,
  clampHandFloatingGeometry,
  compactHandMode,
  dockedHandMode,
  expandedHandMode,
  floatingHandMode,
  handPresentationPreferenceKey,
  loadHandPresentationPreference,
  resolveInitialHandPresentationMode,
  saveHandPresentationPreference,
} from '../dist/react/index.js';

test('new and legacy Hand presentation defaults migrate deterministically', () => {
  assert.equal(resolveInitialHandPresentationMode(), 'docked-minified');
  assert.equal(resolveInitialHandPresentationMode({ defaultCompact: true }), 'docked-minified');
  assert.equal(resolveInitialHandPresentationMode({ defaultDocked: true, defaultCompact: false }), 'docked-manager-open');
  assert.equal(resolveInitialHandPresentationMode({ defaultDocked: false, defaultCompact: true }), 'floating-compact');
  assert.equal(resolveInitialHandPresentationMode({ defaultDocked: false, defaultCompact: false }), 'floating-expanded');
  assert.equal(resolveInitialHandPresentationMode({ defaultPresentationMode: 'floating-expanded', defaultDocked: true }), 'floating-expanded');
});

test('mode transitions preserve compactness while crossing the dock boundary', () => {
  assert.equal(floatingHandMode('docked-minified'), 'floating-compact');
  assert.equal(dockedHandMode('floating-compact'), 'docked-minified');
  assert.equal(expandedHandMode('floating-compact'), 'floating-expanded');
  assert.equal(compactHandMode('docked-manager-open'), 'docked-minified');
});

test('presentation preference is local, versioned, scoped, and rejects corrupt records', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const preference = { schema: HAND_PRESENTATION_SCHEMA, surfaceId: 'builder', operatorId: 'calder', mode: 'floating-compact', geometry: { x: 20, y: 40, width: 480, height: 320, viewportWidth: 1440, viewportHeight: 900 } };
  saveHandPresentationPreference(storage, preference);
  assert.deepEqual(loadHandPresentationPreference(storage, 'builder', 'calder'), preference);
  assert.notEqual(handPresentationPreferenceKey('builder', 'calder'), handPresentationPreferenceKey('dev-proto', 'calder'));
  values.set(handPresentationPreferenceKey('builder', 'calder'), '{bad');
  assert.equal(loadHandPresentationPreference(storage, 'builder', 'calder').mode, 'docked-minified');
});

test('floating geometry keeps a visible title bar after viewport changes', () => {
  const clamped = clampHandFloatingGeometry({ x: 9000, y: -40, width: 900, height: 700, viewportWidth: 1920, viewportHeight: 1080 }, { width: 390, height: 844 });
  assert.equal(clamped.viewportWidth, 390);
  assert.equal(clamped.viewportHeight, 844);
  assert.ok(clamped.x <= 390 - 8 - 44);
  assert.ok(clamped.y >= 8);
  assert.ok(clamped.width <= 390 - 16);
});
