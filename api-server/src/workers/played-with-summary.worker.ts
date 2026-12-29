/**
 * Played With summary worker: one account (one membership id) at a time, forever.
 *   node dist/workers/played-with-summary.worker.js
 * Env: PLAYED_WITH_SUMMARY_DIR (required), PLAYED_WITH_* index settings (same as the API),
 *      PLAYED_WITH_SUMMARY_API (archive API base, default http://127.0.0.1:3001),
 *      PLAYED_WITH_REFRESH_HOURS (default 168), PLAYED_WITH_IDLE_MS (default 30000),
 *      PLAYED_WITH_NAME_TOP (partners per account named from the name table at build, default 2000),
 *      BUNGIE_API_KEY or BUNGIE_API_KEY_FILE (games newer than the archive are filled from Bungie; without a key
 *      that step is skipped and the coverage says so), PLAYED_WITH_POST_ARCHIVE_DIR (shared slim PGCR store,
 *      default <summary dir>\..\pgcr_post_archive), PLAYED_WITH_BUNGIE_PARALLEL (default 10).
 *      Over-cap raid/dungeon player times come from the API's detail archive. The API records those roots in
 *      PLAYED_WITH_SUMMARY_DIR at startup, so this process needs no GAP_INDEX_* settings. Bungie fills the rest.
 *      That step has a time limit per build; games left over stay pending and are retried.
 * Logs only which account was processed (id, games, partners, ms, Bungie calls). No visitor data exists here.
 */
import path from 'path';
import { loadPlayedWithConfig, PartnerRow, PlayedWithConfig, PlayedWithService, PlayerInstance, ScanProgressFn, KNOWN_BOT_IDS } from '../services/played-with.service';
import { pickNext, SummaryStore, QueueItem, BuildProgress } from '../services/played-with-summary.store';
import { AccountSummary, AccountSummaryBuilder, pendingCapCount, readAccountSummary, writeAccountSummary } from '../services/played-with-account';
import { accountInfo, bungieKey, BungieLite, fetchMissing, historyAbove, PostArchiveStore } from '../services/post-archive';
import { D2_PW_RULES, decideSlimD2, pendingCapDue } from '../services/d2-roster-caps';
import { D2_CAP_TIME_BUDGET_MS, fetchBungieTimes } from '../services/d2-roster-times';
import { isSocialHubActivity } from '../utils/social-hubs';
import { D1IndexMaintenance, openD1Worker, readD1Seeds } from './d1-played-with.worker';

const env = process.env;
/** Archive API base. Read at call time so a rebuild script can set PLAYED_WITH_SUMMARY_API after this module loads. */
export function summaryApiBase(override?: string): string {
  return (override || env.PLAYED_WITH_SUMMARY_API || 'http://127.0.0.1:3001').replace(/\/$/, '');
}
const REFRESH_MS = (Number(env.PLAYED_WITH_REFRESH_HOURS) || 168) * 3600_000;
const IDLE_MS = Number(env.PLAYED_WITH_IDLE_MS) || 30_000;
const NAME_TOP = Math.max(0, Number(env.PLAYED_WITH_NAME_TOP ?? 2000));
const PARALLEL = Math.max(1, Math.min(20, Number(env.PLAYED_WITH_BUNGIE_PARALLEL) || 10));
const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), msg, ...extra }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const httpFetch = (u: string): Promise<{ ok: boolean; status: number; json(): Promise<any> }> =>
  (globalThis as any).fetch(u);

export { bungieKey };

