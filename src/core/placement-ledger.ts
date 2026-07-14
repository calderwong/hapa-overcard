import {
  entityKey,
  SCHEMAS,
  validateCanonical,
  type Attachment,
  type Placement,
} from './contracts';

type PlacementAddress = NonNullable<Placement['destination']>;

export interface PlacementLedgerState {
  schema: 'hapa.placement-ledger.v1';
  revision: number;
  placements: Record<string, Placement>;
  attachments: Record<string, Attachment>;
  orders: Record<string, string[]>;
}

export interface PlacementLedgerProvenance {
  source: string;
  actor: string;
  createdAt: string;
  traceId: string;
}

export type PlacementLedgerOperation =
  | { type: 'placement.upsert'; placement: Placement }
  | { type: 'placement.remove'; placementId: string; expectedRevision: number }
  | { type: 'attachment.upsert'; attachment: Attachment; expectedRevision?: number }
  | { type: 'attachment.remove'; attachmentId: string; expectedRevision: number }
  | { type: 'zone.reorder'; address: Pick<PlacementAddress, 'surfaceId' | 'zoneId'>; placementIds: string[] };

export interface PlacementLedgerCommand {
  schema: 'hapa.placement-command.v1';
  id: string;
  expectedLedgerRevision: number;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
  operations: PlacementLedgerOperation[];
}

export interface PlacementPreview {
  schema: 'hapa.placement-preview.v1';
  commandId: string;
  commandHash: string;
  expectedLedgerRevision: number;
  accepted: boolean;
  issues: { code: string; message: string }[];
}

export interface PlacementRejection {
  schema: 'hapa.placement-rejection.v1';
  commandId: string;
  commandHash: string;
  rejectedBy: string;
  rejectedAt: string;
  reason: string;
  issues: PlacementPreview['issues'];
}

export interface PlacementLedgerReceipt {
  commandId: string;
  commandHash: string;
  state: PlacementLedgerState;
  inverse: PlacementLedgerCommand;
  changedPlacements: string[];
  changedAttachments: string[];
  provenance: PlacementLedgerProvenance;
}

export class PlacementLedgerError extends Error {
  constructor(readonly code: 'revision_conflict' | 'not_found' | 'slot_conflict' | 'duplicate' | 'invalid_operation' | 'non_portable' | 'linked_attachment', message: string) {
    super(message);
  }
}

export function createPlacementLedger(input: { placements?: readonly Placement[]; attachments?: readonly Attachment[] } = {}): PlacementLedgerState {
  const state: PlacementLedgerState = { schema: 'hapa.placement-ledger.v1', revision: 0, placements: {}, attachments: {}, orders: {} };
  for (const placement of input.placements ?? []) applyPlacementUpsert(state, structuredClone(placement));
  for (const attachment of input.attachments ?? []) applyAttachmentUpsert(state, structuredClone(attachment));
  state.revision = 0;
  return state;
}

export function previewPlacementCommand(state: PlacementLedgerState, command: PlacementLedgerCommand): PlacementPreview {
  const commandHash = hashCommand(command);
  try {
    commitPlacementCommand(state, command);
    return { schema: 'hapa.placement-preview.v1', commandId: command.id, commandHash, expectedLedgerRevision: command.expectedLedgerRevision, accepted: true, issues: [] };
  } catch (error) {
    const known = error instanceof PlacementLedgerError;
    return {
      schema: 'hapa.placement-preview.v1', commandId: command.id, commandHash,
      expectedLedgerRevision: command.expectedLedgerRevision, accepted: false,
      issues: [{ code: known ? error.code : 'invalid_operation', message: error instanceof Error ? error.message : String(error) }],
    };
  }
}

export function rejectPlacementPreview(preview: PlacementPreview, input: { actor: string; at: string; reason: string }): PlacementRejection {
  if (!input.actor || !input.at || !input.reason) throw new PlacementLedgerError('invalid_operation', 'Preview rejection requires actor, time, and reason.');
  return {
    schema: 'hapa.placement-rejection.v1',
    commandId: preview.commandId,
    commandHash: preview.commandHash,
    rejectedBy: input.actor,
    rejectedAt: input.at,
    reason: input.reason,
    issues: structuredClone(preview.issues),
  };
}

