import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { createCollectionLedger, setActiveHand } from '../dist/core/index.js';
import { OVERCARD_ENTITY_MIME, OvercardPickupActions, OvercardProvider, parseOvercardEntity, serializeOvercardEntity, useOvercardPickup } from '../dist/react/index.js';
import { createTestEntity, InMemoryOvercardAdapter } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const at = '2026-07-10T00:00:00.000Z';
const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });

test('portable MIME payload round-trips canonical refs and rejects unrelated native data', () => {
  assert.deepEqual(parseOvercardEntity(serializeOvercardEntity(red)), red);
  assert.equal(parseOvercardEntity('{"file":"photo.png"}'), null);
  assert.equal(OVERCARD_ENTITY_MIME, 'application/vnd.hapa.overcard.entity+json');
});

test('pickup threshold handlers remain separate from explicit click and Add to Hand commits a copy', async () => {
  const hand = { schema: 'hapa.entity-collection.v2', id: 'operator:calder:personal-hand', sourceSystem: 'hapa-overcard', owner: { kind: 'operator', id: 'calder' }, kind: 'hand', name: 'My Hand', members: [], capacity: 2, visibility: 'private', revision: 1, updatedAt: at, activeForSurfaces: ['builder'] };
  let ledger = createCollectionLedger([hand]);
  ledger = setActiveHand(ledger, { surfaceId: 'builder', collectionId: hand.id, expectedRevision: 0, actor: 'calder', at, provenance: { source: 'test', actor: 'calder', createdAt: at, traceId: 'active' } }).state;
  const adapter = new InMemoryOvercardAdapter({ revision: 1, collections: ledger });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: { collections: ledger } }, createElement(OvercardPickupActions, { entity: red, surfaceId: 'builder', actor: 'calder', readOnly: true }))); await Promise.resolve(); });
  const wrapper = renderer.root.findByProps({ draggable: true });
  assert.equal(typeof wrapper.props.onPointerDown, 'function');
  assert.equal(typeof wrapper.props.onPointerMove, 'function');
  assert.equal(typeof wrapper.props.onDragStart, 'function');
  assert.equal(renderer.root.findByProps({ children: 'Copy only' }).type, 'span');
  await act(async () => { renderer.root.findByProps({ 'aria-label': 'Add Red to active Hand' }).props.onClick(); await Promise.resolve(); });
  const committed = adapter.commands.at(-1).payload.record.value;
  assert.equal(committed.collections[hand.id].members[0].entityId, 'red');
  await act(async () => renderer.unmount());
});

test('cancelled pointer and native drags cannot strand a held card', async () => {
  function Probe() { const pickup = useOvercardPickup(); return createElement('output', { 'data-held': pickup.held?.entity.entityId ?? 'none' }); }
  const adapter = new InMemoryOvercardAdapter();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter }, createElement('div', null, createElement(OvercardPickupActions, { entity: red, surfaceId: 'builder', actor: 'calder' }), createElement(Probe)))); await Promise.resolve(); });
  const source = renderer.root.findByProps({ draggable: true });
  const capture = [];
  const currentTarget = { setPointerCapture: (id) => capture.push(`set:${id}`), releasePointerCapture: (id) => capture.push(`release:${id}`) };
  source.props.onPointerDown({ pointerId: 7, clientX: 10, clientY: 10, currentTarget });
  source.props.onPointerMove({ pointerId: 7, clientX: 12, clientY: 12 });
  source.props.onPointerUp({ pointerId: 7, clientX: 12, clientY: 12, currentTarget });
  assert.equal(renderer.root.findByType('output').props['data-held'], 'none');
  assert.deepEqual(capture, ['set:7', 'release:7']);
  await act(async () => source.props.onDragStart({ dataTransfer: { setData() {}, effectAllowed: '' } }));
  assert.equal(renderer.root.findByType('output').props['data-held'], 'red');
  await act(async () => source.props.onDragEnd());
  assert.equal(renderer.root.findByType('output').props['data-held'], 'none');
  source.props.onPointerDown({ pointerId: 8, clientX: 0, clientY: 0, currentTarget });
  source.props.onPointerMove({ pointerId: 8, clientX: 20, clientY: 0 });
  source.props.onLostPointerCapture();
  source.props.onPointerUp({ pointerId: 8, clientX: 20, clientY: 0, currentTarget });
  assert.equal(renderer.root.findByType('output').props['data-held'], 'none');
  await act(async () => renderer.unmount());
});
