import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileRuntimePolicy, entityKey } from '../dist/core/index.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));

function createAllowedInput() {
  const binding = structuredClone(fixtures.binding);
  binding.mode = 'operator';
  binding.status = 'active';
  binding.activatedAt = '2026-07-11T04:05:00.000Z';
  binding.activatedBy = 'calder';
  binding.permissions = ['hell-week.run', 'hell-week.preview', 'system.root'];
  binding.capabilityIds = ['process.manage', 'context.read', 'system.root'];
  binding.executionPolicy.mode = 'active';
  binding.memoryPolicy.allowWriteback = true;
  const tool = {
    ...fixtures.entities.card,
    entityType: 'tool',
    entityId: 'hell-week-runner',
    label: 'Hell Week Runner',
  };
  binding.toolRefs = [tool];
  const toolKey = entityKey(tool);
  const envelope = structuredClone(fixtures.capabilityEnvelope);
  envelope.nodeId = 'hapa-dev-proto';
  envelope.trusted = true;
  envelope.authorized = true;

  return {
    binding,
    process: structuredClone(fixtures.processDefinition),
    operator: {
      allowedModes: ['context', 'advisor', 'operator', 'reviewer'],
      permissions: ['hell-week.run', 'hell-week.preview'],
      capabilities: ['process.manage', 'context.read'],
      tools: [toolKey],
      memorySources: ['avatar-mind', 'second-brain'],
      memoryVisibility: ['public', 'shared'],
      memoryClassifications: ['persona', 'process-context'],
      allowWriteback: true,
      writebackRequiresApproval: true,
      allowedSecretRefSchemes: ['keychain', 'hapa-secret'],
      fallback: 'process-default',
      maxBudgetUsd: 10,
      maxTokenBudget: 10000,
      maxTimeoutMs: 600000,
      maxConcurrency: 3,
    },
    processAllowance: {
      permissions: ['hell-week.run'],
      capabilities: ['process.manage'],
      tools: [toolKey],
      memorySources: ['avatar-mind'],
      memoryVisibility: ['shared'],
      memoryClassifications: ['persona'],
      allowWriteback: true,
      writebackRequiresApproval: false,
      fallback: 'pause',
      maxBudgetUsd: 7,
      maxTokenBudget: 9000,
      maxTimeoutMs: 500000,
      maxConcurrency: 2,
    },
    runtime: {
      envelope,
      permissions: ['hell-week.run'],
      capabilities: ['process.manage'],
      tools: [toolKey],
      memorySources: ['avatar-mind'],
      memoryVisibility: ['shared'],
      memoryClassifications: ['persona'],
      allowWriteback: true,
      maxBudgetUsd: 4,
      maxTokenBudget: 8000,
      maxTimeoutMs: 400000,
      maxConcurrency: 1,
    },
    cardConstraints: [
      {
        trusted: true,
        permissions: ['hell-week.run'],
        capabilities: ['process.manage'],
        tools: [toolKey],
        memorySources: ['avatar-mind'],
        memoryVisibility: ['shared'],
        memoryClassifications: ['persona'],
        allowWriteback: true,
        maxBudgetUsd: 3,
        maxTokenBudget: 7000,
        fallback: 'fail',
      },
      {
        trusted: false,
        permissions: ['system.root'],
        capabilities: ['system.root'],
      },
    ],
    satisfiedHumanGates: ['activate-manager', 'socket:manager:human-gate', 'memory:writeback'],
    now: '2026-07-11T05:00:00.000Z',
  };
}

