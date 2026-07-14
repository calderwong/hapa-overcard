import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

test('a third Hapa node adopts a promoted checksum-pinned package without copied behavior', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hapa-overcard-scaffold-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), '{"name":"third-hapa-node","dependencies":{}}\n');
  const release = join(root, 'release'); await mkdir(release);
  const artifact = Buffer.from('immutable-overcard-test-artifact'); await writeFile(join(release, 'overcard.tgz'), artifact);
  const sha256 = createHash('sha256').update(artifact).digest('hex');
  await writeFile(join(release, 'manifest.json'), `${JSON.stringify({ schema: 'hapa.overcard-release.v1', package: '@hapa/overcard', version: '0.1.1', status: 'promoted', artifact: 'overcard.tgz', sha256, integrity: `sha256-${Buffer.from(sha256, 'hex').toString('base64')}` })}\n`);
  const result = await run(process.execPath, [resolve('bin/hapa-overcard.mjs'), 'scaffold', '--node-root', root, '--node-id', 'third-hapa-node', '--release-manifest', join(release, 'manifest.json')]);
  assert.equal(result.code, 0, result.stderr);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); assert.equal(pkg.dependencies['@hapa/overcard'], '0.1.1');
  const lock = JSON.parse(await readFile(join(root, 'overcard-release.lock.json'), 'utf8')); assert.equal(lock.sha256, sha256); assert.equal(lock.packaging.sourceLinksAllowed, false);
  const adapter = await readFile(join(root, 'src/overcard/canonicalAdapter.ts'), 'utf8'); assert.match(adapter, /OvercardSyncAdapter/); assert.doesNotMatch(adapter, /createPlacementLedger|applyCollectionCommand|ResponsibilityBinding/);
  await assert.rejects(writeFile(join(root, 'src/overcard/canonicalAdapter.ts'), 'overwrite', { flag: 'wx' }));
});

function run(command, args) { return new Promise((resolveResult) => { let stdout = ''; let stderr = ''; const child = spawn(command, args, { cwd: resolve('.') }); child.stdout.on('data', (d) => stdout += d); child.stderr.on('data', (d) => stderr += d); child.on('close', (code) => resolveResult({ code, stdout, stderr })); }); }
