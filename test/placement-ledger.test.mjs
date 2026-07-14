import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  commitPlacementCommand,
  createAttachCommand,
  createDetachCommand,
  createPlacementLedger,
  createRecoverAllCommand,
  createReplaceCommand,
  createReturnCommand,
  PlacementLedgerError,
  previewPlacementCommand,
  rejectPlacementPreview,
} from '../dist/core/index.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));
const at = '2026-07-11T07:00:00.000Z';
const provenance = { source: 'placement-test', actor: 'calder', createdAt: at, traceId: 'placement-trace' };

function command(state, id, operations) {
  return { schema: 'hapa.placement-command.v1', id, expectedLedgerRevision: state.revision, actor: 'calder', at, provenance: { ...provenance, traceId: id }, operations };
}

function placement(id, entity, destination, operation = 'move') {
  return {
    ...structuredClone(fixtures.placement),
    id,
    entity: structuredClone(entity),
    rendererId: entity.entityType === 'avatar' ? 'avatar-builder-avatar' : 'hapa-card-face',
    operation,
    destination: structuredClone(destination),
    status: 'active',
    revision: 1,
    expectedRevision: 0,
    updatedAt: at,
    provenance: { ...fixtures.placement.provenance, createdAt: at },
  };
}

test('preview, atomic commit, explicit rejection, detach, and inverse are serializable and replayable', () => {
  const state = createPlacementLedger();
  const placed = placement('red-menu', fixtures.entities.red, fixtures.placement.destination, 'stage');
  const attached = { ...structuredClone(fixtures.attachment), placementId: placed.id, rendererId: 'avatar-builder-avatar', updatedAt: at };
  const proposed = command(state, 'stage-red', [
    { type: 'placement.upsert', placement: placed },
    { type: 'attachment.upsert', attachment: attached, expectedRevision: 0 },
  ]);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(proposed)));
  const preview = previewPlacementCommand(state, proposed);
  assert.equal(preview.accepted, true);
  const rejection = rejectPlacementPreview(preview, { actor: 'calder', at, reason: 'Try another avatar.' });
  assert.equal(rejection.commandHash, preview.commandHash);
  assert.deepEqual(state, createPlacementLedger());

  const committed = commitPlacementCommand(state, proposed);
  assert.equal(committed.state.revision, 1);
  assert.ok(committed.state.placements[placed.id]);
  assert.ok(committed.state.attachments[attached.id]);
  const undone = commitPlacementCommand(committed.state, committed.inverse);
  assert.deepEqual(undone.state.placements, {});
  assert.deepEqual(undone.state.attachments, {});

  const seeded = commitPlacementCommand(state, proposed).state;
  const detach = createDetachCommand({ state: seeded, id: 'detach-red', attachmentId: attached.id, actor: 'calder', at, provenance });
  const detached = commitPlacementCommand(seeded, detach);
  assert.equal(detached.state.attachments[attached.id], undefined);
  assert.ok(commitPlacementCommand(detached.state, detached.inverse).state.attachments[attached.id]);
});

test('replace returns the displaced card, detaches its context, and undo restores the exact semantic layout', () => {
  const redPlacement = placement('red-menu', fixtures.entities.red, fixtures.placement.destination, 'stage');
  const redAttachment = { ...structuredClone(fixtures.attachment), placementId: redPlacement.id, updatedAt: at };
  const state = createPlacementLedger({ placements: [redPlacement], attachments: [redAttachment] });
  const cardPlacement = placement('card-menu', fixtures.entities.tarotCard, fixtures.placement.destination, 'stage');
  const cardAttachment = {
    ...structuredClone(redAttachment),
    id: 'attachment-card-hell-week',
    entity: structuredClone(fixtures.entities.tarotCard),
    placementId: cardPlacement.id,
    mode: 'process-context',
    bindingId: undefined,
  };
  delete cardAttachment.bindingId;
  const returnedAddress = { surfaceId: 'global-hand', zoneId: fixtures.collection.id, order: 0 };
  const replace = createReplaceCommand({
    state, id: 'replace-red-with-card', placement: cardPlacement, displacedDestination: returnedAddress,
    attachment: cardAttachment, actor: 'calder', at, provenance,
  });
  const replaced = commitPlacementCommand(state, replace);
  assert.deepEqual(replaced.state.placements[redPlacement.id].destination, returnedAddress);
  assert.deepEqual(replaced.state.placements[cardPlacement.id].destination, fixtures.placement.destination);
  assert.equal(replaced.state.attachments[redAttachment.id], undefined);
  assert.ok(replaced.state.attachments[cardAttachment.id]);

  const restored = commitPlacementCommand(replaced.state, replaced.inverse).state;
  assert.deepEqual(restored.placements[redPlacement.id].destination, fixtures.placement.destination);
  assert.equal(restored.placements[cardPlacement.id], undefined);
  assert.ok(restored.attachments[redAttachment.id]);
  assert.equal(restored.attachments[cardAttachment.id], undefined);
});

