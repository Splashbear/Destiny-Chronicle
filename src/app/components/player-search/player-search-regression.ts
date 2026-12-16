// @ts-nocheck
/** E2E regression probe helpers (CODE_CLEANUP_SPEC). */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { buildRegressionBaseline } from '../../utils/regression-baseline';
import {
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_JOURNAL_DATES,
  ACCURACY_SNAPSHOT_VERSION,
  type AccuracyAccountSlice,
  type AccuracySnapshot,
  type AccuracyTabKey,
} from '../../utils/accuracy-snapshot';
import { canonicalAccountKey } from '../../utils/account-key';
import { regressionDateOnly } from '../../utils/regression-baseline';

export function installRegressionProbe(c: any): void {
  if (typeof window === 'undefined') return;
  const w = window as any;
  w.__dcRegression = {
    playedWithTop10: w.__dcRegression?.playedWithTop10 || [],
    getSnapshot: () => c.getRegressionSnapshot(),
    ready: () => c.isRegressionSnapshotReady(),
    awaitTitles: () => c.ensureTitlesForRegression(),
    getAccuracySnapshot: (meta) => c.getAccuracySnapshot(meta),
    prepareAccuracySnapshot: () => c.prepareAccuracySnapshot(),
    /** Playwright helpers — thin facade over the live host (no secrets). */
    host: () => ({
      get activeTab() {
        return c.activeTab;
      },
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
  const d2 = c.selectedPlayers.filter((p) => !c.isD1Player(p));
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
  if (c.accountStatsPending) return false;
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

  return buildRegressionBaseline({
    label: 'splashbear-psn-puddlecubs-d1',
    capturedAt: new Date().toISOString(),
    accounts: c.selectedPlayers.map((p) => ({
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

/**
 * Warm tabs, breakdown, journal dates, and medals before getAccuracySnapshot.
 * No product behavior change — read/navigate only.
 */
export async function prepareAccuracySnapshot(c: any): Promise<{
  journalByAccount: Record<string, Record<string, number>>;
  tabsNonEmpty: Record<AccuracyTabKey, boolean>;
  d1MedalCount: number | null;
}> {
  const tabsNonEmpty: Record<AccuracyTabKey, boolean> = {
    activities: false,
    firsts: false,
    breakdown: false,
    titles: false,
    playedWith: false,
    tyra: false,
  };

  const visit = async (tab: string, key: AccuracyTabKey, check: () => boolean) => {
    try {
      if (typeof c.onTabChange === 'function') await Promise.resolve(c.onTabChange(tab));
      else if (typeof c.onMobileBottomTab === 'function') await Promise.resolve(c.onMobileBottomTab(tab));
      await sleep(400);
      tabsNonEmpty[key] = check();
    } catch {
      tabsNonEmpty[key] = false;
    }
  };

  await visit('activities', 'activities', () => (c.filteredActivitiesForDate?.length || 0) > 0 || (c.accountStats?.totalActivityCount || 0) > 0);
  await visit('firsts', 'firsts', () => {
    const map = c.guardianFirstsMap || {};
    return Object.values(map).some((list: any) => Array.isArray(list) && list.length > 0);
  });

  try {
    await c.loadActivityBreakdown?.({ preserveView: true });
    await sleep(800);
  } catch {
    /* ignore */
  }
  await visit(
    'breakdown',
    'breakdown',
    () => (c.activityBreakdownRows?.length || 0) > 0 || (c.breakdownActiveTimeSeconds || 0) > 0
  );

  await visit(
    'titles',
    'titles',
    () => (c.aggregatedTitles?.length || 0) > 0 || (c.accountStats?.totalSeals || 0) > 0
  );

  await visit('playedWith', 'playedWith', () => {
    const probe = (window as any).__dcRegression;
    return (probe?.playedWithTop10?.length || 0) > 0;
  });

  await visit('yearInReview', 'tyra', () => {
    try {
      c.publishTyraNotesContext?.();
    } catch {
      /* ignore */
    }
    return !!(c.tyra?.notesContext?.() || c.tyraNotesContext);
  });

  // Journal: per selected date, count activities matching each fixture account.
  const journalByAccount: Record<string, Record<string, number>> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    journalByAccount[acct.key] = {};
    for (const d of ACCURACY_JOURNAL_DATES) journalByAccount[acct.key][d] = 0;
  }

  for (const date of ACCURACY_JOURNAL_DATES) {
    try {
      c.validateAndSetDate?.(date);
      // Wait for day load to settle (loading flag or short poll).
      const start = Date.now();
      while (Date.now() - start < 45_000) {
        if (!c.dateActivityLoading && !c.loading?.['date']) break;
        await sleep(250);
      }
      await sleep(400);
      const list = c.filteredActivitiesForDate || [];
      for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
        const n = list.filter(
          (a: any) =>
            String(a.membershipId) === acct.membershipId &&
            (a.game === 'D1' ? 'D1' : 'D2') === acct.game &&
            (Number(a.membershipType) || 0) === acct.membershipType
        ).length;
        // Legacy rows may omit membershipType — count by game+membershipId then.
        const fallback =
          n > 0
            ? n
            : list.filter(
                (a: any) =>
                  String(a.membershipId) === acct.membershipId &&
                  (a.game === 'D1' ? 'D1' : 'D2') === acct.game &&
                  (!a.membershipType || Number(a.membershipType) === 0)
              ).length;
        journalByAccount[acct.key][date] = n || fallback;
      }
    } catch {
      /* leave zeros */
    }
  }

  let d1MedalCount: number | null = null;
  const medals = c.tyraMedalsLean;
  if (Array.isArray(medals) && medals.length) {
    d1MedalCount = medals.reduce((s: number, m: any) => s + (Number(m.count) || 0), 0);
  }

  return { journalByAccount, tabsNonEmpty, d1MedalCount };
}

export function getAccuracySnapshot(
  c: any,
  meta: {
    label?: string;
    source?: string;
    baseUrl?: string;
    loadTimeMs?: number;
    journalByAccount?: Record<string, Record<string, number>>;
    tabsNonEmpty?: Record<AccuracyTabKey, boolean>;
    d1MedalCount?: number | null;
  } = {}
): AccuracySnapshot {
  const platByKey = new Map<string, any>();
  for (const row of c.perPlatformStats || []) {
    if (row?.accountKey) platByKey.set(String(row.accountKey), row);
  }

  const breakdownRows = c.activityBreakdownRows || [];
  const breakdownRowCount = breakdownRows.length;
  const breakdownTotalCount = breakdownRows.reduce(
    (s: number, r: any) => s + (Number(r.count) || 0),
    0
  );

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
    const typeCounts: Record<string, number> = {};
    const acts = c.activities?.[pKey] || [];
    for (const act of acts) {
      let typeName = 'other';
      try {
        typeName =
          c.manifest?.getActivityType?.(
            act.activityDetails?.referenceId,
            act.activityDetails?.mode,
            player.game === 'D1'
          ) || 'other';
      } catch {
        typeName = 'other';
      }
      typeCounts[typeName] = (typeCounts[typeName] || 0) + 1;
    }

    const journalCounts: Record<string, number> = {};
    for (const d of ACCURACY_JOURNAL_DATES) {
      journalCounts[d] = meta.journalByAccount?.[key]?.[d] ?? 0;
    }

    accounts.push({
      key,
      game: player.game === 'D1' ? 'D1' : 'D2',
      membershipId: String(player.membershipId),
      membershipType: Number(player.membershipType) || 0,
      totalActivities: Number(plat?.totalActivities) || 0,
      cardTotalTimeSeconds: Math.round(Number(plat?.totalTime) || 0),
      totalSeals: Number(plat?.totalSeals) || 0,
      activityTypeCounts: typeCounts,
      firstsCount: firstsList.length,
      firstsTop10: sortedFirsts.slice(0, 10).map((f: any) => ({
        name: String(f.name || ''),
        type: String(f.type || ''),
        completionDate: regressionDateOnly(f.completionDate || f.period),
        referenceId: String(f.referenceId || ''),
      })),
      breakdownRowCount,
      breakdownTotalCount,
      d1MedalCount: player.game === 'D1' ? meta.d1MedalCount ?? null : null,
      journalCounts,
    });
  }

  // Ensure every fixture account appears even if load dropped one (zeros).
  for (const fix of ACCURACY_FIXTURE_ACCOUNTS) {
    if (accounts.some((a) => a.key === fix.key)) continue;
    const journalCounts: Record<string, number> = {};
    for (const d of ACCURACY_JOURNAL_DATES) {
      journalCounts[d] = meta.journalByAccount?.[fix.key]?.[d] ?? 0;
    }
    accounts.push({
      key: fix.key,
      game: fix.game,
      membershipId: fix.membershipId,
      membershipType: fix.membershipType,
      totalActivities: 0,
      cardTotalTimeSeconds: 0,
      totalSeals: 0,
      activityTypeCounts: {},
      firstsCount: 0,
      firstsTop10: [],
      breakdownRowCount: 0,
      breakdownTotalCount: 0,
      d1MedalCount: fix.game === 'D1' ? meta.d1MedalCount ?? null : null,
      journalCounts,
    });
  }

  const perType = c.accountStats?.perType || {};
  const perTypeCounts: Record<string, number> = {};
  for (const [t, v] of Object.entries(perType)) {
    perTypeCounts[t] = Number((v as any)?.count) || 0;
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

  return {
    version: ACCURACY_SNAPSHOT_VERSION,
    label: meta.label || 'accuracy-splashbear-6',
    source: meta.source || 'unknown',
    baseUrl: meta.baseUrl || '',
    capturedAt: new Date().toISOString(),
    loadTimeMs: Math.round(Number(meta.loadTimeMs) || 0),
    accounts: accounts.sort((a, b) => a.key.localeCompare(b.key)),
    aggregate: {
      totalActivities: Number(c.accountStats?.totalActivityCount) || 0,
      timeInActivitiesSeconds: Math.round(
        Number(c.accountStats?.totalActivityTime ?? c.accountStats?.totalTime) || 0
      ),
      bungiePlayedSeconds: Math.round(
        Number(c.accountStats?.bungieTotalTime ?? c.accountStats?.totalTime) || 0
      ),
      sealCount: Number(c.accountStats?.totalSeals) || 0,
      perTypeCounts,
    },
    tabsNonEmpty,
  };
}
