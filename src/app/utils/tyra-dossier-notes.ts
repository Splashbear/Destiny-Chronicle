import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import { tyraPickIndex } from './tyra-hash';
import {
  collectTyraInsights,
  pickTyraInsights,
  type TyraInsightSources,
  type TyraTodayYearSlice,
} from './tyra-insights';
import { loadTyraSeenFactIds, rememberTyraSeenFactIds } from './tyra-seen-facts';
import { isTyraInsightSnapshotReady } from './tyra-insight-snapshot';
import {
  assembleYearInReviewCard,
  type TyraYearInReviewCard,
} from './tyra-year-review';

export type TyraNotesTab =
  | 'activities'
  | 'firsts'
  | 'breakdown'
  | 'titles'
  | 'playedWith'
  | 'heatmap'
  | 'accomplishments'
  | 'other';

export interface TyraDossierNotesContext {
  tab: TyraNotesTab;
  /** Display name without Bungie code, or Guardian. */
  name: string;
  /** Stable account key (game|platform|membershipId…); never sent to analytics. */
  accountKey: string;
  /** YYYY-MM-DD for Today notes; calendar day for other tabs. */
  dateKey: string;
  /** Formatted date label for templates. */
  dateLabel: string;
  /**
   * Career / day browse still settling. Per-tab selectors omit unsettled figures
   * but must not blank a tab that already has its own settled source.
   */
  statsPending: boolean;
  /**
   * Viewer local hour (0–23) for greeting id 5 vs 6.
   * Host sets `new Date().getHours()`; tests inject a fixed hour.
   */
  localHour?: number;
  today?: {
    activityCount: number | null;
    yearCount: number | null;
    oldestYear: number | null;
    durationLabel: string | null;
    featured: string | null;
    emptyDay: boolean;
    firstActivity: string | null;
    firstYear: number | null;
    raidName: string | null;
    raidYear: number | null;
    /** Per-year slices for this-date insights (idea 3). */
    yearSlices?: TyraTodayYearSlice[] | null;
  };
  firsts?: {
    d2Activity: string | null;
    d2Date: string | null;
    d1Activity: string | null;
    d1Date: string | null;
  };
  breakdown?: {
    hoursLabel: string | null;
    /** Settled activity-type count from Breakdown cards (not career games). */
    typesLabel: string | null;
  };
  titles?: {
    owned: number | null;
  };
  /** Cached Time Story / day-rollup insight sources (no network). */
  insights?: TyraInsightSources | null;
  /** Year in Review card for the open notes panel (not inline). */
  yearInReview?: TyraYearInReviewCard | null;
}

export interface TyraNoteLine {
  id: number;
  text: string;
  /** Optional insight fact id for seen-tracking. */
  factId?: string;
  /** Optional tap target for the proving UI. */
  tap?: import('./tyra-insights').TyraInsightTap | null;
}

const ASSEMBLING = 32;
const NO_VIEW = 33;

/**
 * 1–3 panel notes for the current tab. Omits figures while pending / missing / zero flash.
 * Deterministic for the same context + calendar day.
 * Pending is per source — never assembling-only solely because career statsPending is true
 * when the tab already has settled figures.
 */
export function selectTyraPanelNotes(ctx: TyraDossierNotesContext | null | undefined): TyraNoteLine[] {
  if (!ctx) return [filled(NO_VIEW, {})!].filter(Boolean) as TyraNoteLine[];

  switch (ctx.tab) {
    case 'activities':
      return selectTodayPanel(ctx);
    case 'firsts':
      return selectFirstsPanel(ctx);
    case 'breakdown':
      return selectBreakdownPanel(ctx);
    case 'titles':
      return selectTitlesPanel(ctx);
    case 'playedWith':
      return selectInsightOnlyPanel(ctx, 'playedWith', id =>
        [50, 51, 60, 61, 611].includes(id)
      );
    case 'heatmap':
      return selectInsightOnlyPanel(ctx, 'heatmap', id => id === 58);
    case 'accomplishments':
      return selectInsightOnlyPanel(ctx, 'accomplishments', id => id === 62);
    default: {
      const line = filled(NO_VIEW, {});
      return line ? [line] : [];
    }
  }
}

