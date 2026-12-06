import {
  rosterFromArchiveFireteam,
  rostersFromSummaries,
  ROSTERS_INSTANCE_CAP,
} from '../services/played-with-rosters';
import type { AccountSummary } from '../services/played-with-account';
import type { LeanActivity } from '../types/lean-activity.types';

function summary(partial: Partial<AccountSummary> & { id: string }): AccountSummary {
  return {
    v: 2,
    builtAt: '2026-01-01T00:00:00Z',
    checkedAt: '2026-01-01T00:00:00Z',
    archiveMaxIid: '0',
    bungieTopIid: '0',
    games: 0,
    archiveGames: 0,
    bungieGames: 0,
    d1Games: 0,
    bungieMissing: [],
    coverage: {},
    pids: [],
    pnames: [],
    g: [],
    ...partial,
  };
}

function lean(partial: Partial<LeanActivity> & { membership_id: string }): LeanActivity {
  return {
    instance_id: '100',
    period: '2026-01-01T00:00:00Z',
    activity_hash: 1,
    director_activity_hash: 1,
    mode: 5,
    membership_type: 3,
    display_name: 'P',
    character_id: 'c',
    completed: true,
    deaths: 0,
    kills: 0,
    assists: 0,
    duration_seconds: 600,
    standing: 0,
    starting_phase_index: 0,
    fireteam_id: '',
    is_private: false,
    dump_id: 'd',
    game: 'D2',
    ...partial,
  };
}

describe('played-with-rosters PvE', () => {
  it('returns with / solo / unknown and excludes own accounts', () => {
    const A = summary({
      id: 'A',
      pids: ['B', 'C', 'A2'],
      pnames: ['Bee', 'Cee', 'Alt'],
      g: [['10', 100, '2026-01-01', [0, 1, 2]]],
    });
    const A2 = summary({
      id: 'A2',
      pids: ['B'],
      pnames: ['Bee#9999'],
      g: [['10', 90, '2026-01-02', [0]]],
    });
    const { rosters } = rostersFromSummaries([A, A2], ['A', 'A2'], ['10', '11']);
    expect(rosters['10'].state).toBe('with');
    expect(rosters['10'].names?.map((n) => n.membershipId).sort()).toEqual(['B', 'C']);
    expect(rosters['10'].names?.find((n) => n.membershipId === 'B')?.displayName).toBe('Bee');
    expect(rosters['11'].state).toBe('unknown');

    const solo = rostersFromSummaries(
      [summary({ id: 'A', pids: [], pnames: [], g: [['20', 60, '2026-01-01', []]] })],
      ['A'],
      ['20']
    );
    expect(solo.rosters['20'].state).toBe('solo');
  });

  it('caps at 120 instance ids', () => {
    const ids = Array.from({ length: ROSTERS_INSTANCE_CAP + 40 }, (_, i) => String(1000 + i));
    const g: AccountSummary['g'] = ids.map((id) => [id, 10, '2026-01-01', []]);
    const { rosters } = rostersFromSummaries(
      [summary({ id: 'A', pids: [], pnames: [], g })],
      ['A'],
      ids
    );
    expect(Object.keys(rosters).length).toBe(ROSTERS_INSTANCE_CAP);
  });
});

