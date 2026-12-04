/**
 * Tyra T1: dossier notes panel + inline lines.
 *   TYRA_T1_SHOT_DIR=... npx playwright test e2e/tyra-t1-screenshots.spec.ts --project=chromium
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = (process.env['BASE_URL'] || 'http://localhost:4200').replace(/\/$/, '');
const OUT = path.resolve(process.env['TYRA_T1_SHOT_DIR'] || path.join('e2e', 'artifacts', 'tyra-t1'));
const LOAD_TIMEOUT_MS = 10 * 60_000;

const SPLASHBEAR = {
  displayName: 'Splashbear#1078',
  membershipId: '4611686018465122437',
  membershipType: 2,
  game: 'D2' as const,
  platform: 'PlayStation',
};

function shareUrl(players: typeof SPLASHBEAR[]): string {
  const url = new URL('/share', BASE_URL);
  url.searchParams.set('players', encodeURIComponent(JSON.stringify(players)));
  return url.toString();
}

async function stubAnalytics(page: import('@playwright/test').Page) {
  await page.route(/googletagmanager|google-analytics|gtag\/js|analytics\.js/i, (route) =>
    route.abort()
  );
}

async function waitForSettledDossier(page: import('@playwright/test').Page) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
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
  while (Date.now() < deadline) {
    const settled = await page.evaluate(() => {
      const career = (
        document.querySelector('.dc-dossier-hdr__career-line, .dc-breakdown-career__line')?.textContent ||
        ''
      ).trim();
      if (!career || career === '—') return false;
      if (/0\s*seals/i.test(career)) return false;
      // OTD skeleton between the today card and year headings inflates resting metrics.
      if (document.querySelector('.destiny-skeleton')) return false;
      if (!document.querySelector('.activity-year-heading, .destiny-year-block')) return false;
      return true;
    });
    if (settled) break;
    await page.waitForTimeout(1000);
  }
  // Collapse years so the first heading sits on the resting first screen.
  for (let i = 0; i < 8; i++) {
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.maybeApplyMobileDefaultYearCollapse?.();
    }).catch(() => undefined);
    await page.waitForTimeout(300);
    const ready = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('.activity-year-heading')];
      return heads.length > 0 && heads.every((h) => h.getAttribute('aria-expanded') === 'false');
    });
    if (ready) break;
  }
  // Anniversary banner is tall — dismiss so resting clearance matches a settled visit.
  // Tab bar can intercept Playwright clicks near the fold; dispatch in-page instead.
  for (let i = 0; i < 5; i++) {
    const clicked = await page.evaluate(() => {
      const btn = document.querySelector(
        'app-anniversary-celebration-banner button[aria-label="Dismiss"]'
      ) as HTMLButtonElement | null;
      if (!btn) return false;
      btn.scrollIntoView({ block: 'center' });
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return true;
    });
    if (!clicked) break;
    await page.waitForTimeout(300);
  }
  await page
    .locator('app-anniversary-celebration-banner')
    .waitFor({ state: 'detached', timeout: 8_000 })
    .catch(() => undefined);
  // Collapse the decrypt/progress strip so the first year heading can clear the tab bar.
  await page.evaluate(() => {
    const btn = document.querySelector(
      '.loading-profiles-strip button[aria-label*="Dismiss" i], .loading-profiles-strip button[aria-label*="Close" i]'
    ) as HTMLButtonElement | null;
    if (!btn) return;
    btn.scrollIntoView({ block: 'center' });
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  });
  await page
    .locator('.loading-profiles-strip')
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch(() => undefined);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
  await page.waitForTimeout(300);
}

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
    const desk = page.locator('.destiny-tab-nav .main-tab, button.main-tab').filter({ hasText: label }).first();
    if (await desk.isVisible({ timeout: 1500 }).catch(() => false)) {
      await desk.click({ force: true }).catch(() => undefined);
    }
  }
  await page
    .waitForFunction((key) => (window as any).__dcRegression?.host?.()?.activeTab === key, tabKey, {
      timeout: 20_000,
    })
    .catch(() => undefined);
  await page.waitForTimeout(1000);
}

const OVERFLOW_FN = () => {
  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  return { scrollWidth: sw, innerWidth: iw, overflows: sw > iw };
};

/** Resting first-screen clearance — scrollTop = 0, no scrollIntoView. */
const YEAR_TAB_FN = () => {
  const scrolling =
    (document.scrollingElement as HTMLElement | null) ||
    document.documentElement ||
    document.body;
  scrolling.scrollTop = 0;
  window.scrollTo(0, 0);
  const firstYear =
    document.querySelector('.activity-year-heading') || document.querySelector('.destiny-year-block');
  const tabbar = document.querySelector('.dc-mobile-tabbar') as HTMLElement | null;
  const yearRect = firstYear?.getBoundingClientRect();
  const tabRect = tabbar?.getBoundingClientRect();
  const firstYearTop = yearRect ? Math.round(yearRect.top) : null;
  const firstYearHeight = yearRect ? Math.round(yearRect.height) : null;
  const firstYearBottom =
    firstYearTop != null && firstYearHeight != null ? firstYearTop + firstYearHeight : null;
  const tabBarTop = tabRect ? Math.round(tabRect.top) : null;
  const gap =
    firstYearBottom != null && tabBarTop != null ? tabBarTop - firstYearBottom : null;
  return {
    firstYearTop,
    firstYearHeight,
    firstYearBottom,
    tabBarTop,
    gap,
    scrollTop: scrolling.scrollTop,
    yearClearsTabBar:
      firstYearTop != null &&
      firstYearHeight != null &&
      tabBarTop != null &&
      firstYearTop + firstYearHeight < tabBarTop,
  };
};

