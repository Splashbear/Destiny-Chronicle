/**
 * SAFE_ACCURACY_FIXES Step 0 — Splashbear 6-account accuracy snapshot.
 *
 * Capture baseline A (production):
 *   set UPDATE_ACCURACY_BASELINE=1
 *   set BASE_URL=https://destinychronicle.com
 *   npx playwright test e2e/accuracy-snapshot.spec.ts
 *
 * Compare against committed baseline:
 *   npm run e2e:accuracy
 *
 * Move activityCutoffUtc forward on purpose, then recapture with npm run e2e:accuracy:update.
 *
 * Diff two JSON files:
 *   npm run accuracy:diff -- e2e/baselines/accuracy-splashbear-6.json path/to/other.json
 */

import { test, expect } from '@playwright/test';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  ACCURACY_BASELINE_FILENAME,
  ACCURACY_BROWSE_READY_DEFINITION,
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_TIMEZONE_ID,
  accuracyFixturePlayersJson,
  diffAccuracyInstanceIds,
  diffAccuracySnapshots,
  formatAccuracyInstanceIdList,
  isValidPhaseTiming,
  makePhaseTiming,
  shiftPhaseTiming,
  type AccuracyPhaseTiming,
  type AccuracySnapshot,
  type AccuracyTimings,
} from '../src/app/utils/accuracy-snapshot';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const LOAD_TIMEOUT_MS = 20 * 60_000;
const TIME_IN_ACTIVITIES_LOADED_TIMEOUT_MS = 180_000;
const UPDATE =
  process.env['UPDATE_ACCURACY_BASELINE'] === '1' ||
  process.env['UPDATE_ACCURACY_BASELINE'] === 'true';
const BASELINE_PATH = path.join(__dirname, 'baselines', ACCURACY_BASELINE_FILENAME);
const IDS_DIR = path.join(__dirname, 'baselines', 'ids');

function hashInstanceIdList(ids: readonly string[]): string {
  return createHash('sha256').update(formatAccuracyInstanceIdList(ids), 'utf8').digest('hex');
}