describe('played-with-rosters PvP archive fireteam', () => {
  it('keeps same fireteamId only; missing fireteamId is unknown not solo', async () => {
    const archive = {
      getActivitiesByInstanceId: jest.fn(async () => [
        lean({ membership_id: 'me', display_name: 'Me', fireteam_id: 'ft-1' }),
        lean({ membership_id: 'ally', display_name: 'Ally', fireteam_id: 'ft-1' }),
        lean({ membership_id: 'foe', display_name: 'Foe', fireteam_id: 'ft-2' }),
        lean({ membership_id: 'sameTeam', display_name: 'Matchmade', fireteam_id: 'ft-9' }),
      ]),
    } as any;
    const hit = await rosterFromArchiveFireteam(archive, '100', ['me']);
    expect(hit.state).toBe('with');
    expect(hit.names?.map((n) => n.membershipId)).toEqual(['ally']);

    const noFt = {
      getActivitiesByInstanceId: jest.fn(async () => [
        lean({ membership_id: 'me', fireteam_id: '' }),
        lean({ membership_id: 'ally', fireteam_id: 'ft-1' }),
      ]),
    } as any;
    expect(await rosterFromArchiveFireteam(noFt, '100', ['me'])).toEqual({ state: 'unknown' });
  });

  it('solo only when fireteamId present and no other members remain', async () => {
    const archive = {
      getActivitiesByInstanceId: jest.fn(async () => [
        lean({ membership_id: 'me', fireteam_id: 'ft-1' }),
        lean({ membership_id: 'alt', fireteam_id: 'ft-1' }),
      ]),
    } as any;
    expect(await rosterFromArchiveFireteam(archive, '100', ['me', 'alt'])).toEqual({
      state: 'solo',
      names: [],
    });
  });

  it('partial archive roster → unknown', async () => {
    const archive = {
      getActivitiesByInstanceId: jest.fn(async () => [
        // Single player peel of a multiplayer mode is treated as partial.
        lean({ membership_id: 'me', mode: 5, fireteam_id: 'ft-1' }),
      ]),
    } as any;
    // isPartialArchiveRoster: PvP with 1 row → partial
    const r = await rosterFromArchiveFireteam(archive, '100', ['me']);
    expect(r.state).toBe('unknown');
  });

  it('does not read AccountSummary.g for fireteamInstanceIds', async () => {
    const { buildPlayedWithRosters } = await import('../services/played-with-rosters');
    const archive = {
      getActivitiesByInstanceId: jest.fn(async () => [
        lean({ membership_id: '111', fireteam_id: 'ft-1' }),
        lean({ membership_id: '222', display_name: 'Ally', fireteam_id: 'ft-1' }),
        lean({ membership_id: '333', display_name: 'Foe', fireteam_id: 'ft-2' }),
      ]),
    } as any;
    const store = {
      dir: '/tmp/never-read',
    } as any;
    const result = await buildPlayedWithRosters({
      store,
      archive,
      membershipIds: ['111'],
      instanceIds: [],
      fireteamInstanceIds: ['100'],
    });
    expect(archive.getActivitiesByInstanceId).toHaveBeenCalledWith('100', 'D2');
    expect(result.rosters['100'].state).toBe('with');
    expect(result.rosters['100'].names?.map((n) => n.membershipId)).toEqual(['222']);
  });

  it('stops archive lookups on abort/deadline and marks remainder unknown+partial', async () => {
    const { buildPlayedWithRosters } = await import('../services/played-with-rosters');
    let calls = 0;
    const archive = {
      getActivitiesByInstanceId: jest.fn(async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 5));
        return [
          lean({ membership_id: '111', fireteam_id: 'ft-1' }),
          lean({ membership_id: '222', display_name: 'Ally', fireteam_id: 'ft-1' }),
        ];
      }),
    } as any;
    const signal = { aborted: false };
    const result = await buildPlayedWithRosters({
      store: null,
      archive,
      membershipIds: ['111'],
      instanceIds: [],
      fireteamInstanceIds: ['101', '102', '103', '104'],
      signal,
      deadlineAt: Date.now() - 1, // already expired → no archive work
    });
    expect(calls).toBe(0);
    expect(result.partial).toBe(true);
    expect(result.rosters['101'].state).toBe('unknown');
    expect(result.rosters['104'].state).toBe('unknown');

    const signal2 = { aborted: false };
    let n = 0;
    const archive2 = {
      getActivitiesByInstanceId: jest.fn(async () => {
        n += 1;
        if (n >= 2) signal2.aborted = true;
        return [
          lean({ membership_id: '111', fireteam_id: 'ft-1' }),
          lean({ membership_id: '222', display_name: 'Ally', fireteam_id: 'ft-1' }),
        ];
      }),
    } as any;
    const r2 = await buildPlayedWithRosters({
      store: null,
      archive: archive2,
      membershipIds: ['111'],
      instanceIds: [],
      fireteamInstanceIds: ['201', '202', '203'],
      signal: signal2,
      deadlineMs: 60_000,
    });
    expect(archive2.getActivitiesByInstanceId.mock.calls.length).toBeLessThanOrEqual(2);
    expect(r2.partial).toBe(true);
    expect(r2.rosters['203'].state).toBe('unknown');
  });
});
