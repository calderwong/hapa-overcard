import { createElement, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { applyCollectionCommand, pickUpEntity, type EntityRef, type TransientHeldEntity } from '../core';
import type { JSONValue } from '../core/schema';
import { useOvercardCollections, useOvercardPickup, useOvercardStore } from './provider';

export const OVERCARD_ENTITY_MIME = 'application/vnd.hapa.overcard.entity+json';

export function serializeOvercardEntity(entity: EntityRef) { return JSON.stringify({ schema: 'hapa.overcard-drag-payload.v1', entity }); }
export function parseOvercardEntity(raw: string): EntityRef | null { try { const parsed = JSON.parse(raw); return parsed?.schema === 'hapa.overcard-drag-payload.v1' && parsed.entity?.schema === 'hapa.entity-ref.v2' ? parsed.entity : null; } catch { return null; } }

export function useOvercardPickupSource(input: { entity: EntityRef; surfaceId: string; actor: string; originCollectionId?: string; threshold?: number }) {
  const pickup = useOvercardPickup();
  const pointer = useRef<{ id: number; x: number; y: number; crossed: boolean } | null>(null);
  const threshold = input.threshold ?? 7;
  const hold = () => pickup.setHeld(pickUpEntity({ entity: input.entity, surfaceId: input.surfaceId, originCollectionId: input.originCollectionId, actor: input.actor, at: new Date().toISOString() }));
  return {
    draggable: true,
    onDragStart(event: DragEvent<HTMLElement>) { event.dataTransfer.setData(OVERCARD_ENTITY_MIME, serializeOvercardEntity(input.entity)); event.dataTransfer.effectAllowed = 'copyMove'; hold(); },
    onDragEnd() { pickup.cancel(); },
    onPointerDown(event: PointerEvent<HTMLElement>) { event.currentTarget.setPointerCapture?.(event.pointerId); pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, crossed: false }; },
    onPointerMove(event: PointerEvent<HTMLElement>) { if (pointer.current?.id !== event.pointerId) return; if (Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) >= threshold) pointer.current.crossed = true; },
    onPointerUp(event: PointerEvent<HTMLElement>) { if (pointer.current?.id === event.pointerId && pointer.current.crossed) hold(); event.currentTarget.releasePointerCapture?.(event.pointerId); pointer.current = null; },
    onPointerCancel() { pointer.current = null; },
    onLostPointerCapture() { pointer.current = null; },
    onKeyDown(event: KeyboardEvent<HTMLElement>) { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); hold(); } },
    pickup: hold,
  };
}

export function OvercardPickupActions(props: { entity: EntityRef; surfaceId: string; actor: string; readOnly?: boolean; className?: string }) {
  const source = useOvercardPickupSource(props);
  const { pickup, ...sourceProps } = source;
  const collections = useOvercardCollections();
  const store = useOvercardStore();
  const [status, setStatus] = useState('');
  const active = collections.activeHands[props.surfaceId];
  const hand = active?.collectionId ? collections.collections[active.collectionId] : Object.values(collections.collections).find((entry) => entry.kind === 'hand' && entry.activeForSurfaces?.includes(props.surfaceId));
  const add = async () => {
    if (!hand) return;
    const at = new Date().toISOString(); const id = globalThis.crypto?.randomUUID?.() ?? `pickup-${Date.now()}`;
    try {
      const receipt = applyCollectionCommand(collections, { id, operation: 'copy', entity: props.entity, toCollectionId: hand.id, expectedToRevision: hand.revision, actor: props.actor, at, provenance: { source: `${props.surfaceId}:pickup-action`, actor: props.actor, createdAt: at, traceId: id } });
      await store.dispatch('state.upsert', { record: { kind: 'collection-ledger', id: 'canonical', value: receipt.state as unknown as JSONValue, summary: `Add ${props.entity.label ?? props.entity.entityId} to Hand` } });
      setStatus(`Added to ${hand.name}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  };
  return createElement('span', { className: ['hapa-overcard-pickup-actions', props.className].filter(Boolean).join(' '), ...sourceProps },
    createElement('button', { type: 'button', onClick: pickup, 'aria-label': `Pick up ${props.entity.label ?? props.entity.entityId}` }, 'Pick up'),
    createElement('button', { type: 'button', onClick: () => void add(), disabled: !hand, 'aria-label': `Add ${props.entity.label ?? props.entity.entityId} to active Hand` }, 'Add to Hand'),
    props.readOnly ? createElement('span', null, 'Copy only') : null,
    createElement('span', { className: 'hapa-overcard__sr-only', 'aria-live': 'polite' }, status));
}
