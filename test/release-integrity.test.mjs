import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { installVerifiedCandidate, verifyCandidateArtifact, withConsumerCandidate } from '../scripts/candidate-artifact.mjs';
import { verifyConsumerLocks } from '../scripts/canary.mjs';
import { restoreConsumerReleaseLocks, snapshotConsumerReleaseLocks } from '../scripts/release-locks.mjs';

const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('candidate canary verifies and npm-installs the exact packed artifact before activating it in a consumer', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'overcard-release-integrity-'));
  const releaseDirectory = join(temporary, 'release');
  const consumerRoot = join(temporary, 'consumer');
  await Promise.all([mkdir(releaseDirectory, { recursive: true }), mkdir(join(consumerRoot, 'node_modules', '@hapa'), { recursive: true })]);
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const { stdout } = await execute('npm', ['pack', '--json', '--pack-destination', releaseDirectory], { cwd: root, maxBuffer: 4_000_000 });
  const packed = JSON.parse(stdout)[0];
  const artifactPath = join(releaseDirectory, packed.filename);
  const bytes = await readFile(artifactPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifestPath = join(releaseDirectory, 'manifest.json');
  await writeFile(manifestPath, `${JSON.stringify({
    schema: 'hapa.overcard-release.v1', package: '@hapa/overcard', version: '0.1.1', status: 'candidate',
    artifact: packed.filename, bytes: bytes.length, sha256,
    integrity: `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`,
  })}\n`);

  const verified = await verifyCandidateArtifact(manifestPath);
  assert.equal(verified.sha256, sha256);
  const installed = await installVerifiedCandidate(manifestPath);
  t.after(() => installed.close());
  assert.deepEqual(installed.installedPackage, { name: '@hapa/overcard', version: '0.1.1' });

  const mutableSource = join(temporary, 'mutable-source');
  await mkdir(mutableSource);
  await writeFile(join(mutableSource, 'sentinel'), 'prior-source-link');
  await symlink(mutableSource, join(consumerRoot, 'node_modules', '@hapa', 'overcard'), 'dir');
  await withConsumerCandidate(consumerRoot, installed.packageRoot, async () => {
    const candidatePackage = JSON.parse(await readFile(join(consumerRoot, 'node_modules', '@hapa', 'overcard', 'package.json'), 'utf8'));
    assert.equal(candidatePackage.version, '0.1.1');
    await assert.rejects(readFile(join(consumerRoot, 'node_modules', '@hapa', 'overcard', 'sentinel')), /ENOENT/);
  });
  assert.equal(await readFile(join(consumerRoot, 'node_modules', '@hapa', 'overcard', 'sentinel'), 'utf8'), 'prior-source-link');

  const invalidManifest = { ...JSON.parse(await readFile(manifestPath, 'utf8')), sha256: '0'.repeat(64) };
  await writeFile(manifestPath, `${JSON.stringify(invalidManifest)}\n`);
  await assert.rejects(verifyCandidateArtifact(manifestPath), /SHA-256 mismatch/);
});

test('rejected release restoration preserves exact prior locks and removes newly-created locks', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'overcard-release-locks-'));
  const first = join(temporary, 'first');
  const second = join(temporary, 'second');
  await Promise.all([mkdir(first), mkdir(second)]);
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const original = Buffer.from('{"prior":true}\n');
  await writeFile(join(first, 'overcard-release.lock.json'), original);
  const snapshots = await snapshotConsumerReleaseLocks([first, second]);
  await Promise.all([
    writeFile(join(first, 'overcard-release.lock.json'), '{"candidate":true}\n'),
    writeFile(join(second, 'overcard-release.lock.json'), '{"candidate":true}\n'),
  ]);
  await restoreConsumerReleaseLocks(snapshots);

  assert.deepEqual(await readFile(join(first, 'overcard-release.lock.json')), original);
  await assert.rejects(readFile(join(second, 'overcard-release.lock.json')), /ENOENT/);
});

test('consumer release and package locks must resolve the same immutable candidate version', async (t) => {
  const consumerRoot = await mkdtemp(join(tmpdir(), 'overcard-consumer-lock-gate-'));
  t.after(() => rm(consumerRoot, { recursive: true, force: true }));
  const manifest = {
    package: '@hapa/overcard', version: '0.1.1', sha256: 'a'.repeat(64),
    integrity: `sha256-${Buffer.from('a'.repeat(64), 'hex').toString('base64')}`,
  };
  await writeFile(join(consumerRoot, 'overcard-release.lock.json'), `${JSON.stringify({
    ...manifest, packaging: { specifier: manifest.version, sourceLinksAllowed: false },
  })}\n`);
  const packageLock = {
    packages: {
      'node_modules/@hapa/overcard': { resolved: '../hapa-overcard', link: true },
      '../hapa-overcard': { name: '@hapa/overcard', version: '0.1.1' },
    },
  };
  await writeFile(join(consumerRoot, 'package-lock.json'), `${JSON.stringify(packageLock)}\n`);
  await assert.doesNotReject(verifyConsumerLocks(manifest, [consumerRoot]));

  packageLock.packages['../hapa-overcard'].version = '0.1.0';
  await writeFile(join(consumerRoot, 'package-lock.json'), `${JSON.stringify(packageLock)}\n`);
  await assert.rejects(verifyConsumerLocks(manifest, [consumerRoot]), /package-lock resolves.*0\.1\.0.*0\.1\.1/);
});