export function commitPlacementCommand(current: PlacementLedgerState, command: PlacementLedgerCommand): PlacementLedgerReceipt {
  assertPortable(command);
  assertCommand(command);
  if (command.expectedLedgerRevision !== current.revision) {
    throw new PlacementLedgerError('revision_conflict', `Expected ledger revision ${command.expectedLedgerRevision}, found ${current.revision}.`);
  }
  const state = structuredClone(current);
  const inverseOperations: PlacementLedgerOperation[] = [];
  const changedPlacements = new Set<string>();
  const changedAttachments = new Set<string>();

  for (const operation of command.operations) {
    if (operation.type === 'placement.upsert') {
      const previous = state.placements[operation.placement.id];
      const priorOrders = captureZoneOrders(state, [previous?.destination, operation.placement.destination]);
      const applied = applyPlacementUpsert(state, structuredClone(operation.placement));
      changedPlacements.add(applied.id);
      const inversePlacement: PlacementLedgerOperation = previous
        ? { type: 'placement.upsert', placement: { ...structuredClone(previous), expectedRevision: applied.revision } }
        : { type: 'placement.remove', placementId: applied.id, expectedRevision: applied.revision };
      inverseOperations.unshift(inversePlacement, ...priorOrders);
    } else if (operation.type === 'placement.remove') {
      const previous = requirePlacement(state, operation.placementId);
      const priorOrders = captureZoneOrders(state, [previous.destination]);
      if (previous.revision !== operation.expectedRevision) throw new PlacementLedgerError('revision_conflict', `Expected placement ${previous.id} revision ${operation.expectedRevision}, found ${previous.revision}.`);
      if (Object.values(state.attachments).some((attachment) => attachment.placementId === previous.id)) {
        throw new PlacementLedgerError('linked_attachment', `Placement ${previous.id} still has an attachment; detach it in the same transaction first.`);
      }
      removePlacement(state, previous.id);
      changedPlacements.add(previous.id);
      const restored = { ...structuredClone(previous), revision: previous.revision + 1 };
      delete restored.expectedRevision;
      inverseOperations.unshift({ type: 'placement.upsert', placement: restored }, ...priorOrders);
    } else if (operation.type === 'attachment.upsert') {
      const previous = state.attachments[operation.attachment.id];
      if ((previous?.revision ?? 0) !== (operation.expectedRevision ?? 0)) throw new PlacementLedgerError('revision_conflict', `Attachment ${operation.attachment.id} revision changed.`);
      const applied = applyAttachmentUpsert(state, structuredClone(operation.attachment));
      changedAttachments.add(applied.id);
      inverseOperations.unshift(previous
        ? { type: 'attachment.upsert', attachment: structuredClone(previous), expectedRevision: applied.revision }
        : { type: 'attachment.remove', attachmentId: applied.id, expectedRevision: applied.revision });
    } else if (operation.type === 'attachment.remove') {
      const previous = requireAttachment(state, operation.attachmentId);
      if (previous.revision !== operation.expectedRevision) throw new PlacementLedgerError('revision_conflict', `Expected attachment ${previous.id} revision ${operation.expectedRevision}, found ${previous.revision}.`);
      delete state.attachments[previous.id];
      changedAttachments.add(previous.id);
      inverseOperations.unshift({ type: 'attachment.upsert', attachment: { ...structuredClone(previous), revision: previous.revision + 1 }, expectedRevision: 0 });
    } else {
      const key = zoneKey(operation.address);
      const previous = state.orders[key] ?? placementsInZone(state, operation.address).map((placement) => placement.id);
      assertExactOrder(state, operation.address, operation.placementIds);
      state.orders[key] = [...operation.placementIds];
      inverseOperations.unshift({ type: 'zone.reorder', address: structuredClone(operation.address), placementIds: [...previous] });
    }
  }

  state.revision += 1;
  const inverse: PlacementLedgerCommand = {
    schema: 'hapa.placement-command.v1',
    id: `${command.id}:inverse`,
    expectedLedgerRevision: state.revision,
    actor: command.actor,
    at: command.at,
    provenance: { ...command.provenance, source: `${command.provenance.source}:inverse`, traceId: `${command.provenance.traceId}:inverse` },
    operations: inverseOperations,
  };
  return {
    commandId: command.id,
    commandHash: hashCommand(command),
    state,
    inverse,
    changedPlacements: [...changedPlacements],
    changedAttachments: [...changedAttachments],
    provenance: structuredClone(command.provenance),
  };
}

