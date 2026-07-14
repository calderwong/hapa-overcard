import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyCollectionCommand,
  commitPlacementCommand,
  createCollectionLedger,
  createPlacementLedger,
} from '../dist/core/index.js';
import { FileOvercardRepository, startOvercardServer } from '../dist/host/index.js';
import { createAvatarBuilderOvercardAdapter } from '../../hapa-avatar-builder/src/overcard/hostAdapter.js';
import { createDevProtoOvercardAdapter } from '../../hapa-dev-proto/src/overcard/canonicalAdapter.ts';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));
const at = '2026-07-11T16:00:00.000Z';
const token = 'two-app-token';
const emptyJson = `data:application/json,${encodeURIComponent(JSON.stringify({ entities: [], targets: [] }))}`;

function upsert(id, kind, value) {
  return {
    schema: 'hapa.overcard-ui-command.v1', id, type: 'state.upsert', at,
    payload: { record: { kind, id: kind === 'collection-ledger' || kind === 'placement-ledger' ? 'canonical' : value.id, value } },
  };
}

function provenance(traceId, actor = 'two-app-test') {
  return { source: 'two-app-consumer-e2e', actor, createdAt: at, traceId };
}

function builderAdapter(baseUrl) {
  return createAvatarBuilderOvercardAdapter({
    baseUrl, token, actor: 'hapa-avatar-builder-e2e', reconnect: { initialMs: 25, maxMs: 75 },
    catalogUrl: emptyJson, hostTargetsUrl: emptyJson,
  });
}

function devAdapter(baseUrl) {
  return createDevProtoOvercardAdapter({ baseUrl, token, actor: 'hapa-dev-proto-e2e', reconnect: { initialMs: 25, maxMs: 75 } });
}

