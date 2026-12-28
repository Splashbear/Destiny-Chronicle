import * as fs from 'fs';
import * as path from 'path';
import { HUB_CLAUSE } from '../services/played-with.service';
import { rosterAllowed } from '../services/post-archive';
import {
  D2_SOCIAL_ACTIVITY_HASHES,
  filterSocialHubs,
  isSocialHubActivity,
} from '../utils/social-hubs';
import { D2_SOCIAL_ACTIVITY_HASHES_LIST, D2_SOCIAL_ACTIVITY_TYPE_HASH } from '../utils/d2-social-spaces-data';

const SHARED = path.join(__dirname, '../../../shared/d2-social-spaces.json');
const FIXTURE = path.join(__dirname, 'fixtures/d2-social-parity-account.json');

const NAMED_BRIEF_HASHES = [
  1477356389, // Tharsis Outpost
  4140517944, // Tharsis Outpost
  2535003759, // The Rite of the Nine
  3965088759, // The Farm
  3124175325, // Last City: Eliksni Quarter
  2128524205, // Hall of Champions
];

interface FixtureDef {
  activityTypeHash?: number;
  directActivityModeType?: number;
  activityModeTypes?: number[];
  activityName?: string;
  isSocial?: boolean;
}

interface FixtureRow {
  instance_id: string;
  mode: number;
  activity_hash: number;
  duration_seconds: number;
  game: 'D1' | 'D2';
  def?: FixtureDef;
}

/** Site #220 D2 social check, copied so the API test does not import the Angular helper. */
function siteD2SocialSpace(mode: unknown, def?: FixtureDef | null, activityHash?: number | null): boolean {
  if (Number(activityHash) === 2565561509) return true;
  if (Number(mode) === 40) return true;
  if (!def) return false;
  if (def.isSocial === true) return true;
  if (Number(def.directActivityModeType) === 40) return true;
  if (Array.isArray(def.activityModeTypes) && def.activityModeTypes.some((m) => Number(m) === 40)) return true;
  if (Number(def.activityTypeHash) === D2_SOCIAL_ACTIVITY_TYPE_HASH) return true;
  return false;
}

describe('D2 social spaces shared parity', () => {
  const shared = JSON.parse(fs.readFileSync(SHARED, 'utf8')) as {
    d2SocialActivityTypeHash: number;
    d2SocialActivityHashes: number[];
    d2SocialActivityTypeHashes: number[];
  };

  test('API list matches shared/d2-social-spaces.json', () => {
    expect(D2_SOCIAL_ACTIVITY_TYPE_HASH).toBe(shared.d2SocialActivityTypeHash);
    expect([...D2_SOCIAL_ACTIVITY_HASHES_LIST].sort((a, b) => a - b)).toEqual(
      [...shared.d2SocialActivityHashes].sort((a, b) => a - b)
    );
    expect(shared.d2SocialActivityHashes.length).toBeGreaterThanOrEqual(11);
  });

  test('list covers every social hash named in the API parity brief', () => {
    for (const h of NAMED_BRIEF_HASHES) {
      expect(D2_SOCIAL_ACTIVITY_HASHES.has(h)).toBe(true);
      expect(isSocialHubActivity({ mode: 0, activity_hash: h }, 'D2')).toBe(true);
      expect(isSocialHubActivity({ mode: 6, activity_hash: h }, 'D2')).toBe(true);
      expect(HUB_CLAUSE).toContain(String(h));
    }
    for (const h of shared.d2SocialActivityTypeHashes) {
      expect(D2_SOCIAL_ACTIVITY_HASHES.has(h)).toBe(true);
    }
  });

  test('HUB_CLAUSE excludes D2 social hashes whatever the mode', () => {
    expect(HUB_CLAUSE).toContain('1477356389');
    expect(HUB_CLAUSE).not.toMatch(/COALESCE\(mode, -1\) = 0 AND activity_hash IN/);
    for (const h of D2_SOCIAL_ACTIVITY_HASHES) {
      expect(HUB_CLAUSE).toContain(String(h));
    }
  });
});

describe('fixture account games count matches site #220', () => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as {
    siteGamesAfter220: number;
    rows: FixtureRow[];
  };

  test('API kept games equal the site #220 count; social time still sums separately', () => {
    const d2 = fixture.rows.filter((r) => r.game === 'D2');
    const siteKept = d2.filter((r) => !siteD2SocialSpace(r.mode, r.def, r.activity_hash));
    const api = filterSocialHubs(d2, 'D2');
    expect(siteKept).toHaveLength(fixture.siteGamesAfter220);
    expect(api.kept).toHaveLength(fixture.siteGamesAfter220);
    expect(api.kept.map((r) => r.instance_id).sort()).toEqual(siteKept.map((r) => r.instance_id).sort());

    let socialSeconds = 0;
    let activitySeconds = 0;
    for (const r of d2) {
      if (isSocialHubActivity(r, 'D2')) socialSeconds += r.duration_seconds;
      else activitySeconds += r.duration_seconds;
    }
    expect(activitySeconds).toBe(siteKept.reduce((s, r) => s + r.duration_seconds, 0));
    expect(socialSeconds).toBe(180 + 120 + 90 + 80 + 70 + 60 + 50 + 40 + 30);
  });

  test('mode-0 and non-zero-mode Social type rows are excluded; mode 0 alone is kept', () => {
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1477356389 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 6, activity_hash: 1477356389 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 4, activity_hash: 3737830648 }, 'D2')).toBe(true);
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1148989311 }, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 0, activity_hash: 1019949956 }, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 6, activity_hash: 333 }, 'D2')).toBe(false);
  });

  test('D1 fixture row stays on the D1 hash rule', () => {
    const d1 = fixture.rows.find((r) => r.game === 'D1')!;
    expect(isSocialHubActivity(d1, 'D1')).toBe(true);
    expect(isSocialHubActivity(d1, 'D2')).toBe(false);
    expect(isSocialHubActivity({ mode: 0, activity_hash: 4239017990 }, 'D1')).toBe(false);
  });

  test('Played With rosterAllowed drops Social type hashes in mode 6', () => {
    const bots = new Set<string>();
    const g = (m: number, h: number) => ({
      i: '1',
      p: '2026-10-11T00:00:00Z',
      m,
      h,
      r: [['1', ''], ['2', '']] as Array<[string, string]>,
    });
    expect(rosterAllowed(g(6, 1477356389), bots)).toBe(false);
    expect(rosterAllowed(g(4, 2693136602), bots)).toBe(true);
  });
});
