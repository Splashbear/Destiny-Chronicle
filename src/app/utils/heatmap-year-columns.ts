/**
 * Year-mode heatmap columns tagged by game.
 * D1 and D2 hours for the same calendar year stay separate — never merge or hard-code D2.
 */

export type HeatmapYearGame = 'D1' | 'D2';

export interface HeatmapYearActivityRow {
  period?: string;
  game?: string | null;
  values?: { timePlayedSeconds?: { basic?: { value?: number } } };
}

export interface HeatmapYearColumnLean {
  name: string;
  game: HeatmapYearGame;
  totalTime: number;
  daysPlayed: number;
  totalActivities: number;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function activitySeconds(activity: HeatmapYearActivityRow): number {
  return Number(activity.values?.timePlayedSeconds?.basic?.value) || 0;
}

function buildDayMap(
  activities: HeatmapYearActivityRow[]
): Map<string, { count: number; seconds: number }> {
  const map = new Map<string, { count: number; seconds: number }>();
  for (const activity of activities) {
    if (!activity.period) continue;
    const date = new Date(activity.period);
    if (Number.isNaN(date.getTime())) continue;
    const key = dayKey(date);
    const seconds = activitySeconds(activity);
    const existing = map.get(key) || { count: 0, seconds: 0 };
    map.set(key, { count: existing.count + 1, seconds: existing.seconds + seconds });
  }
  return map;
}

function summarizeYear(
  year: number,
  game: HeatmapYearGame,
  activityMap: Map<string, { count: number; seconds: number }>
): HeatmapYearColumnLean | null {
  const start = new Date(year, 0, 1);
  const end = new Date(year, 11, 31);
  let totalTime = 0;
  let totalActivities = 0;
  let daysPlayed = 0;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const data = activityMap.get(dayKey(d));
    if (!data || data.count <= 0) continue;
    daysPlayed += 1;
    totalActivities += data.count;
    totalTime += data.seconds;
  }
  if (totalActivities <= 0) return null;
  return {
    name: String(year),
    game,
    totalTime,
    daysPlayed,
    totalActivities,
  };
}

/**
 * Build lean year columns for Tyra / heatmap seasonColumnsChange.
 * Emits one column per (year, game) that has activity — never tags D1 hours as D2.
 */
export function buildHeatmapYearColumnsLean(
  years: number[],
  activities: HeatmapYearActivityRow[],
  yearFilter: number | null = null
): HeatmapYearColumnLean[] {
  const filteredYears = years.filter(year => yearFilter == null || year === yearFilter);
  const byGame: Record<HeatmapYearGame, HeatmapYearActivityRow[]> = { D1: [], D2: [] };
  for (const activity of activities) {
    if (activity.game === 'D1' || activity.game === 'D2') {
      byGame[activity.game].push(activity);
    }
  }
  const maps: Record<HeatmapYearGame, Map<string, { count: number; seconds: number }>> = {
    D1: buildDayMap(byGame.D1),
    D2: buildDayMap(byGame.D2),
  };
  const columns: HeatmapYearColumnLean[] = [];
  for (const year of filteredYears) {
    for (const game of ['D1', 'D2'] as const) {
      const col = summarizeYear(year, game, maps[game]);
      if (col) columns.push(col);
    }
  }
  return columns;
}
