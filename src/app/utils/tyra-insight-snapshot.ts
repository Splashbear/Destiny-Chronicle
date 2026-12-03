import type { TimeStoryEraItem } from './time-story-eras';
import type { TimeStoryYearBar } from './time-story-by-year';
import type { TyraDayRollup } from './tyra-day-rollup';
import type { TyraTodayYearSlice } from './tyra-insights';

/**
 * True when the cached Time Story insight snapshot has real data.
 * An empty `{ D1, D2 }` dayRollup shell is NOT ready.
 */
export function isTyraInsightSnapshotReady(parts: {
  eras?: TimeStoryEraItem[] | null;
  yearBarsByGame?: Partial<Record<'D1' | 'D2', { years?: TimeStoryYearBar[] | null }>> | null;
  dayRollup?: TyraDayRollup | null;
  todayYears?: TyraTodayYearSlice[] | null;
}): boolean {
  if (parts.eras && parts.eras.length > 0) return true;
  const d1Years = parts.yearBarsByGame?.D1?.years?.length || 0;
  const d2Years = parts.yearBarsByGame?.D2?.years?.length || 0;
  if (d1Years > 0 || d2Years > 0) return true;
  if (parts.todayYears && parts.todayYears.length > 0) return true;
  const rollup = parts.dayRollup;
  if (!rollup) return false;
  for (const game of ['D1', 'D2'] as const) {
    const g = rollup[game];
    if (!g) continue;
    if (g.longestStreak && g.longestStreak.days > 0) return true;
    if (g.busiestMonth && g.busiestMonth.seconds > 0) return true;
    if (g.daySeconds && Object.keys(g.daySeconds).length > 0) return true;
  }
  return false;
}
