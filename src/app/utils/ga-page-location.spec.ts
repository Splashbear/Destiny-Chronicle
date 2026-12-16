import {
  sanitizeGaPageLocation,
  sanitizeGaPagePath,
  sanitizeGaPageTitle,
  scrubGaIdTokens,
} from './ga-page-location';

describe('ga-page-location', () => {
  it('strips query and hash and replaces membership ID path segments', () => {
    const href =
      'https://destinychronicle.com/date/2017-07-24/players/4611686018429785995?players=%7B%22membershipId%22%3A%224611686018429785995%22%7D#section';
    expect(sanitizeGaPageLocation(href)).toBe(
      'https://destinychronicle.com/date/2017-07-24/players/:membershipId'
    );
    expect(sanitizeGaPagePath(href)).toBe('/date/2017-07-24/players/:membershipId');
  });

  it('replaces character IDs in the path', () => {
    const href = 'https://destinychronicle.com/char/2305843009217889830/stats?x=1#y';
    expect(sanitizeGaPageLocation(href)).toBe(
      'https://destinychronicle.com/char/:characterId/stats'
    );
  });

  it('scrubs IDs embedded in a path segment (encoded players blob)', () => {
    const href =
      'https://destinychronicle.com/share/p-4611686018465122437-2305843009439694028';
    expect(sanitizeGaPageLocation(href)).toBe(
      'https://destinychronicle.com/share/p-:membershipId-:characterId'
    );
  });

  it('sanitizeGaPageTitle scrubs IDs but keeps other text', () => {
    expect(
      sanitizeGaPageTitle('Guardian 4611686018429785995 / 2305843009217889830')
    ).toBe('Guardian :membershipId / :characterId');
  });

  it('scrubGaIdTokens is idempotent on already-sanitized strings', () => {
    const once = scrubGaIdTokens('/players/4611686018429785995');
    expect(once).toBe('/players/:membershipId');
    expect(scrubGaIdTokens(once)).toBe('/players/:membershipId');
  });
});
