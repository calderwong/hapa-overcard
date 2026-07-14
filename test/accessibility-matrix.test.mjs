import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { createCollectionLedger, setActiveHand } from '../dist/core/index.js';
import { OvercardConnectionStatus, OvercardHand, OvercardProvider } from '../dist/react/index.js';
import { createTestEntity } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class StaticAdapter {
  constructor(snapshot, error = null) { this.snapshot = snapshot; this.error = error; }
  async load() { if (this.error) throw this.error; return structuredClone(this.snapshot); }
  async commit() { return structuredClone(this.snapshot); }
  subscribe() { return () => {}; }
}

function ledgerWith(count, capacity = 9) {
  const at = '2026-07-11T12:00:00.000Z';
  const collection = { schema: 'hapa.entity-collection.v2', id: 'operator:test:personal-hand', sourceSystem: 'test', owner: { kind: 'operator', id: 'test' }, kind: 'hand', name: 'Matrix Hand', members: Array.from({ length: count }, (_, index) => createTestEntity({ entityType: 'card', entityId: `card-${index}`, label: `Card ${index}`, availability: index === 0 ? 'unavailable' : 'available' })), capacity, visibility: 'private', revision: 1, updatedAt: at, activeForSurfaces: ['matrix'] };
  return setActiveHand(createCollectionLedger([collection]), { surfaceId: 'matrix', collectionId: collection.id, expectedRevision: 0, actor: 'test', at, provenance: { source: 'test', actor: 'test', createdAt: at, traceId: 'matrix-active' } }).state;
}

test('minified Header remains bounded and operable for empty, full, overflow, unavailable, and large collections', async () => {
  for (const [count, capacity] of [[0, 9], [9, 9], [100, 100]]) {
    const snapshot = { revision: 1, collections: ledgerWith(count, capacity), status: 'ready', sync: { connection: 'online', pendingCount: 0, conflictCount: 0, lastEventRevision: 1 } };
    const adapter = new StaticAdapter(snapshot);
    let renderer;
    await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: snapshot }, createElement(OvercardHand, { surfaceId: 'matrix', operatorId: 'test' }))); await Promise.resolve(); });
    const hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
    assert.equal(hand.props['data-presentation-mode'], 'docked-minified');
    assert.ok(hand.findAllByProps({ role: 'listitem' }).length <= 3);
    assert.ok(hand.findByProps({ children: 'Manage' }));
    assert.ok(hand.findByProps({ children: 'Detach' }));
    if (count === 100) assert.equal(hand.findByProps({ className: 'hapa-overcard-hand__overflow' }).children.join(''), '+97');
    await act(async () => renderer.unmount());
  }
});

test('connection presenter has textual, live-region states for loading and every recovery diagnosis', async () => {
  const cases = [
    ['wrong service does not expose protocol', 'Wrong service'],
    ['CORS origin denied', 'Origin blocked'],
    ['HTTP 401 unauthorized', 'Unauthorized'],
    ['incompatible package protocol', 'Update required'],
    ['host absent', 'Reconnecting'],
  ];
  for (const [message, expected] of cases) {
    const adapter = new StaticAdapter({}, new Error(message));
    let renderer;
    await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter }, createElement(OvercardConnectionStatus))); await Promise.resolve(); });
    const summary = renderer.root.findByProps({ className: 'hapa-overcard-connection__summary' });
    assert.equal(summary.findByProps({ role: 'status' }).children.join(''), expected);
    assert.equal(typeof summary.props['aria-expanded'], 'boolean');
    await act(async () => renderer.unmount());
  }
});
