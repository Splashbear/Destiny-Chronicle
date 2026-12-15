import { GuardianFirstsLoadHost, GuardianFirstsLoadService } from './guardian-firsts-load.service';
import { ActivityDbService } from './activity-db.service';

describe('GuardianFirstsLoadService', () => {
  it('skips writes when player is no longer selected', async () => {
    const map: Record<string, any[]> = {};
    let aggregate: any[] = [{ type: 'stale' }];

    const host: GuardianFirstsLoadHost = {
      setLoadingGuardianFirsts: () => undefined,
      isD1Player: () => false,
      getPlayerKey: () => 'D2|3|gone',
      getCharacterIdsForPlayer: () => [],
      setGuardianFirstsForPlayer: (k, v) => {
        map[k] = v;
      },
      getGuardianFirstsMapValues: () => [],
      setAggregateGuardianFirsts: (v) => {
        aggregate = v;
      },
      setGuardianFirsts: (v) => {
        aggregate = v;
      },
      deriveFirstEverFromLoadedFirsts: () => undefined,
      computeFirstEverActivityForPlayer: async () => undefined,
      setFirstEverForPlayer: () => undefined,
      bumpFirstEverActivities: () => undefined,
      rebuildAggregateGuardianFirstsFromMap: () => undefined,
      updatePlatformTabs: () => undefined,
      checkAndShowAnniversaryBanner: () => undefined,
      detectChanges: () => undefined,
      isPlayerStillSelected: () => false,
      getSelectedPlayerKeys: () => [],
    };

    const db = {} as ActivityDbService;
    await new GuardianFirstsLoadService(db).loadGuardianFirsts(host, {
      membershipId: 'gone',
      displayName: 'Gone',
      membershipType: 3,
      game: 'D2',
    } as any);

    expect(map['D2|3|gone']).toBeUndefined();
    expect(aggregate).toEqual([{ type: 'stale' }]);
  });
});