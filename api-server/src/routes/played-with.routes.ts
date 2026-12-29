import { Router, Request, Response } from 'express';
import { ArchiveService } from '../services/archive.service';
import { PartnerRow, PlayedWithResult, PlayedWithService, PlayerInstance } from '../services/played-with.service';
import { logger } from '../utils/logger';
import { isSocialHubActivity } from '../utils/social-hubs';
import { buildD1Summary, compareD1PartnerTies, d1FillFromArchive } from '../services/d1-played-with-builder';
import { loadConfig } from '../utils/config';
import { SummaryStore, summaryKey } from '../services/played-with-summary.store';
import { PartnerNameRefresher } from '../services/partner-name-refresh.service';
import { AccountSummary, mergeAccounts, pendingCapCount, readAccountSummary } from '../services/played-with-account';
import { D2_PW_RULES } from '../services/d2-roster-caps';
import { PRIVATE_GUARDIAN } from '../services/played-with.service';
import { d1CoverageCaveat } from '../utils/d1-roots';
import { buildPlayedWithRosters } from '../services/played-with-rosters';
import {
  D1_PW_CACHE_CEILING,
  D1_PW_WAIT_MS,
  d1AccountCacheKey,
  d1PlayedWithJobs,
  d1RootsFingerprint,
  type D1PlayedWithCached,
  type D1PlayedWithAccountRow,
  type D1Job,
} from '../services/d1-played-with-jobs';

const STALE_MS = Number(process.env.PLAYED_WITH_STALE_MINUTES || 60) * 60_000;
const PLATFORM: Record<number, string> = { 1: 'Xbox', 2: 'PSN', 3: 'Steam', 4: 'Blizzard', 5: 'Stadia', 6: 'Epic' };

/**
 * POST /played-with/stats { membershipIds: string[], limit?: number }
 * -> { partners, coverage, pending }.
 * A full lookup for a veteran account reads thousands of bands (minutes on HDD), so it runs as a
 * background job: the first call waits up to WAIT_MS, then returns { pending: true, partners: [] }
 * and the client polls the same call; finished results are cached for CACHE_MS.
 * coverage.complete=false means some games are in bands not built yet (or above the index),
 * so the client should fill from Bungie.
 */
const WAIT_MS = Number(process.env.PLAYED_WITH_WAIT_MS || 20_000);
const CACHE_MS = Number(process.env.PLAYED_WITH_CACHE_MS || 6 * 3600_000);
const MAX_JOBS = 200;

interface Job { started: number; finished?: number; result?: PlayedWithResult; error?: string; promise: Promise<void> }

let d1Recovery: (() => void) | null = null;

/** Requeue D1 Played With jobs that a previous API process did not finish. */
export function recoverD1PlayedWithJobs(): void {
  d1Recovery?.();
}

