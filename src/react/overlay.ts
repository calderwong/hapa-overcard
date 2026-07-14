import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { applySpatialCommand, type SpatialLayoutPreset, type SpatialPose, type SpatialSemanticCommand } from '../core/spatial';
import type { EntityRef, Placement } from '../core/contracts';
import type { JSONValue } from '../core/schema';
import { EntityFace, OvercardThemeBoundary, useOvercardCommandFocus, useOvercardFormations, useOvercardPlacement, useOvercardStore } from './provider';

export interface SpatialProjectionModel {
  surfaceId: string;
  placements: Placement[];
  selectedPlacementId: string | null;
  held: EntityRef | null;
  reducedMotion: boolean;
  execute(command: SpatialSemanticCommand): Promise<void>;
  select(id: string | null): void;
  pickup(entity: EntityRef): void;
  cancel(): void;
}

export interface OvercardSpatialSurfaceProps {
  surfaceId: string;
  actor: string;
  label?: string;
  projection?: (model: SpatialProjectionModel) => ReactNode;
  initialHeld?: EntityRef | null;
  onHeldChange?: (entity: EntityRef | null) => void;
}

export function useOvercardSpatialSurface(props: Pick<OvercardSpatialSurfaceProps, 'surfaceId' | 'actor' | 'initialHeld' | 'onHeldChange'>): SpatialProjectionModel {
  const placement = useOvercardPlacement();
  const store = useOvercardStore();
  const { focus, setFocus } = useOvercardCommandFocus();
  const [held, setHeld] = useState<EntityRef | null>(props.initialHeld ?? null);
  const [selectedPlacementId, setSelected] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();
  const sequence = useRef(0);
  const placements = useMemo(() => Object.values(placement.placements).filter((item) => item.status !== 'removed' && item.destination?.surfaceId === props.surfaceId), [placement, props.surfaceId]);

  const updateHeld = useCallback((entity: EntityRef | null) => { setHeld(entity); props.onHeldChange?.(entity); }, [props.onHeldChange]);
  const execute = useCallback(async (semantic: SpatialSemanticCommand) => {
    const at = new Date().toISOString();
    const id = `${props.surfaceId}:${at}:${++sequence.current}`;
    const { receipt } = applySpatialCommand(placement, semantic, { surfaceId: props.surfaceId, actor: props.actor, at, id, provenance: { source: '@hapa/overcard/react', actor: props.actor, createdAt: at, traceId: id } });
    await store.dispatch('state.upsert', { record: { kind: 'placement-ledger', id: 'canonical', value: receipt.state as unknown as JSONValue, summary: `Spatial ${semantic.type}` } });
  }, [placement, props.actor, props.surfaceId, store]);

  const cancel = useCallback(() => { updateHeld(null); setSelected(null); }, [updateHeld]);
  useEffect(() => {
    if (focus !== props.surfaceId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      if (event.key === 'Escape') { event.preventDefault(); cancel(); return; }
      const selected = selectedPlacementId;
      if (!selected) return;
      const delta: Partial<SpatialPose> | null = event.key === 'ArrowLeft' ? { x: -10 } : event.key === 'ArrowRight' ? { x: 10 } : event.key === 'ArrowUp' ? { y: -10 } : event.key === 'ArrowDown' ? { y: 10 } : event.key === '[' ? { z: -10 } : event.key === ']' ? { z: 10 } : null;
      if (delta) { event.preventDefault(); void execute({ type: 'placement.nudge', placementId: selected, delta }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancel, execute, focus, props.surfaceId, selectedPlacementId]);

  return { surfaceId: props.surfaceId, placements, selectedPlacementId, held, reducedMotion, execute, select: (id) => { setFocus(props.surfaceId); setSelected(id); }, pickup: (entity) => { setFocus(props.surfaceId); updateHeld(entity); }, cancel };
}

export function OvercardSpatialSurface(props: OvercardSpatialSurfaceProps) {
  const model = useOvercardSpatialSurface(props);
  const formations = useOvercardFormations();
  const [announcement, setAnnouncement] = useState('Spatial surface ready.');
  const layout = async (preset: SpatialLayoutPreset) => { await model.execute({ type: 'surface.layout', preset }); setAnnouncement(`Applied ${preset} layout.`); };
  const field = props.projection ? props.projection(model) : createElement('div', { className: 'hapa-overcard-spatial__field', 'data-projection': 'css-3d' },
    model.placements.map((placement) => {
      const pose = placement.destination?.pose ?? { x: 0, y: 0, z: 0, scale: 1 };
      return createElement('button', {
        key: placement.id, type: 'button', className: `hapa-overcard-spatial__card${model.selectedPlacementId === placement.id ? ' is-selected' : ''}`,
        style: { transform: `translate3d(${pose.x}px, ${pose.y}px, ${pose.z ?? 0}px) scale(${pose.scale ?? 1})` },
        onClick: () => model.select(placement.id), 'aria-pressed': model.selectedPlacementId === placement.id,
        'aria-label': `${placement.entity.label ?? placement.entity.entityId}; position ${Math.round(pose.x)}, ${Math.round(pose.y)}, depth ${Math.round(pose.z ?? 0)}`,
      }, createElement(EntityFace, { entity: placement.entity, rendererId: placement.rendererId, compact: false, selected: model.selectedPlacementId === placement.id, surfaceId: props.surfaceId }));
    }),
    model.held && createElement('button', { type: 'button', className: 'hapa-overcard-spatial__held', onClick: async () => { await model.execute({ type: 'entity.place', entity: model.held!, pose: { x: 0, y: 0, z: 0, scale: 1 } }); model.cancel(); setAnnouncement('Placed held entity at surface center.'); } }, `Place ${model.held.label ?? model.held.entityId}`));
  return createElement(OvercardThemeBoundary, { className: 'hapa-overcard-spatial', children:
    createElement('section', { 'aria-label': props.label ?? 'Overcard spatial surface', onPointerDown: () => model.select(model.selectedPlacementId), tabIndex: -1 },
      createElement('div', { className: 'hapa-overcard-spatial__toolbar', role: 'toolbar', 'aria-label': 'Spatial layout and recovery' },
        (['grid', 'fan', 'stack', 'line'] as SpatialLayoutPreset[]).map((preset) => createElement('button', { key: preset, type: 'button', disabled: !model.placements.length, onClick: () => void layout(preset) }, preset)),
        createElement('button', { type: 'button', disabled: !model.placements.length, onClick: async () => { await model.execute({ type: 'surface.recover' }); setAnnouncement('Recovered all cards into view.'); } }, 'Recover all'),
        createElement('button', { type: 'button', onClick: model.cancel }, 'Cancel')),
      field,
      createElement('aside', { className: 'hapa-overcard-spatial__formations', 'aria-label': 'Formations' },
        createElement('strong', null, 'Formations'),
        Object.values(formations).map((formation) => createElement('button', { key: formation.id, type: 'button', onClick: async () => { await model.execute({ type: 'formation.apply', formation }); setAnnouncement(`Applied formation ${formation.name}.`); } }, formation.name))),
      createElement('p', { className: 'hapa-overcard__sr-only', 'aria-live': 'polite' }, announcement),
      createElement('p', { className: 'hapa-overcard-spatial__help' }, 'Arrow keys move the selected card. Brackets change depth. Escape cancels.')) });
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => { if (typeof matchMedia === 'undefined') return; const media = matchMedia('(prefers-reduced-motion: reduce)'); const listener = () => setReduced(media.matches); media.addEventListener('change', listener); return () => media.removeEventListener('change', listener); }, []);
  return reduced;
}
function isTypingTarget(target: EventTarget | null) { return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)); }
