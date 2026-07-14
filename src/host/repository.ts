import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SCHEMAS, type OvercardEvent, validateCanonical } from '../core/contracts';
import type { JSONValue } from '../core/schema';

export type HostCommand = {
  id?: string;
  type: 'state.upsert' | 'state.delete';
  idempotencyKey: string;
  expectedRevision: number;
  actor: string;
  at?: string;
  traceId?: string;
  source?: string;
  record?: { kind: string; id: string; value: JSONValue; summary?: string };
  key?: string;
};

export type StoredRecord = {
  key: string;
  kind: string;
  id: string;
  value: JSONValue;
  summary?: string;
  revision: number;
  updatedAt: string;
};

export type StoredHostEvent = OvercardEvent & { prevHash: string; hash: string };

export type HostSnapshot = {
  schema: 'hapa.overcard-host-snapshot.v1';
  revision: number;
  lastHash: string;
  generatedAt: string;
  records: Record<string, StoredRecord>;
  snapshotHash: string;
};

export class RevisionConflictError extends Error {
  readonly code = 'revision_conflict';
  constructor(readonly expected: number, readonly actual: number) {
    super(`Expected revision ${expected}, but the host is at revision ${actual}.`);
  }
}

export class UnsafePayloadError extends Error {
  readonly code = 'unsafe_payload';
  constructor(readonly path: string, message: string) {
    super(`${message} (${path})`);
  }
}

export interface OvercardRepositoryOptions {
  eventLogPath: string;
  snapshotPath: string;
  compactEvery?: number;
  clock?: () => string;
  idFactory?: () => string;
}

export class FileOvercardRepository {
  readonly eventLogPath: string;
  readonly snapshotPath: string;
  readonly compactEvery: number;
  #clock: () => string;
  #idFactory: () => string;
  #revision = 0;
  #lastHash = 'GENESIS';
  #records: Record<string, StoredRecord> = {};
  #events: StoredHostEvent[] = [];
  #idempotency = new Map<string, StoredHostEvent>();
  #listeners = new Set<(event: StoredHostEvent) => void>();
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(options: OvercardRepositoryOptions) {
    this.eventLogPath = options.eventLogPath;
    this.snapshotPath = options.snapshotPath;
    this.compactEvery = options.compactEvery ?? 50;
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
  }

  static async open(options: OvercardRepositoryOptions): Promise<FileOvercardRepository> {
    const repository = new FileOvercardRepository(options);
    await mkdir(dirname(options.eventLogPath), { recursive: true });
    await mkdir(dirname(options.snapshotPath), { recursive: true });
    await repository.#load();
    return repository;
  }

