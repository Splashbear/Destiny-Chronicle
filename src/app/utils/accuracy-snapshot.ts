/**
 * Splashbear 6-account accuracy baseline (SAFE_ACCURACY_FIXES Step 0).
 * Per-account numbers for diffing before/after data merges and accuracy PRs.
 * Read-side only — does not change how the app computes stats.
 */

export const ACCURACY_SNAPSHOT_VERSION = 2 as const;

/** Fixed journal dates probed on every capture (UTC calendar days). */
export const ACCURACY_JOURNAL_DATES = [
  '2015-09-15',
  /**
   * Non-zero D1 PSN Splashbear journal day (local calendar; Activities tab rule).
   * UTC period.slice(0,10) once showed 34 here — that is not the journal count.
   */
  '2017-07-24',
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

/** Playwright + journal calendar-day pin for reproducible accuracy captures. */
export const ACCURACY_TIMEZONE_ID = 'America/New_York';

/**
 * Documented wrong numbers still present in the live UI / snapshot until later PRs.
 * Diff gates should treat these as expected debt, not surprise regressions.
 */
export const ACCURACY_DEFAULT_KNOWN_WRONG: AccuracyKnownWrong[] = [
  {
    path: 'accounts[d1-xbox-splashbear].totalActivities',
    note: 'Includes 26 duplicate rows; true unique count is 5,108 (observed card count 5,134).',
    observed: 5134,
    expected: 5108,
  },
  {
    path: 'accounts[d2-psn-splashbear].totalActivities',
    note:
      'IDB/card 17,697 = 17,644 unique games + 53 duplicate instanceId rows (accuracy-gap-audit.json). Breakdown shows 17,640 because it also drops 4 Locus of Wailing Grief encounters (real games) — open product decision whether those should count in Breakdown.',
    observed: 17697,
    expected: 17644,
  },
  {
    path: 'accounts[d1-psn-puddlecubs].totalActivities',
    note: 'IDB/card over-counts vs breakdown — all duplicate instanceId rows (accuracy-gap-audit.json).',
    observed: 2519,
    expected: 2501,
  },
  {
    path: 'accounts[d1-psn-splashbear].totalActivities',
    note: 'IDB/card over-counts vs breakdown — duplicate instanceId 6623088669 (accuracy-gap-audit.json).',
    observed: 736,
    expected: 735,
  },
];

export interface AccuracyFirstRow {
  name: string;
  type: string;
  completionDate: string;
  referenceId: string;
}

export interface AccuracyKnownWrong {
  path: string;
  note: string;
  observed?: number;
  expected?: number;
}

export interface AccuracyPlayedWithProbe {
  nonEmpty: boolean;
  partnerCount: number;
  /** probe-ok | proxy-timeout | empty-after-wait | … */
  diagnosis: string;
}

/**
 * Exact definition of `browseReadyMs` / `timings.browseReady.endMs`.
 * Uses the existing probe readiness signal without adding waits or UI steps.
 */
export const ACCURACY_BROWSE_READY_DEFINITION =
  'probe ready() returns true after initial profiles are loaded, before titles, tab stepping, breakdown, Played With, journal dates, medals, and time-in-activities';

/** Wall-clock timing span measured passively (offsets in ms from page open t0). */
export interface AccuracyPhaseTiming {
  /** Offset in ms from page open (t0, just before page.goto). */
  startMs: number;
  /** Offset in ms from page open (t0). Always >= startMs. */
  endMs: number;
  /** Elapsed ms for this phase (endMs - startMs). */
  durationMs: number;
  /**
   * Other phases overlapping this span when steps cannot be split without
   * changing app or probe execution order.
   */
  combinedWith?: string[];
  /** Per-account timings keyed by fixture account key when observable. */
  perAccount?: Record<string, AccuracyPhaseTiming>;
  /** Per-date timings keyed by YYYY-MM-DD (journal phase). */
  perDate?: Record<string, AccuracyPhaseTiming>;
  /** Per-tab timings keyed by tab key (tabs phase). */
  perTab?: Record<string, AccuracyPhaseTiming>;
}

/** Structured per-phase timings for the accuracy snapshot (informational only). */
export interface AccuracyTimings {
  /** Exact definition of browseReadyMs / browseReady.endMs. */
  browseReadyDefinition: string;
  browseReady: AccuracyPhaseTiming;
  titles: AccuracyPhaseTiming;
  tabs: AccuracyPhaseTiming;
  /** Combined-grid breakdown load triggered during tab stepping. */
  breakdownTabLoad?: AccuracyPhaseTiming;
  /** Per-account scoped breakdown aggregation. */
  breakdown: AccuracyPhaseTiming;
  playedWith: AccuracyPhaseTiming;
  journal: AccuracyPhaseTiming;
  /** Per-account IndexedDB activityTypeCounts rollup. */
  typeCounts?: AccuracyPhaseTiming;
  medals: AccuracyPhaseTiming;
  timeInActivities: AccuracyPhaseTiming;
}

/** Build a normalized phase timing with integer, non-negative, monotonic bounds. */
export function makePhaseTiming(
  startMs: number,
  endMs: number,
  extra?: Omit<AccuracyPhaseTiming, 'startMs' | 'endMs' | 'durationMs'>
): AccuracyPhaseTiming {
  const s = Number.isFinite(startMs) ? Math.max(0, Math.round(startMs)) : 0;
  const e = Number.isFinite(endMs) ? Math.max(s, Math.round(endMs)) : s;
  return { startMs: s, endMs: e, durationMs: e - s, ...(extra || {}) };
}

/** Shift a relative phase timing by `offsetMs` (recursively shifts nested maps). */
export function shiftPhaseTiming(t: AccuracyPhaseTiming, offsetMs: number): AccuracyPhaseTiming {
  const shiftMap = (m?: Record<string, AccuracyPhaseTiming>) => {
    if (!m) return undefined;
    const out: Record<string, AccuracyPhaseTiming> = {};
    for (const [k, v] of Object.entries(m)) out[k] = shiftPhaseTiming(v, offsetMs);
    return out;
  };
  return makePhaseTiming(t.startMs + offsetMs, t.endMs + offsetMs, {
    ...(t.combinedWith ? { combinedWith: [...t.combinedWith] } : {}),
    ...(t.perAccount ? { perAccount: shiftMap(t.perAccount) } : {}),
    ...(t.perDate ? { perDate: shiftMap(t.perDate) } : {}),
    ...(t.perTab ? { perTab: shiftMap(t.perTab) } : {}),
  });
}

/** Validate a phase timing (finite, non-negative, endMs >= startMs, durationMs === endMs - startMs). */
export function isValidPhaseTiming(t: AccuracyPhaseTiming | null | undefined): boolean {
  if (!t || typeof t !== 'object') return false;
  const { startMs, endMs, durationMs } = t;
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    !Number.isFinite(durationMs) ||
    startMs < 0 ||
    endMs < startMs ||
    durationMs !== endMs - startMs
  ) {
    return false;
  }
  for (const map of [t.perAccount, t.perDate, t.perTab]) {
    if (map && Object.values(map).some((child) => !isValidPhaseTiming(child))) {
      return false;
    }
  }
  return true;
}

