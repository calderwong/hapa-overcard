import { OvercardHttpClient, OvercardHttpError } from '../host/client';
import type { HostCommand, HostSnapshot, StoredHostEvent } from '../host/repository';
import type { JSONValue } from '../core/schema';
import type { OvercardReactSnapshot, OvercardRepositoryAdapter, OvercardUiCommand } from './store';

export interface OvercardRecordCodec {
  project(snapshot: HostSnapshot): Partial<OvercardReactSnapshot>;
  encode(command: OvercardUiCommand, expectedRevision: number, actor: string): HostCommand;
}

export interface OvercardSyncAdapterOptions {
  baseUrl: string;
  token?: string;
  actor: string;
  codec?: OvercardRecordCodec;
  reconnect?: { initialMs?: number; maxMs?: number };
  queuePolicy?: 'automatic' | 'reject';
}

export interface PendingSyncCommand {
  queueId: string;
  commandId: string;
  type: string;
  recordKey: string | null;
  status: 'queued' | 'conflict';
  expectedRevision: number;
  actualRevision?: number;
  error: string;
}

export class OvercardConflictError extends Error {
  readonly code = 'overcard_conflict';
  constructor(readonly commandId: string, readonly expectedRevision: number, readonly actualRevision: number) {
    super(`Overcard command ${commandId} conflicted: expected revision ${expectedRevision}, host revision ${actualRevision}.`);
  }
}

export class OvercardQueuedCommandError extends Error {
  readonly code = 'overcard_queued';
  constructor(readonly queueId: string, readonly commandId: string) {
    super(`Overcard command ${commandId} is queued locally and has not been shared.`);
  }
}

export class OvercardUnavailableError extends Error {
  readonly code = 'overcard_unavailable';
  constructor(readonly commandId: string) { super(`Overcard command ${commandId} was not queued because the shared host is unavailable.`); }
}

type InternalPending = PendingSyncCommand & { command: HostCommand };

export class OvercardSyncAdapter implements OvercardRepositoryAdapter {
  #client: OvercardHttpClient;
  #actor: string;
  #codec: OvercardRecordCodec;
  #hostRevision = 0;
  #records: HostSnapshot['records'] = {};
  #pending = new Map<string, InternalPending>();
  #listener: ((patch: Partial<OvercardReactSnapshot>) => void) | null = null;
  #stopStream: (() => void) | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #reconnectMs: number;
  #initialReconnectMs: number;
  #maxReconnectMs: number;
  #subscriptionSignal: AbortSignal | undefined;
  #queuePolicy: 'automatic' | 'reject';

  constructor(options: OvercardSyncAdapterOptions) {
    this.#client = new OvercardHttpClient({ baseUrl: options.baseUrl, token: options.token });
    this.#actor = options.actor;
    this.#codec = options.codec ?? defaultRecordCodec;
    this.#initialReconnectMs = Math.max(50, options.reconnect?.initialMs ?? 250);
    this.#maxReconnectMs = Math.max(this.#initialReconnectMs, options.reconnect?.maxMs ?? 30_000);
    this.#reconnectMs = this.#initialReconnectMs;
    this.#queuePolicy = options.queuePolicy ?? 'automatic';
  }

