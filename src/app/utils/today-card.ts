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
  typeGroups?: Array<{ name?: string; type?: string; activities?: any[] }>;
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

function typeLooksLikeRaid(typeLabel: string): boolean {
  return /raid/i.test(typeLabel);
}

/**
 * Prefer a raid, then a first/flawless already in that day’s list, else newest activity.
 * Thumbnail comes from the caller via resolveThumb.
 */
export function pickTodayFeaturedMoment(
  groups: GameGroup[] | null | undefined,
  opts: {
    getActivityName: (activity: any, isD1: boolean) => string;
    getActivityType: (activity: any, isD1: boolean) => string;
    formatTime: (period: string) => string;
    resolveThumb: (activity: any, isD1: boolean) => string | null;
    /** True when this PGCR is a first clear or flawless already known for the day. */
    isFirstOrFlawless?: (activity: any, isD1: boolean) => boolean;
    playerName?: string;
  }
): TodayFeaturedMoment | null {
  const ranked: Array<{
    score: number;
    activity: any;
    year: number | string;
    isD1: boolean;
    typeLabel: string;
    kindBoost: 'FIRST' | 'FLAWLESS' | null;
  }> = [];
  for (const game of groups || []) {
    const isD1 = game.game === 'D1';
    for (const yg of game.yearGroups || []) {
      for (const tg of yg.typeGroups || []) {
        const groupType = String(tg.type || '');
        for (const activity of tg.activities || []) {
          const resolvedType = String(opts.getActivityType(activity, isD1) || groupType || '').trim();
          const typeLabel = resolvedType || String(tg.name || 'Activity');
          const firstOrFlawless = !!opts.isFirstOrFlawless?.(activity, isD1);
          let kindBoost: 'FIRST' | 'FLAWLESS' | null = null;
          if (firstOrFlawless) {
            const flag =
              activity?.isFlawless ||
              activity?.firstFlawless ||
              activity?.isSoloFlawless ||
              /flawless/i.test(String(activity?.type || ''));
            kindBoost = flag ? 'FLAWLESS' : 'FIRST';
          }
          // Raid > first/flawless > dungeon/nightfall/trials > other
          let score = 1;
          if (typeLooksLikeRaid(typeLabel) || typeLooksLikeRaid(groupType)) score = 4;
          else if (firstOrFlawless) score = 3;
          else if (/dungeon|nightfall|trial/i.test(typeLabel) || /dungeon|nightfall|trial/i.test(groupType)) {
            score = 2;
          }
          ranked.push({ score, activity, year: yg.year, isD1, typeLabel, kindBoost });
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
  const kind = typeLooksLikeRaid(best.typeLabel)
    ? 'RAID'
    : best.kindBoost || (best.typeLabel || 'ACTIVITY').toUpperCase();
  const when = best.activity?.period ? opts.formatTime(best.activity.period) : '';
  const who = (opts.playerName || '').trim();
  const detail = [when, who].filter(Boolean).join(' · ') || best.typeLabel || '';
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

/**
 * `5,993h · 21,275 games · 148 seals` — use — while still loading.
 * Never flashes `0 games` while stats are pending.
 */
export function buildCareerCompactLine(input: {
  hoursLabel: string;
  gamesLabel: string;
  sealsLabel: string;
  /** True while account/history stats are still loading. */
  statsPending?: boolean;
}): string {
  const hours = compactCareerHoursLabel(input.hoursLabel);
  let games = String(input.gamesLabel || '—').trim() || '—';
  let seals = String(input.sealsLabel || '—').trim() || '—';
  // Mid-load: never flash "0 games" — show — until stats settle.
  if (input.statsPending) {
    games = '—';
    if (hours === '—') seals = seals === '0' ? '—' : seals;
  } else if (games === '0' && hours === '—') {
    games = '—';
  }
  if (hours === '—' && games === '—' && (seals === '—' || seals === '0') && input.statsPending) {
    return '—';
  }
  if (hours === '—' && games === '—' && seals === '—') return '—';
  return `${hours} · ${games} games · ${seals} seals`;
}
