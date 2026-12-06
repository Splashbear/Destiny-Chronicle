import {
  assembleYearInReviewCard,
  defaultYearInReviewYear,
  listEligibleYearInReviewYears,
  selectYearInReviewTeaser,
  yearInReviewGamesForYear,
} from './tyra-year-review';

describe('Year in Review page helpers', () => {
  const asOfDec2026 = new Date('2026-12-06T12:00:00Z');
  const asOfJan2027 = new Date('2027-01-01T12:00:00Z');

  const sources = {
    pending: false,
    yearBarsByGame: {
      D1: {
        years: [{ year: 2015, seconds: 3600, games: 2, groups: [] }],
      },
      D2: {
        years: [
          { year: 2024, seconds: 10 * 3600, games: 5, groups: [] },
          { year: 2025, seconds: 20 * 3600, games: 8, groups: [] },
          { year: 2026, seconds: 30 * 3600, games: 9, groups: [] },
        ],
      },
    },
    dayRollup: undefined,
  } as any;

  it('lists only complete years with play (2026 absent on 6 Dec 2026)', () => {
    const years = listEligibleYearInReviewYears(sources, asOfDec2026);
    expect(years.includes(2026)).toBe(false);
    expect(years.includes(2025)).toBe(true);
    expect(years.includes(2015)).toBe(true);
  });

  it('lists a D1-only year and only opens a D1 block', () => {
    expect(yearInReviewGamesForYear(sources, 2015, asOfDec2026)).toEqual(['D1']);
  });

  it('defaults to 2026 on 1 Jan 2027 when 2026 has play', () => {
    expect(defaultYearInReviewYear(sources, asOfJan2027)).toBe(2026);
    expect(assembleYearInReviewCard(sources, 2027, asOfJan2027)).toBeNull();
  });

  it('teaser is a short link for the default year', () => {
    const teaser = selectYearInReviewTeaser(sources, asOfDec2026);
    expect(teaser?.year).toBe(2025);
    expect(teaser?.text).toBe('Your 2025 in review');
    expect(teaser?.text).not.toMatch(/hours|days|season/i);
  });

  it('does not hardcode 2025 after rollover when 2026 is eligible', () => {
    expect(defaultYearInReviewYear(sources, asOfJan2027)).not.toBe(2025);
  });
});
