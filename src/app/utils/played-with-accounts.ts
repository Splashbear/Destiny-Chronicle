import { parseAccountKey } from './account-key';

export interface PlayedWithAccountChoice {
  id: string;
  label: string;
  membershipType?: number;
}

/**
 * Map header account-card keys onto a Played With dropdown membership id.
 * Empty keys = no card filter (leave the current dropdown alone).
 * Prefers the current id when it is still among the selected cards for `game`.
 */
export function playedWithMembershipIdFromAccountKeys(
  accountKeys: readonly string[] | null | undefined,
  accounts: readonly PlayedWithAccountChoice[] | null | undefined,
  currentId: string | null | undefined,
  game: 'D1' | 'D2' = 'D2'
): string | null {
  return playedWithAccountFromAccountKeys(accountKeys, accounts, currentId ? { id: currentId } : null, game)?.id ?? null;
}

/** Account-card selection. Destiny 1 matches platform as well as membership id. */
export function playedWithAccountFromAccountKeys(
  accountKeys: readonly string[] | null | undefined,
  accounts: readonly PlayedWithAccountChoice[] | null | undefined,
  current: Pick<PlayedWithAccountChoice, 'id' | 'membershipType'> | null | undefined,
  game: 'D1' | 'D2' = 'D2'
): PlayedWithAccountChoice | null {
  if (!accountKeys?.length || !accounts?.length) {
    return null;
  }
  const selected: Array<{ membershipId: string; membershipType: number }> = [];
  for (const key of accountKeys) {
    const parsed = parseAccountKey(key);
    if (parsed?.game === game && parsed.membershipId) {
      selected.push({ membershipId: parsed.membershipId, membershipType: parsed.membershipType });
    }
  }
  if (!selected.length) {
    return null;
  }
  const matching = accounts.filter(account => selected.some(card =>
    card.membershipId === account.id &&
    (game !== 'D1' || account.membershipType == null || card.membershipType === account.membershipType)
  ));
  if (!matching.length) {
    return null;
  }
  if (current) {
    const kept = matching.find(account =>
      account.id === current.id &&
      (game !== 'D1' || current.membershipType == null || account.membershipType == null || account.membershipType === current.membershipType)
    );
    if (kept) {
      return kept;
    }
  }
  return matching[0];
}

/** Destiny 2 profiles for the Played With account menu. A Destiny 1-only membership is omitted; a shared id stays when a Destiny 2 profile is loaded. */
export function d2PlayedWithAccounts(
  players: readonly {
    membershipId?: string | null;
    game?: string | null;
    displayName?: string | null;
    platform?: string | null;
  }[] | null | undefined
): PlayedWithAccountChoice[] {
  return playedWithAccountsForGame(players, 'D2');
}

/**
 * Destiny 1 profiles for the Played With account menu.
 * Keyed by membership id; platform stays in the label so same-named accounts stay distinct.
 * Only shown when the API reports D1 Played With available (roots configured).
 */
export function d1PlayedWithAccounts(
  players: readonly {
    membershipId?: string | null;
    membershipType?: number | null;
    game?: string | null;
    displayName?: string | null;
    platform?: string | null;
  }[] | null | undefined
): PlayedWithAccountChoice[] {
  return playedWithAccountsForGame(players, 'D1');
}

function playedWithAccountsForGame(
  players: readonly {
    membershipId?: string | null;
    membershipType?: number | null;
    game?: string | null;
    displayName?: string | null;
    platform?: string | null;
  }[] | null | undefined,
  game: 'D1' | 'D2'
): PlayedWithAccountChoice[] {
  const seen = new Set<string>();
  const accounts: PlayedWithAccountChoice[] = [];
  for (const player of players || []) {
    const id = String(player?.membershipId || '');
    const type = Number(player.membershipType);
    // Destiny 1 keeps the same membership id on two platforms separate.
    const seenKey = game === 'D1' && Number.isInteger(type) && type >= 1 && type <= 6 ? `${type}:${id}` : id;
    if (player?.game !== game || !id || seen.has(seenKey)) {
      continue;
    }
    seen.add(seenKey);
    const name = (player.displayName || '').trim() || `Account …${id.slice(-4)}`;
    const platform = (player.platform || '').trim();
    const label = platform ? `${name} (${platform})` : name;
    if (game === 'D1' && Number.isInteger(type) && type >= 1 && type <= 6) {
      accounts.push({ id, label, membershipType: type });
    } else {
      accounts.push({ id, label });
    }
  }
  return accounts;
}

/** Dropdown value. Destiny 1 includes the platform so the same membership id on two platforms stays distinct. */
export function playedWithAccountValue(account: PlayedWithAccountChoice, game: 'D1' | 'D2' = 'D2'): string {
  return game === 'D1' && account.membershipType != null
    ? `${account.membershipType}:${account.id}`
    : account.id;
}

/** Membership ids Played With may request. */
export function d2PlayedWithMembershipIds(
  players: readonly { membershipId?: string | null; game?: string | null }[] | null | undefined
): string[] {
  return d2PlayedWithAccounts(players).map(account => account.id);
}

export function d1PlayedWithMembershipIds(
  players: readonly { membershipId?: string | null; game?: string | null }[] | null | undefined
): string[] {
  return d1PlayedWithAccounts(players).map(account => account.id);
}
