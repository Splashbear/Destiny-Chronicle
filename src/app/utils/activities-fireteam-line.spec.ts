import {
  ACTIVITIES_FIRETEAM_INSTANCE_CAP,
  displayFireteamName,
  formatFireteamLine,
  isEligibleFireteamActivity,
  needsFireteamIdPath,
  PRIVATE_GUARDIAN,
  rosterFromPrunedPgcr,
  splitFireteamInstanceIds,
} from './activities-fireteam-line';
import { prunePgcr, resolveEntryFireteamId } from './pgcr-prune';

function act(partial: Record<string, unknown>) {
  return {
    game: 'D2',
    activityDetails: {
      instanceId: '1',
      mode: 4,
      modes: [4],
      ...(partial.activityDetails as object),
    },
    ...partial,
  } as any;
}

describe('activities-fireteam-line', () => {
  it('formats with A, B +1 and Solo', () => {
    expect(formatFireteamLine({ state: 'unknown' })).toBeNull();
    expect(formatFireteamLine({ state: 'solo', names: [] })?.kind).toBe('solo');
    const line = formatFireteamLine({
      state: 'with',
      names: [
        { displayName: 'A', membershipId: '1' },
        { displayName: 'B#9999', membershipId: '2' },
        { displayName: 'C', membershipId: '3' },
      ],
    })!;
    expect(line.kind).toBe('with');
    expect(line.shownNames).toEqual(['A', 'B']);
    expect(line.more).toBe(1);
  });

  it('blank / private names become Private Guardian', () => {
    expect(displayFireteamName('')).toBe(PRIVATE_GUARDIAN);
    expect(displayFireteamName('Guardian')).toBe(PRIVATE_GUARDIAN);
  });

  it('skips D1 and social; splits PvP/Gambit into fireteamInstanceIds', () => {
    expect(isEligibleFireteamActivity(act({ game: 'D1' }))).toBeFalse();
    expect(
      isEligibleFireteamActivity(
        act({ activityDetails: { instanceId: '9', mode: 40, modes: [40] } })
      )
    ).toBeFalse();

    const raid = act({ activityDetails: { instanceId: '10', mode: 4, modes: [4] } });
    const crucible = act({ activityDetails: { instanceId: '11', mode: 5, modes: [5] } });
    const gambit = act({ activityDetails: { instanceId: '12', mode: 63, modes: [63] } });
    expect(needsFireteamIdPath(raid)).toBeFalse();
    expect(needsFireteamIdPath(crucible)).toBeTrue();
    expect(needsFireteamIdPath(gambit)).toBeTrue();

    const split = splitFireteamInstanceIds([raid, crucible, gambit]);
    expect(split.instanceIds).toEqual(['10']);
    expect(split.fireteamInstanceIds).toEqual(['11', '12']);
  });

  it('routes real Gambit modes 33/63/75/76 to fireteamInstanceIds; Nightfall 47 stays PvE', () => {
    const modes = [33, 63, 75, 76, 47];
    const acts = modes.map((mode, i) =>
      act({ activityDetails: { instanceId: String(200 + i), mode, modes: [mode] } })
    );
    const split = splitFireteamInstanceIds(acts);
    expect(split.fireteamInstanceIds).toEqual(['200', '201', '202', '203']);
    expect(split.instanceIds).toEqual(['204']); // 47 Scored Heroic Nightfall
    expect(needsFireteamIdPath(acts[4])).toBeFalse();
  });

  it('caps combined instance ids at 120', () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      act({ activityDetails: { instanceId: String(1000 + i), mode: 4, modes: [4] } })
    );
    const split = splitFireteamInstanceIds(many);
    expect(split.instanceIds.length + split.fireteamInstanceIds.length).toBe(
      ACTIVITIES_FIRETEAM_INSTANCE_CAP
    );
  });

  it('prune retains fireteamId from displayValue and roster never uses team', () => {
    const raw = {
      period: '2026-01-01T00:00:00Z',
      activityDetails: { instanceId: '99', mode: 5, referenceId: 1 },
      entries: [
        {
          characterId: 'c1',
          player: { destinyUserInfo: { membershipId: 'me', displayName: 'Me' } },
          values: {
            team: { basic: { value: 16 } },
            timePlayedSeconds: { basic: { value: 600 } },
          },
          extended: { fireteamId: { basic: { displayValue: 'ft-1', value: 1 } } },
        },
        {
          characterId: 'c2',
          player: {
            destinyUserInfo: {
              membershipId: 'ally',
              bungieGlobalDisplayName: 'Ally',
            },
          },
          values: {
            team: { basic: { value: 16 } },
            timePlayedSeconds: { basic: { value: 600 } },
          },
          extended: { fireteamId: { basic: { displayValue: 'ft-1', value: 1 } } },
        },
        {
          characterId: 'c3',
          player: { destinyUserInfo: { membershipId: 'foe', displayName: 'Foe' } },
          values: {
            team: { basic: { value: 16 } },
            timePlayedSeconds: { basic: { value: 600 } },
          },
          extended: { fireteamId: { basic: { displayValue: 'ft-9', value: 9 } } },
        },
      ],
    };
    expect(resolveEntryFireteamId(raw.entries[0])).toBe('ft-1');
    const pruned = prunePgcr(raw, 'me');
    expect(pruned.players[0].fireteamId).toBe('ft-1');
    const roster = rosterFromPrunedPgcr(pruned, ['me']);
    expect(roster.state).toBe('with');
    expect(roster.names?.map(n => n.membershipId)).toEqual(['ally']);
  });

  it('PvP missing fireteamId is unknown not solo; present + alone is solo', () => {
    const noFt = prunePgcr({
      period: '2026-01-01T00:00:00Z',
      activityDetails: { instanceId: '1', mode: 5 },
      entries: [
        {
          player: { destinyUserInfo: { membershipId: 'me', displayName: 'Me' } },
          values: { team: { basic: { value: 16 } } },
        },
      ],
    });
    expect(rosterFromPrunedPgcr(noFt, ['me']).state).toBe('unknown');

    const solo = prunePgcr({
      period: '2026-01-01T00:00:00Z',
      activityDetails: { instanceId: '2', mode: 5 },
      entries: [
        {
          player: { destinyUserInfo: { membershipId: 'me', displayName: 'Me' } },
          values: {},
          extended: { fireteamId: { basic: { displayValue: 'ft-1' } } },
        },
      ],
    });
    expect(rosterFromPrunedPgcr(solo, ['me']).state).toBe('solo');
  });
});
