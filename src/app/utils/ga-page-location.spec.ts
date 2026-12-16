import {
  resolveGaPageFields,
  resolveGaRouteTemplate,
  sanitizeGaPageLocation,
  sanitizeGaPagePath,
  sanitizeGaPageTitle,
} from './ga-page-location';

describe('ga-page-location (route templates)', () => {
  it('maps a URL with membership ID, query and hash to the date/players template', () => {
    const href =
      'https://destinychronicle.com/date/2017-07-24/players/4611686018429785995?players=%7B%22membershipId%22%3A%224611686018429785995%22%7D#section';
    const fields = resolveGaPageFields(href);
    expect(fields.page_path).toBe('/date/:date/players/:membershipId');
    expect(fields.page_location).toBe(
      'https://destinychronicle.com/date/:date/players/:membershipId'
    );
    expect(fields.page_title).toBe('Date players');
    expect(fields.page_location).not.toMatch(/\d{10,}/);
    expect(fields.page_location).not.toContain('?');
    expect(fields.page_location).not.toContain('#');
    expect(sanitizeGaPageLocation(href)).toBe(fields.page_location);
    expect(sanitizeGaPagePath(href)).toBe(fields.page_path);
  });

  it('maps /share and home; unmatched becomes /other', () => {
    expect(resolveGaRouteTemplate('https://x.test/share?players=1')).toEqual({
      page_path: '/share',
      page_title: 'Share',
    });
    expect(resolveGaRouteTemplate('https://x.test/')).toEqual({
      page_path: '/',
      page_title: 'Home',
    });
    expect(resolveGaRouteTemplate('https://x.test/not-a-real-route/4611686018429785995')).toEqual({
      page_path: '/other',
      page_title: 'Other',
    });
  });

  it('page_title is the fixed route label, never free text or document.title', () => {
    expect(sanitizeGaPageTitle('Splashbear 4611686018429785995', 'https://x.test/share')).toBe(
      'Share'
    );
    expect(
      sanitizeGaPageTitle('puddlecubs', 'https://x.test/date/2020-01-01')
    ).toBe('Date');
  });
});
