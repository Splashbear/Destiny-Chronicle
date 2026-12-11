import * as fs from 'fs';
import * as path from 'path';
import {
  D1_SOCIAL_ACTIVITY_HASHES,
  isD1SocialExactName,
  isSocialHubActivity,
} from '../utils/social-hubs';
import {
  D1_SOCIAL_ACTIVITY_HASHES_LIST,
  D1_SOCIAL_EXACT_NAMES,
} from '../utils/d1-social-hubs-data';

const SHARED = path.join(__dirname, '../../../shared/d1-social-hubs.json');

describe('D1 social hubs shared parity', () => {
  const shared = JSON.parse(fs.readFileSync(SHARED, 'utf8')) as {
    d1SocialActivityHashes: number[];
    d1SocialExactNames: string[];
  };

  test('API list matches shared/d1-social-hubs.json', () => {
    expect([...D1_SOCIAL_ACTIVITY_HASHES_LIST].sort((a, b) => a - b)).toEqual(
      [...shared.d1SocialActivityHashes].sort((a, b) => a - b)
    );
    expect([...D1_SOCIAL_EXACT_NAMES].sort()).toEqual(
      [...shared.d1SocialExactNames].sort()
    );
  });

  test('site data file matches shared JSON (same numbers)', () => {
    const sitePath = path.join(
      __dirname,
      '../../../src/app/utils/d1-social-hubs-data.ts'
    );
    const src = fs.readFileSync(sitePath, 'utf8');
    for (const h of shared.d1SocialActivityHashes) {
      expect(src).toContain(String(h));
    }
    for (const n of shared.d1SocialExactNames) {
      expect(src).toContain(`'${n}'`);
    }
  });

  test('each listed hash is social in any mode; mode 0 alone is not', () => {
    for (const h of D1_SOCIAL_ACTIVITY_HASHES) {
      expect(isSocialHubActivity({ mode: 0, activity_hash: h })).toBe(true);
      expect(isSocialHubActivity({ mode: 2, activity_hash: h })).toBe(true);
      expect(isSocialHubActivity({ mode: 4, activity_hash: h })).toBe(true);
    }
    // The three hashes that caused the live +71 overcount.
    for (const h of [2244550959, 2151413729, 4060895971]) {
      expect(D1_SOCIAL_ACTIVITY_HASHES.has(h)).toBe(true);
    }
    expect(isSocialHubActivity({ mode: 0, activity_hash: 4239017990 })).toBe(false);
  });

  test('exact definition name Tower / Vestian Outpost is social; longer names are not', () => {
    expect(isD1SocialExactName('Tower')).toBe(true);
    expect(isD1SocialExactName('tower')).toBe(true);
    expect(isD1SocialExactName('Vestian Outpost')).toBe(true);
    expect(isD1SocialExactName("Crota's End")).toBe(false);
    expect(isD1SocialExactName('The Tower Approaches')).toBe(false);
    expect(
      isSocialHubActivity({ mode: 4, activity_hash: 1, activityName: 'Tower' })
    ).toBe(true);
    expect(
      isSocialHubActivity({
        mode: 4,
        activity_hash: 1,
        activityName: "Devil's Lair: The Tower Falls",
      })
    ).toBe(false);
  });
});