/** D2 archive games of one account (D1 counted separately: the Played With index is D2 only). */
export async function loadAccountGames(id: string, apiBase?: string): Promise<{ instances: PlayerInstance[]; maxIid: bigint; d1Games: number }> {
  const api = summaryApiBase(apiBase);
  const get = async (game: string) => {
    const r = await httpFetch(`${api}/players/${id}/activities?limit=100000&includePartial=1&game=${game}`);
    if (r.status === 404) return { activities: [], partialInstanceIds: [] };
    if (!r.ok) throw new Error(`activities ${id}: HTTP ${r.status}`);
    return r.json();
  };
  const j = await get('D2');
  const seen = new Set<string>(); const instances: PlayerInstance[] = []; let maxIid = 0n;
  const rows = [...(j.activities || []).filter((a: any) => (a.game ?? 'D2') === 'D2'), ...((j.partialInstanceIds || []) as unknown[]).map((x) => ({ instanceId: x }))];
  for (const a of rows) {
    const k = String(a.instanceId ?? a.instance_id); if (!/^\d+$/.test(k) || seen.has(k)) continue;
    seen.add(k); if (BigInt(k) > maxIid) maxIid = BigInt(k);
    // Same D2 social rule as activity counts. Compact rows with hash 0 stay; the band scan drops hub rows.
    const hash = Number(a.activityHash ?? a.activity_hash);
    if (Number.isFinite(hash) && hash > 0 && isSocialHubActivity({ mode: a.mode, activity_hash: hash }, 'D2')) continue;
    instances.push({ instanceId: k, durationSeconds: Number(a.durationSeconds ?? a.duration_seconds) || 0, period: a.period });
  }
  const d1 = await get('D1');
  const d1Games = new Set((d1.activities || []).filter((a: any) => a.game === 'D1').map((a: any) => String(a.instanceId ?? a.instance_id))).size;
  return { instances, maxIid, d1Games };
}

export interface BuildDeps { svc: PlayedWithService; cfg: PlayedWithConfig; dir: string; bungie: BungieLite | null; post: PostArchiveStore }

/**
 * Decide whether an existing v2 summary needs a full archive-extension rebuild.
 *
 * Rule: `archiveBuiltMaxIidExclusive` records the `cfg.compactMaxIid` the archive portion
 * was actually scanned against (never overwritten on incremental refresh). Rebuild when:
 *  - `archiveBuiltMaxIidExclusive` is missing / non-finite (legacy summaries written before
 *    this marker was added: previously, incremental refreshes stamped the new
 *    `coverage.archiveMaxIidExclusive` while keeping stale archive totals, so legacy summaries
 *    cannot be trusted without rebuilding once and recording the marker), or
 *  - `archiveBuiltMaxIidExclusive < compactMaxIid`, or
 *  - `coverage.archiveMaxIidExclusive` is missing / lower than `compactMaxIid`.
 */
export function needsArchiveRebuild(
  prev: AccountSummary,
  compactMaxIid: number
): { rebuild: boolean; builtAgainst: number | null } {
  const built = prev.archiveBuiltMaxIidExclusive;
  if (typeof built !== 'number' || !Number.isFinite(built)) {
    return { rebuild: true, builtAgainst: null };
  }
  if (built < compactMaxIid) {
    return { rebuild: true, builtAgainst: built };
  }
  const covMax = (prev.coverage as { archiveMaxIidExclusive?: unknown } | null | undefined)?.archiveMaxIidExclusive;
  if (typeof covMax !== 'number' || !Number.isFinite(covMax) || covMax < compactMaxIid) {
    return { rebuild: true, builtAgainst: built };
  }
  return { rebuild: false, builtAgainst: built };
}

