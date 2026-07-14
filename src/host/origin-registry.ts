import { dirname, join } from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { withOvercardDataRootLock } from './data-root-lock';

export const OVERCARD_RENDERER_ORIGIN_REGISTRY_SCHEMA = 'hapa.overcard-renderer-origin-registry.v1' as const;

const CANONICAL_RENDERER_PORTS = [5173, 5177, 5178, 8787, 8789, 8790, 8791, 8792, 8797] as const;

/**
 * Baseline exact origins for the packaged Dev Proto renderer and the known
 * Avatar Builder/Dev Proto launch profiles. Consumers can safely add another
 * exact loopback origin through ensureLocalOvercardHost({ allowedOrigins }).
 */
export const CANONICAL_OVERCARD_RENDERER_ORIGINS = Object.freeze([
  ...CANONICAL_RENDERER_PORTS.flatMap((port) => [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ]),
]);

export type OvercardRendererOriginRegistry = {
  schema: typeof OVERCARD_RENDERER_ORIGIN_REGISTRY_SCHEMA;
  origins: string[];
  updatedAt: string;
};

export function overcardRendererOriginRegistryPath(dataRoot: string) {
  return join(dataRoot, 'renderer-origins.json');
}

export function validateOvercardRendererOrigins(values: readonly string[]) {
  return [...new Set(values.map(validateOvercardRendererOrigin))].sort();
}

export function resolveOvercardRendererOrigins(additional: readonly string[] = []) {
  return validateOvercardRendererOrigins([...CANONICAL_OVERCARD_RENDERER_ORIGINS, ...additional]);
}

export async function readOvercardRendererOriginRegistry(dataRoot: string): Promise<OvercardRendererOriginRegistry | null> {
  try {
    const value = JSON.parse(await readFile(overcardRendererOriginRegistryPath(dataRoot), 'utf8')) as Partial<OvercardRendererOriginRegistry>;
    if (value.schema !== OVERCARD_RENDERER_ORIGIN_REGISTRY_SCHEMA || !Array.isArray(value.origins) || typeof value.updatedAt !== 'string') {
      throw new Error('Invalid Overcard renderer-origin registry.');
    }
    return { schema: value.schema, origins: validateOvercardRendererOrigins(value.origins), updatedAt: value.updatedAt };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function registerOvercardRendererOrigins(options: {
  dataRoot: string;
  origins?: readonly string[];
  clock?: () => string;
}): Promise<OvercardRendererOriginRegistry> {
  const requested = resolveOvercardRendererOrigins(options.origins ?? []);
  return withOvercardDataRootLock(options.dataRoot, async () => {
    const current = await readOvercardRendererOriginRegistry(options.dataRoot);
    const origins = validateOvercardRendererOrigins([...(current?.origins ?? []), ...requested]);
    if (current && sameOrigins(current.origins, origins)) return current;
    const registry: OvercardRendererOriginRegistry = {
      schema: OVERCARD_RENDERER_ORIGIN_REGISTRY_SCHEMA,
      origins,
      updatedAt: (options.clock ?? (() => new Date().toISOString()))(),
    };
    await atomicJson(overcardRendererOriginRegistryPath(options.dataRoot), registry);
    return registry;
  });
}

export async function isRegisteredOvercardRendererOrigin(dataRoot: string, origin: string) {
  try {
    validateOvercardRendererOrigin(origin);
    const registry = await readOvercardRendererOriginRegistry(dataRoot);
    return Boolean(registry?.origins.includes(origin));
  } catch {
    return false;
  }
}

function validateOvercardRendererOrigin(value: string) {
  if (value === 'null') return value;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
    || url.origin !== value) {
    throw new TypeError(`Overcard renderer origin must be an exact loopback origin: ${value}`);
  }
  return value;
}

function sameOrigins(first: readonly string[], second: readonly string[]) {
  return first.length === second.length && first.every((origin, index) => origin === second[index]);
}

async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}
