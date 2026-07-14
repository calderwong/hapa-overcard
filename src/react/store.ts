import {
  createCollectionLedger,
  createPlacementLedger,
  type CollectionLedgerState,
  type PlacementLedgerState,
} from '../core';
import type { EntityRef, Formation, ResponsibilityBinding } from '../core/contracts';
import type { JSONValue } from '../core/schema';
import type { TelemetryProjectionMeta } from '../core/telemetry';

export interface HostTargetRegistration {
  id: string;
  nodeId: string;
  hostId: string;
  processId?: string;
  socketId?: string;
  label: string;
  accepts: EntityRef['entityType'][];
  rendererId?: string;
}

export interface OvercardTelemetryEntry {
  id: string;
  type: string;
  at: string;
  level: 'info' | 'warning' | 'error';
  summary: string;
  traceId?: string;
}

export interface OvercardReactSnapshot {
  status: 'starting' | 'ready' | 'degraded' | 'offline';
  revision: number;
  catalog: Record<string, EntityRef>;
  collections: CollectionLedgerState;
  placement: PlacementLedgerState;
  formations: Record<string, Formation>;
  responsibilityBindings: Record<string, ResponsibilityBinding>;
  hostTargets: HostTargetRegistration[];
  telemetry: OvercardTelemetryEntry[];
  telemetryProjection: TelemetryProjectionMeta;
  commandFocus: string | null;
  lastError: string | null;
  sync: {
    connection: 'online' | 'reconnecting' | 'offline';
    pendingCount: number;
    conflictCount: number;
    lastEventRevision: number;
    reconnectAttempt?: number;
    nextRetryAt?: string | null;
  };
}

export interface OvercardUiCommand {
  schema: 'hapa.overcard-ui-command.v1';
  id: string;
  type: string;
  at: string;
  payload: JSONValue;
}

export interface OvercardRepositoryAdapter {
  load(signal?: AbortSignal): Promise<Partial<OvercardReactSnapshot>>;
  commit(command: OvercardUiCommand, signal?: AbortSignal): Promise<Partial<OvercardReactSnapshot>>;
  subscribe(listener: (patch: Partial<OvercardReactSnapshot>) => void, signal?: AbortSignal): () => void;
}

export interface OvercardStoreOptions {
  adapter: OvercardRepositoryAdapter;
  clock?: () => string;
  idFactory?: () => string;
  initialSnapshot?: Partial<OvercardReactSnapshot>;
  reconnect?: { auto?: boolean; initialMs?: number; maxMs?: number };
}

export class OvercardAdapterLoadError extends Error {
  constructor(message: string, readonly partialSnapshot: Partial<OvercardReactSnapshot> = {}) {
    super(message);
  }
}

export class OvercardStore {
  #adapter: OvercardRepositoryAdapter;
  #clock: () => string;
  #idFactory: () => string;
  #snapshot: OvercardReactSnapshot;
  #listeners = new Set<() => void>();
  #abort: AbortController | null = null;
  #unsubscribeAdapter: (() => void) | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #initialReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #initialReconnectMs: number;
  #currentReconnectMs: number;
  #maxReconnectMs: number;
  #autoReconnect: boolean;
  #reconnectAttempt = 0;

  constructor(options: OvercardStoreOptions) {
    this.#adapter = options.adapter;
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? defaultId;
    this.#snapshot = mergeSnapshot(createEmptyOvercardSnapshot(), options.initialSnapshot ?? {});
    this.#initialReconnectMs = Math.max(50, options.reconnect?.initialMs ?? 250);
    this.#currentReconnectMs = this.#initialReconnectMs;
    this.#maxReconnectMs = Math.max(this.#initialReconnectMs, options.reconnect?.maxMs ?? 30_000);
    this.#autoReconnect = options.reconnect?.auto !== false;
  }

