/**
 * Lean Year in Review card for Tyra’s notes panel (not a nav tab).
 * Reuses batch-1 / batch-2 selectors — no second facts engine.
 */
import type { TyraInsightLine, TyraInsightSources } from './tyra-insights';
import {
  selectBusiestMonthInsight,
  selectComebackInsight,
  selectEraLeadStreakInsight,
  selectLargestEraRecordInsight,
  selectModeMixShiftInsight,
  selectMostPlayedTypeInsight,
  selectThenVsNowEraInsight,
} from './tyra-insights';

/** Last complete calendar year as of the batch-2 brief. */
export const TYRA_YEAR_IN_REVIEW_YEAR = 2025;

export interface TyraYearInReviewCard {
  year: number;
  lines: TyraInsightLine[];
}

/**
 * Assemble 4–6 eligible lines for the Year in Review card.
 * Omits fireteammate lines (no year buckets on Played With yet).
 */
export function assembleYearInReviewCard(
  sources: TyraInsightSources | null | undefined,
  year: number = TYRA_YEAR_IN_REVIEW_YEAR
): TyraYearInReviewCard | null {
  if (!sources || sources.pending) return null;
  const candidates: TyraInsightLine[] = [];
  const push = (line: TyraInsightLine | null) => {
    if (!line) return;
    // Prefer facts that mention the review year when the text carries it.
    if (String(year) && line.text.includes(String(year))) {
      candidates.unshift(line);
    } else {
      candidates.push(line);
    }
  };

  const busy = selectBusiestMonthInsight(sources.dayRollup);
  if (busy?.factId.includes(`${year}-`) || busy?.text.includes(String(year))) {
    push(busy);
  }

  push(selectModeMixShiftInsight(sources.yearBarsByGame));
  push(selectThenVsNowEraInsight(sources.eras));
  push(selectMostPlayedTypeInsight(sources.breakdownRows));
  push(selectEraLeadStreakInsight(sources.eras));
  push(selectComebackInsight(sources.dayRollup, sources.historyComplete !== false));
  push(selectLargestEraRecordInsight(sources.eras));

  // Dedupe by factId, keep order, cap at 6.
  const seen = new Set<string>();
  const lines: TyraInsightLine[] = [];
  for (const line of candidates) {
    if (seen.has(line.factId)) continue;
    seen.add(line.factId);
    lines.push(line);
    if (lines.length >= 6) break;
  }
  if (!lines.length) return null;
  return { year, lines };
}