/** Single inline caption for the active tab heading / today card. */
export function selectTyraInlineLine(ctx: TyraDossierNotesContext | null | undefined): TyraNoteLine | null {
  // On Today, prefer the short time-of-day greeting so mobile year clearance holds.
  if (ctx?.tab === 'activities' && ctx.today && !ctx.today.emptyDay) {
    const name = (ctx.name || '').trim() || 'Guardian';
    const greetingId = selectTodayGreetingId(
      ctx.localHour != null ? ctx.localHour : new Date().getHours()
    );
    const greet =
      greetingId === 5
        ? filled(5, { name })
        : greetingId === 36
          ? filled(36, { name, date: ctx.dateLabel })
          : filled(6, { name, date: ctx.dateLabel });
    if (greet) return greet;
  }
  const notes = selectTyraPanelNotes(ctx);
  return notes[0] || null;
}

/**
 * Exactly one Today greeting by local hour.
 * 0–11 → id 5 (morning); 12–16 → id 36 (afternoon); 17–23 → id 6 (evening).
 */
export function selectTodayGreetingId(localHour: number): 5 | 36 | 6 {
  const h = Number.isFinite(localHour) ? Math.floor(localHour) : 12;
  const hour = ((h % 24) + 24) % 24;
  if (hour <= 11) return 5;
  if (hour <= 16) return 36;
  return 6;
}

/**
 * “Tell me something” — walk unused pool rare→uncommon→common.
 * Empty pool → line 33. Never refills with a restatement.
 */
export function selectTellMeSomething(ctx: TyraDossierNotesContext | null | undefined): TyraNoteLine {
  if (!ctx || ctx.statsPending) {
    return filled(ASSEMBLING, {}) || filled(NO_VIEW, {})!;
  }
  const sources = insightSourcesFor(ctx);
  const pool = collectTyraInsights(sources);
  const seen = loadTyraSeenFactIds();
  const picked = pickTyraInsights(pool, {
    seed: seed(ctx, 'tell-me'),
    seenFactIds: seen,
    max: 1,
    preferDateTied: ctx.tab === 'activities',
  });
  if (!picked.length) {
    return filled(NO_VIEW, {})!;
  }
  rememberTyraSeenFactIds(picked.map(p => p.factId));
  return {
    id: picked[0].lineId,
    text: picked[0].text,
    factId: picked[0].factId,
    tap: picked[0].tap || null,
  };
}

function selectTodayPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const t = ctx.today;
  if (!t) {
    return pack([ASSEMBLING], {});
  }
  if (t.emptyDay) {
    return pickFilled(ctx, 'today-empty', [
      () => filled(15, {}),
      () => filled(16, { date: ctx.dateLabel }),
    ]);
  }

  const count = settledCount(t.activityCount);
  const years = settledCount(t.yearCount);
  const oldest = t.oldestYear != null && t.oldestYear > 0 ? t.oldestYear : null;
  const duration = nonEmpty(t.durationLabel);
  const featured = nonEmpty(t.featured);
  const name = (ctx.name || '').trim() || 'Guardian';
  const hasSettledFigure =
    count != null || years != null || !!duration || !!featured || !!oldest;

  if (ctx.statsPending && !hasSettledFigure) {
    return pack([ASSEMBLING], {});
  }

  const greetingId = selectTodayGreetingId(
    ctx.localHour != null ? ctx.localHour : new Date().getHours()
  );
  const greeting =
    greetingId === 5
      ? filled(5, { name })
      : greetingId === 36
        ? filled(36, { name, date: ctx.dateLabel })
        : filled(6, { name, date: ctx.dateLabel });

  // Insights only — retired restatements (1/2/3/4/12/13) stay quiet.
  const sources = insightSourcesFor(ctx);
  const pool = collectTyraInsights(sources).filter(i => i.dateTied || i.lineId === 14);
  const seen = loadTyraSeenFactIds();
  const insights = pickTyraInsights(pool, {
    seed: seed(ctx, 'today'),
    seenFactIds: seen,
    max: 1,
    preferDateTied: true,
  });
  if (insights.length) {
    rememberTyraSeenFactIds(insights.map(i => i.factId));
  }
  const rest: TyraNoteLine[] = insights.map(i => ({
    id: i.lineId,
    text: i.text,
    factId: i.factId,
    tap: i.tap || null,
  }));
  // Greeting + at most one insight (picker max 1). Do not grow Today card height.
  return greeting ? [greeting, ...rest].slice(0, 2) : rest.slice(0, 1);
}

function selectFirstsPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const f = ctx.firsts;
  if (!f) {
    return pack([ASSEMBLING], {});
  }
  const hasFirst =
    (nonEmpty(f.d2Activity) && nonEmpty(f.d2Date)) ||
    (nonEmpty(f.d1Activity) && nonEmpty(f.d1Date));
  if (!hasFirst) {
    return pack([ASSEMBLING], {});
  }
  // Ensure firstEver is present for anniversary / day-one even when the host
  // only filled ctx.firsts (tests and mid-publish paths).
  const firstEver = [];
  if (f.d2Activity && f.d2Date) {
    firstEver.push({ game: 'D2' as const, name: f.d2Activity, date: f.d2Date });
  }
  if (f.d1Activity && f.d1Date) {
    firstEver.push({ game: 'D1' as const, name: f.d1Activity, date: f.d1Date });
  }
  if (firstEver.length) {
    ctx.insights = { ...(ctx.insights || {}), firstEver };
  }
  // Firsts insights only — never restate 17/18.
  return selectInsightOnlyPanel(ctx, 'firsts', id =>
    [49, 55, 551, 56].includes(id)
  );
}

function selectBreakdownPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const b = ctx.breakdown;
  if (!b) {
    return pack([ASSEMBLING], {});
  }
  const hours = nonEmpty(b.hoursLabel);
  if (!hours) {
    return pack([ASSEMBLING], {});
  }
  if (/^0+h/.test(hours)) {
    return pack([ASSEMBLING], {});
  }
  // Never restate headline hours (19/35). Offer an insight when eligible.
  const sources = insightSourcesFor(ctx);
  const snapshotReady = isTyraInsightSnapshotReady({
    eras: sources.eras,
    yearBarsByGame: sources.yearBarsByGame,
    dayRollup: sources.dayRollup,
  });
  if (sources.pending) {
    return pack([ASSEMBLING], {});
  }
  // Class / type / fireteam lines may speak before the full Time Story snapshot
  // is ready; stay on assembling only when nothing eligible is available yet.
  const pool = collectTyraInsights(sources).filter(i => !i.dateTied);
  if (!pool.length && !snapshotReady) {
    return pack([ASSEMBLING], {});
  }
  const seen = loadTyraSeenFactIds();
  const insights = pickTyraInsights(pool, {
    seed: seed(ctx, 'breakdown'),
    seenFactIds: seen,
    max: 1,
  });
  if (!insights.length) {
    return pack([NO_VIEW], {});
  }
  rememberTyraSeenFactIds(insights.map(i => i.factId));
  return insights.map(i => ({
    id: i.lineId,
    text: i.text,
    factId: i.factId,
    tap: i.tap || null,
  }));
}

function selectTitlesPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const owned = ctx.titles?.owned;
  if (owned == null || !Number.isFinite(owned) || owned < 0) {
    return pack([ASSEMBLING], {});
  }
  if (ctx.statsPending && owned === 0) {
    return pack([ASSEMBLING], {});
  }
  // Closest unearned seal (percent only) — never restate owned count (20), no earn dates.
  return selectInsightOnlyPanel(ctx, 'titles', id => id === 59);
}

