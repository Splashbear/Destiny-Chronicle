import { FavoriteAccount } from '../services/activity-db.service';
import { PlayerSearchDisplay } from '../models/player-search-display.model';

/** Flatten cross-save + D2 + D1 search results for the platform picker. */
export function collectModalSearchPlayers(opts: {
  crossSavePlayer: PlayerSearchDisplay | null;
  d2SearchResults: PlayerSearchDisplay[];
  d1SearchResults: PlayerSearchDisplay[];
}): PlayerSearchDisplay[] {
  const all: PlayerSearchDisplay[] = [];
  if (opts.crossSavePlayer) {
    all.push(opts.crossSavePlayer);
  }
  all.push(...opts.d2SearchResults.filter((p) => !p.isCrossSavePrimary));
  all.push(...opts.d1SearchResults);
  return all;
}

/** Players whose keys are in the modal selection set. */
export function filterModalSelectedPlayers(
  all: PlayerSearchDisplay[],
  selectedKeys: Set<string>,
  getPlayerKey: (player: PlayerSearchDisplay) => string
): PlayerSearchDisplay[] {
  return all.filter((player) => selectedKeys.has(getPlayerKey(player)));
}

/** Map a saved favorite into a modal picker row (keyed by game+platform+mid). */
export function favoriteAccountToModalPlayer(fav: FavoriteAccount): PlayerSearchDisplay {
  return {
    membershipId: fav.membershipId,
    membershipType: fav.membershipType,
    displayName: fav.displayName,
    game: fav.game,
    platform: fav.platform,
    // Favorites are presumed playable; empty platforms stay out via hasGames === false.
    hasGames: true,
  } as PlayerSearchDisplay;
}

export interface ModalSearchLists {
  crossSavePlayer: PlayerSearchDisplay | null;
  d2SearchResults: PlayerSearchDisplay[];
  d1SearchResults: PlayerSearchDisplay[];
}

/**
 * Merge playable saved favorites into the picker lists so Load Selected can
 * include a favorite that did not appear in the last search. D1 and D2 never
 * merge; keys stay game|membershipType|membershipId.
 */
export function mergeFavoritesIntoModalSearchLists(
  lists: ModalSearchLists,
  favorites: FavoriteAccount[] | null | undefined,
  getPlayerKey: (player: PlayerSearchDisplay) => string
): ModalSearchLists {
  if (!favorites?.length) {
    return {
      crossSavePlayer: lists.crossSavePlayer,
      d2SearchResults: [...lists.d2SearchResults],
      d1SearchResults: [...lists.d1SearchResults],
    };
  }

  const crossSavePlayer = lists.crossSavePlayer;
  const d2SearchResults = [...lists.d2SearchResults];
  const d1SearchResults = [...lists.d1SearchResults];
  const seen = new Set(
    collectModalSearchPlayers({ crossSavePlayer, d2SearchResults, d1SearchResults }).map(
      getPlayerKey
    )
  );

  for (const fav of favorites) {
    if (!fav?.membershipId || (fav.game !== 'D1' && fav.game !== 'D2')) continue;
    const row = favoriteAccountToModalPlayer(fav);
    if (row.hasGames === false) continue;
    const key = getPlayerKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    if (fav.game === 'D1') {
      d1SearchResults.push(row);
    } else {
      d2SearchResults.push(row);
    }
  }

  return { crossSavePlayer, d2SearchResults, d1SearchResults };
}
