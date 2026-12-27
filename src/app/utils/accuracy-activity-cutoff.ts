/**
 * Accuracy baseline cutoff.
 * Activities, activity time, and Played With count only games whose start is
 * strictly before `activityCutoffUtc`. Bungie profile minutes have no game start
 * and are not filtered here.
 */

/** True when the row started before the cutoff. Rows with no start stay in. */
export function activityStartedBefore(row: { period?: string } | null | undefined, cutoffUtc: string): boolean {
  const cutoffMs = Date.parse(cutoffUtc);
  if (!Number.isFinite(cutoffMs)) return true;
  const raw = row?.period;
  if (raw == null || String(raw).trim() === '') return true;
  const started = Date.parse(String(raw));
  if (!Number.isFinite(started)) return true;
  return started < cutoffMs;
}

export function filterActivitiesStartedBefore<T extends { period?: string }>(
  rows: readonly T[],
  cutoffUtc: string | undefined
): T[] {
  if (!cutoffUtc) return [...rows];
  return rows.filter((row) => activityStartedBefore(row, cutoffUtc));
}

export interface PlayedWithPartnerCount {
  membershipId?: string;
  displayName?: string;
  activitiesTogether?: number;
  lastPlayedTogether?: string;
}

export interface CutoffRoster {
  /** Game start, UTC. */
  period: string;
  /** Partner membership ids on that roster. */
  membershipIds: readonly string[];
}

/**
 * Remove post-cutoff games from Played With partner counts.
 * A game is subtracted only when that partner's lastPlayedTogether is at or
 * after the game start, so a summary that has not ingested the game yet is left alone.
 */
export function partnersBeforeCutoff(
  partners: readonly PlayedWithPartnerCount[],
  rosters: readonly CutoffRoster[]
): Array<{ membershipId: string; displayName: string; activitiesTogether: number }> {
  return partners
    .map((p) => {
      const membershipId = String(p.membershipId || '').trim();
      const lastMs = Date.parse(String(p.lastPlayedTogether || ''));
      let drop = 0;
      if (membershipId && Number.isFinite(lastMs)) {
        for (const roster of rosters) {
          const started = Date.parse(roster.period);
          if (!Number.isFinite(started) || lastMs < started) continue;
          const ids = new Set(roster.membershipIds.map((id) => String(id || '').trim()).filter(Boolean));
          if (ids.has(membershipId)) drop += 1;
        }
      }
      return {
        membershipId,
        displayName: String(p.displayName || ''),
        activitiesTogether: Math.max(0, (Number(p.activitiesTogether) || 0) - drop),
      };
    })
    .filter((p) => p.activitiesTogether > 0);
}
