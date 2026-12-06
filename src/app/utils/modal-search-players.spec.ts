import {
  collectModalSearchPlayers,
  filterModalSelectedPlayers,
  mergeFavoritesIntoModalSearchLists,
} from './modal-search-players';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { canonicalAccountKey } from './account-key';

function player(
  partial: Partial<PlayerSearchDisplay> & { membershipId: string }
): PlayerSearchDisplay {
  return {
    displayName: 'P',
    membershipType: 2,
    game: 'D2',
    platform: 'PSN',
    ...partial,
  } as PlayerSearchDisplay;
}

describe('modal-search-players', () => {
  it('collects cross-save, non-primary D2, and D1', () => {
    const cross = player({ membershipId: '1', isCrossSavePrimary: true });
    const d2 = player({ membershipId: '2' });
    const d1 = player({ membershipId: '3', game: 'D1' });
    const all = collectModalSearchPlayers({
      crossSavePlayer: cross,
      d2SearchResults: [cross, d2],
      d1SearchResults: [d1],
    });
    expect(all.map((p) => p.membershipId)).toEqual(['1', '2', '3']);
  });

  it('filters by selected keys', () => {
    const a = player({ membershipId: 'a' });
    const b = player({ membershipId: 'b' });
    const keys = new Set(['D2|a']);
    const filtered = filterModalSelectedPlayers([a, b], keys, (p) => `D2|${p.membershipId}`);
    expect(filtered).toEqual([a]);
  });

  it('merges a playable D1 favorite missing from search without name-dedupe', () => {
    const cross = player({
      membershipId: '111',
      membershipType: 2,
      game: 'D2',
      isCrossSavePrimary: true,
      displayName: 'Splashbear',
    });
    const merged = mergeFavoritesIntoModalSearchLists(
      { crossSavePlayer: cross, d2SearchResults: [cross], d1SearchResults: [] },
      [
        {
          membershipId: '555',
          membershipType: 2,
          game: 'D1',
          displayName: 'Puddlecubs',
          platform: 'PSN',
          lastUpdated: '2026-01-01',
          compositeKey: 'D1|2|555',
        },
      ],
      canonicalAccountKey
    );
    expect(merged.d1SearchResults.length).toBe(1);
    expect(canonicalAccountKey(merged.d1SearchResults[0])).toBe('D1|2|555');
  });
});
