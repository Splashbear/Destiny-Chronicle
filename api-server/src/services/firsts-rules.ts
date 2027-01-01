/**
 * Server-side Guardian Firsts rule engine.
 *
 * Ports the site's exact raid/dungeon/Pantheon Guardian Firsts rules onto rows
 * read from the Firsts facts index so the server can precompute archive Firsts
 * without calling Bungie PGCRs for archived games.
 *
 * Categories computed here (everything backed by the raid/dungeon facts index):
 * - First clear per raid / dungeon / Pantheon / Rite of the Nine variant (D1 & D2)
 * - Dungeon first solo, first solo flawless, and first fireteam flawless (D2)
 * - Flawless raid / Pantheon clears per raid family (D2)
 * - Platform-only ("First on Xbox", etc.) scope annotation helper for multi-platform views
 *
 * Categories NOT in the raid/dungeon facts index (handled separately):
 * - First Ever Activity (all activity types)
 * - Story milestones (story missions)
 */
import {
  D1_ACTIVITY_NAMES,
  D1_FAMILY_MAP,
  D1_RAID_VARIANT_BY_REFERENCE_ID,
  D2_ACTIVITY_DEFS,
  D2_ACTIVITY_FAMILY_MAP,
  type CompactActivityDef,
} from './firsts-activity-defs';

export const FIRSTS_SUMMARY_VERSION = 2;

export type FirstsGame = 'D1' | 'D2';
export type PantheonEventId = 'legacy-pantheon' | 'mot-pantheon';
export type FirstScope = 'overall' | 'platform';

/** One row from the Firsts facts index (or an equivalent fixture row). */
export interface FactsIndexRow {
  game: FirstsGame;
  instanceId: string;
  /** UTC ISO-8601 timestamp ending in Z (e.g. "2024-06-07T17:00:00.000Z"). */
  period: string;
  activityHash: string;
  directorActivityHash?: string | null;
  mode: number;
  membershipId: string;
  membershipType: number;
  characterId: string;
  /** Preserved as stored in the index (true, false, or null). */
  completed: boolean | null;
  deaths: number | null;
  durationSeconds?: number | null;
  rosterSize: number;
  teamDeaths: number;
  deathsMissing: number;
}

export interface ArchiveFirstCompletion {
  type: 'raid' | 'dungeon';
  name: string;
  family: string;
  game: FirstsGame;
  period: string;
  completionDate: string;
  instanceId: string;
  referenceId: string;
  mode: number;
  characterId: string;
  membershipId: string;
  membershipType: number;
  platform: string;
  completed: 1;
  isSolo?: boolean;
  isSoloFlawless?: boolean;
  firstClearWasSolo: boolean;
  firstClearWasSoloFlawless: boolean;
  isFlawless?: boolean;
  fireteamSize?: number;
  d1Variant?: string;
  pantheonEvent?: PantheonEventId;
}

export interface ArchiveDungeonClearRef {
  instanceId: string;
  period: string;
  referenceId: string;
  mode: number;
  characterId: string;
  membershipId: string;
  membershipType: number;
  platform: string;
  deaths: number | null;
  fireteamSize: number;
}

export interface ArchiveDungeonSoloFirst {
  family: string;
  fullName: string;
  firstSolo?: ArchiveDungeonClearRef;
  firstFlawless?: ArchiveDungeonClearRef;
  firstFireteamFlawless?: ArchiveDungeonClearRef;
  hasFlawless: boolean;
}

export interface ArchiveFlawlessRaidClear {
  baseName: string;
  instanceId: string;
  period: string;
  membershipId: string;
  membershipType: number;
  platform: string;
}

export interface ArchiveFirstsSummary {
  summaryVersion: number;
  key: string;
  game: FirstsGame;
  membershipType: number;
  platform: string;
  membershipId: string;
  computedAt: string;
  indexFormatVersion: number;
  indexFilterVersion: number;
  duckdbVersion: string;
  activeCharacterIds: string[] | null;
  /** Latest UTC ISO period covered by the facts index for this account, or null if none. */
  archiveWatermark: string | null;
  archiveRowCount: number;
  archiveInstanceCount: number;
  firstCompletions: ArchiveFirstCompletion[];
  dungeonSoloFirsts: ArchiveDungeonSoloFirst[];
  flawlessRaidClears: ArchiveFlawlessRaidClear[];
  excludedCategories: readonly ['first-ever', 'story'];
}