export interface AccuracyAccountSlice {
  key: string;
  game: 'D1' | 'D2';
  membershipId: string;
  membershipType: number;
  /** Account Summary card: Total Activities (IndexedDB count when wired). */
  totalActivities: number;
  /**
   * Account Summary card totalTime (seconds) — Bungie character minutesPlayed
   * (includes orbit / Tower / social).
   */
  cardTotalTimeSeconds: number;
  /**
   * IndexedDB activity durations for this membershipId+game (deduped, social excluded).
   * Must be ≤ cardTotalTimeSeconds (with small slack).
   */
  timeInActivitiesSeconds: number;
  /** True when this account's activity-time sum includes a uint16-capped row. */
  timeInActivitiesAtLeast: boolean;
  /** False when this account has no stored rows for current characters. */
  timeInActivitiesLoaded: boolean;
  totalSeals: number;
  /** Per activity-type counts from IndexedDB for this membershipId+game. */
  activityTypeCounts: Record<string, number>;
  firstsCount: number;
  firstsTop10: AccuracyFirstRow[];
  /** Breakdown rows for this account scope only. */
  breakdownRowCount: number;
  /** Sum of breakdown `runs` for this account scope. */
  breakdownTotalCount: number;
  /** D1 medal totalEarned (0 on D2 accounts). Never null. */
  d1MedalCount: number;
  journalCounts: Record<string, number>;
  /** D2 only: partners after Played With session ready (empty on D1). */
  playedWithPartnerCount: number;
  /** D2 only: top 10 by activitiesTogether. */
  playedWithTop10: Array<{
    displayName: string;
    activitiesTogether: number;
    /** Baseline only: another known name for the same partner, returned when the current Bungie name is unavailable. */
    knownAlias?: string;
  }>;
  /** SHA-256 of the sorted counted instanceId list for this account. */
  instanceIdHash?: string;
}