  async load(signal?: AbortSignal): Promise<Partial<OvercardReactSnapshot>> {
    const snapshot = await this.#client.snapshot(signal);
    this.#acceptSnapshot(snapshot);
    return { ...this.#codec.project(snapshot), status: 'ready', lastError: null, sync: this.#sync('online') };
  }

  async commit(command: OvercardUiCommand, signal?: AbortSignal): Promise<Partial<OvercardReactSnapshot>> {
    assertSafeUiCommand(command);
    const hostCommand = this.#codec.encode(command, this.#hostRevision, this.#actor);
    try {
      const event = await this.#client.command(hostCommand, signal);
      this.#applyEvent(event);
      return { ...this.#project(), status: 'ready', lastError: null, sync: this.#sync('online') };
    } catch (error) {
      if (error instanceof OvercardHttpError && error.status === 409) {
        const body = isRecord(error.body) ? error.body : {};
        const actual = Number(body.actual ?? this.#hostRevision);
        const conflict = new OvercardConflictError(command.id, hostCommand.expectedRevision, actual);
        this.#queue(hostCommand, command, 'conflict', conflict.message, actual);
        this.#emit({ status: 'degraded', lastError: conflict.message, sync: this.#sync('online') });
        throw conflict;
      }
      if (this.#queuePolicy === 'reject') {
        this.#emit({ status: 'degraded', lastError: 'Shared host unavailable; command was not queued.', sync: this.#sync('offline') });
        throw new OvercardUnavailableError(command.id);
      }
      const queueId = this.#queue(hostCommand, command, 'queued', 'Host unavailable; explicit retry or discard required.');
      this.#emit({ status: 'degraded', lastError: 'Shared host unavailable; command queued locally.', sync: this.#sync('offline') });
      throw new OvercardQueuedCommandError(queueId, command.id);
    }
  }

  subscribe(listener: (patch: Partial<OvercardReactSnapshot>) => void, signal?: AbortSignal): () => void {
    this.#listener = listener;
    this.#subscriptionSignal = signal;
    this.#connectStream();
    const abort = () => this.#disconnect();
    signal?.addEventListener('abort', abort, { once: true });
    return abort;
  }

  pendingCommands(): PendingSyncCommand[] {
    return [...this.#pending.values()].map(({ command: _command, ...pending }) => structuredClone(pending));
  }

  async retryPending(queueId: string, options: { rebase?: boolean; signal?: AbortSignal } = {}): Promise<Partial<OvercardReactSnapshot>> {
    const pending = this.#pending.get(queueId);
    if (!pending) throw new Error(`Unknown pending Overcard command: ${queueId}.`);
    if (options.rebase) this.#acceptSnapshot(await this.#client.snapshot(options.signal));
    const command = { ...pending.command, ...(options.rebase ? { expectedRevision: this.#hostRevision } : {}) };
    try {
      const event = await this.#client.command(command, options.signal);
      this.#pending.delete(queueId);
      this.#applyEvent(event);
      const patch = { ...this.#project(), status: 'ready' as const, lastError: null, sync: this.#sync('online') };
      this.#emit(patch);
      return patch;
    } catch (error) {
      if (error instanceof OvercardHttpError && error.status === 409) {
        const body = isRecord(error.body) ? error.body : {};
        pending.status = 'conflict';
        pending.actualRevision = Number(body.actual ?? this.#hostRevision);
        pending.error = 'Retry conflicted; inspect and explicitly rebase or discard.';
      }
      this.#emit({ status: 'degraded', lastError: pending.error, sync: this.#sync('offline') });
      throw error;
    }
  }

  discardPending(queueId: string): boolean {
    const removed = this.#pending.delete(queueId);
    if (removed) this.#emit({ sync: this.#sync(this.#stopStream ? 'online' : 'offline') });
    return removed;
  }

  #connectStream() {
    if (this.#subscriptionSignal?.aborted || !this.#listener) return;
    this.#stopStream?.();
    this.#stopStream = this.#client.subscribe(
      (event) => void this.#receiveEvent(event),
      {
        afterRevision: this.#hostRevision,
        signal: this.#subscriptionSignal,
        onOpen: () => this.#streamOpened(),
        onError: () => this.#scheduleReconnect(),
      },
    );
  }

  async #receiveEvent(event: StoredHostEvent) {
    if (event.revision <= this.#hostRevision) return;
    if (event.revision !== this.#hostRevision + 1) {
      try {
        const snapshot = await this.#client.snapshot(this.#subscriptionSignal);
        this.#acceptSnapshot(snapshot);
        this.#emit({ ...this.#project(), status: 'ready', lastError: null, sync: this.#sync('online') });
      } catch {
        this.#scheduleReconnect();
      }
      return;
    }
    this.#applyEvent(event);
    this.#reconnectMs = this.#initialReconnectMs;
    this.#emit({ ...this.#project(), status: 'ready', lastError: null, sync: this.#sync('online') });
  }

  #streamOpened() {
    if (this.#subscriptionSignal?.aborted || !this.#listener) return;
    this.#reconnectMs = this.#initialReconnectMs;
    this.#emit({ ...this.#project(), status: 'ready', lastError: null, sync: this.#sync('online') });
  }

  #scheduleReconnect() {
    if (this.#subscriptionSignal?.aborted || this.#reconnectTimer) return;
    const stopStream = this.#stopStream;
    this.#stopStream = null;
    stopStream?.();
    this.#emit({ status: 'degraded', lastError: 'Shared event stream disconnected; reconnecting.', sync: this.#sync('reconnecting') });
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connectStream();
    }, this.#reconnectMs);
    this.#reconnectMs = Math.min(this.#reconnectMs * 2, this.#maxReconnectMs);
  }

  #disconnect() {
    this.#stopStream?.();
    this.#stopStream = null;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    this.#listener = null;
  }

  #acceptSnapshot(snapshot: HostSnapshot) {
    this.#hostRevision = snapshot.revision;
    this.#records = structuredClone(snapshot.records);
  }

  #applyEvent(event: StoredHostEvent) {
    if (event.revision <= this.#hostRevision) return;
    const payload = event.payload as { key?: string; record?: { kind: string; id: string; value: JSONValue; summary?: string } };
    if (event.type === 'state.upserted' && payload.key && payload.record) {
      this.#records[payload.key] = {
        key: payload.key,
        kind: payload.record.kind,
        id: payload.record.id,
        value: structuredClone(payload.record.value),
        ...(payload.record.summary === undefined ? {} : { summary: payload.record.summary }),
        revision: event.revision,
        updatedAt: event.at,
      };
    } else if (event.type === 'state.deleted' && payload.key) delete this.#records[payload.key];
    this.#hostRevision = event.revision;
  }

  #project() {
    return this.#codec.project({
      schema: 'hapa.overcard-host-snapshot.v1',
      revision: this.#hostRevision,
      lastHash: '',
      generatedAt: new Date().toISOString(),
      records: this.#records,
      snapshotHash: '',
    });
  }

  #queue(hostCommand: HostCommand, uiCommand: OvercardUiCommand, status: InternalPending['status'], error: string, actualRevision?: number) {
    const queueId = `pending:${uiCommand.id}`;
    this.#pending.set(queueId, {
      queueId,
      commandId: uiCommand.id,
      type: uiCommand.type,
      recordKey: hostCommand.type === 'state.upsert' && hostCommand.record ? `${hostCommand.record.kind}:${hostCommand.record.id}` : hostCommand.key ?? null,
      status,
      expectedRevision: hostCommand.expectedRevision,
      ...(actualRevision === undefined ? {} : { actualRevision }),
      error,
      command: hostCommand,
    });
    return queueId;
  }

  #sync(connection: OvercardReactSnapshot['sync']['connection']): OvercardReactSnapshot['sync'] {
    const pending = [...this.#pending.values()];
    return {
      connection,
      pendingCount: pending.length,
      conflictCount: pending.filter((entry) => entry.status === 'conflict').length,
      lastEventRevision: this.#hostRevision,
    };
  }

  #emit(patch: Partial<OvercardReactSnapshot>) {
    this.#listener?.(patch);
  }
}

