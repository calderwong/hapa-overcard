import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

const packageRoot = new URL('../', import.meta.url);

function run(command, args, cwd, env = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

test('portable bundles do not pull React or Electron into core', async () => {
  const core = await readFile(new URL('../dist/core/index.js', import.meta.url), 'utf8');
  const host = await readFile(new URL('../dist/host/index.js', import.meta.url), 'utf8');
  const hostClient = await readFile(new URL('../dist/host/client.js', import.meta.url), 'utf8');
  const react = await readFile(new URL('../dist/react/index.js', import.meta.url), 'utf8');
  const electron = await readFile(new URL('../dist/electron/index.js', import.meta.url), 'utf8');

  assert.doesNotMatch(core, /from ['"]react|require\(['"]react/);
  assert.doesNotMatch(core, /from ['"]electron|require\(['"]electron/);
  assert.doesNotMatch(host, /from ['"]react|from ['"]electron/);
  assert.doesNotMatch(hostClient, /from ['"](?:node:|crypto|fs|http|electron)|import ['"](?:node:|crypto|fs|http|electron)/);
  assert.match(react, /from ['"]react/);
  assert.doesNotMatch(react, /from ['"](?:node:|crypto|fs|http|electron)|import ['"](?:node:|crypto|fs|http|electron)/);
  assert.doesNotMatch(electron, /from ['"]electron|require\(['"]electron/);
});

test('packed tarball resolves every public ESM and CommonJS subpath', async (t) => {
  const packageRootPath = packageRoot.pathname;
  const temp = await mkdtemp(join(tmpdir(), 'hapa-overcard-package-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await writeFile(join(temp, 'package.json'), JSON.stringify({ name: 'overcard-package-resolution-test', private: true, type: 'module' }));

  const packOutput = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], packageRootPath));
  assert.equal(packOutput.length, 1);
  const packedFiles = packOutput[0].files.map((entry) => entry.path);
  assert.ok(packedFiles.every((path) => !path.startsWith('src/') && !path.startsWith('test/')));
  assert.ok(packedFiles.includes('dist/core/index.js'));
  assert.ok(packedFiles.includes('dist/core/index.cjs'));
  assert.ok(packedFiles.includes('dist/core/index.d.ts'));
  assert.ok(packedFiles.includes('dist/styles/overcard.css'));

  const tarball = join(temp, packOutput[0].filename);
  const reactPackOutput = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], join(packageRootPath, 'node_modules/react')));
  const reactTarball = join(temp, reactPackOutput[0].filename);
  const reactDomPackOutput = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], join(packageRootPath, 'node_modules/react-dom')));
  const reactDomTarball = join(temp, reactDomPackOutput[0].filename);
  run('npm', ['install', '--ignore-scripts', tarball, reactTarball, reactDomTarball], temp);

  const esm = [
    "import * as root from '@hapa/overcard';",
    "import * as core from '@hapa/overcard/core';",
    "import * as react from '@hapa/overcard/react';",
    "import * as electron from '@hapa/overcard/electron';",
    "import * as host from '@hapa/overcard/host';",
    "import * as hostClient from '@hapa/overcard/host/client';",
    "import * as testing from '@hapa/overcard/testing';",
    "if (!root.SCHEMAS || !core.SCHEMAS || !react.OvercardProvider || !electron.OVERCARD_IPC_CHANNELS || !host.OVERCARD_HOST_PROTOCOL || !hostClient.OvercardHttpClient || !testing.createTestEntity) process.exit(2);",
    "if (!import.meta.resolve('@hapa/overcard/styles.css').endsWith('/dist/styles/overcard.css')) process.exit(3);",
  ].join('\n');
  run(process.execPath, ['--input-type=module', '--eval', esm], temp);

  const cjs = [
    "const root = require('@hapa/overcard');",
    "const core = require('@hapa/overcard/core');",
    "const react = require('@hapa/overcard/react');",
    "const electron = require('@hapa/overcard/electron');",
    "const host = require('@hapa/overcard/host');",
    "const hostClient = require('@hapa/overcard/host/client');",
    "const testing = require('@hapa/overcard/testing');",
    "if (!root.SCHEMAS || !core.SCHEMAS || !react.OvercardProvider || !electron.OVERCARD_IPC_CHANNELS || !host.OVERCARD_HOST_PROTOCOL || !hostClient.OvercardHttpClient || !testing.createTestEntity) process.exit(2);",
    "if (!require.resolve('@hapa/overcard/styles.css').endsWith('/dist/styles/overcard.css')) process.exit(3);",
  ].join('\n');
  run(process.execPath, ['--eval', cjs], temp);

  const canonical = JSON.parse(await readFile(new URL('./fixtures/canonical-contract-fixtures.json', import.meta.url), 'utf8'));
  const migration = JSON.parse(await readFile(new URL('./fixtures/migration-fixtures.json', import.meta.url), 'utf8'));
  await writeFile(join(temp, 'fixtures.json'), JSON.stringify({ ...canonical, ...migration }));
  const esmConformance = [
    "import {readFile} from 'node:fs/promises'; import {mkdtemp} from 'node:fs/promises'; import {tmpdir} from 'node:os'; import {join} from 'node:path';",
    "import {runCanonicalConformance} from '@hapa/overcard/testing'; import {FileOvercardRepository} from '@hapa/overcard/host'; import {OVERCARD_IPC_CHANNELS,assertAllowedOvercardChannel} from '@hapa/overcard/electron';",
    "const fixtures=JSON.parse(await readFile('fixtures.json','utf8')); const report=runCanonicalConformance(fixtures); if(!report.passed) throw new Error(JSON.stringify(report.checks));",
    "for(const channel of Object.values(OVERCARD_IPC_CHANNELS)) assertAllowedOvercardChannel(channel);",
    "const dir=await mkdtemp(join(tmpdir(),'packed-overcard-')); const repo=await FileOvercardRepository.open({eventLogPath:join(dir,'events.ndjson'),snapshotPath:join(dir,'snapshot.json')});",
    "const command={type:'state.upsert',idempotencyKey:'packed-idempotent',expectedRevision:0,actor:'consumer',at:'2026-07-10T00:00:00.000Z',record:{kind:'formation',id:'red',value:fixtures.formation}}; const first=await repo.execute(command); const duplicate=await repo.execute(command); if(first.id!==duplicate.id||repo.revision!==1) throw new Error('idempotency failed'); await repo.compact(); const rebuilt=await FileOvercardRepository.open({eventLogPath:join(dir,'events.ndjson'),snapshotPath:join(dir,'snapshot.json')}); if(rebuilt.revision!==1||rebuilt.lastHash!==repo.lastHash) throw new Error('rebuild failed');",
    "console.log(JSON.stringify(report));",
  ].join('\n');
  const esmReport = JSON.parse(run(process.execPath, ['--input-type=module', '--eval', esmConformance], temp).trim());
  const cjsConformance = [
    "const fs=require('node:fs'); const {runCanonicalConformance}=require('@hapa/overcard/testing'); const core=require('@hapa/overcard/core');",
    "const fixtures=JSON.parse(fs.readFileSync('fixtures.json','utf8')); const report=runCanonicalConformance(fixtures); if(!report.passed) throw new Error(JSON.stringify(report.checks)); if(core.validateCanonical('hapa.entity-ref.v999',fixtures.entities.red).ok) throw new Error('unsupported major accepted'); console.log(JSON.stringify(report));",
  ].join('\n');
  const cjsReport = JSON.parse(run(process.execPath, ['--eval', cjsConformance], temp).trim());
  assert.deepEqual(cjsReport, esmReport);
});