export interface ComputeFirstsRulesOptions {
  game: FirstsGame;
  membershipType: number;
  membershipId: string;
  /**
   * Active (non-deleted) character IDs. Required and non-empty: deleted characters
   * must never count, so there is no unfiltered mode.
   */
  activeCharacterIds: readonly string[] | ReadonlySet<string>;
  /** Optional override definitions for tests. */
  d2ActivityDefs?: Readonly<Record<string, CompactActivityDef>>;
}

export interface ArchiveFirstsComputation {
  archiveWatermark: string | null;
  archiveRowCount: number;
  archiveInstanceCount: number;
  firstCompletions: ArchiveFirstCompletion[];
  dungeonSoloFirsts: ArchiveDungeonSoloFirst[];
  flawlessRaidClears: ArchiveFlawlessRaidClear[];
}

export const LEGACY_PANTHEON_HASHES: readonly string[] = [
  '4169648176',
  '4169648177',
  '4169648179',
  '4169648182',
];
export const MOT_PANTHEON_HASHES: readonly string[] = [
  '2530656885',
  '1516551982',
];
const LEGACY_PANTHEON_PATTERNS = [
  'Oryx Exalted',
  'Rhulk Indomitable',
  'Atraks Sovereign',
  'Nezarec Sublime',
  'The Pantheon:',
];
const MOT_PANTHEON_PATTERNS = [
  'Morgeth Surpassing',
  'Calus Resplendent',
];

const D2_SRL_TYPE_HASH = 2201105581;
const D2_SRL_MODES = [94];
const D2_CRUCIBLE_MODES = [5, 10, 12, 15, 19, 24, 25, 28, 37, 38, 39, 41, 42, 43, 44, 48, 49, 50, 51, 52, 53, 65, 66, 84, 88];
const D2_DUNGEONS = new Set([
  'The Shattered Throne', 'Pit of Heresy', 'Prophecy', 'Grasp of Avarice',
  'Duality', 'Spire of the Watcher', 'Ghosts of the Deep', "Warlord's Ruin",
  "Vesper's Host", 'Sundered Doctrine', 'Equilibrium',
]);
const D2_RAIDS = new Set([
  'Leviathan', 'Leviathan, Eater of Worlds', 'Leviathan, Spire of Stars', 'Crown of Sorrow',
  'Garden of Salvation', 'Deep Stone Crypt', 'Vault of Glass', 'Vow of the Disciple',
  "King's Fall", 'Root of Nightmares', "Crota's End", "Salvation's Edge",
  'The Pantheon', 'The Desert Perpetual',
]);
const KNOWN_RAID_NAMES = [
  'leviathan', 'last wish', 'garden of salvation', 'deep stone crypt',
  'vault of glass', "king's fall", "crota's end", 'vow of the disciple',
  'root of nightmares', "salvation's edge", 'scourge of the past',
  'crown of sorrow', 'eater of worlds', 'spire of stars', 'pantheon',
  'desert perpetual',
];
const KNOWN_DUNGEON_NAMES = [
  'shattered throne', 'pit of heresy', 'prophecy', 'grasp of avarice',
  'duality', 'spire of the watcher', 'ghosts of the deep', "warlord's ruin",
  "vesper's host", 'sundered doctrine', 'equilibrium',
];

/**
 * SQL predicate for the membership types that belong to one account.
 * Accounts stay distinct by platform + membershipId, with one exception: D2 PC
 * games played on Battle.net before the October 2019 move to Steam are stored
 * under membershipType 4 (Blizzard) with the same membershipId the account now
 * has as type 3 (Steam). For a D2 Steam account, include those type 4 rows.
 * Untyped archive rows (0/NULL) are included, matching the site.
 */
export function firstsMembershipTypeSql(game: FirstsGame, membershipType: number, col = 'membership_type'): string {
  if (!(membershipType > 0)) return '';
  const types = [membershipType];
  if (game === 'D2' && membershipType === 3) types.push(4);
  return ' AND (' + col + ' IN (' + types.join(', ') + ') OR ' + col + ' = 0 OR ' + col + ' IS NULL)';
}

export function summaryKey(game: FirstsGame, membershipType: number, membershipId: string): string {
  return game + '-' + membershipType + '-' + membershipId;
}

