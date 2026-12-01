/**
 * Phase 6 screenshots: summaries, a11y, overflow (incl. expanded chrono).
 *   PHASE6_SHOT_DIR=... npx playwright test e2e/phase6-screenshots.spec.ts --project=chromium
 */
import { test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(process.env['PHASE6_SHOT_DIR'] || path.join('e2e', 'artifacts', 'phase-6'));
const LOAD_TIMEOUT_MS = 10 * 60_000;

const SPLASHBEAR = {
  displayName: 'Splashbear#1078',
  membershipId: '4611686018465122437',
  membershipType: 2,
  game: 'D2' as const,
  platform: 'PlayStation',
};

/** Optional second public account for multi-account OTD frame (regression baseline). */
const PUDDLECUBS = {
  displayName: 'puddlecubs',
  membershipId: '4611686018452484164',
  membershipType: 2,
  game: 'D1' as const,
  platform: 'PlayStation',
};

function shareUrl(players: typeof SPLASHBEAR[]): string {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set('players', encodeURIComponent(JSON.stringify(players)));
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

async function waitForLoad(page: import('@playwright/test').Page) {
  let loadComplete = false;
  page.on('console', (msg) => {
    if (msg.text().includes('[Load] Complete')) loadComplete = true;
  });
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
  await clearCollapsePrefs(page);
  await page.goto(shareUrl([SPLASHBEAR]), { waitUntil: 'domcontentloaded', timeout: 90_000 });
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
  await page.waitForTimeout(3000);
  const dismiss = page.locator('app-anniversary-celebration-banner button[aria-label*="Dismiss" i]').first();
  if (await dismiss.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dismiss.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(400);
  }
}

async function ensureYearsCollapsed(page: import('@playwright/test').Page) {
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.maybeApplyMobileDefaultYearCollapse?.();
    }).catch(() => undefined);
    await page.waitForTimeout(400);
    const ready = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.activity-year-heading')];
      return heads.length > 0 && heads.every((h) => h.getAttribute('aria-expanded') === 'false');
    });
    if (ready) break;
  }
}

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

async function goTab(page: import('@playwright/test').Page, label: RegExp, tabKey: string) {
  await page.evaluate(async (key) => {
    const host = (window as any).__dcRegression?.host?.();
    if (!host) return;
    if (typeof host.onMobileBottomTab === 'function') host.onMobileBottomTab(key);
    else if (typeof host.onTabChange === 'function') await host.onTabChange(key);
  }, tabKey);
  const mobileBtn = page.locator('.dc-mobile-tabbar__btn').filter({ hasText: label }).first();
  if (await mobileBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    await mobileBtn.click({ force: true }).catch(() => undefined);
  } else {
    // Desktop top tabs (Guardian Firsts / Activity Breakdown / …)
    const desk = page.locator('.destiny-tab-nav .main-tab, button.main-tab').filter({ hasText: label }).first();
    if (await desk.isVisible({ timeout: 1500 }).catch(() => false)) {
      await desk.click({ force: true }).catch(() => undefined);
    }
  }
  await page.waitForFunction(
    (key) => (window as any).__dcRegression?.host?.()?.activeTab === key,
    tabKey,
    { timeout: 20_000 }
  ).catch(() => undefined);
  await page.waitForTimeout(1200);
}

