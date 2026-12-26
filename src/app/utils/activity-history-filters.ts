/**
 * Activity history helpers shared by the Bungie and archive load paths.
 *
 * Goal: show every activity Bungie has a report for, except social spaces
 * (Tower, Farm, Reef and other hubs). Social is identified from the activity
 * mode / hash list / definition name (exact whole-name only) — never from a
 * longer display string that merely contains "Tower".
 * Social-space TIME still counts toward orbit/social totals.
 */

import {
  D1_SOCIAL_ACTIVITY_HASHES_LIST,
  D1_SOCIAL_EXACT_NAMES,
} from './d1-social-hubs-data';

/** DestinyActivityModeType.Social (D2). */
export const SOCIAL_ACTIVITY_MODE = 40;

/**
 * DestinyActivityTypeDefinition hash whose name is Social.
 * D2 hubs such as Tharsis Outpost use this type while directActivityModeType stays 6.
 */
export const D2_SOCIAL_ACTIVITY_TYPE_HASH = 4151112093;

/**
 * D2 activity hashes that are social spaces even when the manifest mode is not Social.
 * Xûr's Treasure Hoard is stored as mode 0 and tagged Explore / Patrol.
 */
export const D2_SOCIAL_ACTIVITY_HASHES: ReadonlySet<string> = new Set([
  '2565561509', // Xûr's Treasure Hoard
  // Tower. Retired and story-tagged hashes are stored as mode 2.
  '2702476101',
  '3828168919',
  // The Farm. Retired hashes are stored as mode 2.
  '2183066491',
  '2266954523',
  '3897198695',
  // Unnamed social spaces whose definitions used mode 40; history stores mode 2.
  '3110454173',
  '279880503',
  '3826922396',
  '3864493198',
  // The Lighthouse reward space. Not Lighthouse Simulation.
  '625845730',
  '2631170088',
  // The Third Spire.
  '719906507',
]);

export { D1_SOCIAL_EXACT_NAMES };

/**
 * D1 Tower / Vestian Outpost / Tower-like hashes (parity with api-server social-hubs).
 * Keep rows in DB; exclude from game counts, heatmap, On This Day, Played With.
 */
export const D1_SOCIAL_ACTIVITY_HASHES: ReadonlySet<string> = new Set(
  D1_SOCIAL_ACTIVITY_HASHES_LIST.map(String)
);

const D1_SOCIAL_NAME_SET: ReadonlySet<string> = new Set(
  D1_SOCIAL_EXACT_NAMES.map(n => n.trim().toLowerCase())
);

/**
 * D1 activity history modes to page. Mode 0 (None) returns every activity in
 * one request; the old [2, 6, 4] list only fetched Story, Patrol and Raid.
 */
export const D1_HISTORY_MODES: readonly number[] = [0];

/** Minimal manifest activity definition fields used for social detection. */
export interface ActivityDefLike {
  directActivityModeType?: number | null;
  activityModeTypes?: number[] | null;
  isSocial?: boolean | null;
  /** D1 activityName / D2 displayProperties.name when resolved from the hash. */
  activityName?: string | null;
  /** D2 DestinyActivityDefinition.activityTypeHash. */
  activityTypeHash?: number | string | null;
  /** Manifest activity type name, or the activity's own stored type. */
  activityTypeName?: string | null;
  activityType?: string | number | null;
  /** DestinyActivityDefinition.hash when the full definition is available. */
  hash?: number | string | null;
}

/** Exact whole-name match against known D1 social spaces (case-insensitive). */
export function isD1SocialExactName(name: string | null | undefined): boolean {
  const n = String(name || '').trim().toLowerCase();
  return !!n && D1_SOCIAL_NAME_SET.has(n);
}

/**
 * True when an activity is a social space visit.
 * mode: the PGCR / history mode. def: manifest activity definition (optional).
 * Mode 0 alone is NOT social: many real games are stored as mode 0.
 * D1 Tower hashes are always social (even when mode is wrong/missing).
 * Definition name matching is exact/whole-name only (hash preferred when present).
 */
export function isSocialActivity(
  mode: number | null | undefined,
  def?: ActivityDefLike | null,
  referenceId?: string | number | null
): boolean {
  if (referenceId != null && D1_SOCIAL_ACTIVITY_HASHES.has(String(referenceId))) {
    return true;
  }
  if (Number(mode) === SOCIAL_ACTIVITY_MODE) return true;
  if (!def) return false;
  if (def.isSocial === true) return true;
  if (Number(def.directActivityModeType) === SOCIAL_ACTIVITY_MODE) return true;
  if (Array.isArray(def.activityModeTypes) && def.activityModeTypes.some(m => Number(m) === SOCIAL_ACTIVITY_MODE)) {
    return true;
  }
  if (def.activityName != null && isD1SocialExactName(def.activityName)) return true;
  return false;
}

/** True when a D2 activity type hash or type label is Social. */
export function isD2SocialActivityType(type: unknown): boolean {
  if (type == null || type === '') return false;
  if (Number(type) === D2_SOCIAL_ACTIVITY_TYPE_HASH) return true;
  return String(type).trim().toLowerCase() === 'social';
}

/**
 * D2 social space. Mode 40 and the existing manifest mode checks still apply.
 * A Social activity type excludes the row whatever its mode or directActivityModeType.
 * D1 callers must not use this helper.
 */
export function isD2SocialSpace(
  mode: unknown,
  def?: ActivityDefLike | null,
  activityType?: unknown,
  referenceId?: string | number | null
): boolean {
  const hash = referenceId ?? def?.hash;
  if (hash != null && hash !== '' && D2_SOCIAL_ACTIVITY_HASHES.has(String(hash))) return true;
  if (Number(mode) === SOCIAL_ACTIVITY_MODE) return true;
  if (isD2SocialActivityType(activityType)) return true;
  if (!def) return false;
  if (def.isSocial === true) return true;
  if (Number(def.directActivityModeType) === SOCIAL_ACTIVITY_MODE) return true;
  if (Array.isArray(def.activityModeTypes) && def.activityModeTypes.some((m) => Number(m) === SOCIAL_ACTIVITY_MODE)) {
    return true;
  }
  if (isD2SocialActivityType(def.activityTypeHash)) return true;
  if (isD2SocialActivityType(def.activityTypeName)) return true;
  if (isD2SocialActivityType(def.activityType)) return true;
  return false;
}

/**
 * D2 social-space check used by read and display filters.
 * D1 always returns false here; D1 social spaces stay on isSocialActivity.
 */
export function isD2ManifestSocialModeZero(
  game: string | null | undefined,
  mode: unknown,
  def?: ActivityDefLike | null,
  activityType?: unknown,
  referenceId?: string | number | null
): boolean {
  if (game === 'D1') return false;
  return isD2SocialSpace(mode, def, activityType, referenceId);
}

/** Instance id from a stored row or a Bungie history row. */
function instanceIdOf(row: any): string {
  const id = row?.instanceId ?? row?.activityDetails?.instanceId ?? row?.instance_id;
  return id == null ? '' : String(id);
}

/**
 * Keep the first row per instance id (rows without an id are kept).
 * Bungie history returns one row per character, so callers pass one character's rows.
 */
export function dedupeByInstanceId<T>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const id = instanceIdOf(row);
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(row);
  }
  return out;
}