export function platformNameFromMembershipType(membershipType: number): string {
  switch (membershipType) {
    case 1: return 'Xbox';
    case 2: return 'PlayStation';
    case 3: return 'Steam';
    case 4: return 'Blizzard';
    case 5: return 'Stadia';
    case 6: return 'Epic';
    default: return 'Unknown';
  }
}

export function platformShortName(platform: string): string {
  if (!platform) return '';
  const p = platform.toLowerCase();
  if (p.includes('xbox')) return 'Xbox';
  if (p.includes('playstation') || p.includes('psn') || p === 'ps') return 'PS';
  if (p.includes('steam') || p === 'pc') return 'Steam';
  if (p.includes('blizzard') || p.includes('battlenet')) return 'BNet';
  if (p.includes('stadia')) return 'Stadia';
  if (p.includes('epic')) return 'Epic';
  return platform;
}

export function isMotPantheonActivity(referenceId: string | number, name?: string): boolean {
  const ref = String(referenceId);
  if (MOT_PANTHEON_HASHES.includes(ref)) return true;
  if (!name) return false;
  if (name.startsWith('Pantheon:') && !name.startsWith('The Pantheon:')) return true;
  return MOT_PANTHEON_PATTERNS.some((p) => name.includes(p));
}

export function isLegacyPantheonActivity(referenceId: string | number, name?: string): boolean {
  if (isMotPantheonActivity(referenceId, name)) return false;
  const ref = String(referenceId);
  if (LEGACY_PANTHEON_HASHES.includes(ref)) return true;
  if (!name) return false;
  return LEGACY_PANTHEON_PATTERNS.some((p) => name.includes(p));
}

export function isAnyPantheonActivity(referenceId: string | number, name?: string): boolean {
  return isLegacyPantheonActivity(referenceId, name) || isMotPantheonActivity(referenceId, name);
}

export function pantheonEventForActivity(referenceId: string | number, name?: string): PantheonEventId | undefined {
  if (isMotPantheonActivity(referenceId, name)) return 'mot-pantheon';
  if (isLegacyPantheonActivity(referenceId, name)) return 'legacy-pantheon';
  return undefined;
}

export function isLocusOfWailingGrief(name: string | undefined): boolean {
  return (name || '').toLowerCase().trim().startsWith('locus of wailing grief');
}

export function baseActivityNameFromVersioned(versionedName: string): string {
  const colonIndex = versionedName.indexOf(': ');
  if (colonIndex === -1) return versionedName;
  return versionedName.substring(0, colonIndex);
}

/**
 * Exact port of ActivityDbService.isHistoryActivityClear:
 * both D1 raids and D2 raids/dungeons require an explicit clear (true / 1).
 * Unfinished (false) or missing (null) rows do not count as raid/dungeon clears.
 */
export function isHistoryActivityClear(completed: boolean | number | string | null | undefined): boolean {
  return completed === true || Number(completed) === 1 || String(completed) === '1';
}

export function normalizeD1Hash(ref: string | number): string {
  const t = String(ref).trim();
  if (!t) return '';
  const n = Number(t);
  if (!Number.isFinite(n)) return t;
  return (n >>> 0).toString();
}

export function getActivityName(
  referenceId: string | number,
  game: FirstsGame,
  d2Defs: Readonly<Record<string, CompactActivityDef>> = D2_ACTIVITY_DEFS
): string {
  const ref = game === 'D1' ? normalizeD1Hash(referenceId) : String(referenceId).trim();
  if (!ref) return 'Unknown Activity';
  if (game === 'D1') {
    return D1_ACTIVITY_NAMES[ref] || D1_FAMILY_MAP[ref] || 'Unknown Activity';
  }
  return d2Defs[ref]?.name || 'Unknown Activity';
}

