import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { createCollectionLedger, setActiveHand } from '../dist/core/index.js';
import { OvercardHand, OvercardProvider } from '../dist/react/index.js';
import { createTestEntity } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function initialLedger() {
  const at = '2026-07-11T12:00:00.000Z';
  const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
  const blue = createTestEntity({ entityType: 'avatar', entityId: 'blue', label: 'Blue' });
  const personal = {
    schema: 'hapa.entity-collection.v2', id: 'operator:calder:personal-hand', sourceSystem: 'hapa-overcard',
    owner: { kind: 'operator', id: 'calder' }, kind: 'hand', name: 'My Hand', members: [red], capacity: 9,
    visibility: 'private', revision: 1, updatedAt: at, activeForSurfaces: ['test-surface'],
  };
  const avatar = {
    ...personal, id: 'avatar:blue:hand', sourceSystem: 'hapa-avatar-builder', owner: { kind: 'avatar', id: 'blue' },
    name: "Blue's Hand", members: [blue], revision: 1,
  };
  const base = createCollectionLedger([personal, avatar]);
  return setActiveHand(base, {
    surfaceId: 'test-surface', collectionId: personal.id, expectedRevision: 0, actor: 'calder', at,
    provenance: { source: 'test', actor: 'calder', createdAt: at, traceId: 'active-personal' },
  }).state;
}

class LedgerAdapter {
  constructor(collections) {
    this.snapshot = { revision: 1, collections };
    this.listeners = new Set();
    this.commands = [];
  }
  async load() { return structuredClone(this.snapshot); }
  async commit(command) {
    this.commands.push(structuredClone(command));
    const value = command.payload.record.value;
    this.snapshot = { ...this.snapshot, revision: this.snapshot.revision + 1, collections: structuredClone(value) };
    const patch = structuredClone(this.snapshot);
    for (const listener of this.listeners) listener(patch);
    return patch;
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
}

test('shared Hand labels personal/avatar scope and keeps eject, held origin, and undo recoverable', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  let sequence = 0;
  const renderers = [{
    id: 'native-avatar', entityTypes: ['avatar'],
    render: (entity) => createElement('span', { className: 'native-face' }, `Native ${entity.label}`),
  }];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, renderers, initialSnapshot: adapter.snapshot },
      createElement(OvercardHand, {
        surfaceId: 'test-surface', operatorId: 'calder',
        defaultPresentationMode: 'docked-manager-open',
        clock: () => '2026-07-11T12:00:00.000Z', idFactory: () => `hand-action-${++sequence}`,
      })));
    await Promise.resolve();
    await Promise.resolve();
  });

  const select = renderer.root.findByType('select');
  assert.deepEqual(select.findAllByType('option').map((option) => option.children.join('')), ['Personal · My Hand', "Avatar · Blue's Hand"]);
  assert.equal(renderer.root.findByProps({ 'data-owner-scope': 'operator:calder' }).props['data-surface-id'], 'test-surface');

  await act(async () => {
    select.props.onChange({ currentTarget: { value: 'avatar:blue:hand' } });
    await Promise.resolve();
  });
  assert.ok(adapter.commands.some((command) => command.payload.record.summary.includes("Active Hand: Blue's Hand")));
  assert.equal(renderer.root.findByProps({ 'data-owner-scope': 'avatar:blue' }).props['data-owner-scope'], 'avatar:blue');
  assert.equal(renderer.root.findAllByProps({ className: 'native-face' })[0].children.join(''), 'Native Blue');

  const manager = renderer.root.findByProps({ 'aria-label': 'Manage Shared Hand, Decks, Sets, and Library' });
  await act(async () => { manager.findByProps({ 'aria-label': 'Pick up Blue' }).props.onClick(); });
  assert.match(manager.findByProps({ role: 'status' }).findByType('span').children.join(''), /from avatar:blue:hand/);
  await act(async () => renderer.root.findByProps({ 'aria-label': 'Eject Blue' }).props.onClick());
  assert.equal(adapter.snapshot.collections.collections['avatar:blue:hand'].members.length, 0);
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' }).findAllByProps({ role: 'listitem' }).length, 0);

  await act(async () => renderer.root.findByProps({ children: 'Undo' }).props.onClick());
  assert.equal(adapter.snapshot.collections.collections['avatar:blue:hand'].members.length, 1);
  assert.equal(renderer.root.findAllByProps({ 'aria-label': 'Eject Blue' }).length, 1);
  await act(async () => renderer.unmount());
});

test('Hand keyboard navigation, compact/docked state, and empty bootstrap stay accessible', async () => {
  const adapter = new LedgerAdapter(createCollectionLedger());
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot },
      createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'calder', defaultCompact: true })));
    await Promise.resolve();
    await Promise.resolve();
  });
  const hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.match(hand.props.className, /is-docked/);
  assert.match(hand.props.className, /is-compact/);
  assert.equal(hand.props['aria-activedescendant'], undefined);
  assert.doesNotThrow(() => hand.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} }));
  await act(async () => renderer.root.findByProps({ children: 'Manage' }).props.onClick());
  await act(async () => {
    renderer.root.findByProps({ children: 'Create Personal Hand' }).props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.ok(adapter.snapshot.collections.collections['operator:calder:personal-hand']);
  await act(async () => renderer.unmount());
});

