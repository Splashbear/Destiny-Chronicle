import { canonicalAccountKey } from './account-key';
import { getCharacterId } from './character-profile';
import { classFromProfileCharacter } from './heatmap-filters';

/** Account identity used to key loaded character lists. Never a display name. */
export interface ClassLookupAccount {
  game?: string;
  membershipType?: number | string | null;
  membershipId?: string | number | null;
}

export interface ClassLookupActivity {
  characterId?: string | number | null;
  membershipId?: string | number | null;
  membershipType?: number | string | null;
  game?: string | null;
  characterClass?: string;
}

function gameOf(game: string | null | undefined, fallback: 'D1' | 'D2'): 'D1' | 'D2' {
  if (game === 'D1') return 'D1';
  if (game === 'D2') return 'D2';
  return fallback;
}

/**
 * Class for one activity from the already-loaded character list of its own account.
 * The list is chosen by canonical account key (game|membershipType|membershipId), so the same
 * characterId on another game, platform, or account can never supply the class.
 * Returns undefined when the character is not in that list (for example a deleted character),
 * and the caller then falls back to the PGCR lookup.
 */
export function resolveClassFromLoadedCharacters(
  activity: ClassLookupActivity,
  account: ClassLookupAccount,
  charactersByAccount: Record<string, readonly unknown[] | undefined>
): string | undefined {
  const rawChar = activity.characterId;
  if (rawChar === undefined || rawChar === null || rawChar === '') return undefined;
  const charId = String(rawChar);

  const accountGame: 'D1' | 'D2' = account.game === 'D1' ? 'D1' : 'D2';
  if (activity.game && gameOf(activity.game, accountGame) !== accountGame) return undefined;
  if (
    activity.membershipId !== undefined &&
    activity.membershipId !== null &&
    String(activity.membershipId) !== String(account.membershipId ?? '')
  ) {
    return undefined;
  }
  if (
    activity.membershipType !== undefined &&
    activity.membershipType !== null &&
    Number(activity.membershipType) !== Number(account.membershipType ?? 0)
  ) {
    return undefined;
  }

  const key = canonicalAccountKey({
    game: accountGame,
    membershipType: account.membershipType,
    membershipId: account.membershipId,
  });
  const chars = charactersByAccount[key] || [];
  for (const ch of chars) {
    if (getCharacterId(ch) !== charId) continue;
    const cls = classFromProfileCharacter(ch);
    if (cls && cls !== 'Unknown') return cls;
    return undefined;
  }
  return undefined;
}
