import { loadD2ActivityDefs } from './firsts-manifest';
/**
 * Server-side Guardian Firsts Bungie post-archive fill.
 *
 * 1. Determines archive coverage per segment (from the index segments, NOT an account's last row).
 * 2. Fetches active (non-deleted) character IDs from the Bungie profile (required so deleted
 *    characters never count).
 * 3. Pulls only raid/dungeon activity history above the segment coverage cutoff (mode=4 for D1;
 *    mode=4 and mode=82 for D2), retrying transient Bungie 5xx/429 and network drops with backoff.
 * 4. Fetches PGCRs ONLY where needed for flawless/solo/fireteam verification, reusing the local
 *    PGCR facts cache and ArchiveService before calling Bungie, and pacing Bungie PGCR calls to
 *    avoid 429 throttling.
 * 5. Merges archive bucket rows + Bungie-filled rows and computes the full summary with the exact
 *    site rules in firsts-rules.ts.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { ArchiveService } from './archive.service';
import { unwrapPgcrBody } from './bungie-api.service';
import { BungieLite, bungieKey } from './post-archive';
import {
  readAccountArchiveRows,
  readGameSegmentCoverage,
  requireActiveCharacterIds,
  type SegmentCoverage,
} from './firsts-archive-compute';
import { D1_FAMILY_MAP, D2_ACTIVITY_FAMILY_MAP } from './firsts-activity-defs';
import {
  FIRSTS_SUMMARY_VERSION,
  computeArchiveFirstsFromRows,
  getActivityName,
  getD2ActivityType,
  isHistoryActivityClear,
  isLocusOfWailingGrief,
  platformNameFromMembershipType,
  summaryKey,
  type ArchiveFirstsSummary,
  type FactsIndexRow,
  type FirstsGame,
} from './firsts-rules';

export interface FirstsFillCoverage {
  segmentCount: number;
  segmentMaxInstanceId: string;
  segmentMaxPeriod: string | null;
  bungieHistoryRows: number;
  bungieCandidateClears: number;
  pgcrsNeeded: number;
  pgcrsFromCache: number;
  pgcrsFromArchive: number;
  pgcrsFromBungie: number;
  pgcrsFailed: number;
  /** True when the post-archive history could not be fully read (no Bungie client, privacy/not-found, page cap). */
  historyIncomplete: boolean;
  incomplete: boolean;
}

export interface FullFirstsSummary extends ArchiveFirstsSummary {
  /** 'archive+bungie' when both contributed, 'bungie-only' when absent from archive, 'archive-only' when no fill needed. */
  source: 'archive-only' | 'archive+bungie' | 'bungie-only';
  fill: FirstsFillCoverage;
}

export interface FirstsPgcrFacts {
  /** Authoritative UTC ISO period from PGCR, if present. */
  p: string;
  /** Distinct non-empty roster membership count. */
  r: number;
  /** Sum of roster deaths (missing counted as 0, matching site soloFromPgcr/flawlessFromPgcr). */
  td: number;
  /** Count of distinct roster members with missing deaths. */
  dm: number;
}

/** Shared crash-safe disk cache for PGCR roster facts so shared games are fetched once. */
export class FirstsPgcrFactsStore {
  constructor(readonly rootDir: string) {}

  file(game: FirstsGame, instanceId: string): string {
    const shard = String(Math.floor(Number(instanceId) / 1_000_000));
    return path.join(this.rootDir, game, shard, instanceId + '.json.gz');
  }

