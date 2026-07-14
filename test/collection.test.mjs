import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  applyCollectionCommand,
  CollectionMutationError,
  commandFromHeldEntity,
  createCollectionLedger,
  pickUpEntity,
  setActiveHand,
} from '../dist/core/index.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));
const at = '2026-07-11T06:00:00.000Z';

function provenance(traceId) {
  return { source: 'collection-test', actor: 'calder', createdAt: at, traceId };
}

function collections() {
  const personal = structuredClone(fixtures.collection);
  const avatar = {
    ...structuredClone(personal),
    id: 'avatar:red:hand',
    sourceSystem: 'hapa-avatar-builder',
    owner: { kind: 'avatar', id: 'red-reaper' },
    name: "Red's Hand",
    members: [],
    revision: 1,
  };
  const personalDeck = {
    ...structuredClone(personal),
    id: 'operator:calder:working-deck',
    kind: 'deck',
    name: 'Working Deck',
    members: [],
    revision: 1,
  };
  return { personal, avatar, personalDeck };
}

function identity(entity) {
  return `${entity.sourceSystem}:${entity.entityType}:${entity.entityId}`;
}

test('one durable personal Hand can be active in both apps while avatar Hands stay scoped', () => {
  const { personal, avatar } = collections();
  let state = createCollectionLedger([personal, avatar]);
  const devProto = setActiveHand(state, {
    surfaceId: 'hapa-dev-proto', collectionId: personal.id, expectedRevision: 0, actor: 'calder', at, provenance: provenance('active-dev-proto'),
  });
  state = devProto.state;
  const builder = setActiveHand(state, {
    surfaceId: 'hapa-avatar-builder', collectionId: personal.id, expectedRevision: 0, actor: 'calder', at, provenance: provenance('active-builder'),
  });
  state = builder.state;
  assert.equal(state.activeHands['hapa-dev-proto'].collectionId, personal.id);
  assert.equal(state.activeHands['hapa-avatar-builder'].collectionId, personal.id);

  const avatarSelection = setActiveHand(state, {
    surfaceId: 'hapa-avatar-builder', collectionId: avatar.id, expectedRevision: 1, actor: 'calder', at, provenance: provenance('active-red'),
  });
  assert.deepEqual(avatarSelection.preference.owner, avatar.owner);
  assert.equal(avatarSelection.state.activeHands['hapa-dev-proto'].collectionId, personal.id);
  assert.equal(avatarSelection.state.collections[personal.id].sourceSystem, 'hapa-overcard');
  assert.equal(avatarSelection.state.collections[avatar.id].sourceSystem, 'hapa-avatar-builder');
  const restored = setActiveHand(avatarSelection.state, avatarSelection.inverse);
  assert.equal(restored.preference.collectionId, personal.id);
});

test('held cards are transient and source removal happens only after an accepted lend commit', () => {
  const { personal, avatar } = collections();
  const state = createCollectionLedger([personal, avatar]);
  const before = structuredClone(state);
  const red = personal.members[0];
  const held = pickUpEntity({ entity: red, surfaceId: 'hapa-dev-proto', originCollectionId: personal.id, actor: 'calder', at });
  assert.equal(held.transient, true);
  assert.deepEqual(state, before);

  const command = commandFromHeldEntity(held, {
    id: 'lend-red', operation: 'lend', toCollectionId: avatar.id, actor: 'calder', at,
    expectedFromRevision: personal.revision, expectedToRevision: avatar.revision, provenance: provenance('lend-red'),
  });
  assert.deepEqual(state, before);
  const receipt = applyCollectionCommand(state, command);
  assert.equal(receipt.state.collections[personal.id].members.some((item) => identity(item) === identity(red)), false);
  assert.equal(receipt.state.collections[avatar.id].members.some((item) => identity(item) === identity(red)), true);
  assert.ok(Object.values(receipt.state.custody).some((item) => item.kind === 'loaned' && item.returnCollectionId === personal.id));

  const returned = applyCollectionCommand(receipt.state, receipt.inverse);
  assert.deepEqual(returned.state.collections[personal.id].members.map(identity), personal.members.map(identity));
  assert.deepEqual(returned.state.collections[avatar.id].members, []);
  assert.deepEqual(returned.state.custody, {});
});

