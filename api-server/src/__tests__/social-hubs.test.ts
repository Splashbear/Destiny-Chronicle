import {
  D2_SOCIAL_ACTIVITY_HASHES,
  filterSocialHubs,
  D1_SOCIAL_ACTIVITY_HASHES,
  isLegacySocialHubActivity,
  isSocialHubActivity,
} from '../utils/social-hubs';
import { socialRuleChanged } from '../utils/played-with-social-rebuild';

describe('W6 social hub filter', () => {
  test('mode 40 is always a hub', () => {
    expect(isSocialHubActivity({ mode: 40, activity_hash: 1 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 40, activity_hash: 1 }, 'D1')).toBe(true);
  });

  test('mode 0 with Tower hash is a hub', () => {
    expect(isSocialHubActivity({ mode: 0, activity_hash: 3737830648 }, 'D2')).toBe(true);
  });

  test('mode 0 with non-hub hash is kept', () => {
    // Arena: Breach Executable (Expert) — real activity, not a hub (W13)
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1148989311 }, 'D2')).toBe(false);
  });

  test('W13 blank social-mode hash is a hub when mode 0', () => {
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1202765834 }, 'D2')).toBe(true);
  });

  test('D2 social hashes are hubs whatever the stored mode; real raid/strike hashes are kept', () => {
    expect(isSocialHubActivity({ mode: 4, activity_hash: 3737830648 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 6, activity_hash: 1477356389 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 6, activity_hash: 123 }, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 4, activity_hash: 2693136602 }, 'D2')).toBe(false);
  });

  test('D1 Tower hashes are social regardless of mode', () => {
    expect(isSocialHubActivity({ mode: 2, activity_hash: 2330516073 }, 'D1')).toBe(true);
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1522220810 }, 'D1')).toBe(true);
    expect(isSocialHubActivity({ mode: 6, activity_hash: 2370413227 }, 'D1')).toBe(true);
  });

  test('filterSocialHubs counts exclusions', () => {
    const rows = [
      { mode: 4, activity_hash: 1 },
      { mode: 40, activity_hash: 3737830648 },
      { mode: 0, activity_hash: 1771176108 },
      { mode: 2, activity_hash: 99 },
    ];
    const { kept, excluded } = filterSocialHubs(rows, 'D2');
    expect(excluded).toBe(2);
    expect(kept).toHaveLength(2);
    expect(kept.map((r) => r.mode)).toEqual([4, 2]);
  });

  test('hub hash set includes D2 social defs and D1 towers', () => {
    for (const h of [
      3737830648, 2728138991, 1771176108, 2081550970, 3449580079, 330545737,
      3053411168, 1477356389, 4140517944, 3965088759, 3124175325, 2128524205,
      2535003759,
    ]) {
      expect(D2_SOCIAL_ACTIVITY_HASHES.has(h)).toBe(true);
    }
    expect(D1_SOCIAL_ACTIVITY_HASHES.has(2330516073)).toBe(true);
    expect(isSocialHubActivity({ mode: 2, activity_hash: 2330516073 }, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 2, activity_hash: 3826922396 }, 'D1')).toBe(false);
    expect(isSocialHubActivity({ mode: 2, activity_hash: 3826922396 }, 'D2')).toBe(true);
    // Xûr's Treasure Hoard is a social space and never counts, including mode 0.
    expect(D2_SOCIAL_ACTIVITY_HASHES.has(2565561509)).toBe(true);
    expect(isSocialHubActivity({ mode: 0, activity_hash: 2565561509 }, 'D2')).toBe(true);
    expect(isLegacySocialHubActivity({ mode: 0, activity_hash: 2565561509 })).toBe(true);
  });

  test('legacy detector flags a D1 hub and a D2 hub with no game passed', () => {
    // 2330516073 is a D1 Tower hash. 3737830648 is a D2 Tower hash.
    expect(isLegacySocialHubActivity({ mode: 2, activity_hash: 2330516073 })).toBe(true);
    expect(isLegacySocialHubActivity({ mode: 0, activity_hash: 3737830648 })).toBe(true);
    // Old merged rule treated a D1 social hash as social even on a D2 row.
    expect(socialRuleChanged({ mode: 2, activity_hash: 2330516073, game: 'D2' })).toBe(true);
  });

  test('a social hash from the other game is not a hub', () => {
    // 2330516073 is a D1 Tower hash. 3826922396 is a D2 unnamed social hash.
    expect(isSocialHubActivity({ mode: 2, activity_hash: 2330516073 }, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 2, activity_hash: 3826922396 }, 'D1')).toBe(false);
  });
});