test('effective authority is the least-privilege intersection, never the visual placement', () => {
  const input = createAllowedInput();
  const policy = compileRuntimePolicy({ ...input, placement: { zone: 'hell-week-menu-slot' } });
  assert.equal(policy.decision, 'allow');
  assert.equal(policy.canExecuteProcess, true);
  assert.deepEqual(policy.permissions, ['hell-week.run']);
  assert.deepEqual(policy.capabilities, ['process.manage']);
  assert.equal(policy.tools.length, 1);
  assert.deepEqual(policy.memory.sources, ['avatar-mind']);
  assert.deepEqual(policy.memory.visibility, ['shared']);
  assert.deepEqual(policy.memory.classifications, ['persona']);
  assert.equal(policy.memory.allowWriteback, true);
  assert.equal(policy.memory.writebackRequiresApproval, true);
  assert.equal(policy.limits.maxBudgetUsd, 3);
  assert.equal(policy.limits.maxTokenBudget, 7000);
  assert.equal(policy.limits.maxTimeoutMs, 400000);
  assert.equal(policy.limits.maxConcurrency, 1);
  assert.equal(policy.fallback, 'fail');
  assert.ok(policy.reasons.some((reason) => reason.includes('untrusted card')));
  assert.ok(!policy.permissions.includes('system.root'));
});

test('staged, paused, context, advisor, operator, reviewer, degraded, and revoked states are explicit', () => {
  const staged = createAllowedInput();
  staged.binding.status = 'staged';
  assert.equal(compileRuntimePolicy(staged).decision, 'degraded');
  assert.equal(compileRuntimePolicy(staged).canExecuteProcess, false);

  const paused = createAllowedInput();
  paused.binding.status = 'paused';
  assert.equal(compileRuntimePolicy(paused).decision, 'degraded');

  for (const mode of ['context', 'advisor', 'reviewer']) {
    const input = createAllowedInput();
    input.binding.mode = mode;
    const policy = compileRuntimePolicy(input);
    assert.equal(policy.decision, 'allow');
    assert.equal(policy.mode, mode);
    assert.equal(policy.canExecuteProcess, false);
  }

  const degraded = createAllowedInput();
  degraded.binding.status = 'degraded';
  assert.equal(compileRuntimePolicy(degraded).decision, 'degraded');

  const revoked = createAllowedInput();
  revoked.binding.status = 'revoked';
  assert.equal(compileRuntimePolicy(revoked).decision, 'deny');
});

test('untrusted runtimes, missing grants, bad secret refs, leases, and unsatisfied gates fail closed', () => {
  const untrusted = createAllowedInput();
  untrusted.runtime.envelope.trusted = false;
  const untrustedPolicy = compileRuntimePolicy(untrusted);
  assert.equal(untrustedPolicy.decision, 'deny');
  assert.deepEqual(untrustedPolicy.permissions, []);
  assert.deepEqual(untrustedPolicy.capabilities, []);
  assert.deepEqual(untrustedPolicy.tools, []);
  assert.deepEqual(untrustedPolicy.memory.sources, []);

  const missingPermission = createAllowedInput();
  missingPermission.binding.permissions = ['hell-week.preview'];
  assert.equal(compileRuntimePolicy(missingPermission).decision, 'deny');
  assert.ok(compileRuntimePolicy(missingPermission).reasons.some((reason) => reason.includes('Required permission')));

  const badSecret = createAllowedInput();
  badSecret.binding.secretRefs = ['plain-text-credential'];
  const badSecretPolicy = compileRuntimePolicy(badSecret);
  assert.equal(badSecretPolicy.decision, 'deny');
  assert.deepEqual(badSecretPolicy.secretRefs, []);
  assert.ok(badSecretPolicy.reasons.every((reason) => !reason.includes('plain-text-credential')));

  const expired = createAllowedInput();
  expired.binding.executionPolicy.leaseExpiresAt = '2026-07-11T04:59:59.000Z';
  assert.equal(compileRuntimePolicy(expired).decision, 'deny');

  const gated = createAllowedInput();
  gated.satisfiedHumanGates = [];
  const gatedPolicy = compileRuntimePolicy(gated);
  assert.equal(gatedPolicy.decision, 'degraded');
  assert.equal(gatedPolicy.canExecuteProcess, false);
  assert.deepEqual(gatedPolicy.unsatisfiedHumanGates.sort(), ['activate-manager', 'memory:writeback', 'socket:manager:human-gate']);
});
