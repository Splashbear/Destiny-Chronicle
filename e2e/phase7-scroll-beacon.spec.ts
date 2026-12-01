/**
 * Phase 7: stubbed gtag scroll-depth / first_card_visible (never live Measurement ID).
 *   PHASE7_SHOT_DIR=... npx playwright test e2e/phase7-scroll-beacon.spec.ts --project=chromium
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(process.env['PHASE7_SHOT_DIR'] || path.join('e2e', 'artifacts', 'phase-7'));
const LOAD_TIMEOUT_MS = 10 * 60_000;

const SPLASHBEAR = {
  displayName: 'Splashbear#1078',
  membershipId: '4611686018465122437',
  membershipType: 2,
  game: 'D2' as const,
  platform: 'PlayStation',
};

type GtagEvent = { name: string; params: Record<string, unknown> };

function shareUrl(): string {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set('players', encodeURIComponent(JSON.stringify([SPLASHBEAR])));
  return url.toString();
}

async function installGtagStub(page: import('@playwright/test').Page) {
  // Block live GA — index.html loads gtag.js; Playwright must never hit the Measurement ID.
  await page.route('**/*googletagmanager.com/**', (route) => route.abort());
  await page.route('**/*google-analytics.com/**', (route) => route.abort());
  // Lock gtag so index.html cannot replace the stub (landing path fires before a manual restub).
  await page.addInitScript(() => {
    const w = window as any;
    const events: GtagEvent[] = [];
    w.__dcGtagEvents = events;
    const stub = (...args: unknown[]) => {
      if (args[0] === 'event') {
        events.push({
          name: String(args[1] || ''),
          params: (args[2] || {}) as Record<string, unknown>
        });
      }
    };
    try {
      Object.defineProperty(w, 'gtag', {
        configurable: false,
        enumerable: true,
        get: () => stub,
        set: () => {
          /* ignore live GA overwrite from index.html */
        }
      });
    } catch {
      w.gtag = stub;
    }
  });
}

async function readEvents(page: import('@playwright/test').Page): Promise<GtagEvent[]> {
  return page.evaluate(() => ((window as any).__dcGtagEvents || []).slice());
}

async function clearEvents(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const w = window as any;
    if (Array.isArray(w.__dcGtagEvents)) {
      w.__dcGtagEvents.length = 0;
    } else {
      w.__dcGtagEvents = [];
    }
  });
}

async function dismissChrome(page: import('@playwright/test').Page) {
  const skip = page.locator('.dc-engram-gate button, button:has-text("Skip")').first();
  if (await skip.isVisible({ timeout: 2000 }).catch(() => false)) {
    await skip.click({ force: true }).catch(() => undefined);
  }
  await page.locator('.dc-engram-gate').waitFor({ state: 'hidden', timeout: 90_000 }).catch(() => undefined);
  const dismiss = page.locator('app-anniversary-celebration-banner button[aria-label*="Dismiss" i]').first();
  if (await dismiss.isVisible({ timeout: 1500 }).catch(() => false)) {
    await dismiss.click({ force: true }).catch(() => undefined);
  }
}

async function waitForLoad(page: import('@playwright/test').Page) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
  await page.evaluate(() => {
    try {
      localStorage.removeItem('destiny-chronicle-collapsed-activity-years');
      localStorage.removeItem('destiny-chronicle-collapsed-activity-games');
      localStorage.removeItem('destiny-chronicle-expanded-activity-years');
    } catch {
      /* ignore */
    }
  });
  await page.goto(shareUrl(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page
    .waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: LOAD_TIMEOUT_MS })
    .catch(() => undefined);
  await dismissChrome(page);
  await page.waitForTimeout(1500);
}

async function scrollToBottom(page: import('@playwright/test').Page) {
  await page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const maxY = Math.max(
      document.documentElement.scrollHeight,
      document.body?.scrollHeight || 0
    );
    const step = Math.max(200, Math.floor(window.innerHeight * 0.6));
    for (let y = 0; y <= maxY + step; y += step) {
      window.scrollTo(0, y);
      await sleep(60);
    }
    window.scrollTo(0, maxY);
    await sleep(150);
  });
}

async function expandFirstYear(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const btn = document.querySelector(
      '.activity-year-heading[aria-expanded="false"]'
    ) as HTMLElement | null;
    btn?.click();
  });
  await page.waitForTimeout(400);
  await page
    .waitForSelector('.activity-card-row, .activity-chrono-row', { timeout: 15_000 })
    .catch(() => undefined);
}

function assertAnonymous(events: GtagEvent[]) {
  const blob = JSON.stringify(events).toLowerCase();
  expect(blob).not.toContain('splashbear');
  expect(blob).not.toContain('4611686018465122437');
  expect(blob).not.toContain('membership');
  for (const e of events) {
    for (const k of Object.keys(e.params || {})) {
      expect(['feature', 'scroll_depth', 'viewport_class'].includes(k)).toBeTruthy();
    }
  }
}

function beaconOnly(events: GtagEvent[]): GtagEvent[] {
  return events.filter((e) => e.name === 'scroll_depth' || e.name === 'first_card_visible');
}

function activityDepths(events: GtagEvent[]): number[] {
  return beaconOnly(events)
    .filter((e) => e.name === 'scroll_depth' && e.params['feature'] === 'activities')
    .map((e) => Number(e.params['scroll_depth']));
}

