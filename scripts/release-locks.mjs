import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const LOCK_NAME = 'overcard-release.lock.json';

export async function snapshotConsumerReleaseLocks(consumerRoots) {
  return Promise.all(consumerRoots.map(async (consumerRoot) => {
    const path = resolve(consumerRoot, LOCK_NAME);
    try { return { consumerRoot, path, existed: true, bytes: await readFile(path) }; }
    catch (error) {
      if (error?.code === 'ENOENT') return { consumerRoot, path, existed: false, bytes: null };
      throw error;
    }
  }));
}

export async function restoreConsumerReleaseLocks(snapshots) {
  const failures = [];
  for (const snapshot of snapshots) {
    try {
      if (!snapshot.existed) await rm(snapshot.path, { force: true });
      else await atomicWrite(snapshot.path, snapshot.bytes);
    } catch (error) {
      failures.push(`${snapshot.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length) throw new Error(`Failed to restore prior consumer release locks:\n${failures.join('\n')}`);
}

async function atomicWrite(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.restore-${process.pid}-${Date.now()}`;
  await writeFile(temporary, bytes);
  await rename(temporary, path);
}
