/**
 * Social hubs are valid archive rows but off-focus (Bungie history never lists them).
 * Exclude from player-activity lists, coverage checks, and clear/completion-oriented counts.
 * Social-space TIME still counts toward orbit/social totals on the site.
 *
 * D2 rule matches the site after PR #220: mode === 40, OR the activity hash is on the
 * committed D2 social-definition list (Social type / mode-40 def), whatever the stored mode.
 * D1 rule is unchanged: known D1 social hashes in any mode, plus exact D1 social names.
 * Mode 0 alone is NOT social.
 */

import {
  D1_SOCIAL_ACTIVITY_HASHES_LIST,
  D1_SOCIAL_EXACT_NAMES,
} from './d1-social-hubs-data';
import { D2_SOCIAL_ACTIVITY_HASHES_LIST } from './d2-social-spaces-data';

export { D1_SOCIAL_EXACT_NAMES };
export { D2_SOCIAL_ACTIVITY_TYPE_HASH } from './d2-social-spaces-data';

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

/**
 * D2 hashes whose manifest definition is a social space under the site #220 rule.
 * Applied whatever the stored mode. Regenerated from a local DestinyActivityDefinition cache.
 */
export const D2_SOCIAL_ACTIVITY_HASHES: ReadonlySet<number> = new Set([
  ...D2_SOCIAL_ACTIVITY_HASHES_LIST,
  // Manifest mode is Patrol / type Explore, but this hub must never count.
  2565561509, // Xûr's Treasure Hoard
  // Tower. Retired and story-tagged hashes are stored as mode 2.
  2702476101,
  3828168919,
  // The Farm. Retired hashes are stored as mode 2.
  2183066491,
  2266954523,
  3897198695,
  // Unnamed social spaces whose definitions used mode 40; history stores mode 2.
  3110454173,
  279880503,
  3826922396,
  3864493198,
  // The Lighthouse reward space. Not Lighthouse Simulation.
  625845730,
  2631170088,
  // The Third Spire.
  719906507,
]);

export type SocialGame = 'D1' | 'D2';

export interface SocialHubLike {
  mode?: number | null;
  activity_hash?: number | null;
  activityHash?: number | null;
  /**
   * Manifest activity name when already resolved (exact whole-name match only).
   * Do not use a generic `name` field — archive rows may carry unrelated names.
   */
  activityName?: string | null;
  /** When set, only that game's social rule applies. D1 and D2 lists are never merged. */
  game?: SocialGame | null;
}

/** Exact whole-name match against known D1 social spaces (case-insensitive). */
export function isD1SocialExactName(name: string | null | undefined): boolean {
  const n = String(name || '').trim().toLowerCase();
  return !!n && D1_SOCIAL_NAME_SET.has(n);
}

/**
 * Old API rule (pre-#220 parity): mode 40, D1 social hash/name, or mode 0 with a
 * short known hub hash list. Used only to detect summaries the new rule changes.
 */
const LEGACY_MODE0_HUB_HASHES: ReadonlySet<number> = new Set([
  3737830648, // Tower
  2728138991, // Tower (variant)
  1771176108, // The Last City
  2081550970, // The Enclave
  3449580079, // Hall of Champions
  2565561509, // Xûr's Treasure Hoard
  330545737, // The Farm
  3053411168, // Last City: Eliksni Quarter
  1202765834, // blank social-mode def
  ...D1_SOCIAL_ACTIVITY_HASHES_LIST,
]);

export function isLegacySocialHubActivity(row: SocialHubLike): boolean {
  const hash = Number(row.activity_hash ?? row.activityHash ?? NaN);
  if (Number.isFinite(hash) && D1_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
  const mode = Number(row.mode ?? NaN);
  if (mode === 40) return true;
  if (row.activityName != null && isD1SocialExactName(row.activityName)) return true;
  if (mode !== 0) return false;
  return Number.isFinite(hash) && LEGACY_MODE0_HUB_HASHES.has(hash);
}

/**
 * True if this row is a social hub visit.
 * D2: isD2SocialSpace hash list (D2_SOCIAL_ACTIVITY_HASHES) in any stored mode, or mode 40.
 * D1: D1_SOCIAL_ACTIVITY_HASHES in any stored mode, mode 40, or exact D1 social name.
 * Pass game so a D1 row is never judged with the D2 list, and a D2 row is never judged with the D1 list.
 * When game is omitted, row.game is used when present. Callers with no game keep the previous
 * combined check so activity-list rows that lack a game tag stay filtered.
 *
 * TODO: remove the merged D1+D2 fallback once these callers pass a game:
 * - filterSocialHubs in this file
 * - socialRuleChanged in played-with-social-rebuild.ts
 */
export function isSocialHubActivity(row: SocialHubLike, game?: SocialGame): boolean {
  const resolved = game ?? (row.game === 'D1' || row.game === 'D2' ? row.game : undefined);
  const hash = Number(row.activity_hash ?? row.activityHash ?? NaN);
  const mode = Number(row.mode ?? NaN);
  if (resolved === 'D1') {
    if (Number.isFinite(hash) && D1_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
    if (mode === 40) return true;
    if (row.activityName != null && isD1SocialExactName(row.activityName)) return true;
    return false;
  }
  if (resolved === 'D2') {
    if (Number.isFinite(hash) && D2_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
    if (mode === 40) return true;
    return false;
  }
  if (Number.isFinite(hash) && D1_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
  if (Number.isFinite(hash) && D2_SOCIAL_ACTIVITY_HASHES.has(hash)) return true;
  if (mode === 40) return true;
  if (row.activityName != null && isD1SocialExactName(row.activityName)) return true;
  return false;
}

/** Drop hub rows; returns kept + how many were excluded. Uses each row's game when present. */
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
