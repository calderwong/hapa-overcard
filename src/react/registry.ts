import { createElement, type ReactNode } from 'react';
import type { EntityRef } from '../core/contracts';

export interface EntityRendererContext {
  compact: boolean;
  selected: boolean;
  surfaceId?: string;
}

export interface EntityRendererRegistration {
  id: string;
  entityTypes: readonly EntityRef['entityType'][];
  render(entity: EntityRef, context: EntityRendererContext): ReactNode;
}

export class EntityRendererRegistry {
  #renderers = new Map<string, EntityRendererRegistration>();

  constructor(renderers: readonly EntityRendererRegistration[] = []) {
    for (const renderer of renderers) this.register(renderer);
  }

  register(renderer: EntityRendererRegistration): () => void {
    if (!renderer.id.trim()) throw new Error('Entity renderer id is required.');
    if (this.#renderers.has(renderer.id)) throw new Error(`Entity renderer already registered: ${renderer.id}.`);
    this.#renderers.set(renderer.id, renderer);
    return () => this.#renderers.delete(renderer.id);
  }

  resolve(entity: EntityRef, preferredId?: string): EntityRendererRegistration | null {
    if (preferredId) {
      const preferred = this.#renderers.get(preferredId);
      if (preferred?.entityTypes.includes(entity.entityType)) return preferred;
    }
    return [...this.#renderers.values()].find((renderer) => renderer.entityTypes.includes(entity.entityType)) ?? null;
  }

  ids(): string[] {
    return [...this.#renderers.keys()].sort();
  }
}

export function renderFallbackEntity(entity: EntityRef): ReactNode {
  const label = entity.presentation?.title ?? entity.label ?? entity.entityId;
  return createElement('span', { className: 'hapa-overcard__fallback-entity', 'data-entity-type': entity.entityType }, label);
}
