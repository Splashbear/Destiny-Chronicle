/**
 * Resolve a Tyra insight tap into a tab change + optional DOM focus target.
 * Pure helper so unit tests do not need the full player-search host.
 */
import type { TyraInsightTap } from './tyra-insights';

export type TyraInsightTapTab =
  | 'activities'
  | 'firsts'
  | 'breakdown'
  | 'heatmap'
  | 'titles'
  | 'playedWith'
  | 'accomplishments';

export interface TyraInsightTapPlan {
  tab: TyraInsightTapTab;
  /** CSS selector for best-effort scroll/focus after the tab paints. */
  focusSelector: string | null;
  /** Human-readable target for tests / logging (no membership ids). */
  targetLabel: string;
}

export function planTyraInsightTap(tap: TyraInsightTap): TyraInsightTapPlan {
  switch (tap.kind) {
    case 'today-year':
      return {
        tab: 'activities',
        focusSelector: `[data-tyra-year="${tap.year}"]`,
        targetLabel: `today-year:${tap.year}`,
      };
    case 'firsts-activity':
      return {
        tab: 'firsts',
        focusSelector: `[data-tyra-firsts="${cssEscape(tap.name)}"]`,
        targetLabel: `firsts-activity:${tap.game}:${tap.name}`,
      };
    case 'time-story-year':
      return {
        tab: 'breakdown',
        focusSelector: `[data-tyra-time-year="${tap.year}"][data-tyra-game="${tap.game}"]`,
        targetLabel: `time-story-year:${tap.game}:${tap.year}`,
      };
    case 'heatmap-season':
      return {
        tab: 'heatmap',
        focusSelector: `[data-tyra-season="${cssEscape(tap.name)}"][data-tyra-game="${tap.game}"]`,
        targetLabel: `heatmap-season:${tap.game}:${tap.name}`,
      };
    case 'titles-seal':
      return {
        tab: 'titles',
        focusSelector: `[data-tyra-seal="${cssEscape(tap.name)}"]`,
        targetLabel: `titles-seal:${tap.name}`,
      };
    case 'played-with':
      return {
        tab: 'playedWith',
        focusSelector: tap.names[0]
          ? `[data-tyra-partner="${cssEscape(tap.names[0])}"]`
          : null,
        targetLabel: `played-with:${tap.names.join(',')}`,
      };
    case 'accomplishments-medal':
      return {
        tab: 'accomplishments',
        focusSelector: `[data-tyra-medal-subtype="${cssEscape(tap.subtype)}"]`,
        targetLabel: `accomplishments-medal:${tap.mode}:${tap.subtype}:${tap.medalName}`,
      };
  }
}

/** Best-effort focus after the proving tab paints. */
export function focusTyraInsightTarget(selector: string | null | undefined): boolean {
  if (!selector || typeof document === 'undefined') return false;
  try {
    const el = document.querySelector(selector) as HTMLElement | null;
    if (!el) return false;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    if (typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
    }
    return true;
  } catch {
    return false;
  }
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return String(value).replace(/["\\]/g, '\\$&');
}
