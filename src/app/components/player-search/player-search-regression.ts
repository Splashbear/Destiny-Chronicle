/** E2E regression probe helpers (CODE_CLEANUP_SPEC). */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { buildRegressionBaseline } from '../../utils/regression-baseline';
import { describeAccuracyProbeError, fetchAccuracyCutoffPgcr } from '../../utils/accuracy-probe-fetch';
import {
  ACCURACY_DEFAULT_KNOWN_WRONG,
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_JOURNAL_DATES,
  ACCURACY_SNAPSHOT_VERSION,
  ACCURACY_TIMEZONE_ID,
  makePhaseTiming,
  sortAccuracyInstanceIds,
  type AccuracyAccountSlice,
  type AccuracyPhaseTiming,
  type AccuracyPlayedWithProbe,
  type AccuracySnapshot,
  type AccuracyTabKey,
  type AccuracyTimings,
} from '../../utils/accuracy-snapshot';
import { canonicalAccountKey } from '../../utils/account-key';
import { countedActivityRows } from '../../utils/counted-activity-rows';
import {
  activityStartMissing,
  activityStartedBefore,
  filterActivitiesStartedBefore,
  partnersBeforeCutoff,
} from '../../utils/accuracy-activity-cutoff';
import {
  filterStoredActivitiesByCharacterIds,
  sumStoredActivityTime,
} from '../../utils/sum-stored-activity-time';
import { awaitLoadedCharacterLists } from '../../utils/loaded-character-ids';
import { regressionDateOnly } from '../../utils/regression-baseline';
import { AccomplishmentsD1Service } from '../../services/accomplishments-d1.service';
import type { PlayerSearchDisplay } from '../../models/player-search-display.model';

export function installRegressionProbe(c: any): void {
  if (typeof window === 'undefined') return;
  const w = window as any;
  w.__dcRegression = {
    playedWithTop10: w.__dcRegression?.playedWithTop10 || [],
    getSnapshot: () => c.getRegressionSnapshot(),
    ready: () => c.isRegressionSnapshotReady(),
    awaitTitles: () => c.ensureTitlesForRegression(),
    getAccuracySnapshot: (meta?: Parameters<typeof getAccuracySnapshot>[1]) =>
      c.getAccuracySnapshot(meta),
    prepareAccuracySnapshot: (opts?: { activityCutoffUtc?: string }) =>
      c.prepareAccuracySnapshot(opts),
    /** True when every selected fixture account has IDB time-in-activities loaded. */
    timeInActivitiesAllLoaded: () => timeInActivitiesAllLoaded(c),
    awaitTimeInActivitiesLoaded: (timeoutMs?: number) =>
      awaitTimeInActivitiesLoaded(c, timeoutMs),
    /** Playwright helpers — thin facade over the live host (no secrets). */
    host: () => ({
      get activeTab() {
        return c.activeTab;
      },
      /** In-app Angular navigation (triggers GA NavigationEnd page_view). */
      navigateByUrl: (url: string) => c.router?.navigateByUrl?.(url),
      onTabChange: (tab: string) => c.onTabChange(tab),
      onMobileBottomTab: (tab: string) => c.onMobileBottomTab(tab),
      setActivitiesViewMode: (mode: string) => c.setActivitiesViewMode?.(mode),
      maybeApplyMobileDefaultYearCollapse: () => c.maybeApplyMobileDefaultYearCollapse?.(),
      syncScrollDepthBeacon: () => c.syncScrollDepthBeacon?.(),
      hasScrollDepthBeacon: () => !!c.scrollDepthBeacon,
      selectedPlayersLength: () => c.selectedPlayers?.length ?? 0,
      publishTyraNotesContext: () => c.publishTyraNotesContext?.(),
      loadActivityBreakdown: (opts?: { preserveView?: boolean }) => c.loadActivityBreakdown?.(opts),
      get breakdownActiveTimeSeconds() {
        return c.breakdownActiveTimeSeconds || 0;
      },
      get tyraInsightEras() {
        return c.tyraInsightEras || null;
      },
      get tyraInsightYearBarsByGame() {
        return c.tyraInsightYearBarsByGame || null;
      },
      get tyraInsightDayRollup() {
        return c.tyraInsightDayRollup || null;
      },
      get tyraInsightPending() {
        return !!c.tyraInsightPending;
      },
      get tyraClassSeconds() {
        return c.tyraClassSeconds || null;
      },
      get tyraAllYearsBreakdownRows() {
        return c.tyraAllYearsBreakdownRows || null;
      },
      getTyraPlayedWithPartners: () => c.getTyraPlayedWithPartners?.() || [],
      getTyraFirstsLean: () => c.getTyraFirstsLean?.() || [],
      getTyraTitlesLean: () => c.getTyraTitlesLean?.() || [],
      get tyraSeasonColumns() {
        return c.tyraSeasonColumns || null;
      },
      get tyraMedalsLean() {
        return c.tyraMedalsLean || null;
      },
      get tyraNotesContext() {
        return c.tyra?.notesContext?.() || null;
      },
      get dossierHeaderClassTimes() {
        return c.dossierHeaderClassTimes || null;
      },
    }),
  };
}

export function uninstallRegressionProbe(): void {
  if (typeof window === 'undefined') return;
  delete (window as any).__dcRegression;
}

