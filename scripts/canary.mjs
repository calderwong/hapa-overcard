#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installVerifiedCandidate, withConsumerCandidate } from './candidate-artifact.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const builderRoot = resolve(process.env.HAPA_AVATAR_BUILDER_ROOT || resolve(packageRoot, '..', 'hapa-avatar-builder'));
const devProtoRoot = resolve(process.env.HAPA_DEV_PROTO_ROOT || resolve(packageRoot, '..', 'hapa-dev-proto'));

export async function runCanaries(options = {}) {
  let releaseManifest = null;
  let candidate = null;
  const results = [];
  try {
    if (options.releaseManifest) {
      candidate = await installVerifiedCandidate(options.releaseManifest);
      releaseManifest = candidate.manifest;
      await verifyConsumerLocks(releaseManifest, [builderRoot, devProtoRoot]);
      results.push({
        id: 'candidate-artifact', ok: true, exitCode: 0,
        command: `npm install ${releaseManifest.artifact}`,
        cwd: packageRoot, startedAt: new Date().toISOString(), durationMs: 0, stdout: '', stderr: '',
        artifact: releaseManifest.artifact, sha256: candidate.sha256, integrity: candidate.integrity,
        bytes: candidate.bytes, installedPackage: candidate.installedPackage, consumerLocksVerified: true,
      });
    }

    const builderTests = [
      'tests/overcard-root.test.mjs', 'tests/overcard-catalog.test.mjs', 'tests/overcard-menu-slots.test.mjs',
      'tests/overcard-pickup-surfaces.test.mjs', 'tests/overcard-tarot-formation.test.mjs',
      'tests/overcard-interaction-visual-contract.test.mjs', 'tests/overcard-embedded-bridge.test.mjs',
      'tests/overcard-deeplinks-telemetry.test.mjs', 'tests/overcard-docs-parity.test.mjs',
      'tests/overcard-red-hell-week.test.mjs', 'tests/overcard-host-adapter-recovery.test.mjs',
      'tests/overcard-host-lifecycle.test.mjs', 'tests/overcard-header-hand.test.mjs',
      'tests/overcard-inventory-bridge.test.mjs',
      ...await discoverStartupGuardTests(builderRoot),
    ];
    const devProtoTests = [
      'tests/canonicalOvercardConsumption.test.mjs', 'tests/placementAccessibility.test.mjs',
      'tests/formationVisualLanguage.test.mjs', 'tests/formationCapabilities.test.mjs',
      'tests/ecosystemFormationAdapters.test.mjs', 'tests/formationReleaseGate.test.mjs',
      'tests/overcardDocumentation.test.mjs', 'tests/hellWeekRunContext.test.mjs',
      'tests/overcardHostLifecycle.test.mjs', 'tests/devProtoOvercardStartupGuard.test.mjs',
      ...await discoverStartupGuardTests(devProtoRoot),
    ];
    const groups = [
      { consumerRoot: null, entries: [{ id: 'canonical', cwd: packageRoot, command: 'npm', args: ['test'] }] },
      { consumerRoot: builderRoot, entries: [
        { id: 'avatar-builder-build', cwd: builderRoot, command: 'npm', args: ['run', 'build'] },
        { id: 'avatar-builder-overcard', cwd: builderRoot, command: 'node', args: ['--test', ...unique(builderTests)] },
      ] },
      { consumerRoot: devProtoRoot, entries: [
        { id: 'dev-proto-typecheck', cwd: devProtoRoot, command: 'npx', args: ['tsc', '-b'] },
        { id: 'dev-proto-overcard', cwd: devProtoRoot, command: 'node', args: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--test', ...unique(devProtoTests)] },
      ] },
    ];

    for (const group of groups) {
      const execute = () => runEntries(group.entries, results);
      const ok = candidate && group.consumerRoot
        ? await withConsumerCandidate(group.consumerRoot, candidate.packageRoot, execute)
        : await execute();
      if (!ok) return report(false, releaseManifest, results);
    }
    return report(true, releaseManifest, results);
  } catch (error) {
    results.push({ id: 'candidate-artifact', ok: false, exitCode: null, stdout: '', stderr: error instanceof Error ? error.stack || error.message : String(error) });
    return report(false, releaseManifest, results);
  } finally {
    await candidate?.close();
  }
}

export async function verifyConsumerLocks(manifest, roots) {
  for (const root of roots) {
    const [lock, packageLock] = await Promise.all([
      readFile(resolve(root, 'overcard-release.lock.json'), 'utf8').then((contents) => JSON.parse(contents)),
      readFile(resolve(root, 'package-lock.json'), 'utf8').then((contents) => JSON.parse(contents)),
    ]);
    if (lock.package !== manifest.package || lock.version !== manifest.version || lock.sha256 !== manifest.sha256 || lock.integrity !== manifest.integrity) throw new Error(`${root} does not pin the candidate Overcard version, checksum, and integrity.`);
    if (lock.packaging?.specifier !== manifest.version || lock.packaging?.sourceLinksAllowed !== false) throw new Error(`${root} packaging lock does not require the immutable candidate version.`);
    const dependencyEntry = packageLock.packages?.['node_modules/@hapa/overcard'];
    const packageEntry = dependencyEntry?.link ? packageLock.packages?.[dependencyEntry.resolved] : dependencyEntry;
    if (packageEntry?.version !== manifest.version) throw new Error(`${root} package-lock resolves @hapa/overcard to ${packageEntry?.version || 'no version'} instead of candidate ${manifest.version}.`);
  }
}

async function runEntries(entries, results) {
  for (const entry of entries) {
    const startedAt = new Date().toISOString();
    const started = Date.now();
    const result = await run(entry.command, entry.args, entry.cwd);
    results.push({ id: entry.id, command: [entry.command, ...entry.args].join(' '), cwd: entry.cwd, startedAt, durationMs: Date.now() - started, ...result });
    if (!result.ok) return false;
  }
  return true;
}

async function discoverStartupGuardTests(root) {
  try {
    return (await readdir(resolve(root, 'tests')))
      .filter((name) => /overcard.*startup.*guard.*\.test\.mjs$/i.test(name))
      .map((name) => `tests/${name}`);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function unique(values) { return [...new Set(values)]; }
function report(ok, manifest, results) { return { schema: 'hapa.overcard-canary-report.v1', ok, generatedAt: new Date().toISOString(), packageVersion: manifest?.version || null, results }; }

function run(command, args, cwd) {
  return new Promise((resolveResult) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout = bounded(stdout + chunk, 24_000); });
    child.stderr.on('data', (chunk) => { stderr = bounded(stderr + chunk, 24_000); });
    child.on('error', (error) => resolveResult({ ok: false, exitCode: null, stdout, stderr: `${stderr}\n${error.message}`.trim() }));
    child.on('close', (exitCode) => resolveResult({ ok: exitCode === 0, exitCode, stdout, stderr }));
  });
}

function bounded(value, max) { return value.length <= max ? value : value.slice(value.length - max); }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const manifestIndex = process.argv.indexOf('--release-manifest');
  const report = await runCanaries({ releaseManifest: manifestIndex >= 0 ? resolve(process.argv[manifestIndex + 1]) : undefined });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
}
