import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

const LOCK_FILE = '.overcard-data-root.lock';
const DEFAULT_TIMEOUT_MS = 35_000;
const STALE_AFTER_MS = 30_000;

type LockRecord = {
  ownerId: string;
  pid: number;
  createdAt: string;
};

/**
 * Serializes short data-root mutations across independently launched Hapa apps.
 * The lock is never held for the lifetime of the host.
 */
export async function withOvercardDataRootLock<T>(dataRoot: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dataRoot, { recursive: true });
  const lockPath = join(dataRoot, LOCK_FILE);
  const ownerId = randomUUID();
  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  let handle: FileHandle | undefined;

  while (!handle) {
    try {
      handle = await open(lockPath, 'wx', 0o600);
      const record: LockRecord = { ownerId, pid: process.pid, createdAt: new Date().toISOString() };
      await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await removeStaleLock(lockPath);
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for the Overcard data-root lock at ${lockPath}.`);
      await delay(20);
    }
  }

  try {
    return await operation();
  } finally {
    await handle.close().catch(() => undefined);
    const current = await readLock(lockPath);
    if (current?.ownerId === ownerId) await rm(lockPath, { force: true });
  }
}

async function removeStaleLock(lockPath: string) {
  try {
    const record = await readLock(lockPath);
    if (record) {
      if (!isProcessAlive(record.pid)) await rm(lockPath, { force: true });
      return;
    }
    const details = await stat(lockPath);
    if (Date.now() - details.mtimeMs > STALE_AFTER_MS) await rm(lockPath, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function isProcessAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readLock(lockPath: string): Promise<LockRecord | null> {
  try {
    const value = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<LockRecord>;
    return typeof value.ownerId === 'string' ? value as LockRecord : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}
