import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, lstat, mkdtemp, mkdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = '@hapa/overcard';

export async function verifyCandidateArtifact(manifestPath) {
  const resolvedManifestPath = resolve(manifestPath);
  const manifest = JSON.parse(await readFile(resolvedManifestPath, 'utf8'));
  if (manifest.schema !== 'hapa.overcard-release.v1') throw new Error('Candidate manifest has an unsupported schema.');
  if (manifest.package !== PACKAGE_NAME) throw new Error(`Candidate manifest names ${manifest.package || 'no package'} instead of ${PACKAGE_NAME}.`);
  if (typeof manifest.version !== 'string' || !manifest.version) throw new Error('Candidate manifest has no package version.');
  if (typeof manifest.artifact !== 'string' || basename(manifest.artifact) !== manifest.artifact) {
    throw new Error('Candidate artifact must be a sibling filename, not a path.');
  }

  const artifactPath = resolve(dirname(resolvedManifestPath), manifest.artifact);
  const bytes = await readFile(artifactPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const integrity = `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`;
  if (sha256 !== manifest.sha256) throw new Error(`Candidate artifact SHA-256 mismatch: expected ${manifest.sha256}, received ${sha256}.`);
  if (bytes.length !== manifest.bytes) throw new Error(`Candidate artifact byte count mismatch: expected ${manifest.bytes}, received ${bytes.length}.`);
  if (integrity !== manifest.integrity) throw new Error(`Candidate artifact integrity mismatch: expected ${manifest.integrity}, received ${integrity}.`);

  return { manifest, manifestPath: resolvedManifestPath, artifactPath, sha256, integrity, bytes: bytes.length };
}

export async function installVerifiedCandidate(manifestPath) {
  const verified = await verifyCandidateArtifact(manifestPath);
  const installRoot = await mkdtemp(join(tmpdir(), 'hapa-overcard-candidate-install-'));
  try {
    const immutableArtifactPath = join(installRoot, verified.manifest.artifact);
    await copyFile(verified.artifactPath, immutableArtifactPath);
    const immutableBytes = await readFile(immutableArtifactPath);
    const immutableSha256 = createHash('sha256').update(immutableBytes).digest('hex');
    if (immutableSha256 !== verified.sha256 || immutableBytes.length !== verified.bytes) {
      throw new Error('Candidate artifact changed while it was being staged for installation.');
    }
    await run('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--no-save',
      '--omit=peer', '--legacy-peer-deps', '--prefix', installRoot, immutableArtifactPath,
    ]);
    const packageRoot = join(installRoot, 'node_modules', '@hapa', 'overcard');
    const installedPackage = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    if (installedPackage.name !== verified.manifest.package || installedPackage.version !== verified.manifest.version) {
      throw new Error(`Installed candidate identity mismatch: received ${installedPackage.name}@${installedPackage.version}.`);
    }
    const [installedRealPath, artifactSourceRoot] = await Promise.all([
      realpath(packageRoot),
      realpath(resolve(dirname(fileURLToPath(import.meta.url)), '..')),
    ]);
    if (installedRealPath === artifactSourceRoot) throw new Error('Candidate installation resolved to the mutable source checkout.');
    return {
      ...verified,
      installedArtifactPath: immutableArtifactPath,
      packageRoot,
      installedPackage: { name: installedPackage.name, version: installedPackage.version },
      close: () => rm(installRoot, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(installRoot, { recursive: true, force: true });
    throw error;
  }
}

export async function withConsumerCandidate(consumerRoot, candidatePackageRoot, operation) {
  const packageParent = resolve(consumerRoot, 'node_modules', '@hapa');
  const activePath = join(packageParent, 'overcard');
  const backupPath = join(packageParent, `.overcard-canary-backup-${process.pid}-${Date.now()}`);
  await mkdir(packageParent, { recursive: true });
  const hadActivePackage = await exists(activePath);
  if (hadActivePackage) await rename(activePath, backupPath);
  try {
    await cp(candidatePackageRoot, activePath, { recursive: true, dereference: true, errorOnExist: true, force: false });
    const installedPackage = JSON.parse(await readFile(join(activePath, 'package.json'), 'utf8'));
    if (installedPackage.name !== PACKAGE_NAME) throw new Error(`${consumerRoot} did not activate the installed Overcard candidate.`);
    return await operation();
  } finally {
    await rm(activePath, { recursive: true, force: true });
    if (hadActivePackage) await rename(backupPath, activePath);
  }
}

async function exists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error?.code === 'ENOENT') return false; throw error; }
}

function run(command, args) {
  return new Promise((resolveRun, reject) => {
    let stdout = ''; let stderr = '';
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolveRun() : reject(new Error(`${stdout}\n${stderr}`.trim() || `${command} exited ${code}`)));
  });
}
