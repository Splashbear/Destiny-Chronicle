/**
 * Splashbear 6-account accuracy baseline (SAFE_ACCURACY_FIXES Step 0).
 * Per-account numbers for diffing before/after data merges and accuracy PRs.
 * Read-side only — does not change how the app computes stats.
 */

export const ACCURACY_SNAPSHOT_VERSION = 1 as const;

/** Fixed journal dates probed on every capture (UTC calendar days). */
export const ACCURACY_JOURNAL_DATES = [
  '2015-09-15',
  '2017-09-06',
  '2018-09-14',
  '2020-11-10',
  '2024-04-23',
] as const;

export type AccuracyTabKey =
  | 'activities'
  | 'firsts'
  | 'breakdown'
  | 'titles'
  | 'playedWith'
  | 'tyra';

export interface AccuracyAccountRef {
  key: string;
  label: string;
  game: 'D1' | 'D2';
  membershipId: string;
  membershipType: number;
  platform: string;
  displayName: string;
}

/** Standard 6-account Splashbear test case (D2 Xbox/PSN/Steam, D1 Xbox/PSN Splashbear, D1 Puddlecubs PSN). */
export const ACCURACY_FIXTURE_ACCOUNTS: AccuracyAccountRef[] = [
  {
    key: 'd2-xbox-splashbear',
    label: 'D2 Xbox Splashbear',
    game: 'D2',
    membershipId: '4611686018429785995',
    membershipType: 1,
    platform: 'Xbox',
    displayName: 'Splashbear#1078',
  },
  {
    key: 'd2-psn-splashbear',
    label: 'D2 PSN Splashbear',
    game: 'D2',
    membershipId: '4611686018465122437',
    membershipType: 2,
    platform: 'PlayStation',
    displayName: 'Splashbear#1078',
  },
  {
    key: 'd2-steam-splashbear',
    label: 'D2 Steam Splashbear',
    game: 'D2',
    membershipId: '4611686018467188288',
    membershipType: 3,
    platform: 'Steam',
    displayName: 'Splashbear#1078',
  },
  {
    key: 'd1-xbox-splashbear',
    label: 'D1 Xbox Splashbear',
    game: 'D1',
    membershipId: '4611686018429785995',
    membershipType: 1,
    platform: 'Xbox',
    displayName: 'Splashbear',
  },
  {
    key: 'd1-psn-splashbear',
    label: 'D1 PSN Splashbear',
    game: 'D1',
    membershipId: '4611686018465122437',
    membershipType: 2,
    platform: 'PlayStation',
    displayName: 'Splashbear',
  },
  {
    key: 'd1-psn-puddlecubs',
    label: 'D1 PSN Puddlecubs',
    game: 'D1',
    membershipId: '4611686018452484164',
    membershipType: 2,
    platform: 'PlayStation',
    displayName: 'puddlecubs',
  },
];

export const ACCURACY_BASELINE_FILENAME = 'accuracy-splashbear-6.json';

export interface AccuracyFirstRow {
  name: string;
  type: string;
  completionDate: string;
  referenceId: string;
}

export interface AccuracyAccountSlice {
  key: string;
  game: 'D1' | 'D2';
  membershipId: string;
  membershipType: number;
  /** Account Summary card: Total Activities (IndexedDB count when wired). */
  totalActivities: number;
  /**
   * Account Summary card totalTime (seconds). Today this is often Bungie character
   * minutes — labeled in the snapshot so Step 2 diffs stay honest.
   */
  cardTotalTimeSeconds: number;
  totalSeals: number;
  /** Per activity-type counts from the host activities cache for this account (may be sparse). */
  activityTypeCounts: Record<string, number>;
  firstsCount: number;
  firstsTop10: AccuracyFirstRow[];
  /** Breakdown row count after loadActivityBreakdown (0 if not loaded). */
  breakdownRowCount: number;
  /** Sum of breakdown row counts (activity instances in breakdown). */
  breakdownTotalCount: number;
  /** D1 medal total from tyraMedalsLean / accomplishments when available; else null. */
  d1MedalCount: number | null;
  journalCounts: Record<string, number>;
}

export interface AccuracySnapshot {
  version: typeof ACCURACY_SNAPSHOT_VERSION;
  label: string;
  /** production | local | custom */
  source: string;
  baseUrl: string;
  capturedAt: string;
  loadTimeMs: number;
  accounts: AccuracyAccountSlice[];
  /** Combined Account Summary rollup (all selected). */
  aggregate: {
    totalActivities: number;
    /** totalActivityTime from accountStats (activity durations + current fallbacks). */
    timeInActivitiesSeconds: number;
    bungiePlayedSeconds: number;
    sealCount: number;
    perTypeCounts: Record<string, number>;
  };
  tabsNonEmpty: Record<AccuracyTabKey, boolean>;
}

export interface AccuracyDiff {
  path: string;
  expected: unknown;
  actual: unknown;
}

function asGame(game: string | undefined): 'D1' | 'D2' {
  return game === 'D1' ? 'D1' : 'D2';
}

