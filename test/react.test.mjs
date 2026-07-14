import assert from 'node:assert/strict';
import { createElement } from 'react';
import test from 'node:test';
import TestRenderer, { act } from 'react-test-renderer';
import {
  EntityFace,
  EntityRendererRegistry,
  OvercardProvider,
  OvercardAdapterLoadError,
  OvercardStore,
  useOvercardAttachments,
  useOvercardCatalog,
  useOvercardCollections,
  useOvercardCommandFocus,
  useOvercardFormations,
  useOvercardHostTargets,
  useOvercardPlacement,
  useOvercardResponsibility,
  useOvercardSnapshot,
  useOvercardTelemetry,
} from '../dist/react/index.js';
import { createDeterministicIdFactory, createFakeClock, createTestEntity, InMemoryOvercardAdapter } from '../dist/testing/index.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('storage-agnostic store uses injected adapter, clock, ids, subscriptions, and command focus', async () => {
  const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
  const adapter = new InMemoryOvercardAdapter({ revision: 4, catalog: { red } });
  const store = new OvercardStore({
    adapter,
    clock: createFakeClock('2026-07-11T08:00:00.000Z'),
    idFactory: createDeterministicIdFactory('ui'),
  });
  let emissions = 0;
  const unsubscribe = store.subscribe(() => emissions++);
  await store.start();
  assert.equal(store.getSnapshot().status, 'ready');
  assert.equal(store.getSnapshot().revision, 4);
  assert.equal(store.getSnapshot().catalog.red.label, 'Red');

  const command = await store.dispatch('hand.pickup', { entityId: 'red' });
  assert.equal(command.id, 'ui-1');
  assert.equal(command.at, '2026-07-11T08:00:00.000Z');
  assert.equal(adapter.commands.length, 1);
  assert.equal(store.getSnapshot().revision, 5);

  adapter.emit({ revision: 3, lastError: 'stale update' });
  assert.equal(store.getSnapshot().revision, 5);
  assert.equal(store.getSnapshot().lastError, null);
  store.setCommandFocus('hell-week');
  assert.equal(store.getSnapshot().commandFocus, 'hell-week');
  assert.ok(emissions >= 3);
  unsubscribe();
  store.stop();
  assert.equal(store.getSnapshot().status, 'offline');
});

test('degraded adapters can retain a safe partial catalog while the shared host is offline', async () => {
  const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
  const adapter = {
    async load() { throw new OvercardAdapterLoadError('Host offline.', { catalog: { red } }); },
    async commit() { throw new Error('Host offline.'); },
    subscribe() { return () => {}; },
  };
  const store = new OvercardStore({ adapter });
  await store.start();
  assert.equal(store.getSnapshot().status, 'degraded');
  assert.equal(store.getSnapshot().catalog.red.label, 'Red');
  assert.equal(store.getSnapshot().lastError, 'Host offline.');
  store.stop();
});

test('two providers consume one hook surface and native renderers through stable ids', async () => {
  const red = createTestEntity({ entityType: 'avatar', entityId: 'red', label: 'Red' });
  const adapter = new InMemoryOvercardAdapter({ revision: 1, catalog: { red } });
  const renderers = [{
    id: 'avatar-builder-avatar',
    entityTypes: ['avatar'],
    render: (entity) => createElement('span', { className: 'native-avatar' }, `Native ${entity.label}`),
  }];

  function Probe({ id }) {
    const snapshot = useOvercardSnapshot();
    const catalog = useOvercardCatalog();
    const collections = useOvercardCollections();
    const placement = useOvercardPlacement();
    const formations = useOvercardFormations();
    const targets = useOvercardHostTargets();
    const attachments = useOvercardAttachments();
    const responsibility = useOvercardResponsibility();
    const telemetry = useOvercardTelemetry();
    const focus = useOvercardCommandFocus();
    return createElement('section', {
      id,
      'data-status': snapshot.status,
      'data-surfaces': [collections.schema, placement.schema, Object.keys(formations).length, targets.length, Object.keys(attachments).length, Object.keys(responsibility).length, telemetry.length, focus.focus ?? 'none'].join('|'),
    }, catalog.red ? createElement(EntityFace, { entity: catalog.red, rendererId: 'avatar-builder-avatar', compact: true, selected: false }) : null);
  }

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement('main', null,
      createElement(OvercardProvider, { adapter, renderers }, createElement(Probe, { id: 'dev-proto' })),
      createElement(OvercardProvider, { adapter, renderers }, createElement(Probe, { id: 'avatar-builder' })),
    ));
    await Promise.resolve();
    await Promise.resolve();
  });
  const sections = renderer.root.findAllByType('section');
  assert.equal(sections.find((node) => node.props.id === 'dev-proto').props['data-status'], 'ready');
  assert.equal(sections.find((node) => node.props.id === 'avatar-builder').props['data-status'], 'ready');
  const faces = renderer.root.findAllByProps({ 'data-renderer-id': 'avatar-builder-avatar' });
  assert.equal(faces.length, 2);
  assert.equal(renderer.root.findAllByProps({ className: 'native-avatar' })[0].children.join(''), 'Native Red');

  const blue = createTestEntity({ entityType: 'avatar', entityId: 'blue', label: 'Blue' });
  await act(async () => adapter.emit({ revision: 2, catalog: { red, blue } }));
  assert.equal(renderer.root.findAllByType('section').find((node) => node.props.id === 'dev-proto').props['data-status'], 'ready');
  await act(async () => renderer.unmount());
});

test('renderer registry keeps functions runtime-local and falls back by entity type', () => {
  const avatar = createTestEntity({ entityType: 'avatar', entityId: 'red' });
  const renderer = { id: 'native-avatar', entityTypes: ['avatar'], render: () => null };
  const registry = new EntityRendererRegistry([renderer]);
  assert.equal(registry.resolve(avatar, 'native-avatar').id, 'native-avatar');
  assert.equal(registry.resolve(avatar, 'missing').id, 'native-avatar');
  assert.deepEqual(registry.ids(), ['native-avatar']);
  assert.throws(() => registry.register(renderer), /already registered/);
  const serialized = JSON.stringify({ entity: avatar, rendererId: renderer.id });
  assert.equal(serialized.includes('"rendererId":"native-avatar"'), true);
  assert.equal(serialized.includes('"render":'), false);
});