  get revision() { return this.#revision; }
  get lastHash() { return this.#lastHash; }

  snapshot(): HostSnapshot {
    const snapshotBase = {
      schema: 'hapa.overcard-host-snapshot.v1' as const,
      revision: this.#revision,
      lastHash: this.#lastHash,
      generatedAt: this.#clock(),
      records: structuredClone(this.#records),
    };
    return { ...snapshotBase, snapshotHash: sha256(stableStringify(snapshotBase)) };
  }

  eventsAfter(revision = 0): StoredHostEvent[] {
    return this.#events.filter((event) => event.revision > revision).map((event) => structuredClone(event));
  }

  subscribe(listener: (event: StoredHostEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  execute(command: HostCommand): Promise<StoredHostEvent> {
    const operation = this.#queue.then(() => this.#execute(command));
    this.#queue = operation.catch(() => undefined);
    return operation;
  }

  async compact(): Promise<HostSnapshot> {
    const snapshot = this.snapshot();
    const temporary = `${this.snapshotPath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, this.snapshotPath);
    return snapshot;
  }

  async #execute(command: HostCommand): Promise<StoredHostEvent> {
    validateCommand(command);
    const duplicate = this.#idempotency.get(command.idempotencyKey);
    if (duplicate) return structuredClone(duplicate);
    if (command.expectedRevision !== this.#revision) throw new RevisionConflictError(command.expectedRevision, this.#revision);

    const at = command.at ?? this.#clock();
    const revision = this.#revision + 1;
    let payload: JSONValue;
    if (command.type === 'state.upsert') {
      const record = command.record!;
      payload = {
        key: recordKey(record),
        record: {
          kind: record.kind,
          id: record.id,
          value: record.value,
          ...(record.summary === undefined ? {} : { summary: record.summary }),
        },
      };
    } else payload = { key: command.key! };
    assertSafePortablePayload(payload);
    const eventBase: OvercardEvent = {
      schema: SCHEMAS.event,
      id: command.id ?? this.#idFactory(),
      type: command.type === 'state.upsert' ? 'state.upserted' : 'state.deleted',
      revision,
      actor: command.actor,
      at,
      idempotencyKey: command.idempotencyKey,
      expectedRevision: command.expectedRevision,
      payload,
      provenance: {
        source: command.source ?? 'hapa-overcard-host',
        actor: command.actor,
        createdAt: at,
        traceId: command.traceId ?? command.idempotencyKey,
      },
    };
    const validation = validateCanonical(SCHEMAS.event, eventBase);
    if (!validation.ok) throw new TypeError(`Invalid host event: ${JSON.stringify(validation.issues)}`);
    const hash = sha256(`${this.#lastHash}\n${stableStringify(eventBase)}`);
    const event: StoredHostEvent = { ...eventBase, prevHash: this.#lastHash, hash };
    await appendFile(this.eventLogPath, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
    this.#apply(event);
    for (const listener of this.#listeners) listener(structuredClone(event));
    if (this.compactEvery > 0 && revision % this.compactEvery === 0) await this.compact();
    return structuredClone(event);
  }

  async #load() {
    let snapshot: HostSnapshot | null = null;
    try {
      snapshot = JSON.parse(await readFile(this.snapshotPath, 'utf8')) as HostSnapshot;
      const { snapshotHash, ...base } = snapshot;
      if (sha256(stableStringify(base)) !== snapshotHash) throw new Error('Snapshot hash mismatch.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    let lines: string[] = [];
    try {
      lines = (await readFile(this.eventLogPath, 'utf8')).split('\n').filter(Boolean);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    let chainHash = 'GENESIS';
    const events = lines.map((line, index) => {
      const event = JSON.parse(line) as StoredHostEvent;
      const { hash, prevHash, ...eventBase } = event;
      if (event.revision !== index + 1) throw new Error(`Event revision sequence mismatch at line ${index + 1}.`);
      const validation = validateCanonical(SCHEMAS.event, eventBase);
      if (!validation.ok) throw new Error(`Invalid event at line ${index + 1}: ${JSON.stringify(validation.issues)}`);
      assertSafePortablePayload(event.payload);
      const expectedHash = sha256(`${chainHash}\n${stableStringify(eventBase)}`);
      if (prevHash !== chainHash || hash !== expectedHash) throw new Error(`Event hash chain mismatch at line ${index + 1}.`);
      chainHash = hash;
      return event;
    });

    if (snapshot) {
      const checkpoint = events.find((event) => event.revision === snapshot!.revision);
      if (snapshot.revision > 0 && checkpoint?.hash !== snapshot.lastHash) throw new Error('Snapshot checkpoint does not match the event log.');
      this.#revision = snapshot.revision;
      this.#lastHash = snapshot.lastHash;
      this.#records = structuredClone(snapshot.records);
    }
    this.#events = events;
    for (const event of events) {
      this.#idempotency.set(event.idempotencyKey, event);
      if (!snapshot || event.revision > snapshot.revision) this.#apply(event, false);
    }
  }

  #apply(event: StoredHostEvent, remember = true) {
    const payload = event.payload as { key: string; record?: HostCommand['record'] };
    if (event.type === 'state.upserted' && payload.record) {
      this.#records[payload.key] = {
        key: payload.key,
        kind: payload.record.kind,
        id: payload.record.id,
        value: structuredClone(payload.record.value),
        ...(payload.record.summary === undefined ? {} : { summary: payload.record.summary }),
        revision: event.revision,
        updatedAt: event.at,
      };
    } else if (event.type === 'state.deleted') {
      delete this.#records[payload.key];
    }
    this.#revision = event.revision;
    this.#lastHash = event.hash;
    if (remember) {
      this.#events.push(event);
      this.#idempotency.set(event.idempotencyKey, event);
    }
  }
}

function validateCommand(command: HostCommand) {
  if (!command || typeof command !== 'object') throw new TypeError('Command must be an object.');
  if (!['state.upsert', 'state.delete'].includes(command.type)) throw new TypeError(`Unsupported command type: ${command.type}`);
  if (!command.idempotencyKey?.trim()) throw new TypeError('idempotencyKey is required.');
  if (!command.actor?.trim()) throw new TypeError('actor is required.');
  if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) throw new TypeError('expectedRevision must be a non-negative safe integer.');
  if (command.type === 'state.upsert') {
    if (!command.record?.kind?.trim() || !command.record.id?.trim()) throw new TypeError('Upsert commands require record.kind and record.id.');
    assertSafePortablePayload(command.record.value);
  } else if (!command.key?.trim()) throw new TypeError('Delete commands require key.');
}

export function assertSafePortablePayload(value: unknown, path = '$', seen = new Set<object>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new UnsafePayloadError(path, 'Only finite JSON numbers may be stored.');
    return;
  }
  if (typeof value !== 'object') throw new UnsafePayloadError(path, 'Only JSON-safe values may be stored.');
  if (seen.has(value)) throw new UnsafePayloadError(path, 'Cyclic payloads may not be stored.');
  seen.add(value);
  if (Array.isArray(value)) value.forEach((item, index) => assertSafePortablePayload(item, `${path}[${index}]`, seen));
  else {
    for (const [key, child] of Object.entries(value)) {
      if (isSensitiveValueKey(key)) throw new UnsafePayloadError(`${path}.${key}`, 'Credential values and raw private memory may not be stored; use a safe reference.');
      assertSafePortablePayload(child, `${path}.${key}`, seen);
    }
  }
  seen.delete(value);
}

function isSensitiveValueKey(key: string) {
  if (/ref$/i.test(key)) return false;
  return /^(password|passphrase|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|private[-_]?key|raw[-_]?memory|memory[-_]?content)$/i.test(key);
}

function recordKey(record: NonNullable<HostCommand['record']>) {
  return `${record.kind}:${record.id}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
