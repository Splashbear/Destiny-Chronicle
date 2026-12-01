/**
 * Phase 5 screenshots: compact OTD cards + Breakdown mobile cards; overflow checks.
 *   PHASE5_SHOT_DIR=... npx playwright test e2e/phase5-screenshots.spec.ts --project=chromium
 */
import { test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(process.env['PHASE5_SHOT_DIR'] || path.join('e2e', 'artifacts', 'phase-5'));
const LOAD_TIMEOUT_MS = 10 * 60_000;

const ACCOUNT = {
  displayName: 'Splashbear#1078',
  membershipId: '4611686018465122437',
  membershipType: 2,
  game: 'D2' as const,
  platform: 'PlayStation',
};

function shareUrl(): string {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set(
    'players',
    encodeURIComponent(
      JSON.stringify([
        {
          displayName: ACCOUNT.displayName,
          membershipId: ACCOUNT.membershipId,
          membershipType: ACCOUNT.membershipType,
          game: ACCOUNT.game,
          platform: ACCOUNT.platform,
        },
      ])
    )
  );
  return url.toString();
}

async function clearCollapsePrefs(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('destiny-chronicle-collapsed-activity-years');
      localStorage.removeItem('destiny-chronicle-collapsed-activity-games');
      localStorage.removeItem('destiny-chronicle-expanded-activity-years');
    } catch {
      /* ignore */
    }
  });
}

async function waitForSplashbearLoad(page: import('@playwright/test').Page) {
  let loadComplete = false;
  page.on('console', (msg) => {
    if (msg.text().includes('[Load] Complete')) loadComplete = true;
  });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
  await clearCollapsePrefs(page);
  await page.goto(shareUrl(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page
    .waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: LOAD_TIMEOUT_MS })
    .catch(() => undefined);
  const skip = page.locator('.dc-engram-gate button, button:has-text("Skip")').first();
  if (await skip.isVisible({ timeout: 3000 }).catch(() => false)) {
    await skip.click({ force: true }).catch(() => undefined);
  }
  await page.locator('.dc-engram-gate').waitFor({ state: 'hidden', timeout: 120_000 }).catch(() => undefined);
  const deadline = Date.now() + 240_000;
  while (!loadComplete && Date.now() < deadline) {
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(4000);

  const dismiss = page
    .locator('app-anniversary-celebration-banner button, [aria-label*="Dismiss" i], button:has-text("Dismiss")')
    .first();
  if (await dismiss.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dismiss.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
}

async function ensureYearsCollapsed(page: import('@playwright/test').Page) {
  for (let i = 0; i < 12; i++) {
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.maybeApplyMobileDefaultYearCollapse?.();
    }).catch(() => undefined);
    await page.waitForTimeout(500);
    const ready = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.activity-year-heading')];
      return heads.length > 0 && heads.every((h) => h.getAttribute('aria-expanded') === 'false');
    });
    if (ready) break;
  }
}

/** Inlined for page.evaluate — browser context cannot close over Node helpers. */
const OVERFLOW_FN = () => {
  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  return { scrollWidth: sw, innerWidth: iw, overflows: sw > iw };
};

const OTD_YEAR_FN = () => {
  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  const firstYear =
    document.querySelector('.activity-year-heading') ||
    document.querySelector('.destiny-year-block');
  const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
  const yearRect = firstYear?.getBoundingClientRect();
  const tabRect = tabbar?.getBoundingClientRect();
  const firstYearTop = yearRect ? Math.round(yearRect.top) : null;
  const firstYearHeight = yearRect ? Math.round(yearRect.height) : null;
  const firstYearBottom =
    firstYearTop != null && firstYearHeight != null ? firstYearTop + firstYearHeight : null;
  const tabBarTop = tabRect ? Math.round(tabRect.top) : null;
  return {
    firstYearTop,
    firstYearHeight,
    firstYearBottom,
    tabBarTop,
    yearClearsTabBar:
      firstYearTop != null &&
      firstYearHeight != null &&
      tabBarTop != null &&
      firstYearTop + firstYearHeight < tabBarTop,
    scrollWidth: sw,
    innerWidth: iw,
    overflows: sw > iw,
  };
};

