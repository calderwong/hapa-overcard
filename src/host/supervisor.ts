import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { PROTOCOL, SCHEMAS, type CapabilityEnvelope } from '../core/contracts';
import { OVERCARD_PACKAGE_VERSION } from '../core/version';
import { FileOvercardRepository } from './repository';
import { startOvercardServer, type RunningOvercardServer } from './server';
import { withOvercardDataRootLock } from './data-root-lock';
import {
  isRegisteredOvercardRendererOrigin,
  registerOvercardRendererOrigins,
  validateOvercardRendererOrigins,
} from './origin-registry';
import {
  authorizeOpaqueRendererRequest,
  ensureOpaqueRendererCredential,
} from './opaque-origin-credential';

export const DEFAULT_OVERCARD_BASE_URL = 'http://127.0.0.1:8794';
export const OVERCARD_DISCOVERY_SCHEMA = 'hapa.overcard-host-discovery.v1' as const;

export type OvercardHostProbe = {
  status: 'compatible' | 'unavailable' | 'wrong-service' | 'unauthorized' | 'incompatible' | 'origin-blocked';
  baseUrl: string;
  capabilities?: CapabilityEnvelope;
  reason?: string;
  missingOrigins?: string[];
};

export interface ProbeOvercardHostOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  token?: string;
  packageVersion?: string;
  requiredOrigins?: readonly string[];
  opaqueRendererCredential?: string;
}

export type OvercardHostDiscovery = {
  schema: typeof OVERCARD_DISCOVERY_SCHEMA;
  baseUrl: string;
  nodeId: string;
  packageVersion: string;
  protocol: string;
  ownerInstanceId: string;
  pid: number;
  updatedAt: string;
};

export interface EnsureOvercardHostOptions {
  dataRoot?: string;
  baseUrl?: string;
  nodeId?: string;
  allowedOrigins?: readonly string[];
  token?: string;
  fetchImpl?: typeof fetch;
  probeTimeoutMs?: number;
  packageVersion?: string;
}

export interface LocalOvercardHostHandle {
  baseUrl: string;
  mode: 'embedded' | 'external';
  dataRoot: string;
  discoveryPath: string;
  capabilities: CapabilityEnvelope;
  readonly opaqueRendererCredential?: string;
  close(): Promise<void>;
}

export function defaultOvercardDataRoot(home = homedir()) { return join(home, '.hapa', 'overcard'); }
export function overcardDiscoveryPath(dataRoot = defaultOvercardDataRoot()) { return join(dataRoot, 'host-discovery.json'); }

export async function readOvercardHostDiscovery(dataRoot = defaultOvercardDataRoot()): Promise<OvercardHostDiscovery | null> {
  try {
    const value = JSON.parse(await readFile(overcardDiscoveryPath(dataRoot), 'utf8')) as Partial<OvercardHostDiscovery>;
    if (value.schema !== OVERCARD_DISCOVERY_SCHEMA || !value.baseUrl || !value.nodeId || !value.ownerInstanceId || value.protocol !== PROTOCOL) return null;
    validateLoopbackBaseUrl(value.baseUrl);
    return value as OvercardHostDiscovery;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError || error instanceof TypeError) return null;
    throw error;
  }
}

