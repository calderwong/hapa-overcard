import {
  SCHEMAS,
  validateCanonical,
  type EntityCollection,
  type EntityRef,
} from './contracts';

export type CollectionOperation = 'move' | 'copy' | 'assign' | 'lend' | 'return' | 'remove' | 'reorder';

export interface CollectionProvenance {
  source: string;
  actor: string;
  createdAt: string;
  traceId: string;
}

export interface CollectionLedgerState {
  schema: 'hapa.collection-ledger.v1';
  collections: Record<string, EntityCollection>;
  custody: Record<string, CustodyRecord>;
  activeHands: Record<string, ActiveHandPreference>;
}

export interface CustodyRecord {
  kind: 'assigned' | 'loaned';
  entityKey: string;
  collectionId: string;
  returnCollectionId: string;
  actor: string;
  createdAt: string;
  provenance: CollectionProvenance;
}

export interface ActiveHandPreference {
  surfaceId: string;
  collectionId: string | null;
  owner: EntityCollection['owner'] | null;
  revision: number;
  updatedAt: string;
  updatedBy: string;
  provenance: CollectionProvenance;
}

export interface ActiveHandCommand {
  surfaceId: string;
  collectionId: string | null;
  expectedRevision: number;
  actor: string;
  at: string;
  provenance: CollectionProvenance;
}

interface MutationBase {
  id: string;
  operation: CollectionOperation;
  actor: string;
  at: string;
  provenance: CollectionProvenance;
}

export interface TransferCollectionCommand extends MutationBase {
  operation: 'move' | 'copy' | 'assign' | 'lend' | 'return' | 'remove';
  entity: EntityRef;
  fromCollectionId?: string;
  toCollectionId?: string;
  expectedFromRevision?: number;
  expectedToRevision?: number;
  destinationOrder?: string[];
}

export interface ReorderCollectionCommand extends MutationBase {
  operation: 'reorder';
  collectionId: string;
  expectedRevision: number;
  order: string[];
}

export type CollectionCommand = TransferCollectionCommand | ReorderCollectionCommand;

export interface CollectionMutationReceipt {
  id: string;
  operation: CollectionOperation;
  state: CollectionLedgerState;
  changedCollections: Record<string, { beforeRevision: number; afterRevision: number }>;
  inverse: CollectionCommand;
  provenance: CollectionProvenance;
}

export interface TransientHeldEntity {
  transient: true;
  entity: EntityRef;
  surfaceId: string;
  originCollectionId?: string;
  pickedUpAt: string;
  pickedUpBy: string;
}

export class CollectionMutationError extends Error {
  constructor(readonly code: 'not_found' | 'revision_conflict' | 'capacity' | 'duplicate' | 'invalid_operation' | 'owner_scope', message: string) {
    super(message);
  }
}

export function createCollectionLedger(collections: readonly EntityCollection[] = []): CollectionLedgerState {
  const state: CollectionLedgerState = { schema: 'hapa.collection-ledger.v1', collections: {}, custody: {}, activeHands: {} };
  for (const collection of collections) {
    assertCollection(collection);
    if (state.collections[collection.id]) throw new CollectionMutationError('duplicate', `Duplicate collection id: ${collection.id}.`);
    assertNoDuplicateMembers(collection);
    state.collections[collection.id] = structuredClone(collection);
  }
  return state;
}

export function applyCollectionCommand(current: CollectionLedgerState, command: CollectionCommand): CollectionMutationReceipt {
  assertProvenance(command.provenance, command.actor, command.at);
  if (command.operation === 'reorder') return reorderCollection(current, command);
  return transferEntity(current, command);
}