/** Exact port of DestinyManifestService.getActivityType for D2 activities. */
export function getD2ActivityType(
  referenceId: string | number,
  mode?: number,
  d2Defs: Readonly<Record<string, CompactActivityDef>> = D2_ACTIVITY_DEFS
): string {
  const refIdStr = String(referenceId);
  if (refIdStr === '2032534090' || refIdStr === '1347078175') {
    return 'dungeon';
  }
  const def = d2Defs[refIdStr];
  const activityName = def?.name;
  const resolvedName = activityName || 'Unknown Activity';
  if (
    (mode != null && D2_SRL_MODES.includes(Number(mode))) ||
    def?.typeHash === D2_SRL_TYPE_HASH ||
    (def?.modeTypes && def.modeTypes.includes(94)) ||
    resolvedName.toLowerCase().includes('sparrow racing')
  ) {
    return 'sparrow-racing-league';
  }
  if (isAnyPantheonActivity(refIdStr, activityName)) {
    return 'raid';
  }
  if (isLocusOfWailingGrief(resolvedName)) {
    return 'dungeon';
  }

  const historyMode = mode !== undefined && Number(mode) !== 0 ? Number(mode) : undefined;
  const directMode = Number(def?.directMode);
  const modeForType =
    historyMode !== undefined
      ? historyMode
      : Number.isFinite(directMode) && directMode !== 0
        ? directMode
        : mode;

  if (modeForType !== undefined) {
    const m = Number(modeForType);
    if (D2_SRL_MODES.includes(m)) return 'sparrow-racing-league';
    if (D2_CRUCIBLE_MODES.includes(m)) return 'crucible';
    if (m === 4) return 'raid';
    if (m === 82) return 'dungeon';
    if (m === 3 || m === 46 || m === 18) return 'strike';
    if (m === 16 || m === 17) return 'nightfall';
    if (m === 2) return 'story';
    if (m === 6) return 'patrol';
    if (m === 63 || m === 75 || m === 45 || m === 47 || m === 67) return 'gambit';
    if (m === 79) return 'lost-sector';
    if (m === 80 || m === 81) return 'seasonal';
    if (m === 90 || m === 91) return 'exotic-mission';
    if (m === 92 || m === 93) return 'seasonal-event';
  }

  const family = D2_ACTIVITY_FAMILY_MAP[refIdStr];
  if (family) {
    const familyLower = family.toLowerCase();
    if (familyLower.includes('raid')) return 'raid';
    if (familyLower.includes('dungeon')) return 'dungeon';
    const baseName = family.includes(':') ? family.split(':')[0] : family;
    if (D2_DUNGEONS.has(baseName)) return 'dungeon';
    if (D2_RAIDS.has(baseName) || baseName.startsWith('The Pantheon') || baseName === 'Pantheon') return 'raid';
  }

  if (!def) return 'other';
  const typeHash = def.typeHash;
  const modeTypes = def.modeTypes || [];
  if (typeHash === 2043403989 || modeTypes.includes(4)) return 'raid';
  if (typeHash === 608898761 || typeHash === 1375089621 || modeTypes.includes(82)) return 'dungeon';
  const name = (def.name || '').toLowerCase();
  if (name.includes('dungeon') && !name.includes('raid')) return 'dungeon';
  if (name.includes('raid') || name.includes('leviathan')) return 'raid';
  return 'other';
}

export function guardianFirstsDedupKey(
  f: Pick<ArchiveFirstCompletion, 'game' | 'type' | 'name' | 'referenceId'>
): string {
  return f.game + '|' + f.type + '|' + f.name + '|' + f.referenceId;
}

function normalizeUtcIso(period: string): string {
  const t = period.trim();
  if (!t) return '';
  const iso = t.includes('T') ? t : t.replace(' ', 'T');
  const withZ = /(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z';
  const ms = Date.parse(withZ);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : withZ;
}

function comparePeriodAndInstance(aPeriod: string, aInst: string, bPeriod: string, bInst: string): number {
  const ams = Date.parse(aPeriod);
  const bms = Date.parse(bPeriod);
  if (ams !== bms) return ams - bms;
  if (aInst.length !== bInst.length) return aInst.length - bInst.length;
  return aInst.localeCompare(bInst);
}

/**
 * Deduplicate rows across index segments (some archive roots overlap, e.g. d1_final & d1_final_hs).
 * Deterministic: completed=true wins, then higher deaths, then higher rosterSize, then earlier period.
 */
export function dedupeFactsRowsAcrossSegments(rows: readonly FactsIndexRow[]): FactsIndexRow[] {
  const byKey = new Map<string, FactsIndexRow>();
  for (const raw of rows) {
    const period = normalizeUtcIso(raw.period);
    if (!period || !raw.instanceId) continue;
    const row: FactsIndexRow = {
      ...raw,
      period,
      activityHash: raw.game === 'D1' ? normalizeD1Hash(raw.activityHash) : String(raw.activityHash).trim(),
      instanceId: String(raw.instanceId).trim(),
      characterId: raw.characterId == null ? '' : String(raw.characterId).trim(),
      membershipId: String(raw.membershipId).trim(),
    };
    const key = row.instanceId + '|' + row.characterId;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, row);
      continue;
    }
    const prevC = prev.completed === true ? 2 : prev.completed === false ? 1 : 0;
    const nextC = row.completed === true ? 2 : row.completed === false ? 1 : 0;
    if (nextC !== prevC) {
      if (nextC > prevC) byKey.set(key, row);
      continue;
    }
    const prevD = prev.deaths ?? -1;
    const nextD = row.deaths ?? -1;
    if (nextD !== prevD) {
      if (nextD > prevD) byKey.set(key, row);
      continue;
    }
    if (row.rosterSize !== prev.rosterSize) {
      if (row.rosterSize > prev.rosterSize) byKey.set(key, row);
      continue;
    }
    if (Date.parse(row.period) < Date.parse(prev.period)) {
      byKey.set(key, row);
    }
  }
  return Array.from(byKey.values());
}

