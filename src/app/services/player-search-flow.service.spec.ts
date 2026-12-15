import { PlayerSearchFlowHost, PlayerSearchFlowService } from './player-search-flow.service';
import { PlayerSearchQueryService } from './player-search-query.service';
import { SearchAccountPlayService } from './search-account-play.service';

describe('PlayerSearchFlowService', () => {
  let gen = 0;
  let loading = false;
  let d2: any[] = [{ membershipId: '1', displayName: 'A' }];
  let selected: any = null;

  const host: PlayerSearchFlowHost = {
    isOfflineArchiveMode: () => false,
    offlineSearchDisabledMessage: () => '',
    isProfileLoadBusy: () => false,
    stopProfileLoading: () => undefined,
    setShowFavoritesLoadPrompt: () => undefined,
    getSearchUsername: () => '12345678901234567',
    setSearchUsername: () => undefined,
    getSearchChips: () => [],
    setSearchChips: () => undefined,
    setErrorMessage: () => undefined,
    getAddMode: () => false,
    clearForReplaceSearch: async () => undefined,
    resetSearchResultLists: () => {
      d2 = [];
    },
    setSearchLoading: (v) => {
      loading = v;
    },
    clearSearchErrorMap: () => undefined,
    detectChanges: () => undefined,
    applySearchBundle: () => {
      d2 = [{ membershipId: '1', displayName: 'A' }];
    },
    selectPlayer: async (p) => {
      selected = p;
    },
    getD1SearchResults: () => [],
    setD1SearchResults: () => undefined,
    getD2SearchResults: () => d2,
    setD2SearchResults: (p) => {
      d2 = p;
    },
    pushD2SearchResults: () => undefined,
    pushD1SearchResults: () => undefined,
    getCrossSavePlayer: () => null,
    setCrossSavePlayer: () => undefined,
    openPlatformPicker: () => undefined,
    focusSearchModal: () => undefined,
    setAddMode: () => undefined,
    beginSearchGeneration: () => ++gen,
    getSearchGeneration: () => gen,
  };

  it('skips selectPlayer when search generation moved on', async () => {
    const query = {
      lookupMembershipId: async () => ({
        ok: true,
        bundle: { d1: [], d2: [{ membershipId: '1' }], crossSave: null },
      }),
    } as unknown as PlayerSearchQueryService;
    const enrich = {
      enrichSearchAccounts: async (x: any) => x,
    } as unknown as SearchAccountPlayService;
    const svc = new PlayerSearchFlowService(query, enrich);

    const lookup = query.lookupMembershipId;
    query.lookupMembershipId = async (id) => {
      gen++;
      return lookup(id);
    };

    selected = null;
    loading = true;
    await svc.addPlayer(host);
    expect(selected).toBeNull();
    // Stale generation must not clear the spinner for a newer search.
    expect(loading).toBe(true);
  });
});