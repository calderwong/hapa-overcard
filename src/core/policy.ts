import {
  entityKey,
  type CapabilityEnvelope,
  type ProcessDefinition,
  type ResponsibilityBinding,
} from './contracts';

export type RuntimeMode = 'context' | 'advisor' | 'operator' | 'reviewer';
export type PolicyDecision = 'allow' | 'degraded' | 'deny';

export interface PolicyLimits {
  maxBudgetUsd?: number;
  maxTokenBudget?: number;
  maxTimeoutMs?: number;
  maxConcurrency?: number;
}

export interface AuthoritySet {
  permissions: readonly string[];
  capabilities: readonly string[];
  tools: readonly string[];
  memorySources: readonly string[];
  memoryVisibility: readonly string[];
  memoryClassifications: readonly string[];
}

export interface OperatorPolicy extends AuthoritySet, PolicyLimits {
  allowedModes: readonly RuntimeMode[];
  allowWriteback: boolean;
  writebackRequiresApproval: boolean;
  allowedSecretRefSchemes: readonly string[];
  fallback: 'process-default' | 'pause' | 'fail';
}

export interface ProcessAllowance extends AuthoritySet, PolicyLimits {
  allowWriteback: boolean;
  writebackRequiresApproval: boolean;
  fallback: 'process-default' | 'pause' | 'fail';
}

export interface RuntimeRegistration extends AuthoritySet, PolicyLimits {
  envelope: CapabilityEnvelope;
  allowWriteback: boolean;
}

export interface CardConstraints extends Partial<AuthoritySet>, PolicyLimits {
  trusted: boolean;
  allowWriteback?: boolean;
  fallback?: 'process-default' | 'pause' | 'fail';
}

export interface CompileRuntimePolicyInput {
  binding: ResponsibilityBinding;
  process: ProcessDefinition;
  operator: OperatorPolicy;
  processAllowance: ProcessAllowance;
  runtime: RuntimeRegistration;
  cardConstraints?: readonly CardConstraints[];
  satisfiedHumanGates?: readonly string[];
  now: string;
}

export interface EffectiveRuntimePolicy {
  decision: PolicyDecision;
  mode: RuntimeMode;
  executionMode: 'preview' | 'shadow' | 'active';
  canReadContext: boolean;
  canExecuteProcess: boolean;
  permissions: string[];
  capabilities: string[];
  tools: string[];
  memory: {
    sources: string[];
    visibility: string[];
    classifications: string[];
    allowWriteback: boolean;
    writebackRequiresApproval: boolean;
  };
  secretRefs: string[];
  limits: PolicyLimits;
  fallback: 'process-default' | 'pause' | 'fail';
  requiredHumanGates: string[];
  unsatisfiedHumanGates: string[];
  reasons: string[];
  provenance: {
    bindingId: string;
    processId: string;
    processVersion: string;
    principalKey: string;
    target: string;
    compiledAt: string;
  };
}