export function createReturnCommand(input: {
  state: PlacementLedgerState;
  id: string;
  placementId: string;
  destination: PlacementAddress | null;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
}): PlacementLedgerCommand {
  const placement = requirePlacement(input.state, input.placementId);
  return command(input.state, input, [{
    type: 'placement.upsert',
    placement: {
      ...structuredClone(placement),
      destination: input.destination,
      status: input.destination ? 'active' : 'removed',
      expectedRevision: placement.revision,
      updatedAt: input.at,
      updatedBy: input.actor,
    },
  }]);
}

export function createAttachCommand(input: {
  state: PlacementLedgerState;
  id: string;
  attachment: Attachment;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
}): PlacementLedgerCommand {
  const existing = input.state.attachments[input.attachment.id];
  return command(input.state, input, [{ type: 'attachment.upsert', attachment: structuredClone(input.attachment), expectedRevision: existing?.revision ?? 0 }]);
}

export function createDetachCommand(input: {
  state: PlacementLedgerState;
  id: string;
  attachmentId: string;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
}): PlacementLedgerCommand {
  const attachment = requireAttachment(input.state, input.attachmentId);
  return command(input.state, input, [{ type: 'attachment.remove', attachmentId: attachment.id, expectedRevision: attachment.revision }]);
}

export function createReplaceCommand(input: {
  state: PlacementLedgerState;
  id: string;
  placement: Placement;
  displacedDestination: PlacementAddress | null;
  attachment?: Attachment;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
}): PlacementLedgerCommand {
  const destination = input.placement.destination;
  if (!destination?.slotId) throw new PlacementLedgerError('invalid_operation', 'Replace requires a destination slot.');
  const displaced = Object.values(input.state.placements).find((candidate) => candidate.id !== input.placement.id && sameSlot(candidate.destination, destination));
  const operations: PlacementLedgerOperation[] = [];
  if (displaced) {
    const linked = Object.values(input.state.attachments).filter((attachment) => attachment.placementId === displaced.id);
    for (const attachment of linked) operations.push({ type: 'attachment.remove', attachmentId: attachment.id, expectedRevision: attachment.revision });
    operations.push({ type: 'placement.upsert', placement: { ...structuredClone(displaced), destination: input.displacedDestination, status: input.displacedDestination ? 'active' : 'removed', expectedRevision: displaced.revision, updatedAt: input.at, updatedBy: input.actor } });
  }
  operations.push({ type: 'placement.upsert', placement: structuredClone(input.placement) });
  if (input.attachment) operations.push({ type: 'attachment.upsert', attachment: structuredClone(input.attachment), expectedRevision: input.state.attachments[input.attachment.id]?.revision ?? 0 });
  return command(input.state, input, operations);
}

export function createRecoverAllCommand(input: {
  state: PlacementLedgerState;
  id: string;
  surfaceId: string;
  destinations: Record<string, PlacementAddress | null>;
  actor: string;
  at: string;
  provenance: PlacementLedgerProvenance;
}): PlacementLedgerCommand {
  const operations: PlacementLedgerOperation[] = [];
  for (const placement of Object.values(input.state.placements).filter((candidate) => candidate.destination?.surfaceId === input.surfaceId)) {
    if (!(placement.id in input.destinations)) throw new PlacementLedgerError('invalid_operation', `Recover All is missing a destination for ${placement.id}.`);
    for (const attachment of Object.values(input.state.attachments).filter((candidate) => candidate.placementId === placement.id)) {
      operations.push({ type: 'attachment.remove', attachmentId: attachment.id, expectedRevision: attachment.revision });
    }
    const destination = input.destinations[placement.id];
    operations.push({ type: 'placement.upsert', placement: { ...structuredClone(placement), destination, status: destination ? 'active' : 'removed', expectedRevision: placement.revision, updatedAt: input.at, updatedBy: input.actor } });
  }
  return command(input.state, input, operations);
}