export async function ensureTitlesForRegression(c: any): Promise<void> {
  const selectedPlayers: PlayerSearchDisplay[] = c.selectedPlayers;
  const d2 = selectedPlayers.filter((p) => !c.isD1Player(p));
  const loadOne = async (p: any) => {
    const key = c.getPlayerKey(p);
    if (c.playerTitles[key]?.length) return;
    delete c.playerTitles[key];
    await c.loadTitlesForPlayer(p);
  };
  await Promise.race([
    Promise.all(
      d2.map((p) =>
        loadOne(p).catch((err) => {
          console.warn(
            '[regression] loadTitlesForPlayer failed',
            p.membershipId,
            err
          );
        })
      )
    ),
    new Promise<void>((resolve) => setTimeout(resolve, 25_000)),
  ]);
  c.statsDebounce$.next();
  await new Promise((r) => setTimeout(r, 800));
}

export function isRegressionSnapshotReady(c: any): boolean {
  if (!c.selectedPlayers.length) return false;
  if (c.timeStorySyncInProgress) return false;
  if (c.accountStatsPending) return false;
  // Sync can finish ~1s before the debounced IndexedDB publish. A partial
  // mid-sync count is not browse-ready.
  if (c.accountStats?.totalActivityTimeLoaded !== true) return false;
  if ((c.accountStats?.totalActivityCount || 0) <= 0) return false;
  return true;
}

export function getRegressionSnapshot(c: any) {
  const firsts: any[] = [];
  for (const player of c.selectedPlayers) {
    const list = c.guardianFirstsMap[c.getPlayerKey(player)] || [];
    firsts.push(...list);
  }
  const probe = (window as any).__dcRegression;
  const selectedPlayers: PlayerSearchDisplay[] = c.selectedPlayers;

  return buildRegressionBaseline({
    label: 'splashbear-psn-puddlecubs-d1',
    capturedAt: new Date().toISOString(),
    accounts: selectedPlayers.map((p) => ({
      game: (p.game === 'D1' ? 'D1' : 'D2') as 'D1' | 'D2',
      membershipId: p.membershipId,
      membershipType: p.membershipType,
    })),
    activityCount: c.accountStats.totalActivityCount || 0,
    activityTimeSeconds:
      c.accountStats.totalActivityTime ?? c.accountStats.totalTime ?? 0,
    sealCount: c.accountStats.totalSeals || 0,
    firsts,
    playedWithTop10: probe?.playedWithTop10 || [],
  });
}

function fixtureKeyForPlayer(p: {
  game?: string;
  membershipId?: string;
  membershipType?: number;
}): string | null {
  const hit = ACCURACY_FIXTURE_ACCOUNTS.find(
    (a) =>
      a.game === (p.game === 'D1' ? 'D1' : 'D2') &&
      a.membershipId === String(p.membershipId) &&
      a.membershipType === Number(p.membershipType)
  );
  return hit?.key ?? null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Per-account IDB time-in-activities loaded flags for the Splashbear fixture set. */
export function timeInActivitiesLoadedByFixtureKey(c: any): Record<string, boolean> {
  const platByKey = new Map<string, any>();
  for (const row of c.perPlatformStats || []) {
    if (row?.accountKey) platByKey.set(String(row.accountKey), row);
  }
  const out: Record<string, boolean> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    const player = (c.selectedPlayers || []).find(
      (p: any) =>
        (p.game === 'D1' ? 'D1' : 'D2') === acct.game &&
        String(p.membershipId) === acct.membershipId &&
        Number(p.membershipType) === acct.membershipType
    );
    const plat = player
      ? platByKey.get(canonicalAccountKey(player)) ||
        platByKey.get(c.getPlayerKey?.(player)) ||
        null
      : null;
    out[acct.key] = plat?.timeInActivitiesLoaded === true;
  }
  return out;
}

export function timeInActivitiesAllLoaded(c: any): boolean {
  const flags = timeInActivitiesLoadedByFixtureKey(c);
  return ACCURACY_FIXTURE_ACCOUNTS.every((a) => flags[a.key] === true);
}

/**
 * Recompute account stats and wait until every fixture account has
 * timeInActivitiesLoaded === true. Throws with the pending keys on timeout.
 */
export async function awaitTimeInActivitiesLoaded(
  c: any,
  timeoutMs = 180_000
): Promise<void> {
  const start = Date.now();
  let lastFlags: Record<string, boolean> = {};
  while (Date.now() - start < timeoutMs) {
    try {
      // Direct IDB recompute. publishAccountStats writes time-in-activities
      // without waiting on Guardian Firsts PGCR checks.
      if (typeof c.publishAccountStats === 'function') {
        await c.publishAccountStats();
      } else if (typeof c.calculateAccountStats === 'function') {
        await c.calculateAccountStats();
      }
    } catch {
      /* ignore — poll again */
    }
    lastFlags = timeInActivitiesLoadedByFixtureKey(c);
    if (ACCURACY_FIXTURE_ACCOUNTS.every((a) => lastFlags[a.key] === true)) {
      return;
    }
    await sleep(500);
  }
  const pending = ACCURACY_FIXTURE_ACCOUNTS.filter((a) => lastFlags[a.key] !== true).map(
    (a) => a.key
  );
  throw new Error(
    `[accuracy] timeInActivitiesLoaded timeout after ${timeoutMs}ms — still not loaded: ${pending.join(', ') || '(unknown)'} flags=${JSON.stringify(lastFlags)}`
  );
}

function resolveD1MedalsService(c: any): AccomplishmentsD1Service | null {
  try {
    const el = document.querySelector('app-player-search');
    const ng = (window as any).ng;
    const inj = el && ng?.getInjector ? ng.getInjector(el) : null;
    if (inj?.get) return inj.get(AccomplishmentsD1Service);
  } catch {
    /* fall through */
  }
  try {
    return c.injector?.get?.(AccomplishmentsD1Service) || null;
  } catch {
    return null;
  }
}

