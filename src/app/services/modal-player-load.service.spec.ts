import { ModalPlayerLoadService, ModalPlayerLoadHost } from './modal-player-load.service';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { canonicalAccountKey } from '../utils/account-key';

function player(
  partial: Partial<PlayerSearchDisplay> & {
    membershipId: string;
    membershipType: number;
    game: 'D1' | 'D2';
  }
): PlayerSearchDisplay {
  return {
    displayName: partial.displayName || 'P',
    platform: partial.platform || 'PSN',
    hasGames: true,
    ...partial,
  } as PlayerSearchDisplay;
}

describe('ModalPlayerLoadService', () => {
  it('loads all six selected keys without silently dropping any', async () => {
    const six = [
      player({ membershipId: '111', membershipType: 2, game: 'D2', isCrossSavePrimary: true }),
      player({ membershipId: '222', membershipType: 3, game: 'D2' }),
      player({ membershipId: '333', membershipType: 1, game: 'D2' }),
      player({ membershipId: '111', membershipType: 2, game: 'D1', displayName: 'Splashbear' }),
      player({ membershipId: '444', membershipType: 1, game: 'D1' }),
      player({ membershipId: '555', membershipType: 2, game: 'D1', displayName: 'Puddlecubs' }),
    ];
    const keys = new Set(six.map(canonicalAccountKey));
    const selected: string[] = [];
    const appended: string[] = [];
    let terminalized = false;
    let revealed = false;

    const host: ModalPlayerLoadHost = {
      collectAllModalPlayers: () => six,
      getModalSelectedPlayers: () => keys,
      getPlayerKey: canonicalAccountKey,
      setErrorMessage: () => undefined,
      selectPlayer: async (p) => {
        selected.push(canonicalAccountKey(p as PlayerSearchDisplay));
      },
      appendPlayer: async (p) => {
        appended.push(canonicalAccountKey(p));
      },
      setShowPlatformPicker: () => undefined,
      getSelectedDate: () => '',
      loadAllFilteredActivities: async () => undefined,
      calculateAccountStats: async () => undefined,
      clearModalSelectedPlayers: () => undefined,
      setSearchPanelExpanded: () => undefined,
      detectChanges: () => undefined,
      beginDecryptBatchHold: () => undefined,
      endDecryptBatchHold: () => undefined,
      seedFetchingProfileStatuses: () => undefined,
      terminalizeOrphanFetchingStatuses: () => {
        terminalized = true;
      },
      tryRevealDecryptLanding: () => {
        revealed = true;
      },
    };

    await new ModalPlayerLoadService().loadSelectedPlayers(host);
    expect(selected.length).toBe(1);
    expect(appended.length).toBe(5);
    expect([selected[0], ...appended].sort()).toEqual([...keys].sort());
    expect(terminalized).toBe(true);
    expect(revealed).toBe(true);
  });
});
