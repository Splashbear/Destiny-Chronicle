/**
 * One-shot: load Splashbear 6 accounts, list instance IDs behind
 * totalActivities − breakdownTotalCount gaps for the three known accounts.
 *
 *   BASE_URL=http://127.0.0.1:4200 node scripts/accuracy-gap-audit.mjs
 */
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4200').replace(/\/$/, '');
const ACCOUNTS = [
  { key: 'd2-psn-splashbear', game: 'D2', membershipId: '4611686018465122437', membershipType: 2, displayName: 'Splashbear#1078', platform: 'PlayStation' },
  { key: 'd1-psn-puddlecubs', game: 'D1', membershipId: '4611686018452484164', membershipType: 2, displayName: 'puddlecubs', platform: 'PlayStation' },
  { key: 'd1-psn-splashbear', game: 'D1', membershipId: '4611686018465122437', membershipType: 2, displayName: 'Splashbear', platform: 'PlayStation' },
];
const ALL_SIX = [
  ...ACCOUNTS,
  { key: 'd2-xbox-splashbear', game: 'D2', membershipId: '4611686018429785995', membershipType: 1, displayName: 'Splashbear#1078', platform: 'Xbox' },
  { key: 'd2-steam-splashbear', game: 'D2', membershipId: '4611686018467188288', membershipType: 3, displayName: 'Splashbear#1078', platform: 'Steam' },
  { key: 'd1-xbox-splashbear', game: 'D1', membershipId: '4611686018429785995', membershipType: 1, displayName: 'Splashbear', platform: 'Xbox' },
];

function shareUrl() {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set(
    'players',
    encodeURIComponent(
      JSON.stringify(
        ALL_SIX.map((a) => ({
          displayName: a.displayName,
          membershipId: a.membershipId,
          membershipType: a.membershipType,
          game: a.game,
          platform: a.platform,
        }))
      )
    )
  );
  return url.toString();
}

const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(20 * 60_000);
console.log('[gap-audit] goto', shareUrl().slice(0, 100) + '…');
await page.goto(shareUrl(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
await page.waitForFunction(() => !!window.__dcRegression?.ready?.(), { timeout: 20 * 60_000 });
console.log('[gap-audit] ready');

const report = await page.evaluate(async (targets) => {
  const el = document.querySelector('app-player-search');
  const ng = window.ng;
  const c = el && ng?.getComponent ? ng.getComponent(el) : null;
  if (!c) throw new Error('no player-search component');

  const EXCLUDE = new Set([
    'locus of wailing grief',
  ]);

  const out = { gaps: [], d1PsnSplashbearDates: [] };

  for (const acct of targets) {
    const raw =
      (await c.activityDb.getActivitiesForMembershipAndGame(acct.membershipId, acct.game)) || [];
    const idbCount = raw.length;

    // Mirror breakdown loadScopedActivities D1 untagged merge lightly via getActivities only
    // (getActivityCountsForScopes uses the same DB path).
    const rows = await c.activityBreakdownService.getActivityCountsForScopes([
      { membershipId: acct.membershipId, game: acct.game },
    ]);
    const breakdownRuns = (rows || []).reduce((s, r) => s + (Number(r.runs) || 0), 0);

    // Classify every IDB row the way aggregateActivityCounts first pass does.
    const chosenByInstance = new Map();
    const ordered = [];
    const noRef = [];
    const dupesDropped = [];

    for (const a of raw) {
      const refId = a.activityDetails?.referenceId;
      const iid = a.activityDetails?.instanceId != null ? String(a.activityDetails.instanceId) : '';
      if (refId == null || refId === '') {
        noRef.push({
          instanceId: iid || '(none)',
          period: a.period || null,
          reason: 'missing-referenceId',
        });
        continue;
      }
      // Same key shape as breakdownActivityDedupeKey without cross-save identity map (single account).
      const mid = String(a.membershipId || acct.membershipId);
      const game = a.game === 'D1' ? 'D1' : 'D2';
      const dedupeKey = iid ? `${game}|${mid}|${iid}` : null;
      if (dedupeKey) {
        const prior = chosenByInstance.get(dedupeKey);
        if (!prior) {
          chosenByInstance.set(dedupeKey, a);
          ordered.push(a);
        } else {
          dupesDropped.push({
            instanceId: iid,
            period: a.period || null,
            reason: 'duplicate-instance',
            keptPeriod: prior.period || null,
          });
        }
      } else {
        ordered.push(a);
      }
    }

    const excluded = [];
    const counted = [];
    for (const a of ordered) {
      const refId = String(a.activityDetails?.referenceId);
      const iid = a.activityDetails?.instanceId != null ? String(a.activityDetails.instanceId) : '(none)';
      const isD1 = acct.game === 'D1';
      let baseName = '';
      try {
        if (isD1) {
          baseName =
            c.activityDb.constructor.getD1FamilyName?.(refId) ||
            c.manifest?.getActivityName?.(refId, true) ||
            '';
        } else {
          baseName =
            c.manifest?.getActivityFamilyName?.(refId) ||
            c.manifest?.getActivityName?.(refId, false) ||
            '';
        }
      } catch {
        baseName = '';
      }
      if (EXCLUDE.has(String(baseName).toLowerCase().trim())) {
        excluded.push({
          instanceId: iid,
          period: a.period || null,
          reason: 'breakdown-exclude-encounter',
          baseName,
        });
        continue;
      }
      counted.push(iid);
    }

    // Dates with games for d1-psn-splashbear — local calendar day (same rule as Activities journal).
    // UTC period.slice(0,10) is wrong for journal picks (timezone day boundary).
    if (acct.key === 'd1-psn-splashbear') {
      const byLocalDay = new Map();
      const byUtcDay = new Map();
      for (const a of raw) {
        const period = String(a.period || '');
        const utcDay = period.slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) {
          byUtcDay.set(utcDay, (byUtcDay.get(utcDay) || 0) + 1);
        }
        const d = new Date(period);
        if (Number.isNaN(d.getTime())) continue;
        const localDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        byLocalDay.set(localDay, (byLocalDay.get(localDay) || 0) + 1);
      }
      out.d1PsnSplashbearDates = [...byLocalDay.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 25)
        .map(([date, count]) => ({ date, count, bucket: 'local' }));
      out.d1PsnSplashbearDatesUtc = [...byUtcDay.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 5)
        .map(([date, count]) => ({ date, count, bucket: 'utc-slice' }));
    }

    const gap = idbCount - breakdownRuns;
    out.gaps.push({
      key: acct.key,
      idbCount,
      breakdownRuns,
      gap,
      duplicateInstanceIds: dupesDropped.map((d) => d.instanceId),
      duplicates: dupesDropped,
      missingReferenceId: noRef,
      excludedEncounters: excluded,
      // Rows that survive dedupe+exclude but somehow aren't in breakdownRuns (should be ~0)
      countedAfterProbe: counted.length,
      classification:
        dupesDropped.length === gap && noRef.length === 0 && excluded.length === 0
          ? 'all-duplicates'
          : dupesDropped.length + noRef.length + excluded.length >= gap
            ? 'explained'
            : 'partial',
    });
  }

  return out;
}, ACCOUNTS);

await browser.close();

const outPath = resolve('e2e/baselines/accuracy-gap-audit.json');
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
console.log('[gap-audit] wrote', outPath);