/** Build (or incrementally refresh) one account summary. Returns the written summary. */
export async function buildAccount(
  deps: BuildDeps,
  it: Pick<QueueItem, 'key' | 'membershipType'>,
  progress: (p: Omit<BuildProgress, 'updatedAt'>, force?: boolean) => void,
  opts?: { forceFullRebuild?: boolean; apiBase?: string }
): Promise<AccountSummary> {
  const id = it.key; const { svc, cfg, dir, bungie, post } = deps;
  const prev = readAccountSummary(dir, id);
  const base = { accountsTotal: 1, accountsLoaded: 0, games: 0 };
  let b: AccountSummaryBuilder; let coverage: any; let archiveMaxIid: string; let archiveGames: number; let d1Games: number;
  let archiveBuiltMaxIidExclusive: number;
  const hasV2 = !!(prev && prev.v === 2);
  const rebuildCheck = hasV2 ? needsArchiveRebuild(prev, cfg.compactMaxIid) : null;
  const rulesStale = !!(prev && prev.d2Rules !== D2_PW_RULES);
  const forceFullRebuild = opts?.forceFullRebuild === true || rulesStale;
  const old = prev ? AccountSummaryBuilder.fromSummary(prev) : null;
  let pendingCaps = [...(prev?.d2PendingCaps || [])];
  let pendingTries = { ...(prev?.d2PendingCapTries || {}) };
  // One time limit covers every over-cap time lookup in this build, archive games and newer games together.
  let capTimeLeft = cfg.capTimeBudgetMs ?? D2_CAP_TIME_BUDGET_MS;
  const scanProgress: ScanProgressFn = (p) => progress({ ...base, ...p }, p.stage === 'ranking' || (p.stage === 'cap_times' && p.batchesDone === 0));
  const isArchiveRebuild = !!(rebuildCheck && rebuildCheck.rebuild) || (hasV2 && forceFullRebuild);
  if (hasV2 && !isArchiveRebuild) {
    b = old!;
    ({ coverage, archiveMaxIid, archiveGames, d1Games } = prev);
    // Preserve the marker recorded when the archive was actually scanned.
    archiveBuiltMaxIidExclusive = prev.archiveBuiltMaxIidExclusive as number;
    base.accountsLoaded = 1; base.games = prev.games;
    const due = pendingCaps.filter((iid) => pendingCapDue(pendingTries[iid]));
    if (due.length) {
      // The games are already in the summary with their own time. Only the rosters are read again.
      const scan = await svc.scanRosters([id], due.map((instanceId) => ({ instanceId, durationSeconds: 0 })), scanProgress, 'D2', { bungie });
      capTimeLeft -= scan.capTimeMs || 0;
      // Only a real decision replaces partners. A game that could not be read stays pending.
      const decided = new Set(scan.decidedGames || []);
      const byGame = new Map<string, Array<{ mid: string; name: string | null }>>();
      for (const [iid, mid, nm] of scan.rows) {
        const list = byGame.get(iid) || [];
        list.push({ mid, name: nm });
        byGame.set(iid, list);
      }
      const nowIso = new Date().toISOString();
      for (const iid of due) {
        const tried = pendingTries[iid] || { attempts: 0, lastTriedAt: '' };
        pendingTries[iid] = { attempts: tried.attempts + 1, lastTriedAt: nowIso };
        if (!decided.has(iid)) continue;
        b.replacePartners(iid, byGame.get(iid) || []);
        delete pendingTries[iid];
      }
      pendingCaps = pendingCaps.filter((iid) => !decided.has(iid));
    }
  } else {
    if (forceFullRebuild) {
      log('forced full rebuild', { key: id, reason: 'd2-social-parity' });
    } else if (isArchiveRebuild) {
      log('archive extension rebuild', { key: id, builtAgainst: rebuildCheck!.builtAgainst, compactMaxIid: cfg.compactMaxIid });
    }
    progress({ stage: 'loading_games', ...base }, true);
    const loaded = await loadAccountGames(id, opts?.apiBase);
    base.accountsLoaded = 1; base.games = loaded.instances.length;
    progress({ stage: 'loading_games', ...base }, true);
    const scan = await svc.scanRosters([id], loaded.instances, scanProgress, 'D2', { bungie });
    capTimeLeft -= scan.capTimeMs || 0;
    b = new AccountSummaryBuilder(id);
    for (const i of loaded.instances) b.addGame(i.instanceId, i.durationSeconds, i.period ? new Date(i.period).toISOString().replace(/\.\d{3}Z$/, 'Z') : '');
    for (const [iid, mid, nm, per] of scan.rows) b.addRow(iid, mid, nm, per);
    // Times still missing: keep partners the previous summary already credited for that game.
    if (old) {
      for (const iid of scan.pendingCaps || []) {
        if (!b.hasGame(iid)) continue;
        for (const p of old.partnersOf(iid)) b.addRow(iid, p.mid, p.name);
      }
    }
    pendingCaps = scan.pendingCaps || [];
    const triedAt = new Date().toISOString();
    const nextTries: Record<string, { attempts: number; lastTriedAt: string }> = {};
    for (const iid of pendingCaps) {
      const prevTry = rulesStale ? undefined : pendingTries[iid];
      nextTries[iid] = { attempts: (prevTry?.attempts || 0) + 1, lastTriedAt: triedAt };
    }
    pendingTries = nextTries;
    coverage = scan.coverage || {};
    archiveMaxIid = String(loaded.maxIid); archiveGames = loaded.instances.length; d1Games = loaded.d1Games;
    archiveBuiltMaxIidExclusive = cfg.compactMaxIid;
  }

  // Bungie step: games newer than the archive (or than this account's saved newest game).
  // On an archive-extension rebuild, reset Bungie state from the old boundary so games now
  // inside the extended archive are not counted as Bungie-filled or re-fetched.
  let bungieTopIid = isArchiveRebuild ? '0' : (prev?.bungieTopIid || '0');
  let bungieGames = isArchiveRebuild ? 0 : (prev?.bungieGames || 0);
  let missing = new Set<string>(isArchiveRebuild ? [] : (prev?.bungieMissing || []));
  let bungieStatus: string = 'skipped_no_key'; let mType = it.membershipType || prev?.membershipType; let name = prev?.name;
  const bots = new Set(cfg.excludeIds || KNOWN_BOT_IDS);
  if (bungie) {
    try {
      const info = await accountInfo(bungie, id, mType);
      mType = info.membershipType; if (info.name) name = info.name;
      const cutoff = BigInt(Math.floor(cfg.compactMaxIid)) - 1n;
      const floor = BigInt(bungieTopIid) > cutoff ? BigInt(bungieTopIid) : cutoff;
      progress({ stage: 'bungie_history', ...base, bungieGames }, true);
      const hist = await historyAbove(bungie, info, id, floor);
      const ids = [...new Set([...hist.map((h) => h.instanceId), ...missing])];
      progress({ stage: 'bungie_pgcrs', ...base, bungieGames: hist.length, pgcrsDone: 0, pgcrsTotal: ids.length }, true);
      const failed = new Set(await fetchMissing(bungie, post, ids, PARALLEL, (d, t) => progress({ stage: 'bungie_pgcrs', ...base, bungieGames: hist.length, pgcrsDone: d, pgcrsTotal: t })));
      const histById = new Map(hist.map((h) => [h.instanceId, h]));
      // Reports cached before times were stored: ask once more, only for games that times would decide.
      const untimed = ids.filter((iid) => {
        const g = post.get(iid);
        return !!g && !g.t && decideSlimD2(g, bots).kind === 'pending';
      });
      if (untimed.length && capTimeLeft > 0) {
        let timed = 0;
        const report = () => scanProgress({ stage: 'cap_times', batchesDone: timed, batchesTotal: untimed.length });
        report();
        await fetchBungieTimes(bungie, post, untimed, Date.now() + capTimeLeft, (slim) => { if (slim.t) timed++; report(); });
      }
      for (const iid of ids) {
        const slim = post.get(iid); if (!slim) continue;
        const decision = decideSlimD2(slim, bots);
        if (decision.kind === 'pending') {
          // Keep the account's own game and any partners already credited. Retry times later.
          if (!b.hasGame(iid)) { bungieGames++; b.addGame(iid, histById.get(iid)?.durationSeconds || 0, slim.p); }
          if (old) {
            for (const p of old.partnersOf(iid)) b.addRow(iid, p.mid, p.name, slim.p);
          }
          failed.add(iid);
          continue;
        }
        if (decision.kind === 'drop') {
          // Bot and social games stay out. A farm lobby still counts as the account's own game.
          const botOrHub = slim.r.some(([mid]) => bots.has(mid)) || isSocialHubActivity({ mode: slim.m, activity_hash: slim.h }, 'D2');
          if (!botOrHub) {
            if (!b.hasGame(iid)) bungieGames++;
            b.addGame(iid, histById.get(iid)?.durationSeconds || 0, slim.p);
          }
          // Partners credited while the game was pending do not survive the drop.
          b.replacePartners(iid, []);
          failed.delete(iid);
          continue;
        }
        if (!b.hasGame(iid)) bungieGames++;
        b.addGame(iid, histById.get(iid)?.durationSeconds || 0, slim.p);
        // Replace, never add: a game that was pending may already have partners.
        const credited = decision.partners;
        b.replacePartners(iid, slim.r
          .filter(([mid]) => credited === 'all' || credited.has(mid))
          .map(([mid, nm]) => ({ mid, name: nm })));
        if (BigInt(iid) > BigInt(bungieTopIid)) bungieTopIid = iid;
      }
      for (const h of hist) if (BigInt(h.instanceId) > BigInt(bungieTopIid) && !failed.has(h.instanceId)) bungieTopIid = h.instanceId;
      missing = failed; bungieStatus = failed.size ? 'partial' : 'ok';
    } catch (e) {
      // Bungie has no D2 profile for this id (e.g. an unused platform membership): nothing newer to fill.
      bungieStatus = /DestinyAccountNotFound/.test(String((e as any)?.errorStatus || e)) ? 'account_not_found' : `error: ${String((e as Error).message || e)}`;
    }
  }

  // Names: the account's top partners without one get the name-range table's name at their last shared game.
  if (NAME_TOP > 0) {
    const todo = b.partnerCounts().filter((p) => !p.named).sort((x, y) => y.n - x.n).slice(0, NAME_TOP);
    const rows: Array<PartnerRow & { _i: number }> = todo.map((p) => ({ _i: p.i, membershipId: p.mid, displayName: '', activitiesTogether: p.n, timeTogetherSeconds: 0, lastPlayedTogether: p.lastPeriod || undefined }));
    if (rows.length) await svc.fillNames(rows);
    for (const r of rows) if (r.displayName) b.setName(r._i, r.displayName);
  }
  const now = new Date().toISOString();
  // Games newer than the archive wait in `missing`. Count the ones that wait on player times, not on a failed fetch.
  const pendingAll = new Set(pendingCaps);
  for (const iid of missing) {
    const slim = post.get(iid);
    if (slim && decideSlimD2(slim, bots).kind === 'pending') pendingAll.add(iid);
  }
  // `complete` is false while any game waits on player times. The archive's own answer is kept beside it, so the
  // refresh that resolves the last pending game can set it back.
  const archiveComplete = coverage?.archiveComplete ?? coverage?.complete;
  const complete = pendingAll.size ? false : archiveComplete;
  // Keep prev.builtAt for consistency with existing incremental behavior; checkedAt records this run.
  const s = b.freeze({
    membershipType: mType, name, builtAt: prev?.builtAt || now, checkedAt: now, archiveMaxIid, archiveBuiltMaxIidExclusive, bungieTopIid,
    archiveGames, bungieGames, d1Games, bungieMissing: [...missing],
    d2Rules: D2_PW_RULES,
    d2PendingCaps: pendingCaps,
    d2PendingCapTries: pendingTries,
    coverage: { ...coverage, complete, archiveComplete, archiveMaxIidExclusive: cfg.compactMaxIid, bungie: bungieStatus, bungieGames, bungieMissing: missing.size, d2PendingCaps: pendingAll.size, d1Games, d1Counted: false },
  });
  writeAccountSummary(dir, s);
  return s;
}