test('another operator Hand does not hide personal creation or change its surface scope', async () => {
  const old = Object.values(initialLedger().collections).find(collection => collection.owner.kind === 'operator');
  old.id = 'operator:local-operator:personal-hand';
  old.owner = { kind: 'operator', id: 'local-operator' };
  old.activeForSurfaces = ['other-surface'];
  const before = structuredClone(old);
  const adapter = new LedgerAdapter(createCollectionLedger([old]));
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot },
      createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'current-operator', defaultPresentationMode: 'docked-manager-open' })));
    await Promise.resolve();
  });
  const create = renderer.root.findByProps({ children: 'Create Personal Hand' });
  assert.equal(create.props.disabled, false);
  await act(async () => { create.props.onClick(); await new Promise(resolve => setTimeout(resolve, 0)); });
  const ledger = adapter.snapshot.collections;
  assert.deepEqual(ledger.collections[old.id], before);
  assert.equal(ledger.collections['operator:current-operator:personal-hand'].members.length, 0);
  assert.deepEqual(ledger.collections['operator:current-operator:personal-hand'].activeForSurfaces, ['test-surface']);
  assert.equal(ledger.activeHands['test-surface'].collectionId, 'operator:current-operator:personal-hand');
  assert.equal(adapter.commands.length, 1);
  assert.equal(renderer.root.findAllByProps({ children: 'Create Personal Hand' }).length, 0);
  await act(async () => renderer.unmount());
});

test('Hand exposes roving keyboard focus, Escape cancel, and Delete recovery without pointer precision', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'calder' }))); await Promise.resolve(); await Promise.resolve(); });
  const hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.match(hand.props['aria-activedescendant'], /overcard-member-test-surface/);
  const active = renderer.root.findByProps({ id: hand.props['aria-activedescendant'] });
  assert.equal(active.props['aria-current'], 'true');
  await act(async () => hand.props.onKeyDown({ key: 'Enter', preventDefault() {} }));
  assert.equal(renderer.root.findByProps({ role: 'status' }).children.join(''), 'Held');
  await act(async () => hand.props.onKeyDown({ key: 'Escape', preventDefault() {} }));
  assert.equal(renderer.root.findAllByProps({ role: 'status' }).length, 0);
  await act(async () => { hand.props.onKeyDown({ key: 'Delete', preventDefault() {} }); await Promise.resolve(); });
  assert.equal(adapter.snapshot.collections.collections['operator:calder:personal-hand'].members.length, 0);
  await act(async () => renderer.root.findByProps({ children: 'Manage' }).props.onClick());
  await act(async () => renderer.root.findByProps({ children: 'Undo' }).props.onClick());
  assert.equal(adapter.snapshot.collections.collections['operator:calder:personal-hand'].members.length, 1);
  await act(async () => renderer.unmount());
});

test('Hand presentation supports controlled and persisted uncontrolled mode without duplicating semantic state', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  const stored = new Map();
  const preferenceStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  let requested = null;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot },
      createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'calder', presentationMode: 'floating-compact', onPresentationModeChange: (mode) => { requested = mode; } })));
    await Promise.resolve();
  });
  let hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.equal(hand.props['data-presentation-mode'], 'floating-compact');
  await act(async () => renderer.root.findByProps({ children: 'Dock' }).props.onClick());
  assert.equal(requested, 'docked-minified');
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' }).props['data-presentation-mode'], 'floating-compact');
  await act(async () => renderer.unmount());

  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot },
      createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'calder', defaultPresentationMode: 'floating-compact', preferenceStorage })));
    await Promise.resolve();
  });
  await act(async () => renderer.root.findByProps({ children: 'Dock' }).props.onClick());
  hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.equal(hand.props['data-presentation-mode'], 'docked-minified');
  assert.match([...stored.values()][0], /docked-minified/);
  assert.equal(adapter.snapshot.collections.collections['operator:calder:personal-hand'].members.length, 1);
  await act(async () => renderer.unmount());
});