export const defaultRecordCodec: OvercardRecordCodec = {
  project(snapshot) {
    const projection: Partial<OvercardReactSnapshot> = {
      revision: snapshot.revision,
      catalog: {},
      formations: {},
      responsibilityBindings: {},
      hostTargets: [],
      telemetry: [],
      telemetryProjection: { present: false, revision: 0, updatedAt: null },
    };
    for (const record of Object.values(snapshot.records)) {
      const value = record.value;
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      if (record.kind === 'overcard-react-snapshot') Object.assign(projection, value, { revision: snapshot.revision });
      else if (record.kind === 'entity-ref') projection.catalog![record.id] = value as never;
      else if (record.kind === 'collection-ledger') projection.collections = value as never;
      else if (record.kind === 'placement-ledger') projection.placement = value as never;
      else if (record.kind === 'formation') projection.formations![record.id] = value as never;
      else if (record.kind === 'responsibility-binding') projection.responsibilityBindings![record.id] = value as never;
      else if (record.kind === 'host-target') projection.hostTargets!.push(value as never);
      else if (record.kind === 'telemetry') { projection.telemetry!.push(value as never); projection.telemetryProjection = { present: true, revision: record.revision, updatedAt: record.updatedAt }; }
      else if (record.kind === 'telemetry-projection') { const entries = Array.isArray((value as any).entries) ? (value as any).entries : []; projection.telemetry!.push(...entries as never[]); projection.telemetryProjection = { present: true, revision: record.revision, updatedAt: record.updatedAt }; }
    }
    return projection;
  },
  encode(command, expectedRevision, actor) {
    const payload: Record<string, any> = isRecord(command.payload) ? command.payload as Record<string, any> : {};
    if (command.type === 'state.upsert' && isRecord(payload.record)) {
      return {
        type: 'state.upsert', idempotencyKey: command.id, expectedRevision, actor, at: command.at,
        traceId: command.id, source: 'hapa-overcard-sync-adapter', record: payload.record as never,
      };
    }
    if (command.type === 'state.delete' && typeof payload.key === 'string') {
      return {
        type: 'state.delete', idempotencyKey: command.id, expectedRevision, actor, at: command.at,
        traceId: command.id, source: 'hapa-overcard-sync-adapter', key: payload.key,
      };
    }
    throw new TypeError(`Unsupported shared Overcard command: ${command.type}`);
  },
};

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeUiCommand(command: OvercardUiCommand) {
  const visit = (value: unknown, path: string, seen: Set<object>) => {
    if (value === null || ['string', 'boolean'].includes(typeof value)) return;
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw new TypeError(`Unsafe Overcard command: non-finite number at ${path}.`); return; }
    if (typeof value !== 'object') throw new TypeError(`Unsafe Overcard command: non-JSON value at ${path}.`);
    if (seen.has(value)) throw new TypeError(`Unsafe Overcard command: cyclic value at ${path}.`);
    seen.add(value);
    if (Array.isArray(value)) value.forEach((item, index) => visit(item, `${path}[${index}]`, seen));
    else for (const [key, child] of Object.entries(value)) {
      if (!/ref$/i.test(key) && /^(password|passphrase|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|private[-_]?key|raw[-_]?memory|memory[-_]?content)$/i.test(key)) throw new TypeError(`Unsafe Overcard command: credential values and raw private memory are forbidden at ${path}.${key}; use a reference.`);
      visit(child, `${path}.${key}`, seen);
    }
    seen.delete(value);
  };
  visit(command.payload, '$.payload', new Set());
}
