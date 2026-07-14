import {
  array,
  boolean,
  enumeration,
  integer,
  json,
  literal,
  number,
  object,
  optional,
  record,
  string,
  toJsonSchema,
  union,
  validate,
  type Infer,
  type ValidationIssue,
  type ValidationResult,
} from './schema';

export const SCHEMAS = {
  entityRef: 'hapa.entity-ref.v2',
  entityCollection: 'hapa.entity-collection.v2',
  placement: 'hapa.placement.v2',
  attachment: 'hapa.attachment.v1',
  processDefinition: 'hapa.process-definition.v1',
  responsibilityBinding: 'hapa.responsibility-binding.v2',
  formation: 'hapa.formation.v2',
  runtimeContext: 'hapa.runtime-context.v1',
  executionEvent: 'hapa.execution-event.v1',
  capabilityEnvelope: 'hapa.overcard-capabilities.v1',
  nodeAdapter: 'hapa.overcard-node-adapter.v1',
  event: 'hapa.overcard-event.v1',
} as const;

export const PROTOCOL = 'hapa.overcard.v1';

const nonEmpty = string({ minLength: 1 });
const isoDate = string({ minLength: 1, format: 'date-time' });
const entityTypeSpec = enumeration(
  'card', 'avatar', 'deck', 'set', 'process', 'node', 'live-source', 'formation',
  'scene', 'song', 'task', 'tool', 'media', 'workspace',
);
const availabilitySpec = enumeration('available', 'unavailable', 'degraded', 'unknown');
const visibilitySpec = enumeration('private', 'shared', 'public');
const lifecycleSpec = enumeration('staged', 'active', 'paused', 'degraded', 'conflict', 'revoked', 'expired', 'removed');

export const entityRefSpec = object({
  schema: literal(SCHEMAS.entityRef),
  sourceSystem: nonEmpty,
  entityType: entityTypeSpec,
  entityId: nonEmpty,
  revision: optional(nonEmpty),
  digest: optional(nonEmpty),
  availability: availabilitySpec,
  label: optional(nonEmpty),
  capabilityIds: optional(array(nonEmpty)),
  resolver: optional(object({
    kind: enumeration('api', 'ipc', 'p2p', 'local'),
    uri: nonEmpty,
  })),
  presentation: optional(object({
    title: optional(nonEmpty),
    subtitle: optional(string()),
    thumbnail: optional(string()),
    accent: optional(string()),
  })),
});

const collectionOwnerSpec = object({
  kind: enumeration('operator', 'avatar', 'workspace', 'node'),
  id: nonEmpty,
});

export const entityCollectionSpec = object({
  schema: literal(SCHEMAS.entityCollection),
  id: nonEmpty,
  sourceSystem: nonEmpty,
  owner: collectionOwnerSpec,
  kind: enumeration('hand', 'deck', 'set'),
  name: nonEmpty,
  members: array(entityRefSpec),
  capacity: optional(integer({ minimum: 1 })),
  visibility: visibilitySpec,
  revision: integer({ minimum: 1 }),
  updatedAt: isoDate,
  activeForSurfaces: optional(array(nonEmpty)),
});

const poseSpec = object({
  x: number(),
  y: number(),
  z: optional(number()),
  rotation: optional(array(number())),
  scale: optional(number({ minimum: 0 })),
});

const placementAddressSpec = object({
  surfaceId: nonEmpty,
  zoneId: optional(nonEmpty),
  slotId: optional(nonEmpty),
  nodeId: optional(nonEmpty),
  pose: optional(poseSpec),
  order: optional(integer({ minimum: 0 })),
});

const provenanceSpec = object({
  source: nonEmpty,
  actor: nonEmpty,
  createdAt: isoDate,
  sourceRevision: optional(nonEmpty),
  signature: optional(nonEmpty),
  traceId: optional(nonEmpty),
});