test('copy, move, assign, return, remove inverse, and reorder are replayable', () => {
  const { personal, avatar, personalDeck } = collections();
  let state = createCollectionLedger([personal, avatar, personalDeck]);
  const red = personal.members[0];

  const copied = applyCollectionCommand(state, {
    id: 'copy-red', operation: 'copy', entity: red, fromCollectionId: personal.id, toCollectionId: personalDeck.id,
    expectedFromRevision: 4, expectedToRevision: 1, actor: 'calder', at, provenance: provenance('copy-red'),
  });
  assert.equal(copied.state.collections[personal.id].revision, 4);
  const uncopied = applyCollectionCommand(copied.state, copied.inverse);
  assert.deepEqual(uncopied.state.collections[personalDeck.id].members, []);

  const assigned = applyCollectionCommand(state, {
    id: 'assign-red', operation: 'assign', entity: red, fromCollectionId: personal.id, toCollectionId: avatar.id,
    expectedFromRevision: 4, expectedToRevision: 1, actor: 'calder', at, provenance: provenance('assign-red'),
  });
  assert.ok(Object.values(assigned.state.custody).some((item) => item.kind === 'assigned'));
  const unassigned = applyCollectionCommand(assigned.state, assigned.inverse);
  assert.deepEqual(unassigned.state.collections[personal.id].members.map(identity), personal.members.map(identity));

  const moved = applyCollectionCommand(state, {
    id: 'move-red', operation: 'move', entity: red, fromCollectionId: personal.id, toCollectionId: personalDeck.id,
    expectedFromRevision: 4, expectedToRevision: 1, actor: 'calder', at, provenance: provenance('move-red'),
  });
  const unmoved = applyCollectionCommand(moved.state, moved.inverse);
  assert.deepEqual(unmoved.state.collections[personal.id].members.map(identity), personal.members.map(identity));

  const order = [...personal.members].reverse().map(identity);
  const reordered = applyCollectionCommand(state, {
    id: 'reorder-personal', operation: 'reorder', collectionId: personal.id, expectedRevision: 4,
    order, actor: 'calder', at, provenance: provenance('reorder-personal'),
  });
  assert.deepEqual(reordered.state.collections[personal.id].members.map(identity), order);
  const restored = applyCollectionCommand(reordered.state, reordered.inverse);
  assert.deepEqual(restored.state.collections[personal.id].members.map(identity), personal.members.map(identity));
});

test('capacity, duplicates, revision conflicts, owner scope, and invalid return fail without mutation', () => {
  const { personal, avatar, personalDeck } = collections();
  avatar.capacity = 1;
  avatar.members = [structuredClone(personal.members[1])];
  const state = createCollectionLedger([personal, avatar, personalDeck]);
  const before = structuredClone(state);
  const red = personal.members[0];
  const base = {
    id: 'rejected', entity: red, fromCollectionId: personal.id, toCollectionId: avatar.id,
    expectedFromRevision: 4, expectedToRevision: 1, actor: 'calder', at, provenance: provenance('rejected'),
  };
  assert.throws(() => applyCollectionCommand(state, { ...base, operation: 'lend' }), (error) => error instanceof CollectionMutationError && error.code === 'capacity');
  assert.deepEqual(state, before);

  const duplicateState = createCollectionLedger([personal, { ...avatar, members: [structuredClone(red)], capacity: 2 }]);
  assert.throws(() => applyCollectionCommand(duplicateState, { ...base, operation: 'lend' }), (error) => error.code === 'duplicate');
  assert.throws(() => applyCollectionCommand(state, { ...base, operation: 'lend', expectedFromRevision: 99 }), (error) => error.code === 'revision_conflict');
  assert.throws(() => applyCollectionCommand(state, { ...base, operation: 'move' }), (error) => error.code === 'owner_scope');
  assert.throws(() => applyCollectionCommand(state, { ...base, operation: 'return' }), (error) => error.code === 'capacity' || error.code === 'owner_scope');
});
