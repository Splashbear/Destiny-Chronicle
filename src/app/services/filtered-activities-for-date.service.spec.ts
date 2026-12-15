import { FilteredActivitiesForDateService } from './filtered-activities-for-date.service';

describe('FilteredActivitiesForDateService', () => {
  it('does not write filtered list when load token is stale', async () => {
    let token = 1;
    let written: unknown[] | null = [{ stale: true }];

    const host = {
      getSelectedDate: () => '2024-04-23',
      getSelectedPlayers: () => [
        { membershipId: 'm', membershipType: 3, displayName: 'P', platform: 'Steam', game: 'D2' },
      ],
      getSelectedActivityType: () => ({ label: 'All' }),
      getCacheEntry: () => undefined,
      setCacheEntry: () => undefined,
      isFirstFullSyncDone: () => true,
      getCharacterIdsForPlayer: () => ['c'],
      fetchActivitiesForCharacters: async () => {
        await new Promise((r) => setTimeout(r, 5));
        return [
          {
            membershipId: 'm',
            period: '2024-04-23T12:00:00Z',
            activityDetails: { instanceId: '1', referenceId: 1, mode: 4 },
          },
        ];
      },
      getManifest: () => ({
        getActivityType: () => 'raid',
        getActivityName: () => 'R',
        getActivityIcon: () => '',
      }),
      setFilteredActivitiesForDate: (list: unknown[]) => {
        written = list;
      },
      computeAccountStats: () => undefined,
      getCurrentLoadToken: () => token,
    };

    const svc = new FilteredActivitiesForDateService();
    const promise = svc.getAllFilteredActivitiesForDate(host as any, true);
    await new Promise((r) => setTimeout(r, 0));
    token = 2;
    const result = await promise;

    expect(result).toEqual([]);
    expect(written).toEqual([{ stale: true }]);
  });
});