async function processOne(store: SummaryStore, deps: BuildDeps, it: QueueItem): Promise<void> {
  const q = store.readQueue(); const cur = q.items[it.key];
  const t0 = Date.now(); const calls0 = deps.bungie?.calls || 0;
  let lastWrite = 0;
  const setProgress = (p: Omit<BuildProgress, 'updatedAt'>, force = false) => {
    cur.progress = { ...p, updatedAt: new Date().toISOString() };
    if (force || Date.now() - lastWrite >= 2000) { lastWrite = Date.now(); store.writeQueue(q); }
  };
  const prev = readAccountSummary(deps.dir, cur.key);
  const incremental = !!(prev && prev.v === 2 && prev.d2Rules === D2_PW_RULES && !needsArchiveRebuild(prev, deps.cfg.compactMaxIid).rebuild);
  cur.status = 'running'; cur.attempts += 1; store.writeQueue(q);
  try {
    const s = await buildAccount(deps, cur, setProgress);
    Object.assign(cur, { status: 'done', builtAt: s.builtAt, checkedAt: s.checkedAt, games: s.games, maxInstanceId: s.bungieTopIid !== '0' ? s.bungieTopIid : s.archiveMaxIid, partners: s.pids.length, bungieGames: s.bungieGames, bungieTopIid: s.bungieTopIid, membershipType: s.membershipType, error: undefined, attempts: 0, progress: undefined });
    if (!incremental) cur.buildMs = Date.now() - t0;
    log(incremental ? 'refreshed' : 'built', { key: cur.key, source: cur.source, games: s.games, bungieGames: s.bungieGames, d1Games: s.d1Games, partners: s.pids.length, d2PendingCaps: pendingCapCount(s), ms: Date.now() - t0, bungieCalls: (deps.bungie?.calls || 0) - calls0, bungie: (s.coverage as any).bungie });
  } catch (e) {
    cur.error = String(e); cur.progress = undefined; cur.status = cur.attempts >= 3 ? 'failed' : 'pending';
    log('build failed', { key: cur.key, attempts: cur.attempts, error: cur.error });
    if (/fetch failed|ECONNREFUSED|ECONNRESET|HTTP 5\d\d/.test(cur.error)) { cur.attempts -= 1; cur.status = 'pending'; store.writeQueue(q); throw e; }
  }
  store.writeQueue(q);
}

