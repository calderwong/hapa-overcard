import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  SCHEMAS,
  canonicalSchemas,
  entityKey,
  jsonSchemas,
  migrateLegacyEntityRef,
  migrateLegacyFormation,
  validateCanonical,
  validateEntityRef,
  validateExecutionEvent,
  validateFormation,
  validateRuntimeContext,
} from '../dist/core/index.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));
const migration = JSON.parse(await readFile(new URL('./fixtures/migration-fixtures.json', import.meta.url), 'utf8'));

const canonicalCases = [
  [SCHEMAS.entityRef, fixtures.entities.red],
  [SCHEMAS.entityCollection, fixtures.collection],
  [SCHEMAS.placement, fixtures.placement],
  [SCHEMAS.attachment, fixtures.attachment],
  [SCHEMAS.processDefinition, fixtures.processDefinition],
  [SCHEMAS.responsibilityBinding, fixtures.binding],
  [SCHEMAS.formation, fixtures.formation],
  [SCHEMAS.runtimeContext, fixtures.runtimeContext],
  [SCHEMAS.executionEvent, fixtures.executionEvent],
  [SCHEMAS.capabilityEnvelope, fixtures.capabilityEnvelope],
  [SCHEMAS.event, fixtures.event],
];

test('canonical fixtures validate through the single schema registry', () => {
  for (const [schemaId, value] of canonicalCases) {
    const result = validateCanonical(schemaId, value);
    assert.equal(result.ok, true, `${schemaId}: ${result.ok ? '' : JSON.stringify(result.issues)}`);
  }
  assert.equal(validateFormation(fixtures.formation).ok, true);
  assert.equal(validateRuntimeContext(fixtures.runtimeContext).ok, true);
});

test('execution events are redacted, attributable canonical envelopes', () => {
  assert.equal(validateExecutionEvent(fixtures.executionEvent).ok, true);
  assert.equal(validateExecutionEvent({ ...fixtures.executionEvent, prompt: 'raw prompt' }).ok, false);
  assert.equal(validateExecutionEvent({ ...fixtures.executionEvent, at: 'not-a-date' }).ok, false);
});

test('spatial poses and monetary budgets accept fractional values', () => {
  const placement = structuredClone(fixtures.placement);
  placement.destination.pose = {
    x: 12.5,
    y: -3.25,
    z: 0.75,
    rotation: [0, 22.5, 90.25],
    scale: 1.125,
  };
  assert.equal(validateCanonical(SCHEMAS.placement, placement).ok, true);

  const runtime = structuredClone(fixtures.runtimeContext);
  runtime.budget.costUsd = 0.125;
  assert.equal(validateCanonical(SCHEMAS.runtimeContext, runtime).ok, true);
});

test('schema registry rejects unsupported majors and malformed identity', () => {
  const future = { ...fixtures.entities.red, schema: 'hapa.entity-ref.v99' };
  assert.equal(validateEntityRef(future).ok, false);
  const unsupported = validateCanonical('hapa.formation.v99', fixtures.formation);
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.issues[0].code, 'unsupported_schema');
});

test('formation semantic validation rejects duplicate members and missing principals', () => {
  const duplicate = structuredClone(fixtures.formation);
  duplicate.members.push(structuredClone(duplicate.members[0]));
  const duplicateResult = validateFormation(duplicate);
  assert.equal(duplicateResult.ok, false);
  assert.ok(duplicateResult.issues.some((entry) => entry.code === 'duplicate_member'));

  const missing = structuredClone(fixtures.formation);
  missing.bindings[0].principal.entityId = 'not-a-member';
  const missingResult = validateFormation(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.issues.some((entry) => entry.code === 'missing_principal'));
});

test('runtime context rejects credential-shaped settings but accepts secret references', () => {
  const unsafe = structuredClone(fixtures.runtimeContext);
  unsafe.settings.apiKey = 'raw-value';
  const result = validateRuntimeContext(unsafe);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((entry) => entry.code === 'secret_value'));
  assert.equal(validateRuntimeContext(fixtures.runtimeContext).ok, true);
});

test('unknown future fields remain forward-compatible without changing stable identity', () => {
  const extended = structuredClone(fixtures.entities.red);
  extended.futureCapability = { mode: 'future', version: 8 };
  const result = validateEntityRef(extended);
  assert.equal(result.ok, true);
  assert.equal(entityKey(result.value), 'hapa-avatar-builder:avatar:red-reaper@avatar-rev-42');
});

test('legacy entity and Formation migrations are deterministic and target new major schemas', () => {
  const firstEntity = migrateLegacyEntityRef(migration.legacyEntity);
  const secondEntity = migrateLegacyEntityRef(migration.legacyEntity);
  assert.deepEqual(firstEntity, secondEntity);
  assert.equal(firstEntity.schema, SCHEMAS.entityRef);
  assert.equal(firstEntity.entityId, 'legacy-card-1');

  const actor = fixtures.formation.author;
  const at = '2026-07-11T04:00:00.000Z';
  const first = migrateLegacyFormation(migration.legacyFormation, actor, at);
  const second = migrateLegacyFormation(migration.legacyFormation, actor, at);
  assert.deepEqual(first, second);
  assert.equal(first.schema, SCHEMAS.formation);
  assert.equal(validateFormation(first).ok, true);
});

test('JSON Schemas are generated from every canonical runtime definition', () => {
  assert.equal(Object.keys(jsonSchemas).length, Object.keys(canonicalSchemas).length);
  for (const [id, schema] of Object.entries(jsonSchemas)) {
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.title, id);
    assert.match(schema.$id, new RegExp(`${id.replaceAll('.', '\\.')}`));
  }
});