export const placementSpec = object({
  schema: literal(SCHEMAS.placement),
  id: nonEmpty,
  entity: entityRefSpec,
  rendererId: optional(nonEmpty),
  operation: enumeration('move', 'copy', 'stage', 'assign', 'subscribe'),
  origin: union(placementAddressSpec, literal(null)),
  destination: union(placementAddressSpec, literal(null)),
  status: lifecycleSpec,
  revision: integer({ minimum: 1 }),
  expectedRevision: optional(integer({ minimum: 0 })),
  inverseOf: optional(nonEmpty),
  updatedAt: isoDate,
  updatedBy: nonEmpty,
  provenance: provenanceSpec,
});

const hostRefSpec = object({
  nodeId: nonEmpty,
  hostId: nonEmpty,
  processId: optional(nonEmpty),
  socketId: optional(nonEmpty),
});

export const attachmentSpec = object({
  schema: literal(SCHEMAS.attachment),
  id: nonEmpty,
  entity: entityRefSpec,
  rendererId: optional(nonEmpty),
  host: hostRefSpec,
  mode: enumeration('view-context', 'process-context', 'responsibility'),
  role: optional(nonEmpty),
  status: lifecycleSpec,
  placementId: optional(nonEmpty),
  bindingId: optional(nonEmpty),
  revision: integer({ minimum: 1 }),
  createdAt: isoDate,
  createdBy: nonEmpty,
  updatedAt: isoDate,
  provenance: provenanceSpec,
});

const processSocketSpec = object({
  id: nonEmpty,
  label: nonEmpty,
  role: nonEmpty,
  accepts: array(entityTypeSpec, { minItems: 1 }),
  capacity: integer({ minimum: 1 }),
  effect: enumeration('presentation', 'context', 'authority', 'output'),
  requiredCapabilities: array(nonEmpty),
  requiredPermissions: array(nonEmpty),
  activation: enumeration('none', 'confirm', 'human-gate'),
  interruptionPolicy: enumeration('finish-run', 'pause-at-checkpoint', 'cancel-supported'),
});

export const processDefinitionSpec = object({
  schema: literal(SCHEMAS.processDefinition),
  id: nonEmpty,
  version: nonEmpty,
  process: entityRefSpec,
  sockets: array(processSocketSpec),
  defaultContextLabel: nonEmpty,
  ownerNodeId: nonEmpty,
});

const memoryPolicySpec = object({
  sources: array(enumeration('avatar-mind', 'second-brain', 'run', 'none')),
  visibility: array(visibilitySpec),
  classifications: array(nonEmpty),
  allowWriteback: boolean(),
  writebackRequiresApproval: boolean(),
});

const executionPolicySpec = object({
  mode: enumeration('preview', 'shadow', 'active'),
  budgetUsd: optional(number({ minimum: 0 })),
  tokenBudget: optional(integer({ minimum: 0 })),
  timeoutMs: optional(integer({ minimum: 1 })),
  concurrency: optional(integer({ minimum: 1 })),
  leaseExpiresAt: optional(isoDate),
  humanGates: array(nonEmpty),
  fallback: enumeration('process-default', 'pause', 'fail'),
});

export const responsibilityBindingSpec = object({
  schema: literal(SCHEMAS.responsibilityBinding),
  id: nonEmpty,
  formation: optional(object({ id: nonEmpty, revision: integer({ minimum: 1 }) })),
  principal: entityRefSpec,
  target: hostRefSpec,
  mode: enumeration('context', 'advisor', 'operator', 'reviewer'),
  role: nonEmpty,
  status: lifecycleSpec,
  contextRefs: array(entityRefSpec),
  collectionRefs: array(object({ id: nonEmpty, revision: integer({ minimum: 1 }) })),
  capabilityIds: array(nonEmpty),
  permissions: array(nonEmpty),
  toolRefs: array(entityRefSpec),
  secretRefs: array(nonEmpty),
  memoryPolicy: memoryPolicySpec,
  executionPolicy: executionPolicySpec,
  createdAt: isoDate,
  createdBy: nonEmpty,
  activatedAt: optional(isoDate),
  activatedBy: optional(nonEmpty),
  revokedAt: optional(isoDate),
  revokedBy: optional(nonEmpty),
  provenance: provenanceSpec,
});

