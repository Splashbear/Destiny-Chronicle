import { preselectDefaultModalAccounts } from './modal-account-preselect';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { canonicalAccountKey } from './account-key';
import {
  collectModalSearchPlayers,
  filterModalSelectedPlayers,
  mergeFavoritesIntoModalSearchLists,
} from './modal-search-players';
import { FavoriteAccount } from '../services/activity-db.service';

function player(
  partial: Partial<PlayerSearchDisplay> & {
    membershipId: string;
    membershipType: number;
    game: 'D1' | 'D2';
  }
): PlayerSearchDisplay {
  return {
    displayName: partial.displayName || 'Splashbear',
    platform: partial.platform || 'PSN',
    hasGames: true,
    ...partial,
  } as PlayerSearchDisplay;
}

function key(p: PlayerSearchDisplay): string {
  return canonicalAccountKey(p);
}

function fav(
  partial: Partial<FavoriteAccount> & {
    membershipId: string;
    membershipType: number;
    game: 'D1' | 'D2';
  }
): FavoriteAccount {
  return {
    displayName: partial.displayName || 'Splashbear',
    platform: partial.platform || 'PSN',
    lastUpdated: '2026-01-01T00:00:00Z',
    compositeKey: canonicalAccountKey(partial),
    ...partial,
  };
}

describe('preselectDefaultModalAccounts — favorites', () => {
  const d2Psn = player({
    membershipId: '111',
    membershipType: 2,
    game: 'D2',
    platform: 'PSN',
    isCrossSavePrimary: true,
    displayName: 'Splashbear',
  });
  const d2Steam = player({
    membershipId: '222',
    membershipType: 3,
    game: 'D2',
    platform: 'Steam',
    displayName: 'Splashbear',
  });
  const d2Xbox = player({
    membershipId: '333',
    membershipType: 1,
    game: 'D2',
    platform: 'Xbox',
    displayName: 'Splashbear',
  });
  const d1PsnA = player({
    membershipId: '111',
    membershipType: 2,
    game: 'D1',
    platform: 'PSN',
    displayName: 'Splashbear',
  });
  const d1Xbox = player({
    membershipId: '444',
    membershipType: 1,
    game: 'D1',
    platform: 'Xbox',
    displayName: 'Splashbear',
  });
  const d1PsnB = player({
    membershipId: '555',
    membershipType: 2,
    game: 'D1',
    platform: 'PSN',
    displayName: 'Puddlecubs',
  });

  it('selects all six mixed favorited keys without collapsing by display name', () => {
    const favoriteKeys = [d2Psn, d2Steam, d2Xbox, d1PsnA, d1Xbox, d1PsnB].map(key);
    const selected = preselectDefaultModalAccounts({
      crossSavePlayer: d2Psn,
      d2SearchResults: [d2Psn, d2Steam, d2Xbox],
      d1SearchResults: [d1PsnA, d1Xbox, d1PsnB],
      getPlayerKey: key,
      favoriteKeys,
    });
    expect([...selected].sort()).toEqual([...favoriteKeys].sort());
    expect(selected.size).toBe(6);
  });

  it('without favorites may still pick one D1 by cross-save platform', () => {
    const selected = preselectDefaultModalAccounts({
      crossSavePlayer: d2Psn,
      d2SearchResults: [d2Psn, d2Steam, d2Xbox],
      d1SearchResults: [d1PsnA, d1Xbox, d1PsnB],
      getPlayerKey: key,
    });
    expect(selected.has(key(d2Psn))).toBe(true);
    expect(selected.has(key(d2Steam))).toBe(true);
    expect(selected.has(key(d2Xbox))).toBe(true);
    expect(selected.has(key(d1PsnA))).toBe(true);
    expect(selected.has(key(d1Xbox))).toBe(false);
    expect(selected.has(key(d1PsnB))).toBe(false);
  });

  it('does not select hasGames === false; D1/D2 sharing a mid stay two keys', () => {
    const emptyStadia = player({
      membershipId: '999',
      membershipType: 5,
      game: 'D2',
      platform: 'Stadia',
      hasGames: false,
    });
    const favoriteKeys = [key(d1PsnA), key(d2Psn), key(emptyStadia)];
    const selected = preselectDefaultModalAccounts({
      crossSavePlayer: d2Psn,
      d2SearchResults: [d2Psn, emptyStadia],
      d1SearchResults: [d1PsnA],
      getPlayerKey: key,
      favoriteKeys,
    });
    expect(selected.has(key(emptyStadia))).toBe(false);
    expect(selected.has(key(d1PsnA))).toBe(true);
    expect(selected.has(key(d2Psn))).toBe(true);
    expect(key(d1PsnA)).not.toBe(key(d2Psn));
  });
});

describe('mergeFavoritesIntoModalSearchLists', () => {
  it('injects a saved D1 favorite missing from the last search', () => {
    const d2 = player({
      membershipId: '111',
      membershipType: 2,
      game: 'D2',
      isCrossSavePrimary: true,
    });
    const missingD1 = fav({
      membershipId: '555',
      membershipType: 2,
      game: 'D1',
      displayName: 'Puddlecubs',
      platform: 'PSN',
    });
    const merged = mergeFavoritesIntoModalSearchLists(
      {
        crossSavePlayer: d2,
        d2SearchResults: [d2],
        d1SearchResults: [],
      },
      [missingD1],
      key
    );
    expect(merged.d1SearchResults.map((p) => key(p))).toEqual([key(missingD1 as any)]);
    const all = collectModalSearchPlayers(merged);
    const selected = preselectDefaultModalAccounts({
      ...merged,
      getPlayerKey: key,
      favoriteKeys: [key(d2), key(missingD1 as any)],
    });
    const loaded = filterModalSelectedPlayers(all, selected, key);
    expect(loaded.map(key).sort()).toEqual([key(d2), key(missingD1 as any)].sort());
  });
});
