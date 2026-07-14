import { createElement, useMemo, useState, type ReactNode } from 'react';
import { commitPlacementCommand, createAttachCommand, createReplaceCommand, entityKey, type Attachment, type EntityRef, type Placement, type PlacementLedgerCommand, type PlacementLedgerReceipt } from '../core';
import type { JSONValue } from '../core/schema';
import { EntityFace, OvercardThemeBoundary, useOvercardPlacement, useOvercardStore } from './provider';
import { OVERCARD_ENTITY_MIME, parseOvercardEntity } from './pickup';
import type { HostTargetRegistration } from './store';

export interface HostTargetSlotDefinition {
  id: string;
  label: string;
  accepts: EntityRef['entityType'][];
  capacity: number;
  effect: 'presentation' | 'context' | 'authority' | 'output';
  requiredCapabilities?: string[];
  requiredPermissions?: string[];
}

export interface HostSlotRuntimeStatus {
  health: 'healthy' | 'degraded' | 'offline' | 'unknown';
  input?: string;
  output?: string;
  effectiveContext?: string[];
  fallback?: string;
}

export interface OvercardHostSlotsProps {
  target: HostTargetRegistration;
  slots: readonly HostTargetSlotDefinition[];
  actor: string;
  held?: EntityRef | null;
  onHeldChange?: (entity: EntityRef | null) => void;
  runtime?: HostSlotRuntimeStatus;
  requestResponsibility?: (input: { entity: EntityRef; target: HostTargetRegistration; slot: HostTargetSlotDefinition; attachment: Attachment }) => Promise<{ bindingId: string } | null>;
  renderInspectorExtra?: (attachment: Attachment) => ReactNode;
}

