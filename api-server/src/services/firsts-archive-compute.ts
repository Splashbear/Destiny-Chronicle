/**
 * Compute one account's archive Guardian Firsts from the Firsts facts index.
 *
 * Reads ONLY that account's bucket (hash(CAST(membership_id AS VARCHAR)) % 256)
 * across all segments for the requested game, enforces manifest format/filter/
 * DuckDB version checks, and runs the exact site rules in firsts-rules.ts.
 */
import fs from 'fs';
import path from 'path';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { FIRSTS_FILTER_VERSION } from './firsts-activity-filters';
import {
  BUCKET_RULE,
  FIRSTS_BUCKETS,
  FIRSTS_FACTS_FORMAT_VERSION,
  duckdbVersion,
  readManifest,
  type FactsManifest,
} from './firsts-facts-index';
import {
  FIRSTS_SUMMARY_VERSION,
  computeArchiveFirstsFromRows,
  platformNameFromMembershipType,
  summaryKey,
  type ArchiveFirstsSummary,
  type FactsIndexRow,
  type FirstsGame,
} from './firsts-rules';

export interface ComputeAccountArchiveFirstsOptions {
  indexDir: string;
  game: FirstsGame;
  membershipType: number;
  membershipId: string;
  /**
   * Active (non-deleted) character IDs for this account. Required and non-empty:
   * deleted characters must never count, so the compute refuses to run without them.
   */
  activeCharacterIds: readonly string[] | ReadonlySet<string>;
  /** DuckDB threads (default 2). */
  threads?: number;
  /** DuckDB memory_limit (default '512MB'). */
  memoryLimit?: string;
}

export interface ComputeAccountArchiveFirstsResult {
  summary: ArchiveFirstsSummary;
  meta: {
    bucket: number;
    segmentsChecked: number;
    bucketFilesRead: number;
    rawRowsRead: number;
    computeMs: number;
  };
}

