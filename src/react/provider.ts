import {
  Component,
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import type { EntityRef } from '../core/contracts';
import type { TransientHeldEntity } from '../core/collection';
import { EntityRendererRegistry, renderFallbackEntity, type EntityRendererContext, type EntityRendererRegistration } from './registry';
import { OvercardStore, type OvercardReactSnapshot, type OvercardRepositoryAdapter, type OvercardStoreOptions } from './store';

interface OvercardReactContextValue {
  store: OvercardStore;
  renderers: EntityRendererRegistry;
  theme: Record<string, string>;
  held: TransientHeldEntity | null;
  setHeld: (held: TransientHeldEntity | null) => void;
}

const OvercardReactContext = createContext<OvercardReactContextValue | null>(null);

export interface OvercardProviderProps extends Pick<OvercardStoreOptions, 'clock' | 'idFactory' | 'initialSnapshot'> {
  children: ReactNode;
  adapter: OvercardRepositoryAdapter;
  renderers?: readonly EntityRendererRegistration[];
  theme?: Record<string, string>;
  store?: OvercardStore;
}

export function OvercardProvider(props: OvercardProviderProps) {
  const [store] = useState(() => props.store ?? new OvercardStore({
    adapter: props.adapter,
    clock: props.clock,
    idFactory: props.idFactory,
    initialSnapshot: props.initialSnapshot,
  }));
  const [held, setHeld] = useState<TransientHeldEntity | null>(null);
  const registry = useMemo(() => new EntityRendererRegistry(props.renderers), [props.renderers]);
  const theme = props.theme ?? {};
  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);
  const value = useMemo(() => ({ store, renderers: registry, theme, held, setHeld }), [store, registry, theme, held]);
  return createElement(OvercardReactContext.Provider, { value }, props.children);
}

export function useOvercardStore() {
  return useOvercardContext().store;
}

export function useOvercardSnapshot(): OvercardReactSnapshot {
  const store = useOvercardStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function useOvercardCatalog() { return useOvercardSnapshot().catalog; }
export function useOvercardCollections() { return useOvercardSnapshot().collections; }
export function useOvercardPlacement() { return useOvercardSnapshot().placement; }
export function useOvercardFormations() { return useOvercardSnapshot().formations; }
export function useOvercardHostTargets() { return useOvercardSnapshot().hostTargets; }
export function useOvercardAttachments() { return useOvercardSnapshot().placement.attachments; }
export function useOvercardResponsibility() { return useOvercardSnapshot().responsibilityBindings; }
export function useOvercardTelemetry() { return useOvercardSnapshot().telemetry; }
export function useOvercardSyncStatus() { return useOvercardSnapshot().sync; }
export function useOvercardCommandFocus() {
  const store = useOvercardStore();
  return { focus: useOvercardSnapshot().commandFocus, setFocus: (focus: string | null) => store.setCommandFocus(focus) };
}
export function useOvercardPickup() { const { held, setHeld } = useOvercardContext(); return { held, setHeld, cancel: () => setHeld(null) }; }

export interface EntityFaceProps extends EntityRendererContext {
  entity: EntityRef;
  rendererId?: string;
}

export function EntityFace({ entity, rendererId, ...context }: EntityFaceProps) {
  const renderer = useOvercardContext().renderers.resolve(entity, rendererId);
  return createElement('div', {
    className: 'hapa-overcard__entity-face',
    'data-entity-key': `${entity.sourceSystem}:${entity.entityType}:${entity.entityId}`,
    'data-renderer-id': renderer?.id ?? 'fallback',
  }, renderer ? renderer.render(entity, context) : renderFallbackEntity(entity));
}

export function OvercardThemeBoundary(props: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const { theme } = useOvercardContext();
  const variables = Object.fromEntries(Object.entries(theme).map(([key, value]) => [`--overcard-${key}`, value])) as CSSProperties;
  return createElement('div', { className: ['hapa-overcard', props.className].filter(Boolean).join(' '), style: { ...variables, ...props.style } }, props.children);
}

export class OvercardErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode; onError?: (error: Error, info: ErrorInfo) => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) { this.props.onError?.(error, info); }
  render() {
    if (this.state.error) return this.props.fallback ?? createElement('div', { role: 'alert', className: 'hapa-overcard__error' }, 'Overcard is unavailable.');
    return this.props.children;
  }
}

function useOvercardContext() {
  const context = useContext(OvercardReactContext);
  if (!context) throw new Error('Overcard hooks must be used inside OvercardProvider.');
  return context;
}