async function waitJournalSettled(c: any, date: string, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  // Kick a load cycle: validateAndSetDate alone does not fetch.
  c.validateAndSetDate?.(date);
  if (typeof c.onDateSearch === 'function') {
    await Promise.resolve(c.onDateSearch());
  } else if (typeof c.onDateSelect === 'function') {
    const parts = date.split('-');
    await Promise.resolve(c.onDateSelect(String(Number(parts[1])), String(Number(parts[2]))));
  }
  await sleep(200);
  while (Date.now() - start < timeoutMs) {
    const loading =
      !!c.loadingActivities?.[date] ||
      !!c.dateActivityLoading ||
      !!c.loading?.['date'] ||
      !!c.profileLoadInProgress;
    if (!loading && c.selectedDate === date) break;
    await sleep(200);
  }
  // One more tick for filteredActivitiesForDate write.
  await sleep(300);
}

function countJournalForAccount(list: any[], acct: (typeof ACCURACY_FIXTURE_ACCOUNTS)[number]): number {
  const strict = list.filter(
    (a: any) =>
      String(a.membershipId) === acct.membershipId &&
      (a.game === 'D1' ? 'D1' : a.game === 'D2' ? 'D2' : acct.game) === acct.game &&
      (Number(a.membershipType) || 0) === acct.membershipType
  ).length;
  if (strict > 0) return strict;
  // Legacy untagged membershipType only — still require game + membershipId.
  return list.filter(
    (a: any) =>
      String(a.membershipId) === acct.membershipId &&
      (a.game === 'D1' ? 'D1' : a.game === 'D2' ? 'D2' : acct.game) === acct.game &&
      (!a.membershipType || Number(a.membershipType) === 0)
  ).length;
}

/**
 * Warm tabs, per-account breakdown, journal dates, IDB type counts, and D1 medals.
 * No product behavior change — read/navigate only.
 */