export function setActiveHand(
  current: CollectionLedgerState,
  input: ActiveHandCommand,
): { state: CollectionLedgerState; preference: ActiveHandPreference; previous: ActiveHandPreference | null; inverse: ActiveHandCommand } {
  assertProvenance(input.provenance, input.actor, input.at);
  const collection = input.collectionId ? requireCollection(current, input.collectionId) : null;
  if (collection && collection.kind !== 'hand') throw new CollectionMutationError('invalid_operation', 'Only a Hand collection can be active.');
  if (collection?.activeForSurfaces && !collection.activeForSurfaces.includes(input.surfaceId)) {
    throw new CollectionMutationError('owner_scope', `Hand ${collection.id} is not enabled for surface ${input.surfaceId}.`);
  }
  const previous = current.activeHands[input.surfaceId] ?? null;
  const actualRevision = previous?.revision ?? 0;
  if (actualRevision !== input.expectedRevision) throw new CollectionMutationError('revision_conflict', `Expected active-Hand preference revision ${input.expectedRevision}, found ${actualRevision}.`);
  const preference: ActiveHandPreference = {
    surfaceId: input.surfaceId,
    collectionId: collection?.id ?? null,
    owner: collection ? structuredClone(collection.owner) : null,
    revision: actualRevision + 1,
    updatedAt: input.at,
    updatedBy: input.actor,
    provenance: structuredClone(input.provenance),
  };
  const state = structuredClone(current);
  state.activeHands[input.surfaceId] = preference;
  return {
    state,
    preference: structuredClone(preference),
    previous: previous ? structuredClone(previous) : null,
    inverse: {
      surfaceId: input.surfaceId,
      collectionId: previous?.collectionId ?? null,
      expectedRevision: preference.revision,
      actor: input.actor,
      at: input.at,
      provenance: inverseProvenance(input.provenance, input.at),
    },
  };
}

export function pickUpEntity(input: {
  entity: EntityRef;
  surfaceId: string;
  originCollectionId?: string;
  actor: string;
  at: string;
}): TransientHeldEntity {
  return {
    transient: true,
    entity: structuredClone(input.entity),
    surfaceId: input.surfaceId,
    ...(input.originCollectionId ? { originCollectionId: input.originCollectionId } : {}),
    pickedUpAt: input.at,
    pickedUpBy: input.actor,
  };
}

export function commandFromHeldEntity(
  held: TransientHeldEntity,
  input: {
    id: string;
    operation: Exclude<TransferCollectionCommand['operation'], 'remove'>;
    toCollectionId: string;
    actor: string;
    at: string;
    expectedFromRevision?: number;
    expectedToRevision: number;
    provenance: CollectionProvenance;
  },
): TransferCollectionCommand {
  return {
    id: input.id,
    operation: input.operation,
    entity: structuredClone(held.entity),
    ...(held.originCollectionId ? { fromCollectionId: held.originCollectionId } : {}),
    toCollectionId: input.toCollectionId,
    ...(input.expectedFromRevision === undefined ? {} : { expectedFromRevision: input.expectedFromRevision }),
    expectedToRevision: input.expectedToRevision,
    actor: input.actor,
    at: input.at,
    provenance: input.provenance,
  };
}

