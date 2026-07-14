#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { runCanaries } from './canary.mjs';
import { runReleaseGates } from './release-gates.mjs';
import { restoreConsumerReleaseLocks, snapshotConsumerReleaseLocks } from './release-locks.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const releaseDir = resolve(root, 'releases', pkg.version);
await mkdir(releaseDir, { recursive: true });
await run('npm', ['run', 'build'], root);
const gates = await runReleaseGates();
await writeJson(resolve(releaseDir, 'release-gates-report.json'), gates);
await writeJson(resolve(releaseDir, 'performance-report.json'), gates.gates.performance);
const packed = await runJson('npm', ['pack', '--json', '--pack-destination', releaseDir], root);
const artifactPath = resolve(releaseDir, packed[0].filename);
const bytes = await readFile(artifactPath);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const manifestPath = resolve(releaseDir, 'manifest.json');
let manifest = {
  schema: 'hapa.overcard-release.v1', package: pkg.name, version: pkg.version, status: 'candidate',
  artifact: packed[0].filename, bytes: bytes.length, sha256, integrity: `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`,
  createdAt: new Date().toISOString(), sourceRoot: 'hapa-overcard', canaryReport: 'canary-report.json', releaseGatesReport: 'release-gates-report.json', performanceReport: 'performance-report.json',
};
await writeJson(manifestPath, manifest);
const consumerRoots = [resolve(root, '..', 'hapa-avatar-builder'), resolve(root, '..', 'hapa-dev-proto')];
const priorConsumerLocks = await snapshotConsumerReleaseLocks(consumerRoots);
let retainCandidateLocks = false;
let report = null;
try {
  for (const consumerRoot of consumerRoots) await writeConsumerLock(consumerRoot, manifest);
  report = await runCanaries({ releaseManifest: manifestPath });
  await writeJson(resolve(releaseDir, 'canary-report.json'), report);
  if (!report.ok || !gates.ok) {
    manifest = { ...manifest, status: 'rejected', decidedAt: new Date().toISOString(), rejectionReason: !gates.ok ? 'release-gates-failed' : 'consumer-canary-failed' };
    await writeJson(manifestPath, manifest);
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    process.exitCode = 1;
  } else {
    manifest = { ...manifest, status: 'promoted', decidedAt: new Date().toISOString() };
    await writeJson(manifestPath, manifest);
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    retainCandidateLocks = true;
  }
} catch (error) {
  retainCandidateLocks = false;
  const message = error instanceof Error ? error.stack || error.message : String(error);
  report ??= { schema: 'hapa.overcard-canary-report.v1', ok: false, generatedAt: new Date().toISOString(), packageVersion: manifest.version, results: [{ id: 'release-error', ok: false, exitCode: null, stdout: '', stderr: message }] };
  await writeJson(resolve(releaseDir, 'canary-report.json'), report);
  manifest = { ...manifest, status: 'rejected', decidedAt: new Date().toISOString(), rejectionReason: 'release-error', error: message };
  await writeJson(manifestPath, manifest);
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  process.exitCode = 1;
} finally {
  if (!retainCandidateLocks) await restoreConsumerReleaseLocks(priorConsumerLocks);
}

async function writeConsumerLock(consumerRoot, release) {
  const packageJson = JSON.parse(await readFile(resolve(consumerRoot, 'package.json'), 'utf8'));
  const developmentSourceLink = packageJson.dependencies?.['@hapa/overcard'] || null;
  await writeJson(resolve(consumerRoot, 'overcard-release.lock.json'), {
    schema: 'hapa.overcard-consumer-lock.v1', package: release.package, version: release.version, sha256: release.sha256, integrity: release.integrity,
    developmentSourceLink, packaging: { specifier: release.version, sourceLinksAllowed: false }, generatedAt: new Date().toISOString(),
  });
}

async function runJson(command, args, cwd) {
  const output = await new Promise((resolveOutput, reject) => { let stdout = ''; let stderr = ''; const child = spawn(command, args, { cwd }); child.stdout.on('data', (d) => stdout += d); child.stderr.on('data', (d) => stderr += d); child.on('error', reject); child.on('close', (code) => code === 0 ? resolveOutput(stdout) : reject(new Error(stderr || `${command} exited ${code}`))); });
  return JSON.parse(output);
}
async function run(command, args, cwd) {
  await new Promise((resolveRun, reject) => { let stdout = ''; let stderr = ''; const child = spawn(command, args, { cwd }); child.stdout.on('data', (d) => stdout += d); child.stderr.on('data', (d) => stderr += d); child.on('error', reject); child.on('close', (code) => code === 0 ? resolveRun() : reject(new Error(`${stdout}\n${stderr}`.trim() || `${command} exited ${code}`))); });
}
async function writeJson(path, value) { await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); }
