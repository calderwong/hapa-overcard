import type { CapabilityEnvelope } from '../core/contracts';
import type { HostCommand, HostSnapshot, StoredHostEvent } from './repository';

export class OvercardHttpError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`Overcard host request failed with HTTP ${status}.`);
  }
}

export class OvercardHttpClient {
  readonly baseUrl: string;
  readonly token?: string;

  constructor(options: { baseUrl: string; token?: string }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
  }

  health(signal?: AbortSignal): Promise<CapabilityEnvelope & { revision: number; lastHash: string }> {
    return this.#json('/health', { signal });
  }

  snapshot(signal?: AbortSignal): Promise<HostSnapshot> {
    return this.#json('/snapshot', { signal });
  }

  command(command: HostCommand, signal?: AbortSignal): Promise<StoredHostEvent> {
    return this.#json('/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(command),
      signal,
    });
  }

  subscribe(listener: (event: StoredHostEvent) => void, options: {
    afterRevision?: number;
    signal?: AbortSignal;
    onOpen?: () => void;
    onError?: (error: unknown) => void;
  } = {}): () => void {
    const controller = new AbortController();
    let stopped = false;
    const detachOuterSignal = () => options.signal?.removeEventListener('abort', stop);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      detachOuterSignal();
      controller.abort();
    };
    if (options.signal?.aborted) stop();
    else options.signal?.addEventListener('abort', stop, { once: true });
    void this.#consumeEvents(options.afterRevision ?? 0, listener, controller.signal, options.onOpen)
      .then(() => {
        if (!controller.signal.aborted) options.onError?.(new Error('Overcard event stream closed.'));
      })
      .catch((error) => {
        if (!controller.signal.aborted) options.onError?.(error);
      })
      .finally(detachOuterSignal);
    return stop;
  }

  async #consumeEvents(afterRevision: number, listener: (event: StoredHostEvent) => void, signal: AbortSignal, onOpen?: () => void) {
    const response = await fetch(`${this.baseUrl}/events?afterRevision=${afterRevision}`, { headers: this.#headers(), signal });
    if (!response.ok) throw new OvercardHttpError(response.status, await parseBody(response));
    if (!response.body) throw new Error('Overcard event stream has no body.');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    onOpen?.();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (data) listener(JSON.parse(data.slice(6)) as StoredHostEvent);
        boundary = buffer.indexOf('\n\n');
      }
    }
  }

  async #json<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers: this.#headers(init.headers) });
    const body = await parseBody(response);
    if (!response.ok) throw new OvercardHttpError(response.status, body);
    return body as T;
  }

  #headers(input?: HeadersInit): Headers {
    const headers = new Headers(input);
    if (this.token) headers.set('authorization', `Bearer ${this.token}`);
    return headers;
  }
}

async function parseBody(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}
