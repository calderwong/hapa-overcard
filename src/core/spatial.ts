import type { EntityRef, Formation, Placement } from './contracts';
import { commitPlacementCommand, createRecoverAllCommand, type PlacementLedgerCommand, type PlacementLedgerProvenance, type PlacementLedgerState } from './placement-ledger';

export type SpatialLayoutPreset = 'grid' | 'fan' | 'stack' | 'line';
export type SpatialSemanticCommand =
  | { type: 'entity.place'; entity: EntityRef; rendererId?: string; pose: SpatialPose; zoneId?: string; operation?: Placement['operation'] }
  | { type: 'placement.nudge'; placementId: string; delta: Partial<SpatialPose> }
  | { type: 'surface.layout'; preset: SpatialLayoutPreset }
  | { type: 'surface.recover'; zoneId?: string }
  | { type: 'formation.apply'; formation: Formation };

export interface SpatialPose { x: number; y: number; z: number; scale: number }
export interface SpatialCommandContext {
  surfaceId: string;
  actor: string;
  at: string;
  id: string;
  provenance: PlacementLedgerProvenance;
}

export function applySpatialCommand(state: PlacementLedgerState, semantic: SpatialSemanticCommand, context: SpatialCommandContext) {
  const command = compileSpatialCommand(state, semantic, context);
  return { command, receipt: commitPlacementCommand(state, command) };
}

export function compileSpatialCommand(state: PlacementLedgerState, semantic: SpatialSemanticCommand, context: SpatialCommandContext): PlacementLedgerCommand {
  const active = placementsForSurface(state, context.surfaceId);
  if (semantic.type === 'surface.recover') {
    return createRecoverAllCommand({
      state, id: context.id, surfaceId: context.surfaceId, actor: context.actor, at: context.at, provenance: context.provenance,
      destinations: Object.fromEntries(active.map((placement, index) => [placement.id, address(context.surfaceId, semantic.zoneId ?? 'recovered', layoutPose('grid', index, active.length))])),
    });
  }
  const operations: PlacementLedgerCommand['operations'] = [];
  if (semantic.type === 'entity.place') {
    operations.push({ type: 'placement.upsert', placement: makePlacement(`${context.id}:placement`, semantic.entity, semantic.rendererId, semantic.operation ?? 'move', address(context.surfaceId, semantic.zoneId ?? 'field', semantic.pose), context) });
  } else if (semantic.type === 'placement.nudge') {
    const current = state.placements[semantic.placementId];
    if (!current?.destination || current.destination.surfaceId !== context.surfaceId) throw new Error(`Placement is not active on surface ${context.surfaceId}.`);
    const pose = normalizePose(current.destination.pose);
    operations.push({ type: 'placement.upsert', placement: { ...structuredClone(current), destination: { ...structuredClone(current.destination), pose: { ...pose, ...addPose(pose, semantic.delta) } }, expectedRevision: current.revision, updatedAt: context.at, updatedBy: context.actor } });
  } else if (semantic.type === 'surface.layout') {
    active.forEach((current, index) => operations.push({ type: 'placement.upsert', placement: { ...structuredClone(current), destination: { ...structuredClone(current.destination!), pose: layoutPose(semantic.preset, index, active.length) }, expectedRevision: current.revision, updatedAt: context.at, updatedBy: context.actor } }));
  } else {
    semantic.formation.members.forEach((member, index) => {
      const id = `formation:${semantic.formation.id}:${member.entity.sourceSystem}:${member.entity.entityType}:${member.entity.entityId}`;
      const current = state.placements[id];
      const pose = normalizePose(member.pose);
      operations.push({ type: 'placement.upsert', placement: current
        ? { ...structuredClone(current), destination: address(context.surfaceId, member.zone ?? 'formation', pose), expectedRevision: current.revision, updatedAt: context.at, updatedBy: context.actor }
        : makePlacement(id, member.entity, undefined, 'copy', address(context.surfaceId, member.zone ?? 'formation', pose), context) });
      void index;
    });
  }
  if (!operations.length) throw new Error('Spatial command has no placements to change.');
  return { schema: 'hapa.placement-command.v1', id: context.id, expectedLedgerRevision: state.revision, actor: context.actor, at: context.at, provenance: context.provenance, operations };
}

export function layoutPose(preset: SpatialLayoutPreset, index: number, total: number): SpatialPose {
  if (preset === 'stack') return { x: index * 8, y: index * -5, z: index * 8, scale: 1 };
  if (preset === 'line') return { x: (index - (total - 1) / 2) * 150, y: 0, z: 0, scale: 1 };
  if (preset === 'fan') {
    const angle = (index - (total - 1) / 2) * 0.18;
    return { x: Math.sin(angle) * 420, y: Math.abs(angle) * 80, z: index, scale: 1 };
  }
  const columns = Math.max(1, Math.ceil(Math.sqrt(total)));
  return { x: (index % columns - (columns - 1) / 2) * 150, y: (Math.floor(index / columns) - (Math.ceil(total / columns) - 1) / 2) * 190, z: 0, scale: 1 };
}

function placementsForSurface(state: PlacementLedgerState, surfaceId: string) {
  return Object.values(state.placements).filter((placement) => placement.status !== 'removed' && placement.destination?.surfaceId === surfaceId).sort((a, b) => a.id.localeCompare(b.id));
}
function address(surfaceId: string, zoneId: string, pose: SpatialPose) { return { surfaceId, zoneId, pose }; }
function normalizePose(pose?: { x: number; y: number; z?: number; scale?: number }): SpatialPose { return { x: pose?.x ?? 0, y: pose?.y ?? 0, z: pose?.z ?? 0, scale: pose?.scale ?? 1 }; }
function addPose(pose: SpatialPose, delta: Partial<SpatialPose>): SpatialPose { return { x: pose.x + (delta.x ?? 0), y: pose.y + (delta.y ?? 0), z: pose.z + (delta.z ?? 0), scale: Math.max(0.1, pose.scale + (delta.scale ?? 0)) }; }
function makePlacement(id: string, entity: EntityRef, rendererId: string | undefined, operation: Placement['operation'], destination: NonNullable<Placement['destination']>, context: SpatialCommandContext): Placement {
  return { schema: 'hapa.placement.v2', id, entity: structuredClone(entity), ...(rendererId ? { rendererId } : {}), operation, origin: null, destination, status: 'active', revision: 1, expectedRevision: 0, updatedAt: context.at, updatedBy: context.actor, provenance: structuredClone(context.provenance) };
}
