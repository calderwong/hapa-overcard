import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { planLegacyMigration, type LegacyMigrationAdapter, type LegacyMigrationSource, type MigrationPlan } from '../core/migration';
import type { JSONValue } from '../core/schema';
import { FileOvercardRepository } from './repository';

export interface FileMigrationSource {
  id: string;
  path: string;
  schema?: string;
  read?(raw: string): JSONValue;
}

export interface RunFileMigrationOptions {
  migrationId: string;
  version: number;
  sources: readonly FileMigrationSource[];
  adapters: readonly LegacyMigrationAdapter[];
  repository: FileOvercardRepository;
  evidenceDirectory: string;
  actor: string;
  clock?: () => string;
}

export interface MigrationReceipt {
  schema: 'hapa.overcard-migration-receipt.v1';
  migrationId: string;
  version: number;
  status: 'applied' | 'review_required' | 'no_change';
  startedAt: string;
  completedAt: string;
  backups: Array<{ sourceId: string; sourcePath: string; backupPath: string; checksum: string }>;
  plan: MigrationPlan;
  applied: Array<{ key: string; revision: number; eventId: string }>;
  rollback: { instructions: string[]; retainUntilReleaseAcceptance: true };
}

export async function runFileMigration(options: RunFileMigrationOptions): Promise<MigrationReceipt> {
  const clock = options.clock ?? (() => new Date().toISOString());
  const startedAt = clock();
  const runDirectory = join(options.evidenceDirectory, `${safe(options.migrationId)}-v${options.version}`);
  const backupDirectory = join(runDirectory, 'backups');
  const receiptPath = join(runDirectory, 'receipt.json');
  await mkdir(backupDirectory, { recursive: true });

  const prior = await readReceipt(receiptPath);
  if (prior) return prior;

  const sources: LegacyMigrationSource[] = [];
  const backups: MigrationReceipt['backups'] = [];
  for (const source of options.sources) {
    const raw = await readFile(source.path, 'utf8');
    const value = source.read ? source.read(raw) : JSON.parse(raw) as JSONValue;
    const checksum = sha256(raw);
    const backupPath = join(backupDirectory, `${safe(source.id)}-${checksum.slice(0, 12)}-${basename(source.path)}`);
    try { await stat(backupPath); } catch { await copyFile(source.path, backupPath); }
    backups.push({ sourceId: source.id, sourcePath: source.path, backupPath, checksum });
    sources.push({ id: source.id, location: source.path, schema: source.schema ?? detectSchema(value), value });
  }

  const snapshot = options.repository.snapshot();
  const existing = Object.fromEntries(Object.entries(snapshot.records).map(([key, record]) => [key, { kind: record.kind, id: record.id, value: record.value }]));
  const plan = await planLegacyMigration({ migrationId: options.migrationId, version: options.version, sources, adapters: options.adapters, existing, checksum: checksumJson });
  const applied: MigrationReceipt['applied'] = [];
  if (plan.review.length === 0) {
    for (const write of plan.writes) {
      const event = await options.repository.execute({
        type: 'state.upsert', idempotencyKey: write.idempotencyKey, expectedRevision: options.repository.revision,
        actor: options.actor, at: clock(), source: `migration:${options.migrationId}`,
        record: { kind: write.kind, id: write.id, value: write.value, summary: `Migrated from ${write.sourceId} with ${write.adapterId}` },
      });
      applied.push({ key: write.key, revision: event.revision, eventId: event.id });
    }
    if (plan.writes.length) await options.repository.compact();
  }
  const status = plan.review.length ? 'review_required' : applied.length ? 'applied' : 'no_change';
  const receipt: MigrationReceipt = {
    schema: 'hapa.overcard-migration-receipt.v1', migrationId: options.migrationId, version: options.version,
    status, startedAt, completedAt: clock(), backups, plan, applied,
    rollback: {
      instructions: [
        'Stop the consuming Hapa node before rollback.',
        `Restore each sourcePath from its checksum-named backup under ${backupDirectory}.`,
        'Restore the canonical host event log and snapshot from the pre-migration release backup; never delete individual append-only events.',
        'Restart on the previous package version and verify source checksums against this receipt.',
      ],
      retainUntilReleaseAcceptance: true,
    },
  };
  await atomicJson(receiptPath, receipt as unknown as JSONValue);
  return receipt;
}

async function readReceipt(path: string) {
  try { return JSON.parse(await readFile(path, 'utf8')) as MigrationReceipt; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

async function atomicJson(path: string, value: JSONValue) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}

function detectSchema(value: JSONValue) {
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.schema === 'string' ? value.schema : 'legacy.unknown';
}
function safe(value: string) { return value.replace(/[^a-zA-Z0-9._-]+/g, '-'); }
function sha256(value: string) { return createHash('sha256').update(value).digest('hex'); }
async function checksumJson(value: JSONValue) { return sha256(stable(value)); }
function stable(value: JSONValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key]!)}`).join(',')}}`;
}