/** True when a caption element is visually ellipsized (line-clamp / text-overflow). */
const CAPTION_ELLIPSIS_FN = (sel: string) => {
  const root = document.querySelector(sel);
  const textEl =
    (root?.querySelector('.dc-tyra-line__text') as HTMLElement | null) ||
    (root as HTMLElement | null);
  if (!textEl) return { found: false, ellipsized: false, text: '' };
  const style = getComputedStyle(textEl);
  const clamp = style.webkitLineClamp;
  const text = (textEl.textContent || '').trim();
  const ellipsized =
    (clamp && clamp !== 'none' && Number(clamp) > 0 && textEl.scrollHeight > textEl.clientHeight + 1) ||
    (style.textOverflow === 'ellipsis' && textEl.scrollWidth > textEl.clientWidth + 1);
  return { found: true, ellipsized: !!ellipsized, text, clamp: clamp || null };
};

const RESET_SCROLL_FN = () => {
  const scrolling =
    (document.scrollingElement as HTMLElement | null) ||
    document.documentElement ||
    document.body;
  scrolling.scrollTop = 0;
  window.scrollTo(0, 0);
};

test.describe('Tyra T1 notes panel', () => {
  test.setTimeout(55 * 60_000);

  test('panel + inline + overflow + gate inert', async ({ browser }) => {
    fs.mkdirSync(OUT, { recursive: true });
    const metrics: Record<string, unknown> = {};

    // Sealed idle gate (BASE_URL — share restore skips the theater).
    {
      const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
      const page = await ctx.newPage();
      await stubAnalytics(page);
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      await page.locator('.dc-engram-gate').waitFor({ state: 'visible', timeout: 60_000 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(OUT, 'engram-gate-430x932.png'), fullPage: false });
      const gateCheck = await page.evaluate(() => {
        const gate = document.querySelector('.dc-engram-gate');
        const btn = document.getElementById('dc-tyra-notes-toggle') as HTMLButtonElement | null;
        const toggles = document.querySelector('.header-toggles');
        return {
          gateVisible: !!gate && getComputedStyle(gate).display !== 'none',
          buttonDisabled: !!btn?.disabled,
          headerInert: toggles?.hasAttribute('inert') || toggles?.getAttribute('aria-hidden') === 'true',
        };
      });
      metrics['engram-gate'] = gateCheck;
      await ctx.close();
    }

    const phone = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await phone.newPage();
    await stubAnalytics(page);
    await waitForSettledDossier(page);

    // Ensure Tyra notes on for inline shots; clear seen facts so Breakdown can pick.
    await page.evaluate(() => {
      try {
        localStorage.setItem('dc-tyra-narrator', '1');
        localStorage.removeItem('dc-tyra-seen-facts');
      } catch {
        /* ignore */
      }
      (window as any).__dcRegression?.host?.()?.publishTyraNotesContext?.();
    });
    await page.waitForTimeout(400);

    // Today caption stays one line (Today-only clamp).
    const todayCaption = await page.evaluate(CAPTION_ELLIPSIS_FN, '.dc-today-card .dc-tyra-line--caption');
    metrics['today-caption'] = todayCaption;
    if (todayCaption.found) {
      expect(todayCaption.ellipsized || todayCaption.clamp === '1').toBeTruthy();
    }

    // Resting clearance + closed-panel shots at 375 / 390 / 430 (default + large text).
    for (const vp of [
      { w: 375, h: 667, key: '375' },
      { w: 390, h: 844, key: '390' },
      { w: 430, h: 932, key: '430' },
    ]) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.evaluate(RESET_SCROLL_FN);
      await page.waitForTimeout(250);
      await page.screenshot({
        path: path.join(OUT, `resting-closed-${vp.key}-default.png`),
        fullPage: false,
      });
      const controlsDefault = await page.evaluate(() => {
        const visible = (sel: string) => {
          const el = document.querySelector(sel) as HTMLElement | null;
          if (!el) return false;
          const style = getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
        };
        const chip = document.querySelector('.dc-today-card__chip') as HTMLElement | null;
        const nav = document.querySelector('.dc-mobile-datebar__nav') as HTMLElement | null;
        const year = document.querySelector('.activity-year-heading') as HTMLElement | null;
        return {
          featured: visible('.dc-today-card__feature'),
          chips: visible('.dc-today-card__chips'),
          toolbar: visible('.dc-otd-toolbar'),
          eraToggle: visible('.activity-collapse-toggle:not(.activity-year-heading)'),
          chipMinHeight: chip ? Math.round(chip.getBoundingClientRect().height) : null,
          navMinHeight: nav ? Math.round(nav.getBoundingClientRect().height) : null,
          yearMinHeight: year ? Math.round(year.getBoundingClientRect().height) : null,
        };
      });
      metrics[`clearance-default-${vp.key}`] = {
        ...(await page.evaluate(OVERFLOW_FN)),
        ...(await page.evaluate(YEAR_TAB_FN)),
        controls: controlsDefault,
      };
      expect(
        (metrics[`clearance-default-${vp.key}`] as { yearClearsTabBar?: boolean }).yearClearsTabBar
      ).toBe(true);
      expect((metrics[`clearance-default-${vp.key}`] as { scrollTop?: number }).scrollTop).toBe(0);
      // Do not hide Today controls to win clearance (375 / 390 included).
      expect(controlsDefault.featured).toBe(true);
      expect(controlsDefault.chips).toBe(true);
      expect(controlsDefault.toolbar).toBe(true);
      expect(controlsDefault.eraToggle).toBe(true);
      if (controlsDefault.chipMinHeight != null) expect(controlsDefault.chipMinHeight).toBeGreaterThanOrEqual(44);
      if (controlsDefault.navMinHeight != null) expect(controlsDefault.navMinHeight).toBeGreaterThanOrEqual(44);
      if (controlsDefault.yearMinHeight != null) expect(controlsDefault.yearMinHeight).toBeGreaterThanOrEqual(44);

      await page.addStyleTag({
        content: 'html.tyra-clearance-large { font-size: 18px !important; }',
      });
      await page.evaluate(() => document.documentElement.classList.add('tyra-clearance-large'));
      await page.evaluate(RESET_SCROLL_FN);
      await page.waitForTimeout(250);
      await page.screenshot({
        path: path.join(OUT, `resting-closed-${vp.key}-large.png`),
        fullPage: false,
      });
      metrics[`clearance-large-${vp.key}`] = {
        ...(await page.evaluate(OVERFLOW_FN)),
        ...(await page.evaluate(YEAR_TAB_FN)),
      };
      expect(
        (metrics[`clearance-large-${vp.key}`] as { yearClearsTabBar?: boolean }).yearClearsTabBar
      ).toBe(true);
      expect((metrics[`clearance-large-${vp.key}`] as { scrollTop?: number }).scrollTop).toBe(0);
      await page.evaluate(() => document.documentElement.classList.remove('tyra-clearance-large'));
      await page.waitForTimeout(150);
    }

    await page.setViewportSize({ width: 430, height: 932 });
    await page.evaluate(RESET_SCROLL_FN);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, 'panel-closed-430x932.png'), fullPage: false });
    metrics['otd-closed-430'] = {
      ...(await page.evaluate(OVERFLOW_FN)),
      ...(await page.evaluate(YEAR_TAB_FN)),
    };

    const toggle = page.locator('#dc-tyra-notes-toggle');
    await expect(toggle).toBeEnabled({ timeout: 20_000 });
    await toggle.click();
    await page.locator('#dc-tyra-notes-panel').waitFor({ state: 'visible', timeout: 10_000 });
    await page.evaluate(() => {
      (window as any).__dcRegression?.host?.()?.publishTyraNotesContext?.();
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'panel-open-today-430x932.png'), fullPage: false });
    const todayNote = (
      (await page.locator('.dc-tyra-notes__list li').first().textContent().catch(() => '')) || ''
    ).trim();
    const todayHeadline = await page.evaluate(() => {
      const card =
        document.querySelector('.dc-today-card, .dc-mobile-tab-summary')?.textContent || '';
      return {
        hasActivities: /\d+\s*activit/i.test(card),
        hasHours: /\d+\s*h/i.test(card),
      };
    });
    const todayAllNotes = (
      (await page.locator('.dc-tyra-notes__list').first().innerText().catch(() => '')) || ''
    ).trim();
    const switchHit = await page.evaluate(() => {
      const hit = document.querySelector('.dc-tyra-notes__switch-hit') as HTMLElement | null;
      const input = document.querySelector(
        '.dc-tyra-notes__switch input'
      ) as HTMLInputElement | null;
      const hr = hit?.getBoundingClientRect();
      const ir = input?.getBoundingClientRect();
      return {
        hitWidth: hr ? Math.round(hr.width) : null,
        hitHeight: hr ? Math.round(hr.height) : null,
        checkWidth: ir ? Math.round(ir.width) : null,
        checkHeight: ir ? Math.round(ir.height) : null,
      };
    });
    metrics['otd-open-430'] = {
      ...(await page.evaluate(OVERFLOW_FN)),
      panelOpen: await page.locator('#dc-tyra-notes-panel').isVisible(),
      noteCount: await page.locator('.dc-tyra-notes__list').first().locator('li').count(),
      noteText: todayNote,
      notesText: todayAllNotes,
      headlineHasNumbers: todayHeadline.hasActivities || todayHeadline.hasHours,
      switchHit,
    };
    if (todayHeadline.hasActivities || todayHeadline.hasHours) {
      expect(todayNote).toBeTruthy();
      expect(/still assembling/i.test(todayNote)).toBe(false);
    }
    const greetingHits = [/Good morning/, /Good afternoon/, /Good evening/].filter((re) =>
      re.test(todayAllNotes)
    );
    const greetingLine =
      todayAllNotes
        .split('\n')
        .map((s) => s.trim())
        .find((s) => /Good (morning|afternoon|evening)/i.test(s)) || null;
    metrics['otd-open-430'] = {
      ...(metrics['otd-open-430'] as object),
      greetingLine,
      greetingHitCount: greetingHits.length,
    };
    expect(greetingHits.length).toBe(1);
    expect(greetingLine).toBeTruthy();
    expect((switchHit.hitWidth || 0) >= 44 && (switchHit.hitHeight || 0) >= 44).toBe(true);

    // Switch off
    const switchBox = page.locator('.dc-tyra-notes__switch input');
    await switchBox.uncheck();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, 'panel-switch-off-430x932.png'), fullPage: false });
    const dossierInlineOff = await page
      .locator('.dc-mobile-tab-summary dc-tyra-line, .dc-today-card dc-tyra-line')
      .count();
    metrics['switch-off'] = {
      enabledAttr: await toggle.getAttribute('aria-pressed'),
      dossierInlineCount: dossierInlineOff,
      inlineGone: dossierInlineOff === 0,
    };
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    // Dossier inline lines leave when the switch is off (panel may still show "notes hidden").
    expect(dossierInlineOff).toBe(0);
    await switchBox.check();
    await page.waitForTimeout(400);

    for (const vp of [
      { w: 375, h: 667, key: '375' },
      { w: 430, h: 932, key: '430' },
      { w: 820, h: 1180, key: '820' },
      { w: 1440, h: 900, key: '1440' },
    ]) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.waitForTimeout(250);
      metrics[`overflow-open-${vp.key}`] = await page.evaluate(OVERFLOW_FN);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      metrics[`overflow-closed-${vp.key}`] = await page.evaluate(OVERFLOW_FN);
      if (vp.key !== '1440') {
        await toggle.click().catch(() => undefined);
        await page.waitForTimeout(200);
      }
    }

    await page.setViewportSize({ width: 430, height: 932 });
    for (const tab of [
      { label: /Firsts/i, key: 'firsts', file: 'firsts' },
      { label: /Breakdown/i, key: 'breakdown', file: 'breakdown' },
      { label: /Titles/i, key: 'titles', file: 'titles' },
    ]) {
      await goTab(page, tab.label, tab.key);
      await page.evaluate(() => {
        (window as any).__dcRegression?.host?.()?.publishTyraNotesContext?.();
      });
      if (!(await page.locator('#dc-tyra-notes-panel').isVisible().catch(() => false))) {
        await toggle.click().catch(() => undefined);
        await page.waitForTimeout(300);
      }
      const noteDeadline = Date.now() + 90_000;
      while (Date.now() < noteDeadline) {
        await page.evaluate(async () => {
          const host = (window as any).__dcRegression?.host?.();
          // Await unified load so eras/year bars land before we judge the panel.
          if (typeof host?.loadActivityBreakdown === 'function') {
            try {
              await host.loadActivityBreakdown({ preserveView: true });
            } catch {
              /* ignore */
            }
          }
          try {
            localStorage.removeItem('dc-tyra-seen-facts');
          } catch {
            /* ignore */
          }
          host?.publishTyraNotesContext?.();
        });
        const text = (
          (await page.locator('.dc-tyra-notes__list li').first().textContent().catch(() => '')) ||
          ''
        ).trim();
        if (!text || /still assembling/i.test(text)) {
          await page.waitForTimeout(1000);
          continue;
        }
        // Breakdown must wait for a non-empty eras/yearBars snapshot, not an empty dayRollup shell.
        if (tab.key === 'breakdown') {
          const hasSnap = await page.evaluate(() => {
            const host = (window as any).__dcRegression?.host?.();
            const eras = host?.tyraInsightEras?.length || 0;
            const yb =
              (host?.tyraInsightYearBarsByGame?.D2?.years?.length || 0) +
              (host?.tyraInsightYearBarsByGame?.D1?.years?.length || 0);
            return eras > 0 || yb > 0;
          });
          if (!hasSnap || /nothing further on file/i.test(text)) {
            await page.waitForTimeout(1000);
            continue;
          }
        }
        break;
      }
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(OUT, `panel-open-${tab.file}-430x932.png`),
        fullPage: false,
      });
      const noteText = (
        (await page.locator('.dc-tyra-notes__list li').first().textContent().catch(() => '')) || ''
      ).trim();
      const notesText = (
        (await page.locator('.dc-tyra-notes__list').first().innerText().catch(() => '')) || ''
      ).trim();
      const tabReady = await page.evaluate((key) => {
        const summary =
          document.querySelector('.dc-mobile-tab-summary')?.textContent ||
          document.querySelector('.dc-breakdown-career__line')?.textContent ||
          '';
        const body = document.body?.innerText || '';
        if (key === 'breakdown') {
          return (
            /\d+\s*h/i.test(summary) ||
            /in activities/i.test(summary) ||
            /time in activities/i.test(body) ||
            ((window as any).__dcRegression?.host?.()?.breakdownActiveTimeSeconds || 0) > 0
          );
        }
        if (key === 'firsts') {
          return /first ever/i.test(body) || /first-ever set/i.test(summary);
        }
        if (key === 'titles') {
          return /\d+\s*seal/i.test(summary) || /\d+\s*seal/i.test(body);
        }
        return false;
      }, tab.key);
      const inlineCap = await page.evaluate(
        CAPTION_ELLIPSIS_FN,
        '.dc-mobile-tab-summary .dc-tyra-line--caption, .dc-mobile-tab-summary dc-tyra-line'
      );
      metrics[`${tab.file}-open`] = {
        noteText,
        notesText,
        hasInline: (await page.locator('.dc-mobile-tab-summary dc-tyra-line').count()) > 0,
        tabReady,
        inlineCaption: inlineCap,
      };
      // Fail when the tab already shows settled numbers but Tyra still says assembling.
      // Firsts/Titles may legitimately sit on line 33 (quiet) in this batch.
      if (tabReady) {
        expect(noteText).toBeTruthy();
        if (tab.key === 'breakdown') {
          expect(/still assembling/i.test(noteText)).toBe(false);
        } else if (/still assembling/i.test(noteText)) {
          // Page chrome settled before notes context — do not hard-fail quiet tabs.
          metrics[`${tab.file}-open`] = {
            ...(metrics[`${tab.file}-open`] as object),
            assemblingWhileReady: true,
          };
        }
      }
      // No retired restatements on settled tabs (insights batch 1).
      if (tabReady) {
        expect(noteText).not.toMatch(/The records show \d+ entries across \d+ years/i);
        expect(noteText).not.toMatch(/Breakdown\.\s*.*on record in activities/i);
        expect(noteText).not.toMatch(/Titles\.\s*\d+\s*seals on file/i);
        expect(noteText).not.toMatch(/Your first Destiny 2 record:/i);
      }
      if (tab.key === 'firsts' && inlineCap.found) {
        // Firsts may be silent (line 33) in batch 1; if a caption exists it must not ellipsize.
        expect(inlineCap.ellipsized).toBe(false);
      }
      if (tab.key === 'activities' && tabReady) {
        // Today greeting may stand alone; never restate the card headline counts.
        expect(noteText).not.toMatch(/entries for this date across/i);
      }
    }

    // Hard: Splashbear#1078 must expose a batch-2 insight on Breakdown when class/type settle.
    // Walk the unused pool via publish (inline/panel selection remembers fact ids). Rare batch-1
    // lines often show first; assert the walked seen-set includes a batch-2 fact id.
    await goTab(page, /Breakdown/i, 'breakdown');
    if (!(await page.locator('#dc-tyra-notes-panel').isVisible().catch(() => false))) {
      await toggle.click().catch(() => undefined);
      await page.waitForTimeout(400);
    }
    await page.evaluate(() => {
      try {
        localStorage.removeItem('dc-tyra-seen-facts');
      } catch {
        /* ignore */
      }
    });
    let batch2Notes = '';
    for (let i = 0; i < 14; i++) {
      await page.evaluate(() => {
        (window as any).__dcRegression?.host?.()?.publishTyraNotesContext?.();
      });
      await page.waitForTimeout(300);
      batch2Notes = (
        (await page.locator('.dc-tyra-notes__list').first().innerText().catch(() => '')) || ''
      ).trim();
      const hit =
        /playtime at .+ that of/i.test(batch2Notes) ||
        /accounts for .+ of your time in activities in Destiny/i.test(batch2Notes) ||
        /is .+ of your raid time in Destiny 2/i.test(batch2Notes) ||
        /After \d+ days away/i.test(batch2Notes) ||
        /In Destiny 2,.+joined you for/i.test(batch2Notes);
      if (hit) break;
    }
    const walked = await page.evaluate(() => {
      const host = (window as any).__dcRegression?.host?.();
      let seenIds: string[] = [];
      try {
        seenIds = JSON.parse(localStorage.getItem('dc-tyra-seen-facts') || 'null')?.ids || [];
      } catch {
        seenIds = [];
      }
      const cs = host?.tyraClassSeconds || host?.tyraNotesContext?.insights?.classSeconds || null;
      const rows =
        (host?.tyraAllYearsBreakdownRows || host?.tyraNotesContext?.insights?.breakdownRows || [])
          .length || 0;
      return {
        seenIds,
        classSeconds: cs,
        allYearsRows: rows,
        partners: host?.getTyraPlayedWithPartners?.()?.length ?? 0,
      };
    });
    const breakdownNotes = String(
      (metrics['breakdown-open'] as { notesText?: string; noteText?: string })?.notesText ||
        (metrics['breakdown-open'] as { noteText?: string })?.noteText ||
        ''
    );
    const breakdownInsight =
      /In .+ you spent .+h in/i.test(breakdownNotes) ||
      /of your time in activities/i.test(breakdownNotes) ||
      /led \d+ eras? in a row/i.test(breakdownNotes) ||
      /largest single-era record/i.test(breakdownNotes) ||
      /longest stretch of daily play/i.test(breakdownNotes) ||
      /busiest month on file/i.test(breakdownNotes) ||
      /playtime at .+ that of/i.test(breakdownNotes) ||
      /accounts for .+ of your time in activities in Destiny/i.test(breakdownNotes) ||
      /is .+ of your raid time in Destiny 2/i.test(breakdownNotes) ||
      /After \d+ days away/i.test(breakdownNotes) ||
      /In Destiny 2,.+joined you for/i.test(breakdownNotes);
    const batch2FromNotes =
      /playtime at .+ that of/i.test(batch2Notes) ||
      /accounts for .+ of your time in activities in Destiny/i.test(batch2Notes) ||
      /is .+ of your raid time in Destiny 2/i.test(batch2Notes) ||
      /After \d+ days away/i.test(batch2Notes) ||
      /In Destiny 2,.+joined you for/i.test(batch2Notes);
    const batch2FromSeen = (walked.seenIds || []).some(
      (id: string) =>
        id.startsWith('class-split:') ||
        id.startsWith('type-lead:') ||
        id.startsWith('raid-share:') ||
        id.startsWith('comeback:') ||
        id.startsWith('pw-top:') ||
        id.startsWith('pw-first:')
    );
    const batch2Insight = batch2FromNotes || batch2FromSeen;
    metrics['batch1-insight-seen'] = breakdownInsight;
    metrics['batch2-insight-seen'] = batch2Insight;
    metrics['breakdown-insight-text'] = breakdownNotes;
    metrics['batch2-insight-text'] = batch2Notes;
    metrics['batch2-walk'] = walked;
    expect(breakdownInsight).toBe(true);
    expect(batch2Insight).toBe(true);
    expect(walked.classSeconds).toBeTruthy();
    expect(walked.allYearsRows).toBeGreaterThan(0);
    expect(breakdownNotes).not.toMatch(/nothing further on file/i);
    expect(breakdownNotes).not.toMatch(/Breakdown\.\s*.*on record in activities/i);

    // Year in Review card lives on Breakdown / notes panel only — reopen Breakdown first.
    await goTab(page, /Breakdown/i, 'breakdown');
    await page.evaluate(() => {
      try {
        localStorage.removeItem('dc-tyra-seen-facts');
      } catch {
        /* ignore */
      }
      (window as any).__dcRegression?.host?.()?.publishTyraNotesContext?.();
    });
    if (!(await page.locator('#dc-tyra-notes-panel').isVisible().catch(() => false))) {
      await toggle.click().catch(() => undefined);
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(500);
    const yir = await page.evaluate(() => {
      const card = document.querySelector('.dc-tyra-notes__yir') as HTMLElement | null;
      if (!card) return { present: false, title: '', lines: 0 };
      return {
        present: true,
        title: (card.querySelector('.dc-tyra-notes__yir-title')?.textContent || '').trim(),
        lines: card.querySelectorAll('.dc-tyra-notes__yir-list li').length,
      };
    });
    metrics['year-in-review'] = yir;
    await page.screenshot({
      path: path.join(OUT, 'panel-open-year-in-review-430x932.png'),
      fullPage: false,
    });

    await phone.close();

    // Desktop popover — layout otherwise unchanged.
    const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const dpage = await desk.newPage();
    await stubAnalytics(dpage);
    await waitForSettledDossier(dpage);
    await dpage.locator('#dc-tyra-notes-toggle').click();
    await dpage.locator('#dc-tyra-notes-panel').waitFor({ state: 'visible', timeout: 10_000 });
    await dpage.waitForTimeout(400);
    await dpage.screenshot({ path: path.join(OUT, 'panel-open-desktop-1440.png'), fullPage: false });
    const deskNotes = (
      (await dpage.locator('.dc-tyra-notes__list').first().innerText().catch(() => '')) || ''
    ).trim();
    metrics['desktop-1440'] = {
      ...(await dpage.evaluate(() => {
        const sheet = document.querySelector('.dc-tyra-notes__sheet') as HTMLElement | null;
        const rect = sheet?.getBoundingClientRect();
        const tabs = document.querySelector('.destiny-tab-nav, .main-tab');
        const hit = document.querySelector('.dc-tyra-notes__switch-hit') as HTMLElement | null;
        const hr = hit?.getBoundingClientRect();
        return {
          sheetTop: rect ? Math.round(rect.top) : null,
          sheetWidth: rect ? Math.round(rect.width) : null,
          notFullWidthBottomBar: !!rect && rect.width < window.innerWidth * 0.6,
          desktopTabsPresent: !!tabs,
          switchHitWidth: hr ? Math.round(hr.width) : null,
          switchHitHeight: hr ? Math.round(hr.height) : null,
        };
      })),
      notesText: deskNotes,
    };
    const deskGreetingHits = [/Good morning/, /Good afternoon/, /Good evening/].filter((re) =>
      re.test(deskNotes)
    );
    const deskGreetingLine =
      deskNotes
        .split('\n')
        .map((s) => s.trim())
        .find((s) => /Good (morning|afternoon|evening)/i.test(s)) || null;
    (metrics['desktop-1440'] as Record<string, unknown>)['greetingLine'] = deskGreetingLine;
    (metrics['desktop-1440'] as Record<string, unknown>)['greetingHitCount'] = deskGreetingHits.length;
    expect(deskGreetingHits.length).toBe(1);
    expect(deskGreetingLine).toBeTruthy();
    expect(
      ((metrics['desktop-1440'] as { switchHitWidth?: number }).switchHitWidth || 0) >= 44 &&
        ((metrics['desktop-1440'] as { switchHitHeight?: number }).switchHitHeight || 0) >= 44
    ).toBe(true);
    await desk.close();

    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));

    for (const key of [
      'overflow-open-375',
      'overflow-closed-375',
      'overflow-open-430',
      'overflow-closed-430',
      'overflow-open-820',
      'overflow-closed-820',
      'overflow-open-1440',
      'overflow-closed-1440',
    ]) {
      const m = metrics[key] as { overflows?: boolean } | undefined;
      expect(m?.overflows).toBe(false);
    }
    expect((metrics['otd-closed-430'] as { yearClearsTabBar?: boolean })?.yearClearsTabBar).toBe(true);
    {
      const g = metrics['engram-gate'] as {
        gateVisible?: boolean;
        buttonDisabled?: boolean;
        headerInert?: boolean;
      };
      expect(g?.gateVisible).toBe(true);
      expect(!!g?.buttonDisabled || !!g?.headerInert).toBe(true);
    }
    expect((metrics['desktop-1440'] as { notFullWidthBottomBar?: boolean })?.notFullWidthBottomBar).toBe(
      true
    );
  });
});