export async function probeOvercardHost(baseUrl: string, options: ProbeOvercardHostOptions = {}): Promise<OvercardHostProbe> {
  const normalized = validateLoopbackBaseUrl(baseUrl);
  const requiredOrigins = validateOvercardRendererOrigins(options.requiredOrigins ?? []);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, options.timeoutMs ?? 750));
  try {
    const response = await (options.fetchImpl ?? fetch)(`${normalized}/health`, {
      method: 'GET', headers: { accept: 'application/json', ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) }, signal: controller.signal,
    });
    if (!response.ok) return { status: response.status === 401 || response.status === 403 ? 'unauthorized' : response.status === 404 ? 'wrong-service' : 'unavailable', baseUrl: normalized, reason: `HTTP ${response.status}` };
    const body = await response.json().catch(() => null) as Partial<CapabilityEnvelope> | null;
    if (!body || body.schema !== SCHEMAS.capabilityEnvelope || body.protocol !== PROTOCOL) return { status: 'wrong-service', baseUrl: normalized, reason: 'Listener does not expose the Hapa Overcard capability protocol.' };
    const expectedVersion = options.packageVersion ?? OVERCARD_PACKAGE_VERSION;
    if (!body.running || !body.compatible || body.packageVersion !== expectedVersion) return { status: 'incompatible', baseUrl: normalized, capabilities: body as CapabilityEnvelope, reason: `Expected compatible package ${expectedVersion}.` };
    const originResults = await Promise.all(requiredOrigins.map(async (origin) => {
      if (origin === 'null') {
        const unauthenticated = await (options.fetchImpl ?? fetch)(`${normalized}/health`, {
          method: 'GET',
          headers: { accept: 'application/json', origin },
          signal: controller.signal,
        });
        const protectedOpaqueOrigin = unauthenticated.status === 401
          && unauthenticated.headers.get('access-control-allow-origin') === origin;
        await unauthenticated.body?.cancel().catch(() => undefined);
        if (!protectedOpaqueOrigin || !options.opaqueRendererCredential) return origin;
      }
      const originCredential = origin === 'null' ? options.opaqueRendererCredential : options.token;
      const corsResponse = await (options.fetchImpl ?? fetch)(`${normalized}/health`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          origin,
          ...(originCredential ? { authorization: `Bearer ${originCredential}` } : {}),
        },
        signal: controller.signal,
      });
      const admitted = corsResponse.ok && corsResponse.headers.get('access-control-allow-origin') === origin;
      await corsResponse.body?.cancel().catch(() => undefined);
      return admitted ? null : origin;
    }));
    const missingOrigins = originResults.filter((origin): origin is string => origin !== null);
    if (missingOrigins.length) {
      return {
        status: 'origin-blocked',
        baseUrl: normalized,
        capabilities: body as CapabilityEnvelope,
        missingOrigins,
        reason: `Compatible Overcard host does not admit required renderer origin${missingOrigins.length === 1 ? '' : 's'}: ${missingOrigins.join(', ')}`,
      };
    }
    return { status: 'compatible', baseUrl: normalized, capabilities: body as CapabilityEnvelope };
  } catch (error) {
    return { status: 'unavailable', baseUrl: normalized, reason: error instanceof Error ? error.message : String(error) };
  } finally { clearTimeout(timer); }
}

export async function ensureLocalOvercardHost(options: EnsureOvercardHostOptions = {}): Promise<LocalOvercardHostHandle> {
  const dataRoot = options.dataRoot ?? defaultOvercardDataRoot();
  const requiredOrigins = validateOvercardRendererOrigins(options.allowedOrigins ?? []);
  const opaqueRendererCredential = requiredOrigins.includes('null')
    ? await ensureOpaqueRendererCredential(dataRoot)
    : undefined;
  const originRegistry = await registerOvercardRendererOrigins({ dataRoot, origins: options.allowedOrigins });
  return withOvercardDataRootLock(dataRoot, () => ensureLocalOvercardHostLocked(
    options,
    dataRoot,
    originRegistry.origins,
    requiredOrigins,
    opaqueRendererCredential,
  ));
}