test('Return Home, Return to Hand, Recover All, and zone reorder are atomic and invertible', () => {
  const first = placement('red-field', fixtures.entities.red, { surfaceId: 'tarot-field', zoneId: 'spread', order: 0 });
  const second = placement('card-field', fixtures.entities.tarotCard, { surfaceId: 'tarot-field', zoneId: 'spread', order: 1 }, 'copy');
  let state = createPlacementLedger({ placements: [first, second] });

  const handAddress = { surfaceId: 'global-hand', zoneId: fixtures.collection.id, order: 0 };
  const returned = commitPlacementCommand(state, createReturnCommand({ state, id: 'return-red-to-hand', placementId: first.id, destination: handAddress, actor: 'calder', at, provenance }));
  assert.deepEqual(returned.state.placements[first.id].destination, handAddress);
  state = commitPlacementCommand(returned.state, returned.inverse).state;
  assert.equal(state.placements[first.id].destination.surfaceId, 'tarot-field');

  const reordered = commitPlacementCommand(state, command(state, 'reverse-spread', [{
    type: 'zone.reorder', address: { surfaceId: 'tarot-field', zoneId: 'spread' }, placementIds: [second.id, first.id],
  }]));
  assert.deepEqual(reordered.state.orders['tarot-field::spread'], [second.id, first.id]);
  state = commitPlacementCommand(reordered.state, reordered.inverse).state;
  assert.deepEqual(state.orders['tarot-field::spread'], [first.id, second.id]);

  const recover = createRecoverAllCommand({
    state, id: 'recover-all-tarot', surfaceId: 'tarot-field',
    destinations: {
      [first.id]: { ...handAddress, order: 0 },
      [second.id]: { ...handAddress, order: 1 },
    },
    actor: 'calder', at, provenance,
  });
  const recovered = commitPlacementCommand(state, recover);
  assert.equal(Object.values(recovered.state.placements).every((item) => item.destination.surfaceId === 'global-hand'), true);
  const unrecovered = commitPlacementCommand(recovered.state, recovered.inverse).state;
  assert.equal(Object.values(unrecovered.placements).every((item) => item.destination.surfaceId === 'tarot-field'), true);
});

test('slot conflicts, stale revisions, linked deletes, responsibility activation, and renderer-local state fail closed', () => {
  const redPlacement = placement('red-menu', fixtures.entities.red, fixtures.placement.destination, 'stage');
  const redAttachment = { ...structuredClone(fixtures.attachment), placementId: redPlacement.id, updatedAt: at };
  const state = createPlacementLedger({ placements: [redPlacement], attachments: [redAttachment] });
  const conflicting = placement('card-menu', fixtures.entities.tarotCard, fixtures.placement.destination, 'copy');
  const conflictPreview = previewPlacementCommand(state, command(state, 'conflict', [{ type: 'placement.upsert', placement: conflicting }]));
  assert.equal(conflictPreview.accepted, false);
  assert.equal(conflictPreview.issues[0].code, 'slot_conflict');

  assert.throws(() => commitPlacementCommand(state, { ...command(state, 'stale', [{ type: 'placement.upsert', placement: conflicting }]), expectedLedgerRevision: 99 }), (error) => error instanceof PlacementLedgerError && error.code === 'revision_conflict');
  assert.throws(() => commitPlacementCommand(state, command(state, 'linked-delete', [{ type: 'placement.remove', placementId: redPlacement.id, expectedRevision: 1 }])), (error) => error.code === 'linked_attachment');

  const unsafe = structuredClone(redPlacement);
  unsafe.camera = { zoom: 2 };
  assert.equal(previewPlacementCommand(createPlacementLedger(), command(createPlacementLedger(), 'unsafe', [{ type: 'placement.upsert', placement: unsafe }])).issues[0].code, 'non_portable');

  const activeWithoutBinding = { ...structuredClone(redAttachment), id: 'unsafe-responsibility', status: 'active' };
  delete activeWithoutBinding.bindingId;
  const responsibilityState = createPlacementLedger({ placements: [redPlacement] });
  assert.throws(() => commitPlacementCommand(responsibilityState, createAttachCommand({ state: responsibilityState, id: 'unsafe-attach', attachment: activeWithoutBinding, actor: 'calder', at, provenance })), /explicit binding id/);
});
