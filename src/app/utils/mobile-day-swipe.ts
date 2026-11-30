/** Horizontal day-swipe helper for the mobile date chrome (MOBILE_UX Phase 3). */

export type DaySwipeDirection = -1 | 1 | 0;

export interface DaySwipeState {
  x: number;
  y: number;
  active: boolean;
  /** True when the gesture started inside an account-chip scroller. */
  fromChipRow: boolean;
}

const AXIS_LOCK_PX = 10;
const SWIPE_MIN_PX = 48;

export function beginDaySwipe(
  clientX: number,
  clientY: number,
  fromChipRow: boolean
): DaySwipeState {
  return { x: clientX, y: clientY, active: true, fromChipRow };
}

/**
 * Resolve a horizontal day nudge from a completed pointer/touch gesture.
 * Returns 0 when the gesture is vertical, too short, or started on the chip row.
 */
export function resolveDaySwipe(
  state: DaySwipeState | null | undefined,
  clientX: number,
  clientY: number
): DaySwipeDirection {
  if (!state?.active || state.fromChipRow) return 0;
  const dx = clientX - state.x;
  const dy = clientY - state.y;
  if (Math.abs(dx) < SWIPE_MIN_PX) return 0;
  if (Math.abs(dy) > Math.abs(dx) * 0.75) return 0;
  if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) >= AXIS_LOCK_PX) return 0;
  return dx < 0 ? 1 : -1;
}
