import {
  ACTIVITIES_FIRETEAM_INSTANCE_CAP,
  ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP,
  capLivePgcrQueue,
  displayFireteamName,
  fireteamCacheKey,
  fireteamPgcrCacheKey,
  formatFireteamLine,
  isEligibleFireteamActivity,
  isPostWatermarkInstance,
  livePgcrQueueRemainingSlots,
  needsFireteamIdPath,
  PRIVATE_GUARDIAN,
  rosterFromPrunedPgcr,
  shouldBumpVersionAfterEmptyEnqueue,
  shouldClearFireteamLoadingIndicator,
  shouldEnqueueLivePgcrFill,
  shouldRunLoadingCancel,
  splitFireteamInstanceIds,
  unknownIdsForPgcrFill,
  type FireteamInstanceRoster,
} from './activities-fireteam-line';
import { prunePgcr, resolveEntryFireteamId } from './pgcr-prune';

function act(partial: Record<string, unknown>) {
  return {
    game: 'D2',
    activityDetails: {
      instanceId: '1',
      mode: 4,
      modes: [4],
      ...((partial['activityDetails'] as object) || {}),
    },
    ...partial,
  } as any;
}

describe('activities-fireteam-line', () => {
  it('lists all names on with; unknown is unavailable not with', () => {
    expect(formatFireteamLine({ state: 'unknown' })?.kind).toBe('unavailable');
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
    expect(line.shownNames).toEqual(['A', 'B', 'C']);
    expect(line.more).toBe(0);
    expect(line.allNames.length).toBe(3);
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

  it('includes unknown PvE and PvP ids in the PGCR fill set', () => {
    const ids = unknownIdsForPgcrFill(
      {
        pveHit: { state: 'solo', names: [] },
        pveMiss: { state: 'unknown' },
        pvpMiss: { state: 'unknown' },
      },
      ['pveHit', 'pveMiss'],
      ['pvpMiss']
    );
    expect(ids).toEqual(['pveMiss', 'pvpMiss']);
  });

  it('detects post-watermark instance ids and keys PGCR cache by game+instance', () => {
    expect(isPostWatermarkInstance('16000000000', '15999999999')).toBeTrue();
    expect(isPostWatermarkInstance('15999999999', '15999999999')).toBeFalse();
    expect(isPostWatermarkInstance('100', '15999999999')).toBeFalse();
    expect(fireteamPgcrCacheKey('D2', '16000000000')).toBe('D2|16000000000');
  });

  it('does not re-queue live PGCR after any session attempt including unknown', () => {
    expect(
      shouldEnqueueLivePgcrFill({
        roster: { state: 'unknown' },
        pending: false,
        queued: false,
        pgcrCacheEntry: null,
      })
    ).toBeTrue();
    expect(
      shouldEnqueueLivePgcrFill({
        roster: { state: 'unknown' },
        pending: false,
        queued: false,
        pgcrCacheEntry: { state: 'unknown' },
      })
    ).toBeFalse();
    expect(
      shouldEnqueueLivePgcrFill({
        roster: { state: 'with', names: [{ displayName: 'A', membershipId: '1' }] },
        pending: false,
        queued: false,
        pgcrCacheEntry: null,
      })
    ).toBeFalse();
    expect(capLivePgcrQueue(Array.from({ length: 40 }, (_, i) => String(i))).length).toBe(
      ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP
    );
  });

  it('live queue cap is a ceiling across kicks, not a per-wave append', () => {
    const already = 20;
    const remaining = livePgcrQueueRemainingSlots(already, ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP);
    expect(remaining).toBe(4);
    const wave = capLivePgcrQueue(
      Array.from({ length: 40 }, (_, i) => String(i + 100)),
      remaining
    );
    expect(wave.length).toBe(4);
    expect(livePgcrQueueRemainingSlots(ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP)).toBe(0);
    expect(capLivePgcrQueue(['a', 'b'], 0)).toEqual([]);
  });

  it('clears fireteam loading when queue/workers/date request are idle', () => {
    expect(
      shouldClearFireteamLoadingIndicator({
        fillQueueLength: 0,
        fillWorkers: 0,
        hasInflightDateRequest: false,
      })
    ).toBeTrue();
    expect(
      shouldClearFireteamLoadingIndicator({
        fillQueueLength: 0,
        fillWorkers: 1,
        hasInflightDateRequest: false,
      })
    ).toBeFalse();
    expect(
      shouldClearFireteamLoadingIndicator({
        fillQueueLength: 0,
        fillWorkers: 0,
        hasInflightDateRequest: true,
      })
    ).toBeFalse();
  });

  it('repeated kicks while loading or at the ceiling do not change version', () => {
    let version = 0;
    let loadingCancelArmed = false;
    let hasInflight = true;
    let fillQueueLength = 2;
    let pendingCount = 2;
    let fillWorkers = 0;
    let loading = true;

    const kickWhileLoading = () => {
      if (
        !shouldRunLoadingCancel({
          alreadyCanceledThisEpisode: loadingCancelArmed,
          hasInflight,
          fillQueueLength,
          pendingCount,
          fillWorkers,
        })
      ) {
        return;
      }
      loadingCancelArmed = true;
      hasInflight = false;
      fillQueueLength = 0;
      pendingCount = 0;
      if (loading) {
        loading = false;
        version += 1;
      }
    };

    kickWhileLoading();
    expect(version).toBe(1);
    kickWhileLoading();
    kickWhileLoading();
    expect(version).toBe(1);

    // Ceiling full: empty enqueue with no roster/loading change must not bump.
    const remaining = livePgcrQueueRemainingSlots(ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP);
    expect(remaining).toBe(0);
    expect(capLivePgcrQueue(['99', '100'], remaining)).toEqual([]);
    expect(
      shouldBumpVersionAfterEmptyEnqueue({
        appliedRosterFromCache: false,
        clearedLoading: false,
      })
    ).toBeFalse();
    const versionAtCeiling = version;
    // Simulate three no-op enqueues at the ceiling.
    for (let i = 0; i < 3; i++) {
      if (
        shouldBumpVersionAfterEmptyEnqueue({
          appliedRosterFromCache: false,
          clearedLoading: false,
        })
      ) {
        version += 1;
      }
    }
    expect(version).toBe(versionAtCeiling);
  });

  it('second sync with the same date key does not call getPGCR again for an attempted unknown', async () => {
    const pgcrRosterCache = new Map<string, FireteamInstanceRoster>();
    let getPgcrCalls = 0;
    const getPGCR = async (_id: string) => {
      getPgcrCalls += 1;
      throw new Error('network');
    };

    const enqueue = (ids: string[]) => {
      const need: string[] = [];
      for (const id of ids) {
        const key = fireteamPgcrCacheKey('D2', id);
        const entry = pgcrRosterCache.has(key) ? pgcrRosterCache.get(key)! : null;
        if (
          !shouldEnqueueLivePgcrFill({
            roster: { state: 'unknown' },
            pending: false,
            queued: false,
            pgcrCacheEntry: entry,
          })
        ) {
          continue;
        }
        need.push(id);
      }
      return need;
    };

    const attemptLive = async (id: string) => {
      try {
        await getPGCR(id);
      } catch {
        pgcrRosterCache.set(fireteamPgcrCacheKey('D2', id), { state: 'unknown' });
      }
    };

    const dateKey = fireteamCacheKey('2025-06-01', ['111'], ['16000000001'], []);
    const ids = ['16000000001'];
    expect(enqueue(ids)).toEqual(ids);
    await attemptLive(ids[0]);
    expect(getPgcrCalls).toBe(1);

    // Same date key / CD kick: already attempted → no second getPGCR.
    const again = fireteamCacheKey('2025-06-01', ['111'], ['16000000001'], []);
    expect(again).toBe(dateKey);
    expect(enqueue(ids)).toEqual([]);
    expect(getPgcrCalls).toBe(1);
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
