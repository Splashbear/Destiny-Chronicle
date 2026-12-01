/**
 * Phase 3 screenshots: sticky date/chips + bottom tabs, year heading on first screen.
 *   PHASE3_SHOT_DIR=... npx playwright test e2e/phase3-screenshots.spec.ts --project=chromium
 */
import { test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(
  process.env['PHASE3_SHOT_DIR'] || path.join('e2e', 'artifacts', 'phase-3')
);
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

test.describe('Phase 3 screenshots', () => {
  test.setTimeout(20 * 60_000);

  test('capture sticky chrome phone + desktop', async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });

    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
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
    await page.waitForTimeout(5000);

    for (let i = 0; i < 12; i++) {
      await page.evaluate(() => {
        (window as any).__dcRegression?.host?.()?.maybeApplyMobileDefaultYearCollapse?.();
      }).catch(() => undefined);
      await page.waitForTimeout(600);
      const ready = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('.activity-year-heading')];
        const sticky = document.querySelector('.dc-mobile-sticky-chrome');
        const tabbar = document.querySelector('.dc-mobile-tabbar');
        return (
          !!sticky &&
          getComputedStyle(sticky).display !== 'none' &&
          !!tabbar &&
          getComputedStyle(tabbar).display !== 'none' &&
          heads.length > 0 &&
          heads.every((h) => h.getAttribute('aria-expanded') === 'false')
        );
      });
      if (ready) break;
    }

    const collectMetrics = async (vh: number) =>
      page.evaluate((viewportH) => {
        const today = document.querySelector('.dc-today-card');
        const firstYear =
          document.querySelector('.activity-year-heading') ||
          document.querySelector('.destiny-year-block');
        const heads = [...document.querySelectorAll('.activity-year-heading')];
        const docH = Math.max(
          document.documentElement.scrollHeight,
          document.body?.scrollHeight || 0
        );
        const sticky = document.querySelector('.dc-mobile-sticky-chrome') as HTMLElement | null;
        const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
        const yearRect = firstYear?.getBoundingClientRect();
        const tabRect = tabbar?.getBoundingClientRect();
        const firstYearTop = yearRect ? Math.round(yearRect.top) : null;
        const firstYearHeight = yearRect ? Math.round(yearRect.height) : null;
        const tabBarTop = tabRect ? Math.round(tabRect.top) : null;
        return {
          todayTop: today ? Math.round(today.getBoundingClientRect().top) : null,
          firstYearTop,
          firstYearHeight,
          firstYearBottom:
            firstYearTop != null && firstYearHeight != null ? firstYearTop + firstYearHeight : null,
          firstYearDocY: yearRect ? Math.round(yearRect.top + window.scrollY) : null,
          tabBarTop,
          yearClearsTabBar:
            firstYearTop != null &&
            firstYearHeight != null &&
            tabBarTop != null &&
            firstYearTop + firstYearHeight < tabBarTop,
          yearHeadingCount: heads.length,
          collapsedCount: heads.filter((h) => h.getAttribute('aria-expanded') === 'false').length,
          stickyVisible: !!sticky && getComputedStyle(sticky).display !== 'none',
          tabbarVisible: !!tabbar && getComputedStyle(tabbar).display !== 'none',
          docHeight: docH,
          screens: docH / viewportH,
          viewportHeight: window.innerHeight,
        };
      }, vh);

    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'after-430x932.png'), fullPage: false });
    fs.writeFileSync(
      path.join(OUT, 'metrics-430x932.json'),
      JSON.stringify(await collectMetrics(932), null, 2)
    );

    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'after-375x667.png'), fullPage: false });
    fs.writeFileSync(
      path.join(OUT, 'metrics-375x667.json'),
      JSON.stringify(await collectMetrics(667), null, 2)
    );
    await context.close();

    const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const deskPage = await desk.newPage();
    let deskLoad = false;
    deskPage.on('console', (msg) => {
      if (msg.text().includes('[Load] Complete')) deskLoad = true;
    });
    await deskPage.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
    await clearCollapsePrefs(deskPage);
    await deskPage.goto(shareUrl(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await deskPage
      .waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: LOAD_TIMEOUT_MS })
      .catch(() => undefined);
    const skip2 = deskPage.locator('.dc-engram-gate button, button:has-text("Skip")').first();
    if (await skip2.isVisible({ timeout: 3000 }).catch(() => false)) {
      await skip2.click({ force: true }).catch(() => undefined);
    }
    await deskPage.locator('.dc-engram-gate').waitFor({ state: 'hidden', timeout: 120_000 }).catch(() => undefined);
    const deskDeadline = Date.now() + 240_000;
    while (!deskLoad && Date.now() < deskDeadline) {
      await deskPage.waitForTimeout(1000);
    }
    await deskPage.waitForTimeout(8000);
    await deskPage.screenshot({ path: path.join(OUT, 'after-desktop-1440x900.png'), fullPage: false });

    const desktopMetrics = await deskPage.evaluate(() => {
      const sticky = document.querySelector('.dc-mobile-sticky-chrome') as HTMLElement | null;
      const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
      const dateSearch = document.querySelector('.dc-dossier-hdr__date-search');
      const accounts = document.querySelector('.dc-desktop-accounts, .dc-dossier-hdr__accounts');
      const heads = [...document.querySelectorAll('.activity-year-heading')];
      return {
        stickyHidden: !sticky || getComputedStyle(sticky).display === 'none',
        tabbarHidden: !tabbar || getComputedStyle(tabbar).display === 'none',
        hasSearchDate: !!dateSearch,
        hasAccounts: !!accounts && getComputedStyle(accounts as HTMLElement).display !== 'none',
        yearHeadingCount: heads.length,
        expandedCount: heads.filter((h) => h.getAttribute('aria-expanded') === 'true').length,
      };
    });
    fs.writeFileSync(path.join(OUT, 'metrics-desktop.json'), JSON.stringify(desktopMetrics, null, 2));
    await desk.close();
  });
});