test.describe('Phase 7 scroll-depth beacon', () => {
  test.beforeAll(() => {
    fs.mkdirSync(OUT, { recursive: true });
  });

  test('default On This Day landing arms without onTabChange', async ({ page }) => {
    test.setTimeout(LOAD_TIMEOUT_MS + 120_000);
    const log: Record<string, unknown> = {};

    await page.setViewportSize({ width: 430, height: 932 });
    await installGtagStub(page);
    await waitForLoad(page);

    // Do NOT call onTabChange — this is the merge-blocker path.
    expect(await page.evaluate(() => (window as any).__dcRegression?.host?.()?.activeTab)).toBe(
      'activities'
    );

    await expandFirstYear(page);
    // Re-arm observer for newly mounted cards without a tab change.
    await page.evaluate(() => (window as any).__dcRegression?.host?.()?.syncScrollDepthBeacon?.());
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      const card = document.querySelector('.activity-card-row, .activity-chrono-row') as HTMLElement | null;
      card?.scrollIntoView({ block: 'center' });
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => (window as any).__dcRegression?.host?.()?.syncScrollDepthBeacon?.());
    await page.waitForTimeout(300);
    await scrollToBottom(page);
    await page.waitForTimeout(500);

    const events = await readEvents(page);
    const beacon = beaconOnly(events);
    const depths = activityDepths(events);
    const first = beacon.filter((e) => e.name === 'first_card_visible');

    log['landing-430-otd'] = {
      depths,
      firstCardCount: first.length,
      sampleEvents: beacon.slice(0, 12),
      activeTab: 'activities',
      calledOnTabChange: false
    };
    assertAnonymous(beacon);
    expect([...new Set(depths)].sort((a, b) => a - b)).toEqual([25, 50, 75, 100]);
    // Once only per bucket
    expect(depths.filter((d) => d === 25).length).toBe(1);
    expect(depths.filter((d) => d === 50).length).toBe(1);
    expect(depths.filter((d) => d === 75).length).toBe(1);
    expect(depths.filter((d) => d === 100).length).toBe(1);
    expect(first.length).toBe(1);
    expect(first[0]?.params).toEqual({ feature: 'activities', viewport_class: 'phone' });

    await page.screenshot({ path: path.join(OUT, 'otd-scrolled-430x932.png'), fullPage: false });
    fs.writeFileSync(path.join(OUT, 'events-landing.json'), JSON.stringify(log, null, 2));

    // Idempotent: second sync via tab change must not duplicate activities buckets
    await clearEvents(page);
    await page.evaluate(() => (window as any).__dcRegression?.host?.()?.onTabChange?.('activities'));
    await page.waitForTimeout(400);
    await scrollToBottom(page);
    await page.waitForTimeout(300);
    const after = beaconOnly(await readEvents(page)).filter((e) => e.params['feature'] === 'activities');
    log['landing-430-idempotent-revisit'] = { events: after };
    expect(after.filter((e) => e.name === 'scroll_depth').length).toBe(0);

    fs.writeFileSync(path.join(OUT, 'events-landing.json'), JSON.stringify(log, null, 2));
  });

  test('tab switches + tablet + desktop zero events', async ({ page }) => {
    test.setTimeout(LOAD_TIMEOUT_MS + 300_000);
    const log: Record<string, unknown> = {};

    await page.setViewportSize({ width: 430, height: 932 });
    await installGtagStub(page);
    await waitForLoad(page);
    await clearEvents(page);

    for (const tab of ['firsts', 'breakdown', 'titles'] as const) {
      await clearEvents(page);
      await page.evaluate((t) => (window as any).__dcRegression?.host?.()?.onTabChange?.(t), tab);
      await page.waitForTimeout(900);
      await scrollToBottom(page);
      await page.waitForTimeout(300);
      const evs = beaconOnly(await readEvents(page));
      const depths = evs.filter((e) => e.name === 'scroll_depth').map((e) => e.params['scroll_depth']);
      log[`phone-430-${tab}`] = { depths, events: evs };
      assertAnonymous(evs);
      expect(depths.length).toBeGreaterThan(0);
      expect(evs.every((e) => e.params['feature'] === tab && e.name === 'scroll_depth')).toBeTruthy();
    }

    // Tablet: reload for a fresh page-view set
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page
      .waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: 180_000 })
      .catch(() => undefined);
    await dismissChrome(page);
    await page.waitForTimeout(800);
    // Landing path again — no onTabChange
    await expandFirstYear(page);
    await scrollToBottom(page);
    await page.waitForTimeout(300);
    const tablet = beaconOnly(await readEvents(page));
    log['tablet-820-otd'] = {
      depths: tablet.filter((e) => e.name === 'scroll_depth').map((e) => e.params['scroll_depth']),
      viewport: tablet.find((e) => e.params['viewport_class'])?.params['viewport_class'] || null,
      events: tablet.slice(0, 12),
      calledOnTabChange: false
    };
    assertAnonymous(tablet);
    expect(tablet.length).toBeGreaterThan(0);
    expect(tablet.every((e) => e.params['viewport_class'] === 'tablet')).toBeTruthy();

    // Desktop 1440: resize, clear, scroll — zero beacon events + screenshot proof
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    await clearEvents(page);
    await page.evaluate(() => (window as any).__dcRegression?.host?.()?.onTabChange?.('activities'));
    await page.waitForTimeout(400);
    await scrollToBottom(page);
    await page.waitForTimeout(300);
    const desktop = beaconOnly(await readEvents(page));
    log['desktop-1440'] = { count: desktop.length, events: desktop };
    expect(desktop.length).toBe(0);
    const mediaMatches = await page.evaluate(() => window.matchMedia('(max-width: 1024px)').matches);
    log['desktop-media-matches-1024'] = mediaMatches;
    expect(mediaMatches).toBe(false);

    await page.screenshot({ path: path.join(OUT, 'desktop-otd-1440x900.png'), fullPage: false });
    fs.writeFileSync(path.join(OUT, 'events.json'), JSON.stringify(log, null, 2));
  });
});