export function compileRuntimePolicy(input: CompileRuntimePolicyInput): EffectiveRuntimePolicy {
  const { binding, process, operator, processAllowance, runtime } = input;
  const reasons: string[] = [];
  const socket = process.sockets.find((candidate) => candidate.id === binding.target.socketId);
  const target = `${binding.target.nodeId}:${binding.target.hostId}:${binding.target.processId ?? ''}:${binding.target.socketId ?? ''}`;

  if (binding.target.nodeId !== process.ownerNodeId) reasons.push('Binding target node does not own the process definition.');
  if (binding.target.processId !== process.process.entityId) reasons.push('Binding target process does not match the process definition.');
  if (!socket) reasons.push('Binding target socket is not registered by the process.');
  if (socket && socket.role !== binding.role) reasons.push('Binding role does not match the target socket role.');
  if (socket && !socket.accepts.includes(binding.principal.entityType)) reasons.push('Target socket does not accept this principal entity type.');
  if (binding.principal.availability !== 'available') reasons.push('The binding principal is not available.');

  const envelope = runtime.envelope;
  if (!envelope.installed) reasons.push('The runtime capability is not installed.');
  if (!envelope.running) reasons.push('The runtime capability is not running.');
  if (!envelope.compatible) reasons.push('The runtime capability is incompatible.');
  if (!envelope.trusted) reasons.push('The runtime capability is not trusted.');
  if (!envelope.authorized) reasons.push('The runtime capability is not authorized.');
  if (!operator.allowedModes.includes(binding.mode)) reasons.push(`Operator policy does not allow ${binding.mode} mode.`);

  const trustedCards = (input.cardConstraints ?? []).filter((constraint) => constraint.trusted);
  const untrustedCardCount = (input.cardConstraints?.length ?? 0) - trustedCards.length;
  if (untrustedCardCount) reasons.push(`${untrustedCardCount} untrusted card constraint set(s) were ignored and granted no authority.`);

  const bindingTools = binding.toolRefs.map(entityKey);
  const permissions = intersectMany([
    binding.permissions,
    operator.permissions,
    processAllowance.permissions,
    runtime.permissions,
    ...trustedCards.flatMap((constraint) => constraint.permissions ? [constraint.permissions] : []),
  ]);
  const capabilities = intersectMany([
    binding.capabilityIds,
    operator.capabilities,
    processAllowance.capabilities,
    runtime.capabilities,
    ...trustedCards.flatMap((constraint) => constraint.capabilities ? [constraint.capabilities] : []),
  ]);
  const tools = intersectMany([
    bindingTools,
    operator.tools,
    processAllowance.tools,
    runtime.tools,
    ...trustedCards.flatMap((constraint) => constraint.tools ? [constraint.tools] : []),
  ]);
  const memorySources = intersectMany([
    binding.memoryPolicy.sources,
    operator.memorySources,
    processAllowance.memorySources,
    runtime.memorySources,
    ...trustedCards.flatMap((constraint) => constraint.memorySources ? [constraint.memorySources] : []),
  ]);
  const memoryVisibility = intersectMany([
    binding.memoryPolicy.visibility,
    operator.memoryVisibility,
    processAllowance.memoryVisibility,
    runtime.memoryVisibility,
    ...trustedCards.flatMap((constraint) => constraint.memoryVisibility ? [constraint.memoryVisibility] : []),
  ]);
  const memoryClassifications = intersectMany([
    binding.memoryPolicy.classifications,
    operator.memoryClassifications,
    processAllowance.memoryClassifications,
    runtime.memoryClassifications,
    ...trustedCards.flatMap((constraint) => constraint.memoryClassifications ? [constraint.memoryClassifications] : []),
  ]);

  for (const permission of socket?.requiredPermissions ?? []) {
    if (!permissions.includes(permission)) reasons.push(`Required permission is unavailable: ${permission}.`);
  }
  for (const capability of socket?.requiredCapabilities ?? []) {
    if (!capabilities.includes(capability)) reasons.push(`Required capability is unavailable: ${capability}.`);
  }

  const secretRefs = binding.secretRefs.filter((reference) => {
    const scheme = secretRefScheme(reference);
    if (!scheme || !operator.allowedSecretRefSchemes.includes(scheme)) {
      reasons.push(`Secret reference uses a disallowed or invalid scheme: ${redactReference(reference)}.`);
      return false;
    }
    return true;
  });
  if (secretRefs.length !== binding.secretRefs.length) reasons.push('One or more secret references were denied.');

  const requiredHumanGates = unique([
    ...binding.executionPolicy.humanGates,
    ...(socket?.activation === 'confirm' ? [`socket:${socket.id}:confirm`] : []),
    ...(socket?.activation === 'human-gate' ? [`socket:${socket.id}:human-gate`] : []),
    ...(binding.memoryPolicy.allowWriteback && binding.memoryPolicy.writebackRequiresApproval ? ['memory:writeback'] : []),
  ]);
  const satisfied = new Set(input.satisfiedHumanGates ?? []);
  const unsatisfiedHumanGates = requiredHumanGates.filter((gate) => !satisfied.has(gate));

  const lease = binding.executionPolicy.leaseExpiresAt;
  if (lease && Date.parse(lease) <= Date.parse(input.now)) reasons.push('The responsibility lease has expired.');
  const lifecycleDenied = ['revoked', 'expired', 'removed'].includes(binding.status);
  if (lifecycleDenied) reasons.push(`The responsibility binding is ${binding.status}.`);

  const limits = {
    maxBudgetUsd: minimumDefined([
      binding.executionPolicy.budgetUsd, operator.maxBudgetUsd, processAllowance.maxBudgetUsd,
      runtime.maxBudgetUsd, ...trustedCards.map((constraint) => constraint.maxBudgetUsd),
    ]),
    maxTokenBudget: minimumDefined([
      binding.executionPolicy.tokenBudget, operator.maxTokenBudget, processAllowance.maxTokenBudget,
      runtime.maxTokenBudget, ...trustedCards.map((constraint) => constraint.maxTokenBudget),
    ]),
    maxTimeoutMs: minimumDefined([
      binding.executionPolicy.timeoutMs, operator.maxTimeoutMs, processAllowance.maxTimeoutMs,
      runtime.maxTimeoutMs, ...trustedCards.map((constraint) => constraint.maxTimeoutMs),
    ]),
    maxConcurrency: minimumDefined([
      binding.executionPolicy.concurrency, operator.maxConcurrency, processAllowance.maxConcurrency,
      runtime.maxConcurrency, ...trustedCards.map((constraint) => constraint.maxConcurrency),
    ]),
  };

  const fallback = mostRestrictiveFallback([
    binding.executionPolicy.fallback,
    operator.fallback,
    processAllowance.fallback,
    ...trustedCards.flatMap((constraint) => constraint.fallback ? [constraint.fallback] : []),
  ]);
  const allowWriteback = binding.memoryPolicy.allowWriteback
    && operator.allowWriteback
    && processAllowance.allowWriteback
    && runtime.allowWriteback
    && trustedCards.every((constraint) => constraint.allowWriteback !== false);
  const writebackRequiresApproval = allowWriteback && (
    binding.memoryPolicy.writebackRequiresApproval
    || operator.writebackRequiresApproval
    || processAllowance.writebackRequiresApproval
  );

  const hardDenied = reasons.some((reason) => !reason.startsWith(`${untrustedCardCount} untrusted card`))
    || lifecycleDenied
    || Boolean(lease && Date.parse(lease) <= Date.parse(input.now));
  const inactive = binding.status !== 'active';
  if (inactive && !lifecycleDenied) reasons.push(`The responsibility binding is ${binding.status}, not active.`);
  const decision: PolicyDecision = hardDenied ? 'deny' : inactive || unsatisfiedHumanGates.length > 0 ? 'degraded' : 'allow';
  const effectivePermissions = decision === 'deny' ? [] : permissions;
  const effectiveCapabilities = decision === 'deny' ? [] : capabilities;
  const effectiveTools = decision === 'deny' ? [] : tools;
  const effectiveMemorySources = decision === 'deny' ? [] : memorySources;
  const effectiveMemoryVisibility = decision === 'deny' ? [] : memoryVisibility;
  const effectiveMemoryClassifications = decision === 'deny' ? [] : memoryClassifications;
  const canExecuteProcess = decision === 'allow'
    && binding.mode === 'operator'
    && binding.executionPolicy.mode === 'active'
    && socket?.effect === 'authority';

  return {
    decision,
    mode: binding.mode,
    executionMode: binding.executionPolicy.mode,
    canReadContext: decision !== 'deny' && effectiveMemoryVisibility.length > 0,
    canExecuteProcess,
    permissions: effectivePermissions,
    capabilities: effectiveCapabilities,
    tools: effectiveTools,
    memory: {
      sources: effectiveMemorySources,
      visibility: effectiveMemoryVisibility,
      classifications: effectiveMemoryClassifications,
      allowWriteback: decision === 'allow' && allowWriteback,
      writebackRequiresApproval,
    },
    secretRefs: decision === 'deny' ? [] : secretRefs,
    limits,
    fallback,
    requiredHumanGates,
    unsatisfiedHumanGates,
    reasons: unique(reasons),
    provenance: {
      bindingId: binding.id,
      processId: process.id,
      processVersion: process.version,
      principalKey: entityKey(binding.principal),
      target,
      compiledAt: input.now,
    },
  };
}

function intersectMany(groups: readonly (readonly string[])[]): string[] {
  if (!groups.length) return [];
  const rest = groups.slice(1).map((group) => new Set(group));
  return unique(groups[0]).filter((value) => rest.every((set) => set.has(value))).sort();
}

function minimumDefined(values: readonly (number | undefined)[]): number | undefined {
  const defined = values.filter((value): value is number => value !== undefined);
  return defined.length ? Math.min(...defined) : undefined;
}

function mostRestrictiveFallback(values: readonly ('process-default' | 'pause' | 'fail')[]) {
  if (values.includes('fail')) return 'fail';
  if (values.includes('pause')) return 'pause';
  return 'process-default';
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function secretRefScheme(reference: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(reference);
  return match ? match[1].toLowerCase() : null;
}

function redactReference(reference: string): string {
  const scheme = secretRefScheme(reference);
  return scheme ? `${scheme}:…` : '(invalid reference)';
}