async function ensureLocalOvercardHostLocked(
  options: EnsureOvercardHostOptions,
  dataRoot: string,
  registeredOrigins: readonly string[],
  requiredOrigins: readonly string[],
  opaqueRendererCredential?: string,
): Promise<LocalOvercardHostHandle> {
  const discoveryPath = overcardDiscoveryPath(dataRoot);
  const packageVersion = options.packageVersion ?? OVERCARD_PACKAGE_VERSION;
  const discovery = options.baseUrl ? null : await readOvercardHostDiscovery(dataRoot);
  const requestedBaseUrl = validateLoopbackBaseUrl(options.baseUrl ?? discovery?.baseUrl ?? DEFAULT_OVERCARD_BASE_URL);
  const probeOptions: ProbeOvercardHostOptions = {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.probeTimeoutMs,
    token: options.token,
    packageVersion,
    requiredOrigins,
    opaqueRendererCredential,
  };
  const existing = await probeOvercardHost(requestedBaseUrl, probeOptions);
  if (existing.status === 'compatible') return externalHandle(requestedBaseUrl, dataRoot, discoveryPath, existing.capabilities!, opaqueRendererCredential);
  if (existing.status === 'wrong-service' || existing.status === 'unauthorized' || existing.status === 'incompatible' || existing.status === 'origin-blocked') {
    throw new Error(`Cannot use ${requestedBaseUrl}: ${existing.status}: ${existing.reason}`);
  }

  const url = new URL(requestedBaseUrl);
  if (url.protocol !== 'http:') throw new Error('The embedded Overcard host requires loopback HTTP.');
  const port = Number(url.port || 80);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('Invalid Overcard host port.');
  const repository = await FileOvercardRepository.open({ eventLogPath: join(dataRoot, 'overcard-events.ndjson'), snapshotPath: join(dataRoot, 'overcard-snapshot.json') });
  let running: RunningOvercardServer;
  try {
    running = await startOvercardServer({
      repository,
      host: url.hostname === 'localhost' ? '127.0.0.1' : url.hostname,
      port,
      token: options.token,
      nodeId: options.nodeId ?? 'hapa-overcard-host',
      allowedOrigins: registeredOrigins,
      isOriginAllowed: (origin) => isRegisteredOvercardRendererOrigin(dataRoot, origin),
      isOpaqueOriginAuthorized: (authorization) => authorizeOpaqueRendererRequest(dataRoot, authorization),
    });
  } catch (error) {
    const winner = await probeOvercardHost(requestedBaseUrl, probeOptions);
    if (winner.status === 'compatible') return externalHandle(requestedBaseUrl, dataRoot, discoveryPath, winner.capabilities!, opaqueRendererCredential);
    throw error;
  }
  const ownerInstanceId = randomUUID();
  const capabilities = (await probeOvercardHost(running.url, probeOptions)).capabilities;
  if (!capabilities) { await running.close(); throw new Error('Embedded Overcard host failed its compatibility probe.'); }
  const metadata: OvercardHostDiscovery = { schema: OVERCARD_DISCOVERY_SCHEMA, baseUrl: running.url, nodeId: capabilities.nodeId, packageVersion, protocol: PROTOCOL, ownerInstanceId, pid: process.pid, updatedAt: new Date().toISOString() };
  await atomicJson(discoveryPath, metadata);
  return attachOpaqueRendererCredential({
    baseUrl: running.url, mode: 'embedded', dataRoot, discoveryPath, capabilities,
    close: async () => {
      await running.close();
      const current = await readOvercardHostDiscovery(dataRoot);
      if (current?.ownerInstanceId === ownerInstanceId) await rm(discoveryPath, { force: true });
    },
  }, opaqueRendererCredential);
}

function externalHandle(
  baseUrl: string,
  dataRoot: string,
  discoveryPath: string,
  capabilities: CapabilityEnvelope,
  opaqueRendererCredential?: string,
): LocalOvercardHostHandle {
  return attachOpaqueRendererCredential(
    { baseUrl, mode: 'external', dataRoot, discoveryPath, capabilities, close: async () => undefined },
    opaqueRendererCredential,
  );
}

function attachOpaqueRendererCredential<T extends LocalOvercardHostHandle>(
  handle: T,
  credential?: string,
): T {
  if (credential) {
    Object.defineProperty(handle, 'opaqueRendererCredential', {
      configurable: false,
      enumerable: false,
      writable: false,
      value: credential,
    });
  }
  return handle;
}

function validateLoopbackBaseUrl(value: string) {
  const url = new URL(String(value).replace(/\/+$/, ''));
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) throw new TypeError('Overcard host URL must be loopback HTTP.');
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash || url.username || url.password) throw new TypeError('Overcard host URL must not contain credentials, path, query, or fragment.');
  return url.origin;
}
async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}
