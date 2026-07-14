import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { createPlacementLedger } from '../dist/core/index.js';
import { OvercardHostSlots, OvercardProvider } from '../dist/react/index.js';
import { createTestEntity, InMemoryOvercardAdapter } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const at = '2026-07-10T00:00:00.000Z';
const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
const target = { id: 'hell-week', nodeId: 'builder', hostId: 'hell-week', processId: 'hell-week', label: 'Hell Week', accepts: ['avatar'] };
const slots = [{ id: 'operator', label: 'Operator', accepts: ['avatar'], capacity: 1, effect: 'authority', requiredPermissions: ['hell-week.run'] }];
class PlacementAdapter {
  constructor(placement) { this.snapshot = { revision: 1, placement }; this.listeners = new Set(); }
  async load() { return structuredClone(this.snapshot); }
  async commit(command) { this.snapshot = { revision: this.snapshot.revision + 1, placement: structuredClone(command.payload.record.value) }; for (const listener of this.listeners) listener(structuredClone(this.snapshot)); return structuredClone(this.snapshot); }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
}

test('slot UI distinguishes staged responsibility, exposes evidence, and always offers return', async () => {
  const placement = { schema: 'hapa.placement.v2', id: 'p1', entity: red, operation: 'stage', origin: null, destination: { surfaceId: 'hell-week', zoneId: 'host-slots', slotId: 'operator', nodeId: 'builder' }, status: 'staged', revision: 1, updatedAt: at, updatedBy: 'test', provenance: { source: 'test', actor: 'test', createdAt: at, traceId: 'p1' } };
  const attachment = { schema: 'hapa.attachment.v1', id: 'a1', entity: red, host: { nodeId: 'builder', hostId: 'hell-week', processId: 'hell-week', socketId: 'operator' }, mode: 'responsibility', status: 'staged', placementId: 'p1', revision: 1, createdAt: at, createdBy: 'test', updatedAt: at, provenance: { source: 'test', actor: 'test', createdAt: at, traceId: 'a1' } };
  const ledger = createPlacementLedger({ placements: [placement], attachments: [attachment] });
  const adapter = new InMemoryOvercardAdapter({ revision: 1, placement: ledger });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: { placement: ledger } }, createElement(OvercardHostSlots, { target, slots, actor: 'calder', runtime: { health: 'degraded', input: 'Red memory + deck', output: 'Hell Week run', effectiveContext: ['avatar:red'], fallback: 'pause' } }))); await Promise.resolve(); });
  assert.equal(renderer.root.findByProps({ children: 'Request authority' }).type, 'button');
  assert.equal(renderer.root.findByProps({ children: 'Detach + return' }).type, 'button');
  assert.ok(renderer.root.findAllByProps({ children: 'responsibility; staged; position 1' }).length);
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Hell Week attachments' }).props['data-health'], 'degraded');
  assert.equal(renderer.root.findByProps({ 'data-attachment-status': 'staged' }).props['data-attachment-mode'], 'responsibility');
  await act(async () => renderer.root.findByProps({ children: 'Inspect' }).props.onClick());
  assert.ok(renderer.root.findAllByProps({ children: 'Red memory + deck' }).length);
  assert.ok(renderer.root.findAllByProps({ children: 'degraded' }).length);
  await act(async () => renderer.unmount());
});

test('authority remains staged when the host does not grant a binding', async () => {
  const adapter = new InMemoryOvercardAdapter({ revision: 0, placement: createPlacementLedger() });
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter },
      createElement(OvercardHostSlots, { target, slots, actor: 'calder', held: red, requestResponsibility: async () => null })));
    await Promise.resolve();
  });
  assert.match(renderer.root.findByProps({ 'aria-label': 'Stage Red in Operator' }).parent.props.className, /hapa-overcard-slot/);
  await act(async () => renderer.unmount());
});

test('stack reorder, detach/return, Undo, replacement preview, and MIME drop paths remain reversible', async () => {
  const blue = createTestEntity({ entityType: 'avatar', entityId: 'blue', label: 'Blue' });
  const placement = (id, entity, slotId) => ({ schema: 'hapa.placement.v2', id, entity, operation: 'stage', origin: null, destination: { surfaceId: 'hell-week', zoneId: 'host-slots', slotId, nodeId: 'builder' }, status: 'staged', revision: 1, updatedAt: at, updatedBy: 'test', provenance: { source: 'test', actor: 'test', createdAt: at, traceId: id } });
  const attachment = (id, entity, placementId) => ({ schema: 'hapa.attachment.v1', id, entity, host: { nodeId: 'builder', hostId: 'hell-week', processId: 'hell-week', socketId: 'context' }, mode: 'process-context', status: 'staged', placementId, revision: 1, createdAt: at, createdBy: 'test', updatedAt: at, provenance: { source: 'test', actor: 'test', createdAt: at, traceId: id } });
  const ledger = createPlacementLedger({ placements: [placement('p-red', red, 'context:0'), placement('p-blue', blue, 'context:1')], attachments: [attachment('a-red', red, 'p-red'), attachment('a-blue', blue, 'p-blue')] });
  const adapter = new PlacementAdapter(ledger);
  const contextSlots = [{ id: 'context', label: 'Context', accepts: ['avatar'], capacity: 2, effect: 'context' }];
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot: adapter.snapshot }, createElement(OvercardHostSlots, { target, slots: contextSlots, actor: 'calder', held: createTestEntity({ entityType: 'avatar', entityId: 'green', label: 'Green' }) }))); await Promise.resolve(); });
  assert.equal(renderer.root.findByProps({ children: 'Replace first + return it' }).type, 'button');
  assert.equal(typeof renderer.root.findByProps({ children: 'Replace first + return it' }).props.onDrop, 'function');
  await act(async () => { renderer.root.findByProps({ 'aria-label': 'Move Red later' }).props.onClick(); await Promise.resolve(); });
  assert.deepEqual(adapter.snapshot.placement.orders['hell-week::host-slots'], ['p-blue', 'p-red']);
  await act(async () => { renderer.root.findAllByProps({ children: 'Detach + return' })[1].props.onClick(); await Promise.resolve(); });
  assert.equal(Object.keys(adapter.snapshot.placement.attachments).length, 1);
  assert.equal(Object.values(adapter.snapshot.placement.placements).some((item) => item.destination?.surfaceId === 'overcard-hand'), true);
  await act(async () => { renderer.root.findByProps({ children: 'Undo' }).props.onClick(); await Promise.resolve(); });
  assert.equal(Object.keys(adapter.snapshot.placement.attachments).length, 2);
  await act(async () => renderer.unmount());
});
