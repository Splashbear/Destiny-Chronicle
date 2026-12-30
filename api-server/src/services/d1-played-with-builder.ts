import path from 'path';
import { logger } from '../utils/logger';
import type { ArchiveService } from './archive.service';
import {
  BAND_SIZE,
  PartnerRow,
  PlayedWithResult,
  PlayedWithService,
  PlayerInstance,
  PRIVATE_GUARDIAN,
  type ScanProgressFn,
} from './played-with.service';
import { isSocialHubActivity } from '../utils/social-hubs';
import {
  D1Capture,
  D1StoredPartner,
  elapsedMs,
  newD1BuildTiming,
  withD1Capture,
  withD1Timing,
} from '../utils/d1-played-with-timing';
import { withTransientRetry } from '../utils/transient-retry';
import {
  D1_PW_CACHE_CEILING,
  D1_PW_SCHEMA,
  D1IncrementalState,
  D1Job,
  D1PlayedWithAccountRow,
  D1PlayedWithCached,
  d1StoredAccountKey,
  isCurrentD1Summary,
} from './d1-played-with-jobs';
import { BungieApiService } from './bungie-api.service';
import { BungieLite, PostArchiveStore } from './post-archive';
import {
  D1FillAccount,
  d1ArchiveCutoff,
  d1HistoryAbove,
  d1PostArchiveRoot,
  fetchMissingD1,
} from './d1-post-archive';

const PLATFORM: Record<number, string> = { 1: 'Xbox', 2: 'PSN', 3: 'Steam', 4: 'Blizzard', 5: 'Stadia', 6: 'Epic' };

export function d1RootsExtend(previous: string, current: string): boolean {
  if (previous === current) return true;
  const a = previous.split(';').filter(Boolean);
  const b = current.split(';').filter(Boolean);
  return a.length < b.length && a.every((r, i) => r === b[i]);
}

/** Same tie-breaker as the D1 aggregation query: earliest first-played, then membership id. */
export function compareD1PartnerTies(
  aFirst: string | null | undefined,
  aId: string,
  bFirst: string | null | undefined,
  bId: string
): number {
  const af = aFirst || null;
  const bf = bFirst || null;
  if (af !== bf) {
    if (af === null) return 1;
    if (bf === null) return -1;
    return af < bf ? -1 : 1;
  }
  // Membership ids are decimal strings. Compare them as numbers so 9 sorts before 10.
  try {
    const x = BigInt(aId);
    const y = BigInt(bId);
    return x < y ? -1 : x > y ? 1 : 0;
  } catch {
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  }
}

function compareIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** DuckDB struct order for (period, instance_id): null periods are greater than values. */
function comparePoint(ap: string | null, ai: string, bp: string | null, bi: string): number {
  if (ap !== bp) {
    if (ap === null) return 1;
    if (bp === null) return -1;
    return ap < bp ? -1 : 1;
  }
  return compareIds(ai, bi);
}

export function mergeD1Partners(previous: D1StoredPartner[], added: D1StoredPartner[]): D1StoredPartner[] {
  const map = new Map<string, D1StoredPartner>();
  for (const p of previous) map.set(p[0], [...p] as D1StoredPartner);
  for (const p of added) {
    const cur = map.get(p[0]);
    if (!cur) {
      map.set(p[0], [...p] as D1StoredPartner);
      continue;
    }
    const [, , , firstPeriod, firstId, lastPeriod, lastId] = cur;
    cur[1] += p[1];
    cur[2] += p[2];
    if (p[3] !== null && (cur[3] === null || p[3] < cur[3])) cur[3] = p[3];
    if (p[5] !== null && (cur[5] === null || p[5] > cur[5])) cur[5] = p[5];
    if (p[4] !== null && (firstId === null || comparePoint(p[3], p[4], firstPeriod, firstId) < 0)) cur[4] = p[4];
    if (p[6] !== null && (lastId === null || comparePoint(p[5], p[6], lastPeriod, lastId) > 0)) cur[6] = p[6];
  }
  return [...map.values()];
}