export async function prepareAccuracySnapshot(
  c: any,
  opts?: { activityCutoffUtc?: string }
): Promise<{
  journalByAccount: Record<string, Record<string, number>>;
  tabsNonEmpty: Record<AccuracyTabKey, boolean>;
  d1MedalByAccount: Record<string, number>;
  typeCountsByAccount: Record<string, Record<string, number>>;
  instanceIdsByAccount: Record<string, string[]>;
  breakdownByAccount: Record<string, { rowCount: number; totalCount: number }>;
  playedWithByAccount: Record<
    string,
    { partnerCount: number; top10: Array<{ displayName: string; activitiesTogether: number }> }
  >;
  playedWithProbe: AccuracyPlayedWithProbe;
  accountTotalsByAccount?: Record<
    string,
    { totalActivities: number; timeInActivitiesSeconds: number; timeInActivitiesAtLeast: boolean }
  >;
  cardTotalsByAccount?: Record<
    string,
    { totalActivities: number; timeInActivitiesSeconds: number; hasPostCutoffRow: boolean }
  >;
  activityCutoffUtc?: string;
  /** Passive phase timings with startMs/endMs relative to prepareAccuracySnapshot entry. */
  phaseTimings: {
    tabs: AccuracyPhaseTiming;
    breakdownTabLoad: AccuracyPhaseTiming;
    breakdown: AccuracyPhaseTiming;
    playedWith: AccuracyPhaseTiming;
    journal: AccuracyPhaseTiming;
    typeCounts: AccuracyPhaseTiming;
    medals: AccuracyPhaseTiming;
    timeInActivities: AccuracyPhaseTiming;
  };
}> {
  const prepT0 = Date.now();
  const rel = () => Date.now() - prepT0;
  const activityCutoffUtc = String(opts?.activityCutoffUtc || '').trim() || undefined;
  // Characters must be loaded before any counted total. A timeout names the account.
  const loadedIds = await awaitLoadedCharacterLists(
    () =>
      ACCURACY_FIXTURE_ACCOUNTS.map((fixture) => {
        const fixturePlayer = (c.selectedPlayers || []).find(
          (p: any) => canonicalAccountKey(p) === canonicalAccountKey(fixture)
        );
        return {
          key: fixture.key,
          characters: fixturePlayer ? c.characters?.[c.getPlayerKey(fixturePlayer)] : [],
        };
      }),
    { timeoutMs: Number(c.accuracyCharacterTimeoutMs) || 180_000 }
  );
  const perTab: Record<string, AccuracyPhaseTiming> = {};
  const tabsNonEmpty: Record<AccuracyTabKey, boolean> = {
    activities: false,
    firsts: false,
    breakdown: false,
    titles: false,
    playedWith: false,
    tyra: false,
  };

  const visit = async (tab: string, key: AccuracyTabKey, check: () => boolean, recordKey?: string) => {
    const tStart = rel();
    try {
      if (typeof c.onTabChange === 'function') await Promise.resolve(c.onTabChange(tab));
      else if (typeof c.onMobileBottomTab === 'function') await Promise.resolve(c.onMobileBottomTab(tab));
      await sleep(500);
      tabsNonEmpty[key] = check();
    } catch {
      tabsNonEmpty[key] = false;
    } finally {
      if (recordKey) perTab[recordKey] = makePhaseTiming(tStart, rel());
    }
  };

  const tabsStart = rel();
  await visit(
    'activities',
    'activities',
    () => (c.filteredActivitiesForDate?.length || 0) > 0 || (c.accountStats?.totalActivityCount || 0) > 0,
    'activities'
  );
  // Browse-ready no longer waits on Guardian Firsts PGCR checks. Per-account
  // firsts arrive later, one membership at a time. Snapshot firstsCount is
  // raid/dungeon only — wait until every fixture account has those rows.
  const fixtureFirstsSignature = () =>
    ACCURACY_FIXTURE_ACCOUNTS.map((acct) => {
      const player = (c.selectedPlayers || []).find(
        (p: any) =>
          (p.game === 'D1' ? 'D1' : 'D2') === acct.game &&
          String(p.membershipId) === acct.membershipId &&
          Number(p.membershipType) === acct.membershipType
      );
      const key = player && typeof c.getPlayerKey === 'function' ? c.getPlayerKey(player) : '';
      const list = (key && c.guardianFirstsMap?.[key]) || [];
      const rd = list.filter((f: any) => f?.type === 'raid' || f?.type === 'dungeon').length;
      return `${acct.key}:${rd}`;
    }).join('|');
  const fixtureFirstsReady = () =>
    fixtureFirstsSignature()
      .split('|')
      .every((part) => {
        const n = Number(part.slice(part.lastIndexOf(':') + 1));
        return Number.isFinite(n) && n > 0;
      });
  const firstsDeadline = Date.now() + 720_000;
  let lastFirstsSig = '';
  let firstsStableSince = 0;
  while (Date.now() < firstsDeadline) {
    const sig = fixtureFirstsSignature();
    if (sig !== lastFirstsSig) {
      lastFirstsSig = sig;
      firstsStableSince = Date.now();
    }
    // Counts must hold still: a later account can still be writing its list.
    if (fixtureFirstsReady() && Date.now() - firstsStableSince >= 2000) break;
    await sleep(500);
  }
  await visit(
    'firsts',
    'firsts',
    () => {
      const map = c.guardianFirstsMap || {};
      return Object.values(map).some((list: any) => Array.isArray(list) && list.length > 0);
    },
    'firsts'
  );

  const bdTabLoadStart = rel();
  try {
    // Open the Breakdown tab before waiting for activityBreakdownRows:
    // loadActivityBreakdown() only updates breakdownActiveTimeSeconds; type rows
    // arrive via <app-time-story-tab>'s onUnifiedYearView callback once the tab
    // is mounted. Calling loadActivityBreakdown() before switching tabs waited
    // out the full 90s ceiling because activityBreakdownRows stayed null.
    if (typeof c.onTabChange === 'function') {
      await Promise.resolve(c.onTabChange('breakdown'));
    } else if (typeof c.onMobileBottomTab === 'function') {
      await Promise.resolve(c.onMobileBottomTab('breakdown'));
    } else {
      await c.loadActivityBreakdown?.({ preserveView: true });
    }
    const start = Date.now();
    while (Date.now() - start < 90_000) {
      if (!c.loadingActivityBreakdown && (c.activityBreakdownRows?.length || 0) > 0) break;
      await sleep(200);
    }
    tabsNonEmpty.breakdown =
      (c.activityBreakdownRows?.length || 0) > 0 || (c.breakdownActiveTimeSeconds || 0) > 0;
  } catch {
    tabsNonEmpty.breakdown = false;
  }
  const breakdownTabLoad = makePhaseTiming(bdTabLoadStart, rel());
  perTab['breakdown'] = breakdownTabLoad;

  await visit(
    'titles',
    'titles',
    () => (c.aggregatedTitles?.length || 0) > 0 || (c.accountStats?.totalSeals || 0) > 0,
    'titles'
  );

  // Played With: open tab once, then fetch /played-with/stats per D2 membershipId.
  // Do NOT reuse sortedPartners across accounts — selectAccount can keep the prior
  // table visible (stale top10). Per-id archive POST is the snapshot source of truth.
  // Local empty captures were proxy ECONNRESET on long /dc-archive/played-with/* — not product.
  const playedWithByAccount: Record<
    string,
    { partnerCount: number; top10: Array<{ displayName: string; activitiesTogether: number }> }
  > = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    playedWithByAccount[acct.key] = { partnerCount: 0, top10: [] };
  }
  let playedWithProbe: AccuracyPlayedWithProbe = {
    nonEmpty: false,
    partnerCount: 0,
    diagnosis: 'skipped',
  };
  const pwStart = rel();
  const pwPerAccount: Record<string, AccuracyPhaseTiming> = {};
  try {
    const pwTabStart = rel();
    if (typeof c.onTabChange === 'function') await Promise.resolve(c.onTabChange('playedWith'));
    await sleep(800);
    perTab['playedWith'] = makePhaseTiming(pwTabStart, rel());
    const d2Accounts = ACCURACY_FIXTURE_ACCOUNTS.filter((a) => a.game === 'D2');
    let anyPartners = 0;
    const statsFailures: string[] = [];
    const fetchStats = async (
      membershipId: string
    ): Promise<Array<{ membershipId?: string; displayName?: string; activitiesTogether?: number; lastPlayedTogether?: string }>> => {
      const start = Date.now();
      let pending = 0;
      let unavailable = 0;
      let empty = 0;
      let lastError = '';
      while (Date.now() - start < 180_000) {
        try {
          const api = await c.pgcrApiService?.fetchPlayedWithStats?.([membershipId], {});
          if (api?.pending) {
            pending++;
            await sleep(1500);
            continue;
          }
          if (api?.partners?.length) return api.partners;
          if (api) empty++;
          else unavailable++;
        } catch (err) {
          lastError = describeAccuracyProbeError(err);
        }
        await sleep(1000);
      }
      statsFailures.push(
        `${ACCURACY_FIXTURE_ACCOUNTS.find((a) => a.membershipId === membershipId)?.key || 'account'}: ${pending} pending, ${unavailable} failed/unavailable, ${empty} empty responses in ${Date.now() - start} ms` +
        (lastError ? `, last error ${lastError}` : '')
      );
      return [];
    };
    const postCutoffIdsByAccount: Record<string, string[]> = {};
    if (activityCutoffUtc) {
      for (const acct of d2Accounts) {
        const charIds = loadedIds[acct.key];
        const rows = countedActivityRows(
          (await c.activityDb?.getActivitiesForMembershipAndGame?.(acct.membershipId, acct.game)) || [],
          charIds
        );
        postCutoffIdsByAccount[acct.key] = [
          ...new Set(
            rows
              .filter((row: any) => !filterActivitiesStartedBefore([row], activityCutoffUtc).length)
              .map((row: any) => String(row?.activityDetails?.instanceId || row?.instanceId || ''))
              .filter((id: string) => id && id !== '0')
          ),
        ];
      }
    }
    for (const acct of d2Accounts) {
      const acctStart = rel();
      let partners = await fetchStats(acct.membershipId);
      if (activityCutoffUtc) {
        const rosters: Array<{ period: string; membershipIds: string[] }> = [];
        for (const instanceId of postCutoffIdsByAccount[acct.key] || []) {
          const pgcr: any = await fetchAccuracyCutoffPgcr(
            async (id, game) => c.pgcrApiService?.fetchPgcr?.(id, game),
            instanceId
          );
          const entries = Array.isArray(pgcr?.entries) ? pgcr.entries : [];
          if (!entries.length) {
            throw new Error(`[accuracy] Played With cutoff missing PGCR ${instanceId}`);
          }
          rosters.push({
            period: String(pgcr?.activityDetails?.period || pgcr?.period || ''),
            membershipIds: entries
              .map((entry: any) => String(entry?.player?.destinyUserInfo?.membershipId || ''))
              .filter((id: string) => id && id !== acct.membershipId),
          });
        }
        partners = partnersBeforeCutoff(partners, rosters);
      }
      const top10 = [...partners]
        .map((p: any) => ({
          displayName: String(p.displayName || p.name || ''),
          activitiesTogether: Number(p.activitiesTogether) || 0,
        }))
        .filter((p) => p.displayName && p.activitiesTogether > 0)
        .sort((a, b) => b.activitiesTogether - a.activitiesTogether)
        .slice(0, 10);
      playedWithByAccount[acct.key] = {
        partnerCount: Math.max(partners.length, top10.length),
        top10,
      };
      pwPerAccount[acct.key] = makePhaseTiming(acctStart, rel());
      anyPartners = Math.max(anyPartners, playedWithByAccount[acct.key].partnerCount);
    }
    tabsNonEmpty.playedWith = anyPartners > 0;
    playedWithProbe = {
      nonEmpty: anyPartners > 0,
      partnerCount: anyPartners,
      diagnosis:
        anyPartners > 0
          ? 'probe-ok: per-D2 membershipId POST /dc-archive/played-with/stats (distinct top10)'
          : 'empty-after-wait: per-D2 /played-with/stats still empty — check /dc-archive proxy timeout to api.destinychronicle.com' +
            (statsFailures.length ? ` (${statsFailures.join('; ')})` : ''),
    };
  } catch (err) {
    playedWithProbe = {
      nonEmpty: false,
      partnerCount: 0,
      diagnosis: `probe-error: ${describeAccuracyProbeError(err)}`,
    };
  }
  const playedWith = makePhaseTiming(pwStart, rel(), { perAccount: pwPerAccount });

  await visit(
    'yearInReview',
    'tyra',
    () => {
      try {
        c.publishTyraNotesContext?.();
      } catch {
        /* ignore */
      }
      return !!(c.tyra?.notesContext?.() || c.tyraNotesContext);
    },
    'tyra'
  );
  const tabs = makePhaseTiming(tabsStart, rel(), {
    combinedWith: ['breakdownTabLoad', 'playedWith'],
    perTab,
  });

  // Journal: select each date via onDateSearch and wait for the day list.
  const journalStart = rel();
  const journalPerDate: Record<string, AccuracyPhaseTiming> = {};
  const journalByAccount: Record<string, Record<string, number>> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    journalByAccount[acct.key] = {};
    for (const d of ACCURACY_JOURNAL_DATES) journalByAccount[acct.key][d] = 0;
  }

  await visit('activities', 'activities', () => true);
  for (const date of ACCURACY_JOURNAL_DATES) {
    const dStart = rel();
    try {
      await waitJournalSettled(c, date);
      const list = c.filteredActivitiesForDate || [];
      for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
        // D2 cannot have Destiny 1 launch-day journal rows.
        if (acct.game === 'D2' && date === '2015-09-15') {
          journalByAccount[acct.key][date] = 0;
          continue;
        }
        journalByAccount[acct.key][date] = countJournalForAccount(list, acct);
      }
    } catch {
      /* leave zeros */
    } finally {
      journalPerDate[date] = makePhaseTiming(dStart, rel());
    }
  }
  const journal = makePhaseTiming(journalStart, rel(), { perDate: journalPerDate });

  // Per-account breakdown via scoped IDB aggregation (not the combined 6-account grid).
  const breakdownStart = rel();
  const breakdownPerAccount: Record<string, AccuracyPhaseTiming> = {};
  const breakdownByAccount: Record<string, { rowCount: number; totalCount: number }> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    breakdownByAccount[acct.key] = { rowCount: 0, totalCount: 0 };
  }
  try {
    const svc = c.activityBreakdownService;
    if (svc?.getActivityCountsForScopes) {
      for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
        const acctStart = rel();
        const rows = await svc.getActivityCountsForScopes(
          [{ membershipId: acct.membershipId, game: acct.game }],
          undefined,
          activityCutoffUtc
        );
        const list = Array.isArray(rows) ? rows : [];
        breakdownByAccount[acct.key] = {
          rowCount: list.length,
          totalCount: list.reduce((s: number, r: any) => s + (Number(r.runs) || 0), 0),
        };
        breakdownPerAccount[acct.key] = makePhaseTiming(acctStart, rel());
      }
    }
  } catch {
    /* leave zeros */
  }
  const breakdown = makePhaseTiming(breakdownStart, rel(), { perAccount: breakdownPerAccount });

  // activityTypeCounts from IndexedDB per membershipId+game.
  const typeCountsStart = rel();
  const typeCountsPerAccount: Record<string, AccuracyPhaseTiming> = {};
  const typeCountsByAccount: Record<string, Record<string, number>> = {};
  const instanceIdsByAccount: Record<string, string[]> = {};
  const accountTotalsByAccount: Record<
    string,
    { totalActivities: number; timeInActivitiesSeconds: number; timeInActivitiesAtLeast: boolean }
  > = {};
  const cardTotalsByAccount: Record<
    string,
    { totalActivities: number; timeInActivitiesSeconds: number; hasPostCutoffRow: boolean }
  > = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    const acctStart = rel();
    typeCountsByAccount[acct.key] = {};
    instanceIdsByAccount[acct.key] = [];
    try {
      const player = (c.selectedPlayers || []).find(
        (p: any) => canonicalAccountKey(p) === canonicalAccountKey(acct)
      );
      const charIds = loadedIds[acct.key];
      const stored =
        (await c.activityDb?.getActivitiesForMembershipAndGame?.(acct.membershipId, acct.game)) || [];
      const counted = countedActivityRows(stored, charIds);
      if (activityCutoffUtc) {
        const undated = counted.filter((row: any) => activityStartMissing(row));
        if (undated.length) {
          throw new Error(
            `[accuracy] ${acct.key} has ${undated.length} counted row(s) with no start time or an unparseable start`
          );
        }
      }
      const acts = filterActivitiesStartedBefore(counted, activityCutoffUtc);
      if (activityCutoffUtc) {
        // Same stored durations as Account Summary time-in-activities, current characters only.
        const forChars = charIds
          ? filterStoredActivitiesByCharacterIds(stored, charIds)
          : [];
        const sum = sumStoredActivityTime(filterActivitiesStartedBefore(forChars, activityCutoffUtc));
        accountTotalsByAccount[acct.key] = {
          totalActivities: acts.length,
          timeInActivitiesSeconds: sum.seconds,
          timeInActivitiesAtLeast: sum.atLeast,
        };
        const plat = (c.perPlatformStats || []).find(
          (row: any) => String(row?.accountKey || '') === canonicalAccountKey(acct)
        );
        const cardActivities = Number(plat?.totalActivities) || 0;
        const cardTime = Math.round(Number(plat?.timeInActivitiesSeconds) || 0);
        const hasPostCutoffRow = counted.some((row: any) => !activityStartedBefore(row, activityCutoffUtc));
        cardTotalsByAccount[acct.key] = {
          totalActivities: cardActivities,
          timeInActivitiesSeconds: cardTime,
          hasPostCutoffRow,
        };
        if (cardActivities < acts.length) {
          throw new Error(
            `[accuracy] ${acct.key} card totalActivities ${cardActivities} is below cutoff total ${acts.length}`
          );
        }
        // No stored game after the cutoff: the product card must still match the probe.
        if (!hasPostCutoffRow) {
          if (cardActivities !== acts.length || cardTime !== sum.seconds) {
            throw new Error(
              `[accuracy] ${acct.key} card totals ${cardActivities}/${cardTime}s do not match cutoff probe ${acts.length}/${sum.seconds}s`
            );
          }
        }
      }
      // Same counted set as the account card: social and hollow D1 archive stubs excluded, current characters only, deduped by instanceId.
      instanceIdsByAccount[acct.key] = sortAccuracyInstanceIds(
        acts.map((act: any) => {
          const fromDetails = act?.activityDetails?.instanceId;
          const raw = fromDetails != null && String(fromDetails).trim() !== '' && String(fromDetails) !== '0'
            ? fromDetails
            : act?.instanceId;
          return raw == null ? '' : String(raw);
        })
      );
      const counts: Record<string, number> = {};
      for (const act of acts) {
        let typeName = 'other';
        try {
          typeName =
            c.manifest?.getActivityType?.(
              act.activityDetails?.referenceId,
              act.activityDetails?.mode,
              acct.game === 'D1'
            ) || 'other';
        } catch {
          typeName = 'other';
        }
        counts[typeName] = (counts[typeName] || 0) + 1;
      }
      const sortedCounts: Record<string, number> = {};
      for (const k of Object.keys(counts).sort()) {
        sortedCounts[k] = counts[k];
      }
      typeCountsByAccount[acct.key] = sortedCounts;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('[accuracy]')) throw err;
      typeCountsByAccount[acct.key] = {};
    } finally {
      typeCountsPerAccount[acct.key] = makePhaseTiming(acctStart, rel());
    }
  }
  const typeCounts = makePhaseTiming(typeCountsStart, rel(), { perAccount: typeCountsPerAccount });

  // D1 medals via AccomplishmentsD1Service (tyraMedalsLean is D2-only).
  const medalsStart = rel();
  const medalsPerAccount: Record<string, AccuracyPhaseTiming> = {};
  const d1MedalByAccount: Record<string, number> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    d1MedalByAccount[acct.key] = 0;
  }
  const d1Svc = resolveD1MedalsService(c);
  if (d1Svc?.loadMedals) {
    for (const acct of ACCURACY_FIXTURE_ACCOUNTS.filter((a) => a.game === 'D1')) {
      const acctStart = rel();
      try {
        const result = await d1Svc.loadMedals(acct.membershipType, acct.membershipId);
        d1MedalByAccount[acct.key] = Number(result?.totalEarned) || 0;
      } catch {
        d1MedalByAccount[acct.key] = 0;
      } finally {
        medalsPerAccount[acct.key] = makePhaseTiming(acctStart, rel());
      }
    }
  }
  const medals = makePhaseTiming(medalsStart, rel(), { perAccount: medalsPerAccount });

  // Do not capture until every account's IDB time-in-activities is loaded.
  const tiaStart = rel();
  await awaitTimeInActivitiesLoaded(c, 180_000);
  const timeInActivities = makePhaseTiming(tiaStart, rel());

  return {
    journalByAccount,
    tabsNonEmpty,
    d1MedalByAccount,
    typeCountsByAccount,
    instanceIdsByAccount,
    breakdownByAccount,
    playedWithByAccount,
    playedWithProbe,
    ...(activityCutoffUtc ? { accountTotalsByAccount, cardTotalsByAccount, activityCutoffUtc } : {}),
    phaseTimings: {
      tabs,
      breakdownTabLoad,
      breakdown,
      playedWith,
      journal,
      typeCounts,
      medals,
      timeInActivities,
    },
  };
}

