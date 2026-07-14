import {
  OVERCARD_PACKAGE_VERSION,
  SCHEMAS,
  canonicalSchemas,
  createPlacementLedger,
  migrateLegacyEntityRef,
  migrateLegacyFormation,
  validateCanonical,
  type EntityRef,
  type Formation,
} from '../core';

export interface CanonicalConformanceReport {
  schema: 'hapa.overcard-conformance-report.v1';
  packageVersion: string;
  passed: boolean;
  checks: Record<string, boolean>;
  signatures: Record<string, string>;
}

export function runCanonicalConformance(fixtures: Record<string, unknown>): CanonicalConformanceReport {
  const checks: Record<string, boolean> = {};
  const signatures: Record<string, string> = {};
  const expected = [
    ['entity', SCHEMAS.entityRef, (fixtures.entities as Record<string, unknown>)?.red],
    ['collection', SCHEMAS.entityCollection, fixtures.collection], ['placement', SCHEMAS.placement, fixtures.placement],
    ['attachment', SCHEMAS.attachment, fixtures.attachment], ['process', SCHEMAS.processDefinition, fixtures.processDefinition],
    ['binding', SCHEMAS.responsibilityBinding, fixtures.binding], ['formation', SCHEMAS.formation, fixtures.formation],
    ['runtime', SCHEMAS.runtimeContext, fixtures.runtimeContext], ['execution', SCHEMAS.executionEvent, fixtures.executionEvent],
    ['capabilities', SCHEMAS.capabilityEnvelope, fixtures.capabilityEnvelope],
    ['event', SCHEMAS.event, fixtures.event],
  ] as const;
  for (const [name, schema, value] of expected) { checks[`schema:${name}`] = validateCanonical(schema, value).ok; signatures[name] = stable(value); }
  checks['schema:registry-complete'] = Object.keys(canonicalSchemas).sort().join('|') === Object.values(SCHEMAS).sort().join('|');
  checks['schema:unsupported-major-rejected'] = !validateCanonical('hapa.formation.v999', fixtures.formation).ok;
  const red = (fixtures.entities as Record<string, EntityRef>)?.red;
  checks['schema:future-fields'] = !!red && validateCanonical(SCHEMAS.entityRef, { ...red, futureConsumerHint: { safe: true } }).ok;
  const formation = fixtures.formation as Formation;
  if (formation?.members?.length && red) {
    const large = { ...structuredClone(formation), id: 'large-formation', bindings: [], members: Array.from({ length: 1000 }, (_, index) => ({ entity: { ...red, entityId: `large-${index}` }, pose: { x: index % 50, y: Math.floor(index / 50), z: index % 7 } })) };
    checks['schema:large-formation'] = validateCanonical(SCHEMAS.formation, large).ok;
  } else checks['schema:large-formation'] = false;
  checks['repository:empty-ledger'] = createPlacementLedger().revision === 0;
  if (fixtures.legacyEntity && fixtures.legacyFormation) {
    const actor = { schema: SCHEMAS.entityRef, sourceSystem: 'conformance', entityType: 'avatar', entityId: 'operator', availability: 'available' } as EntityRef;
    const entityA = migrateLegacyEntityRef(fixtures.legacyEntity); const entityB = migrateLegacyEntityRef(fixtures.legacyEntity);
    const formationA = migrateLegacyFormation(fixtures.legacyFormation, actor, '2026-07-10T00:00:00.000Z'); const formationB = migrateLegacyFormation(fixtures.legacyFormation, actor, '2026-07-10T00:00:00.000Z');
    checks['migration:deterministic'] = stable(entityA) === stable(entityB) && stable(formationA) === stable(formationB);
    signatures.migration = stable({ entityA, formationA });
  }
  return { schema: 'hapa.overcard-conformance-report.v1', packageVersion: OVERCARD_PACKAGE_VERSION, passed: Object.values(checks).every(Boolean), checks, signatures };
}

function stable(value: unknown): string { if (value === null || typeof value !== 'object') return JSON.stringify(value); if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`; const record = value as Record<string, unknown>; return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`; }
