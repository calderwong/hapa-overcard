import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import { OvercardConnectionStatus, OvercardProvider, OvercardStore } from '../dist/react/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class ConnectionAdapter {
  constructor({ fail = true, result } = {}) { this.fail = fail; this.result = result; this.loads = 0; }
  async load() {
    this.loads += 1;
    if (this.fail) throw new Error('Host unavailable: wrong service does not expose the Overcard protocol.');
    return this.result ?? { revision: 4, status: 'ready', lastError: null, sync: { connection: 'online', pendingCount: 0, conflictCount: 0, lastEventRevision: 4 } };
  }
  async commit() { throw new Error('unused'); }
  subscribe() { return () => {}; }
}

test('compact connection status classifies failures and reconnects only through an explicit action', async () => {
  const adapter = new ConnectionAdapter();
  const store = new OvercardStore({ adapter, reconnect: { auto: false }, initialSnapshot: {
    status: 'degraded', lastError: 'Host unavailable: wrong service does not expose the Overcard protocol.',
    sync: { connection: 'offline', pendingCount: 0, conflictCount: 0, lastEventRevision: 0 },
  } });
  let ensured = 0;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, store },
      createElement(OvercardConnectionStatus, { defaultOpen: true, onEnsureHost: async () => { ensured += 1; adapter.fail = false; } })));
    await Promise.resolve();
  });
  assert.equal(renderer.root.findByType('section').props['data-connection-state'], 'wrong-service');
  assert.equal(renderer.root.findByProps({ 'aria-label': 'Shared Hand connection and recovery' }).props.role, 'dialog');
  await act(async () => { renderer.root.findByProps({ children: 'Reconnect host' }).props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(ensured, 1);
  assert.equal(store.getSnapshot().sync.connection, 'online');
  assert.ok(renderer.root.findAllByProps({ role: 'status', 'aria-live': 'polite' }).some((node) => /Connected/.test(node.children.join(''))));
  await act(async () => renderer.unmount());
});

test('recovery disclosure exposes deliberate retry, rebase, and discard for conflicts', async () => {
  const pending = [{ queueId: 'pending:one', commandId: 'one', type: 'state.upsert', recordKey: 'collection:hand', status: 'conflict', expectedRevision: 2, actualRevision: 4, error: 'revision conflict' }];
  const calls = [];
  const recovery = {
    pendingCommands: () => pending,
    retryPending: async (id, options) => calls.push(['retry', id, Boolean(options?.rebase)]),
    discardPending: (id) => { calls.push(['discard', id]); return true; },
  };
  const initialSnapshot = { status: 'degraded', revision: 4, lastError: 'revision conflict', sync: { connection: 'online', pendingCount: 1, conflictCount: 1, lastEventRevision: 4 } };
  const adapter = new ConnectionAdapter({ fail: false, result: initialSnapshot });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(createElement(OvercardProvider, { adapter, initialSnapshot }, createElement(OvercardConnectionStatus, { adapter: recovery, defaultOpen: true }))); await Promise.resolve(); });
  assert.equal(renderer.root.findByType('section').props['data-connection-state'], 'conflict');
  await act(async () => { renderer.root.findByProps({ children: 'Rebase' }).props.onClick(); await Promise.resolve(); });
  await act(async () => renderer.root.findByProps({ children: 'Discard' }).props.onClick());
  assert.deepEqual(calls, [['retry', 'pending:one', true], ['discard', 'pending:one']]);
  await act(async () => renderer.unmount());
});
