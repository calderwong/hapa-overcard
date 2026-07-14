#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const builderRoot = resolve(process.env.HAPA_AVATAR_BUILDER_ROOT || resolve(packageRoot, '..', 'hapa-avatar-builder'));
const devProtoRoot = resolve(process.env.HAPA_DEV_PROTO_ROOT || resolve(packageRoot, '..', 'hapa-dev-proto'));

export async function runPerformanceGate() {
  const [{ defaultRecordCodec }, { buildBuilderEntityCatalog }, tarot, devAdapters] = await Promise.all([
    import('../dist/react/index.js'),
    import(pathToFileURL(resolve(builderRoot, 'src/overcard/entityCatalog.js'))),
    import(pathToFileURL(resolve(builderRoot, 'src/overcard/tarotFormationAdapter.js'))),
    import(pathToFileURL(resolve(devProtoRoot, 'src/placement/ecosystemAdapters.ts'))),
  ]);
  const results = [];

  results.push(await measure('global-hand-bootstrap', { durationMs: 250, heapDeltaBytes: 32 * 1024 * 1024 }, async () => {
    const records = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`entity-ref:card-${index}`, stored('entity-ref', `card-${index}`, { schema: 'hapa.entity-ref.v2', sourceSystem: 'fixture', entityType: 'card', entityId: `card-${index}`, availability: 'available', label: `Card ${index}` })]));
    records['collection-ledger:global'] = stored('collection-ledger', 'global', { schema: 'hapa.collection-ledger.v1', collections: { hand: { ids: ['card-1', 'card-2'] } } });
    const projected = defaultRecordCodec.project({ schema: 'hapa.overcard-host-snapshot.v1', revision: 501, lastHash: 'fixture', generatedAt: new Date(0).toISOString(), records, snapshotHash: 'fixture' });
    const [rootSource, hostAdapterSource, catalogSource] = await Promise.all([readFile(resolve(builderRoot, 'src/main.jsx'), 'utf8'), readFile(resolve(builderRoot, 'src/overcard/hostAdapter.js'), 'utf8'), readFile(resolve(builderRoot, 'src/overcard/entityCatalog.js'), 'utf8')]);
    return {
      assertions: {
        boundedCatalog: Object.keys(projected.catalog || {}).length === 500,
        handIsReferenceOnly: JSON.stringify(projected.collections).length < 2048,
        bootstrapRequestsBoundedCatalog: /catalog\?limit=500/.test(rootSource) && /catalog\?limit=500/.test(hostAdapterSource),
        catalogHardCapsAt500: /Math\.min\(500/.test(catalogSource),
      },
      observations: { projectedEntityRefs: Object.keys(projected.catalog || {}).length, projectedHandBytes: Buffer.byteLength(JSON.stringify(projected.collections || {})) },
    };
  }));

  results.push(await measure('avatar-builder-catalog', { durationMs: 750, heapDeltaBytes: 128 * 1024 * 1024 }, async () => {
    const avatars = Array.from({ length: 10_000 }, (_, index) => ({ id: `avatar-${index}`, primaryName: `Avatar ${index}`, role: 'operator', mind: `PRIVATE-MEMORY-${index}`, apiKey: `SECRET-${index}`, assets: [{ uri: `/thumb/${index}.webp`, type: 'image' }] }));
    const catalog = buildBuilderEntityCatalog({ avatars: { avatars, revision: 3 } }, { limit: 500, generatedAt: new Date(0).toISOString() });
    const portable = JSON.stringify(catalog);
    return { assertions: { reportsFullCount: catalog.total === 10_000, returnsBoundedPage: catalog.entities.length === 500 && catalog.hasMore, excludesPrivateStoreFields: !portable.includes('PRIVATE-MEMORY') && !portable.includes('SECRET-') }, observations: { sourceRecords: avatars.length, returnedRecords: catalog.entities.length, serializedBytes: Buffer.byteLength(portable) } };
  }));

  results.push(await measure('avatar-builder-tarot-3d', { durationMs: 1000, heapDeltaBytes: 128 * 1024 * 1024 }, async () => {
    const cards = Array.from({ length: 1_000 }, (_, index) => ({ index, zone: index % 4 ? 'field' : 'dock', cardId: `tarot-${index}`, title: `Tarot ${index}`, card: { id: `tarot-${index}`, title: `Tarot ${index}` }, position: { x: index % 40, y: 0, z: Math.floor(index / 40) }, rotation: { pitch: 0, yaw: 0, roll: 0 }, scale: 1 }));
    const formation = tarot.tarotSceneSnapshotToFormation({ schemaVersion: 'hapa.tarot-draw.scene-snapshot.v1', id: 'scale-scene', createdAt: new Date(0).toISOString(), cards }, { avatarId: 'scale-operator' });
    const restored = tarot.tarotFormationToSceneSnapshot(formation);
    return { assertions: { allCardsProjected: formation.members.length === cards.length, allCardsRestored: restored.cards.length === cards.length, identityPreserved: restored.cards.every((card, index) => card.cardId === cards[index].cardId) }, observations: { cards: cards.length, formationBytes: Buffer.byteLength(JSON.stringify(formation)) } };
  }));

  results.push(await measure('dev-proto-formation-surface', { durationMs: 750, heapDeltaBytes: 128 * 1024 * 1024 }, async () => {
    const members = Array.from({ length: 10_000 }, (_, index) => ({ entity: { schema: 'hapa.entity-ref.v1', kind: 'card', id: `card-${index}` }, role: index % 2 ? 'reviewer' : 'context', pose: { x: index % 100, y: Math.floor(index / 100), z: 0 } }));
    const formation = { schema: 'hapa.formation.v1', id: 'scale', name: 'Scale', revision: 1, author: { schema: 'hapa.entity-ref.v1', kind: 'avatar', id: 'operator' }, createdAt: 't', updatedAt: 't', status: 'draft', members, groups: [], bindings: [], projections: {} };
    const adapters = ['hapa-ag', 'avatar-builder', 'node-space'].map((id) => devAdapters.HAPA_SURFACE_ADAPTERS.find((adapter) => adapter.id === id));
    const projections = adapters.map((adapter) => devAdapters.projectFormationToSurface(formation, adapter));
    return { assertions: { allMembersProjected: projections.every((projection) => projection.semantic.members.length === members.length), semanticParity: new Set(projections.map(devAdapters.semanticProjectionJson)).size === 1, correctBuilderDependency: adapters[1].requiredNode === 'hapa-avatar-builder' }, observations: { members: members.length, surfaces: adapters.length } };
  }));

  return { schema: 'hapa.overcard-performance-report.v1', ok: results.every((result) => result.ok), generatedAt: new Date().toISOString(), node: process.version, results };
}

async function measure(id, budget, operation) {
  const beforeHeap = process.memoryUsage().heapUsed;
  const started = performance.now();
  try {
    const detail = await operation();
    const durationMs = Number((performance.now() - started).toFixed(2));
    const heapDeltaBytes = Math.max(0, process.memoryUsage().heapUsed - beforeHeap);
    const assertionsPass = Object.values(detail.assertions).every(Boolean);
    return { id, ok: assertionsPass && durationMs <= budget.durationMs && heapDeltaBytes <= budget.heapDeltaBytes, budget, actual: { durationMs, heapDeltaBytes }, ...detail };
  } catch (error) {
    return { id, ok: false, budget, actual: { durationMs: Number((performance.now() - started).toFixed(2)), heapDeltaBytes: Math.max(0, process.memoryUsage().heapUsed - beforeHeap) }, error: error instanceof Error ? error.stack || error.message : String(error) };
  }
}

function stored(kind, id, value) { return { key: `${kind}:${id}`, kind, id, value, revision: 1, updatedAt: new Date(0).toISOString() }; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runPerformanceGate();
  const outputIndex = process.argv.indexOf('--output');
  if (outputIndex >= 0) await writeFile(resolve(process.argv[outputIndex + 1]), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
}