function command(state: PlacementLedgerState, input: { id: string; actor: string; at: string; provenance: PlacementLedgerProvenance }, operations: PlacementLedgerOperation[]): PlacementLedgerCommand {
  return { schema: 'hapa.placement-command.v1', id: input.id, expectedLedgerRevision: state.revision, actor: input.actor, at: input.at, provenance: structuredClone(input.provenance), operations };
}

function applyPlacementUpsert(state: PlacementLedgerState, placement: Placement): Placement {
  const structural = validateCanonical(SCHEMAS.placement, placement);
  if (!structural.ok) throw new PlacementLedgerError('invalid_operation', `Invalid placement: ${JSON.stringify(structural.issues)}`);
  const previous = state.placements[placement.id];
  if (previous) {
    if (placement.expectedRevision !== previous.revision) throw new PlacementLedgerError('revision_conflict', `Expected placement ${placement.id} revision ${placement.expectedRevision}, found ${previous.revision}.`);
    placement.revision = previous.revision + 1;
  } else if (placement.expectedRevision !== undefined && placement.expectedRevision !== 0) {
    throw new PlacementLedgerError('revision_conflict', `Placement ${placement.id} does not exist at expected revision ${placement.expectedRevision}.`);
  }
  if (placement.destination?.slotId) {
    const conflict = Object.values(state.placements).find((candidate) => candidate.id !== placement.id && sameSlot(candidate.destination, placement.destination));
    if (conflict) throw new PlacementLedgerError('slot_conflict', `Slot already contains placement ${conflict.id}.`);
  }
  if (placement.operation === 'move') {
    const duplicate = Object.values(state.placements).find((candidate) => candidate.id !== placement.id && candidate.status !== 'removed' && entityKey(candidate.entity) === entityKey(placement.entity));
    if (duplicate) throw new PlacementLedgerError('duplicate', `Move entity is already committed as placement ${duplicate.id}.`);
  }
  removePlacementFromOrders(state, placement.id);
  state.placements[placement.id] = placement;
  if (placement.destination && placement.status !== 'removed') {
    const key = zoneKey(placement.destination);
    state.orders[key] = [...(state.orders[key] ?? placementsInZone(state, placement.destination).filter((candidate) => candidate.id !== placement.id).map((candidate) => candidate.id)), placement.id];
  }
  return placement;
}

function applyAttachmentUpsert(state: PlacementLedgerState, attachment: Attachment): Attachment {
  const structural = validateCanonical(SCHEMAS.attachment, attachment);
  if (!structural.ok) throw new PlacementLedgerError('invalid_operation', `Invalid attachment: ${JSON.stringify(structural.issues)}`);
  if (attachment.placementId) {
    const placement = requirePlacement(state, attachment.placementId);
    if (entityKey(placement.entity) !== entityKey(attachment.entity)) throw new PlacementLedgerError('invalid_operation', 'Attachment entity does not match its placement entity.');
  }
  if (attachment.mode === 'responsibility' && attachment.status === 'active' && !attachment.bindingId) {
    throw new PlacementLedgerError('invalid_operation', 'Responsibility attachment cannot activate without an explicit binding id.');
  }
  const previous = state.attachments[attachment.id];
  attachment.revision = previous ? previous.revision + 1 : attachment.revision;
  state.attachments[attachment.id] = attachment;
  return attachment;
}

function removePlacement(state: PlacementLedgerState, id: string) {
  delete state.placements[id];
  removePlacementFromOrders(state, id);
}