export function getAccuracySnapshot(
  c: any,
  meta: {
    label?: string;
    source?: string;
    baseUrl?: string;
    timezoneId?: string;
    loadTimeMs?: number;
    loadTimeInformational?: boolean;
    browseReadyMs?: number;
    timings?: AccuracyTimings;
    timingsInformational?: boolean;
    journalByAccount?: Record<string, Record<string, number>>;
    tabsNonEmpty?: Record<AccuracyTabKey, boolean>;
    d1MedalByAccount?: Record<string, number>;
    typeCountsByAccount?: Record<string, Record<string, number>>;
    instanceIdHashByAccount?: Record<string, string>;
    breakdownByAccount?: Record<string, { rowCount: number; totalCount: number }>;
    playedWithByAccount?: Record<
      string,
      { partnerCount: number; top10: Array<{ displayName: string; activitiesTogether: number }> }
    >;
    playedWithProbe?: AccuracyPlayedWithProbe;
    accountTotalsByAccount?: Record<
      string,
      { totalActivities: number; timeInActivitiesSeconds: number; timeInActivitiesAtLeast: boolean }
    >;
    activityCutoffUtc?: string;
  } = {}
): AccuracySnapshot {
  const platByKey = new Map<string, any>();
  for (const row of c.perPlatformStats || []) {
    if (row?.accountKey) platByKey.set(String(row.accountKey), row);
  }

  const accounts: AccuracyAccountSlice[] = [];
  for (const player of c.selectedPlayers || []) {
    const key = fixtureKeyForPlayer(player) || canonicalAccountKey(player);
    const pKey = c.getPlayerKey(player);
    const plat = platByKey.get(canonicalAccountKey(player)) || platByKey.get(pKey);
    const firstsList = (c.guardianFirstsMap?.[pKey] || []).filter(
      (f: any) => f.type === 'raid' || f.type === 'dungeon'
    );
    const sortedFirsts = [...firstsList].sort((a: any, b: any) =>
      String(a.completionDate || a.period || '').localeCompare(String(b.completionDate || b.period || ''))
    );

    const journalCounts: Record<string, number> = {};
    for (const d of ACCURACY_JOURNAL_DATES) {
      journalCounts[d] = meta.journalByAccount?.[key]?.[d] ?? 0;
    }
    const bd = meta.breakdownByAccount?.[key] || { rowCount: 0, totalCount: 0 };
    const pw = meta.playedWithByAccount?.[key] || { partnerCount: 0, top10: [] };
    const cutoffTotals = meta.accountTotalsByAccount?.[key];

    accounts.push({
      key,
      game: player.game === 'D1' ? 'D1' : 'D2',
      membershipId: String(player.membershipId),
      membershipType: Number(player.membershipType) || 0,
      totalActivities: cutoffTotals ? cutoffTotals.totalActivities : Number(plat?.totalActivities) || 0,
      cardTotalTimeSeconds: Math.round(Number(plat?.totalTime) || 0),
      timeInActivitiesSeconds: cutoffTotals
        ? cutoffTotals.timeInActivitiesSeconds
        : Math.round(Number(plat?.timeInActivitiesSeconds) || 0),
      timeInActivitiesAtLeast: cutoffTotals
        ? cutoffTotals.timeInActivitiesAtLeast
        : !!plat?.timeInActivitiesAtLeast,
      timeInActivitiesLoaded: plat?.timeInActivitiesLoaded === true,
      totalSeals: Number(plat?.totalSeals) || 0,
      activityTypeCounts: { ...(meta.typeCountsByAccount?.[key] || {}) },
      firstsCount: firstsList.length,
      firstsTop10: sortedFirsts.slice(0, 10).map((f: any) => ({
        name: String(f.name || ''),
        type: String(f.type || ''),
        completionDate: regressionDateOnly(f.completionDate || f.period),
        referenceId: String(f.referenceId || ''),
      })),
      breakdownRowCount: bd.rowCount,
      breakdownTotalCount: bd.totalCount,
      d1MedalCount: Number(meta.d1MedalByAccount?.[key]) || 0,
      journalCounts,
      playedWithPartnerCount: player.game === 'D1' ? 0 : Number(pw.partnerCount) || 0,
      playedWithTop10: player.game === 'D1' ? [] : pw.top10 || [],
      instanceIdHash: String(meta.instanceIdHashByAccount?.[key] || ''),
    });
  }

  for (const fix of ACCURACY_FIXTURE_ACCOUNTS) {
    if (accounts.some((a) => a.key === fix.key)) continue;
    const journalCounts: Record<string, number> = {};
    for (const d of ACCURACY_JOURNAL_DATES) {
      journalCounts[d] = meta.journalByAccount?.[fix.key]?.[d] ?? 0;
    }
    const bd = meta.breakdownByAccount?.[fix.key] || { rowCount: 0, totalCount: 0 };
    const pw = meta.playedWithByAccount?.[fix.key] || { partnerCount: 0, top10: [] };
    accounts.push({
      key: fix.key,
      game: fix.game,
      membershipId: fix.membershipId,
      membershipType: fix.membershipType,
      totalActivities: 0,
      cardTotalTimeSeconds: 0,
      timeInActivitiesSeconds: 0,
      timeInActivitiesAtLeast: false,
      timeInActivitiesLoaded: false,
      totalSeals: 0,
      activityTypeCounts: { ...(meta.typeCountsByAccount?.[fix.key] || {}) },
      firstsCount: 0,
      firstsTop10: [],
      breakdownRowCount: bd.rowCount,
      breakdownTotalCount: bd.totalCount,
      d1MedalCount: Number(meta.d1MedalByAccount?.[fix.key]) || 0,
      journalCounts,
      playedWithPartnerCount: fix.game === 'D1' ? 0 : Number(pw.partnerCount) || 0,
      playedWithTop10: fix.game === 'D1' ? [] : pw.top10 || [],
      instanceIdHash: String(meta.instanceIdHashByAccount?.[fix.key] || ''),
    });
  }

  const rawPerTypeCounts: Record<string, number> = {};
  for (const a of accounts) {
    for (const [t, n] of Object.entries(a.activityTypeCounts || {})) {
      rawPerTypeCounts[t] = (rawPerTypeCounts[t] || 0) + (Number(n) || 0);
    }
  }
  const perTypeCounts: Record<string, number> = {};
  for (const k of Object.keys(rawPerTypeCounts).sort()) {
    perTypeCounts[k] = rawPerTypeCounts[k];
  }

  const tabsNonEmpty =
    meta.tabsNonEmpty ||
    ({
      activities: false,
      firsts: false,
      breakdown: false,
      titles: false,
      playedWith: false,
      tyra: false,
    } as Record<AccuracyTabKey, boolean>);

  const playedWithProbe: AccuracyPlayedWithProbe = meta.playedWithProbe || {
    nonEmpty: !!tabsNonEmpty.playedWith,
    partnerCount: 0,
    diagnosis: 'unspecified',
  };

  return {
    version: ACCURACY_SNAPSHOT_VERSION,
    label: meta.label || 'accuracy-splashbear-6',
    source: meta.source || 'unknown',
    baseUrl: meta.baseUrl || '',
    capturedAt: new Date().toISOString(),
    timezoneId: String(meta.timezoneId || '') || ACCURACY_TIMEZONE_ID,
    ...(meta.activityCutoffUtc ? { activityCutoffUtc: String(meta.activityCutoffUtc) } : {}),
    loadTimeMs: Math.round(Number(meta.loadTimeMs) || 0),
    loadTimeInformational: meta.loadTimeInformational !== false,
    ...(meta.browseReadyMs != null ? { browseReadyMs: Math.round(Number(meta.browseReadyMs) || 0) } : {}),
    ...(meta.timings ? { timings: meta.timings } : {}),
    ...(meta.timingsInformational != null ? { timingsInformational: !!meta.timingsInformational } : {}),
    knownWrong: [...ACCURACY_DEFAULT_KNOWN_WRONG],
    playedWithProbe,
    accounts: accounts.sort((a, b) => a.key.localeCompare(b.key)),
    aggregate: {
      totalActivities: meta.accountTotalsByAccount
        ? accounts.reduce((sum, a) => sum + (Number(a.totalActivities) || 0), 0)
        : Number(c.accountStats?.totalActivityCount) || 0,
      timeInActivitiesSeconds: meta.accountTotalsByAccount
        ? accounts.reduce((sum, a) => sum + (Number(a.timeInActivitiesSeconds) || 0), 0)
        : Math.round(Number(c.accountStats?.totalActivityTime) || 0),
      timeInActivitiesAtLeast: meta.accountTotalsByAccount
        ? accounts.some((a) => a.timeInActivitiesAtLeast)
        : !!c.accountStats?.totalActivityTimeAtLeast,
      bungiePlayedSeconds: Math.round(
        Number(c.accountStats?.bungieTotalTime) || 0
      ),
      sealCount: Number(c.accountStats?.totalSeals) || 0,
      perTypeCounts,
    },
    tabsNonEmpty,
  };
}