const formationMemberSpec = object({
  entity: entityRefSpec,
  role: optional(nonEmpty),
  groupId: optional(nonEmpty),
  zone: optional(nonEmpty),
  pose: poseSpec,
});

export const formationSpec = object({
  schema: literal(SCHEMAS.formation),
  id: nonEmpty,
  name: nonEmpty,
  revision: integer({ minimum: 1 }),
  parent: optional(object({ id: nonEmpty, revision: integer({ minimum: 1 }) })),
  author: entityRefSpec,
  createdAt: isoDate,
  updatedAt: isoDate,
  status: enumeration('draft', 'active', 'paused', 'archived'),
  members: array(formationMemberSpec),
  groups: array(object({ id: nonEmpty, label: nonEmpty })),
  bindings: array(responsibilityBindingSpec),
  projections: record(object({
    renderer: nonEmpty,
    preferences: optional(record(json())),
  })),
});

export const runtimeContextSpec = object({
  schema: literal(SCHEMAS.runtimeContext),
  snapshotId: nonEmpty,
  process: entityRefSpec,
  processVersion: nonEmpty,
  formation: optional(object({ id: nonEmpty, revision: integer({ minimum: 1 }) })),
  binding: optional(object({ id: nonEmpty, revision: nonEmpty })),
  principal: optional(entityRefSpec),
  role: optional(nonEmpty),
  mode: enumeration('default', 'context', 'advisor', 'operator', 'reviewer', 'shadow'),
  contextRefs: array(entityRefSpec),
  collectionRefs: array(object({ id: nonEmpty, revision: integer({ minimum: 1 }), memberKeys: array(nonEmpty) })),
  memory: object({ mode: enumeration('durable', 'run', 'personal', 'none'), scopes: array(nonEmpty), resultRefs: array(nonEmpty) }),
  provider: optional(nonEmpty),
  model: optional(nonEmpty),
  toolRefs: array(entityRefSpec),
  settings: record(json()),
  secretRefs: array(nonEmpty),
  permissions: array(nonEmpty),
  sourceRevisions: record(nonEmpty),
  budget: optional(object({ tokens: optional(integer({ minimum: 0 })), costUsd: optional(number({ minimum: 0 })), toolCalls: optional(integer({ minimum: 0 })) })),
  fallback: object({ mode: enumeration('process-default', 'pause', 'fail'), reason: nonEmpty }),
  resolvedAt: isoDate,
  traceId: nonEmpty,
});

export const executionEventSpec = object({
  schema: literal(SCHEMAS.executionEvent),
  id: nonEmpty,
  runId: nonEmpty,
  bindingId: nonEmpty,
  contextSnapshotId: nonEmpty,
  kind: enumeration('started', 'input', 'model', 'tool', 'memory', 'output', 'fallback', 'paused', 'failed', 'completed'),
  at: isoDate,
  stage: optional(enumeration('leo', 'thor', 'media', 'conviction')),
  latencyMs: optional(number({ minimum: 0 })),
  costUsd: optional(number({ minimum: 0 })),
  model: optional(nonEmpty),
  tool: optional(nonEmpty),
  sourceRevisions: optional(record(nonEmpty)),
  inputRefs: optional(array(nonEmpty)),
  outputRefs: optional(array(nonEmpty)),
  error: optional(nonEmpty),
  traceId: nonEmpty,
}, { allowUnknown: false });

