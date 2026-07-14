export type TelemetryProjectionState = 'healthy' | 'healthy-zero' | 'absent' | 'stale' | 'degraded' | 'offline';
export interface TelemetryProjectionMeta { present: boolean; revision: number; updatedAt: string | null; }
export interface TelemetryProjectionInput { connection: 'online' | 'reconnecting' | 'offline'; status: 'starting' | 'ready' | 'degraded' | 'offline'; entries: readonly { level?: string; at?: string }[]; projection: TelemetryProjectionMeta; now: string; staleAfterMs?: number; }

export function classifyTelemetryProjection(input: TelemetryProjectionInput): { state: TelemetryProjectionState; label: string; reason: string } {
  if (input.connection === 'offline' || input.status === 'offline') return result('offline', 'Telemetry offline', 'The shared host is offline; the last projection is not current.');
  if (input.connection === 'reconnecting' || input.status === 'degraded' || input.entries.some((entry) => entry.level === 'error')) return result('degraded', 'Telemetry degraded', 'The projection reports an error or its transport is reconnecting.');
  if (!input.projection.present) return result('absent', 'Telemetry not reported', 'No telemetry projection has been published for this node.');
  const updated = input.projection.updatedAt ? Date.parse(input.projection.updatedAt) : Number.NaN;
  const now = Date.parse(input.now); const staleAfterMs = input.staleAfterMs ?? 60_000;
  if (!Number.isFinite(updated) || !Number.isFinite(now) || now - updated > staleAfterMs) return result('stale', 'Telemetry stale', 'A telemetry projection exists but is older than the freshness budget.');
  if (input.entries.length === 0) return result('healthy-zero', 'Telemetry healthy · zero activity', 'The node published a fresh projection with no recent activity.');
  return result('healthy', 'Telemetry healthy', `${input.entries.length} recent telemetry event${input.entries.length === 1 ? '' : 's'} reported.`);
}
function result(state: TelemetryProjectionState, label: string, reason: string) { return { state, label, reason }; }

export function createOvercardDeepLink(input: { nodeId: string; resourceType: 'source' | 'binding' | 'process' | 'evidence'; resourceId: string; revision?: string | number; surfaceId?: string }) {
  const path = [input.nodeId, input.resourceType, input.resourceId].map((value) => encodeURIComponent(String(value))).join('/');
  const query = new URLSearchParams(); if (input.revision !== undefined) query.set('revision', String(input.revision)); if (input.surfaceId) query.set('surface', input.surfaceId);
  return `hapa://overcard/${path}${query.size ? `?${query}` : ''}`;
}
export function parseOvercardDeepLink(value: string) {
  const url = new URL(value); if (url.protocol !== 'hapa:' || url.hostname !== 'overcard') throw new TypeError('Not a Hapa Overcard deep link.');
  const [nodeId, resourceType, resourceId, ...extra] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!nodeId || !['source', 'binding', 'process', 'evidence'].includes(resourceType) || !resourceId || extra.length) throw new TypeError('Malformed Hapa Overcard deep link.');
  return { nodeId, resourceType: resourceType as 'source' | 'binding' | 'process' | 'evidence', resourceId, revision: url.searchParams.get('revision'), surfaceId: url.searchParams.get('surface') };
}