async function waitFor(predicate, message, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

test('real Builder and Dev Proto consumers preserve Hand, slots, formations, reconnects, and conflicts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-two-app-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = { eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') };
  let repository = await FileOvercardRepository.open(paths);
  let running = await startOvercardServer({ repository, token, nodeId: 'two-app-host' });
  t.after(async () => { try { await running.close(); } catch {} });
  const port = Number(new URL(running.url).port);
  const builder = builderAdapter(running.url);
  const dev = devAdapter(running.url);
  assert.equal((await builder.load()).revision, 0);
  assert.equal((await dev.load()).revision, 0);

  // Builder creates the shared Hand and adds Avatar, Card, and Deck members.
  const hand = { ...structuredClone(fixtures.collection), members: [fixtures.entities.red, fixtures.entities.tarotCard, fixtures.entities.deck], revision: 5, updatedAt: at };
  const builderHand = createCollectionLedger([hand]);
  await builder.commit(upsert('builder-create-hand', 'collection-ledger', builderHand));
  const devHandPatch = await dev.load();
  assert.deepEqual(devHandPatch.collections, builderHand);

  // Dev Proto reorders the Hand and then removes a member with the canonical reducer.
  const reordered = applyCollectionCommand(devHandPatch.collections, {
    id: 'dev-reorder-hand', operation: 'reorder', collectionId: hand.id, expectedRevision: hand.revision,
    order: [fixtures.entities.deck, fixtures.entities.red, fixtures.entities.tarotCard].map((entity) => `${entity.sourceSystem}:${entity.entityType}:${entity.entityId}`),
    actor: 'hapa-dev-proto-e2e', at, provenance: provenance('dev-reorder-hand', 'hapa-dev-proto-e2e'),
  }).state;
  const removed = applyCollectionCommand(reordered, {
    id: 'dev-remove-card', operation: 'remove', entity: fixtures.entities.tarotCard, fromCollectionId: hand.id,
    expectedFromRevision: reordered.collections[hand.id].revision, actor: 'hapa-dev-proto-e2e', at,
    provenance: provenance('dev-remove-card', 'hapa-dev-proto-e2e'),
  }).state;
  await dev.commit(upsert('dev-update-hand', 'collection-ledger', removed));
  assert.deepEqual((await builder.load()).collections, removed);

  // Builder places and attaches an Avatar, Card, and Deck into real menu sockets.
  const placements = [fixtures.entities.red, fixtures.entities.tarotCard, fixtures.entities.deck].map((entity, index) => ({
    ...structuredClone(fixtures.placement), id: `placement-${entity.entityType}-hell-week`, entity: structuredClone(entity),
    rendererId: entity.entityType === 'avatar' ? 'avatar-builder-avatar' : 'hapa-card-face',
    destination: { surfaceId: 'hapa-avatar-builder', zoneId: 'menu', slotId: `hell-week:${entity.entityType === 'avatar' ? 'manager' : `context-${index}`}` },
    updatedAt: at, provenance: provenance(`placement-${entity.entityType}`),
  }));
  const attachments = placements.map((placement) => ({
    ...structuredClone(fixtures.attachment), id: `attachment-${placement.entity.entityType}-hell-week`, entity: structuredClone(placement.entity),
    placementId: placement.id, host: { nodeId: 'hapa-dev-proto', hostId: 'hell-week', processId: 'hell-week', socketId: placement.entity.entityType === 'avatar' ? 'manager' : 'context' },
    mode: placement.entity.entityType === 'avatar' ? 'responsibility' : 'process-context', role: placement.entity.entityType === 'avatar' ? 'manager' : 'context',
    ...(placement.entity.entityType === 'avatar' ? { bindingId: fixtures.binding.id } : { bindingId: undefined }),
    updatedAt: at, provenance: provenance(`attachment-${placement.entity.entityType}`),
  })).map((attachment) => { if (attachment.bindingId === undefined) delete attachment.bindingId; return attachment; });
  let placementLedger = createPlacementLedger({ placements, attachments });
  await builder.commit(upsert('builder-place-menu-context', 'placement-ledger', placementLedger));
  assert.deepEqual((await dev.load()).placement, placementLedger);

  // Dev detaches the card and returns it to Hand in one atomic canonical transaction.
  const cardPlacement = placements[1];
  const cardAttachment = attachments[1];
  placementLedger = commitPlacementCommand(placementLedger, {
    schema: 'hapa.placement-command.v1', id: 'dev-return-card-to-hand', expectedLedgerRevision: placementLedger.revision,
    actor: 'hapa-dev-proto-e2e', at, provenance: provenance('dev-return-card-to-hand', 'hapa-dev-proto-e2e'), operations: [
      { type: 'attachment.remove', attachmentId: cardAttachment.id, expectedRevision: cardAttachment.revision },
      { type: 'placement.upsert', placement: { ...structuredClone(cardPlacement), destination: { surfaceId: 'global-hand', zoneId: hand.id, order: 2 }, status: 'active', expectedRevision: cardPlacement.revision, updatedAt: at, updatedBy: 'hapa-dev-proto-e2e' } },
    ],
  }).state;
  await dev.commit(upsert('dev-return-menu-card', 'placement-ledger', placementLedger));
  assert.deepEqual((await builder.load()).placement, placementLedger);

  // Formation and responsibility semantics survive the independently packaged consumers exactly.
  await builder.commit(upsert('builder-save-formation', 'formation', fixtures.formation));
  await builder.commit(upsert('builder-save-binding', 'responsibility-binding', fixtures.binding));
  const semantic = await dev.load();
  assert.deepEqual(semantic.formations[fixtures.formation.id], fixtures.formation);
  assert.deepEqual(semantic.responsibilityBindings[fixtures.binding.id], fixtures.binding);
  assert.deepEqual(semantic.formations[fixtures.formation.id].members.map(({ entity, role, groupId, zone, pose }) => ({ entity, role, groupId, zone, pose })), fixtures.formation.members);
  assert.deepEqual(semantic.responsibilityBindings[fixtures.binding.id].provenance, fixtures.binding.provenance);

  // A real SSE subscriber disconnects, reconnects after host restart, and receives the next event.
  let latestDevPatch;
  const streamAbort = new AbortController();
  dev.subscribe((patch) => { latestDevPatch = patch; }, streamAbort.signal);
  await running.close();
  await assert.rejects(builder.commit(upsert('builder-offline-formation', 'formation', { ...fixtures.formation, id: 'formation-offline', name: 'Rejected Offline Formation' })), (error) => error.code === 'overcard_unavailable');
  assert.deepEqual(builder.pendingCommands(), []);
  repository = await FileOvercardRepository.open(paths);
  running = await startOvercardServer({ repository, token, nodeId: 'two-app-host-restarted', port });
  await builder.load();
  await builder.commit(upsert('builder-retry-formation', 'formation', { ...fixtures.formation, id: 'formation-offline', name: 'Explicitly Retried Formation' }));
  await waitFor(() => latestDevPatch?.formations?.['formation-offline'], 'Dev Proto did not reconnect and receive the queued Builder formation.');
  assert.equal(latestDevPatch.formations['formation-offline'].name, 'Explicitly Retried Formation');
  streamAbort.abort();

  // Both consumers edit from the same revision: stale write conflicts visibly, then explicit rebase converges.
  await builder.load();
  await dev.load();
  await builder.commit(upsert('builder-concurrent-a', 'formation', { ...fixtures.formation, id: 'formation-concurrent-a', name: 'Builder Concurrent A' }));
  await assert.rejects(dev.commit(upsert('dev-concurrent-b', 'formation', { ...fixtures.formation, id: 'formation-concurrent-b', name: 'Dev Concurrent B' })), (error) => error.code === 'overcard_conflict');
  const conflict = dev.pendingCommands().find((entry) => entry.commandId === 'dev-concurrent-b');
  assert.equal(conflict.status, 'conflict');
  await dev.retryPending(conflict.queueId, { rebase: true });
  const converged = await builder.load();
  assert.equal(converged.formations['formation-concurrent-a'].name, 'Builder Concurrent A');
  assert.equal(converged.formations['formation-concurrent-b'].name, 'Dev Concurrent B');
  assert.deepEqual(dev.pendingCommands(), []);

  await running.close();
});