function removePlacementFromOrders(state: PlacementLedgerState, id: string) {
  for (const [key, ids] of Object.entries(state.orders)) state.orders[key] = ids.filter((candidate) => candidate !== id);
}

function placementsInZone(state: PlacementLedgerState, address: Pick<PlacementAddress, 'surfaceId' | 'zoneId'>) {
  return Object.values(state.placements).filter((placement) => placement.status !== 'removed' && placement.destination?.surfaceId === address.surfaceId && placement.destination.zoneId === address.zoneId);
}

function assertExactOrder(state: PlacementLedgerState, address: Pick<PlacementAddress, 'surfaceId' | 'zoneId'>, ids: string[]) {
  const expected = placementsInZone(state, address).map((placement) => placement.id);
  if (new Set(ids).size !== ids.length || ids.length !== expected.length || ids.some((id) => !expected.includes(id))) {
    throw new PlacementLedgerError('invalid_operation', 'Zone order must contain every placement in that semantic zone exactly once.');
  }
}

function requirePlacement(state: PlacementLedgerState, id: string) {
  const placement = state.placements[id];
  if (!placement) throw new PlacementLedgerError('not_found', `Placement not found: ${id}.`);
  return placement;
}

function requireAttachment(state: PlacementLedgerState, id: string) {
  const attachment = state.attachments[id];
  if (!attachment) throw new PlacementLedgerError('not_found', `Attachment not found: ${id}.`);
  return attachment;
}

function sameSlot(left: Placement['destination'], right: Placement['destination']) {
  return Boolean(left?.slotId && right?.slotId && left.surfaceId === right.surfaceId && left.zoneId === right.zoneId && left.slotId === right.slotId && left.nodeId === right.nodeId);
}

function zoneKey(address: Pick<PlacementAddress, 'surfaceId' | 'zoneId'>) {
  return `${address.surfaceId}::${address.zoneId ?? ''}`;
}

function captureZoneOrders(state: PlacementLedgerState, addresses: readonly (Placement['destination'] | undefined)[]): PlacementLedgerOperation[] {
  const seen = new Set<string>();
  const operations: PlacementLedgerOperation[] = [];
  for (const address of addresses) {
    if (!address) continue;
    const key = zoneKey(address);
    if (seen.has(key)) continue;
    seen.add(key);
    operations.push({
      type: 'zone.reorder',
      address: { surfaceId: address.surfaceId, ...(address.zoneId ? { zoneId: address.zoneId } : {}) },
      placementIds: [...(state.orders[key] ?? placementsInZone(state, address).map((placement) => placement.id))],
    });
  }
  return operations;
}

function assertCommand(command: PlacementLedgerCommand) {
  if (command.schema !== 'hapa.placement-command.v1' || !command.id || !command.actor || !command.at || !command.operations.length) throw new PlacementLedgerError('invalid_operation', 'Placement command is incomplete.');
  if (command.provenance.actor !== command.actor || command.provenance.createdAt !== command.at || !command.provenance.source || !command.provenance.traceId) throw new PlacementLedgerError('invalid_operation', 'Placement command provenance does not match actor/time.');
}

function assertPortable(value: unknown, path = '$', seen = new Set<object>()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new PlacementLedgerError('non_portable', `Non-finite number at ${path}.`);
    return;
  }
  if (typeof value !== 'object') throw new PlacementLedgerError('non_portable', `Non-serializable value at ${path}.`);
  if (seen.has(value)) throw new PlacementLedgerError('non_portable', `Cycle at ${path}.`);
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (/^(domRect|element|component|camera|viewport|hud)$/i.test(key)) throw new PlacementLedgerError('non_portable', `Renderer-local field ${key} is not shared state.`);
    assertPortable(child, `${path}.${key}`, seen);
  }
  seen.delete(value);
}

function hashCommand(command: PlacementLedgerCommand) {
  const value = JSON.stringify(command);
  let high = 0x811c9dc5;
  let low = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    high = Math.imul(high ^ code, 0x01000193) >>> 0;
    low = Math.imul(low ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `fnv1a64-${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
}
