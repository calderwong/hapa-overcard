import assert from 'node:assert/strict';
import test from 'node:test';
import { OvercardStore } from '../dist/react/index.js';

class DelayedAdapter {
  constructor(failures = 1) { this.failures = failures; this.loads = 0; this.active = 0; this.maxActive = 0; this.unsubscribes = 0; }
  async load() {
    this.loads += 1;
    if (this.loads <= this.failures) throw new Error('host absent');
    return { revision: this.loads, sync: { connection: 'online', pendingCount: 0, conflictCount: 0, lastEventRevision: this.loads } };
  }
  async commit() { return {}; }
  subscribe() { this.active += 1; this.maxActive = Math.max(this.maxActive, this.active); return () => { this.active -= 1; this.unsubscribes += 1; }; }
}

test('store automatically recovers when a host appears after initial load failure', async () => {
  const adapter = new DelayedAdapter(1);
  const store = new OvercardStore({ adapter, reconnect: { initialMs: 10, maxMs: 20 } });
  await store.start();
  assert.equal(store.getSnapshot().status, 'degraded');
  assert.equal(store.getSnapshot().sync.connection, 'reconnecting');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(store.getSnapshot().status, 'ready');
  assert.equal(store.getSnapshot().sync.connection, 'online');
  assert.equal(adapter.loads, 2);
  assert.equal(adapter.active, 1);
  store.stop();
  assert.equal(adapter.active, 0);
});

test('manual reconnect cancels stale transport and never duplicates subscriptions', async () => {
  const adapter = new DelayedAdapter(0);
  const store = new OvercardStore({ adapter, reconnect: { initialMs: 10 } });
  await store.start();
  await store.reconnectNow();
  await store.reconnectNow();
  assert.equal(adapter.active, 1);
  assert.equal(adapter.maxActive, 1);
  assert.equal(adapter.unsubscribes, 2);
  store.stop();
});

test('stop during initial backoff prevents retry and timer leaks', async () => {
  const adapter = new DelayedAdapter(99);
  const store = new OvercardStore({ adapter, reconnect: { initialMs: 20, maxMs: 20 } });
  await store.start();
  store.stop();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(adapter.loads, 1);
  assert.equal(store.getSnapshot().status, 'offline');
});
