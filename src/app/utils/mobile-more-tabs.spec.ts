import {
  isMobileMoreTab,
  MOBILE_MORE_TABS,
  mobileMoreAriaSelected,
} from './mobile-more-tabs';

describe('mobile-more-tabs', () => {
  it('lists Accomplishments, Heatmap, Played With, and Year in Review', () => {
    expect(MOBILE_MORE_TABS).toEqual([
      'accomplishments',
      'heatmap',
      'playedWith',
      'yearInReview',
    ]);
  });

  it('treats yearInReview as a More-menu tab', () => {
    expect(isMobileMoreTab('yearInReview')).toBeTrue();
    expect(isMobileMoreTab('accomplishments')).toBeTrue();
    expect(isMobileMoreTab('activities')).toBeFalse();
    expect(isMobileMoreTab('firsts')).toBeFalse();
  });

  it('marks More aria-selected when yearInReview is active or the menu is open', () => {
    expect(mobileMoreAriaSelected(false, 'yearInReview')).toBeTrue();
    expect(mobileMoreAriaSelected(true, 'activities')).toBeTrue();
    expect(mobileMoreAriaSelected(false, 'activities')).toBeFalse();
    expect(mobileMoreAriaSelected(false, 'playedWith')).toBeTrue();
  });
});