function readBaselineInstanceIds(accountKey: string): string[] {
  const file = path.join(IDS_DIR, `${accountKey}.txt`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function writeInstanceIdLists(idsByAccount: Record<string, string[]>): Record<string, string> {
  fs.mkdirSync(IDS_DIR, { recursive: true });
  const hashes: Record<string, string> = {};
  for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
    const ids = idsByAccount[acct.key] || [];
    const body = formatAccuracyInstanceIdList(ids);
    fs.writeFileSync(path.join(IDS_DIR, `${acct.key}.txt`), body, 'utf8');
    hashes[acct.key] = hashInstanceIdList(ids);
  }
  return hashes;
}

function printInstanceIdDiffs(
  expectedAccounts: AccuracySnapshot['accounts'],
  actualAccounts: AccuracySnapshot['accounts'],
  actualIds: Record<string, string[]>
): void {
  for (const expected of expectedAccounts) {
    const actual = actualAccounts.find((a) => a.key === expected.key);
    if (!actual || (actual.totalActivities === expected.totalActivities && actual.instanceIdHash === expected.instanceIdHash)) continue;
    const diff = diffAccuracyInstanceIds(readBaselineInstanceIds(expected.key), actualIds[expected.key] || []);
    console.error(
      `[accuracy] ${expected.key} instanceIds added (${diff.added.length}): ${diff.added.join(', ') || '(none)'}`
    );
    console.error(
      `[accuracy] ${expected.key} instanceIds removed (${diff.removed.length}): ${diff.removed.join(', ') || '(none)'}`
    );
  }
}
/** Optional override path for gated captures (triple-run stability checks). */
const CAPTURE_OUT = (process.env['ACCURACY_CAPTURE_OUT'] || '').trim();

function shareUrl(): string {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set('players', accuracyFixturePlayersJson());
  return url.toString();
}

type DcProbe = {
  ready: () => boolean;
  prepareAccuracySnapshot: (opts?: { activityCutoffUtc?: string }) => Promise<{
    journalByAccount: Record<string, Record<string, number>>;
    tabsNonEmpty: AccuracySnapshot['tabsNonEmpty'];
    d1MedalByAccount: Record<string, number>;
    typeCountsByAccount: Record<string, Record<string, number>>;
    instanceIdsByAccount: Record<string, string[]>;
    breakdownByAccount: Record<string, { rowCount: number; totalCount: number }>;
    playedWithByAccount: Record<
      string,
      { partnerCount: number; top10: Array<{ displayName: string; activitiesTogether: number }> }
    >;
    playedWithProbe: AccuracySnapshot['playedWithProbe'];
    accountTotalsByAccount?: Record<
      string,
      { totalActivities: number; timeInActivitiesSeconds: number; timeInActivitiesAtLeast: boolean }
    >;
    cardTotalsByAccount?: Record<
      string,
      { totalActivities: number; timeInActivitiesSeconds: number; hasPostCutoffRow: boolean }
    >;
    activityCutoffUtc?: string;
    phaseTimings?: {
      tabs: AccuracyPhaseTiming;
      breakdownTabLoad: AccuracyPhaseTiming;
      breakdown: AccuracyPhaseTiming;
      playedWith: AccuracyPhaseTiming;
      journal: AccuracyPhaseTiming;
      typeCounts: AccuracyPhaseTiming;
      medals: AccuracyPhaseTiming;
      timeInActivities: AccuracyPhaseTiming;
    };
  }>;
  getAccuracySnapshot: (meta: Record<string, unknown>) => AccuracySnapshot;
  awaitTitles?: () => Promise<void>;
  timeInActivitiesAllLoaded?: () => boolean;
  awaitTimeInActivitiesLoaded?: (timeoutMs?: number) => Promise<void>;
};

async function waitForProbe(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as { __dcRegression?: DcProbe }).__dcRegression?.getAccuracySnapshot,
    { timeout: 60_000 }
  );
}

async function waitReady(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => !!(window as unknown as { __dcRegression?: DcProbe }).__dcRegression?.ready?.(),
    { timeout: LOAD_TIMEOUT_MS }
  );
}

