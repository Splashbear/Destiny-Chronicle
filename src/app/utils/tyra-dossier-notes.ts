import { fillTyraTemplate, tyraLineById } from '../data/tyra-lines';
import { tyraPickIndex } from './tyra-hash';

export type TyraNotesTab =
  | 'activities'
  | 'firsts'
  | 'breakdown'
  | 'titles'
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
}

export interface TyraNoteLine {
  id: number;
  text: string;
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

function selectTodayPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const t = ctx.today;
  if (!t) {
    return pack(ctx, [ASSEMBLING], {});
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

  // Mid-load with no today figures yet — assembling. Career statsPending alone
  // must not blank a day that already shows activities / duration / featured.
  if (ctx.statsPending && !hasSettledFigure) {
    return pack(ctx, [ASSEMBLING], {});
  }

  const candidates: Array<() => TyraNoteLine | null> = [];
  if (count != null && years != null && oldest != null) {
    candidates.push(() =>
      filled(1, { name, count, years, oldestYear: oldest })
    );
  }
  if (count != null && years != null) {
    candidates.push(() =>
      filled(2, { name, count, date: ctx.dateLabel, years })
    );
  }
  if (count != null && duration) {
    candidates.push(() =>
      filled(3, { date: ctx.dateLabel, count, duration })
    );
  }
  if (count != null && featured) {
    candidates.push(() => filled(4, { count, featured }));
  }
  if (count != null && years != null && duration) {
    candidates.push(() => filled(12, { count, years, duration }));
  }
  if (nonEmpty(t.firstActivity) && t.firstYear) {
    candidates.push(() =>
      filled(13, { firstActivity: t.firstActivity, firstYear: t.firstYear })
    );
  }
  if (nonEmpty(t.raidName) && t.raidYear) {
    candidates.push(() =>
      filled(14, { raidName: t.raidName, raidYear: t.raidYear })
    );
  }

  // Exactly one greeting, always present in the panel (not only when hash picks it).
  const greetingId = selectTodayGreetingId(
    ctx.localHour != null ? ctx.localHour : new Date().getHours()
  );
  const greeting =
    greetingId === 5
      ? filled(5, { name })
      : greetingId === 36
        ? filled(36, { name, date: ctx.dateLabel })
        : filled(6, { name, date: ctx.dateLabel });
  const rest = pickUpTo(ctx, 'today', candidates, 2);
  return greeting ? [greeting, ...rest.filter(n => n.id !== greeting.id)].slice(0, 3) : rest;
}

function selectFirstsPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const f = ctx.firsts;
  if (!f) {
    return pack(ctx, [ASSEMBLING], {});
  }
  const out: TyraNoteLine[] = [];
  if (nonEmpty(f.d2Activity) && nonEmpty(f.d2Date)) {
    const line = filled(17, { activity: f.d2Activity, date: f.d2Date });
    if (line) out.push(line);
  }
  if (nonEmpty(f.d1Activity) && nonEmpty(f.d1Date)) {
    const line = filled(18, { activity: f.d1Activity, date: f.d1Date });
    if (line) out.push(line);
  }
  if (!out.length) {
    // Genuinely still loading firsts — assembling. statsPending alone is not enough
    // once a first-ever row exists (caller must fill activity+date).
    return pack(ctx, [ASSEMBLING], {});
  }
  return out.slice(0, 3);
}

function selectBreakdownPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const b = ctx.breakdown;
  if (!b) {
    return pack(ctx, [ASSEMBLING], {});
  }
  const hours = nonEmpty(b.hoursLabel);
  const types = nonEmpty(b.typesLabel);
  if (!hours) {
    return pack(ctx, [ASSEMBLING], {});
  }
  // Skip bare 0 flashes
  if (/^0+h/.test(hours) || (types && /^0+(\s|$)/.test(types))) {
    return pack(ctx, [ASSEMBLING], {});
  }
  if (types) {
    const withTypes = filled(19, { hours, types });
    if (withTypes) return [withTypes];
  }
  // Hours settled, type cards not ready — same as mobileBreakdownSummaryLine.
  const hoursOnly = filled(35, { hours });
  return hoursOnly ? [hoursOnly] : pack(ctx, [ASSEMBLING], {});
}

function selectTitlesPanel(ctx: TyraDossierNotesContext): TyraNoteLine[] {
  const owned = ctx.titles?.owned;
  if (owned == null || !Number.isFinite(owned) || owned < 0) {
    return pack(ctx, [ASSEMBLING], {});
  }
  if (ctx.statsPending && owned === 0) {
    return pack(ctx, [ASSEMBLING], {});
  }
  const line = filled(20, { owned });
  return line ? [line] : [];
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

function pickUpTo(
  ctx: TyraDossierNotesContext,
  slot: string,
  builders: Array<() => TyraNoteLine | null>,
  max: number
): TyraNoteLine[] {
  const ready = builders.map(b => b()).filter((x): x is TyraNoteLine => !!x);
  if (!ready.length) {
    const assembling = filled(ASSEMBLING, {});
    return assembling ? [assembling] : [];
  }
  // Rotate start index; take up to max unique ids
  const start = tyraPickIndex(seed(ctx, slot), ready.length);
  const out: TyraNoteLine[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < ready.length && out.length < max; i++) {
    const line = ready[(start + i) % ready.length];
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    out.push(line);
  }
  return out;
}

function pack(
  ctx: TyraDossierNotesContext,
  ids: number[],
  vars: Record<string, string | number | undefined | null>
): TyraNoteLine[] {
  void ctx;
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
