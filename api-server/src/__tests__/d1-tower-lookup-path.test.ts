/**
 * Tower exclusion through the real D1 lookup filter path (synthetic archive rows).
 * Social hubs drop from activity counts; time still belongs under orbit/social elsewhere.
 */
import { isSocialHubActivity } from '../utils/social-hubs';
import { excludeNonCurrentD1Characters } from '../utils/d1-history-union';

const SELF = '1000000000001';
const OTHER_PLATFORM_SAME_ID = '1000000000001'; // same mid, different membership_type
/** Three hashes that were over-counted as activities on live (mode 0 Tower-like). */
const TOWER_HASHES = [1522220810, 2370413227, 2244550959];

type Row = {
  instance_id: string;
  membership_id: string;
  membership_type: number;
  character_id: string;
  activity_hash: number;
  mode: number;
  duration_seconds: number;
  period: string;
  game: 'D1';
};

function row(partial: Partial<Row> & Pick<Row, 'instance_id' | 'activity_hash' | 'mode'>): Row {
  return {
    membership_id: SELF,
    membership_type: 1,
    character_id: 'char-active',
    duration_seconds: 60,
    period: '2015-06-01T12:00:00Z',
    game: 'D1',
    ...partial,
  };
}

/**
 * Same filter chain the D1 lookup / Played With build uses after multi-tier:
 * deleted-character exclusion → social-hub drop → unique by game|instance.
 */
function d1LookupUniqueActiveGames(activities: Row[], currentChars: Set<string>): Row[] {
  const { kept } = excludeNonCurrentD1Characters(activities as any, currentChars);
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const a of kept as Row[]) {
    if (isSocialHubActivity(a, 'D1')) continue;
    const k = `D1|${a.instance_id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(a);
  }
  return out;
}

describe('D1 Tower exclusion via lookup filter path', () => {
  test('unique active-character games only: towers dropped, story/strike kept, deleted/dupes gone', () => {
    const current = new Set(['char-active']);
    const activities: Row[] = [
      // Real mode-0 story that must stay
      row({ instance_id: '1001', activity_hash: 111, mode: 0, character_id: 'char-active' }),
      // Weekly heroic strike
      row({ instance_id: '1002', activity_hash: 222, mode: 3, character_id: 'char-active' }),
      // Tower rows — three hashes, some membership_type 0 + typed twins (dedupe)
      ...TOWER_HASHES.flatMap((h, i) => [
        row({
          instance_id: String(2000 + i),
          activity_hash: h,
          mode: 0,
          membership_type: 0,
          duration_seconds: 120,
        }),
        row({
          instance_id: String(2000 + i),
          activity_hash: h,
          mode: 0,
          membership_type: 1,
          duration_seconds: 120,
        }),
      ]),
      // Deleted character game — excluded
      row({
        instance_id: '3001',
        activity_hash: 333,
        mode: 4,
        character_id: 'char-deleted',
      }),
      // Duplicate instance row
      row({ instance_id: '1002', activity_hash: 222, mode: 3 }),
      // Same mid on another platform row still same account mid — kept once by instance
      row({
        instance_id: '1003',
        activity_hash: 444,
        mode: 4,
        membership_type: 2,
        membership_id: OTHER_PLATFORM_SAME_ID,
      }),
    ];

    const unique = d1LookupUniqueActiveGames(activities, current);
    const ids = unique.map((a) => a.instance_id).sort();
    expect(ids).toEqual(['1001', '1002', '1003']);
    expect(unique.every((a) => !TOWER_HASHES.includes(a.activity_hash))).toBe(true);
    expect(unique.some((a) => a.character_id === 'char-deleted')).toBe(false);
  });

  test('Tower duration still sums for orbit/social (0 activity count)', () => {
    const towers = TOWER_HASHES.map((h, i) =>
      row({ instance_id: String(5000 + i), activity_hash: h, mode: 0, duration_seconds: 100 + i })
    );
    const strike = row({ instance_id: '6000', activity_hash: 999, mode: 3, duration_seconds: 400 });
    const all = [...towers, strike];
    let socialSeconds = 0;
    let activityCount = 0;
    for (const a of all) {
      if (isSocialHubActivity(a, 'D1')) socialSeconds += a.duration_seconds;
      else activityCount += 1;
    }
    expect(activityCount).toBe(1);
    expect(socialSeconds).toBe(100 + 101 + 102);
  });
});
