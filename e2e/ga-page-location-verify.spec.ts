/**
 * Fix 5 verification: 6-account lookup + in-app navigations; capture GA collect
 * and assert dl/dp/dt never contain 10+ digit runs or splashbear/puddlecubs.
 */
import { test, expect } from '@playwright/test';
import { accuracyFixturePlayersJson } from '../src/app/utils/accuracy-snapshot';

const BASE_URL = (process.env['BASE_URL'] || 'http://127.0.0.1:4200').replace(/\/$/, '');
const DIGIT_RUN = /\d{10,}/;
const NAME_LEAK = /splashbear|puddlecubs/i;

type CollectHit = {
  url: string;
  dl: string;
  dp: string;
  dt: string;
  en: string;
};

function param(url: string, key: string): string {
  try {
    const u = new URL(url);
    return u.searchParams.get(key) || '';
  } catch {
    return '';
  }
}

test.describe('GA page_location collect scrub', () => {
  test.setTimeout(20 * 60_000);

  test('6-account lookup + 3 navigations: dl/dp/dt stay scrubbed', async ({ page }) => {
    const hits: CollectHit[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (!/google-analytics\.com\/g\/collect|analytics\.google\.com\/g\/collect/i.test(url)) {
        return;
      }
      hits.push({
        url,
        dl: param(url, 'dl'),
        dp: param(url, 'dp'),
        dt: param(url, 'dt'),
        en: param(url, 'en'),
      });
    });

    const share = new URL('/share', BASE_URL);
    share.searchParams.set('players', encodeURIComponent(accuracyFixturePlayersJson()));
    await page.goto(share.toString(), { waitUntil: 'domcontentloaded', timeout: 90_000 });

    await page.waitForFunction(
      () =>
        !!(window as unknown as { __dcRegression?: { ready?: () => boolean } }).__dcRegression
          ?.ready?.(),
      { timeout: 15 * 60_000 }
    );

    const nav = async (url: string) => {
      const ok = await page.evaluate(async (u) => {
        const w = window as unknown as {
          __dcRegression?: { host?: () => { navigateByUrl?: (path: string) => Promise<unknown> | unknown } };
        };
        const fn = w.__dcRegression?.host?.()?.navigateByUrl;
        if (!fn) return false;
        await Promise.resolve(fn(u));
        return true;
      }, url);
      expect(ok, `navigateByUrl missing for ${url}`).toBe(true);
      await page.waitForTimeout(1200);
    };

    // 3+ in-app navigations while the 6-account session stays loaded.
    await nav('/destiny-2-activity-history');
    await nav('/date/2017-07-24');
    await nav('/date/2017-07-24/players/4611686018429785995');
    await nav('/share?players=should-not-leak');

    expect(hits.length, 'expected at least one GA collect request').toBeGreaterThan(0);

    const leaks: string[] = [];
    for (const h of hits) {
      for (const [k, v] of [
        ['dl', h.dl],
        ['dp', h.dp],
        ['dt', h.dt],
      ] as const) {
        if (!v) continue;
        if (DIGIT_RUN.test(v) || NAME_LEAK.test(v)) {
          leaks.push(`${k}=${v} en=${h.en}`);
        }
      }
    }

    console.log(
      '[ga-verify] collect hits=',
      hits.length,
      'sample=',
      JSON.stringify(hits.slice(0, 8).map((h) => ({ en: h.en, dl: h.dl, dp: h.dp, dt: h.dt })))
    );
    expect(leaks, `leaks in dl/dp/dt:\n${leaks.join('\n')}`).toEqual([]);
  });
});