export const capabilityEnvelopeSpec = object({
  schema: literal(SCHEMAS.capabilityEnvelope),
  protocol: literal(PROTOCOL),
  packageVersion: nonEmpty,
  nodeId: nonEmpty,
  installed: boolean(),
  running: boolean(),
  trusted: boolean(),
  compatible: boolean(),
  authorized: boolean(),
  schemas: array(nonEmpty),
  renderers: array(nonEmpty),
  hostTargets: array(hostRefSpec),
  processes: array(nonEmpty),
  reasons: array(nonEmpty),
});

export const nodeAdapterSpec = object({
  schema: literal(SCHEMAS.nodeAdapter),
  nodeId: nonEmpty,
  packageVersion: nonEmpty,
  protocolVersions: array(nonEmpty, { minItems: 1 }),
  schemaVersions: array(nonEmpty, { minItems: 1 }),
  hostMode: enumeration('embedded', 'loopback-client', 'loopback-host'),
  requiredNodes: array(nonEmpty),
  optionalNodes: array(nonEmpty),
  entityResolvers: array(object({
    id: nonEmpty,
    sourceSystem: nonEmpty,
    entityTypes: array(entityTypeSpec, { minItems: 1 }),
    transport: enumeration('http', 'electron', 'p2p', 'local'),
    uri: nonEmpty,
  })),
  renderers: array(object({ id: nonEmpty, entityTypes: array(entityTypeSpec, { minItems: 1 }) })),
  hostTargets: array(hostRefSpec),
  processAdapters: array(object({ processId: nonEmpty, adapterId: nonEmpty, uri: nonEmpty })),
  conformanceCommands: array(nonEmpty, { minItems: 1 }),
  discovery: object({
    http: optional(object({ capabilitiesUri: nonEmpty, healthUri: nonEmpty })),
    electron: optional(object({ capabilitiesChannel: nonEmpty, healthChannel: nonEmpty })),
    p2p: optional(object({ topic: nonEmpty, envelopeKey: nonEmpty })),
    ui: optional(object({ readinessId: nonEmpty })),
  }),
  capabilities: capabilityEnvelopeSpec,
});

export const eventSpec = object({
  schema: literal(SCHEMAS.event),
  id: nonEmpty,
  type: enumeration(
    'state.upserted', 'state.deleted', 'snapshot.compacted',
    'collection.upserted', 'collection.reordered', 'placement.committed', 'placement.returned',
    'attachment.staged', 'attachment.activated', 'attachment.detached', 'formation.saved',
    'binding.staged', 'binding.activated', 'binding.paused', 'binding.revoked',
  ),
  revision: integer({ minimum: 1 }),
  actor: nonEmpty,
  at: isoDate,
  idempotencyKey: nonEmpty,
  expectedRevision: optional(integer({ minimum: 0 })),
  payload: json(),
  provenance: provenanceSpec,
});

export const canonicalSchemas = {
  [SCHEMAS.entityRef]: entityRefSpec,
  [SCHEMAS.entityCollection]: entityCollectionSpec,
  [SCHEMAS.placement]: placementSpec,
  [SCHEMAS.attachment]: attachmentSpec,
  [SCHEMAS.processDefinition]: processDefinitionSpec,
  [SCHEMAS.responsibilityBinding]: responsibilityBindingSpec,
  [SCHEMAS.formation]: formationSpec,
  [SCHEMAS.runtimeContext]: runtimeContextSpec,
  [SCHEMAS.executionEvent]: executionEventSpec,
  [SCHEMAS.capabilityEnvelope]: capabilityEnvelopeSpec,
  [SCHEMAS.nodeAdapter]: nodeAdapterSpec,
  [SCHEMAS.event]: eventSpec,
} as const;

export const jsonSchemas = Object.fromEntries(Object.entries(canonicalSchemas).map(([id, spec]) => [id, {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://schemas.hapa.local/${id}.json`,
  title: id,
  ...toJsonSchema(spec),
}]));