test.describe('Phase 6 screenshots', () => {
  test.setTimeout(55 * 60_000);

  test('summaries + overflow + desktop', async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const allMetrics: Record<string, unknown> = {};

    const phone = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await phone.newPage();
    await waitForLoad(page);
    await ensureYearsCollapsed(page);

    await page.setViewportSize({ width: 430, height: 932 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, 'otd-430x932.png'), fullPage: false });
    allMetrics['otd-430x932'] = await page.evaluate(OTD_YEAR_FN);

    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, 'otd-375x667.png'), fullPage: false });
    allMetrics['otd-375x667'] = await page.evaluate(OVERFLOW_FN);

    await page.setViewportSize({ width: 820, height: 1180 });
    await page.waitForTimeout(250);
    allMetrics['otd-820x1180'] = await page.evaluate(OVERFLOW_FN);
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    // Tab headlines before expanded/chrono (avoids wedging the page on huge OTD trees).
    for (const tab of [
      { label: /Firsts/i, key: 'firsts', file: 'firsts' },
      { label: /Breakdown/i, key: 'breakdown', file: 'breakdown' },
      { label: /Titles/i, key: 'titles', file: 'titles' },
    ]) {
      await goTab(page, tab.label, tab.key);
      await page.setViewportSize({ width: 430, height: 932 });
      await page
        .locator('.dc-mobile-tab-summary')
        .first()
        .waitFor({ state: 'visible', timeout: 20_000 })
        .catch(() => undefined);
      if (tab.key === 'breakdown') {
        // Numeric line from loaded totals (hours), not em-dash placeholder.
        await page
          .locator('.dc-mobile-tab-summary__line')
          .filter({ hasText: /\d+\s*h/i })
          .first()
          .waitFor({ state: 'visible', timeout: 90_000 })
          .catch(() => undefined);
      }
      await page.waitForTimeout(600);
      const summary = page.locator('.dc-mobile-tab-summary').first();
      if (await summary.isVisible().catch(() => false)) {
        await summary.scrollIntoViewIfNeeded().catch(() => undefined);
        await page.waitForTimeout(200);
      }
      await page.screenshot({ path: path.join(OUT, `${tab.file}-430x932.png`), fullPage: false });
      allMetrics[`${tab.file}-430x932`] = await page.evaluate(() => {
        const sw = document.documentElement.scrollWidth;
        const iw = window.innerWidth;
        const summaryEl = document.querySelector('.dc-mobile-tab-summary') as HTMLElement | null;
        const line = (document.querySelector('.dc-mobile-tab-summary__line')?.textContent || '').trim();
        const career = (document.querySelector('.dc-dossier-hdr__career-line, .dc-breakdown-career__line')?.textContent || '').trim();
        const debugGone = !document.querySelector('.firsts-debug-caption');
        return {
          scrollWidth: sw,
          innerWidth: iw,
          overflows: sw > iw,
          hasSummary: !!summaryEl && getComputedStyle(summaryEl).display !== 'none',
          summaryLine: line,
          careerLine: career,
          debugCaptionGone: debugGone,
        };
      });
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, `${tab.file}-375x667.png`), fullPage: false });
      allMetrics[`${tab.file}-375x667`] = await page.evaluate(OVERFLOW_FN);
      if (tab.key === 'breakdown') {
        await page.setViewportSize({ width: 820, height: 1180 });
        await page.waitForTimeout(250);
        allMetrics['breakdown-820x1180'] = await page.evaluate(OVERFLOW_FN);
      }
    }
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    // Expanded year + cards (chronological overflow measured after desktop — chrono can wedge the page)
    await goTab(page, /Today|Activities/i, 'activities');
    await page.setViewportSize({ width: 430, height: 932 });
    await ensureYearsCollapsed(page);
    const yearBtn = page.locator('.activity-year-heading').first();
    if (await yearBtn.isVisible().catch(() => false)) {
      await yearBtn.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(700);
      await page.evaluate(() => {
        document.querySelector('.activity-card-row')?.scrollIntoView({ block: 'center' });
      }).catch(() => undefined);
      await page.waitForTimeout(300);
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
      await yearBtn.click({ force: true }).catch(() => undefined);
    }
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));

    // Desktop — same loaded page, resize (avoids a second 4–8 min Splashbear load)
    await goTab(page, /Today|Activities/i, 'activities');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(1500);
    // Ensure titles (seal totals) are loaded before treating the dossier as settled.
    await page.evaluate(async () => {
      await (window as any).__dcRegression?.awaitTitles?.();
    }).catch(() => undefined);
    await page.waitForTimeout(1000);
    // Settled seals + year cards (no Seals: 0, no Loading… activity names).
    await page
      .waitForFunction(() => {
        const sealStat = [...document.querySelectorAll('.dc-dossier-hdr__stat')].find((el) =>
          /seal/i.test(el.querySelector('.dc-dossier-hdr__label')?.textContent || '')
        );
        const sealsVal = (sealStat?.querySelector('.dc-dossier-hdr__stat-v')?.textContent || '').trim();
        const sealsOk = !!sealsVal && sealsVal !== '0' && sealsVal !== '—';
        const yrLines = [...document.querySelectorAll('.dc-dossier-hdr__yr-a')].map((el) =>
          (el.textContent || '').trim()
        );
        const yearsOk =
          yrLines.length > 0 &&
          yrLines.every((t) => t && t !== '—' && !/^Loading/i.test(t));
        return sealsOk && yearsOk;
      }, { timeout: 120_000 })
      .catch(() => undefined);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'desktop-otd-1440x900.png'), fullPage: false });
    allMetrics['desktop-otd'] = await page.evaluate(() => {
      const sticky = document.querySelector('.dc-mobile-sticky-chrome') as HTMLElement | null;
      const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
      const summaryEl = document.querySelector('.dc-mobile-tab-summary') as HTMLElement | null;
      const clickHint = document.querySelector('.dc-desktop-accounts .dc-dossier-hdr__accounts-hint');
      const stats = [...document.querySelectorAll('.dc-dossier-hdr__stat')].map((el) => ({
        label: (el.querySelector('.dc-dossier-hdr__label')?.textContent || '').trim(),
        value: (el.querySelector('.dc-dossier-hdr__stat-v')?.textContent || '').trim(),
      }));
      const yearLines = [...document.querySelectorAll('.dc-dossier-hdr__yr-a')].map((el) =>
        (el.textContent || '').trim()
      );
      return {
        stickyHidden: !sticky || getComputedStyle(sticky).display === 'none',
        tabbarHidden: !tabbar || getComputedStyle(tabbar).display === 'none',
        summaryHidden: !summaryEl || getComputedStyle(summaryEl).display === 'none',
        hasClickCopy: !!(clickHint?.textContent || '').includes('Click a card'),
        sealsLabel: stats.find((s) => /seal/i.test(s.label))?.value || null,
        activeLabel: stats.find((s) => /active/i.test(s.label))?.value || null,
        yearLinesSample: yearLines.slice(0, 3),
        yearLinesLoading: yearLines.some((t) => /Loading/i.test(t)),
      };
    });

    await goTab(page, /Breakdown|Activity Breakdown/i, 'breakdown');
    await page
      .locator('button')
      .filter({ hasText: /Export to Excel/i })
      .first()
      .waitFor({ state: 'attached', timeout: 60_000 })
      .catch(() => undefined);
    await page.locator('button').filter({ hasText: /Export to Excel/i }).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(500);
    // Open one group only (full Expand all can wedge a large dossier).
    const showGroup = page.locator('button').filter({ hasText: /^Show$/i }).first();
    if (await showGroup.isVisible({ timeout: 3000 }).catch(() => false)) {
      await showGroup.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(800);
    }
    await page.locator('.breakdown-desktop-table table, .breakdown-desktop-table').first().waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined);
    await page.locator('.breakdown-desktop-table').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'desktop-breakdown-1440x900.png'), fullPage: false });
    allMetrics['desktop-breakdown'] = await page.evaluate(() => {
      const table = document.querySelector('.breakdown-desktop-table') as HTMLElement | null;
      const cards = document.querySelector('.breakdown-mobile-cards') as HTMLElement | null;
      return {
        tableVisible: !!table && getComputedStyle(table).display !== 'none',
        cardsHidden: !cards || getComputedStyle(cards).display === 'none',
      };
    });

    await goTab(page, /Firsts/i, 'firsts');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(OUT, 'desktop-firsts-1440x900.png'), fullPage: false });
    allMetrics['desktop-firsts'] = await page.evaluate(() => {
      const summaryEl = document.querySelector('.dc-mobile-tab-summary') as HTMLElement | null;
      return {
        debugCaptionGone: !document.querySelector('.firsts-debug-caption'),
        summaryHidden: !summaryEl || getComputedStyle(summaryEl).display === 'none',
      };
    });
    await phone.close();

    // Optional multi-account frame (best-effort; skip on failure)
    try {
      const multi = await browser.newContext({ viewport: { width: 430, height: 932 } });
      const mPage = await multi.newPage();
      let loadComplete = false;
      mPage.on('console', (msg) => {
        if (msg.text().includes('[Load] Complete')) loadComplete = true;
      });
      await mPage.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
      await clearCollapsePrefs(mPage);
      await mPage.goto(shareUrl([SPLASHBEAR, PUDDLECUBS]), {
        waitUntil: 'domcontentloaded',
        timeout: 90_000,
      });
      await mPage
        .waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: 120_000 })
        .catch(() => undefined);
      const skip = mPage.locator('.dc-engram-gate button, button:has-text("Skip")').first();
      if (await skip.isVisible({ timeout: 3000 }).catch(() => false)) {
        await skip.click({ force: true }).catch(() => undefined);
      }
      const deadline = Date.now() + 120_000;
      while (!loadComplete && Date.now() < deadline) {
        await mPage.waitForTimeout(1000);
      }
      await mPage.waitForTimeout(2500);
      await ensureYearsCollapsed(mPage);
      const y = mPage.locator('.activity-year-heading').first();
      if (await y.isVisible().catch(() => false)) {
        await y.click({ force: true }).catch(() => undefined);
        await mPage.waitForTimeout(1000);
        await mPage.evaluate(() => {
          document.querySelector('.activity-card-row')?.scrollIntoView({ block: 'center' });
        }).catch(() => undefined);
        await mPage.waitForTimeout(400);
        await mPage.screenshot({ path: path.join(OUT, 'otd-multi-430x932.png'), fullPage: false });
        allMetrics['otd-multi-430x932'] = await mPage.evaluate(() => {
          const sw = document.documentElement.scrollWidth;
          const iw = window.innerWidth;
          const line1 = document.querySelector('.activity-row-line1') as HTMLElement | null;
          const line2 = document.querySelector('.activity-row-line2') as HTMLElement | null;
          const meta = document.querySelector('.activity-row-meta');
          const dossier = document.querySelector('.dc-dossier-hdr, [class*="dossier"]');
          const hint = (dossier?.textContent || '').match(/(\d+)\s+GUARDIAN/i);
          return {
            scrollWidth: sw,
            innerWidth: iw,
            overflows: sw > iw,
            hasActivityName: !!(line1?.textContent || '').trim(),
            hasVersionOrPlayer: !!(line2?.textContent || '').trim(),
            hasMeta: !!meta,
            playerCountHint: hint?.[1] || null,
          };
        });
      } else {
        allMetrics['otd-multi-430x932'] = { skipped: 'no year heading' };
      }
      await multi.close();
    } catch (e) {
      allMetrics['otd-multi-430x932'] = { skipped: true, error: String(e) };
    }

    // Chronological overflow with years expanded — fresh context (expanded chrono can wedge a long session).
    try {
      const chrono = await browser.newContext({ viewport: { width: 430, height: 932 } });
      const cPage = await chrono.newPage();
      await waitForLoad(cPage);
      await ensureYearsCollapsed(cPage);
      const yb = cPage.locator('.activity-year-heading').first();
      if (await yb.isVisible().catch(() => false)) {
        await yb.click({ force: true }).catch(() => undefined);
        await cPage.waitForTimeout(500);
        await cPage.evaluate(() => {
          (window as any).__dcRegression?.host?.()?.setActivitiesViewMode?.('chronological');
        }).catch(() => undefined);
        await cPage.waitForTimeout(600);
        for (const vp of [
          { w: 430, h: 932, key: 'otd-chrono-expanded-430x932' },
          { w: 375, h: 667, key: 'otd-chrono-expanded-375x667' },
          { w: 820, h: 1180, key: 'otd-chrono-expanded-820x1180' },
        ]) {
          await cPage.setViewportSize({ width: vp.w, height: vp.h });
          await cPage.waitForTimeout(200);
          try {
            allMetrics[vp.key] = await Promise.race([
              cPage.evaluate(OVERFLOW_FN),
              cPage.waitForTimeout(5000).then(() => ({ overflows: null, error: 'eval-timeout' })),
            ]);
          } catch (e) {
            allMetrics[vp.key] = { overflows: null, error: String(e) };
          }
        }
      }
      await chrono.close();
    } catch (e) {
      allMetrics['otd-chrono-expanded'] = { skipped: true, error: String(e) };
    }

    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(allMetrics, null, 2));
  });
});