async function main(): Promise<void> {
  const dir = (env.PLAYED_WITH_SUMMARY_DIR || '').trim();
  const cfg = loadPlayedWithConfig();
  if (!dir || !cfg) { log('PLAYED_WITH_SUMMARY_DIR and a PLAYED_WITH index root are required'); process.exit(2); }
  const store = new SummaryStore(dir); store.ensure();
  const key = bungieKey();
  const post = new PostArchiveStore((env.PLAYED_WITH_POST_ARCHIVE_DIR || '').trim() || path.join(path.dirname(path.resolve(dir)), 'pgcr_post_archive'));
  log('worker start', { api: summaryApiBase(), refreshHours: REFRESH_MS / 3600_000, bungie: !!key, postArchive: post.root });
  const d1Enabled = !!cfg.d1Roots?.length && !/^(0|false|off)$/i.test(env.D1_PLAYED_WITH_WORKER || '');
  let d1: Awaited<ReturnType<typeof openD1Worker>> | null = null;
  const d1Index = new D1IndexMaintenance(cfg);
  let d1RetryAt = 0;
  for (;;) {
    let d1Worked = false;
    if (d1Enabled && Date.now() >= d1RetryAt) {
      try {
        d1Index.check();
        if (!d1 && readD1Seeds(dir).length) d1 = await openD1Worker(cfg, dir);
        if (d1) d1Worked = await d1.worker.runNext();
      } catch (e) {
        log('D1 worker failed, retrying later', { error: String(e) });
        d1RetryAt = Date.now() + Math.max(IDLE_MS, 60_000);
      }
    }
    const q = store.readQueue(); const added = store.ingest(q); store.writeQueue(q);
    if (added) log('enqueued', { added });
    const it = pickNext(q, REFRESH_MS);
    if (!it) {
      if (!d1Worked) await sleep(IDLE_MS);
      continue;
    }
    const svc = new PlayedWithService(cfg);
    const deps: BuildDeps = { svc, cfg, dir, bungie: key ? new BungieLite(key) : null, post };
    try { await processOne(store, deps, it); }
    catch (e) {
      log('archive API unreachable, waiting', { key: it.key, error: String(e) });
      await sleep(Math.max(IDLE_MS, 60_000));
    } finally { await svc.close(); }
  }
}

if (require.main === module) main().catch((e) => { log('fatal', { error: String(e) }); process.exit(1); });