const sqlStr = (s: string) => "'" + s.replace(/'/g, "''") + "'";
const fwd = (p: string) => p.replace(/\\/g, '/');

async function openReadDb(threads: number, memoryLimit: string): Promise<{ conn: DuckDBConnection; close: () => void }> {
  const inst = await DuckDBInstance.create(':memory:', {
    threads: String(Math.max(1, threads)),
    memory_limit: memoryLimit,
    preserve_insertion_order: 'false',
  });
  const conn = await inst.connect();
  // Always force UTC so session/machine TZ can never shift stored UTC timestamps.
  await conn.run("SET TimeZone='UTC'");
  return {
    conn,
    close: () => {
      try { conn.closeSync(); } catch { /* ignore */ }
      try { inst.closeSync(); } catch { /* ignore */ }
    },
  };
}

function validateManifestForRead(manifest: FactsManifest | null, version: string): FactsManifest {
  if (!manifest) {
    throw new Error('Firsts facts index manifest.json is missing or unreadable');
  }
  if (manifest.formatVersion !== FIRSTS_FACTS_FORMAT_VERSION) {
    throw new Error(
      'Unsupported Firsts facts index formatVersion ' + manifest.formatVersion + ' (expected ' + FIRSTS_FACTS_FORMAT_VERSION + ')'
    );
  }
  if (manifest.filterVersion !== FIRSTS_FILTER_VERSION) {
    throw new Error(
      'Unsupported Firsts facts index filterVersion ' + manifest.filterVersion + ' (expected ' + FIRSTS_FILTER_VERSION + ')'
    );
  }
  if (manifest.bucketRule !== BUCKET_RULE || manifest.buckets !== FIRSTS_BUCKETS) {
    throw new Error('Firsts facts index bucket rule does not match expected rule');
  }
  if (manifest.segments.length > 0 && manifest.duckdbVersion !== version) {
    throw new Error(
      'Firsts facts index was built with DuckDB ' + (manifest.duckdbVersion || 'unknown') + ' but runtime is ' + version
    );
  }
  return manifest;
}

export async function computeAccountArchiveFirsts(
  opts: ComputeAccountArchiveFirstsOptions
): Promise<ComputeAccountArchiveFirstsResult> {
  const started = Date.now();
  const membershipId = String(opts.membershipId).trim();
  const activeCharacterIds = requireActiveCharacterIds(opts.activeCharacterIds);
  if (!/^\d+$/.test(membershipId)) {
    throw new Error('Invalid membershipId: ' + opts.membershipId);
  }
  const membershipType = Number(opts.membershipType);
  if (!Number.isInteger(membershipType) || membershipType < 0) {
    throw new Error('Invalid membershipType: ' + opts.membershipType);
  }

  const db = await openReadDb(opts.threads ?? 2, opts.memoryLimit ?? '512MB');
  try {
    const version = await duckdbVersion(db.conn);
    const manifest = validateManifestForRead(readManifest(opts.indexDir), version);

    // Compute bucket using DuckDB's own hash() to stay locked to the index bucket rule.
    const bRes = await db.conn.runAndReadAll(
      'SELECT CAST(hash(CAST(' + sqlStr(membershipId) + ' AS VARCHAR)) % ' + FIRSTS_BUCKETS + ' AS INTEGER)'
    );
    const bucket = Number(bRes.getRows()[0][0]);

    const gameSegments = manifest.segments.filter((s) => s.game === opts.game);
    const bucketFiles: string[] = [];
    for (const seg of gameSegments) {
      const p = path.join(opts.indexDir, opts.game, 'seg=' + seg.root, 'b=' + bucket, 'data_0.parquet');
      if (fs.existsSync(p)) bucketFiles.push(p);
    }

    const rows: FactsIndexRow[] = [];
    if (bucketFiles.length > 0) {
      const fileList = bucketFiles.map((f) => sqlStr(fwd(f))).join(', ');
      // Match the account's membershipType, plus membership_type = 0/NULL (untyped archive rows),
      // matching ActivityDbService's platform filter.
      const typeClause =
        membershipType > 0
          ? ' AND (membership_type = ' + membershipType + ' OR membership_type = 0 OR membership_type IS NULL)'
          : '';
      const sql =
        'SELECT game, CAST(instance_id AS VARCHAR) AS instance_id, ' +
        "strftime(period, '%Y-%m-%dT%H:%M:%S.000Z') AS period, " +
        'CAST(activity_hash AS VARCHAR) AS activity_hash, ' +
        'CAST(director_activity_hash AS VARCHAR) AS director_activity_hash, ' +
        'CAST(mode AS INTEGER) AS mode, ' +
        'CAST(membership_id AS VARCHAR) AS membership_id, ' +
        'CAST(membership_type AS INTEGER) AS membership_type, ' +
        'CAST(character_id AS VARCHAR) AS character_id, ' +
        'completed, deaths, duration_seconds, roster_size, team_deaths, deaths_missing ' +
        'FROM read_parquet([' + fileList + ']) ' +
        'WHERE membership_id = ' + sqlStr(membershipId) + typeClause;
      const q = await db.conn.runAndReadAll(sql);
      for (const r of q.getRows()) {
        rows.push({
          game: opts.game,
          instanceId: String(r[1] ?? ''),
          period: String(r[2] ?? ''),
          activityHash: String(r[3] ?? ''),
          directorActivityHash: r[4] == null ? null : String(r[4]),
          mode: Number(r[5] ?? 0),
          membershipId: String(r[6] ?? membershipId),
          membershipType: r[7] == null ? 0 : Number(r[7]),
          characterId: r[8] == null ? '' : String(r[8]),
          completed: r[9] == null ? null : Boolean(r[9]),
          deaths: r[10] == null ? null : Number(r[10]),
          durationSeconds: r[11] == null ? null : Number(r[11]),
          rosterSize: Number(r[12] ?? 0),
          teamDeaths: Number(r[13] ?? 0),
          deathsMissing: Number(r[14] ?? 0),
        });
      }
    }

    const activeList = activeCharacterIds;

    const computed = computeArchiveFirstsFromRows(rows, {
      game: opts.game,
      membershipType,
      membershipId,
      activeCharacterIds: activeList,
    });

    const summary: ArchiveFirstsSummary = {
      summaryVersion: FIRSTS_SUMMARY_VERSION,
      key: summaryKey(opts.game, membershipType, membershipId),
      game: opts.game,
      membershipType,
      platform: platformNameFromMembershipType(membershipType),
      membershipId,
      computedAt: new Date().toISOString(),
      indexFormatVersion: manifest.formatVersion,
      indexFilterVersion: manifest.filterVersion,
      duckdbVersion: version,
      activeCharacterIds: activeList,
      archiveWatermark: computed.archiveWatermark,
      archiveRowCount: computed.archiveRowCount,
      archiveInstanceCount: computed.archiveInstanceCount,
      firstCompletions: computed.firstCompletions,
      dungeonSoloFirsts: computed.dungeonSoloFirsts,
      flawlessRaidClears: computed.flawlessRaidClears,
      excludedCategories: ['first-ever', 'story'],
    };

    return {
      summary,
      meta: {
        bucket,
        segmentsChecked: gameSegments.length,
        bucketFilesRead: bucketFiles.length,
        rawRowsRead: rows.length,
        computeMs: Date.now() - started,
      },
    };
  } finally {
    db.close();
  }
}

/** Active character IDs are mandatory: refuse to compute rather than count deleted characters. */
export function requireActiveCharacterIds(
  ids: readonly string[] | ReadonlySet<string> | null | undefined
): string[] {
  const list = ids ? [...ids].map((x) => String(x).trim()).filter((x) => x !== '') : [];
  if (list.length === 0) {
    throw new Error('activeCharacterIds is required (non-empty) so deleted characters are never counted');
  }
  return [...new Set(list)];
}
