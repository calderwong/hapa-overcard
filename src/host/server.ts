import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { SCHEMAS, PROTOCOL, type CapabilityEnvelope } from '../core/contracts';
import { OVERCARD_PACKAGE_VERSION } from '../core/version';
import { FileOvercardRepository, RevisionConflictError, UnsafePayloadError, type HostCommand } from './repository';

export interface OvercardServerOptions {
  repository: FileOvercardRepository;
  host?: string;
  port?: number;
  token?: string;
  nodeId?: string;
  allowedOrigins?: readonly string[];
  isOriginAllowed?: (origin: string) => boolean | Promise<boolean>;
  isOpaqueOriginAuthorized?: (authorization?: string) => boolean | Promise<boolean>;
}

export interface RunningOvercardServer {
  url: string;
  close(): Promise<void>;
}

export async function startOvercardServer(options: OvercardServerOptions): Promise<RunningOvercardServer> {
  const host = options.host ?? '127.0.0.1';
  if (!isLoopback(host)) throw new Error('The local Overcard host binds to loopback addresses only.');
  const capabilities = createCapabilities(options.nodeId ?? 'hapa-overcard-host');
  const activeEventStreams = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    void route(request, response, options, capabilities, activeEventStreams).catch((error) => sendError(response, error));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Overcard host did not receive a TCP address.');
  let closePromise: Promise<void> | null = null;
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`,
    close: () => {
      if (closePromise) return closePromise;
      for (const response of activeEventStreams) response.end();
      closePromise = new Promise<void>((resolve, reject) => {
        const forceTimer = setTimeout(() => server.closeAllConnections(), 1_000);
        forceTimer.unref();
        server.close((error) => {
          clearTimeout(forceTimer);
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      });
      return closePromise;
    },
  };
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  options: OvercardServerOptions,
  capabilities: CapabilityEnvelope,
  activeEventStreams: Set<ServerResponse>,
) {
  const originAllowed = await applyCors(request, response, options.allowedOrigins ?? [], options.isOriginAllowed);
  if (!originAllowed) {
    sendJson(response, 403, { error: 'origin_denied', message: 'The browser origin is not registered with this local Overcard host.' });
    return;
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end();
    return;
  }
  if (request.headers.origin === 'null'
    && !await options.isOpaqueOriginAuthorized?.(request.headers.authorization)) {
    response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  if (request.headers.origin !== 'null'
    && options.token
    && request.headers.authorization !== `Bearer ${options.token}`) {
    response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  const url = new URL(request.url ?? '/', 'http://overcard.local');
  if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/capabilities')) {
    sendJson(response, 200, { ...capabilities, revision: options.repository.revision, lastHash: options.repository.lastHash });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/snapshot') {
    sendJson(response, 200, options.repository.snapshot());
    return;
  }
  if (request.method === 'POST' && url.pathname === '/commands') {
    const mediaType = String(request.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      sendJson(response, 415, { error: 'unsupported_media_type', message: 'Overcard commands require application/json.' });
      return;
    }
    const command = await readJson(request) as HostCommand;
    sendJson(response, 200, await options.repository.execute(command));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/events') {
    const afterRevision = Number(url.searchParams.get('afterRevision') ?? 0);
    if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) throw new TypeError('afterRevision must be a non-negative safe integer.');
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(': overcard connected\n\n');
    for (const event of options.repository.eventsAfter(afterRevision)) writeSse(response, event);
    const unsubscribe = options.repository.subscribe((event) => writeSse(response, event));
    activeEventStreams.add(response);
    const cleanup = () => {
      unsubscribe();
      activeEventStreams.delete(response);
    };
    request.once('close', cleanup);
    response.once('close', cleanup);
    return;
  }
  sendJson(response, 404, { error: 'not_found' });
}

function createCapabilities(nodeId: string): CapabilityEnvelope {
  return {
    schema: SCHEMAS.capabilityEnvelope,
    protocol: PROTOCOL,
    packageVersion: OVERCARD_PACKAGE_VERSION,
    nodeId,
    installed: true,
    running: true,
    trusted: false,
    compatible: true,
    authorized: false,
    schemas: Object.values(SCHEMAS),
    renderers: [],
    hostTargets: [],
    processes: [],
    reasons: ['Discovery and availability do not imply trust or execution authority.'],
  };
}

async function readJson(request: IncomingMessage, maxBytes = 1_048_576): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) throw new RangeError('Request body exceeds the 1 MiB limit.');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function writeSse(response: ServerResponse, event: unknown) {
  if (!response.destroyed) response.write(`event: overcard\ndata: ${JSON.stringify(event)}\n\n`);
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  if (!response.headersSent) response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

function sendError(response: ServerResponse, error: unknown) {
  if (response.headersSent) {
    response.end();
    return;
  }
  if (error instanceof RevisionConflictError) return sendJson(response, 409, { error: error.code, message: error.message, expected: error.expected, actual: error.actual });
  if (error instanceof UnsafePayloadError) return sendJson(response, 422, { error: error.code, message: error.message, path: error.path });
  if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) return sendJson(response, 400, { error: 'invalid_request', message: error.message });
  sendJson(response, 500, { error: 'internal_error' });
}

async function applyCors(
  request: IncomingMessage,
  response: ServerResponse,
  allowedOrigins: readonly string[],
  isOriginAllowed?: (origin: string) => boolean | Promise<boolean>,
) {
  const origin = request.headers.origin;
  if (!origin) return true;
  const allowed = allowedOrigins.includes(origin) || Boolean(await isOriginAllowed?.(origin));
  if (!allowed) return false;
  response.setHeader('access-control-allow-origin', origin);
  response.setHeader('vary', 'origin');
  response.setHeader('access-control-allow-headers', 'authorization, content-type');
  response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  return true;
}

function isLoopback(host: string) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}