  get(game: FirstsGame, instanceId: string): FirstsPgcrFacts | null {
    try {
      const raw = zlib.gunzipSync(fs.readFileSync(this.file(game, instanceId))).toString('utf8');
      const parsed = JSON.parse(raw) as FirstsPgcrFacts;
      if (parsed && typeof parsed.r === 'number' && typeof parsed.td === 'number') {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  put(game: FirstsGame, instanceId: string, facts: FirstsPgcrFacts): void {
    const f = this.file(game, instanceId);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
    fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(facts)));
    fs.renameSync(tmp, f);
  }
}

export interface FirstsFillProgress {
  stage: 'archive' | 'profile' | 'bungie_history' | 'bungie_pgcrs' | 'compute';
  pgcrsDone?: number;
  pgcrsTotal?: number;
  bungieGames?: number;
  updatedAt: string;
}

export interface ComputeFullFirstsOptions {
  indexDir: string;
  game: FirstsGame;
  membershipType: number;
  membershipId: string;
  /** Optional explicit active character IDs (skips Bungie profile lookup when provided). */
  activeCharacterIds?: readonly string[];
  /** Optional shared PGCR facts cache store. */
  pgcrFactsStore?: FirstsPgcrFactsStore | null;
  /** Optional ArchiveService to reuse server PGCR archive before calling Bungie. */
  archiveService?: ArchiveService | null;
  /** Optional Bungie client override (used in tests). */
  bungieClient?: Pick<BungieLite, 'get'>;
  /** Optional Bungie API key (defaults to BUNGIE_API_KEY / BUNGIE_API_KEY_FILE). */
  bungieApiKey?: string;
  /** DuckDB threads (default 2). */
  threads?: number;
  /** DuckDB memory_limit (default '512MB'). */
  memoryLimit?: string;
  /** Max concurrent Bungie PGCR fetches (default 2). */
  pgcrConcurrency?: number;
  /** Delay between Bungie PGCR requests per worker in ms (default 100). */
  pgcrDelayMs?: number;
  /** Optional progress callback. */
  onProgress?: (p: FirstsFillProgress) => void;
}

const isoUtc = (p: string): string => {
  const ms = Date.parse(p);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Extract compact roster facts from a raw Bungie PGCR or ArchiveService LeanActivity. */
export function extractPgcrFacts(raw: unknown, game: FirstsGame): FirstsPgcrFacts | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = unwrapPgcrBody(raw, game) || (raw as Record<string, unknown>);
  const entries: unknown[] = Array.isArray((body as any).entries) ? (body as any).entries : [];
  if (entries.length > 0) {
    const byMember = new Map<string, { deaths: number; hasDeaths: boolean }>();
    for (const entry of entries) {
      const e = entry as any;
      const mid = String(e?.player?.destinyUserInfo?.membershipId ?? '').trim();
      if (!mid || mid === '0') continue;
      const d = e?.values?.deaths?.basic?.value;
      const has = typeof d === 'number' && Number.isFinite(d);
      const cur = byMember.get(mid) || { deaths: 0, hasDeaths: false };
      if (has) {
        cur.deaths += d;
        cur.hasDeaths = true;
      }
      byMember.set(mid, cur);
    }
    if (byMember.size > 0) {
      let td = 0;
      let dm = 0;
      for (const v of byMember.values()) {
        if (v.hasDeaths) td += v.deaths;
        else dm++;
      }
      const period = (body as any).period || (body as any).activityDetails?.period || '';
      return { p: period ? isoUtc(String(period)) : '', r: byMember.size, td, dm };
    }
  }

  // Fallback for pruned / archive LeanActivity shapes with players: [{ id, deaths }]
  const players: unknown[] = Array.isArray((body as any).players) ? (body as any).players : [];
  if (players.length > 0) {
    const byMember = new Map<string, { deaths: number; hasDeaths: boolean }>();
    for (const pl of players) {
      const p = pl as any;
      const mid = String(p?.id ?? p?.membershipId ?? '').trim();
      if (!mid || mid === '0') continue;
      const d = p?.deaths;
      const has = typeof d === 'number' && Number.isFinite(d);
      const cur = byMember.get(mid) || { deaths: 0, hasDeaths: false };
      if (has) {
        cur.deaths += d;
        cur.hasDeaths = true;
      }
      byMember.set(mid, cur);
    }
    if (byMember.size > 0) {
      let td = 0;
      let dm = 0;
      for (const v of byMember.values()) {
        if (v.hasDeaths) td += v.deaths;
        else dm++;
      }
      const period = (body as any).period || '';
      return { p: period ? isoUtc(String(period)) : '', r: byMember.size, td, dm };
    }
  }
  return null;
}

const activeCharCache = new Map<string, { ids: string[]; at: number }>();
const ACTIVE_CHAR_TTL_MS = 3600_000;

/**
 * Fetch current (non-deleted) character IDs from Bungie's profile endpoint.
 * - D1: /d1/Platform/Destiny/{membershipType}/Account/{membershipId}/
 * - D2: /Platform/Destiny2/{membershipType}/Profile/{membershipId}/?components=200
 */
export async function fetchActiveCharacterIdsFromBungie(
  b: Pick<BungieLite, 'get'>,
  game: FirstsGame,
  membershipType: number,
  membershipId: string
): Promise<string[]> {
  const key = game + '|' + membershipType + '|' + membershipId;
  const cached = activeCharCache.get(key);
  if (cached && Date.now() - cached.at < ACTIVE_CHAR_TTL_MS) {
    return cached.ids;
  }

  let ids: string[] = [];
  if (game === 'D1') {
    const url =
      'https://www.bungie.net/d1/Platform/Destiny/' +
      membershipType +
      '/Account/' +
      encodeURIComponent(membershipId) +
      '/';
    const resp = await b.get(url);
    const chars: any[] = resp?.data?.characters || resp?.characters || [];
    ids = chars
      .map((c) => String(c?.characterBase?.characterId ?? c?.characterId ?? '').trim())
      .filter((id) => /^\d+$/.test(id));
  } else {
    const url =
      '/Destiny2/' +
      membershipType +
      '/Profile/' +
      encodeURIComponent(membershipId) +
      '/?components=200';
    const resp = await b.get(url);
    const data = resp?.characters?.data;
    if (data && typeof data === 'object') {
      ids = Object.keys(data)
        .map((id) => String(id).trim())
        .filter((id) => /^\d+$/.test(id));
    }
  }

  const deduped = [...new Set(ids)];
  if (deduped.length > 0) {
    activeCharCache.set(key, { ids: deduped, at: Date.now() });
  }
  return deduped;
}

function statBasicValue(values: any, key: string): number | null {
  const v = values?.[key]?.basic?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Pull only raid/dungeon activity history above cutoffIid from Bungie for active characters.
 * - D1: mode=4 (Raid)
 * - D2: mode=4 (Raid) and mode=82 (Dungeon)
 */
export async function fetchPostArchiveRaidDungeonHistory(
  b: Pick<BungieLite, 'get'>,
  opts: {
    game: FirstsGame;
    membershipType: number;
    membershipId: string;
    activeCharacterIds: readonly string[];
    cutoffIid: bigint;
  }
): Promise<{ rows: FactsIndexRow[]; incomplete: boolean }> {
  const modes = opts.game === 'D1' ? [4] : [4, 82];
  const byKey = new Map<string, FactsIndexRow>();
  let incomplete = false;

  for (const characterId of opts.activeCharacterIds) {
    for (const modeParam of modes) {
      for (let page = 0; page < 200; page++) {
        const url =
          opts.game === 'D1'
            ? 'https://www.bungie.net/d1/Platform/Destiny/Stats/ActivityHistory/' +
              opts.membershipType +
              '/' +
              encodeURIComponent(opts.membershipId) +
              '/' +
              encodeURIComponent(characterId) +
              '/?count=250&page=' +
              page +
              '&mode=' +
              modeParam
            : '/Destiny2/' +
              opts.membershipType +
              '/Account/' +
              encodeURIComponent(opts.membershipId) +
              '/Character/' +
              encodeURIComponent(characterId) +
              '/Stats/Activities/?mode=' +
              modeParam +
              '&count=250&page=' +
              page;

        let resp: any;
        try {
          resp = await b.get(url);
        } catch (e: any) {
          if (/Privacy|NotFound/i.test(String(e?.errorStatus || e?.message || ''))) {
            // History could not be read for this character/mode: the result is unproven, not complete.
            incomplete = true;
            break;
          }
          throw e;
        }

        const acts: any[] =
          opts.game === 'D1'
            ? resp?.data?.activities || resp?.activities || []
            : resp?.activities || [];

        let reachedCutoff = false;
        for (const a of acts) {
          const iid = String(a?.activityDetails?.instanceId ?? '').trim();
          if (!/^\d+$/.test(iid)) continue;
          if (opts.cutoffIid > 0n && BigInt(iid) <= opts.cutoffIid) {
            reachedCutoff = true;
            continue;
          }
          const hash = String(
            a?.activityDetails?.referenceId ?? a?.activityDetails?.directorActivityHash ?? ''
          ).trim();
          const dirHash = a?.activityDetails?.directorActivityHash != null
            ? String(a.activityDetails.directorActivityHash)
            : null;
          const rowMode = Number(a?.activityDetails?.mode ?? modeParam) || modeParam;
          const completedVal = statBasicValue(a?.values, 'completed');
          const completed = completedVal === null ? null : completedVal === 1;
          const deaths = statBasicValue(a?.values, 'deaths');
          const dur =
            statBasicValue(a?.values, 'timePlayedSeconds') ??
            statBasicValue(a?.values, 'activityDurationSeconds');
          const period = a?.period ? isoUtc(String(a.period)) : '';

          const row: FactsIndexRow = {
            game: opts.game,
            instanceId: iid,
            period,
            activityHash: hash,
            directorActivityHash: dirHash,
            mode: rowMode,
            membershipId: opts.membershipId,
            membershipType: opts.membershipType,
            characterId,
            completed,
            deaths,
            durationSeconds: dur,
            rosterSize: 0,
            teamDeaths: 0,
            deathsMissing: 0,
          };

          const k = iid + '|' + characterId;
          const prev = byKey.get(k);
          if (!prev || (row.completed === true && prev.completed !== true)) {
            byKey.set(k, row);
          }
        }

        if (reachedCutoff || acts.length < 250) break;
        if (page === 199) incomplete = true; // page cap reached before the archive cutoff
      }
    }
  }

  return { rows: [...byKey.values()], incomplete };
}

/**
 * Decide which Bungie-filled rows actually need a PGCR for flawless/solo/fireteam verification.
 */
export function selectInstanceIdsNeedingPgcr(
  game: FirstsGame,
  bungieRows: readonly FactsIndexRow[],
  archiveRows: readonly FactsIndexRow[]
): string[] {
  const archiveEarliestByKey = new Map<string, number>();
  for (const r of archiveRows) {
    if (!isHistoryActivityClear(r.completed)) continue;
    const ms = Date.parse(r.period);
    if (!Number.isFinite(ms)) continue;
    const k = r.characterId + '|' + r.activityHash;
    const prev = archiveEarliestByKey.get(k);
    if (prev === undefined || ms < prev) archiveEarliestByKey.set(k, ms);
  }

  const bungieEarliestByKey = new Map<string, { iid: string; ms: number }>();
  const needed = new Set<string>();

  for (const r of bungieRows) {
    if (!isHistoryActivityClear(r.completed) || !r.instanceId) continue;
    const ms = Date.parse(r.period);
    if (game === 'D1') {
      if (!D1_FAMILY_MAP[r.activityHash]) continue;
      const k = r.characterId + '|' + r.activityHash;
      const archMs = archiveEarliestByKey.get(k);
      if (archMs !== undefined && Number.isFinite(ms) && ms >= archMs) continue;
      const prev = bungieEarliestByKey.get(k);
      if (!prev || (Number.isFinite(ms) && ms < prev.ms)) {
        bungieEarliestByKey.set(k, { iid: r.instanceId, ms: Number.isFinite(ms) ? ms : Infinity });
      }
    } else {
      const name = getActivityName(r.activityHash, 'D2');
      if (isLocusOfWailingGrief(name)) continue;
      const t = getD2ActivityType(r.activityHash, r.mode);
      const inMap = Boolean(D2_ACTIVITY_FAMILY_MAP[r.activityHash]);
      if (t !== 'raid' && t !== 'dungeon' && !inMap) continue;

      const k = r.characterId + '|' + r.activityHash;
      const archMs = archiveEarliestByKey.get(k);
      if (archMs === undefined || (Number.isFinite(ms) && ms < archMs)) {
        const prev = bungieEarliestByKey.get(k);
        if (!prev || (Number.isFinite(ms) && ms < prev.ms)) {
          bungieEarliestByKey.set(k, { iid: r.instanceId, ms: Number.isFinite(ms) ? ms : Infinity });
        }
      }
      if (t === 'dungeon') {
        needed.add(r.instanceId);
      } else if (r.deaths === null || r.deaths === 0) {
        needed.add(r.instanceId);
      }
    }
  }

  for (const v of bungieEarliestByKey.values()) {
    needed.add(v.iid);
  }
  return [...needed];
}

/**
 * Compute full Guardian Firsts for one account: archive bucket + Bungie post-archive fill.
 */
export async function computeFullAccountFirsts(
  opts: ComputeFullFirstsOptions
): Promise<{
  summary: FullFirstsSummary;
  meta: {
    bucket: number;
    bucketFilesRead: number;
    archiveRawRows: number;
    computeMs: number;
    timings: {
      coverageMs: number;
      archiveReadMs: number;
      profileMs: number;
      historyMs: number;
      pgcrsMs: number;
      rulesMs: number;
    };
  };
}> {
  const started = Date.now();
  const membershipId = String(opts.membershipId).trim();
  if (!/^\d+$/.test(membershipId)) throw new Error('Invalid membershipId: ' + opts.membershipId);
  const membershipType = Number(opts.membershipType);
  if (!Number.isInteger(membershipType) || membershipType <= 0) {
    throw new Error('Invalid membershipType: ' + opts.membershipType);
  }

  const key = opts.bungieApiKey ?? bungieKey();
  const bungie: Pick<BungieLite, 'get'> | null =
    opts.bungieClient ?? (key ? new BungieLite(key) : null);

  // 1) Segment coverage + archive bucket rows
  opts.onProgress?.({ stage: 'archive', updatedAt: new Date().toISOString() });
  const tCov = Date.now();
  const coverage: SegmentCoverage = await readGameSegmentCoverage({
    indexDir: opts.indexDir,
    game: opts.game,
    threads: opts.threads,
    memoryLimit: opts.memoryLimit,
  });
  const coverageMs = Date.now() - tCov;

  const tArch = Date.now();
  const arch = await readAccountArchiveRows({
    indexDir: opts.indexDir,
    game: opts.game,
    membershipType,
    membershipId,
    threads: opts.threads,
    memoryLimit: opts.memoryLimit,
  });
  const archiveReadMs = Date.now() - tArch;

  // 2) Active character IDs (from Bungie profile, required so deleted characters never count)
  opts.onProgress?.({ stage: 'profile', updatedAt: new Date().toISOString() });
  const tProf = Date.now();
  let activeCharacterIds: string[];
  if (opts.activeCharacterIds && opts.activeCharacterIds.length > 0) {
    activeCharacterIds = requireActiveCharacterIds(opts.activeCharacterIds);
  } else {
    if (!bungie) {
      throw new Error('Bungie API key is required to resolve active character IDs');
    }
    const fetched = await fetchActiveCharacterIdsFromBungie(
      bungie,
      opts.game,
      membershipType,
      membershipId
    );
    activeCharacterIds = requireActiveCharacterIds(fetched);
  }
  const profileMs = Date.now() - tProf;

  // 3) Bungie post-archive raid/dungeon history above segment coverage
  opts.onProgress?.({ stage: 'bungie_history', updatedAt: new Date().toISOString() });
  const tHist = Date.now();
  let bungieRows: FactsIndexRow[] = [];
  let historyIncomplete = false;
  if (bungie) {
    const hist = await fetchPostArchiveRaidDungeonHistory(bungie, {
      game: opts.game,
      membershipType,
      membershipId,
      activeCharacterIds,
      cutoffIid: coverage.maxInstanceId,
    });
    bungieRows = hist.rows;
    historyIncomplete = hist.incomplete;
  } else {
    // Without a Bungie client the post-archive range was never checked.
    historyIncomplete = true;
  }
  const historyMs = Date.now() - tHist;

  // 4) Minimal PGCR fetching (cache -> ArchiveService -> paced Bungie)
  const pgcrIds = selectInstanceIdsNeedingPgcr(opts.game, bungieRows, arch.rows);
  const tPgcr = Date.now();
  let pgcrsFromCache = 0;
  let pgcrsFromArchive = 0;
  let pgcrsFromBungie = 0;
  let pgcrsFailed = 0;
  const factsByIid = new Map<string, FirstsPgcrFacts>();

  if (pgcrIds.length > 0) {
    opts.onProgress?.({
      stage: 'bungie_pgcrs',
      pgcrsDone: 0,
      pgcrsTotal: pgcrIds.length,
      bungieGames: bungieRows.length,
      updatedAt: new Date().toISOString(),
    });

    const missingForBungie: string[] = [];
    for (const iid of pgcrIds) {
      const cached = opts.pgcrFactsStore?.get(opts.game, iid) ?? null;
      if (cached) {
        factsByIid.set(iid, cached);
        pgcrsFromCache++;
        continue;
      }
      if (opts.archiveService) {
        try {
          const archived = await opts.archiveService.getActivityByInstanceId(iid, opts.game);
          const f = extractPgcrFacts(archived, opts.game);
          if (f) {
            factsByIid.set(iid, f);
            opts.pgcrFactsStore?.put(opts.game, iid, f);
            pgcrsFromArchive++;
            continue;
          }
        } catch {
          // fall through to Bungie
        }
      }
      missingForBungie.push(iid);
    }

    if (missingForBungie.length > 0 && bungie) {
      const concurrency = Math.max(1, Math.min(4, opts.pgcrConcurrency ?? 2));
      const delayMs = Math.max(0, opts.pgcrDelayMs ?? 100);
      let idx = 0;
      let done = pgcrsFromCache + pgcrsFromArchive;

      await Promise.all(
        Array.from({ length: Math.min(concurrency, missingForBungie.length) }, async () => {
          while (idx < missingForBungie.length) {
            const iid = missingForBungie[idx++];
            if (delayMs > 0) await sleep(delayMs);
            try {
              const url =
                opts.game === 'D1'
                  ? 'https://www.bungie.net/d1/Platform/Destiny/Stats/PostGameCarnageReport/' +
                    encodeURIComponent(iid) +
                    '/'
                  : 'https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/' +
                    encodeURIComponent(iid) +
                    '/';
              const raw = await bungie.get(url);
              const f = extractPgcrFacts(raw, opts.game);
              if (f) {
                factsByIid.set(iid, f);
                opts.pgcrFactsStore?.put(opts.game, iid, f);
                pgcrsFromBungie++;
              } else {
                pgcrsFailed++;
              }
            } catch {
              pgcrsFailed++;
            }
            done++;
            opts.onProgress?.({
              stage: 'bungie_pgcrs',
              pgcrsDone: done,
              pgcrsTotal: pgcrIds.length,
              bungieGames: bungieRows.length,
              updatedAt: new Date().toISOString(),
            });
          }
        })
      );
    } else if (missingForBungie.length > 0) {
      pgcrsFailed += missingForBungie.length;
    }
  }
  const pgcrsMs = Date.now() - tPgcr;

  for (const r of bungieRows) {
    const f = factsByIid.get(r.instanceId);
    if (f) {
      r.rosterSize = f.r;
      r.teamDeaths = f.td;
      r.deathsMissing = f.dm;
      if (f.p) r.period = f.p;
    }
  }

  // 5) Merge archive + Bungie rows and run exact site rules
  opts.onProgress?.({ stage: 'compute', updatedAt: new Date().toISOString() });
  const tRules = Date.now();
  const combined = [...arch.rows, ...bungieRows];
  const d2Defs = opts.game === 'D2' ? (await loadD2ActivityDefs()).defs : undefined;
  const computed = computeArchiveFirstsFromRows(combined, {
    d2ActivityDefs: d2Defs,
    game: opts.game,
    membershipType,
    membershipId,
    activeCharacterIds,
  });
  const rulesMs = Date.now() - tRules;

  let archWmMs = -Infinity;
  let archiveWatermark: string | null = null;
  for (const r of arch.rows) {
    const ms = Date.parse(r.period);
    if (Number.isFinite(ms) && ms > archWmMs) {
      archWmMs = ms;
      archiveWatermark = r.period;
    }
  }

  const source: FullFirstsSummary['source'] =
    arch.rows.length === 0
      ? 'bungie-only'
      : bungieRows.length === 0
        ? 'archive-only'
        : 'archive+bungie';

  const summary: FullFirstsSummary = {
    summaryVersion: FIRSTS_SUMMARY_VERSION,
    key: summaryKey(opts.game, membershipType, membershipId),
    game: opts.game,
    membershipType,
    platform: platformNameFromMembershipType(membershipType),
    membershipId,
    computedAt: new Date().toISOString(),
    indexFormatVersion: arch.manifest.formatVersion,
    indexFilterVersion: arch.manifest.filterVersion,
    duckdbVersion: arch.duckdbVersion,
    activeCharacterIds,
    archiveWatermark,
    archiveRowCount: computed.archiveRowCount,
    archiveInstanceCount: computed.archiveInstanceCount,
    firstCompletions: computed.firstCompletions,
    dungeonSoloFirsts: computed.dungeonSoloFirsts,
    flawlessRaidClears: computed.flawlessRaidClears,
    excludedCategories: ['first-ever', 'story'],
    source,
    fill: {
      segmentCount: coverage.segmentCount,
      segmentMaxInstanceId: coverage.maxInstanceId.toString(),
      segmentMaxPeriod: coverage.maxPeriod,
      bungieHistoryRows: bungieRows.length,
      bungieCandidateClears: bungieRows.filter((r) => isHistoryActivityClear(r.completed)).length,
      pgcrsNeeded: pgcrIds.length,
      pgcrsFromCache,
      pgcrsFromArchive,
      pgcrsFromBungie,
      pgcrsFailed,
      historyIncomplete,
      incomplete: pgcrsFailed > 0 || historyIncomplete,
    },
  };

  return {
    summary,
    meta: {
      bucket: arch.bucket,
      bucketFilesRead: arch.bucketFilesRead,
      archiveRawRows: arch.rows.length,
      computeMs: Date.now() - started,
      timings: { coverageMs, archiveReadMs, profileMs, historyMs, pgcrsMs, rulesMs },
    },
  };
}