function selectInsightOnlyPanel(
  ctx: TyraDossierNotesContext,
  seedKey: string,
  allowLineId: (lineId: number) => boolean
): TyraNoteLine[] {
  const sources = insightSourcesFor(ctx);
  if (sources.pending && seedKey !== 'playedWith' && seedKey !== 'accomplishments') {
    // Played With / medals stay silent when empty rather than assembling forever.
  }
  const pool = collectTyraInsights(sources).filter(i => allowLineId(i.lineId));
  if (!pool.length) {
    return pack([NO_VIEW], {});
  }
  const seen = loadTyraSeenFactIds();
  const insights = pickTyraInsights(pool, {
    seed: seed(ctx, seedKey),
    seenFactIds: seen,
    max: 1,
    preferDateTied: ctx.tab === 'activities',
  });
  if (!insights.length) {
    return pack([NO_VIEW], {});
  }
  rememberTyraSeenFactIds(insights.map(i => i.factId));
  return insights.map(i => ({
    id: i.lineId,
    text: i.text,
    factId: i.factId,
    tap: i.tap || null,
  }));
}

function insightSourcesFor(ctx: TyraDossierNotesContext): TyraInsightSources {
  const base = ctx.insights || {};
  const todayYears = ctx.today?.yearSlices || base.todayYears || null;
  const hasSnapshot = isTyraInsightSnapshotReady({
    eras: base.eras,
    yearBarsByGame: base.yearBarsByGame,
    dayRollup: base.dayRollup,
    todayYears,
  });
  return {
    // Tab-level statsPending still blocks empty mid-load tabs, but a ready
    // insight snapshot may speak even while career sync continues.
    pending: !!base.pending || (!!ctx.statsPending && !hasSnapshot),
    historyComplete: base.historyComplete,
    eras: base.eras,
    yearBarsByGame: base.yearBarsByGame,
    dayRollup: base.dayRollup,
    todayYears,
    dateLabel: ctx.dateLabel || base.dateLabel || null,
    viewedDateKey: base.viewedDateKey || ctx.dateKey || null,
    classSeconds: base.classSeconds,
    breakdownRows: base.breakdownRows,
    playedWithPartners: base.playedWithPartners,
    firstEver: base.firstEver,
    // P1 lean snapshots — must pass through or panel/inline/Tell-me stay silent.
    firstsLean: base.firstsLean,
    seasonColumns: base.seasonColumns,
    titlesLean: base.titlesLean,
    medalsLean: base.medalsLean,
  };
}

/** Year in Review card for the open panel (Breakdown preferred; Today allowed). */
export function selectYearInReviewForPanel(
  ctx: TyraDossierNotesContext | null | undefined
): TyraYearInReviewCard | null {
  if (!ctx || ctx.statsPending) return null;
  // Prefer Breakdown so Today stays greeting-first; still allow Today when settled.
  if (ctx.tab !== 'breakdown' && ctx.tab !== 'activities') return null;
  return assembleYearInReviewCard(insightSourcesFor(ctx));
}

function pickFilled(
  ctx: TyraDossierNotesContext,
  slot: string,
  builders: Array<() => TyraNoteLine | null>
): TyraNoteLine[] {
  const ready = builders.map(b => b()).filter((x): x is TyraNoteLine => !!x);
  if (!ready.length) return [];
  const idx = tyraPickIndex(seed(ctx, slot), ready.length);
  return [ready[idx]];
}

function pack(
  ids: number[],
  vars: Record<string, string | number | undefined | null>
): TyraNoteLine[] {
  return ids.map(id => filled(id, vars)).filter((x): x is TyraNoteLine => !!x);
}

function seed(ctx: TyraDossierNotesContext, slot: string): string {
  return `${ctx.dateKey}|${ctx.accountKey}|${ctx.tab}|${slot}`;
}

function settledCount(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n < 0) return null;
  return n;
}

function nonEmpty(v: string | null | undefined): string | null {
  const s = String(v || '').trim();
  return s ? s : null;
}

function filled(
  id: number,
  vars: Record<string, string | number | undefined | null>
): TyraNoteLine | null {
  const def = tyraLineById(id);
  if (!def) return null;
  const text = fillTyraTemplate(def.template, vars);
  if (/\{[a-zA-Z0-9_]+\}/.test(text)) return null;
  return { id, text };
}
