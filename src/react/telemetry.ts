import { createElement } from 'react';
import { classifyTelemetryProjection } from '../core/telemetry';
import { useOvercardSnapshot } from './provider';

export function OvercardTelemetryBadge(props: { now?: string; staleAfterMs?: number; className?: string }) {
  const snapshot = useOvercardSnapshot();
  const status = classifyTelemetryProjection({ connection: snapshot.sync.connection, status: snapshot.status, entries: snapshot.telemetry, projection: snapshot.telemetryProjection, now: props.now ?? new Date().toISOString(), staleAfterMs: props.staleAfterMs });
  return createElement('output', { className: ['hapa-overcard-telemetry', props.className].filter(Boolean).join(' '), 'data-telemetry-state': status.state, 'data-overcard-revision': snapshot.revision, title: status.reason, 'aria-label': status.label }, status.label);
}