export type EntityRef = Infer<typeof entityRefSpec>;
export type EntityCollection = Infer<typeof entityCollectionSpec>;
export type Placement = Infer<typeof placementSpec>;
export type Attachment = Infer<typeof attachmentSpec>;
export type ProcessDefinition = Infer<typeof processDefinitionSpec>;
export type ResponsibilityBinding = Infer<typeof responsibilityBindingSpec>;
export type Formation = Infer<typeof formationSpec>;
export type RuntimeContext = Infer<typeof runtimeContextSpec>;
export type ExecutionEvent = Infer<typeof executionEventSpec>;
export type CapabilityEnvelope = Infer<typeof capabilityEnvelopeSpec>;
export type NodeAdapterManifest = Infer<typeof nodeAdapterSpec>;
export type OvercardEvent = Infer<typeof eventSpec>;

export function validateCanonical(schemaId: string, value: unknown): ValidationResult<unknown> {
  const spec = canonicalSchemas[schemaId as keyof typeof canonicalSchemas];
  if (!spec) return { ok: false, issues: [{ path: '$.schema', code: 'unsupported_schema', message: `Unsupported schema: ${schemaId || '(missing)'}.` }] };
  return validate(spec, value);
}

export function validateEntityRef(value: unknown): ValidationResult<EntityRef> {
  return validate(entityRefSpec, value);
}

export function validateFormation(value: unknown): ValidationResult<Formation> {
  const structural = validate(formationSpec, value);
  if (!structural.ok) return structural;
  const issues: ValidationIssue[] = [];
  const members = new Set<string>();
  for (const member of structural.value.members) {
    const key = entityKey(member.entity);
    if (members.has(key)) issues.push({ path: '$.members', code: 'duplicate_member', message: `Duplicate Formation member: ${key}.` });
    members.add(key);
  }
  for (const binding of structural.value.bindings) {
    if (!members.has(entityKey(binding.principal))) issues.push({ path: '$.bindings', code: 'missing_principal', message: `Binding principal is not a Formation member: ${entityKey(binding.principal)}.` });
  }
  return issues.length ? { ok: false, issues } : structural;
}

export function validateRuntimeContext(value: unknown): ValidationResult<RuntimeContext> {
  const structural = validate(runtimeContextSpec, value);
  if (!structural.ok) return structural;
  const sensitive = findSensitiveValueKeys(structural.value.settings);
  return sensitive.length
    ? { ok: false, issues: sensitive.map((path) => ({ path, code: 'secret_value', message: 'Credential-shaped settings must be represented by secretRefs, never values.' })) }
    : structural;
}

export function validateExecutionEvent(value: unknown): ValidationResult<ExecutionEvent> {
  return validate(executionEventSpec, value);
}

export function validateNodeAdapterManifest(value: unknown): ValidationResult<NodeAdapterManifest> {
  const structural = validate(nodeAdapterSpec, value);
  if (!structural.ok) return structural;
  const issues: ValidationIssue[] = [];
  if (structural.value.capabilities.nodeId !== structural.value.nodeId) {
    issues.push({ path: '$.capabilities.nodeId', code: 'node_mismatch', message: 'Capability envelope nodeId must match the adapter nodeId.' });
  }
  if (structural.value.capabilities.trusted || structural.value.capabilities.authorized) {
    issues.push({ path: '$.capabilities', code: 'implicit_authority', message: 'Static adapter manifests must not claim trust or authorization.' });
  }
  const schemas = new Set(structural.value.schemaVersions);
  for (const required of [SCHEMAS.capabilityEnvelope, SCHEMAS.nodeAdapter]) {
    if (!schemas.has(required)) issues.push({ path: '$.schemaVersions', code: 'missing_schema', message: `Adapter is missing required schema ${required}.` });
  }
  return issues.length ? { ok: false, issues } : structural;
}

