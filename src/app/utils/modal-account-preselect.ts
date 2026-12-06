import { PlayerSearchDisplay } from '../models/player-search-display.model';

function isPlayable(player: PlayerSearchDisplay): boolean {
  return player.hasGames !== false;
}

/**
 * Preselect playable accounts for the platform picker (GAME_FILTER_SPEC 2.1).
 * Empty Stadia/Epic/etc. stay listed but are not selected.
 * When favorite keys are provided, every playable favorited account in the
 * modal list is selected (never drop a second D1 identity or Xbox D1).
 */
export function preselectDefaultModalAccounts(input: {
  crossSavePlayer: PlayerSearchDisplay | null;
  d1SearchResults: PlayerSearchDisplay[];
  d2SearchResults?: PlayerSearchDisplay[];
  getPlayerKey(player: PlayerSearchDisplay): string;
  /** Canonical `game|membershipType|membershipId` keys for saved favorites. */
  favoriteKeys?: Iterable<string> | null;
}): Set<string> {
  const selected = new Set<string>();
  if (input.crossSavePlayer && isPlayable(input.crossSavePlayer)) {
    selected.add(input.getPlayerKey(input.crossSavePlayer));
  }
  for (const player of input.d2SearchResults || []) {
    if (!isPlayable(player) || player.isCrossSavePrimary) continue;
    selected.add(input.getPlayerKey(player));
  }
  const playableD1 = input.d1SearchResults.filter(isPlayable);
  if (playableD1.length === 1) {
    selected.add(input.getPlayerKey(playableD1[0]));
  } else if (playableD1.length > 1 && input.crossSavePlayer) {
    // Stranger default: one D1 matching the cross-save platform.
    const match = playableD1.find(
      (p) => p.membershipType === input.crossSavePlayer!.membershipType
    );
    if (match) {
      selected.add(input.getPlayerKey(match));
    }
  }

  // Favorites win: every playable favorited key already in the picker is selected.
  const favoriteSet = new Set(input.favoriteKeys || []);
  if (favoriteSet.size) {
    const inModal: PlayerSearchDisplay[] = [];
    if (input.crossSavePlayer) inModal.push(input.crossSavePlayer);
    for (const player of input.d2SearchResults || []) {
      if (!player.isCrossSavePrimary) inModal.push(player);
    }
    inModal.push(...input.d1SearchResults);
    for (const player of inModal) {
      if (!isPlayable(player)) continue;
      const key = input.getPlayerKey(player);
      if (favoriteSet.has(key)) {
        selected.add(key);
      }
    }
  }
  return selected;
}
