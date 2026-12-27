/**
 * Regression: D1 Tower visits with the three previously-missing hashes must not
 * inflate unique game counts. Social time is still counted separately (orbit/social).
 */
import { dedupeActivitiesByInstance } from '../utils/dedupe-activities';
import { filterSocialHubs, isSocialHubActivity } from '../utils/social-hubs';

const MID = '1000000000001';
const OTHER_MID = '1000000000002'; // same-ID style other platform account (synthetic)

type Row = {
  instance_id: string;
  membership_id: string;
  membership_type: number;
  character_id: string;
  activity_hash: number;
  mode: number;
  game: 'D1' | 'D2';
  duration_seconds: number;
  completed?: boolean;
};

function countGamesAndSocialTime(rows: Row[]): {
  games: number;
  socialSeconds: number;
  activitySeconds: number;
} {
  const { kept: unique } = dedupeActivitiesByInstance(rows);
  let socialSeconds = 0;
  let activitySeconds = 0;
  const nonSocial: Row[] = [];
  for (const r of unique) {
    if (isSocialHubActivity(r, r.game)) {
      socialSeconds += Number(r.duration_seconds) || 0;
    } else {
      activitySeconds += Number(r.duration_seconds) || 0;
      nonSocial.push(r);
    }
  }
  const { kept } = filterSocialHubs(nonSocial, 'D1');
  return { games: kept.length, socialSeconds, activitySeconds };
}

describe('D1 Tower overcount regression', () => {
  test('unique games exclude Tower hashes (incl. type-0 twins); social time still counted', () => {
    const realGames: Row[] = [];
    for (let i = 1; i <= 10; i++) {
      realGames.push({
        instance_id: String(1000 + i),
        membership_id: MID,
        membership_type: 1,
        character_id: '2305843009217889830',
        activity_hash: 4239017990, // story
        mode: 2,
        game: 'D1',
        duration_seconds: 600,
        completed: true,
      });
    }
    // Deleted-character game — still a "game" at this layer; deleted filter is separate.
    realGames.push({
      instance_id: '2001',
      membership_id: MID,
      membership_type: 1,
      character_id: '999', // deleted
      activity_hash: 1111,
      mode: 4,
      game: 'D1',
      duration_seconds: 900,
      completed: true,
    });

    const towers: Row[] = [];
    for (const h of [2244550959, 2151413729, 4060895971]) {
      for (let i = 0; i < 5; i++) {
        const iid = String(3000 + h % 1000 + i);
        towers.push({
          instance_id: iid,
          membership_id: MID,
          membership_type: 0, // archive type-0
          character_id: '2305843009217889830',
          activity_hash: h,
          mode: 0,
          game: 'D1',
          duration_seconds: 120,
        });
        // Typed twin of the same instance — must not double-count.
        towers.push({
          instance_id: iid,
          membership_id: MID,
          membership_type: 1,
          character_id: '2305843009217889830',
          activity_hash: h,
          mode: 0,
          game: 'D1',
          duration_seconds: 120,
        });
      }
    }

    // Other platform same membership id — must stay untouched / separate.
    const otherPlatform: Row[] = [
      {
        instance_id: '5001',
        membership_id: OTHER_MID,
        membership_type: 2,
        character_id: '1',
        activity_hash: 4239017990,
        mode: 2,
        game: 'D1',
        duration_seconds: 300,
        completed: true,
      },
    ];

    const all = [...realGames, ...towers, ...otherPlatform];
    const midOnly = all.filter((r) => r.membership_id === MID);
    const { games, socialSeconds, activitySeconds } = countGamesAndSocialTime(midOnly);

    // Active-character games only: 10 story. Deleted-character raid (char 999) excluded here.
    const activeOnly = midOnly.filter((r) => r.character_id !== '999');
    const active = countGamesAndSocialTime(activeOnly);
    expect(active.games).toBe(10);
    expect(active.socialSeconds).toBe(15 * 120);
    expect(active.activitySeconds).toBe(10 * 600);
    // Helper without deleted filter still sees the deleted-character row (documenting layer split).
    expect(games).toBe(11);
    expect(socialSeconds).toBe(15 * 120);
    expect(activitySeconds).toBe(10 * 600 + 900);

    const other = countGamesAndSocialTime(otherPlatform);
    expect(other.games).toBe(1);
    expect(other.socialSeconds).toBe(0);
  });

  test('dedupe prefers typed membership_type over type 0 for the same game+instance', () => {
    const { kept, removed } = dedupeActivitiesByInstance([
      {
        instance_id: '9',
        membership_id: MID,
        membership_type: 0,
        game: 'D1',
        character_id: '1',
        duration_seconds: 100,
        completed: true,
      },
      {
        instance_id: '9',
        membership_id: MID,
        membership_type: 1,
        game: 'D1',
        character_id: '1',
        duration_seconds: 100,
        completed: true,
      },
    ]);
    expect(removed).toBe(1);
    expect(kept).toHaveLength(1);
    expect(kept[0].membership_type).toBe(1);
  });
});
