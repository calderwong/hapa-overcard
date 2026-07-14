import assert from 'node:assert/strict';
import test from 'node:test';
import { applySpatialCommand, createPlacementLedger, layoutPose } from '../dist/core/index.js';

const at = '2026-07-10T00:00:00.000Z';
const entity = (id) => ({ schema: 'hapa.entity-ref.v2', sourceSystem: 'test', entityType: 'card', entityId: id, availability: 'available', label: id });
const context = (state, id) => ({ surfaceId: 'nexus', actor: 'test', at, id, provenance: { source: 'test', actor: 'test', createdAt: at, traceId: id }, state });

test('CSS and Three projections share serializable place, nudge, layout, and recover commands', () => {
  let state = createPlacementLedger();
  let result = applySpatialCommand(state, { type: 'entity.place', entity: entity('red'), pose: { x: 9999, y: 9999, z: 4, scale: 1 } }, context(state, 'place'));
  state = result.receipt.state;
  const placementId = result.receipt.changedPlacements[0];
  assert.equal(result.command.operations[0].type, 'placement.upsert');
  result = applySpatialCommand(state, { type: 'placement.nudge', placementId, delta: { x: -10, z: 6 } }, context(state, 'nudge'));
  state = result.receipt.state;
  assert.equal(state.placements[placementId].destination.pose.z, 10);
  result = applySpatialCommand(state, { type: 'surface.layout', preset: 'fan' }, context(state, 'fan'));
  state = result.receipt.state;
  assert.deepEqual(state.placements[placementId].destination.pose, layoutPose('fan', 0, 1));
  result = applySpatialCommand(state, { type: 'surface.recover' }, context(state, 'recover'));
  assert.equal(result.receipt.state.placements[placementId].destination.zoneId, 'recovered');
  assert.doesNotThrow(() => JSON.stringify(result.command));
});

test('Formation application is deterministic and does not persist renderer state', () => {
  const formation = { schema: 'hapa.formation.v2', id: 'squad', name: 'Squad', revision: 1, author: { ...entity('author'), entityType: 'avatar' }, createdAt: at, updatedAt: at, status: 'draft', members: [{ entity: entity('red'), role: 'lead', pose: { x: 10, y: 20, z: 3 } }], groups: [], bindings: [], projections: {} };
  const state = createPlacementLedger();
  const first = applySpatialCommand(state, { type: 'formation.apply', formation }, context(state, 'formation'));
  const second = applySpatialCommand(state, { type: 'formation.apply', formation }, context(state, 'formation'));
  assert.deepEqual(first.command, second.command);
  assert.equal(JSON.stringify(first.command).includes('camera'), false);
  assert.equal(first.receipt.state.placements['formation:squad:test:card:red'].destination.pose.x, 10);
});