function encodeState(unique: PlayerInstance[], capture: D1Capture): D1IncrementalState {
  const kinds: string[] = [];
  const index = new Map<string, number>();
  const games: D1IncrementalState['games'] = unique.map((g) => {
    const kind = capture.games.get(g.instanceId) || 'unknown';
    let i = index.get(kind);
    if (i === undefined) {
      i = kinds.length;
      kinds.push(kind);
      index.set(kind, i);
    }
    return [g.instanceId, Number(g.durationSeconds) || 0, i];
  });
  return {
    version: 2,
    games,
    coverageKinds: kinds,
    partners: capture.partners,
    ...(capture.indexNames ? { indexNames: capture.indexNames } : {}),
  };
}

export interface D1BuildOptions {
  archive: ArchiveService;
  pw: PlayedWithService;
  mid: string;
  rootsFp: string;
  caveat: string;
  job: D1Job;
  signal: { aborted: boolean };
  previous?: D1PlayedWithCached;
  membershipType?: number | null;
  fill?: D1FillDeps;
}

export interface D1FillDeps {
  bungie: Pick<BungieLite, 'get'>;
  store: PostArchiveStore;
  account: (membershipId: string, membershipType?: number | null) => Promise<D1FillAccount | null>;
  parallel?: number;
}

/** Build one D1 account, adding only new or newly covered games when a stored summary exists. */
export async function buildD1Summary(opts: D1BuildOptions): Promise<D1PlayedWithCached> {
  const timing = newD1BuildTiming();
  opts.job.timings = timing;
  const start = performance.now();
  try {
    return await withD1Timing(timing, () => buildInner(opts));
  } finally {
    timing.totalMs = elapsedMs(start);
  }
}

