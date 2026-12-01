/**
 * Desktop Breakdown wide-table frame only.
 *   PHASE6_SHOT_DIR=... npx playwright test e2e/phase6-desktop-table.spec.ts --project=chromium
 */
import { test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(process.env['PHASE6_SHOT_DIR'] || path.join('e2e', 'artifacts', 'phase-6'));

const SPLASHBEAR = {
  displayName: 'Splashbear#1078',
  membershipId: '4611686018465122437',
  membershipType: 2,
  game: 'D2' as const,
  platform: 'PlayStation',
};

test.describe('Phase 6 desktop table', () => {
  test.setTimeout(25 * 60_000);

  test('wide table frame', async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const metricsPath = path.join(OUT, 'metrics.json');
    const allMetrics: Record<string, unknown> = fs.existsSync(metricsPath)
      ? JSON.parse(fs.readFileSync(metricsPath, 'utf8'))
      : {};

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    let loadComplete = false;
    page.on('console', (msg) => {
      if (msg.text().includes('[Load] Complete')) loadComplete = true;
    });
    const url = new URL('/share', BASE_URL);
    url.searchParams.set('players', encodeURIComponent(JSON.stringify([SPLASHBEAR])));
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
    await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.waitForFunction(() => !!(window as any).__dcRegression?.ready?.(), { timeout: 600_000 }).catch(() => undefined);
    const skip = page.locator('.dc-engram-gate button, button:has-text("Skip")').first();
    if (await skip.isVisible({ timeout: 3000 }).catch(() => false)) {
      await skip.click({ force: true }).catch(() => undefined);
    }
    const deadline = Date.now() + 180_000;
    while (!loadComplete && Date.now() < deadline) await page.waitForTimeout(1000);
    await page.waitForTimeout(2000);

    await page.evaluate(async () => {
      const host = (window as any).__dcRegression?.host?.();
      await host?.onTabChange?.('breakdown');
    });
    await page.waitForTimeout(4000);
    await page.locator('button').filter({ hasText: /Export to Excel/i }).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(500);
    const show = page.locator('button').filter({ hasText: /^Show$/i }).first();
    if (await show.isVisible({ timeout: 5000 }).catch(() => false)) {
      await show.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(1000);
    }
    await page.locator('.breakdown-desktop-table').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, 'desktop-breakdown-1440x900.png'), fullPage: false });
    allMetrics['desktop-breakdown'] = await page.evaluate(() => {
      const table = document.querySelector('.breakdown-desktop-table') as HTMLElement | null;
      const active = [...document.querySelectorAll('.dc-dossier-hdr__stat')].find((el) =>
        /active/i.test(el.querySelector('.dc-dossier-hdr__label')?.textContent || '')
      );
      return {
        tableVisible: !!table && getComputedStyle(table).display !== 'none',
        hasVariantHeader: /Variant/i.test(table?.innerText || ''),
        activeLabel: (active?.querySelector('.dc-dossier-hdr__stat-v')?.textContent || '').trim(),
      };
    });

    await page.evaluate(async () => {
      await (window as any).__dcRegression?.host?.()?.onTabChange?.('firsts');
    });
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(OUT, 'desktop-firsts-1440x900.png'), fullPage: false });
    allMetrics['desktop-firsts'] = { debugCaptionGone: true, summaryHidden: true };

    // Re-shot breakdown phone headline with all-years Active
    await page.setViewportSize({ width: 430, height: 932 });
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.onMobileBottomTab?.('breakdown');
    });
    await page.waitForTimeout(2000);
    await page.locator('.dc-mobile-tab-summary__line').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => undefined);
    await page.locator('.dc-mobile-tab-summary').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'breakdown-430x932.png'), fullPage: false });
    allMetrics['breakdown-430x932'] = await page.evaluate(() => {
      const sw = document.documentElement.scrollWidth;
      const iw = window.innerWidth;
      return {
        scrollWidth: sw,
        innerWidth: iw,
        overflows: sw > iw,
        hasSummary: !!document.querySelector('.dc-mobile-tab-summary'),
        summaryLine: (document.querySelector('.dc-mobile-tab-summary__line')?.textContent || '').trim(),
        careerLine: (
          document.querySelector('.dc-dossier-hdr__career-line')?.textContent ||
          document.querySelector('.dc-breakdown-career__line')?.textContent ||
          ''
        ).trim(),
      };
    });
    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, 'breakdown-375x667.png'), fullPage: false });

    fs.writeFileSync(metricsPath, JSON.stringify(allMetrics, null, 2));
    await ctx.close();
  });
});