function transferEntity(current: CollectionLedgerState, command: TransferCollectionCommand): CollectionMutationReceipt {
  const source = command.fromCollectionId ? requireCollection(current, command.fromCollectionId) : undefined;
  let destinationId = command.toCollectionId;
  if (command.operation === 'return' && !destinationId && source) {
    destinationId = current.custody[custodyKey(source.id, command.entity)]?.returnCollectionId;
  }
  const destination = destinationId ? requireCollection(current, destinationId) : undefined;
  validateTransferShape(command.operation, source, destination);
  if (source && destination && source.id === destination.id) throw new CollectionMutationError('invalid_operation', 'Source and destination collections must differ.');
  if (source && destination && command.operation === 'move' && ownerKey(source.owner) !== ownerKey(destination.owner)) {
    throw new CollectionMutationError('owner_scope', 'Cross-owner moves must be expressed as assign or lend.');
  }
  if (command.operation === 'assign' && destination?.owner.kind !== 'avatar') {
    throw new CollectionMutationError('owner_scope', 'Assign destinations must be avatar-owned collections.');
  }
  if (source && destination && ['assign', 'lend'].includes(command.operation) && ownerKey(source.owner) === ownerKey(destination.owner)) {
    throw new CollectionMutationError('owner_scope', `${command.operation} requires a different destination owner.`);
  }
  assertExpectedRevision(source, command.expectedFromRevision, 'source');
  assertExpectedRevision(destination, command.expectedToRevision, 'destination');
  if (source && !hasEntity(source, command.entity)) throw new CollectionMutationError('not_found', `Entity is not in source collection ${source.id}.`);
  if (destination && hasEntity(destination, command.entity)) throw new CollectionMutationError('duplicate', `Entity already exists in destination collection ${destination.id}.`);
  if (destination?.capacity !== undefined && destination.members.length >= destination.capacity) throw new CollectionMutationError('capacity', `Collection ${destination.id} is at capacity ${destination.capacity}.`);

  const state = structuredClone(current);
  const changedCollections: CollectionMutationReceipt['changedCollections'] = {};
  const beforeSourceOrder = source?.members.map(entityIdentityKey) ?? [];
  if (source && command.operation !== 'copy') {
    const mutable = state.collections[source.id];
    mutable.members = mutable.members.filter((member) => entityIdentityKey(member) !== entityIdentityKey(command.entity));
    bump(mutable, command.at);
    changedCollections[source.id] = { beforeRevision: source.revision, afterRevision: mutable.revision };
  }
  if (destination) {
    const mutable = state.collections[destination.id];
    mutable.members.push(structuredClone(command.entity));
    if (command.destinationOrder) mutable.members = orderMembers(mutable.members, command.destinationOrder);
    bump(mutable, command.at);
    changedCollections[destination.id] = { beforeRevision: destination.revision, afterRevision: mutable.revision };
  }

  const sourceCustodyKey = source ? custodyKey(source.id, command.entity) : null;
  const priorCustody = sourceCustodyKey ? state.custody[sourceCustodyKey] : undefined;
  if (command.operation === 'return') {
    if (!priorCustody || priorCustody.returnCollectionId !== destination?.id) {
      throw new CollectionMutationError('owner_scope', 'Return must follow recorded assignment or loan custody back to its source collection.');
    }
  }
  if (sourceCustodyKey && command.operation !== 'copy') delete state.custody[sourceCustodyKey];
  if (destination && command.operation === 'lend' && source) {
    state.custody[custodyKey(destination.id, command.entity)] = {
      kind: 'loaned', entityKey: entityIdentityKey(command.entity), collectionId: destination.id,
      returnCollectionId: source.id, actor: command.actor, createdAt: command.at, provenance: structuredClone(command.provenance),
    };
  } else if (destination && command.operation === 'assign' && source) {
    state.custody[custodyKey(destination.id, command.entity)] = {
      kind: 'assigned', entityKey: entityIdentityKey(command.entity), collectionId: destination.id,
      returnCollectionId: source.id, actor: command.actor, createdAt: command.at, provenance: structuredClone(command.provenance),
    };
  } else if (destination && priorCustody && command.operation === 'move') {
    state.custody[custodyKey(destination.id, command.entity)] = { ...priorCustody, collectionId: destination.id };
  }

  const inverse = createTransferInverse(command, source, destination, destinationId, state, beforeSourceOrder, priorCustody);
  return {
    id: command.id,
    operation: command.operation,
    state,
    changedCollections,
    inverse,
    provenance: structuredClone(command.provenance),
  };
}

function reorderCollection(current: CollectionLedgerState, command: ReorderCollectionCommand): CollectionMutationReceipt {
  const collection = requireCollection(current, command.collectionId);
  assertExpectedRevision(collection, command.expectedRevision, 'collection');
  const existing = collection.members.map(entityIdentityKey);
  if (new Set(command.order).size !== command.order.length || command.order.length !== existing.length || command.order.some((key) => !existing.includes(key))) {
    throw new CollectionMutationError('invalid_operation', 'Reorder must contain every member identity exactly once.');
  }
  const byKey = new Map(collection.members.map((entity) => [entityIdentityKey(entity), entity]));
  const state = structuredClone(current);
  const mutable = state.collections[collection.id];
  mutable.members = command.order.map((key) => structuredClone(byKey.get(key)!));
  bump(mutable, command.at);
  return {
    id: command.id,
    operation: 'reorder',
    state,
    changedCollections: { [collection.id]: { beforeRevision: collection.revision, afterRevision: mutable.revision } },
    inverse: { ...command, id: `${command.id}:inverse`, expectedRevision: mutable.revision, order: existing, provenance: inverseProvenance(command.provenance, command.at) },
    provenance: structuredClone(command.provenance),
  };
}

