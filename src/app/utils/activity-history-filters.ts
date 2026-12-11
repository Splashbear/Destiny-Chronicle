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
  name?: string | null;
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
  const defName = def.activityName ?? def.name;
  if (defName != null && isD1SocialExactName(defName)) return true;
  return false;
}

/**
 * True when a D2 row stored with mode 0 (None) resolves in the Bungie Manifest
 * to directActivityModeType === 40 (Social). Used on read/filter paths so
 * IndexedDB rows stay untouched while social/cutscene spaces are excluded.
 * Patrol-tagged hubs (e.g. directActivityModeType === 6) return false.
 */
export function isD2ManifestSocialModeZero(
  game: string | null | undefined,
  mode: unknown,
  def?: ActivityDefLike | null
): boolean {
  if (game === 'D1') return false;
  if (mode == null || mode === '' || Number(mode) !== 0) return false;
  return def != null && Number(def.directActivityModeType) === SOCIAL_ACTIVITY_MODE;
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
