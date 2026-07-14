import type { JSONValue } from './schema';

export interface LegacyMigrationSource {
  id: string;
  location: string;
  schema: string;
  value: JSONValue;
}

export interface MigrationTargetRecord {
  kind: string;
  id: string;
  value: JSONValue;
}

export interface LegacyMigrationAdapter {
  id: string;
  version: number;
  sourceSchemas: readonly string[];
  inspect(source: LegacyMigrationSource): { supported: boolean; reviewReason?: string };
  convert(source: LegacyMigrationSource): readonly MigrationTargetRecord[];
}

export interface MigrationReviewItem {
  sourceId: string;
  sourceLocation: string;
  adapterId: string | null;
  reason: string;
  targetKey?: string;
}

export interface MigrationPlannedWrite extends MigrationTargetRecord {
  key: string;
  sourceId: string;
  adapterId: string;
  idempotencyKey: string;
  checksum: string;
}

export interface MigrationPlan {
  schema: 'hapa.overcard-migration-plan.v1';
  migrationId: string;
  version: number;
  sourceChecksums: Record<string, string>;
  writes: MigrationPlannedWrite[];
  unchanged: string[];
  review: MigrationReviewItem[];
}

export interface PlanMigrationInput {
  migrationId: string;
  version: number;
  sources: readonly LegacyMigrationSource[];
  adapters: readonly LegacyMigrationAdapter[];
  existing?: Readonly<Record<string, MigrationTargetRecord>>;
  checksum(value: JSONValue): Promise<string>;
}

export async function planLegacyMigration(input: PlanMigrationInput): Promise<MigrationPlan> {
  const writes: MigrationPlannedWrite[] = [];
  const unchanged: string[] = [];
  const review: MigrationReviewItem[] = [];
  const sourceChecksums: Record<string, string> = {};
  const claimedTargets = new Map<string, string>();

  for (const source of [...input.sources].sort((a, b) => a.id.localeCompare(b.id))) {
    const sourceChecksum = await input.checksum(source.value);
    sourceChecksums[source.id] = sourceChecksum;
    const adapter = input.adapters.find((candidate) => candidate.sourceSchemas.includes(source.schema) && candidate.inspect(source).supported);
    if (!adapter) {
      review.push({ sourceId: source.id, sourceLocation: source.location, adapterId: null, reason: `unsupported_source_schema:${source.schema}` });
      continue;
    }
    const inspection = adapter.inspect(source);
    if (inspection.reviewReason) {
      review.push({ sourceId: source.id, sourceLocation: source.location, adapterId: adapter.id, reason: inspection.reviewReason });
      continue;
    }
    let converted: readonly MigrationTargetRecord[];
    try {
      converted = adapter.convert(source);
    } catch (error) {
      review.push({ sourceId: source.id, sourceLocation: source.location, adapterId: adapter.id, reason: `conversion_failed:${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    for (const target of converted) {
      const key = `${target.kind}:${target.id}`;
      const checksum = await input.checksum(target.value);
      const previousSource = claimedTargets.get(key);
      if (previousSource && previousSource !== source.id) {
        review.push({ sourceId: source.id, sourceLocation: source.location, adapterId: adapter.id, reason: `duplicate_target:${previousSource}`, targetKey: key });
        continue;
      }
      claimedTargets.set(key, source.id);
      const existing = input.existing?.[key];
      if (existing) {
        const existingChecksum = await input.checksum(existing.value);
        if (existingChecksum === checksum) unchanged.push(key);
        else review.push({ sourceId: source.id, sourceLocation: source.location, adapterId: adapter.id, reason: 'target_conflict', targetKey: key });
        continue;
      }
      writes.push({ ...structuredClone(target), key, sourceId: source.id, adapterId: adapter.id, checksum, idempotencyKey: `${input.migrationId}:v${input.version}:${adapter.id}:v${adapter.version}:${sourceChecksum}:${key}:${checksum}` });
    }
  }
  return {
    schema: 'hapa.overcard-migration-plan.v1', migrationId: input.migrationId, version: input.version,
    sourceChecksums, writes, unchanged: [...new Set(unchanged)].sort(), review,
  };
}
