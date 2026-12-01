import {
  beginDaySwipe,
  beginDaySwipeFromEvent,
  isDaySwipeIgnoredTarget,
  resolveDaySwipe,
} from './mobile-day-swipe';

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
    const acct = document.createElement('div');
    acct.className = 'dc-mobile-acct-chips';
    const acctBtn = document.createElement('button');
    acct.appendChild(acctBtn);
    expect(isDaySwipeIgnoredTarget(acctBtn)).toBe(true);
    const fromAcct = beginDaySwipeFromEvent(100, 100, acctBtn);
    expect(fromAcct.fromChipRow).toBe(true);
    expect(resolveDaySwipe(fromAcct, 180, 102)).toBe(0);

    const years = document.createElement('div');
    years.className = 'dc-today-card__chips';
    const yearBtn = document.createElement('button');
    years.appendChild(yearBtn);
    expect(isDaySwipeIgnoredTarget(yearBtn)).toBe(true);
    const fromYear = beginDaySwipeFromEvent(100, 100, yearBtn);
    expect(resolveDaySwipe(fromYear, 180, 102)).toBe(0);
  });
});