/**
 * Resolve D2 classification and family name using the exact site getFirstCompletions rules:
 * - Locus of Wailing Grief exclusion
 * - Manifest getActivityType + contest / known-name fallbacks
 * - ACTIVITY_FAMILY_MAP + manifest name + Contest/Day One family normalization
 */
function classifyD2FirstRow(
  row: FactsIndexRow,
  d2Defs: Readonly<Record<string, CompactActivityDef>>
): { type: 'raid' | 'dungeon'; family: string; name: string } | null {
  const hash = row.activityHash;
  const manifestName = getActivityName(hash, 'D2', d2Defs);
  if (isLocusOfWailingGrief(manifestName)) return null;

  let type = getD2ActivityType(hash, row.mode, d2Defs);
  if (type !== 'raid' && type !== 'dungeon') {
    if (manifestName && manifestName !== 'Unknown Activity') {
      const nameLower = manifestName.toLowerCase();
      const isContestMode = nameLower.includes('contest') || nameLower.includes('day one');
      const isKnownRaid = KNOWN_RAID_NAMES.some((n) => nameLower.includes(n));
      const isKnownDungeon = KNOWN_DUNGEON_NAMES.some((n) => nameLower.includes(n));
      const isRaidMode = Number(row.mode) === 4;
      const isDungeonMode = Number(row.mode) === 82;
      if ((isContestMode && isKnownRaid) || (isKnownRaid && isRaidMode)) {
        type = 'raid';
      } else if ((isContestMode && isKnownDungeon) || (isKnownDungeon && isDungeonMode)) {
        type = 'dungeon';
      } else {
        return null;
      }
    } else {
      return null;
    }
  }

  let family = D2_ACTIVITY_FAMILY_MAP[hash];
  if (!family) {
    if (!manifestName || manifestName === 'Unknown Activity') return null;
    family = manifestName;
    if (family.includes(': Contest') || family.includes(': Day One')) {
      const baseName = family.split(':')[0].trim();
      const matchingFamily = Object.values(D2_ACTIVITY_FAMILY_MAP).find((f) => f.startsWith(baseName));
      if (matchingFamily) {
        family = matchingFamily.split(':')[0] + ': Contest';
      }
    }
  }
  if (type !== 'raid' && type !== 'dungeon') return null;
  return { type, family, name: manifestName || 'Unknown Activity' };
}

