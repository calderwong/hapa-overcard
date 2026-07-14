import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OVERCARD_PACKAGE_VERSION } from '../dist/core/index.js';
import { FileOvercardRepository, OvercardHttpClient, startOvercardServer } from '../dist/host/index.js';

test('package metadata, exported version, and host capability envelope cannot drift', async (t) => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(OVERCARD_PACKAGE_VERSION, pkg.version);

  const directory = await mkdtemp(join(tmpdir(), 'hapa-overcard-version-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = await FileOvercardRepository.open({ eventLogPath: join(directory, 'events.ndjson'), snapshotPath: join(directory, 'snapshot.json') });
  const running = await startOvercardServer({ repository });
  t.after(() => running.close());
  assert.equal((await new OvercardHttpClient({ baseUrl: running.url }).health()).packageVersion, pkg.version);
});