export interface AccuracySnapshot {
  version: typeof ACCURACY_SNAPSHOT_VERSION;
  label: string;
  /** production | local-prod-archive | custom */
  source: string;
  baseUrl: string;
  capturedAt: string;
  /**
   * UTC instant. Activities, activity time, breakdown, and Played With count
   * only games that started before this. Absent on older baselines.
   */
  activityCutoffUtc?: string;
  /** IANA timezone used for Playwright + local journal day matching (gated). */
  timezoneId: string;
  /**
   * Wall-clock load+probe time. Informational only when loadTimeInformational is true
   * (dev serve / cold archive) — excluded from canonical diff gates.
   */
  loadTimeMs: number;
  /** When true, loadTimeMs is not part of the gated canonical form. */
  loadTimeInformational: boolean;
  /**
   * Wall-clock ms from page open (t0, just before page.goto) until the initial
   * multi-account view is browse-ready (probe ready() === true after initial profiles
   * load, before titles, tab stepping, breakdown, Played With, journal, medals, and
   * time-in-activities). Informational only — excluded from canonical diff gates.
   */
  browseReadyMs?: number;
  /** Per-phase and per-account timings (informational only — excluded from diff gates). */
  timings?: AccuracyTimings;
  /**
   * Marks browseReadyMs and timings as informational only. canonicalAccuracySnapshot
   * always strips browseReadyMs, timings, and timingsInformational from canonical
   * snapshots and diffs regardless of this flag's value.
   */
  timingsInformational?: boolean;
  knownWrong: AccuracyKnownWrong[];
  playedWithProbe: AccuracyPlayedWithProbe;
  accounts: AccuracyAccountSlice[];
  /** Combined Account Summary rollup (all selected). */
  aggregate: {
    totalActivities: number;
    /** totalActivityTime from accountStats (IndexedDB durations, deduped, no social). */
    timeInActivitiesSeconds: number;
    /** True when Time in activities includes uint16-capped rows ("at least"). */
    timeInActivitiesAtLeast: boolean;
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

function normalizeKnownWrong(list: AccuracyKnownWrong[] | undefined): AccuracyKnownWrong[] {
  return [...(list || [])]
    .map((k) => ({
      path: String(k.path || ''),
      note: String(k.note || ''),
      ...(k.observed != null ? { observed: Number(k.observed) } : {}),
      ...(k.expected != null ? { expected: Number(k.expected) } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.note.localeCompare(b.note));
}

/** Canonical form for equality (drops label / capturedAt / baseUrl / informational timings). */
export function canonicalAccuracySnapshot(
  snap: AccuracySnapshot
): Omit<
  AccuracySnapshot,
  | 'label'
  | 'capturedAt'
  | 'loadTimeMs'
  | 'baseUrl'
  | 'browseReadyMs'
  | 'timings'
  | 'timingsInformational'
> {
  const accounts = [...snap.accounts]
    .map((a) => ({
      key: a.key,
      game: asGame(a.game),
      membershipId: String(a.membershipId),
      membershipType: Number(a.membershipType) || 0,
      totalActivities: Number(a.totalActivities) || 0,
      cardTotalTimeSeconds: Math.round(Number(a.cardTotalTimeSeconds) || 0),
      timeInActivitiesSeconds: Math.round(Number(a.timeInActivitiesSeconds) || 0),
      timeInActivitiesAtLeast: !!a.timeInActivitiesAtLeast,
      timeInActivitiesLoaded: a.timeInActivitiesLoaded === true,
      totalSeals: Number(a.totalSeals) || 0,
      activityTypeCounts: sortTypeCounts(a.activityTypeCounts || {}),
      firstsCount: Number(a.firstsCount) || 0,
      firstsTop10: normalizeFirsts(a.firstsTop10 || []),
      breakdownRowCount: Number(a.breakdownRowCount) || 0,
      breakdownTotalCount: Number(a.breakdownTotalCount) || 0,
      d1MedalCount: Number(a.d1MedalCount) || 0,
      journalCounts: sortJournal(a.journalCounts || {}),
      playedWithPartnerCount: Number(a.playedWithPartnerCount) || 0,
      playedWithTop10: (a.playedWithTop10 || [])
        .slice(0, 10)
        .map((p) => ({
          displayName: String(p.displayName || ''),
          activitiesTogether: Number(p.activitiesTogether) || 0,
        })),
      instanceIdHash: String(a.instanceIdHash || ''),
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
    ...(snap.activityCutoffUtc ? { activityCutoffUtc: String(snap.activityCutoffUtc) } : {}),
    timezoneId: String(snap.timezoneId || '') || ACCURACY_TIMEZONE_ID,
    loadTimeInformational: snap.loadTimeInformational !== false,
    knownWrong: normalizeKnownWrong(snap.knownWrong),
    playedWithProbe: {
      nonEmpty: !!snap.playedWithProbe?.nonEmpty,
      partnerCount: Number(snap.playedWithProbe?.partnerCount) || 0,
      diagnosis: String(snap.playedWithProbe?.diagnosis || ''),
    },
    accounts,
    aggregate: {
      totalActivities: Number(snap.aggregate?.totalActivities) || 0,
      timeInActivitiesSeconds: Math.round(Number(snap.aggregate?.timeInActivitiesSeconds) || 0),
      timeInActivitiesAtLeast: !!snap.aggregate?.timeInActivitiesAtLeast,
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
  // The API returns saved partner names when refreshing current names from Bungie times out
  // or fails (for example, just after a restart). Accept only the recorded alias for that
  // exact account and top-10 position; positions, activity counts and other names stay strict.
  const expectedAccounts = a['accounts'] as AccuracySnapshot['accounts'];
  const actualAccounts = b['accounts'] as AccuracySnapshot['accounts'];
  const originalAccounts = expected.accounts || [];
  const aliasPaths = new Set<string>();
  expectedAccounts.forEach((exp, i) => {
    const act = actualAccounts[i];
    if (!act || exp.key !== act.key || exp.game !== act.game ||
        exp.membershipId !== act.membershipId || exp.membershipType !== act.membershipType) return;
    const original = originalAccounts.find((o) =>
      o.key === exp.key && asGame(o.game) === exp.game &&
      String(o.membershipId) === exp.membershipId && (Number(o.membershipType) || 0) === exp.membershipType);
    (exp.playedWithTop10 || []).forEach((p, j) => {
      const alias = original?.playedWithTop10?.[j]?.knownAlias;
      if (alias && act.playedWithTop10?.[j]?.displayName === alias && act.playedWithTop10[j].activitiesTogether === p.activitiesTogether) {
        aliasPaths.add('accounts[' + i + '].playedWithTop10[' + j + '].displayName');
      }
    });
  });
  const remaining = diffs.filter((d) => !aliasPaths.has(d.path));
  // Profile minutes keep growing with new play and have no game start to cut off.
  // A decrease still fails: those minutes should only grow.
  if (expected.activityCutoffUtc && actual.activityCutoffUtc) {
    return remaining.filter((d) => {
      const profileMinutes =
        d.path === 'aggregate.bungiePlayedSeconds' ||
        /^accounts\[\d+\]\.cardTotalTimeSeconds$/.test(d.path);
      if (!profileMinutes) return true;
      return Number(d.actual) < Number(d.expected);
    });
  }
  return remaining;
}

/** Stable sort for counted instance ids (numeric when both sides are numeric). */
export function sortAccuracyInstanceIds(ids: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (!id || id === '0') continue;
    unique.add(id);
  }
  return [...unique].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** File body for one account's counted instance ids: sorted, one id per line. */
export function formatAccuracyInstanceIdList(ids: readonly string[]): string {
  const sorted = sortAccuracyInstanceIds(ids);
  return sorted.length ? `${sorted.join('\n')}\n` : '';
}

/** Instance ids present in only one of the two counted lists. */
export function diffAccuracyInstanceIds(
  expected: readonly string[],
  actual: readonly string[]
): { added: string[]; removed: string[] } {
  const exp = new Set(sortAccuracyInstanceIds(expected));
  const act = new Set(sortAccuracyInstanceIds(actual));
  return {
    added: sortAccuracyInstanceIds([...act].filter((id) => !exp.has(id))),
    removed: sortAccuracyInstanceIds([...exp].filter((id) => !act.has(id))),
  };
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