function sortTypeCounts(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(counts).sort()) {
    out[k] = Number(counts[k]) || 0;
  }
  return out;
}

function sortJournal(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of ACCURACY_JOURNAL_DATES) {
    out[d] = Number(counts[d]) || 0;
  }
  return out;
}

function normalizeFirsts(rows: AccuracyFirstRow[]): AccuracyFirstRow[] {
  return rows
    .map((r) => ({
      name: String(r.name || ''),
      type: String(r.type || ''),
      completionDate: String(r.completionDate || '').slice(0, 10),
      referenceId: String(r.referenceId || ''),
    }))
    .slice(0, 10);
}

/** Canonical form for equality (drops label / capturedAt / loadTimeMs / baseUrl volatility). */
export function canonicalAccuracySnapshot(
  snap: AccuracySnapshot
): Omit<AccuracySnapshot, 'label' | 'capturedAt' | 'loadTimeMs' | 'baseUrl'> {
  const accounts = [...snap.accounts]
    .map((a) => ({
      key: a.key,
      game: asGame(a.game),
      membershipId: String(a.membershipId),
      membershipType: Number(a.membershipType) || 0,
      totalActivities: Number(a.totalActivities) || 0,
      cardTotalTimeSeconds: Math.round(Number(a.cardTotalTimeSeconds) || 0),
      totalSeals: Number(a.totalSeals) || 0,
      activityTypeCounts: sortTypeCounts(a.activityTypeCounts || {}),
      firstsCount: Number(a.firstsCount) || 0,
      firstsTop10: normalizeFirsts(a.firstsTop10 || []),
      breakdownRowCount: Number(a.breakdownRowCount) || 0,
      breakdownTotalCount: Number(a.breakdownTotalCount) || 0,
      d1MedalCount: a.d1MedalCount == null ? null : Number(a.d1MedalCount) || 0,
      journalCounts: sortJournal(a.journalCounts || {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));

  const tabsNonEmpty: Record<AccuracyTabKey, boolean> = {
    activities: !!snap.tabsNonEmpty?.activities,
    firsts: !!snap.tabsNonEmpty?.firsts,
    breakdown: !!snap.tabsNonEmpty?.breakdown,
    titles: !!snap.tabsNonEmpty?.titles,
    playedWith: !!snap.tabsNonEmpty?.playedWith,
    tyra: !!snap.tabsNonEmpty?.tyra,
  };

  return {
    version: ACCURACY_SNAPSHOT_VERSION,
    source: snap.source || '',
    accounts,
    aggregate: {
      totalActivities: Number(snap.aggregate?.totalActivities) || 0,
      timeInActivitiesSeconds: Math.round(Number(snap.aggregate?.timeInActivitiesSeconds) || 0),
      bungiePlayedSeconds: Math.round(Number(snap.aggregate?.bungiePlayedSeconds) || 0),
      sealCount: Number(snap.aggregate?.sealCount) || 0,
      perTypeCounts: sortTypeCounts(snap.aggregate?.perTypeCounts || {}),
    },
    tabsNonEmpty,
  };
}

/** Deep-diff of two snapshots (canonical). Empty = match. */
export function diffAccuracySnapshots(
  expected: AccuracySnapshot,
  actual: AccuracySnapshot
): AccuracyDiff[] {
  const a = canonicalAccuracySnapshot(expected) as Record<string, unknown>;
  const b = canonicalAccuracySnapshot(actual) as Record<string, unknown>;
  const diffs: AccuracyDiff[] = [];

  function walk(exp: unknown, act: unknown, path: string): void {
    if (Array.isArray(exp) || Array.isArray(act)) {
      const ea = Array.isArray(exp) ? exp : [];
      const aa = Array.isArray(act) ? act : [];
      if (ea.length !== aa.length) {
        diffs.push({ path: `${path}.length`, expected: ea.length, actual: aa.length });
      }
      const n = Math.max(ea.length, aa.length);
      for (let i = 0; i < n; i++) {
        walk(ea[i], aa[i], `${path}[${i}]`);
      }
      return;
    }
    if (exp !== null && typeof exp === 'object' && act !== null && typeof act === 'object') {
      const keys = Array.from(
        new Set([...Object.keys(exp as object), ...Object.keys(act as object)])
      ).sort();
      for (const k of keys) {
        walk(
          (exp as Record<string, unknown>)[k],
          (act as Record<string, unknown>)[k],
          path ? `${path}.${k}` : k
        );
      }
      return;
    }
    if (exp !== act) {
      diffs.push({ path: path || '(root)', expected: exp, actual: act });
    }
  }

  walk(a, b, '');
  return diffs;
}

/** Share `players` JSON for the 6-account fixture. */
export function accuracyFixturePlayersJson(): string {
  return JSON.stringify(
    ACCURACY_FIXTURE_ACCOUNTS.map((a) => ({
      displayName: a.displayName,
      membershipId: a.membershipId,
      membershipType: a.membershipType,
      game: a.game,
      platform: a.platform,
    }))
  );
}
