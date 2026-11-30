/** Today-card helpers for mobile Phase 1 (MOBILE_UX_SPEC). */

export interface TodayCardYearChip {
  year: number | string;
  season: string | null;
  game: 'D1' | 'D2';
  line: string;
}

export interface TodayCardSummary {
  activityCount: number;
  yearCount: number;
  durationLabel: string;
}

export interface TodayFeaturedMoment {
  name: string;
  year: number | string;
  game: 'D1' | 'D2';
  kind: string;
  detail: string;
  thumbUrl: string | null;
}

type YearGroup = {
  year: number | string;
  typeGroups?: Array<{ name?: string; activities?: any[] }>;
};

type GameGroup = {
  game?: string;
  yearGroups?: YearGroup[];
};

/** Count activities and distinct years from On This Day groups. */
export function summarizeTodayCard(
  groups: GameGroup[] | null | undefined,
  durationSeconds: number,
  formatDuration: (seconds: number) => string
): TodayCardSummary {
  let activityCount = 0;
  const years = new Set<number | string>();
  for (const game of groups || []) {
    for (const yg of game.yearGroups || []) {
      years.add(yg.year);
      for (const tg of yg.typeGroups || []) {
        activityCount += tg.activities?.length || 0;
      }
    }
  }
  return {
    activityCount,
    yearCount: years.size,
    durationLabel: activityCount > 0 ? formatDuration(durationSeconds || 0) : '—',
  };
}

/**
 * Prefer a raid (then first/flawless-ish type names), else the newest year's first activity.
 * Thumbnail comes from the caller via resolveThumb.
 */
export function pickTodayFeaturedMoment(
  groups: GameGroup[] | null | undefined,
  opts: {
    getActivityName: (activity: any, isD1: boolean) => string;
    getActivityType: (activity: any, isD1: boolean) => string;
    formatTime: (period: string) => string;
    resolveThumb: (activity: any, isD1: boolean) => string | null;
    playerName?: string;
  }
): TodayFeaturedMoment | null {
  const ranked: Array<{
    score: number;
    activity: any;
    year: number | string;
    isD1: boolean;
    typeName: string;
  }> = [];
  for (const game of groups || []) {
    const isD1 = game.game === 'D1';
    for (const yg of game.yearGroups || []) {
      for (const tg of yg.typeGroups || []) {
        const typeName = String(tg.name || '');
        const typeScore = /raid/i.test(typeName)
          ? 3
          : /dungeon|nightfall|trial|flawless|first/i.test(typeName)
            ? 2
            : 1;
        for (const activity of tg.activities || []) {
          ranked.push({ score: typeScore, activity, year: yg.year, isD1, typeName });
        }
      }
    }
  }
  if (!ranked.length) return null;
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return Number(b.year) - Number(a.year);
  });
  const best = ranked[0];
  const name = opts.getActivityName(best.activity, best.isD1) || 'Activity';
  const kind = /raid/i.test(best.typeName)
    ? 'RAID'
    : (opts.getActivityType(best.activity, best.isD1) || best.typeName || 'ACTIVITY').toUpperCase();
  const when = best.activity?.period ? opts.formatTime(best.activity.period) : '';
  const who = (opts.playerName || '').trim();
  const detail = [when, who].filter(Boolean).join(' · ') || best.typeName || '';
  return {
    name,
    year: best.year,
    game: best.isD1 ? 'D1' : 'D2',
    kind,
    detail,
    thumbUrl: opts.resolveThumb(best.activity, best.isD1),
  };
}

/** Compact career hours: "5,993h 18m" / "≥ 100h 00m" → "5,993h" / "≥ 100h". */
export function compactCareerHoursLabel(activeLabel: string): string {
  const raw = String(activeLabel || '').trim();
  if (!raw || raw === '—') return '—';
  const m = raw.match(/^(≥\s*)?([\d,]+)\s*h/i);
  if (!m) return raw;
  return `${m[1] || ''}${m[2]}h`;
}

/** `5,993h · 21,275 games · 148 seals` — use — while still loading. */
export function buildCareerCompactLine(input: {
  hoursLabel: string;
  gamesLabel: string;
  sealsLabel: string;
}): string {
  const hours = compactCareerHoursLabel(input.hoursLabel);
  const games = String(input.gamesLabel || '—').trim() || '—';
  const seals = String(input.sealsLabel || '—').trim() || '—';
  if (hours === '—' && games === '—' && seals === '—') return '—';
  return `${hours} · ${games} games · ${seals} seals`;
}