/** Compute every archive Guardian First from facts index rows for one account. */
export function computeArchiveFirstsFromRows(
  rawRows: readonly FactsIndexRow[],
  opts: ComputeFirstsRulesOptions
): ArchiveFirstsComputation {
  const d2Defs = opts.d2ActivityDefs ?? D2_ACTIVITY_DEFS;
  const platform = platformNameFromMembershipType(opts.membershipType);
  const deduped = dedupeFactsRowsAcrossSegments(rawRows);

  // Archive watermark: latest UTC period covered by the facts index for this account.
  let watermarkMs = -Infinity;
  let archiveWatermark: string | null = null;
  const allInstances = new Set<string>();
  for (const r of deduped) {
    allInstances.add(r.instanceId);
    const ms = Date.parse(r.period);
    if (Number.isFinite(ms) && ms > watermarkMs) {
      watermarkMs = ms;
      archiveWatermark = r.period;
    }
  }

  // Active-characters-only filter (deleted characters excluded, matching site & D1 character filter).
  // Required: a missing or empty list throws instead of silently counting deleted characters.
  const activeList = opts.activeCharacterIds
    ? Array.from(opts.activeCharacterIds, (x) => String(x).trim()).filter((x) => x !== '')
    : [];
  if (activeList.length === 0) {
    throw new Error('activeCharacterIds is required (non-empty) so deleted characters are never counted');
  }
  const activeSet = new Set(activeList);
  const scoped = deduped.filter((r) => !r.characterId || activeSet.has(r.characterId));

  // Keep only cleared rows (exact ActivityDbService.isHistoryActivityClear rule).
  const cleared = scoped.filter((r) => isHistoryActivityClear(r.completed));

  // 1) First completions: per-character earliest per (family|referenceId), then earliest-wins merge across characters.
  const byChar = new Map<string, FactsIndexRow[]>();
  for (const r of cleared) {
    const ch = r.characterId || '';
    const arr = byChar.get(ch);
    if (arr) arr.push(r);
    else byChar.set(ch, [r]);
  }

  const perCharFirsts: ArchiveFirstCompletion[] = [];
  for (const [characterId, charRows] of byChar) {
    const firstsByKey = new Map<string, ArchiveFirstCompletion>();
    for (const r of charRows) {
      if (!r.instanceId) continue;
      let type: 'raid' | 'dungeon';
      let family: string;
      let name: string;
      let d1Variant: string | undefined;
      let pantheonEvent: PantheonEventId | undefined;

      if (opts.game === 'D1') {
        const d1Fam = D1_FAMILY_MAP[r.activityHash];
        if (!d1Fam) continue;
        type = 'raid';
        family = d1Fam;
        name = getActivityName(r.activityHash, 'D1', d2Defs);
        d1Variant = D1_RAID_VARIANT_BY_REFERENCE_ID[r.activityHash] || 'Normal';
      } else {
        const classified = classifyD2FirstRow(r, d2Defs);
        if (!classified) continue;
        type = classified.type;
        family = classified.family;
        name = classified.name;
        pantheonEvent = pantheonEventForActivity(r.activityHash, name);
      }

      const key = family + '|' + r.activityHash;
      const prev = firstsByKey.get(key);
      if (prev && comparePeriodAndInstance(r.period, r.instanceId, prev.period, prev.instanceId) >= 0) {
        continue;
      }

      const rosterResolved = r.rosterSize > 0;
      const isSolo = type === 'dungeon' && rosterResolved ? r.rosterSize === 1 : false;
      // Site parity: soloFromPgcr / flawlessFromPgcr sum roster deaths with `?? 0`, so a
      // participant whose deaths are missing counts as 0 deaths on the site too. The index
      // stores team_deaths the same way (missing counted as 0), so this matches the site.
      const isSoloFlawless = type === 'dungeon' && isSolo ? r.teamDeaths === 0 : false;
      const isFlawless = rosterResolved ? r.teamDeaths === 0 : undefined;

      firstsByKey.set(key, {
        type,
        name,
        family,
        game: opts.game,
        period: r.period,
        completionDate: r.period,
        instanceId: r.instanceId,
        referenceId: r.activityHash,
        mode: r.mode,
        characterId,
        membershipId: opts.membershipId,
        membershipType: opts.membershipType,
        platform,
        completed: 1,
        ...(type === 'dungeon' ? { isSolo, isSoloFlawless } : {}),
        firstClearWasSolo: isSolo,
        firstClearWasSoloFlawless: isSoloFlawless,
        ...(isFlawless !== undefined ? { isFlawless } : {}),
        ...(rosterResolved ? { fireteamSize: r.rosterSize } : {}),
        ...(d1Variant ? { d1Variant } : {}),
        ...(pantheonEvent ? { pantheonEvent } : {}),
      });
    }
    perCharFirsts.push(...firstsByKey.values());
  }

  // Merge across characters (exact port of dedupeFirstCompletionsEarliest).
  const merged = new Map<string, ArchiveFirstCompletion>();
  for (const f of perCharFirsts) {
    const key = guardianFirstsDedupKey(f);
    const existing = merged.get(key);
    if (!existing || comparePeriodAndInstance(f.completionDate, f.instanceId, existing.completionDate, existing.instanceId) < 0) {
      if (existing) {
        f.isSolo = f.isSolo || existing.isSolo;
        f.isSoloFlawless = f.isSoloFlawless || existing.isSoloFlawless;
      }
      merged.set(key, f);
    } else {
      if (f.isSolo && !existing.isSolo) existing.isSolo = true;
      if (f.isSoloFlawless && !existing.isSoloFlawless) existing.isSoloFlawless = true;
    }
  }
  const firstCompletions = Array.from(merged.values()).sort((a, b) =>
    comparePeriodAndInstance(a.completionDate, a.instanceId, b.completionDate, b.instanceId)
  );

  // 2) Dungeon solo / solo-flawless / fireteam-flawless firsts (D2 only, exact port of getDungeonSoloFirsts).
  const dungeonSoloFirsts: ArchiveDungeonSoloFirst[] = [];
  if (opts.game === 'D2') {
    const sorted = [...cleared].sort((a, b) => comparePeriodAndInstance(a.period, a.instanceId, b.period, b.instanceId));
    const map = new Map<
      string,
      {
        firstSolo?: ArchiveDungeonClearRef;
        firstFlawless?: ArchiveDungeonClearRef;
        firstFireteamFlawless?: ArchiveDungeonClearRef;
        hasFlawless: boolean;
      }
    >();

    for (const r of sorted) {
      const name = getActivityName(r.activityHash, 'D2', d2Defs);
      if (isLocusOfWailingGrief(name)) continue;
      if (getD2ActivityType(r.activityHash, r.mode, d2Defs) !== 'dungeon') continue;

      let family = D2_ACTIVITY_FAMILY_MAP[r.activityHash];
      if (!family) {
        if (name && name.toLowerCase().includes('equilibrium')) {
          const lower = name.toLowerCase();
          if (lower.includes('master')) family = 'Equilibrium: Master';
          else if (lower.includes('contest')) family = 'Equilibrium: Contest';
          else if (lower.includes('epic')) family = 'Equilibrium: Epic';
          else family = 'Equilibrium: Standard';
        } else {
          continue;
        }
      }

      let entry = map.get(family);
      if (!entry) {
        entry = { hasFlawless: false };
        map.set(family, entry);
      }

      const solo = r.rosterSize === 1;
      const soloFlawless = solo && r.teamDeaths === 0;
      const fireteamFlawless = r.rosterSize > 0 && r.teamDeaths === 0;

      const ref: ArchiveDungeonClearRef = {
        instanceId: r.instanceId,
        period: r.period,
        referenceId: r.activityHash,
        mode: r.mode,
        characterId: r.characterId,
        membershipId: opts.membershipId,
        membershipType: opts.membershipType,
        platform,
        deaths: r.deaths,
        fireteamSize: r.rosterSize,
      };

      if (fireteamFlawless || soloFlawless) {
        entry.hasFlawless = true;
        if (!entry.firstFireteamFlawless || comparePeriodAndInstance(r.period, r.instanceId, entry.firstFireteamFlawless.period, entry.firstFireteamFlawless.instanceId) < 0) {
          entry.firstFireteamFlawless = ref;
        }
      }
      if (solo) {
        if (!entry.firstSolo || comparePeriodAndInstance(r.period, r.instanceId, entry.firstSolo.period, entry.firstSolo.instanceId) < 0) {
          entry.firstSolo = ref;
        }
      }
      if (soloFlawless) {
        if (!entry.firstFlawless || comparePeriodAndInstance(r.period, r.instanceId, entry.firstFlawless.period, entry.firstFlawless.instanceId) < 0) {
          entry.firstFlawless = ref;
        }
      }
    }

    for (const [fullName, value] of map) {
      dungeonSoloFirsts.push({
        family: baseActivityNameFromVersioned(fullName),
        fullName,
        ...(value.firstSolo ? { firstSolo: value.firstSolo } : {}),
        ...(value.firstFlawless ? { firstFlawless: value.firstFlawless } : {}),
        ...(value.firstFireteamFlawless ? { firstFireteamFlawless: value.firstFireteamFlawless } : {}),
        hasFlawless: value.hasFlawless || !!value.firstFlawless || !!value.firstFireteamFlawless,
      });
    }
    dungeonSoloFirsts.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  // 3) Flawless raid / Pantheon clears (D2 only, exact port of getFlawlessRaidClears).
  const flawlessRaidClears: ArchiveFlawlessRaidClear[] = [];
  if (opts.game === 'D2') {
    const byInstance = new Map<string, { row: FactsIndexRow; family: string }>();
    for (const r of cleared) {
      if (!r.instanceId || !r.activityHash) continue;
      const name = getActivityName(r.activityHash, 'D2', d2Defs);
      if (isLocusOfWailingGrief(name)) continue;
      const type = getD2ActivityType(r.activityHash, r.mode, d2Defs);
      if (type === 'dungeon' || Number(r.mode) === 82) continue;

      let family = D2_ACTIVITY_FAMILY_MAP[r.activityHash];
      if (!family && (type === 'raid' || Number(r.mode) === 4)) {
        if (name && name !== 'Unknown Activity') family = name;
      }
      if (!family) continue;
      const familyLower = family.toLowerCase();
      const looksRaid =
        type === 'raid' ||
        Number(r.mode) === 4 ||
        familyLower.includes('pantheon') ||
        family.includes(': ');
      if (!looksRaid) continue;
      if (typeof r.deaths === 'number' && r.deaths > 0) continue;

      const prev = byInstance.get(r.instanceId);
      if (!prev) {
        byInstance.set(r.instanceId, { row: r, family });
      } else if (r.deaths === 0 && prev.row.deaths !== 0) {
        byInstance.set(r.instanceId, { row: r, family });
      }
    }

    const byBase = new Map<string, ArchiveFlawlessRaidClear>();
    for (const { row, family } of byInstance.values()) {
      if (!(row.rosterSize > 0 && row.teamDeaths === 0)) continue;
      const baseName = baseActivityNameFromVersioned(family);
      if (!baseName) continue;
      const prev = byBase.get(baseName);
      if (!prev || comparePeriodAndInstance(row.period, row.instanceId, prev.period, prev.instanceId) < 0) {
        byBase.set(baseName, {
          baseName,
          instanceId: row.instanceId,
          period: row.period,
          membershipId: opts.membershipId,
          membershipType: opts.membershipType,
          platform,
        });
      }
    }
    flawlessRaidClears.push(
      ...Array.from(byBase.values()).sort((a, b) => a.baseName.localeCompare(b.baseName))
    );
  }

  return {
    archiveWatermark,
    archiveRowCount: deduped.length,
    archiveInstanceCount: allInstances.size,
    firstCompletions,
    dungeonSoloFirsts,
    flawlessRaidClears,
  };
}

export interface PlatformScopedFirst {
  key: string;
  game: FirstsGame;
  type: 'raid' | 'dungeon';
  instanceId: string;
  completionDate: string;
  platform: string;
  firstScope: FirstScope;
  /** Matches anniversaryFirstTypeLabel: "Raid First" vs "Raid First on Xbox", etc. */
  label: string;
}

/**
 * Determine overall vs platform-only scope across multiple accounts of the same game,
 * producing the site's exact platform-only wording ("Raid First on Xbox", "Dungeon First on PS", etc.).
 */
export function computePlatformFirstScopes(
  summaries: readonly Pick<ArchiveFirstsSummary, 'game' | 'platform' | 'firstCompletions'>[]
): PlatformScopedFirst[] {
  const overallByKey = new Map<string, { instanceId: string; period: string }>();
  for (const s of summaries) {
    for (const f of s.firstCompletions) {
      const k = guardianFirstsDedupKey(f);
      const prev = overallByKey.get(k);
      if (!prev || comparePeriodAndInstance(f.completionDate, f.instanceId, prev.period, prev.instanceId) < 0) {
        overallByKey.set(k, { instanceId: f.instanceId, period: f.completionDate });
      }
    }
  }

  const out: PlatformScopedFirst[] = [];
  for (const s of summaries) {
    const short = platformShortName(s.platform) || s.platform;
    for (const f of s.firstCompletions) {
      const k = guardianFirstsDedupKey(f);
      const overall = overallByKey.get(k);
      const isOverall = !!overall && overall.instanceId === f.instanceId;
      const base = f.type === 'raid' ? 'Raid First' : 'Dungeon First';
      const firstScope: FirstScope = isOverall ? 'overall' : 'platform';
      const label = firstScope === 'platform' && short ? base + ' on ' + short : base;
      out.push({
        key: k,
        game: f.game,
        type: f.type,
        instanceId: f.instanceId,
        completionDate: f.completionDate,
        platform: s.platform,
        firstScope,
        label,
      });
    }
  }
  return out;
}