test.describe('Accuracy snapshot (Splashbear 6 accounts)', () => {
  // Cold 6-account load + journal + medals + per-D2 Played With can exceed 45m.
  test.setTimeout(60 * 60_000);
  // Pin local calendar-day journal matching (Activities uses getMonth/getDate).
  test.use({ timezoneId: ACCURACY_TIMEZONE_ID });

  test('capture or compare Splashbear 6-account accuracy baseline', async ({ page }) => {
    expect(ACCURACY_FIXTURE_ACCOUNTS.length).toBe(6);

    const t0 = Date.now();
    // Record archive and Bungie requests to explain slow loads and probe failures.
    type NetRecord = { endpoint: string; started: number; ms?: number; status?: number; failure?: string; beforeReady: boolean };
    const net: NetRecord[] = [];
    const netByRequest = new Map<import('@playwright/test').Request, NetRecord>();
    let browseReadySeen = false;
    page.on('request', (req) => {
      let u: URL;
      try { u = new URL(req.url()); } catch { return; }
      const isApi = u.pathname.startsWith('/dc-archive') || u.pathname.startsWith('/Platform') ||
        u.pathname.startsWith('/d1/') || /(^|\.)bungie\.net$/.test(u.hostname) ||
        u.hostname === 'api.destinychronicle.com';
      if (!isApi) return;
      // Hide identifiers in diagnostic output.
      const endpoint = `${req.method()} ${u.pathname.replace(/\d{6,}/g, ':id')}`;
      const rec: NetRecord = { endpoint, started: Date.now(), beforeReady: !browseReadySeen };
      net.push(rec);
      netByRequest.set(req, rec);
    });
    page.on('response', (res) => {
      const rec = netByRequest.get(res.request());
      if (rec) rec.status = res.status();
    });
    page.on('requestfinished', (req) => {
      const rec = netByRequest.get(req);
      if (rec) rec.ms = Date.now() - rec.started;
    });
    page.on('requestfailed', (req) => {
      const rec = netByRequest.get(req);
      if (rec) {
        rec.ms = Date.now() - rec.started;
        rec.failure = req.failure()?.errorText || 'failed';
      }
    });
    const reportNetwork = (label: string, records: NetRecord[]) => {
      const failed = records.filter((r) => r.failure || (r.status !== undefined && r.status >= 400));
      const groups = new Map<string, { count: number; totalMs: number; maxMs: number; failed: number }>();
      for (const r of records) {
        const g = groups.get(r.endpoint) || { count: 0, totalMs: 0, maxMs: 0, failed: 0 };
        const ms = r.ms ?? (Date.now() - r.started);
        g.count++;
        g.totalMs += ms;
        g.maxMs = Math.max(g.maxMs, ms);
        if (r.failure || (r.status !== undefined && r.status >= 400)) g.failed++;
        groups.set(r.endpoint, g);
      }
      const slowest = [...groups.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs).slice(0, 8)
        .map(([endpoint, g]) => `${endpoint} n=${g.count} total=${g.totalMs}ms max=${g.maxMs}ms failed=${g.failed}`);
      const failures = new Map<string, number>();
      for (const r of failed) {
        const k = `${r.endpoint} ${r.failure ? `network ${r.failure}` : `HTTP ${r.status}`}`;
        failures.set(k, (failures.get(k) || 0) + 1);
      }
      console.log(`[accuracy] network ${label}: requests=${records.length}; slowest: ${slowest.join(' | ') || 'none'}`);
      console.log(
        `[accuracy] network ${label} errors: ` +
        ([...failures.entries()].map(([k, n]) => `${k} x${n}`).join(' | ') || 'none')
      );
    };
    const url = shareUrl();
    console.log('[accuracy] goto', url.slice(0, 140) + '…');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await waitForProbe(page);

    // Do not wait on the old "All Profiles Loaded" / "Successfully loaded" DOM text:
    // "All Profiles Loaded" was removed in 19d1489, and showSuccessMessage() calls
    // window.alert() (returning early under navigator.webdriver) without writing to the DOM.
    // Waiting on it burned a full 180s timeout before checking the authoritative probe ready().
    try {
      await waitReady(page);
    } catch (err) {
      const diag = await page.evaluate(() => {
        const w = window as unknown as { __dcRegression?: DcProbe };
        return { ready: w.__dcRegression?.ready?.() ?? false, href: location.href.slice(0, 160) };
      });
      console.error('[accuracy] not ready', diag, err);
      throw err;
    }
    // Browse-ready: probe ready() is true after initial profiles load, before titles/tabs/probes.
    const tBrowseReady = Date.now();
    const browseReadyMs = Math.max(0, tBrowseReady - t0);
    browseReadySeen = true;
    reportNetwork('before browse-ready', net.filter((r) => r.beforeReady));

    const tTitlesStart = Date.now();
    await page.evaluate(async () => {
      const w = window as unknown as { __dcRegression?: DcProbe };
      await w.__dcRegression?.awaitTitles?.();
    });
    const tTitlesEnd = Date.now();

    const baselineForCutoff = fs.existsSync(BASELINE_PATH)
      ? (JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as AccuracySnapshot)
      : null;
    const activityCutoffUtc = String(
      process.env['ACCURACY_ACTIVITY_CUTOFF'] || baselineForCutoff?.activityCutoffUtc || ''
    ).trim();

    const tPrepStart = Date.now();
    const prepared = await page.evaluate(async (cutoff) => {
      const w = window as unknown as { __dcRegression?: DcProbe };
      return w.__dcRegression!.prepareAccuracySnapshot(cutoff ? { activityCutoffUtc: cutoff } : undefined);
    }, activityCutoffUtc);
    const tPrepEnd = Date.now();
    const prepOffset = tPrepStart - t0;

    // Loud fail if any account's IDB time-in-activities is still not loaded.
    const tTimeCheckStart = Date.now();
    try {
      await page.evaluate(
        async (timeoutMs) => {
          const w = window as unknown as { __dcRegression?: DcProbe };
          const probe = w.__dcRegression;
          if (!probe?.awaitTimeInActivitiesLoaded) {
            throw new Error(
              '[accuracy] probe missing awaitTimeInActivitiesLoaded — rebuild required'
            );
          }
          // prepareAccuracySnapshot already ran awaitTimeInActivitiesLoaded; skip a
          // duplicate full calculateAccountStats() pass when every account is loaded.
          if (!probe.timeInActivitiesAllLoaded?.()) {
            await probe.awaitTimeInActivitiesLoaded(timeoutMs);
          }
        },
        TIME_IN_ACTIVITIES_LOADED_TIMEOUT_MS
      );
    } catch (err) {
      const flags = await page
        .evaluate(() => {
          const w = window as unknown as { __dcRegression?: DcProbe };
          return {
            allLoaded: w.__dcRegression?.timeInActivitiesAllLoaded?.() ?? false,
          };
        })
        .catch(() => ({ allLoaded: false }));
      console.error(
        '[accuracy] timeInActivitiesLoaded wait failed',
        flags,
        err instanceof Error ? err.message : err
      );
      throw err;
    }
    const tTimeCheckEnd = Date.now();

    const loadTimeMs = tTimeCheckEnd - t0;
    const pt = prepared.phaseTimings;
    const shift = (span: AccuracyPhaseTiming | undefined, fallbackStart: number, fallbackEnd: number) =>
      span ? shiftPhaseTiming(span, prepOffset) : makePhaseTiming(fallbackStart - t0, fallbackEnd - t0);
    const inPageTia = pt?.timeInActivities ? shiftPhaseTiming(pt.timeInActivities, prepOffset) : null;
    const timings: AccuracyTimings = {
      browseReadyDefinition: ACCURACY_BROWSE_READY_DEFINITION,
      browseReady: makePhaseTiming(0, browseReadyMs),
      titles: makePhaseTiming(tTitlesStart - t0, tTitlesEnd - t0),
      tabs: shift(pt?.tabs, tPrepStart, tPrepEnd),
      ...(pt?.breakdownTabLoad ? { breakdownTabLoad: shiftPhaseTiming(pt.breakdownTabLoad, prepOffset) } : {}),
      breakdown: shift(pt?.breakdown, tPrepStart, tPrepEnd),
      playedWith: shift(pt?.playedWith, tPrepStart, tPrepEnd),
      journal: shift(pt?.journal, tPrepStart, tPrepEnd),
      ...(pt?.typeCounts ? { typeCounts: shiftPhaseTiming(pt.typeCounts, prepOffset) } : {}),
      medals: shift(pt?.medals, tPrepStart, tPrepEnd),
      timeInActivities: makePhaseTiming(
        inPageTia ? inPageTia.startMs : tTimeCheckStart - t0,
        tTimeCheckEnd - t0
      ),
    };
    // Live destinychronicle.com SPA lacks the probe until this PR merges.
    // Local ng serve + /dc-archive proxy uses the same public archive API as production.
    const source = /destinychronicle\.com/i.test(BASE_URL)
      ? 'production'
      : /localhost|127\.0\.0\.1/i.test(BASE_URL)
        ? 'local-prod-archive'
        : 'custom';

    const instanceIdsByAccount = prepared.instanceIdsByAccount || {};
    const instanceIdHashByAccount: Record<string, string> = {};
    for (const acct of ACCURACY_FIXTURE_ACCOUNTS) {
      instanceIdHashByAccount[acct.key] = hashInstanceIdList(instanceIdsByAccount[acct.key] || []);
    }

    const snap = await page.evaluate(
      ({ meta }) => {
        const w = window as unknown as { __dcRegression?: DcProbe };
        return w.__dcRegression!.getAccuracySnapshot(meta);
      },
      {
        meta: {
          label: 'accuracy-splashbear-6',
          source,
          baseUrl: BASE_URL,
          timezoneId: ACCURACY_TIMEZONE_ID,
          loadTimeMs,
          loadTimeInformational: true,
          browseReadyMs,
          timings,
          timingsInformational: true,
          journalByAccount: prepared.journalByAccount,
          tabsNonEmpty: prepared.tabsNonEmpty,
          d1MedalByAccount: prepared.d1MedalByAccount,
          typeCountsByAccount: prepared.typeCountsByAccount,
          instanceIdHashByAccount,
          breakdownByAccount: prepared.breakdownByAccount,
          playedWithByAccount: prepared.playedWithByAccount,
          playedWithProbe: prepared.playedWithProbe,
          accountTotalsByAccount: prepared.accountTotalsByAccount,
          activityCutoffUtc: prepared.activityCutoffUtc || activityCutoffUtc || undefined,
        },
      }
    );
    for (const acct of snap.accounts) {
      const ids = instanceIdsByAccount[acct.key] || [];
      expect(ids.length, `${acct.key} counted instanceIds`).toBe(acct.totalActivities);
      expect(acct.instanceIdHash).toBe(instanceIdHashByAccount[acct.key]);
      if (activityCutoffUtc) {
        const card = prepared.cardTotalsByAccount?.[acct.key];
        const cutoff = prepared.accountTotalsByAccount?.[acct.key];
        expect(card, `${acct.key} card totals`).toBeDefined();
        expect(cutoff, `${acct.key} cutoff totals`).toBeDefined();
        expect(card!.totalActivities, `${acct.key} card totalActivities`).toBeGreaterThanOrEqual(
          cutoff!.totalActivities
        );
        if (!card!.hasPostCutoffRow) {
          expect(card!.totalActivities, `${acct.key} card totalActivities`).toBe(cutoff!.totalActivities);
          expect(card!.timeInActivitiesSeconds, `${acct.key} card time`).toBe(cutoff!.timeInActivitiesSeconds);
        }
      }
    }

    const phaseSummary = [
      `browseReady:${timings.browseReady.durationMs}ms`,
      `titles:${timings.titles.durationMs}ms`,
      `tabs:${timings.tabs.durationMs}ms`,
      ...(timings.breakdownTabLoad ? [`breakdownTabLoad:${timings.breakdownTabLoad.durationMs}ms`] : []),
      `breakdown:${timings.breakdown.durationMs}ms`,
      `playedWith:${timings.playedWith.durationMs}ms`,
      `journal:${timings.journal.durationMs}ms`,
      ...(timings.typeCounts ? [`typeCounts:${timings.typeCounts.durationMs}ms`] : []),
      `medals:${timings.medals.durationMs}ms`,
      `timeInActivities:${timings.timeInActivities.durationMs}ms`,
    ].join(' ');
    console.log(
      '[accuracy] accounts=',
      snap.accounts.length,
      'activities=',
      snap.aggregate.totalActivities,
      'timeInActivities=',
      snap.aggregate.timeInActivitiesSeconds,
      'loadMs=',
      snap.loadTimeMs,
      'browseReadyMs=',
      snap.browseReadyMs,
      'phases=',
      phaseSummary,
      'tz=',
      snap.timezoneId,
      'playedWith=',
      snap.playedWithProbe?.diagnosis
    );
    reportNetwork('entire run', net);
    expect(Number.isFinite(snap.browseReadyMs)).toBe(true);
    expect((snap.browseReadyMs as number) >= 0).toBe(true);
    const initialSlow = net
      .filter((r) => r.beforeReady)
      .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))
      .slice(0, 5)
      .map((r) => `${r.endpoint} ${r.ms ?? 'unfinished'}ms ${r.failure || r.status || ''}`)
      .join('; ');
    expect(
      snap.browseReadyMs as number,
      `browse-ready took ${snap.browseReadyMs} ms (limit 60000). Slowest initial API requests: ${initialSlow || 'none recorded'}`
    ).toBeLessThanOrEqual(60_000);
    expect(snap.timingsInformational).toBe(true);
    expect(snap.timings).toBeDefined();
    expect(snap.timings?.browseReadyDefinition).toBe(ACCURACY_BROWSE_READY_DEFINITION);
    for (const key of [
      'browseReady',
      'titles',
      'tabs',
      'breakdownTabLoad',
      'breakdown',
      'playedWith',
      'journal',
      'typeCounts',
      'medals',
      'timeInActivities',
    ] as const) {
      const span = snap.timings?.[key];
      expect(span, `missing timing for ${key}`).toBeDefined();
      expect(isValidPhaseTiming(span!), `invalid timing for ${key}: ${JSON.stringify(span)}`).toBe(
        true
      );
    }
    expect(snap.timezoneId).toBe(ACCURACY_TIMEZONE_ID);
    const unloaded = snap.accounts.filter((a) => a.timeInActivitiesLoaded !== true).map((a) => a.key);
    expect(
      unloaded,
      `timeInActivitiesLoaded false for: ${unloaded.join(', ') || '(none)'}`
    ).toEqual([]);

    // Gate sanity: D2 must be 0 on 2015-09-15; journal counts must vary by date.
    for (const acct of snap.accounts.filter((a) => a.game === 'D2')) {
      expect(acct.journalCounts['2015-09-15'] ?? -1).toBe(0);
    }
    const d1Psn = snap.accounts.find((a) => a.key === 'd1-psn-splashbear');
    expect((d1Psn?.journalCounts?.['2017-07-24'] ?? 0) > 0).toBe(true);
    const journalVals = snap.accounts.flatMap((a) => Object.values(a.journalCounts || {}));
    expect(new Set(journalVals).size).toBeGreaterThan(1);

    if (UPDATE) {
      // Fix 2 gates: IDB activity time ≠ Bungie profile minutes; every account ≤ Bungie.
      expect(snap.aggregate.timeInActivitiesSeconds).toBeGreaterThan(0);
      expect(snap.aggregate.timeInActivitiesSeconds).not.toBe(snap.aggregate.bungiePlayedSeconds);
      expect(snap.aggregate.timeInActivitiesSeconds).toBeLessThanOrEqual(
        snap.aggregate.bungiePlayedSeconds
      );
      expect(snap.aggregate.timeInActivitiesAtLeast).toBe(true);
      for (const a of snap.accounts) {
        expect(a.timeInActivitiesLoaded).toBe(true);
        expect(a.timeInActivitiesSeconds).toBeGreaterThan(0);
        // Hard gate: activity time must not exceed Bungie played (+1h slack).
        expect(a.timeInActivitiesSeconds).toBeLessThanOrEqual(a.cardTotalTimeSeconds + 3600);
        console.log(
          `[accuracy] ${a.key}: activities=${a.totalActivities} timeInActs=${a.timeInActivitiesSeconds} bungie=${a.cardTotalTimeSeconds} atLeast=${a.timeInActivitiesAtLeast} loaded=${a.timeInActivitiesLoaded}`
        );
      }
      const atLeastKeys = snap.accounts
        .filter((a) => a.timeInActivitiesAtLeast)
        .map((a) => a.key)
        .sort();
      expect(atLeastKeys).toEqual(['d2-psn-splashbear']);
      expect(snap.knownWrong?.some((k) => k.path.includes('timeInActivities'))).toBe(false);

      // CAPTURE_OUT: write only there (triple-run stability). Else update committed baseline.
      const outPath = CAPTURE_OUT || BASELINE_PATH;
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      if (!CAPTURE_OUT) writeInstanceIdLists(instanceIdsByAccount);
      fs.writeFileSync(outPath, JSON.stringify(snap, null, 2) + '\n', 'utf8');
      console.log('[accuracy] wrote', outPath);
      expect(snap.accounts.length).toBe(6);
      expect(snap.aggregate.totalActivities).toBeGreaterThan(0);
      expect(snap.version).toBe(2);
      expect(snap.knownWrong?.length).toBeGreaterThan(0);
      for (const a of snap.accounts) {
        expect(a.d1MedalCount).not.toBeNull();
        if (a.game === 'D1') expect(Object.keys(a.activityTypeCounts || {}).length).toBeGreaterThan(0);
      }
      const bdTotals = new Set(snap.accounts.map((a) => a.breakdownTotalCount));
      expect(bdTotals.size).toBeGreaterThan(1);
      expect(snap.playedWithProbe.nonEmpty).toBe(true);
      const d2Pw = snap.accounts.filter((a) => a.game === 'D2');
      expect(d2Pw.every((a) => (a.playedWithPartnerCount || 0) > 0)).toBe(true);
      expect(d2Pw.every((a) => (a.playedWithTop10 || []).length > 0)).toBe(true);
      // Per-account fetch — top partner should not be identical across all D2 platforms.
      const topNames = new Set(
        d2Pw.map((a) => `${a.playedWithTop10?.[0]?.displayName}|${a.playedWithTop10?.[0]?.activitiesTogether}`)
      );
      expect(topNames.size).toBeGreaterThan(1);
      return;
    }

    if (!fs.existsSync(BASELINE_PATH)) {
      throw new Error(
        `Missing baseline ${BASELINE_PATH}. Capture with UPDATE_ACCURACY_BASELINE=1 against production.`
      );
    }
    const expected = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as AccuracySnapshot;
    const diffs = diffAccuracySnapshots(expected, snap);
    if (diffs.length) {
      console.error('[accuracy] diffs:\n' + diffs.map((d) => `  ${d.path}: ${JSON.stringify(d.expected)} → ${JSON.stringify(d.actual)}`).join('\n'));
    }
    printInstanceIdDiffs(expected.accounts, snap.accounts, instanceIdsByAccount);
    const careerSeconds = await page.evaluate(async (targetSeconds: number | null) => {
      const w = window as unknown as {
        __dcRegression?: DcProbe & {
          host?: () => { onTabChange?: (tab: string) => Promise<void> | void };
        };
      };
      const host = w.__dcRegression?.host?.();
      const read = (selector: string) => {
        const el = document.querySelector(selector);
        const raw = el?.getAttribute('data-career-active-seconds');
        return raw == null || raw === '' ? null : Number(raw);
      };
      await host?.onTabChange?.('activities');
      const header = read('.dc-dossier-hdr__stat-v[data-career-active-seconds]');
      await host?.onTabChange?.('breakdown');
      const breakdownDeadline = Date.now() + 30_000;
      let breakdown: number | null = null;
      let defaultYear: {
        yearFilter: string | number | null;
        headlineSeconds: number | null;
        headlineGames: number | null;
        yearSeconds: number | null;
        yearGames: number | null;
        yearStatus: string;
      } | null = null;
      while (Date.now() < breakdownDeadline) {
        const tabEl = document.querySelector('app-time-story-tab');
        const tab = tabEl && (window as unknown as {
          ng?: {
            getComponent?: (el: Element) => {
              yearFilter?: string | number;
              result?: { years?: Array<{ year: number; seconds: number; games: number }> };
              resetYearFilter?: () => void;
            };
          };
        }).ng?.getComponent?.(tabEl);
        const total = document.querySelector('.time-story__total');
        const headlineSecondsRaw = total?.getAttribute('data-headline-seconds');
        const headlineGamesRaw = total?.getAttribute('data-headline-games');
        const yearFilter = tab?.yearFilter ?? null;
        const yearBar = yearFilter !== 'all' && yearFilter != null
          ? tab?.result?.years?.find((bar) => bar.year === yearFilter)
          : null;
        const headlineSeconds = headlineSecondsRaw == null || headlineSecondsRaw === '' ? null : Number(headlineSecondsRaw);
        const headlineGames = headlineGamesRaw == null || headlineGamesRaw === '' ? null : Number(headlineGamesRaw);
        const yearStatus = document.querySelector('.time-story__year-status')?.textContent?.trim() || '';
        // Capture the settled default year view before resetting to All years for the career check.
        if (
          !defaultYear &&
          yearFilter !== 'all' &&
          yearFilter != null &&
          headlineSeconds === (yearBar?.seconds ?? null) &&
          headlineGames === (yearBar?.games ?? null) &&
          yearStatus.includes(String(yearFilter))
        ) {
          defaultYear = {
            yearFilter,
            headlineSeconds,
            headlineGames,
            yearSeconds: yearBar?.seconds ?? null,
            yearGames: yearBar?.games ?? null,
            yearStatus,
          };
        }
        // Default Breakdown lands on a year. Career Active is the All years headline.
        if (defaultYear) tab?.resetYearFilter?.();
        breakdown = read('.time-story__total[data-career-active-seconds]');
        if (
          (targetSeconds == null ? breakdown != null && breakdown > 0 : breakdown === targetSeconds) &&
          defaultYear &&
          defaultYear.yearFilter !== 'all' &&
          defaultYear.headlineSeconds === defaultYear.yearSeconds &&
          defaultYear.headlineGames === defaultYear.yearGames
        ) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      await host?.onTabChange?.('firsts');
      const anniversaryDeadline = Date.now() + 30_000;
      let anniversary: number | null = null;
      while (Date.now() < anniversaryDeadline) {
        anniversary = read('app-guardian-anniversary-card [data-career-active-seconds]');
        if (targetSeconds == null ? anniversary != null && anniversary > 0 : anniversary === targetSeconds) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      return { header, breakdown, anniversary, defaultYear };
    }, activityCutoffUtc ? null : expected.aggregate.timeInActivitiesSeconds);
    // Default Breakdown lands on a year. Assert that view before the all-years career check.
    expect(careerSeconds.defaultYear?.yearFilter).not.toBe('all');
    expect(careerSeconds.defaultYear?.headlineSeconds).toBe(careerSeconds.defaultYear?.yearSeconds);
    expect(careerSeconds.defaultYear?.headlineGames).toBe(careerSeconds.defaultYear?.yearGames);
    expect(careerSeconds.defaultYear?.yearStatus).toContain(String(careerSeconds.defaultYear?.yearFilter));
    expect(diffs, `Played With probe: ${snap.playedWithProbe?.diagnosis || 'no diagnosis'}`).toEqual([]);

    expect(snap.aggregate.totalActivities).toBe(expected.aggregate.totalActivities);
    expect(snap.aggregate.timeInActivitiesSeconds).toBe(expected.aggregate.timeInActivitiesSeconds);
    // Live dossier time includes games after the cutoff, so it must stay at or above the cutoff total.
    if (activityCutoffUtc) {
      expect(careerSeconds.header).toBeGreaterThanOrEqual(expected.aggregate.timeInActivitiesSeconds);
      expect(careerSeconds.breakdown).toBe(careerSeconds.header);
      expect(careerSeconds.anniversary).toBe(careerSeconds.header);
    } else {
      expect(careerSeconds.header).toBe(expected.aggregate.timeInActivitiesSeconds);
      expect(careerSeconds.breakdown).toBe(expected.aggregate.timeInActivitiesSeconds);
      expect(careerSeconds.anniversary).toBe(expected.aggregate.timeInActivitiesSeconds);
    }
  });
});