export function createPlayedWithRouter(archive: ArchiveService, pw: PlayedWithService, summaries?: SummaryStore | null, names?: PartnerNameRefresher | null): Router {
  const router = Router();
  const jobs = new Map<string, Job>();

  /**
   * @param scanIds accounts whose games are counted (the `include` subset on the per-account path)
   * @param excludeIds every looked-up own account — still excluded from partners even when not scanned
   * @param sortBy 'total' or one scanned membership id (ranked before LIMIT, same as mergeAccounts)
   */
  const startJob = (key: string, scanIds: string[], excludeIds: string[], limit: number, game?: 'D1' | 'D2', sortBy?: string): Job => {
    const job: Job = { started: Date.now(), promise: Promise.resolve() };
    job.promise = (async () => {
      try {
        const instances: PlayerInstance[] = [];
        for (const mid of scanIds) {
          const r = await archive.getPlayerActivitiesMultiTier(mid, { limit: 1_000_000, game });
          for (const a of r.activities) {
            // Skip social hubs before planning band reads (rows with real mode/hash). Compact-only rows
            // come back as mode 0 / hash 0 and are kept here; the band scan drops their hub rows (HUB_CLAUSE).
            if (isSocialHubActivity(a, a.game === 'D1' || a.game === 'D2' ? a.game : (game === 'D1' ? 'D1' : 'D2'))) continue;
            instances.push({
              instanceId: String(a.instance_id),
              durationSeconds: Number(a.duration_seconds) || 0,
              period: a.period,
              sourceMembershipId: mid,
            });
          }
        }
        job.result = await pw.getPartners(excludeIds, instances, limit, undefined, game, sortBy);
      } catch (error) {
        job.error = String(error);
        logger.error('Played With job failed', { key, error: job.error });
      } finally {
        job.finished = Date.now();
      }
    })();
    if (jobs.size >= MAX_JOBS) {
      const oldest = [...jobs.entries()].filter(([, j]) => j.finished).sort((a, b) => a[1].started - b[1].started)[0];
      if (oldest) jobs.delete(oldest[0]);
    }
    jobs.set(key, job);
    return job;
  };

  const refreshAsked = new Map<string, number>();

  /**
   * v2: one summary per account, merged on request. Body: membershipIds (all looked-up accounts, max 10),
   * include (subset to count; default all), sortBy ('total' or one membership id), limit, game (optional).
   */
  const servePerAccount = async (req: Request, res: Response, store: SummaryStore, ids: string[], limit: number) => {
    const body = (req.body || {}) as { include?: unknown; sortBy?: unknown; game?: unknown };
    const game = body.game === 'D1' || body.game === 'D2' ? body.game : undefined;

    // D1 uses archive activity lists + pw parquet roots (not the D2 summary store).
    // Available only when D1_PLAYED_WITH_ROOTS is configured — otherwise the site stays silent.
    if (game === 'D1') {
      return serveD1PlayedWith(req, res, ids, limit);
    }
    const include = Array.isArray(body.include) ? ids.filter((x) => (body.include as unknown[]).map(String).includes(x)) : ids;
    const sortBy = typeof body.sortBy === 'string' && include.includes(body.sortBy) ? body.sortBy : 'total';
    const t0 = Date.now();
    const sums = new Map<string, AccountSummary>();
    const toQueue: string[] = []; const toRefresh: string[] = [];
    const accounts = ids.map((id) => {
      const s = readAccountSummary(store.dir, id);
      const st = store.status(id);
      if (s) {
        sums.set(id, s);
        const due = Date.now() - Date.parse(s.checkedAt) > STALE_MS;
        const rulesStale = s.d2Rules !== D2_PW_RULES;
        if ((due || rulesStale) && Date.now() - (refreshAsked.get(id) || 0) > STALE_MS) { refreshAsked.set(id, Date.now()); toRefresh.push(id); }
        return { id, name: s.name || null, membershipType: s.membershipType ?? null, platform: PLATFORM[s.membershipType || 0] || null, game: 'D2', status: 'ready',
          refreshing: st.status === 'running' || (st.status === 'pending' && (due || rulesStale)), games: s.games, archiveGames: s.archiveGames, bungieGames: s.bungieGames, d1Games: s.d1Games,
          builtAt: s.builtAt, checkedAt: s.checkedAt, included: include.includes(id), bungie: (s.coverage as any)?.bungie ?? null };
      }
      // Queue says "done" from a pre-v2 (legacy combined) build, but summaries/acct/<id>.json.gz
      // is missing — First Played only exists on the v2 path. Force a refresh rebuild for included
      // accounts only (unchecked/excluded accounts stay out of the rebuild + index fill).
      if (st.status === 'done') {
        if (!include.includes(id)) {
          return { id, name: null, membershipType: null, platform: null, game: 'D2', status: 'queued', position: null, progress: null, included: false };
        }
        toRefresh.push(id);
        return { id, name: null, membershipType: null, platform: null, game: 'D2', status: 'queued', position: st.position, progress: st.progress ?? null, included: true };
      }
      if (st.status === 'requested' || st.status === 'failed') toQueue.push(id);
      return { id, name: null, membershipType: null, platform: null, game: 'D2', status: st.status === 'running' ? 'building' : 'queued', position: st.position, progress: st.progress ?? null, included: include.includes(id) };
    });
    if (toQueue.length) store.request(toQueue, 'lookup');
    if (toRefresh.length) store.request([...new Set(toRefresh)], 'refresh');
    const ready = include.filter((id) => sums.has(id)).map((id) => sums.get(id)!);
    const building = accounts.filter((a) => a.status !== 'ready');
    if (!ready.length) {
      // Fallback while per-account builds run: an older combined summary for exactly these accounts.
      // Those Oct-2026 files only store lastPlayedTogether — never firstPlayedTogether (PR #50).
      // Legacy lists are ordered by aggregate total only — skip them when sortBy is account-specific.
      const accountSort = sortBy !== 'total';
      const legacy = !accountSort ? store.readSummary(summaryKey(ids)) : null;
      const legacyPartners = legacy
        ? (legacy.partners as PartnerRow[]).slice(0, limit).map((p) => ({ ...p }))
        : [];
      const legacyHasFirst = legacyPartners.some((p) => !!p.firstPlayedTogether);
      if (legacy && legacyHasFirst) {
        const nameRefresh = names ? await names.refresh(legacyPartners) : undefined;
        return res.json({ pending: false, partial: true, source: 'summary', builtAt: legacy.builtAt, games: legacy.games, partners: legacyPartners, coverage: legacy.coverage, accounts, nameRefresh, sortBy });
      }
      // Prefer a live index lookup (now includes firstPlayed) over last-only legacy dashes.
      // Scan only `include` (parity with mergeAccounts); exclude every looked-up id from partners.
      // Cache key is isolated from the no-summary job keys and from other include / sortBy subsets.
      if (pw && include.length) {
        const key = `firstfill|${ids.join(',')}|incl=${include.join(',')}|sort=${sortBy}|${limit}|${game || ''}`;
        let job = jobs.get(key);
        if (job && job.finished && (job.error || Date.now() - job.finished > CACHE_MS)) {
          jobs.delete(key);
          job = undefined;
        }
        if (!job) job = startJob(key, include, ids, limit, game, sortBy);
        if (!job.finished) {
          await Promise.race([job.promise, new Promise((r) => setTimeout(r, WAIT_MS))]);
        }
        if (!job.finished) {
          return res.status(202).json({
            pending: true, queued: true, status: 'running', position: null, progress: null,
            accounts, partners: [], elapsedMs: Date.now() - job.started, sortBy,
            note: 'Rebuilding Played With so First Played dates are available',
          });
        }
        if (!job.error && job.result?.partners?.length) {
          const partners = job.result.partners.map((p) => ({ ...p }));
          const nameRefresh = names ? await names.refresh(partners) : undefined;
          for (const p of partners) if (!p.displayName) { p.displayName = PRIVATE_GUARDIAN; p.nameSource = 'private'; }
          return res.json({
            pending: false, partial: true, source: 'index', games: job.result.coverage?.coveredInstances ?? partners.length,
            partners, coverage: job.result.coverage, accounts, nameRefresh, sortBy, ms: (job.finished || Date.now()) - job.started,
          });
        }
      }
      if (legacy) {
        // Last resort: keep the list visible (Last Played only) while v2 rebuilds.
        const nameRefresh = names ? await names.refresh(legacyPartners) : undefined;
        return res.json({ pending: false, partial: true, source: 'summary', builtAt: legacy.builtAt, games: legacy.games, partners: legacyPartners, coverage: legacy.coverage, accounts, nameRefresh, sortBy });
      }
      const b = building.find((a) => a.status === 'building') || building[0];
      return res.status(202).json({ pending: true, queued: true, status: b?.status === 'building' ? 'running' : 'pending', position: (b as any)?.position ?? null, progress: (b as any)?.progress ?? null, accounts, partners: [], sortBy });
    }
    const merged = mergeAccounts(ready, ids, limit, sortBy);
    const partners = merged.partners;
    const mergeMs = Date.now() - t0;
    const unnamed = partners.filter((p) => !p.displayName);
    if (unnamed.length && pw?.fillNames) {
      const rows: PartnerRow[] = unnamed.slice(0, 200).map((p) => ({ membershipId: p.membershipId, displayName: '', activitiesTogether: p.activitiesTogether, timeTogetherSeconds: p.timeTogetherSeconds, firstPlayedTogether: p.firstPlayedTogether, firstInstanceId: p.firstInstanceId, lastPlayedTogether: p.lastPlayedTogether, lastInstanceId: p.lastInstanceId }));
      try { await pw.fillNames(rows); } catch (e) { logger.debug('Played With name fill failed', { error: String(e) }); }
      rows.forEach((r, i) => { if (r.displayName) { unnamed[i].displayName = r.displayName; unnamed[i].nameSource = r.nameSource; } });
    }
    const nameRefresh = names ? await names.refresh(partners as unknown as PartnerRow[]) : undefined;
    for (const p of partners) if (!p.displayName) { p.displayName = PRIVATE_GUARDIAN; p.nameSource = 'private'; }
    const sum = (k: 'd1Games' | 'bungieGames') => ready.reduce((n, s) => n + (s[k] || 0), 0);
    const d2PendingCaps = ready.reduce((n, s) => n + pendingCapCount(s), 0);
    const coverage = {
      complete: d2PendingCaps === 0 && ready.length === include.length && ready.every((s) => (s.coverage as any)?.complete !== false && ['ok', 'account_not_found'].includes((s.coverage as any)?.bungie)),
      games: merged.games, bungieGames: sum('bungieGames'), d1GamesNotCounted: sum('d1Games'),
      archiveMaxIidExclusive: (ready[0].coverage as any)?.archiveMaxIidExclusive ?? null,
      uncoveredInstances: ready.reduce((n, s) => n + Number((s.coverage as any)?.uncoveredInstances || 0), 0),
      d2PendingCaps, accountsReady: ready.length, accountsIncluded: include.length,
    };
    return res.json({ pending: false, partial: ready.length < include.length, source: 'accounts', sortBy, accounts, games: merged.games, totalPartners: merged.totalPartners, partners, coverage, mergeMs, nameRefresh });
  };

  const d1ConfiguredRoots = (): string[] => {
    if (!pw || typeof pw.d1ConfiguredRoots !== 'function') return [];
    return pw.d1ConfiguredRoots();
  };

  const safeJson = (res: Response, body: unknown, status = 200) => {
    if (res.headersSent) return;
    try {
      if (status === 200) res.json(body);
      else res.status(status).json(body);
    } catch (e) {
      logger.debug('D1 Played With response write skipped', { error: String(e) });
    }
  };

  /**
   * Build one D1 account's partners from archive activity ids + pw roots.
   * Always fetches at D1_PW_CACHE_CEILING; request limit is applied when serving.
   * Prefer the Played-With-isolated activity reader (own DuckDB / lookup cache) when present.
   */
  const buildD1Account = (
    mid: string,
    rootsFp: string,
    caveat: string,
    job: D1Job,
    signal: { aborted: boolean },
    membershipType?: number | null
  ): Promise<D1PlayedWithCached> => {
    const key = d1AccountCacheKey(mid, rootsFp, membershipType);
    return buildD1Summary({
      archive,
      pw,
      mid,
      rootsFp,
      caveat,
      job,
      signal,
      previous: d1PlayedWithJobs.getCached(key),
      membershipType,
      fill: d1FillFromArchive(archive, loadConfig().bungieApiKey, d1PlayedWithJobs.directory),
    });
  };

  // Requeue D1 jobs interrupted by a restart. Called by the server at startup.
  d1Recovery = () => {
    if (!pw || typeof pw.d1PlayedWithAvailable !== 'function' || !pw.d1PlayedWithAvailable()) return;
    const rootsFp = d1RootsFingerprint(d1ConfiguredRoots());
    const caveat = typeof pw.d1CoverageNote === 'function' ? pw.d1CoverageNote() : d1CoverageCaveat(0);
    d1PlayedWithJobs.recover(rootsFp, (mid, type) => (j, signal) => buildD1Account(mid, rootsFp, caveat, j, signal, type));
  };

  /**
   * D1 Played With from configured billion roots (pw parquet). Does not enqueue D2 summary builds.
   * Gated: when no D1 roots are configured, returns available:false so the live site is unchanged.
   * Cold builds are queued (max 1–2 runners); the handler returns pending:true after a short wait
   * and never writes after headersSent / client disconnect.
   */
  const serveD1PlayedWith = async (req: Request, res: Response, ids: string[], limit: number) => {
    const caveat =
      pw && typeof pw.d1CoverageNote === 'function' ? pw.d1CoverageNote() : d1CoverageCaveat(0);
    const available = !!(pw && typeof pw.d1PlayedWithAvailable === 'function' && pw.d1PlayedWithAvailable());
    if (!available || !pw) {
      return safeJson(res, {
        pending: false,
        available: false,
        game: 'D1',
        partners: [],
        accounts: ids.map((id) => ({
          id,
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1',
          status: 'unavailable',
          included: true,
          games: 0,
        })),
        coverage: { complete: false },
        d1CoverageCaveat: caveat,
        note: 'D1 Played With roots are not configured on this API.',
      });
    }
    // Cheap probe: capability only — no archive / parquet reads.
    const body = (req.body || {}) as { include?: unknown; sortBy?: unknown; probe?: unknown };
    if (body.probe === true) {
      return safeJson(res, {
        pending: false,
        available: true,
        game: 'D1',
        partners: [],
        accounts: [],
        d1CoverageCaveat: caveat,
        probe: true,
      });
    }

    const include = Array.isArray(body.include)
      ? ids.filter((x) => (body.include as unknown[]).map(String).includes(x))
      : ids;
    const sortBy =
      typeof body.sortBy === 'string' && include.includes(body.sortBy) ? body.sortBy : 'total';
    const roots = d1ConfiguredRoots();
    const rootsFp = d1RootsFingerprint(roots);
    d1PlayedWithJobs.invalidateIfRootsChanged(rootsFp);
    // Optional per-account platform: { "<membershipId>": <membershipType> }.
    const requestedTypes = (req.body as { membershipTypes?: unknown } | undefined)?.membershipTypes;
    const typeOf = (mid: string): number | null => {
      if (!requestedTypes || typeof requestedTypes !== 'object' || Array.isArray(requestedTypes)) return null;
      const t = Number((requestedTypes as Record<string, unknown>)[mid]);
      return Number.isInteger(t) && t >= 1 && t <= 6 ? t : null;
    };
    const keyOf = (mid: string) => d1AccountCacheKey(mid, rootsFp, typeOf(mid));
    const restartFailures = new Map<string, string>();

    // Cap concurrent uncached cold builds at 3; cached accounts are always served
    // immediately so remaining accounts (>3) dequeue and build on subsequent polls.
    const MAX_COLD_BUILDS = 3;
    const cachedByMid = new Map<string, D1PlayedWithCached>();
    const uncachedIds: string[] = [];
    for (const mid of include) {
      const key = keyOf(mid);
      const hit = d1PlayedWithJobs.getCached(key);
      if (hit) {
        cachedByMid.set(mid, hit);
        // Serve the stored summary now and refresh it in the background.
        if (d1PlayedWithJobs.isStale(hit, rootsFp)) {
          d1PlayedWithJobs.refreshJob(key, mid, (j, signal) =>
            buildD1Account(mid, rootsFp, caveat, j, signal, typeOf(mid))
          );
        }
      } else {
        const failure = d1PlayedWithJobs.takeRecoveredFailure(mid, typeOf(mid));
        if (failure) restartFailures.set(mid, failure);
        else uncachedIds.push(mid);
      }
    }
    const activeUncached = uncachedIds.filter((mid) => {
      const existing = d1PlayedWithJobs.getJob(keyOf(mid));
      return existing && !existing.finished;
    });
    const remainingSlots = Math.max(0, MAX_COLD_BUILDS - activeUncached.length);
    const newColdIds = uncachedIds
      .filter((mid) => !activeUncached.includes(mid))
      .slice(0, remainingSlots);
    const scanIds = [...activeUncached, ...newColdIds];
    const deferredIds = uncachedIds.filter((mid) => !scanIds.includes(mid));

    const t0 = Date.now();
    // Decrement each waiter at most once per request. Disconnect/abort may cancel
    // an unstarted queued job; normal response finish decrements without cancelling
    // a queued build the client is polling.
    const waiterKeys: string[] = [];
    let released = false;
    const releaseAll = (cancelIfIdle: boolean) => {
      if (released) return;
      released = true;
      for (const k of waiterKeys) d1PlayedWithJobs.releaseWaiter(k, { cancelIfIdle });
    };
    req.on('aborted', () => releaseAll(true));
    res.on('finish', () => releaseAll(false));
    res.on('close', () => releaseAll(!res.writableFinished));

    const jobByMid = new Map<string, ReturnType<typeof d1PlayedWithJobs.ensureJob>>();
    const jobs = scanIds.map((mid) => {
      const key = keyOf(mid);
      waiterKeys.push(key);
      const job = d1PlayedWithJobs.ensureJob(key, mid, (j, signal) =>
        buildD1Account(mid, rootsFp, caveat, j, signal, typeOf(mid))
      );
      jobByMid.set(mid, job);
      return job;
    });

    if (jobs.length > 0) {
      await Promise.race([
        Promise.all(jobs.map((j) => j.promise)),
        new Promise((r) => setTimeout(r, D1_PW_WAIT_MS)),
      ]);
    }

    if (res.headersSent) return;

    const accounts: D1PlayedWithAccountRow[] = [];
    const ready: D1PlayedWithCached[] = [];
    let anyPending = false;
    for (const mid of include) {
      const job = jobByMid.get(mid);
      // Prefer live job result; fall back to cache (e.g. finished after disconnect of another waiter).
      const cached =
        cachedByMid.get(mid) ||
        job?.result ||
        d1PlayedWithJobs.getCached(keyOf(mid));
      if (cached) {
        const refreshing = d1PlayedWithJobs.getJob(keyOf(mid));
        const active = !!refreshing && !refreshing.finished;
        accounts.push({
          ...cached.account,
          included: true,
          ...(active ? { refreshing: true, progress: refreshing!.progress } : {}),
        });
        ready.push(cached);
      } else if (restartFailures.has(mid)) {
        accounts.push({
          id: mid,
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1',
          status: 'error',
          included: true,
          games: 0,
          error: restartFailures.get(mid),
        });
      } else if (job?.error && job.finished) {
        accounts.push({
          id: mid,
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1',
          status: 'error',
          included: true,
          games: 0,
          error: /Bungie did not return the active D1 characters/.test(job.error)
            ? 'Bungie did not return the active D1 characters. Try again later.'
            : 'D1 Played With could not be built. Try again.',
        });
      } else if (job) {
        anyPending = true;
        accounts.push({
          id: mid,
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1',
          status: job.status === 'running' ? 'building' : 'queued',
          included: true,
          games: 0,
          position: job.position,
          progress: job.progress,
        });
      } else if (deferredIds.includes(mid)) {
        // Deferred past the 3-concurrent-cold-build cap; will start automatically once a slot opens.
        anyPending = true;
        accounts.push({
          id: mid,
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1',
          status: 'queued',
          included: true,
          games: 0,
        });
      }
    }

    if (anyPending) {
      const b = accounts.find((a) => a.status === 'building') || accounts.find((a) => a.status === 'queued');
      return safeJson(
        res,
        {
          pending: true,
          available: true,
          queued: true,
          game: 'D1',
          status: b?.status === 'building' ? 'running' : 'pending',
          position: b?.position ?? null,
          progress: b?.progress ?? null,
          partners: [],
          accounts,
          sortBy,
          d1CoverageCaveat: caveat,
          elapsedMs: Date.now() - t0,
        },
        202
      );
    }

    // Merge ready per-account bags (D1 only — never touch D2 summary store).
    const byPartner = new Map<
      string,
      {
        membershipId: string;
        displayName: string;
        activitiesTogether: number;
        timeTogetherSeconds: number;
        firstPlayedTogether?: string;
        lastPlayedTogether?: string;
        firstInstanceId?: string;
        lastInstanceId?: string;
        nameSource?: string;
      }
    >();
    for (const bag of ready) {
      for (const raw of bag.partners) {
        const p = raw as {
          membershipId: string;
          displayName?: string;
          activitiesTogether?: number;
          timeTogetherSeconds?: number;
          firstPlayedTogether?: string;
          lastPlayedTogether?: string;
          firstInstanceId?: string;
          lastInstanceId?: string;
          nameSource?: string;
        };
        if (!p.membershipId || p.membershipId === '0' || ids.includes(p.membershipId)) continue;
        const cur = byPartner.get(p.membershipId);
        if (!cur) {
          byPartner.set(p.membershipId, {
            membershipId: p.membershipId,
            displayName: p.displayName || PRIVATE_GUARDIAN,
            activitiesTogether: Number(p.activitiesTogether) || 0,
            timeTogetherSeconds: Number(p.timeTogetherSeconds) || 0,
            firstPlayedTogether: p.firstPlayedTogether,
            lastPlayedTogether: p.lastPlayedTogether,
            firstInstanceId: p.firstInstanceId,
            lastInstanceId: p.lastInstanceId,
            nameSource: p.nameSource,
          });
        } else {
          cur.activitiesTogether += Number(p.activitiesTogether) || 0;
          cur.timeTogetherSeconds += Number(p.timeTogetherSeconds) || 0;
          if (
            p.firstPlayedTogether &&
            (!cur.firstPlayedTogether || p.firstPlayedTogether < cur.firstPlayedTogether)
          ) {
            cur.firstPlayedTogether = p.firstPlayedTogether;
            cur.firstInstanceId = p.firstInstanceId;
          }
          if (
            p.lastPlayedTogether &&
            (!cur.lastPlayedTogether || p.lastPlayedTogether > cur.lastPlayedTogether)
          ) {
            cur.lastPlayedTogether = p.lastPlayedTogether;
            cur.lastInstanceId = p.lastInstanceId;
          }
          if (!cur.displayName || cur.displayName === PRIVATE_GUARDIAN) {
            cur.displayName = p.displayName || cur.displayName;
          }
        }
      }
    }
    let merged = [...byPartner.values()];
    if (sortBy !== 'total' && scanIds.includes(sortBy)) {
      // Per-account sort: prefer that account's bag order (already by activities).
      const prefer = new Map(
        (ready.find((r) => r.account.id === sortBy)?.partners || []).map((p, i) => [
          String((p as { membershipId?: string }).membershipId || ''),
          i,
        ])
      );
      merged.sort((a, b) => (prefer.get(a.membershipId) ?? 9999) - (prefer.get(b.membershipId) ?? 9999));
    } else {
      merged.sort(
        (a, b) =>
          b.activitiesTogether - a.activitiesTogether ||
          b.timeTogetherSeconds - a.timeTogetherSeconds ||
          compareD1PartnerTies(a.firstPlayedTogether, a.membershipId, b.firstPlayedTogether, b.membershipId)
      );
    }
    // Single account: SQL distinct count (may exceed the ceiling list). Multi-account: distinct
    // across merged ceiling bags (shared partners counted once).
    const totalPartners =
      ready.length === 1
        ? Math.max(Number(ready[0].totalPartners) || 0, merged.length)
        : merged.length;
    const partners = merged.slice(0, limit);
    const truncated = totalPartners > partners.length;
    const games = ready.reduce((n, r) => n + r.games, 0);
    const hasInstanceCoverage = ready.every((r) => {
      const c = r.coverage as { coveredInstances?: unknown; totalInstances?: unknown } | undefined;
      return typeof c?.coveredInstances === 'number' && typeof c?.totalInstances === 'number';
    });
    const coveredInstances = hasInstanceCoverage
      ? ready.reduce((n, r) => n + Number((r.coverage as { coveredInstances: number }).coveredInstances), 0)
      : undefined;
    const totalInstances = hasInstanceCoverage
      ? ready.reduce((n, r) => n + Number((r.coverage as { totalInstances: number }).totalInstances), 0)
      : undefined;
    return safeJson(res, {
      pending: false,
      available: true,
      partial: false,
      game: 'D1',
      source: 'd1_roots',
      sortBy,
      accounts,
      partners,
      games,
      totalPartners,
      truncated,
      coverage: {
        complete: false,
        games,
        ...(hasInstanceCoverage ? { coveredInstances, totalInstances } : {}),
        d1CoverageCaveat: caveat,
      },
      d1CoverageCaveat: caveat,
      mergeMs: Date.now() - t0,
    });
  };

  /**
   * POST /played-with/peek — read-only combined partners from existing per-account summaries.
   * Never queues a build or refresh. complete:true only when every requested account is ready.
   * coverage.d2PendingCaps counts over-cap games whose player times are not known yet.
   * Older APIs 404 this route so the site stays silent instead of calling /stats.
   */
  const servePeek = async (req: Request, res: Response, store: SummaryStore, ids: string[], limit: number) => {
    const body = (req.body || {}) as { include?: unknown; sortBy?: unknown; game?: unknown };
    const game = body.game === 'D1' || body.game === 'D2' ? body.game : undefined;
    if (game === 'D1') {
      return res.status(501).json({
        error: 'D1 Played With not supported on per-account route',
        complete: false,
        partners: [],
      });
    }
    const include = Array.isArray(body.include)
      ? ids.filter((x) => (body.include as unknown[]).map(String).includes(x))
      : ids;
    const sortBy =
      typeof body.sortBy === 'string' && include.includes(body.sortBy) ? body.sortBy : 'total';
    const sums = new Map<string, AccountSummary>();
    const accounts = ids.map((id) => {
      const s = readAccountSummary(store.dir, id);
      if (s) {
        sums.set(id, s);
        return {
          id,
          name: s.name || null,
          membershipType: s.membershipType ?? null,
          platform: PLATFORM[s.membershipType || 0] || null,
          game: 'D2' as const,
          status: 'ready' as const,
          included: include.includes(id),
          games: s.games,
        };
      }
      return {
        id,
        name: null,
        membershipType: null,
        platform: null,
        game: 'D2' as const,
        status: 'missing' as const,
        included: include.includes(id),
      };
    });
    // Peek never touches store.request / the build queue.
    const ready = include.filter((id) => sums.has(id)).map((id) => sums.get(id)!);
    if (ready.length < include.length || ready.length === 0) {
      return res.json({
        complete: false,
        pending: false,
        partial: true,
        source: 'peek',
        accounts,
        partners: [],
        sortBy,
      });
    }
    const merged = mergeAccounts(ready, ids, limit, sortBy);
    const partners = merged.partners;
    const unnamed = partners.filter((p) => !p.displayName);
    if (unnamed.length && pw?.fillNames) {
      const rows: PartnerRow[] = unnamed.slice(0, 200).map((p) => ({
        membershipId: p.membershipId,
        displayName: '',
        activitiesTogether: p.activitiesTogether,
        timeTogetherSeconds: p.timeTogetherSeconds,
        firstPlayedTogether: p.firstPlayedTogether,
        firstInstanceId: p.firstInstanceId,
        lastPlayedTogether: p.lastPlayedTogether,
        lastInstanceId: p.lastInstanceId,
      }));
      try {
        await pw.fillNames(rows);
      } catch (e) {
        logger.debug('Played With peek name fill failed', { error: String(e) });
      }
      rows.forEach((r, i) => {
        if (r.displayName) {
          unnamed[i].displayName = r.displayName;
          unnamed[i].nameSource = r.nameSource;
        }
      });
    }
    for (const p of partners) {
      if (!p.displayName) {
        p.displayName = PRIVATE_GUARDIAN;
        p.nameSource = 'private';
      }
    }
    const d2PendingCaps = ready.reduce((n, s) => n + pendingCapCount(s), 0);
    return res.json({
      complete: true,
      pending: false,
      partial: false,
      source: 'peek',
      coverage: {
        complete: d2PendingCaps === 0 && ready.every((s) => (s.coverage as any)?.complete !== false && ['ok', 'account_not_found'].includes((s.coverage as any)?.bungie)),
        d2PendingCaps,
      },
      accounts,
      partners,
      games: merged.games,
      totalPartners: merged.totalPartners,
      sortBy,
    });
  };

  /**
   * GET /played-with/capabilities — cheap probe (no archive / parquet reads).
   * Site uses this once per session to decide whether to show the D1 Played With section.
   */
  router.get('/capabilities', (_req: Request, res: Response) => {
    const available = !!(pw && typeof pw.d1PlayedWithAvailable === 'function' && pw.d1PlayedWithAvailable());
    const coverageNote =
      pw && typeof pw.d1CoverageNote === 'function' ? pw.d1CoverageNote() : d1CoverageCaveat(0);
    return res.json({
      d1: { available, coverageNote },
    });
  });

  /** GET /played-with/d1-jobs — read-only, anonymous status of in-flight and recent D1 jobs. */
  router.get('/d1-jobs', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ game: 'D1', jobs: d1PlayedWithJobs.publicStatus() });
  });

  router.post('/peek', async (req: Request, res: Response) => {
    const body = (req.body || {}) as { membershipIds?: unknown; limit?: unknown; game?: unknown };
    const ids = Array.isArray(body.membershipIds)
      ? [...new Set(body.membershipIds.map(String).filter((s) => /^\d{1,20}$/.test(s)))].sort().slice(0, 10)
      : [];
    if (!ids.length) return res.status(400).json({ error: 'membershipIds required' });
    const limit = Math.max(1, Math.min(5000, Number(body.limit) || 500));
    if (!summaries) {
      // No summary store → cannot peek without queueing; stay incomplete.
      return res.json({ complete: false, partners: [], accounts: [], source: 'peek' });
    }
    return servePeek(req, res, summaries, ids, limit);
  });

  router.post('/stats', async (req: Request, res: Response) => {
    const body = (req.body || {}) as { membershipIds?: unknown; limit?: unknown; game?: unknown };
    const ids = Array.isArray(body.membershipIds)
      ? [...new Set(body.membershipIds.map(String).filter((s) => /^\d{1,20}$/.test(s)))].sort().slice(0, 10)
      : [];
    if (!ids.length) return res.status(400).json({ error: 'membershipIds required' });
    const limit = Math.max(1, Math.min(5000, Number(body.limit) || 500));
    const game = body.game === 'D1' || body.game === 'D2' ? body.game : undefined;
    // D1 always uses archive roots (gated available:false when none configured) — never the D2 summary store / legacy job.
    if (game === 'D1') {
      return serveD1PlayedWith(req, res, ids, limit);
    }
    if (summaries) return servePerAccount(req, res, summaries, ids, limit);
    const key = `${ids.join(',')}|${limit}|${game || ''}`;
    let job = jobs.get(key);
    if (job && job.finished && (job.error || Date.now() - job.finished > CACHE_MS)) {
      jobs.delete(key);
      job = undefined;
    }
    if (!job) job = startJob(key, ids, ids, limit, game);
    if (!job.finished) {
      await Promise.race([job.promise, new Promise((r) => setTimeout(r, WAIT_MS))]);
    }
    if (!job.finished) {
      return res.status(202).json({ pending: true, partners: [], elapsedMs: Date.now() - job.started });
    }
    if (job.error || !job.result) return res.status(500).json({ error: 'played with lookup failed' });
    const partners = job.result.partners.map((p) => ({ ...p }));
    const nameRefresh = names ? await names.refresh(partners) : undefined;
    return res.json({ pending: false, ...job.result, partners, ms: job.finished - job.started, nameRefresh });
  });

  /**
   * POST /played-with/rosters
   * Body: { membershipIds, instanceIds?, fireteamInstanceIds? }
   * PvE from AccountSummary.g; PvP/Gambit from archive fireteam_id. No worker enqueue.
   */
  router.post('/rosters', async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      membershipIds?: unknown;
      instanceIds?: unknown;
      fireteamInstanceIds?: unknown;
    };
    const membershipIds = Array.isArray(body.membershipIds)
      ? body.membershipIds.map(String)
      : [];
    const instanceIds = Array.isArray(body.instanceIds) ? body.instanceIds.map(String) : [];
    const fireteamInstanceIds = Array.isArray(body.fireteamInstanceIds)
      ? body.fireteamInstanceIds.map(String)
      : [];
    if (!membershipIds.length) {
      return res.status(400).json({ error: 'membershipIds required' });
    }
    if (!instanceIds.length && !fireteamInstanceIds.length) {
      return res.json({ pending: false, partial: false, rosters: {} });
    }
    const signal = { aborted: false };
    const markAbort = () => {
      signal.aborted = true;
    };
    req.on('aborted', markAbort);
    res.on('close', () => {
      if (!res.writableFinished) markAbort();
    });
    try {
      const result = await buildPlayedWithRosters({
        store: summaries || null,
        archive,
        membershipIds,
        instanceIds,
        fireteamInstanceIds,
        signal,
      });
      if (signal.aborted && !res.headersSent) {
        // Client gone — avoid writing a body onto a closed socket.
        return;
      }
      return res.json(result);
    } catch (error) {
      logger.error('Played With rosters failed', { error: String(error) });
      if (!res.headersSent) {
        return res.status(500).json({ error: 'played with rosters failed' });
      }
    }
  });

  return router;
}