export function entityKey(entity: EntityRef) {
  return `${entity.sourceSystem}:${entity.entityType}:${entity.entityId}${entity.revision ? `@${entity.revision}` : ''}`;
}

export function migrateLegacyEntityRef(input: unknown, fallbackType: EntityRef['entityType'] = 'card'): EntityRef {
  const current = validateEntityRef(input);
  if (current.ok) return current.value;
  const wrapper = isRecord(input) ? input : {};
  const raw = isRecord(wrapper.data) ? wrapper.data : wrapper;
  const rawType = String(raw.kind ?? wrapper.kind ?? '').toLowerCase();
  const supported = new Set(entityTypeSpec.values.map(String));
  const entityType = (supported.has(rawType) ? rawType : fallbackType) as EntityRef['entityType'];
  const entityId = String(raw.entityId ?? raw.cardId ?? raw.avatarId ?? raw.petId ?? raw.agentId ?? raw.id ?? wrapper.id ?? '').trim();
  if (!entityId) throw new Error('Cannot migrate an entity reference without an id.');
  const sourceSystem = String(raw.sourceSystem ?? raw.ownerNodeId ?? raw.nodeId ?? raw.source ?? wrapper.type ?? 'legacy').trim() || 'legacy';
  const value: EntityRef = {
    schema: SCHEMAS.entityRef,
    sourceSystem,
    entityType,
    entityId,
    availability: raw.available === false ? 'unavailable' : availabilitySpec.values.includes(raw.availability as never) ? raw.availability as EntityRef['availability'] : 'available',
  };
  const revision = String(raw.revision ?? '').trim();
  const label = String(raw.label ?? raw.name ?? raw.title ?? '').trim();
  if (revision) value.revision = revision;
  if (label) value.label = label;
  return value;
}

export function migrateLegacyFormation(input: unknown, actor: EntityRef, at: string): Formation {
  const current = validateFormation(input);
  if (current.ok) return current.value;
  if (!isRecord(input) || input.schema !== 'hapa.formation.v1') throw new Error('Unsupported Formation migration source.');
  const members = Array.isArray(input.members) ? input.members : [];
  const migrated: Formation = {
    schema: SCHEMAS.formation,
    id: String(input.id || 'migrated-formation'),
    name: String(input.name || 'Migrated Formation'),
    revision: Number.isSafeInteger(input.revision) && Number(input.revision) > 0 ? Number(input.revision) : 1,
    author: actor,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : at,
    updatedAt: at,
    status: ['draft', 'active', 'paused', 'archived'].includes(String(input.status)) ? input.status as Formation['status'] : 'draft',
    members: members.map((entry, index) => {
      const member = isRecord(entry) ? entry : {};
      const pose = isRecord(member.pose) ? member.pose : {};
      return {
        entity: migrateLegacyEntityRef(member.entity ?? member),
        ...(typeof member.role === 'string' && member.role ? { role: member.role } : {}),
        ...(typeof member.groupId === 'string' && member.groupId ? { groupId: member.groupId } : {}),
        pose: {
          x: Number.isSafeInteger(pose.x) ? Number(pose.x) : index * 100,
          y: Number.isSafeInteger(pose.y) ? Number(pose.y) : 0,
          z: Number.isSafeInteger(pose.z) ? Number(pose.z) : 0,
        },
      };
    }),
    groups: [],
    bindings: [],
    projections: {},
  };
  const result = validateFormation(migrated);
  if (!result.ok) throw new Error(result.issues.map((entry) => `${entry.path}: ${entry.message}`).join('\n'));
  return result.value;
}

function findSensitiveValueKeys(input: unknown, path = '$.settings'): string[] {
  if (!isRecord(input)) return [];
  return Object.entries(input).flatMap(([key, value]) => {
    const next = `${path}.${key}`;
    if (/(secret|password|token|api[_-]?key|credential)/i.test(key)) return [next];
    return isRecord(value) ? findSensitiveValueKeys(value, next) : [];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
