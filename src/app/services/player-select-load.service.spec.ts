import { PlayerSelectLoadHost, PlayerSelectLoadService } from './player-select-load.service';
import { PlayerAccountSyncService } from './player-account-sync.service';

describe('PlayerSelectLoadService', () => {
  it('does not clear selection or date loading when load token is stale', async () => {
    let token = 0;
    let players: any[] = [];
    let dateLoading = true;

    const host: PlayerSelectLoadHost = {
      getSelectedPlayers: () => players,
      setSelectedPlayers: (p) => {
        players = p;
      },
      pushSelectedPlayer: () => undefined,
      getAddMode: () => false,
      setErrorMessage: () => undefined,
      setShowPlatformPicker: () => undefined,
      setSearchPanelExpanded: () => undefined,
      resetSessionForPrimarySelect: () => undefined,
      getPlayerKey: () => 'D2|3|1',
      setSelectedCharacterId: () => undefined,
      clearSelectedCharacterId: () => undefined,
      addSelectedAccount: () => undefined,
      ensureSelectedDate: () => undefined,
      setDateActivityLoading: (v) => {
        dateLoading = v;
      },
      updateLoadingProgress: () => undefined,
      detectChanges: () => undefined,
      seedFetchingProfileStatuses: () => undefined,
      setOverallActivitiesProcessed: () => undefined,
      getSelectedDate: () => '2024-04-23',
      loadAllFilteredActivities: async () => undefined,
      emitStatsDebounce: () => undefined,
      updateUrlForPermalink: () => undefined,
      getActiveTab: () => 'activities',
      syncActiveFirstsGameWithPlayers: () => undefined,
      updatePlatformTabs: () => undefined,
      markSyncedPlayer: () => undefined,
      getFirstFullSyncDone: () => true,
      refreshComputedViews: () => undefined,
      bumpLoadToken: () => ++token,
      getCurrentLoadToken: () => token,
      isD1Player: () => false,
      runWithPlayerSyncLimit: (t) => t(),
      loadCharacterHistory: async () => undefined,
      scheduleAfterBrowseReady: (fn) => fn(),
      loadGuardianFirsts: async () => undefined,
      loadDungeonSoloFirsts: async () => undefined,
      loadTitlesForPlayer: async () => undefined,
      debugPlayerActivities: async () => undefined,
    };

    const sync = {
      syncPlayers: async () => {
        token++;
        throw new Error('fail');
      },
    } as unknown as PlayerAccountSyncService;

    players = [];
    let threw = false;
    try {
      await new PlayerSelectLoadService(sync).selectPlayer(host, {
        membershipId: '1',
        displayName: 'P',
        membershipType: 3,
        game: 'D2',
      } as any);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);

    expect(players.length).toBe(1);
    expect(dateLoading).toBe(true);
  });
});