function createTransferInverse(
  command: TransferCollectionCommand,
  source: EntityCollection | undefined,
  destination: EntityCollection | undefined,
  destinationId: string | undefined,
  state: CollectionLedgerState,
  _beforeSourceOrder: string[],
  priorCustody?: CustodyRecord,
): CollectionCommand {
  const base = {
    id: `${command.id}:inverse`,
    entity: structuredClone(command.entity),
    actor: command.actor,
    at: command.at,
    provenance: inverseProvenance(command.provenance, command.at),
  };
  if (command.operation === 'copy') {
    return { ...base, operation: 'remove', fromCollectionId: destinationId!, expectedFromRevision: state.collections[destinationId!].revision };
  }
  if (command.operation === 'remove') {
    return { ...base, operation: 'copy', toCollectionId: source!.id, expectedToRevision: state.collections[source!.id].revision, destinationOrder: _beforeSourceOrder };
  }
  if (command.operation === 'lend' || command.operation === 'assign') {
    return { ...base, operation: 'return', fromCollectionId: destinationId!, toCollectionId: source!.id, expectedFromRevision: state.collections[destinationId!].revision, expectedToRevision: state.collections[source!.id].revision, destinationOrder: _beforeSourceOrder };
  }
  if (command.operation === 'return') {
    return { ...base, operation: priorCustody?.kind === 'assigned' ? 'assign' : 'lend', fromCollectionId: destinationId!, toCollectionId: source!.id, expectedFromRevision: state.collections[destinationId!].revision, expectedToRevision: state.collections[source!.id].revision, destinationOrder: _beforeSourceOrder };
  }
  return {
    ...base,
    operation: 'move',
    fromCollectionId: destination!.id,
    toCollectionId: source!.id,
    expectedFromRevision: state.collections[destination!.id].revision,
    expectedToRevision: state.collections[source!.id].revision,
    destinationOrder: _beforeSourceOrder,
  };
}

function validateTransferShape(operation: TransferCollectionCommand['operation'], source?: EntityCollection, destination?: EntityCollection) {
  if (operation === 'copy' && !destination) throw new CollectionMutationError('invalid_operation', 'Copy requires a destination collection.');
  if (operation === 'remove' && (!source || destination)) throw new CollectionMutationError('invalid_operation', 'Remove requires only a source collection.');
  if (!['copy', 'remove'].includes(operation) && (!source || !destination)) throw new CollectionMutationError('invalid_operation', `${operation} requires source and destination collections.`);
}

function requireCollection(state: CollectionLedgerState, id: string): EntityCollection {
  const collection = state.collections[id];
  if (!collection) throw new CollectionMutationError('not_found', `Collection not found: ${id}.`);
  return collection;
}

function assertExpectedRevision(collection: EntityCollection | undefined, expected: number | undefined, label: string) {
  if (!collection) return;
  if (expected !== collection.revision) throw new CollectionMutationError('revision_conflict', `Expected ${label} revision ${expected}, found ${collection.revision}.`);
}

function assertCollection(collection: EntityCollection) {
  const result = validateCanonical(SCHEMAS.entityCollection, collection);
  if (!result.ok) throw new TypeError(`Invalid entity collection: ${JSON.stringify(result.issues)}`);
}

function assertNoDuplicateMembers(collection: EntityCollection) {
  const identities = collection.members.map(entityIdentityKey);
  if (new Set(identities).size !== identities.length) throw new CollectionMutationError('duplicate', `Collection ${collection.id} has duplicate members.`);
  if (collection.capacity !== undefined && collection.members.length > collection.capacity) throw new CollectionMutationError('capacity', `Collection ${collection.id} exceeds capacity.`);
}

function assertProvenance(provenance: CollectionProvenance, actor: string, at: string) {
  if (!provenance?.source || !provenance.traceId || provenance.actor !== actor || provenance.createdAt !== at) {
    throw new TypeError('Collection command provenance must name its source, trace, actor, and command time.');
  }
}

function bump(collection: EntityCollection, at: string) {
  collection.revision += 1;
  collection.updatedAt = at;
}

function hasEntity(collection: EntityCollection, entity: EntityRef) {
  return collection.members.some((member) => entityIdentityKey(member) === entityIdentityKey(entity));
}

function entityIdentityKey(entity: EntityRef) {
  return `${entity.sourceSystem}:${entity.entityType}:${entity.entityId}`;
}

function custodyKey(collectionId: string, entity: EntityRef) {
  return `${collectionId}|${entityIdentityKey(entity)}`;
}

function inverseProvenance(provenance: CollectionProvenance, at: string): CollectionProvenance {
  return { ...provenance, source: `${provenance.source}:inverse`, createdAt: at, traceId: `${provenance.traceId}:inverse` };
}

function orderMembers(members: EntityRef[], order: string[]) {
  const identities = members.map(entityIdentityKey);
  if (new Set(order).size !== order.length || order.length !== identities.length || order.some((key) => !identities.includes(key))) {
    throw new CollectionMutationError('invalid_operation', 'Destination order must contain every resulting member identity exactly once.');
  }
  const byKey = new Map(members.map((entity) => [entityIdentityKey(entity), entity]));
  return order.map((key) => structuredClone(byKey.get(key)!));
}

function ownerKey(owner: EntityCollection['owner']) {
  return `${owner.kind}:${owner.id}`;
}