export function OvercardHostSlots(props: OvercardHostSlotsProps) {
  const ledger = useOvercardPlacement();
  const store = useOvercardStore();
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('Host slots ready.');
  const [lastReceipt, setLastReceipt] = useState<PlacementLedgerReceipt | null>(null);
  const [dragSlot, setDragSlot] = useState<string | null>(null);
  const attachments = useMemo(() => Object.values(ledger.attachments).filter((item) => sameHost(item, props.target)), [ledger.attachments, props.target]);

  const persist = async (command: PlacementLedgerCommand, summary: string, remember = true) => {
    try {
      const receipt = commitPlacementCommand(ledger, command);
      await store.dispatch('state.upsert', { record: { kind: 'placement-ledger', id: 'canonical', value: receipt.state as unknown as JSONValue, summary } });
      if (remember) setLastReceipt(receipt);
      setAnnouncement(summary);
      return receipt;
    } catch (error) {
      setAnnouncement(`${summary} failed: ${error instanceof Error ? error.message : String(error)} Inspect the target, retry, or return the held card.`);
      return null;
    }
  };
  const commandContext = (prefix: string) => {
    const at = new Date().toISOString(); const id = `${prefix}:${props.target.id}:${at}`;
    return { id, actor: props.actor, at, provenance: { source: '@hapa/overcard/react', actor: props.actor, createdAt: at, traceId: id } };
  };
  const stage = async (slot: HostTargetSlotDefinition, replace?: Attachment, droppedEntity?: EntityRef) => {
    const entity = droppedEntity ?? props.held;
    if (!entity || !slot.accepts.includes(entity.entityType)) return;
    const ctx = commandContext('slot-stage');
    const currentCount = attachments.filter((item) => item.host.socketId === slot.id).length;
    const replacedPlacement = replace?.placementId ? ledger.placements[replace.placementId] : undefined;
    const physicalSlotId = replacedPlacement?.destination?.slotId ?? `${slot.id}:${currentCount}`;
    const placement: Placement = { schema: 'hapa.placement.v2', id: `${ctx.id}:placement`, entity: structuredClone(entity), operation: 'stage', origin: null, destination: { surfaceId: props.target.hostId, zoneId: 'host-slots', slotId: physicalSlotId, nodeId: props.target.nodeId }, status: 'staged', revision: 1, expectedRevision: 0, updatedAt: ctx.at, updatedBy: props.actor, provenance: ctx.provenance };
    const attachment: Attachment = { schema: 'hapa.attachment.v1', id: `${ctx.id}:attachment`, entity: structuredClone(entity), host: { nodeId: props.target.nodeId, hostId: props.target.hostId, ...(props.target.processId ? { processId: props.target.processId } : {}), socketId: slot.id }, mode: slot.effect === 'authority' ? 'responsibility' : slot.effect === 'context' ? 'process-context' : 'view-context', status: 'staged', placementId: placement.id, revision: 1, createdAt: ctx.at, createdBy: props.actor, updatedAt: ctx.at, provenance: ctx.provenance };
    const command = createReplaceCommand({ state: ledger, ...ctx, placement, attachment, displacedDestination: { surfaceId: 'overcard-hand', zoneId: 'returned' } });
    if (await persist(command, `${replace ? 'Replaced the first attachment with' : 'Staged'} ${entity.label ?? entity.entityId} in ${slot.label}; activation is separate.`)) props.onHeldChange?.(null);
  };
  const detachAndReturn = async (attachment: Attachment) => {
    const placement = attachment.placementId ? ledger.placements[attachment.placementId] : undefined;
    const ctx = commandContext('slot-return');
    const operations: PlacementLedgerCommand['operations'] = [{ type: 'attachment.remove', attachmentId: attachment.id, expectedRevision: attachment.revision }];
    if (placement) operations.push({ type: 'placement.upsert', placement: { ...structuredClone(placement), destination: { surfaceId: 'overcard-hand', zoneId: 'returned' }, status: 'active', expectedRevision: placement.revision, updatedAt: ctx.at, updatedBy: props.actor } });
    await persist({ schema: 'hapa.placement-command.v1', expectedLedgerRevision: ledger.revision, operations, ...ctx }, `Detached and returned ${attachment.entity.label ?? attachment.entity.entityId} to Hand.`);
  };
  const setStatus = async (attachment: Attachment, status: Attachment['status'], bindingId?: string) => {
    const ctx = commandContext(`slot-${status}`);
    const next = { ...structuredClone(attachment), status, ...(bindingId ? { bindingId } : {}), updatedAt: ctx.at };
    await persist(createAttachCommand({ state: ledger, ...ctx, attachment: next }), `${status === 'active' ? 'Activated' : 'Paused'} ${attachment.entity.label ?? attachment.entity.entityId}.`);
  };
  const activate = async (attachment: Attachment, slot: HostTargetSlotDefinition) => {
    if (attachment.mode !== 'responsibility') return setStatus(attachment, 'active');
    const result = await props.requestResponsibility?.({ entity: attachment.entity, target: props.target, slot, attachment });
    if (!result) { setAnnouncement('Responsibility remains staged; authorization was not granted.'); return; }
    await setStatus(attachment, 'active', result.bindingId);
  };
  const reorder = async (attachment: Attachment, direction: -1 | 1) => {
    const placement = attachment.placementId ? ledger.placements[attachment.placementId] : undefined;
    if (!placement?.destination) return;
    const key = `${placement.destination.surfaceId}::${placement.destination.zoneId ?? ''}`;
    const all = Object.values(ledger.placements).filter((item) => item.status !== 'removed' && item.destination?.surfaceId === placement.destination?.surfaceId && item.destination?.zoneId === placement.destination?.zoneId);
    const order = [...(ledger.orders[key] ?? all.map((item) => item.id))];
    const from = order.indexOf(placement.id); const to = from + direction;
    if (from < 0 || to < 0 || to >= order.length) return;
    [order[from], order[to]] = [order[to], order[from]];
    const ctx = commandContext('slot-reorder');
    await persist({ schema: 'hapa.placement-command.v1', expectedLedgerRevision: ledger.revision, operations: [{ type: 'zone.reorder', address: { surfaceId: placement.destination.surfaceId, zoneId: placement.destination.zoneId }, placementIds: order }], ...ctx }, `Moved ${attachment.entity.label ?? attachment.entity.entityId} to position ${to + 1}.`);
  };
  const undo = async () => {
    if (!lastReceipt) return;
    const restored = await persist(lastReceipt.inverse, `Undid ${lastReceipt.commandId}.`, false);
    if (restored) setLastReceipt(null);
  };

  const content = createElement('section', { className: 'hapa-overcard-slots', 'data-health': props.runtime?.health ?? 'unknown', 'aria-label': `${props.target.label} attachments` },
    createElement('header', null, createElement('div', null, createElement('strong', null, props.target.label), createElement('span', null, `${props.target.nodeId} · ${props.runtime?.health ?? 'unknown'}`)), createElement('span', null, `${attachments.length} attached`)),
    createElement('div', { className: 'hapa-overcard-slots__grid' }, props.slots.map((slot) => {
      const zoneOrder = ledger.orders[`${props.target.hostId}::host-slots`] ?? [];
      const inSlot = attachments.filter((item) => item.host.socketId === slot.id).sort((left, right) => zoneOrder.indexOf(left.placementId ?? '') - zoneOrder.indexOf(right.placementId ?? ''));
      const typeCompatible = !!props.held && slot.accepts.includes(props.held.entityType);
      const full = inSlot.length >= slot.capacity;
      const compatible = typeCompatible && !full;
      const replace = typeCompatible && full ? inSlot[0] : undefined;
      return createElement('article', { key: slot.id, className: 'hapa-overcard-slot', 'data-effect': slot.effect },
        createElement('div', { className: 'hapa-overcard-slot__heading' }, createElement('strong', null, slot.label), createElement('span', null, `${slot.effect}; ${inSlot.length}/${slot.capacity}`)),
        createElement('p', null, props.held ? !typeCompatible ? `Incompatible ${props.held.entityType}; accepts ${slot.accepts.join(', ')}. Keep holding or choose another target.` : full ? `Full: replace the first attachment or detach one; the displaced card returns to Hand.` : `Compatible: will add ${slot.effect} context after explicit activation.` : `Accepts ${slot.accepts.join(', ')}.`),
        createElement('button', { type: 'button', className: `hapa-overcard-slot__target${dragSlot === slot.id ? ' is-drag-over' : ''}`, 'aria-disabled': !typeCompatible, onClick: () => void stage(slot, replace), onDragEnter: (event: DragEvent) => { const transfer = event.dataTransfer; if (transfer?.types.includes(OVERCARD_ENTITY_MIME)) { event.preventDefault(); setDragSlot(slot.id); } }, onDragOver: (event: DragEvent) => { const transfer = event.dataTransfer; if (transfer?.types.includes(OVERCARD_ENTITY_MIME)) { event.preventDefault(); transfer.dropEffect = full ? 'copy' : 'move'; } }, onDragLeave: () => setDragSlot(null), onDrop: (event: DragEvent) => { const entity = parseOvercardEntity(event.dataTransfer?.getData(OVERCARD_ENTITY_MIME) ?? ''); setDragSlot(null); if (entity && slot.accepts.includes(entity.entityType)) { event.preventDefault(); void stage(slot, full ? inSlot[0] : undefined, entity); } else setAnnouncement(`Incompatible drop; ${slot.label} accepts ${slot.accepts.join(', ')}.`); }, 'aria-label': typeCompatible ? `${replace ? 'Replace first attachment with' : 'Stage'} ${props.held?.label ?? props.held?.entityId} in ${slot.label}` : `${slot.label} drop target${dragSlot === slot.id ? ' ready' : ' unavailable'}` }, replace ? 'Replace first + return it' : compatible ? 'Stage held card here' : dragSlot === slot.id ? 'Release to stage' : 'Drop target'),
        createElement('ol', null, inSlot.map((attachment, index) => createElement('li', { key: attachment.id, 'data-attachment-status': attachment.status, 'data-attachment-mode': attachment.mode },
          createElement('div', { className: 'hapa-overcard-slot__face' }, createElement(EntityFace, { entity: attachment.entity, rendererId: attachment.rendererId, compact: true, selected: inspecting === attachment.id, surfaceId: props.target.hostId })),
          createElement('div', null, createElement('strong', null, attachment.entity.label ?? attachment.entity.entityId), createElement('span', null, `${attachment.mode}; ${attachment.status}; position ${index + 1}`)),
          createElement('div', { className: 'hapa-overcard-slot__actions' },
            createElement('button', { type: 'button', onClick: () => setInspecting(inspecting === attachment.id ? null : attachment.id), 'aria-expanded': inspecting === attachment.id }, 'Inspect'),
            attachment.status === 'staged' && createElement('button', { type: 'button', onClick: () => void activate(attachment, slot) }, attachment.mode === 'responsibility' ? 'Request authority' : 'Activate context'),
            attachment.status === 'active' && createElement('button', { type: 'button', onClick: () => void setStatus(attachment, 'paused') }, 'Disable'),
            createElement('button', { type: 'button', disabled: index === 0, onClick: () => void reorder(attachment, -1), 'aria-label': `Move ${attachment.entity.label ?? attachment.entity.entityId} earlier` }, 'Earlier'),
            createElement('button', { type: 'button', disabled: index === inSlot.length - 1, onClick: () => void reorder(attachment, 1), 'aria-label': `Move ${attachment.entity.label ?? attachment.entity.entityId} later` }, 'Later'),
            createElement('button', { type: 'button', onClick: () => void detachAndReturn(attachment) }, 'Detach + return')),
          inspecting === attachment.id && createElement('dl', { className: 'hapa-overcard-slot__inspector' },
            createElement('dt', null, 'Source'), createElement('dd', null, attachment.provenance.source),
            createElement('dt', null, 'Updated'), createElement('dd', null, attachment.updatedAt),
            createElement('dt', null, 'Health'), createElement('dd', null, props.runtime?.health ?? 'unknown'),
            createElement('dt', null, 'Input'), createElement('dd', null, props.runtime?.input ?? 'not reported'),
            createElement('dt', null, 'Output'), createElement('dd', null, props.runtime?.output ?? 'not reported'),
            createElement('dt', null, 'Effective context'), createElement('dd', null, props.runtime?.effectiveContext?.join(', ') || 'none'),
            createElement('dt', null, 'Fallback'), createElement('dd', null, props.runtime?.fallback ?? 'process default'), props.renderInspectorExtra?.(attachment))))));
    })),
    createElement('footer', { className: 'hapa-overcard-slots__footer' }, createElement('button', { type: 'button', disabled: !lastReceipt, onClick: () => void undo() }, 'Undo'), createElement('p', { role: 'status', 'aria-live': 'polite' }, announcement)));
  return createElement(OvercardThemeBoundary, { children: content });
}

function sameHost(attachment: Attachment, target: HostTargetRegistration) { return attachment.host.nodeId === target.nodeId && attachment.host.hostId === target.hostId && (!target.processId || attachment.host.processId === target.processId); }

export function attachmentIdentity(attachment: Attachment) { return `${attachment.host.nodeId}:${attachment.host.hostId}:${attachment.host.socketId ?? ''}:${entityKey(attachment.entity)}`; }