  getSnapshot = (): OvercardReactSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  async start(): Promise<void> {
    if (this.#abort) return;
    const controller = new AbortController();
    this.#abort = controller;
    this.#set({ status: 'starting', lastError: null });
    try {
      const loaded = await this.#adapter.load(controller.signal);
      this.#merge(loaded);
      if (this.#abort !== controller || controller.signal.aborted) return;
      this.#set({
        status: 'ready',
        lastError: null,
        sync: loaded.sync ?? { ...this.#snapshot.sync, connection: 'online', reconnectAttempt: 0, nextRetryAt: null },
      });
      this.#currentReconnectMs = this.#initialReconnectMs;
      this.#reconnectAttempt = 0;
      this.#unsubscribeAdapter = this.#adapter.subscribe((patch) => this.#merge(patch), controller.signal);
    } catch (error) {
      if (this.#abort === controller && !controller.signal.aborted) {
        if (error instanceof OvercardAdapterLoadError) this.#merge(error.partialSnapshot);
        this.#set({ status: 'degraded', lastError: errorMessage(error), sync: { ...this.#snapshot.sync, connection: 'reconnecting' } });
        this.#scheduleInitialReconnect();
      }
    }
  }

  async reconnectNow(): Promise<void> {
    this.#clearInitialReconnect();
    this.#unsubscribeAdapter?.();
    this.#unsubscribeAdapter = null;
    this.#abort?.abort();
    this.#abort = null;
    this.#currentReconnectMs = this.#initialReconnectMs;
    this.#reconnectAttempt = 0;
    await this.start();
  }

  stop(): void {
    this.#clearInitialReconnect();
    this.#unsubscribeAdapter?.();
    this.#unsubscribeAdapter = null;
    this.#abort?.abort();
    this.#abort = null;
    this.#set({ status: 'offline' });
  }

  #scheduleInitialReconnect() {
    if (!this.#autoReconnect || this.#initialReconnectTimer || !this.#abort || this.#abort.signal.aborted) return;
    const delay = this.#currentReconnectMs;
    this.#reconnectAttempt += 1;
    this.#set({ sync: { ...this.#snapshot.sync, connection: 'reconnecting', reconnectAttempt: this.#reconnectAttempt, nextRetryAt: new Date(Date.now() + delay).toISOString() } });
    this.#initialReconnectTimer = setTimeout(() => {
      this.#initialReconnectTimer = null;
      this.#unsubscribeAdapter?.();
      this.#unsubscribeAdapter = null;
      this.#abort?.abort();
      this.#abort = null;
      void this.start();
    }, delay);
    this.#currentReconnectMs = Math.min(this.#currentReconnectMs * 2, this.#maxReconnectMs);
  }

  #clearInitialReconnect() {
    if (this.#initialReconnectTimer) clearTimeout(this.#initialReconnectTimer);
    this.#initialReconnectTimer = null;
  }

  dispatch(type: string, payload: JSONValue): Promise<OvercardUiCommand> {
    const command: OvercardUiCommand = {
      schema: 'hapa.overcard-ui-command.v1',
      id: this.#idFactory(),
      type,
      at: this.#clock(),
      payload: structuredClone(payload),
    };
    const operation = this.#queue.then(async () => {
      try {
        const patch = await this.#adapter.commit(command, this.#abort?.signal);
        this.#merge(patch);
        return command;
      } catch (error) {
        this.#set({ status: 'degraded', lastError: errorMessage(error) });
        throw error;
      }
    });
    this.#queue = operation.catch(() => undefined);
    return operation;
  }

  setCommandFocus(focus: string | null): void {
    this.#set({ commandFocus: focus });
  }

  #merge(patch: Partial<OvercardReactSnapshot>) {
    if (patch.revision !== undefined && patch.revision < this.#snapshot.revision) return;
    this.#snapshot = mergeSnapshot(this.#snapshot, patch);
    this.#emit();
  }

  #set(patch: Partial<OvercardReactSnapshot>) {
    this.#snapshot = { ...this.#snapshot, ...patch };
    this.#emit();
  }

  #emit() {
    for (const listener of this.#listeners) listener();
  }
}

export function createEmptyOvercardSnapshot(): OvercardReactSnapshot {
  return {
    status: 'offline',
    revision: 0,
    catalog: {},
    collections: createCollectionLedger(),
    placement: createPlacementLedger(),
    formations: {},
    responsibilityBindings: {},
    hostTargets: [],
    telemetry: [],
    telemetryProjection: { present: false, revision: 0, updatedAt: null },
    commandFocus: null,
    lastError: null,
    sync: { connection: 'offline', pendingCount: 0, conflictCount: 0, lastEventRevision: 0, reconnectAttempt: 0, nextRetryAt: null },
  };
}

function mergeSnapshot(current: OvercardReactSnapshot, patch: Partial<OvercardReactSnapshot>): OvercardReactSnapshot {
  return {
    ...current,
    ...patch,
    catalog: patch.catalog ?? current.catalog,
    collections: patch.collections ?? current.collections,
    placement: patch.placement ?? current.placement,
    formations: patch.formations ?? current.formations,
    responsibilityBindings: patch.responsibilityBindings ?? current.responsibilityBindings,
    hostTargets: patch.hostTargets ?? current.hostTargets,
    telemetry: patch.telemetry ?? current.telemetry,
    telemetryProjection: patch.telemetryProjection ?? current.telemetryProjection,
    sync: patch.sync ?? current.sync,
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

let fallbackId = 0;
function defaultId() {
  return globalThis.crypto?.randomUUID?.() ?? `overcard-ui-${Date.now()}-${++fallbackId}`;
}