async function buildInner(opts: D1BuildOptions): Promise<D1PlayedWithCached> {
  const { archive, pw, mid, rootsFp, caveat, job, signal } = opts;
  const timing = job.timings!;
  if (signal.aborted) throw new Error('aborted');
  job.progress = { stage: 'loading_games' };
  const loadActs =
    typeof (archive as { getPlayerActivitiesForPlayedWith?: typeof archive.getPlayerActivitiesMultiTier })
      .getPlayerActivitiesForPlayedWith === 'function'
      ? (archive as { getPlayerActivitiesForPlayedWith: typeof archive.getPlayerActivitiesMultiTier })
          .getPlayerActivitiesForPlayedWith.bind(archive)
      : archive.getPlayerActivitiesMultiTier.bind(archive);
  const loadStart = performance.now();
  const r = await withTransientRetry(
    () => loadActs(mid, { limit: 1_000_000, game: 'D1' }),
    { signal }
  );
  timing.loadingGamesMs = elapsedMs(loadStart);
  if (signal.aborted) throw new Error('aborted');
  if ((r as { readError?: boolean }).readError && !(r.activities || []).length) {
    throw new Error('D1 activity read failed');
  }
  // A stored summary is long-lived: never replace it with a partial read or an unfiltered character list.
  if (opts.previous && (r as { readError?: boolean }).readError) {
    throw new Error('D1 activity read failed');
  }
  if (timing.characterFilterUnavailable) {
    throw new Error('Bungie did not return the active D1 characters. Try again later.');
  }

  const seen = new Set<string>();
  const unique: PlayerInstance[] = [];
  let membershipType: number | null = null;
  for (const a of r.activities) {
    if (isSocialHubActivity(a, 'D1')) continue;
    const iid = String(a.instance_id || '');
    if (!iid || iid === '0') continue;
    const k = `D1|${iid}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const mt = Number((a as { membership_type?: number }).membership_type);
    if (membershipType == null && Number.isFinite(mt) && mt >= 1 && mt <= 6) membershipType = mt;
    unique.push({
      instanceId: iid,
      durationSeconds: Number(a.duration_seconds) || 0,
      period: a.period,
      sourceMembershipId: mid,
    });
  }
  if (opts.membershipType != null) {
    if (membershipType != null && membershipType !== opts.membershipType) {
      throw new Error('D1 account does not match the requested platform');
    }
    membershipType = opts.membershipType;
  }

  job.progress = { stage: 'scanning', games: unique.length };
  const onProgress = (p: Parameters<ScanProgressFn>[0]) => {
    job.progress = { stage: p.stage, games: unique.length, batchesDone: p.batchesDone, batchesTotal: p.batchesTotal };
  };

  const previous = opts.previous;
  let result: PlayedWithResult | undefined;
  let state: D1IncrementalState | undefined;

  if (isCurrentD1Summary(previous) &&
      previous?.incremental?.version === 2 &&
      previous.account?.id === mid &&
      (previous.account.membershipType ?? null) === membershipType &&
      d1RootsExtend(previous.rootsFingerprint, rootsFp) &&
      typeof pw.d1CoveragePlan === 'function' &&
      typeof pw.fillD1Names === 'function') {
    const old = previous.incremental;
    const planStart = performance.now();
    const current = pw.d1CoveragePlan(mid, unique);
    timing.bandPlanningMs += elapsedMs(planStart);
    const oldGames = new Map<string, { duration: number; coverage: string }>();
    for (const [id, duration, kind] of old.games) {
      oldGames.set(id, { duration, coverage: old.coverageKinds[kind] });
    }
    const currentById = new Map(unique.map((g) => [g.instanceId, g]));
    let compatible = true;
    const oldRootCount = previous.rootsFingerprint.split(';').filter(Boolean).length;
    const newRootCount = rootsFp.split(';').filter(Boolean).length;
    for (const [id, before] of oldGames) {
      const now = currentById.get(id);
      if (!now || (Number(now.durationSeconds) || 0) !== before.duration) {
        compatible = false; // deleted character or changed duration
        break;
      }
      const after = current.games.get(id);
      if (before.coverage.startsWith('covered:')) {
        if (after !== before.coverage) { compatible = false; break; }
        // A newly added root can add rows to the band on the previous upper boundary.
        const band = Math.floor(Number(id) / BAND_SIZE);
        for (let n = oldRootCount; n < newRootCount; n++) {
          if (band === (n * 1_000_000_000) / BAND_SIZE) compatible = false;
        }
        if (!compatible) break;
      }
    }

    if (compatible) {
      const added = unique.filter((g) => {
        const before = oldGames.get(g.instanceId);
        if (!before) return true;
        return !before.coverage.startsWith('covered:') &&
          (current.games.get(g.instanceId) || '').startsWith('covered:');
      });
      const addedCovered = added.filter((g) => (current.games.get(g.instanceId) || '').startsWith('covered:'));
      if (!addedCovered.length) {
        timing.buildMode = added.length ? 'incremental' : 'unchanged';
        timing.gamesScanned = 0;
        state = encodeState(unique, { partners: old.partners, games: current.games, indexNames: old.indexNames });
        result = {
          partners: previous.partners as unknown as PartnerRow[],
          totalPartners: previous.totalPartners,
          coverage: current.coverage,
        };
      } else {
        const delta: D1Capture = { partners: [], games: new Map(), skipNames: true };
        await withD1Capture(delta, () =>
          pw.getPartners([mid], addedCovered, D1_PW_CACHE_CEILING, onProgress, 'D1', 'total')
        );
        const conflictingNames = Object.keys(delta.indexNames || {}).some((id) => old.indexNames?.[id] !== undefined);
        if (!conflictingNames) {
          const merged = mergeD1Partners(old.partners, delta.partners)
            .sort((a, b) => b[1] - a[1] || b[2] - a[2] ||
              compareD1PartnerTies(a[3], a[0], b[3], b[0]));
          const indexNames = { ...(old.indexNames || {}), ...(delta.indexNames || {}) };
          const partners: PartnerRow[] = merged.slice(0, D1_PW_CACHE_CEILING).map((p) => ({
            membershipId: p[0],
            displayName: indexNames[p[0]] || '',
            activitiesTogether: p[1],
            timeTogetherSeconds: p[2],
            firstPlayedTogether: p[3] || undefined,
            firstInstanceId: p[4] || undefined,
            lastPlayedTogether: p[5] || undefined,
            lastInstanceId: p[6] || undefined,
            ...(indexNames[p[0]] ? { nameSource: 'index' as const } : {}),
          }));
          job.progress = { stage: 'ranking', games: unique.length };
          await pw.fillD1Names(partners);
          timing.buildMode = 'incremental';
          timing.gamesScanned = addedCovered.length;
          state = encodeState(unique, {
            partners: merged,
            games: current.games,
            indexNames: Object.keys(indexNames).length ? indexNames : undefined,
          });
          result = { partners, totalPartners: merged.length, coverage: current.coverage };
        }
      }
    }
  }

  if (!result) {
    const capture: D1Capture = { partners: [], games: new Map() };
    result = await withD1Capture(capture, () =>
      pw.getPartners([mid], unique, D1_PW_CACHE_CEILING, onProgress, 'D1', 'total')
    );
    timing.buildMode = 'full';
    timing.gamesScanned = unique.length;
    // Only a real PlayedWithService records coverage; test doubles may not.
    if (typeof pw.d1CoveragePlan === 'function') state = encodeState(unique, capture);
  }

  if (signal.aborted) throw new Error('aborted');
  const currentPrevious = isCurrentD1Summary(previous) ? previous : undefined;
  // Incremental state keeps the full archive-only partner list. Displayed partners may already
  // include an earlier Bungie fill and are capped, so the fill merge must not start from them.
  const archivePartners = state?.partners;
  const baseIncludesBungie = !archivePartners && !!currentPrevious?.bungieFilled?.length &&
    result.partners === (currentPrevious.partners as unknown as PartnerRow[]);
  const filled = await fillD1FromBungie({
    opts,
    mid,
    membershipType,
    unique,
    result,
    previous: currentPrevious,
    archivePartners,
    archiveNames: state?.indexNames,
    baseIncludesBungie,
  });
  result = filled.result;
  if (filled.membershipType != null) membershipType = filled.membershipType;
  const all = (result.partners || []).filter((p) => p.membershipId && p.membershipId !== '0');
  const totalPartners = Math.max(Number(result.totalPartners) || 0, all.length);
  const partners = all.map((p) => {
    const row = { ...p } as PartnerRow;
    if (!row.displayName) {
      row.displayName = PRIVATE_GUARDIAN;
      row.nameSource = 'private';
    }
    return row as unknown as Record<string, unknown>;
  });
  const account: D1PlayedWithAccountRow = {
    id: mid,
    name: null,
    membershipType,
    platform: membershipType != null ? PLATFORM[membershipType] || null : null,
    game: 'D1',
    status: 'ready',
    included: true,
    // Same unique non-social instance count as top-level `games`.
    games: filled.games,
  };
  const now = Date.now();
  return {
    partners,
    totalPartners,
    truncated: totalPartners > partners.length,
    games: filled.games,
    account,
    coverage: {
      ...(result.coverage || {}),
      complete: false,
      d1CoverageCaveat: (result.coverage as { d1CoverageCaveat?: string } | undefined)?.d1CoverageCaveat || caveat,
    },
    d1CoverageCaveat:
      (result.coverage as { d1CoverageCaveat?: string } | undefined)?.d1CoverageCaveat || caveat,
    builtAt: timing.buildMode === 'unchanged' && previous ? previous.builtAt : now,
    checkedAt: now,
    rootsFingerprint: rootsFp,
    accountKey: d1StoredAccountKey(mid, membershipType),
    schema: D1_PW_SCHEMA,
    ...(filled.bungieFilled.length ? { bungieFilled: filled.bungieFilled } : {}),
    ...(filled.bungieMissing.length ? { bungieMissing: filled.bungieMissing } : {}),
    ...(state ? { incremental: state } : {}),
  };
}

function partnerTuple(p: PartnerRow): D1StoredPartner {
  return [
    p.membershipId,
    Number(p.activitiesTogether) || 0,
    Number(p.timeTogetherSeconds) || 0,
    p.firstPlayedTogether || null,
    p.firstInstanceId || null,
    p.lastPlayedTogether || null,
    p.lastInstanceId || null,
  ];
}

async function fillD1FromBungie(args: {
  opts: D1BuildOptions;
  mid: string;
  membershipType: number | null;
  unique: PlayerInstance[];
  result: PlayedWithResult;
  previous?: D1PlayedWithCached;
  /** Full archive-only partners. Displayed result.partners may be capped or already Bungie-filled. */
  archivePartners?: D1StoredPartner[];
  archiveNames?: Record<string, string>;
  /** True only when the partner list passed in already contains the earlier Bungie fill. */
  baseIncludesBungie: boolean;
}): Promise<{
  result: PlayedWithResult;
  games: number;
  membershipType: number | null;
  bungieFilled: Array<[string, number, string]>;
  bungieMissing: string[];
}> {
  const { opts, mid, unique, previous } = args;
  let { result, membershipType } = args;
  const previousFilled = previous?.bungieFilled || [];
  const previousMissing = previous?.bungieMissing || [];
  const keepPreviousBungie = (bungie: 'partial' | 'unavailable') => {
    const partners = previous?.bungieFilled?.length && previous.partners?.length
      ? previous.partners as unknown as PartnerRow[]
      : result.partners;
    const totalPartners = previous?.bungieFilled?.length
      ? Math.max(Number(previous.totalPartners) || 0, Number(result.totalPartners) || 0, partners.length)
      : result.totalPartners;
    return {
      result: {
        ...result,
        partners,
        totalPartners,
        coverage: {
          ...(result.coverage || {}),
          complete: false,
          bungie,
          bungieGames: previousFilled.length,
          bungieMissing: previousMissing.length,
        },
      },
      games: previous?.bungieFilled?.length ? previous.games : unique.length,
      membershipType,
      bungieFilled: previousFilled,
      bungieMissing: previousMissing,
    };
  };

  if (!opts.fill) {
    // A rebuild without a Bungie client must not drop fills already stored on the summary.
    if (previousFilled.length || previousMissing.length) return keepPreviousBungie('partial');
    return {
      result,
      games: unique.length,
      membershipType,
      bungieFilled: [],
      bungieMissing: [],
    };
  }

  let account: D1FillAccount | null = null;
  let checkThrew = false;
  try {
    account = await opts.fill.account(mid, membershipType);
  } catch {
    account = null;
    checkThrew = true;
  }
  if (!account || !account.characterIds.length) {
    logger.warn('D1 Played With character check failed; using the current archive and saved Bungie games', {
      game: 'D1',
      membershipType,
      reason: checkThrew ? 'request failed' : 'no active characters returned',
    });
    const sameAccount = !!previous &&
      previous.account?.id === mid &&
      (membershipType == null || previous.account.membershipType == null ||
        previous.account.membershipType === membershipType);
    if (previous && sameAccount && previousFilled.length && args.archivePartners) {
      if (opts.signal.aborted) throw new Error('aborted');
      const fill = opts.fill;
      const cutoff = typeof opts.pw.d1ConfiguredRoots === 'function'
        ? d1ArchiveCutoff(opts.pw.d1ConfiguredRoots().length)
        : null;
      const stillBungie = (id: string) => cutoff == null || Number(id) > cutoff;
      const seenFill = new Set<string>();
      const distinctFill = previousFilled.filter(([id]) => {
        const key = 'D1|' + id;
        if (seenFill.has(key)) return false;
        seenFill.add(key);
        return true;
      });
      // Games that moved into the archive are already counted by the current archive scan.
      const retained = distinctFill.filter(([id]) => stillBungie(id));
      const moved = distinctFill.filter(([id]) => !stillBungie(id));
      const names = new Map<string, string>();

      // Read only games this account already had; do not discover or fetch games without a character check.
      const cachedRows = ([iid, duration, savedPeriod]: [string, number, string]): D1StoredPartner[] | null => {
        const stored = fill.store.get(iid);
        if (!stored) return null;
        const slim = stored as typeof stored & { seconds?: Record<string, number> };
        if (isSocialHubActivity({ mode: slim.m, activity_hash: slim.h }, 'D1')) return [];
        if (!slim.r.some(([id]) => id === mid)) return null;
        const seconds = duration || slim.seconds?.[mid] || 0;
        const period = slim.p || savedPeriod || null;
        const seenPartners = new Set<string>();
        const rows: D1StoredPartner[] = [];
        for (const [partnerId, name] of slim.r) {
          if (!partnerId || partnerId === '0' || partnerId === mid || seenPartners.has(partnerId)) continue;
          seenPartners.add(partnerId);
          if (name) names.set(partnerId, name);
          rows.push([partnerId, 1, seconds, period, iid, period, iid]);
        }
        return rows;
      };

      let bungieRows: D1StoredPartner[] | null = [];
      for (const row of retained) {
        const rows = cachedRows(row);
        if (!rows) {
          bungieRows = null;
          break;
        }
        bungieRows.push(...rows);
      }
      let incomplete = false;
      if (!bungieRows) {
        logger.warn('D1 Played With cached Bungie games are incomplete; using saved partner totals', {
          game: 'D1',
          membershipType,
        });
        incomplete = true;
        bungieRows = [];
        if (previous.incremental && previous.partners.length) {
          // Recover the earlier Bungie contribution by removing the earlier archive-only contribution.
          const oldArchive = new Map(previous.incremental.partners.map((p) => [p[0], p]));
          const recovered = new Map<string, D1StoredPartner>();
          for (const p of previous.partners as unknown as PartnerRow[]) {
            const tuple = partnerTuple(p);
            const old = oldArchive.get(tuple[0]);
            const count = tuple[1] - (old?.[1] || 0);
            if (count > 0) {
              recovered.set(tuple[0], [
                tuple[0], count, Math.max(0, tuple[2] - (old?.[2] || 0)),
                tuple[3], tuple[4], tuple[5], tuple[6],
              ]);
            }
          }
          for (const row of moved) {
            for (const removed of cachedRows(row) || []) {
              const cur = recovered.get(removed[0]);
              if (!cur) continue;
              cur[1] -= removed[1];
              cur[2] = Math.max(0, cur[2] - removed[2]);
              if (cur[1] <= 0) recovered.delete(removed[0]);
            }
          }
          bungieRows = [...recovered.values()];
        } else {
          // Older summaries without archive-only state: keep saved partners and any new archive partners.
          const saved = (previous.partners as unknown as PartnerRow[]).map(partnerTuple);
          for (const p of saved) {
            const current = args.archivePartners.find((a) => a[0] === p[0]);
            if (!current) {
              bungieRows.push([...p] as D1StoredPartner);
            } else if (p[1] > current[1]) {
              bungieRows.push([
                p[0], p[1] - current[1], Math.max(0, p[2] - current[2]),
                p[3], p[4], p[5], p[6],
              ]);
            }
          }
        }
      }

      const merged = mergeD1Partners(args.archivePartners, bungieRows)
        .sort((a, b) => b[1] - a[1] || b[2] - a[2] || compareD1PartnerTies(a[3], a[0], b[3], b[0]));
      const priorNames = new Map<string, string>();
      for (const p of [...(previous.partners as unknown as PartnerRow[]), ...(result.partners || [])]) {
        if (p.displayName && p.displayName !== PRIVATE_GUARDIAN) priorNames.set(p.membershipId, p.displayName);
      }
      const partners: PartnerRow[] = merged.slice(0, D1_PW_CACHE_CEILING).map((p) => ({
        membershipId: p[0],
        displayName: priorNames.get(p[0]) || args.archiveNames?.[p[0]] || names.get(p[0]) || '',
        activitiesTogether: p[1],
        timeTogetherSeconds: p[2],
        firstPlayedTogether: p[3] || undefined,
        firstInstanceId: p[4] || undefined,
        lastPlayedTogether: p[5] || undefined,
        lastInstanceId: p[6] || undefined,
      }));
      if (typeof opts.pw.fillD1Names === 'function') await opts.pw.fillD1Names(partners);
      if (opts.signal.aborted) throw new Error('aborted');

      const oldArchiveIds = new Set((previous.incremental?.games || []).map(([id]) => String(id)));
      const known = new Set<string>([
        ...oldArchiveIds,
        ...previousFilled.map(([id]) => id),
        ...previousMissing,
      ]);
      const currentIds = new Set(unique.map((g) => g.instanceId));
      const retainedMissing = previousMissing.filter(stillBungie);
      const retainedIds = new Set([...retained.map(([id]) => id), ...retainedMissing]);
      let games = previous.games;
      for (const id of currentIds) if (!known.has(id)) games++;
      for (const id of oldArchiveIds) if (!currentIds.has(id) && !retainedIds.has(id)) games--;
      games = Math.max(0, games);

      return {
        result: {
          ...result,
          partners,
          totalPartners: Math.max(
            Number(result.totalPartners) || 0,
            merged.length,
            incomplete ? Number(previous.totalPartners) || 0 : 0
          ),
          coverage: {
            ...(result.coverage || {}),
            complete: false,
            bungie: 'unavailable',
            bungieGames: retained.length,
            bungieMissing: retainedMissing.length,
          },
        },
        games,
        membershipType,
        bungieFilled: retained,
        bungieMissing: retainedMissing,
      };
    }
    return keepPreviousBungie('unavailable');
  }
  if (membershipType != null && membershipType !== account.membershipType) {
    throw new Error('D1 account does not match the requested platform');
  }
  membershipType = account.membershipType;

  const cutoff = d1ArchiveCutoff(opts.pw.d1ConfiguredRoots().length);
  opts.job.progress = { stage: 'bungie_history', games: unique.length };
  const history = await d1HistoryAbove(opts.fill.bungie, account, mid, cutoff);
  if (opts.signal.aborted) throw new Error('aborted');

  const historyById = new Map(history.map((g) => [g.instanceId, g]));
  for (const game of unique) {
    if (Number(game.instanceId) > cutoff && !historyById.has(game.instanceId)) {
      historyById.set(game.instanceId, {
        instanceId: game.instanceId,
        period: game.period || '',
        mode: 0,
        hash: 0,
        durationSeconds: Number(game.durationSeconds) || 0,
        characterId: '',
      });
    }
  }
  for (const id of previous?.bungieMissing || []) {
    if (!historyById.has(id) && Number(id) > cutoff) {
      const saved = previousFilled.find((row) => row[0] === id);
      historyById.set(id, {
        instanceId: id,
        period: saved?.[2] || '',
        mode: 0,
        hash: 0,
        durationSeconds: saved?.[1] || 0,
        characterId: '',
      });
    }
  }

  const todo = [...historyById.keys()];
  // Most Bungie history games are already in unique; count each D1 instance only once.
  const progressGames = new Set<string>(unique.map((g) => 'D1|' + g.instanceId));
  for (const id of todo) progressGames.add('D1|' + id);
  const reportFill = (done: number, total: number) => {
    if (opts.signal.aborted) return;
    opts.job.progress = {
      stage: 'bungie_pgcrs',
      games: progressGames.size,
      batchesDone: done,
      batchesTotal: total,
      pgcrsDone: done,
      pgcrsTotal: total,
    };
  };
  reportFill(0, todo.length);
  const pgcr = new BungieApiService('', 'https://www.bungie.net/Platform');
  const failed = new Set(await fetchMissingD1(
    opts.fill.bungie,
    opts.fill.store,
    todo,
    (id) => pgcr.getPgcrUrl(id, 'D1'),
    opts.fill.parallel ?? 10,
    reportFill
  ));

  // Re-apply every cached Bungie game onto the archive-only base. Skipping by buildMode
  // double-counted refreshes whose displayed partners already included the earlier fill.
  const names = new Map<string, string>();
  const added: D1StoredPartner[] = [];
  const filledRows: Array<[string, number, string]> = [];
  const filledIds = new Set<string>();
  let socialSkips = 0;

  for (const [iid, hist] of historyById) {
    if (opts.signal.aborted) throw new Error('aborted');
    if (filledIds.has(iid)) continue;
    const stored = opts.fill.store.get(iid);
    if (!stored) {
      failed.add(iid);
      continue;
    }
    const slim = stored as typeof stored & { seconds?: Record<string, number> };
    if (isSocialHubActivity({ mode: slim.m, activity_hash: slim.h }, 'D1')) {
      socialSkips++;
      continue;
    }
    const self = slim.r.find(([id]) => id === mid);
    if (!self) {
      failed.add(iid);
      continue;
    }
    const duration = hist.durationSeconds || slim.seconds?.[mid] || 0;
    const period = slim.p || hist.period || null;
    // One PGCR can list the same partner on several character rows. Count that partner once per game.
    const partnerIds = new Set<string>();
    for (const [partnerId, name] of slim.r) {
      if (!partnerId || partnerId === '0' || partnerId === mid || partnerIds.has(partnerId)) continue;
      partnerIds.add(partnerId);
      if (name) names.set(partnerId, name);
      added.push([partnerId, 1, duration, period, iid, period, iid]);
    }
    filledRows.push([iid, duration, period || '']);
    filledIds.add(iid);
    failed.delete(iid);
  }

  const archiveBase = args.archivePartners
    ?? (args.baseIncludesBungie ? null : (result.partners || []).map((p) => partnerTuple(p)));
  if (archiveBase && added.length) {
    const merged = mergeD1Partners(archiveBase, added)
      .sort((a, b) => b[1] - a[1] || b[2] - a[2] || compareD1PartnerTies(a[3], a[0], b[3], b[0]));
    const priorNames = new Map((result.partners || []).map((p) => [p.membershipId, p.displayName]));
    const partners: PartnerRow[] = merged.slice(0, D1_PW_CACHE_CEILING).map((p) => ({
      membershipId: p[0],
      displayName: priorNames.get(p[0]) || args.archiveNames?.[p[0]] || names.get(p[0]) || '',
      activitiesTogether: p[1],
      timeTogetherSeconds: p[2],
      firstPlayedTogether: p[3] || undefined,
      firstInstanceId: p[4] || undefined,
      lastPlayedTogether: p[5] || undefined,
      lastInstanceId: p[6] || undefined,
    }));
    if (typeof opts.pw.fillD1Names === 'function') await opts.pw.fillD1Names(partners);
    result = {
      partners,
      totalPartners: Math.max(Number(result.totalPartners) || 0, merged.length),
      coverage: result.coverage,
    };
  } else if (archiveBase && !added.length && previousFilled.length && previous?.partners?.length) {
    // Re-applying the fill produced no rows. Keep the earlier Bungie partners instead of the archive-only display list.
    result = {
      partners: previous.partners as unknown as PartnerRow[],
      totalPartners: Math.max(Number(previous.totalPartners) || 0, Number(result.totalPartners) || 0),
      coverage: result.coverage,
    };
  } else if (!archiveBase && added.length) {
    // No archive-only list: the displayed partners already include the earlier fill.
    const already = new Set(previousFilled.map((row) => row[0]));
    const fresh = added.filter((row) => row[4] && !already.has(row[4]));
    if (fresh.length) {
      const merged = mergeD1Partners((result.partners || []).map((p) => partnerTuple(p)), fresh)
        .sort((a, b) => b[1] - a[1] || b[2] - a[2] || compareD1PartnerTies(a[3], a[0], b[3], b[0]));
      const priorNames = new Map((result.partners || []).map((p) => [p.membershipId, p.displayName]));
      const partners: PartnerRow[] = merged.slice(0, D1_PW_CACHE_CEILING).map((p) => ({
        membershipId: p[0],
        displayName: priorNames.get(p[0]) || names.get(p[0]) || '',
        activitiesTogether: p[1],
        timeTogetherSeconds: p[2],
        firstPlayedTogether: p[3] || undefined,
        firstInstanceId: p[4] || undefined,
        lastPlayedTogether: p[5] || undefined,
        lastInstanceId: p[6] || undefined,
      }));
      if (typeof opts.pw.fillD1Names === 'function') await opts.pw.fillD1Names(partners);
      result = {
        partners,
        totalPartners: Math.max(Number(result.totalPartners) || 0, merged.length),
        coverage: result.coverage,
      };
    }
    for (const row of previousFilled) {
      if (!filledIds.has(row[0])) {
        filledRows.push(row);
        filledIds.add(row[0]);
      }
    }
  }

  const missing = [...failed].filter((id) => historyById.has(id));
  result = {
    ...result,
    coverage: {
      ...(result.coverage || {}),
      complete: false,
      bungie: missing.length ? 'partial' : 'ok',
      bungieGames: filledRows.length,
      bungieMissing: missing.length,
    },
  };
  return {
    result,
    // Count history games even when a PGCR fetch failed. Social-hub reports are the only history skips.
    games: unique.filter((g) => Number(g.instanceId) <= cutoff).length + historyById.size - socialSkips,
    membershipType,
    bungieFilled: filledRows,
    bungieMissing: missing,
  };
}

/** Production fill client. Route and worker both use this; tests inject a mock instead. */
export function d1FillFromArchive(archive: ArchiveService, apiKey: string, summaryDir: string): D1FillDeps | undefined {
  const key = (apiKey || '').trim();
  const status = typeof archive.getD1CharacterStatus === 'function' ? archive.getD1CharacterStatus() : null;
  if (!key || !status) return undefined;
  const base = (process.env.PLAYED_WITH_POST_ARCHIVE_DIR || '').trim()
    || pathJoinSummary(summaryDir);
  return {
    bungie: new BungieLite(key),
    store: new PostArchiveStore(d1PostArchiveRoot(base)),
    parallel: Math.max(1, Math.min(20, Number(process.env.PLAYED_WITH_BUNGIE_PARALLEL) || 10)),
    account: (membershipId, membershipType) => status.getCurrentAccount(membershipId, membershipType),
  };
}

function pathJoinSummary(summaryDir: string): string {
  const dir = (summaryDir || process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  if (!dir) return 'pgcr_post_archive';
  return path.join(path.dirname(path.resolve(dir)), 'pgcr_post_archive');
}