test('default Header dock is a bounded summary and progressively opens the canonical manager and Library ingress', async () => {
  const base = initialLedger();
  const collection = base.collections['operator:calder:personal-hand'];
  collection.members = Array.from({ length: 5 }, (_, index) => createTestEntity({ entityType: 'card', entityId: `card-${index}`, label: `Card ${index}` }));
  let managerIntent = null;
  let libraryIntent = null;
  const adapter = new LedgerAdapter(base);
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHand, {
      surfaceId: 'test-surface', operatorId: 'calder', onOpenManager: (intent) => { managerIntent = intent; }, onOpenLibrary: (intent) => { libraryIntent = intent; },
    })));
    await Promise.resolve();
  });
  const hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.equal(hand.props['data-presentation-mode'], 'docked-minified');
  assert.equal(renderer.root.findByProps({ 'aria-label': 'My Hand preview' }).findAllByProps({ role: 'listitem' }).length, 3);
  assert.equal(renderer.root.findByProps({ 'aria-label': '2 more cards' }).children.join(''), '+2');
  assert.equal(renderer.root.findAllByType('select').length, 0);
  assert.equal(renderer.root.findAllByProps({ children: 'Undo' }).length, 0);
  assert.equal(renderer.root.findByProps({ children: 'Online' }).props['data-state'], 'online');

  await act(async () => renderer.root.findByProps({ children: 'Manage' }).props.onClick());
  assert.deepEqual(managerIntent, { kind: 'hand', collectionId: 'operator:calder:personal-hand' });
  const manager = renderer.root.findByProps({ 'aria-label': 'Manage Shared Hand, Decks, Sets, and Library' });
  assert.equal(manager.findAllByType('select').length, 1);
  assert.equal(manager.findAllByProps({ role: 'listitem' }).length, 5);
  await act(async () => manager.findByProps({ children: 'Library' }).props.onClick());
  assert.deepEqual(libraryIntent, { source: 'collection-manager' });
  await act(async () => manager.findByProps({ children: 'Close' }).props.onClick());
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' }).props['data-presentation-mode'], 'docked-minified');
  await act(async () => renderer.unmount());
});

test('collection type ingress emits router-neutral Hand, Deck, and Set intents', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  const intents = [];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHand, {
      surfaceId: 'test-surface', operatorId: 'calder', defaultPresentationMode: 'docked-manager-open', onOpenManager: (intent) => intents.push(intent),
    })));
    await Promise.resolve();
  });
  const tabs = renderer.root.findByProps({ 'aria-label': 'Collection type' });
  await act(async () => tabs.findByProps({ children: 'Deck (0)' }).props.onClick());
  await act(async () => tabs.findByProps({ children: 'Set (0)' }).props.onClick());
  assert.deepEqual(intents.map((intent) => intent.kind), ['deck', 'set']);
  assert.equal(Object.values(intents).some((intent) => 'route' in intent), false);
  await act(async () => renderer.unmount());
});

test('manager exposes non-modal dialog semantics and Escape returns to the compact Header control', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHand, { surfaceId: 'test-surface', operatorId: 'calder', defaultPresentationMode: 'docked-manager-open' }))); await Promise.resolve(); });
  const manager = renderer.root.findByProps({ 'aria-label': 'Manage Shared Hand, Decks, Sets, and Library' });
  assert.equal(manager.props.role, 'dialog');
  assert.equal(manager.props['aria-modal'], 'false');
  await act(async () => manager.props.onKeyDown({ key: 'Escape', preventDefault() {} }));
  assert.equal(renderer.root.findAllByProps({ 'aria-label': 'Manage Shared Hand, Decks, Sets, and Library' }).length, 0);
  assert.equal(renderer.root.findByProps({ children: 'Manage' }).props['aria-expanded'], false);
  await act(async () => renderer.unmount());
});

test('floating Hand supports pointer and keyboard movement, reset, and Dock without semantic remount', async () => {
  const adapter = new LedgerAdapter(initialLedger());
  const geometry = { x: 100, y: 120, width: 480, height: 360, viewportWidth: 1440, viewportHeight: 900 };
  const geometryChanges = [];
  const modeChanges = [];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHand, {
      surfaceId: 'test-surface', operatorId: 'calder', presentationMode: 'floating-compact', floatingGeometry: geometry,
      onFloatingGeometryChange: (next) => geometryChanges.push(next), onPresentationModeChange: (next) => modeChanges.push(next),
    })));
    await Promise.resolve();
  });
  const hand = renderer.root.findByProps({ 'aria-label': 'Shared Overcard Hand and Decks' });
  assert.equal(hand.props['data-floating-x'], 100);
  const move = renderer.root.findByProps({ 'aria-label': 'Move floating Hand' });
  const capture = { setPointerCapture() {}, releasePointerCapture() {} };
  await act(async () => move.props.onPointerDown({ pointerId: 7, clientX: 20, clientY: 30, currentTarget: capture, preventDefault() {} }));
  await act(async () => move.props.onPointerMove({ pointerId: 7, clientX: 52, clientY: 65, currentTarget: capture, preventDefault() {} }));
  await act(async () => move.props.onPointerUp({ pointerId: 7, currentTarget: capture }));
  assert.deepEqual({ x: geometryChanges.at(-1).x, y: geometryChanges.at(-1).y }, { x: 132, y: 155 });
  await act(async () => move.props.onKeyDown({ key: 'ArrowLeft', shiftKey: true, preventDefault() {}, stopPropagation() {} }));
  assert.equal(geometryChanges.at(-1).x, 76);
  await act(async () => renderer.root.findByProps({ children: 'Reset' }).props.onClick());
  assert.ok(geometryChanges.at(-1).x > 100);
  await act(async () => renderer.root.findByProps({ children: 'Dock' }).props.onClick());
  assert.equal(modeChanges.at(-1), 'docked-minified');
  assert.equal(adapter.snapshot.collections.collections['operator:calder:personal-hand'].members.length, 1);
  await act(async () => renderer.unmount());
});
