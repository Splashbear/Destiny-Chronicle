/**
 * Social hubs are valid archive rows but off-focus (Bungie history never lists them).
 * Exclude from player-activity lists, coverage checks, and clear/completion-oriented counts.
 * Social-space TIME still counts toward orbit/social totals on the site.
 *
 * Rule: mode === 40 (Social), OR a known D1 social hash (any mode), OR mode === 0 with a
 * known D2 hub hash, OR (when a definition name is supplied) an exact social-space name.
 * Mode 0 alone is NOT social.
 */

import {
  D1_SOCIAL_ACTIVITY_HASHES_LIST,
  D1_SOCIAL_EXACT_NAMES,
} from './d1-social-hubs-data';

export { D1_SOCIAL_EXACT_NAMES };

/**
 * D1 Tower / Vestian Outpost / Tower-like spaces.
 * Treated as social regardless of mode — keep in DB, exclude from lists/game counts.
 */
export const D1_SOCIAL_ACTIVITY_HASHES: ReadonlySet<number> = new Set(
  D1_SOCIAL_ACTIVITY_HASHES_LIST
);

const D1_SOCIAL_NAME_SET: ReadonlySet<string> = new Set(
  D1_SOCIAL_EXACT_NAMES.map((n) => n.trim().toLowerCase())
);

/** Activity hashes for mode-0 hub visits (and known Tower variants). */
export const SOCIAL_HUB_ACTIVITY_HASHES: ReadonlySet<number> = new Set([
  3737830648, // Tower
  2728138991, // Tower (variant)
  1771176108, // The Last City
  2081550970, // The Enclave
  3449580079, // Hall of Champions
  2565561509, // Xur's Treasure Hoard
  330545737, // The Farm
  3053411168, // Last City: Eliksni Quarter
  // Blank-named def with directActivityModeType=40 / Social mode hash (often stored as mode 0)
  1202765834,
  ...D1_SOCIAL_ACTIVITY_HASHES_LIST,
]);

export interface SocialHubLike {
  mode?: number | null;
  activity_hash?: number | null;
  activityHash?: number | null;
  /**
   * Manifest activity name when already resolved (exact whole-name match only).
   * Do not use a generic `name` field — archive rows may carry unrelated names.
   */
  activityName?: string | null;
}

/** Exact whole-name match against known D1 social spaces (case-insensitive). */
export function isD1SocialExactName(name: string | null | undefined): boolean {
  const n = String(name || '').trim().toLowerCase();
  return !!n && D1_SOCIAL_NAME_SET.has(n);
}

/** True if this row is a social hub visit (mode 40, D1 Tower hash, mode-0 hub hash, or exact social name). */
export function isSocialHubActivity(row: SocialHubLike): boolean {
  const hash = Number(row.activity_hash ?? row.activityHash ?? NaN);
  if (Number.isFinite(hash) && D1_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
  const mode = Number(row.mode ?? NaN);
  if (mode === 40) return true;
  if (row.activityName != null && isD1SocialExactName(row.activityName)) return true;
  if (mode !== 0) return false;
  return Number.isFinite(hash) && SOCIAL_HUB_ACTIVITY_HASHES.has(hash);
}

/** Drop hub rows; returns kept + how many were excluded. */
export function filterSocialHubs<T extends SocialHubLike>(
  rows: T[]
): { kept: T[]; excluded: number } {
  const kept: T[] = [];
  let excluded = 0;
  for (const row of rows) {
    if (isSocialHubActivity(row)) excluded++;
    else kept.push(row);
  }
  return { kept, excluded };
}
