import {
  beginDaySwipe,
  beginDaySwipeFromEvent,
  isDaySwipeIgnoredPoint,
  isDaySwipeIgnoredTarget,
  resolveDaySwipe,
} from './mobile-day-swipe';

/** Minimal Element-like stub with closest() (no DOM required in Node util specs). */
function el(className: string, parent: { closest: (sel: string) => unknown } | null = null) {
  const self = {
    className,
    closest(sel: string) {
      const names = sel.split(',').map(s => s.trim().replace(/^\./, ''));
      if (names.some(n => className.split(/\s+/).includes(n))) return self;
      return parent ? parent.closest(sel) : null;
    },
  };
  return self;
}

describe('mobile-day-swipe', () => {
  it('ignores chip-row pans and mostly-vertical gestures', () => {
    const chip = beginDaySwipe(100, 100, true);
    expect(resolveDaySwipe(chip, 180, 105)).toBe(0);

    const vert = beginDaySwipe(100, 100, false);
    expect(resolveDaySwipe(vert, 110, 180)).toBe(0);
  });

  it('returns day direction for horizontal swipes', () => {
    const left = beginDaySwipe(200, 100, false);
    expect(resolveDaySwipe(left, 120, 105)).toBe(1);
    const right = beginDaySwipe(100, 100, false);
    expect(resolveDaySwipe(right, 180, 102)).toBe(-1);
  });

  it('treats bubbled account-chip and today-card year-chip starts as ignored', () => {
    const acct = el('dc-mobile-acct-chips');
    const acctBtn = el('dc-mobile-acct-chip', acct);
    expect(isDaySwipeIgnoredTarget(acctBtn as unknown as EventTarget)).toBe(true);
    const fromAcct = beginDaySwipeFromEvent(100, 100, acctBtn as unknown as EventTarget, false, () => null);
    expect(fromAcct.fromChipRow).toBe(true);
    expect(resolveDaySwipe(fromAcct, 180, 102)).toBe(0);

    const years = el('dc-today-card__chips');
    const yearBtn = el('dc-today-card__chip', years);
    expect(isDaySwipeIgnoredTarget(yearBtn as unknown as EventTarget)).toBe(true);
    const fromYear = beginDaySwipeFromEvent(100, 100, yearBtn as unknown as EventTarget, false, () => null);
    expect(resolveDaySwipe(fromYear, 180, 102)).toBe(0);
  });

  it('ignores day-swipe when elementFromPoint under the finger is a chip', () => {
    const years = el('dc-today-card__chips');
    const yearBtn = el('dc-today-card__chip', years);
    const chrome = el('dc-mobile-sticky-chrome');

    expect(isDaySwipeIgnoredTarget(chrome as unknown as EventTarget)).toBe(false);
    expect(
      isDaySwipeIgnoredPoint(10, 10, () => yearBtn as unknown as Element)
    ).toBe(true);

    const started = beginDaySwipeFromEvent(
      10,
      10,
      chrome as unknown as EventTarget,
      false,
      () => yearBtn as unknown as Element
    );
    expect(started.fromChipRow).toBe(true);
    expect(resolveDaySwipe(started, 80, 12)).toBe(0);
  });
});
