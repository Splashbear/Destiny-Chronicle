/** Horizontal day-swipe helper for the mobile date chrome (MOBILE_UX Phase 3). */

export type DaySwipeDirection = -1 | 1 | 0;

export interface DaySwipeState {
  x: number;
  y: number;
  active: boolean;
  /** True when the gesture started inside a horizontal chip scroller. */
  fromChipRow: boolean;
}

/** Horizontal chip rows that must not steal day-swipe. */
export const DAY_SWIPE_IGNORE_SELECTOR =
  '.dc-mobile-acct-chips, .dc-today-card__chips, .dc-tyra-notes, .dc-tyra-notes-panel';

const AXIS_LOCK_PX = 10;
const SWIPE_MIN_PX = 48;

export function isDaySwipeIgnoredTarget(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest(DAY_SWIPE_IGNORE_SELECTOR);
}

/**
 * Ignore day-swipe when the hit-tested element under the finger is a chip row
 * (or Tyra notes). Prefer this over event.target alone — on iOS the target can
 * be a parent while elementFromPoint still reports the chip control.
 */
export function isDaySwipeIgnoredPoint(
  clientX: number,
  clientY: number,
  atPoint: (x: number, y: number) => Element | null = defaultElementFromPoint
): boolean {
  return isDaySwipeIgnoredTarget(atPoint(clientX, clientY));
}

function defaultElementFromPoint(x: number, y: number): Element | null {
  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
    return null;
  }
  try {
    return document.elementFromPoint(x, y);
  } catch {
    return null;
  }
}

export function beginDaySwipe(
  clientX: number,
  clientY: number,
  fromChipRow: boolean
): DaySwipeState {
  return { x: clientX, y: clientY, active: true, fromChipRow };
}

/** Start a swipe from an event; chip-row targets begin with fromChipRow so resolve → 0. */
export function beginDaySwipeFromEvent(
  clientX: number,
  clientY: number,
  target: EventTarget | null,
  forceFromChipRow = false,
  atPoint?: (x: number, y: number) => Element | null
): DaySwipeState {
  return beginDaySwipe(
    clientX,
    clientY,
    forceFromChipRow ||
      isDaySwipeIgnoredTarget(target) ||
      isDaySwipeIgnoredPoint(clientX, clientY, atPoint)
  );
}

/**
 * Resolve a horizontal day nudge from a completed pointer/touch gesture.
 * Returns 0 when the gesture is vertical, too short, or started on a chip row.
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