test.describe('Phase 5 screenshots', () => {
  test.setTimeout(35 * 60_000);

  test('OTD cards + Breakdown cards + desktop + overflow', async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const allMetrics: Record<string, unknown> = {};

    const phone = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await phone.newPage();
    await waitForSplashbearLoad(page);
    await ensureYearsCollapsed(page);

    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'otd-430x932.png'), fullPage: false });
    allMetrics['otd-430x932'] = await page.evaluate(OTD_YEAR_FN);
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'otd-375x667.png'), fullPage: false });
    allMetrics['otd-375x667'] = await page.evaluate(OVERFLOW_FN);

    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(400);
    allMetrics['otd-820x1180'] = await page.evaluate(OVERFLOW_FN);
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    // Chronological overflow while years stay collapsed (expanded chrono freezes the page)
    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.setActivitiesViewMode?.('chronological');
    }).catch(() => undefined);
    await page.waitForTimeout(500);
    for (const vp of [
      { w: 430, h: 932, key: 'otd-chrono-430x932' },
      { w: 375, h: 667, key: 'otd-chrono-375x667' },
      { w: 820, h: 1180, key: 'otd-chrono-820x1180' },
    ]) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.waitForTimeout(200);
      allMetrics[vp.key] = await page.evaluate(OVERFLOW_FN);
    }
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.setActivitiesViewMode?.('cards');
    }).catch(() => undefined);
    await page.waitForTimeout(300);
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    // Expand first year for a compact card look sample
    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(200);
    const yearBtn = page.locator('.activity-year-heading').first();
    if (await yearBtn.isVisible().catch(() => false)) {
      await yearBtn.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(800);
      await page.waitForSelector('.activity-card-row', { timeout: 5000 }).catch(() => undefined);
      await page.evaluate(() => {
        document.querySelector('.activity-card-row')?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }).catch(() => undefined);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, 'otd-expanded-430x932.png'), fullPage: false });
      allMetrics['otd-expanded-430x932'] = await page.evaluate(() => {
        const sw = document.documentElement.scrollWidth;
        const iw = window.innerWidth;
        const line1 = document.querySelector(
          '.activity-row-name--compact .activity-row-line1'
        ) as HTMLElement | null;
        return {
          scrollWidth: sw,
          innerWidth: iw,
          overflows: sw > iw,
          compactActivityVisible:
            !!line1 &&
            getComputedStyle(line1).display !== 'none' &&
            (line1.textContent || '').trim().length > 0,
        };
      });
      fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));
      await yearBtn.click({ force: true }).catch(() => undefined);
    }

    // Breakdown tab
    const breakdownTab = page.locator('.dc-mobile-tabbar button').filter({ hasText: /Breakdown/i }).first();
    if (await breakdownTab.isVisible({ timeout: 3000 }).catch(() => false)) {
      await breakdownTab.click({ force: true });
    } else {
      await page.evaluate(async () => {
        await (window as any).__dcRegression?.host?.()?.onTabChange?.('breakdown');
      });
    }
    await page.waitForTimeout(6000);

    // Expand first group if collapsed
    for (let i = 0; i < 6; i++) {
      const cards = await page.locator('.breakdown-mobile-card').count();
      if (cards > 0) break;
      const groupBtn = page.locator('.destiny-surface-panel button').filter({ hasText: /Show|Hide/i }).first();
      if (await groupBtn.isVisible().catch(() => false)) {
        await groupBtn.click({ force: true }).catch(() => undefined);
        await page.waitForTimeout(700);
      } else {
        break;
      }
    }

    const firstCard = page.locator('.breakdown-mobile-card').first();
    if (await firstCard.isVisible().catch(() => false)) {
      await firstCard.scrollIntoViewIfNeeded().catch(() => undefined);
      await page.waitForTimeout(400);
    }

    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(400);
    if (await firstCard.isVisible().catch(() => false)) {
      await firstCard.scrollIntoViewIfNeeded().catch(() => undefined);
      await page.waitForTimeout(300);
    }
    await page.screenshot({ path: path.join(OUT, 'breakdown-430x932.png'), fullPage: false });
    allMetrics['breakdown-430x932'] = await page.evaluate(() => {
      const sw = document.documentElement.scrollWidth;
      const iw = window.innerWidth;
      const table = document.querySelector('.breakdown-desktop-table');
      return {
        scrollWidth: sw,
        innerWidth: iw,
        overflows: sw > iw,
        mobileCards: document.querySelectorAll('.breakdown-mobile-card').length,
        desktopTableHidden: !table || getComputedStyle(table).display === 'none',
      };
    });

    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(400);
    if (await firstCard.isVisible().catch(() => false)) {
      await firstCard.scrollIntoViewIfNeeded().catch(() => undefined);
      await page.waitForTimeout(300);
    }
    await page.screenshot({ path: path.join(OUT, 'breakdown-375x667.png'), fullPage: false });
    allMetrics['breakdown-375x667'] = await page.evaluate(OVERFLOW_FN);

    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(400);
    allMetrics['breakdown-820x1180'] = await page.evaluate(OVERFLOW_FN);

    await phone.close();

    const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const deskPage = await desk.newPage();
    await waitForSplashbearLoad(deskPage);
    await deskPage.waitForTimeout(3000);
    await deskPage.screenshot({ path: path.join(OUT, 'desktop-otd-1440x900.png'), fullPage: false });
    allMetrics['desktop-otd'] = await deskPage.evaluate(() => {
      const sticky = document.querySelector('.dc-mobile-sticky-chrome') as HTMLElement | null;
      const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
      const compact = document.querySelector('.activity-row-name--compact .activity-row-line1');
      return {
        stickyHidden: !sticky || getComputedStyle(sticky).display === 'none',
        tabbarHidden: !tabbar || getComputedStyle(tabbar).display === 'none',
        compactLineHidden: !compact || getComputedStyle(compact).display === 'none',
        hasSevenTabs: document.querySelectorAll('.destiny-tab-nav .main-tab, .dc-flow-main .main-tab').length >= 7,
      };
    });

    const deskBreakdownTab = deskPage
      .locator('.destiny-tab-nav button, .main-tab')
      .filter({ hasText: /Activity Breakdown|Breakdown/i })
      .first();
    if (await deskBreakdownTab.isVisible({ timeout: 5000 }).catch(() => false)) {
      await deskBreakdownTab.click({ force: true });
    } else {
      await deskPage.evaluate(async () => {
        await (window as any).__dcRegression?.host?.()?.onTabChange?.('breakdown');
      });
    }
    await deskPage.waitForTimeout(6000);
    const expandAll = deskPage.locator('button').filter({ hasText: /^Expand all$/i }).first();
    if (await expandAll.isVisible().catch(() => false)) {
      await expandAll.click({ force: true }).catch(() => undefined);
      await deskPage.waitForTimeout(1000);
    } else {
      const deskGroup = deskPage.locator('.destiny-surface-panel button').filter({ hasText: /\bShow\b/i }).first();
      if (await deskGroup.isVisible().catch(() => false)) {
        await deskGroup.click({ force: true }).catch(() => undefined);
        await deskPage.waitForTimeout(800);
      }
    }
    await deskPage.evaluate(() => {
      document.querySelector('.breakdown-desktop-table')?.scrollIntoView({ block: 'start' });
    }).catch(() => undefined);
    await deskPage.waitForTimeout(400);
    await deskPage.screenshot({ path: path.join(OUT, 'desktop-breakdown-1440x900.png'), fullPage: false });
    allMetrics['desktop-breakdown'] = await deskPage.evaluate(() => {
      const table = document.querySelector('.breakdown-desktop-table') as HTMLElement | null;
      const cards = document.querySelector('.breakdown-mobile-cards') as HTMLElement | null;
      return {
        tableVisible: !!table && getComputedStyle(table).display !== 'none',
        cardsHidden: !cards || getComputedStyle(cards).display === 'none',
        hasTableRows: document.querySelectorAll('.breakdown-desktop-table tbody tr').length > 0,
      };
    });
    await desk.close();

    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));
  });
});
