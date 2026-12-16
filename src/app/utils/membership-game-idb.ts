/**
 * IndexedDB activity reads must key by membershipId + game.
 * D1 and D2 share membership IDs on PSN/Xbox.
 */

/** Untagged legacy rows count as D1 only; D2 requires an explicit tag. */
export function activityMatchesMembershipGame(
  row: { game?: string | null },
  game: 'D1' | 'D2'
): boolean {
  if (row.game === game) return true;
  if (game === 'D1' && (row.game == null || row.game === '')) return true;
  return false;
}

/** Filter stored rows for one membershipId + game (pure; used by tests + callers). */
export function filterActivitiesForMembershipGame<T extends { membershipId?: string; game?: string | null }>(
  rows: readonly T[],
  membershipId: string,
  game: 'D1' | 'D2'
): T[] {
  return rows.filter(
    row => String(row.membershipId) === String(membershipId) && activityMatchesMembershipGame(row, game)
  );
}
