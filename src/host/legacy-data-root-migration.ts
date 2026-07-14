import { constants, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { chmod, copyFile, link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { defaultOvercardDataRoot, probeOvercardHost, readOvercardHostDiscovery, type OvercardHostDiscovery } from './supervisor';
import { FileOvercardRepository } from './repository';
import { withOvercardDataRootLock } from './data-root-lock';

export const LEGACY_OVERCARD_DATA_MIGRATION_RECEIPT_SCHEMA = 'hapa.overcard-legacy-data-root-migration-receipt.v1' as const;
const DURABLE_FILES = ['overcard-events.ndjson', 'overcard-snapshot.json'] as const;

export type LegacyOvercardDataMigrationStatus = 'migrated' | 'already-migrated' | 'source-missing' | 'target-in-use';

export interface LegacyOvercardDataMigrationOptions {
  legacyDataRoot: string;
  dataRoot?: string;
  clock?: () => string;
}

export interface LegacyOvercardDataMigrationResult {
  status: LegacyOvercardDataMigrationStatus;
  legacyDataRoot: string;
  dataRoot: string;
  receiptPath: string;
  copied: string[];
  preserved: string[];
  reason?: string;
}

type LegacyOvercardDataMigrationReceipt = {
  schema: typeof LEGACY_OVERCARD_DATA_MIGRATION_RECEIPT_SCHEMA;
  legacyDataRoot: string;
  dataRoot: string;
  completedAt: string;
  files: Array<{ name: string; sourcePath: string; targetPath: string; sha256: string }>;
};

/**
 * Copies a legacy app-private host log/snapshot into the canonical data root.
 * Source files are never changed, target files are never overwritten, and a
 * deterministic receipt makes subsequent launches idempotent.
 */
export async function migrateLegacyOvercardDataRoot(
  options: LegacyOvercardDataMigrationOptions,
): Promise<LegacyOvercardDataMigrationResult> {
  const legacyDataRoot = resolve(options.legacyDataRoot);
  const dataRoot = resolve(options.dataRoot ?? defaultOvercardDataRoot());
  const receiptPath = legacyOvercardDataMigrationReceiptPath(legacyDataRoot, dataRoot);

  if (legacyDataRoot === dataRoot) {
    return { status: 'already-migrated', legacyDataRoot, dataRoot, receiptPath, copied: [], preserved: [...DURABLE_FILES], reason: 'Legacy and canonical data roots are the same path.' };
  }

  return withOvercardDataRootLock(dataRoot, async () => {
    const prior = await readReceipt(receiptPath, legacyDataRoot, dataRoot);
    if (prior) {
      await validateCompletedMigration(prior);
      return {
        status: 'already-migrated', legacyDataRoot, dataRoot, receiptPath, copied: [],
        preserved: prior.files.map((file) => file.name), reason: 'A completed migration receipt already exists.',
      };
    }

    const sourceFiles = await existingDurableFiles(legacyDataRoot);
    if (sourceFiles.length === 0) {
      return { status: 'source-missing', legacyDataRoot, dataRoot, receiptPath, copied: [], preserved: [], reason: 'No legacy Overcard event log or snapshot was found.' };
    }

    const discovery = await readOvercardHostDiscovery(dataRoot);
    if (discovery && await isDiscoveryActive(discovery)) {
      return { status: 'target-in-use', legacyDataRoot, dataRoot, receiptPath, copied: [], preserved: sourceFiles, reason: 'The canonical Overcard host is already active; legacy data was left in place.' };
    }

    const sourceSet = new Set(sourceFiles);
    const targetFiles = await existingDurableFiles(dataRoot);
    for (const name of targetFiles) {
      if (!sourceSet.has(name) || await sha256File(join(dataRoot, name)) !== await sha256File(join(legacyDataRoot, name))) {
        return { status: 'target-in-use', legacyDataRoot, dataRoot, receiptPath, copied: [], preserved: sourceFiles, reason: `Canonical ${name} already contains different data; neither copy was changed.` };
      }
    }

    await validateRepositoryRoot(legacyDataRoot, sourceFiles, 'Legacy Overcard state');

    const copied: string[] = [];
    for (const name of sourceFiles) {
      if (targetFiles.includes(name)) continue;
      await copyFileWithoutOverwrite(join(legacyDataRoot, name), join(dataRoot, name));
      copied.push(name);
    }

    try {
      await validateRepositoryRoot(dataRoot, sourceFiles, 'Copied canonical Overcard state');
    } catch (error) {
      await Promise.all(copied.map((name) => rm(join(dataRoot, name), { force: true })));
      throw error;
    }

    const files = await Promise.all(sourceFiles.map(async (name) => ({
      name,
      sourcePath: join(legacyDataRoot, name),
      targetPath: join(dataRoot, name),
      sha256: await sha256File(join(legacyDataRoot, name)),
    })));
    for (const file of files) {
      if (file.sha256 !== await sha256File(file.targetPath)) throw new Error(`Legacy Overcard copy verification failed for ${file.name}.`);
    }
    const receipt: LegacyOvercardDataMigrationReceipt = {
      schema: LEGACY_OVERCARD_DATA_MIGRATION_RECEIPT_SCHEMA,
      legacyDataRoot,
      dataRoot,
      completedAt: (options.clock ?? (() => new Date().toISOString()))(),
      files,
    };
    await atomicJson(receiptPath, receipt);
    return {
      status: copied.length ? 'migrated' : 'already-migrated', legacyDataRoot, dataRoot, receiptPath,
      copied, preserved: sourceFiles, reason: copied.length ? 'Legacy durable state was copied and verified.' : 'Canonical durable state already matched the legacy files.',
    };
  });
}

export function legacyOvercardDataMigrationReceiptPath(legacyDataRoot: string, dataRoot = defaultOvercardDataRoot()) {
  const sourceId = createHash('sha256').update(resolve(legacyDataRoot)).digest('hex').slice(0, 24);
  return join(resolve(dataRoot), 'migration-receipts', `legacy-data-root-${sourceId}.json`);
}

async function existingDurableFiles(root: string) {
  const files: string[] = [];
  for (const name of DURABLE_FILES) {
    try {
      const details = await stat(join(root, name));
      if (!details.isFile()) throw new Error(`Expected ${join(root, name)} to be a regular file.`);
      files.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return files;
}

async function copyFileWithoutOverwrite(sourcePath: string, targetPath: string) {
  await mkdir(dirname(targetPath), { recursive: true });
  const temporary = `${targetPath}.${process.pid}.${Date.now()}.migration.tmp`;
  await copyFile(sourcePath, temporary, constants.COPYFILE_EXCL);
  try {
    await chmod(temporary, 0o600);
    await link(temporary, targetPath);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function readReceipt(path: string, legacyDataRoot: string, dataRoot: string) {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<LegacyOvercardDataMigrationReceipt>;
    if (value.schema !== LEGACY_OVERCARD_DATA_MIGRATION_RECEIPT_SCHEMA
      || value.legacyDataRoot !== legacyDataRoot
      || value.dataRoot !== dataRoot
      || !Array.isArray(value.files)
      || value.files.some((file) => !file || typeof file.name !== 'string' || typeof file.sourcePath !== 'string' || typeof file.targetPath !== 'string' || typeof file.sha256 !== 'string')) {
      throw new Error(`Invalid legacy Overcard migration receipt at ${path}.`);
    }
    return value as LegacyOvercardDataMigrationReceipt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function validateCompletedMigration(receipt: LegacyOvercardDataMigrationReceipt) {
  for (const file of receipt.files) {
    if (!DURABLE_FILES.includes(file.name as typeof DURABLE_FILES[number])
      || file.sourcePath !== join(receipt.legacyDataRoot, file.name)
      || file.targetPath !== join(receipt.dataRoot, file.name)) {
      throw new Error(`Legacy Overcard migration receipt contains an unexpected path for ${file.name}.`);
    }
    const sourceHash = await sha256File(file.sourcePath).catch((error) => {
      throw new Error(`Legacy Overcard migration source is missing or unreadable: ${file.sourcePath}`, { cause: error });
    });
    if (sourceHash !== file.sha256) throw new Error(`Legacy Overcard migration source changed after receipt: ${file.sourcePath}.`);
    const targetHash = await sha256File(file.targetPath).catch((error) => {
      throw new Error(`Canonical Overcard migration target is missing or unreadable: ${file.targetPath}`, { cause: error });
    });
    if (targetHash === file.sha256) continue;
    if (file.name === 'overcard-events.ndjson' && !await fileStartsWithReceipt(file.targetPath, file.sourcePath, file.sha256)) {
      throw new Error(`Canonical Overcard event log no longer contains the migrated source prefix: ${file.targetPath}.`);
    }
  }
  await validateRepositoryRoot(
    receipt.dataRoot,
    receipt.files.map((file) => file.name),
    'Canonical Overcard state after migration',
  );
}

async function validateRepositoryRoot(root: string, files: readonly string[], label: string) {
  const eventLogPath = join(root, 'overcard-events.ndjson');
  if (files.includes('overcard-events.ndjson')) {
    const events = await readFile(eventLogPath);
    if (events.length > 0 && events[events.length - 1] !== 0x0a) {
      throw new Error(`${label} has a truncated event log (missing final newline): ${eventLogPath}.`);
    }
  }
  try {
    await FileOvercardRepository.open({
      eventLogPath,
      snapshotPath: join(root, 'overcard-snapshot.json'),
    });
  } catch (error) {
    throw new Error(`${label} failed event-chain/snapshot integrity validation.`, { cause: error });
  }
}

async function fileStartsWithReceipt(targetPath: string, sourcePath: string, expectedHash: string) {
  const sourceBytes = (await stat(sourcePath)).size;
  if (sourceBytes === 0) return true;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(targetPath, { start: 0, end: sourceBytes - 1 })) hash.update(chunk);
  return hash.digest('hex') === expectedHash;
}

async function isDiscoveryActive(discovery: OvercardHostDiscovery) {
  if (isProcessAlive(discovery.pid)) return true;
  const probe = await probeOvercardHost(discovery.baseUrl, { packageVersion: discovery.packageVersion });
  return !['unavailable', 'wrong-service'].includes(probe.status);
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

async function sha256File(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}
