/**
 * Parity: pre-PR getActivityDurationSeconds vs delegated activityDurationSeconds
 * over every IndexedDB row for the Splashbear 6 accounts.
 *
 *   BASE_URL=http://127.0.0.1:4200 node scripts/duration-parity-audit.mjs
 */
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4200').replace(/\/$/, '');
const ACCOUNTS = [
  { key: 'd2-xbox-splashbear', game: 'D2', membershipId: '4611686018429785995', membershipType: 1, displayName: 'Splashbear#1078', platform: 'Xbox' },
  { key: 'd2-psn-splashbear', game: 'D2', membershipId: '4611686018465122437', membershipType: 2, displayName: 'Splashbear#1078', platform: 'PlayStation' },
  { key: 'd2-steam-splashbear', game: 'D2', membershipId: '4611686018467188288', membershipType: 3, displayName: 'Splashbear#1078', platform: 'Steam' },
  { key: 'd1-xbox-splashbear', game: 'D1', membershipId: '4611686018429785995', membershipType: 1, displayName: 'Splashbear', platform: 'Xbox' },
  { key: 'd1-psn-splashbear', game: 'D1', membershipId: '4611686018465122437', membershipType: 2, displayName: 'Splashbear', platform: 'PlayStation' },
  { key: 'd1-psn-puddlecubs', game: 'D1', membershipId: '4611686018452484164', membershipType: 2, displayName: 'puddlecubs', platform: 'PlayStation' },
];

function shareUrl() {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set(
    'players',
    encodeURIComponent(
      JSON.stringify(
        ACCOUNTS.map((a) => ({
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
console.log('[duration-parity] goto', shareUrl().slice(0, 100) + '…');
await page.goto(shareUrl(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
await page.waitForFunction(() => !!window.__dcRegression?.ready?.(), { timeout: 20 * 60_000 });
console.log('[duration-parity] ready');

const report = await page.evaluate(async (targets) => {
  const CAP = 32767;
  /** Pre-PR getActivityDurationSeconds (activity-duration.ts before delegate). */
  function legacyGetActivityDurationSeconds(activity) {
    const values = activity?.values;
    let seconds =
      values?.timePlayedSeconds?.basic?.value ??
      values?.secondsPlayed?.basic?.value ??
      values?.activityDurationSeconds?.basic?.value;
    if (typeof values?.secondsPlayed === 'number') seconds = values.secondsPlayed;
    if (typeof values?.timePlayedSeconds === 'number') seconds = values.timePlayedSeconds;
    if (typeof seconds !== 'number' || isNaN(seconds) || seconds < 0) return 0;
    if (seconds > 86400) return 86400;
    return seconds;
  }

  const el = document.querySelector('app-player-search');
  const ng = window.ng;
  const c = el && ng?.getComponent ? ng.getComponent(el) : null;
  if (!c?.activityDb?.getActivitiesForMembershipAndGame) {
    throw new Error('no activityDb on player-search');
  }

  const accounts = [];
  let totalRows = 0;
  let totalDiffs = 0;
  let totalCapped = 0;

  for (const acct of targets) {
    const raw =
      (await c.activityDb.getActivitiesForMembershipAndGame(acct.membershipId, acct.game)) || [];
    let cappedRows = 0;
    const diffs = [];
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i];
      const legacy = legacyGetActivityDurationSeconds(a);
      const next = c.getActivityDurationSeconds
        ? c.getActivityDurationSeconds(a)
        : (() => {
            // Same as current activityDurationSeconds if host getter missing
            const values = a?.values;
            let seconds =
              values?.timePlayedSeconds?.basic?.value ??
              values?.secondsPlayed?.basic?.value ??
              values?.activityDurationSeconds?.basic?.value;
            if (typeof values?.secondsPlayed === 'number') seconds = values.secondsPlayed;
            if (typeof values?.timePlayedSeconds === 'number') seconds = values.timePlayedSeconds;
            if (typeof values?.activityDurationSeconds === 'number') {
              seconds = values.activityDurationSeconds;
            }
            if (typeof a?.secondsPlayed === 'number') seconds = a.secondsPlayed;
            if (typeof a?.timePlayedSeconds === 'number') seconds = a.timePlayedSeconds;
            if (typeof seconds !== 'number' || isNaN(seconds) || seconds < 0) return 0;
            if (seconds > 86400) return 86400;
            return seconds;
          })();
      if (legacy !== next) {
        diffs.push({
          index: i,
          instanceId: a.activityDetails?.instanceId != null ? String(a.activityDetails.instanceId) : null,
          period: a.period || null,
          legacy,
          next,
        });
      }
      if (next === CAP) cappedRows += 1;
    }
    totalRows += raw.length;
    totalDiffs += diffs.length;
    totalCapped += cappedRows;
    accounts.push({
      key: acct.key,
      game: acct.game,
      membershipId: acct.membershipId,
      rowCount: raw.length,
      cappedRows,
      diffCount: diffs.length,
      diffs: diffs.slice(0, 20),
    });
  }

  return {
    label: 'duration-parity-splashbear-6',
    capturedAt: new Date().toISOString(),
    baseUrl: location.origin,
    note: 'legacy = pre-PR getActivityDurationSeconds; next = current host getActivityDurationSeconds (delegates to activityDurationSeconds)',
    totals: {
      accounts: accounts.length,
      rows: totalRows,
      diffs: totalDiffs,
      cappedRows: totalCapped,
    },
    accounts,
  };
}, ACCOUNTS);

await browser.close();

const outPath = resolve('e2e/baselines/duration-parity.json');
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report.totals, null, 2));
for (const a of report.accounts) {
  console.log(`${a.key}: rows=${a.rowCount} capped=${a.cappedRows} diffs=${a.diffCount}`);
}
console.log('[duration-parity] wrote', outPath);
if (report.totals.diffs !== 0) {
  process.exitCode = 1;
}
