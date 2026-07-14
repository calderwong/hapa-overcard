import { SCHEMAS, type EntityRef } from '../core/contracts';
import { createEmptyOvercardSnapshot, type OvercardReactSnapshot, type OvercardRepositoryAdapter, type OvercardUiCommand } from '../react/store';
export * from './conformance';

export function createTestEntity(overrides: Partial<EntityRef> = {}): EntityRef {
  return {
    schema: SCHEMAS.entityRef,
    sourceSystem: 'hapa.overcard.testing',
    entityType: 'card',
    entityId: 'test-card',
    availability: 'available',
    ...overrides,
  };
}

export function createDeterministicIdFactory(prefix = 'overcard-test'): () => string {
  let sequence = 0;
  return () => `${prefix}-${++sequence}`;
}

export function createFakeClock(...timestamps: string[]): () => string {
  let index = 0;
  return () => timestamps[Math.min(index++, timestamps.length - 1)] ?? '1970-01-01T00:00:00.000Z';
}

export class InMemoryOvercardAdapter implements OvercardRepositoryAdapter {
  #snapshot: OvercardReactSnapshot;
  #listeners = new Set<(patch: Partial<OvercardReactSnapshot>) => void>();
  readonly commands: OvercardUiCommand[] = [];

  constructor(initial: Partial<OvercardReactSnapshot> = {}) {
    this.#snapshot = { ...createEmptyOvercardSnapshot(), ...structuredClone(initial) };
  }

  async load(): Promise<Partial<OvercardReactSnapshot>> {
    return structuredClone(this.#snapshot);
  }

  async commit(command: OvercardUiCommand): Promise<Partial<OvercardReactSnapshot>> {
    this.commands.push(structuredClone(command));
    this.#snapshot = { ...this.#snapshot, revision: this.#snapshot.revision + 1 };
    const patch = { revision: this.#snapshot.revision };
    this.emit(patch);
    return patch;
  }

  subscribe(listener: (patch: Partial<OvercardReactSnapshot>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(patch: Partial<OvercardReactSnapshot>) {
    if (patch.revision !== undefined && patch.revision < this.#snapshot.revision) return;
    this.#snapshot = { ...this.#snapshot, ...structuredClone(patch) };
    for (const listener of this.#listeners) listener(structuredClone(patch));
  }
}
