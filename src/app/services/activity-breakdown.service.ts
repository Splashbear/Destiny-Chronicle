import { Injectable } from '@angular/core';
import { ActivityDbService, StoredActivity } from './activity-db.service';
import { DestinyManifestService } from './destiny-manifest.service';
import { PGCRCacheService } from './pgcr-cache.service';
import { isSrlActivity, srlGroupingMode } from '../config/srl.config';
import { classifyPvp, trialsSectionKey } from '../utils/classify-pvp';
import {
  aggregateTrialsBreakdown,
  type TrialsBreakdownDetail,
  type TrialsTeammateRow,
} from '../utils/trials-breakdown';
import { breakdownActivityDedupeKey } from '../utils/breakdown-account-identity';
import { preferBreakdownActivityRow } from '../utils/breakdown-prefer-row';
import { isActivityCompleted, normalizeCompletedFlag } from '../utils/activity-completed';
import { timeStoryGroupFromSection, type TimeStoryGroupId } from '../utils/time-story-groups';
import type { UnifiedBreakdownSource } from '../utils/unified-breakdown-year';
import { timeStorySourceSeconds, type TimeStorySourceRow } from '../utils/time-story-source';
import { GAMBIT_MODES } from '../utils/gambit-modes';
import { isD2SocialSpace } from '../utils/activity-history-filters';
import { isDurationCappedSeconds } from '../utils/activity-duration-seconds';
import { activityStartedBefore } from '../utils/accuracy-activity-cutoff';

/** One membership + game scope for Breakdown (avoids D1/D2 bleed on shared mids). */
export interface BreakdownMembershipScope {
  membershipId: string;
  game: 'D1' | 'D2';
}

export interface ActivityCountRow {
  referenceId: string;
  game: 'D1' | 'D2';
  /** Family/base activity name, e.g. \"Lake of Shadows\" or \"Hellas Fortitude, Mars\" */
  baseName: string;
  /** Variant or role, e.g. \"Nightfall Grandmaster\", \"Nightfall\", \"Smuggle\", \"Bounty Hunt\" */
  variantName: string;
  /** Bungie API DestinyActivityModeType (activityDetails.mode). Used for grouping sections. */
  mode: number;
  /** Total runs (activity history rows) for this combo */
  runs: number;
  /** Runs where completed == 1 */
  clears: number;
  /** runs - clears */
  fails: number;
  /** Total time played across all runs, in seconds */
  timeSeconds: number;
  /** True when any included run hit the 32,767 s API duration cap. */
  atLeast?: boolean;
  /** ISO timestamp of the most recent run for this activity (if known). */
  lastPlayed?: string;
  /** Instance id of the most recent run (for PGCR link). */
  lastPlayedInstanceId?: string;
}

/**
 * DestinyActivityModeType enum from Bungie API (bungie-api-ts/destiny2/interfaces).
 * Maps mode number to display name for breakdown section headers.
 */
/** Mode 93: Renegade Activities */
const MODE_93 = 93;
const MODE_33 = 33;

/** D1-specific display overrides for Reserved modes. Used when game is D1. */
const D1_MODE_DISPLAY_OVERRIDES: Record<number, string> = {
  9: 'Vehicle PVP',
  14: 'Trials of Osiris',
  21: 'Prison of Elders',
  22: 'Prison of Elders',
  27: 'D1 Crucible',
  29: 'Sparrow Racing League',
  94: 'Sparrow Racing League',
  30: 'Prison of Elders'
};

const DESTINY_ACTIVITY_MODE_NAMES: Record<number, string> = {
  0: 'Unknown activity',
  2: 'Story',
  3: 'Strike',
  4: 'Raid',
  5: 'AllPvP',
  6: 'Patrol',
  7: 'AllPvE',
  9: 'Reserved9',
  10: 'Control',
  11: 'Reserved11',
  12: 'Clash',
  13: 'Reserved13',
  14: 'Reserved14', // D1 classic TrialsOfOsiris — see D1_MODE_DISPLAY_OVERRIDES; D2 uses 84
  15: 'CrimsonDoubles',
  16: 'Nightfall',
  17: 'HeroicNightfall',
  18: 'AllStrikes',
  19: 'IronBanner',
  20: 'Reserved20',
  21: 'Reserved21',
  22: 'Reserved22',
  24: 'Reserved24',
  25: 'AllMayhem',
  26: 'Reserved26',
  27: 'Reserved27',
  28: 'Reserved28',
  29: 'Sparrow Racing League',
  94: 'Sparrow Racing League',
  30: 'Reserved30',
  31: 'Supremacy',
  32: 'PrivateMatchesAll',
  37: 'Survival',
  38: 'Countdown',
  39: 'TrialsOfTheNine',
  40: 'Social',
  41: 'TrialsCountdown',
  42: 'TrialsSurvival',
  43: 'IronBannerControl',
  44: 'IronBannerClash',
  45: 'IronBannerSupremacy',
  46: 'ScoredNightfall',
  47: 'ScoredHeroicNightfall',
  48: 'Rumble',
  49: 'AllDoubles',
  50: 'Doubles',
  51: 'PrivateMatchesClash',
  52: 'PrivateMatchesControl',
  53: 'PrivateMatchesSupremacy',
  54: 'PrivateMatchesCountdown',
  55: 'PrivateMatchesSurvival',
  56: 'PrivateMatchesMayhem',
  57: 'PrivateMatchesRumble',
  58: 'HeroicAdventure',
  59: 'Showdown',
  60: 'Lockdown',
  61: 'Scorched',
  62: 'ScorchedTeam',
  63: 'Gambit',
  64: 'AllPvECompetitive',
  65: 'Breakthrough',
  66: 'BlackArmoryRun',
  67: 'Salvage',
  68: 'IronBannerSalvage',
  69: 'PvPCompetitive',
  70: 'PvPQuickplay',
  71: 'ClashQuickplay',
  72: 'ClashCompetitive',
  73: 'ControlQuickplay',
  74: 'ControlCompetitive',
  75: 'GambitPrime',
  76: 'Reckoning',
  77: 'Menagerie',
  78: 'VexOffensive',
  79: 'NightmareHunt',
  80: 'Elimination',
  81: 'Momentum',
  82: 'Dungeon',
  83: 'Sundial',
  84: 'TrialsOfOsiris',
  85: 'Dares',
  86: 'Offensive',
  87: 'LostSector',
  88: 'Rift',
  89: 'ZoneControl',
  90: 'IronBannerRift',
  91: 'IronBannerZoneControl',
  92: 'Relic',
  [MODE_93]: 'Renegade Activities',
  [MODE_33]: 'Gambit'  // Emerald Coast / Gambit variant
};

/** Display order for activity modes in the breakdown view. Lower = earlier. Unknown modes use 999. */
const MODE_ORDER: Record<number, number> = {
  4: 0,   // Raid
  82: 1,  // Dungeon
  16: 2, 17: 2, 46: 2, 47: 2,  // Nightfall variants
  3: 3, 18: 3,  // Strike, AllStrikes
  2: 4,   // Story
  87: 5,  // LostSector
  92: 6, 85: 6, 83: 6, 77: 6, 78: 6, 86: 6,  // Relic, Dares, Sundial, Menagerie, VexOffensive, Offensive
  63: 7, 75: 7, 76: 7, 67: 7, 33: 7,  // D2 Gambit family (override also catches D2 mode 0 Emerald Coast)
  0: 11,  // Unknown activity — D1 mode-0 rows must not share Gambit order; D2 mode 0 uses gambit override
  93: 71,   // Renegade Activities (own category, between Gambit and PvP)
  5: 8, 10: 8, 12: 8, 14: 7.5, 15: 8, 19: 8, 84: 7.5, 37: 8, 38: 8, 39: 7.5, 41: 7.5, 42: 7.5, 48: 8, 50: 8, 31: 8, 59: 8, 60: 8, 65: 8, 88: 8, 89: 8,  // PvP; Trials modes ordered with Trials tile
  43: 8, 44: 8, 45: 8, 68: 8, 90: 8, 91: 8,  // Iron Banner PvP
  69: 8, 70: 8, 71: 8, 72: 8, 73: 8, 74: 8,  // Competitive/Quickplay
  9: 12, 21: 13, 22: 13, 27: 14, 29: 15, 94: 15, 30: 13,  // D1 SRL=29; D2 MoT SRL=94
  79: 9, 80: 9, 81: 9, 58: 9, 64: 9, 66: 9,  // NightmareHunt, Elimination, Momentum, HeroicAdventure, AllPvECompetitive, BlackArmoryRun
  6: 10, 7: 10, 40: 10,  // Patrol, AllPvE, Social
  // Reserved and other: 999
};
const MODE_ORDER_DEFAULT = 999;

/**
 * Story missions by campaign/expansion for consistent ordering when APIs/manifest
 * don't provide season. Sourced from community/wiki (e.g. d2.destinygamewiki.com).
 * Key: lowercase activity base name; value: season label and release order.
 */
const STORY_CAMPAIGN_BY_BASE_NAME: Record<string, { season: string; order: number }> = (() => {
  const entries: [string, { season: string; order: number }][] = [];
  const add = (order: number, season: string, ...names: string[]) => {
    for (const n of names) {
      const key = n.toLowerCase().trim();
      if (key) entries.push([key, { season, order }]);
    }
  };
  // Red War (vaulted) - order 0
  add(0, 'Red War',
    'Homecoming', 'Adieu', 'Spark', 'Combustion', 'Hope', 'Riptide', 'Utopia',
    'Looped', 'Six', 'Sacrilege', 'Fury', 'Payback', 'Unbroken', 'Larceny', '1AU', 'Chosen');
  // Curse of Osiris (vaulted) - order 1
  add(1, 'Curse of Osiris',
    'The Gateway', 'A Deadly Trial', 'Beyond Infinity', 'Deep Storage',
    'Tree of Probabilities', 'Hijacked', 'A Garden World', 'Omega');
  // Warmind (vaulted) - order 2
  add(2, 'Warmind',
    'Ice and Shadow', 'Pilgrimage', 'Off-World Recovery', 'Strange Terrain',
    'Will of the Thousands', 'Nodus');
  // Forsaken - order 3 (Dreaming City + vaulted Tangled Shore)
  add(3, 'Forsaken',
    'Awakening', 'Broken Courier', 'The Oracle Engine', 'Dark Monastery',
    'Last Call', 'The Rider', 'The Trickster', 'Hollowed Lair', 'The Machinist',
    'Nothing Left to Say', 'High Plains Blues', 'Riding the Storm', 'The Rifleman',
    'The Hangman', 'The Mad Bomber');
  // Shadowkeep - order 4
  add(4, 'Shadowkeep',
    'A Mysterious Disturbance', 'In Search of Answers', 'Ghosts of Our Past',
    'The Scarlet Keep', 'In the Deep', 'The Nightmare Cometh', 'Beyond');
  // Beyond Light - order 5
  add(5, 'Beyond Light',
    "Darkness's Doorstep", 'The New Kell', 'Rising Resistance', 'A Link to the Future',
    'Eventide Ruins', 'Asterion Abyss', 'The Warrior', 'Bray Exoscience', 'Praksis',
    'The Technocrat', 'The Divide', 'Riis-Reborn Approach', 'Fallen Skiff', 'The Kell of Darkness');
  // The Witch Queen - order 6
  add(6, 'The Witch Queen',
    'The Arrival', 'The Investigation', 'The Ghosts', 'The Communion', 'The Mirror',
    'Memories of Ruin', 'The Cunning', 'The Last Chance', 'Memories of Loss', 'The Ritual');
  // Lightfall - order 7
  add(7, 'Lightfall',
    'First Contact', 'Under Siege', 'Downfall', 'Breakneck', 'On The Verge',
    'No Time Left', 'Headlong', 'Desperate Measures');
  // The Final Shape - order 8
  add(8, 'The Final Shape',
    'Transmigration', 'Temptation', 'Exegesis', 'Requiem', 'Ascent', 'Dissent', 'Iconoclasm', 'Excision');
  return Object.fromEntries(entries);
})();

const STORY_UNKNOWN_ORDER = 999;
const STORY_UNKNOWN_SEASON = 'Other';

/**
 * Exotic missions by release order for consistent ordering in the breakdown.
 * Key: lowercase activity base name; value: display order (0 = oldest).
 * Sourced from wiki/community (e.g. Exotic Mission Rotator, Destructoid).
 */
const EXOTIC_MISSION_ORDER: Record<string, number> = (() => {
  const entries: [string, number][] = [];
  const add = (order: number, ...names: string[]) => {
    for (const n of names) {
      const key = n.toLowerCase().trim();
      if (key) entries.push([key, order]);
    }
  };
  add(0, "the whisper");
  add(1, "zero hour");
  add(2, "the other side");
  add(3, "harbinger");
  add(4, "presage");
  add(5, "a hollow coronation");
  add(6, "vox obscura");
  add(7, "operation: seraph's shield", "seraph's shield", "operation: seraphs shield", "seraphs shield");
  add(8, "node.ovrd.avalon", "avalon", "node ovrd avalon");
  add(9, "starcrossed");
  return Object.fromEntries(entries);
})();

const EXOTIC_MISSION_UNKNOWN_ORDER = 999;

/** Raid release order (same as Guardian Firsts view). Index = display order. */
const RAID_RELEASE_ORDER_D1 = ['vault of glass', "crota's end", "king's fall", 'wrath of the machine'];
const RAID_RELEASE_ORDER_D2 = [
  'leviathan', "leviathan, eater of worlds", 'leviathan, spire of stars', 'last wish', 'scourge of the past',
  'crown of sorrow', 'garden of salvation', 'deep stone crypt', 'vault of glass', "king's fall",
  'vow of the disciple', 'root of nightmares', "crota's end", "salvation's edge", 'the desert perpetual'
];
/** Dungeon release order (D2 only; same as Firsts view). */
const DUNGEON_RELEASE_ORDER = [
  'the shattered throne', 'pit of heresy', 'prophecy', 'grasp of avarice', 'duality',
  'spire of the watcher', 'ghosts of the deep', "warlord's ruin", "vesper's host", 'sundered doctrine', 'equilibrium'
];
const RELEASE_ORDER_UNKNOWN = 999;

/**
 * Dungeon/raid encounter names that should not appear as standalone rows in the breakdown.
 * These are sub-activities (e.g. encounter nodes) that belong to a parent activity;
 * showing them separately would mis-categorize them (e.g. under Patrol).
 */
const EXCLUDE_FROM_BREAKDOWN = new Set<string>([
  // Add encounter names as needed, e.g. other dungeon/raid encounter nodes
]);

/**
 * D2 encounter nodes Bungie reports separately (e.g. under Patrol) that should stay counted
 * in Breakdown under their parent dungeon/raid rather than being excluded or shown as Patrol.
 */
const REBUCKET_ENCOUNTER_ROWS: Record<string, { baseName: string; variantName: string; mode: number }> = {
  'locus of wailing grief': {
    baseName: "Warlord's Ruin",
    variantName: 'Locus of Wailing Grief',
    mode: 82, // Dungeon
  },
};

/**
 * Name-based section overrides. Activities matching these rules are grouped into
 * dedicated sections regardless of DestinyActivityModeType. Order of checks:
 * Battlegrounds → Story Strikes → Exotic Story Missions → Seasonal Arena.
 * See docs/activity-breakdown-curated-lists.md for full lists.
 */
type SectionOverrideKey =
  | 'battlegrounds'
  | 'story-strikes'
  | 'exotic-story-missions'
  | 'seasonal-arena'
  | 'prison-of-elders'
  | 'gambit'
  | 'nightfall'
  | 'strikes'
  | 'dungeon'
  | 'trials-osiris'
  | 'trials-nine'
  | 'pvp'
  | 'sparrow-racing-league';

const BATTLEGROUNDS_MODES = new Set([2, 3, 18, 46, 47, 86]);
const STORY_STRIKES_MODES = new Set([2]);

const STORY_STRIKES_BASE_NAMES = new Set([
  'shattered realm', 'override', 'operation', 'the verdant forest', 'verdant forest',
  'haunted forest', 'the haunted forest', 'firewalled verdant forest', 'firewalled haunted forest'
]);
const EXOTIC_STORY_MODES = new Set([2]);
/** Modes that belong to Seasonal Arenas: Menagerie, VexOffensive, Sundial, Dares, Offensive + name-based */
const SEASONAL_ARENA_MODES = new Set([2, 16, 77, 78, 83, 85, 86]);

const SEASONAL_ARENA_BASE_NAMES = new Set([
  'the coil', 'contest of elders', 'guardian games', 'deep dives', 'enigma protocol',
  'european aerial zone', 'tomb of elders', 'haunted altars of sorrow', 'salvage',
  'the wellspring', 'ketchcrash', "savathûn's spire", 'savathuns spire', 'the nether'
]);

const EXOTIC_STORY_BASE_NAMES = new Set([
  'encore', "kell's fall", 'kells fall', 'exotic mission "derealize"', 'derealize',
  '//node.ovrd.avalon//', 'avalon', 'node.ovrd.avalon', 'a hollow coronation',
  'harbinger', 'presage', 'starcrossed', 'the whisper', 'zero hour', 'vox obscura',
  "operation: seraph's shield", "seraph's shield", "operation: seraphs shield",
  'seraphs shield'
]);

/** Display order for override sections. Lower = earlier. */
const SECTION_OVERRIDE_ORDER: Record<SectionOverrideKey, number> = {
  battlegrounds: 35,         // After Strike (3), before Story (4)
  'story-strikes': 41,       // After Story (4)
  'exotic-story-missions': 42,
  'seasonal-arena': 6,       // With rotators (Dares, Menagerie, Offensive, etc.)
  'prison-of-elders': 36,    // D1 Prison of Elders (modes 21, 22, 30)
  gambit: 7,                 // Gambit, Gambit Prime, Reckoning (D2); Emerald Coast by name when mode 0
  nightfall: 2,              // All Nightfall variants (16, 17, 46, 47)
  strikes: 3,                // Strike + AllStrikes (3, 18)
  dungeon: 1,                // D2 dungeons (82)
  'sparrow-racing-league': 15, // SRL (mode 29 or name/hash when mislabeled as PvP)
  'trials-osiris': 7.4,        // Trials of Osiris (D1 + D2 + Freelance) above Nine / Crucible
  'trials-nine': 7.5,          // Trials of the Nine (separate mode family)
  pvp: 8                       // Non-Trials Crucible
};

const SECTION_OVERRIDE_LABELS: Record<SectionOverrideKey, string> = {
  battlegrounds: 'Battlegrounds',
  'story-strikes': 'Story Strikes',
  'exotic-story-missions': 'Exotic Story Missions',
  'seasonal-arena': 'Seasonal Arenas',
  'prison-of-elders': 'Prison of Elders',
  gambit: 'Gambit',
  nightfall: 'Nightfall',
  strikes: 'Strike',
  dungeon: 'Dungeon',
  'sparrow-racing-league': 'Sparrow Racing League',
  'trials-osiris': 'Trials of Osiris',
  'trials-nine': 'Trials of the Nine',
  pvp: 'Crucible'
};

const PRISON_OF_ELDERS_MODES = new Set([21, 22, 30]);
/** Mis-tagged D2 Emerald Coast / Gambit rows sometimes report mode 0; match by name only. */
const GAMBIT_MODE_ZERO_NAMES = new Set(['emerald coast', 'gambit', 'the emerald coast']);
const NIGHTFALL_MODES = new Set([16, 17, 46, 47]);
/** Playlist strike modes — unified under Strike tile (not separate AllStrikes). */
const STRIKE_MODES = new Set([3, 18]);
/** Dungeons are Destiny 2 only (mode 82). */
const DUNGEON_MODES = new Set([82]);
/** Non-Trials PvP modes for the Crucible tile. Trials peeled via classifyPvp. Includes D1 mode 14 so D1 Trials still enter the PvP path before split. */
const PVP_MODES = new Set([
  5, 10, 12, 14, 15, 19, 25, 27, 31, 32, 37, 38, 39, 41, 42, 43, 44, 45, 48, 49, 50,
  51, 52, 53, 54, 55, 56, 57, 59, 60, 61, 62, 65, 68, 69, 70, 71, 72, 73, 74,
  80, 81, 84, 88, 89, 90, 91
]);

/** Seasonal Arena sort order by release; unknown sort last. */
const SEASONAL_ARENA_ORDER: Record<string, number> = (() => {
  const list = [
    'the coil', 'contest of elders', 'guardian games', 'deep dives', 'enigma protocol',
    'european aerial zone', 'tomb of elders', 'haunted altars of sorrow', 'salvage',
    'the wellspring', 'ketchcrash', "savathûn's spire", 'savathuns spire', 'the nether'
  ];
  const m = new Map<string, number>();
  list.forEach((n, i) => m.set(n, i));
  return Object.fromEntries(m);
})();
const SEASONAL_ARENA_UNKNOWN = 999;

/**
 * Social spaces and patrol destinations for reference (optional future grouping).
 * D1: The Tower (Original), Vestian Outpost, The Lighthouse, Iron Temple.
 * D2: The Tower (Current), The Farm, H.E.L.M., The Enclave, Eliksni Quarter.
 * Patrol: EDZ, Cosmodrome, Nessus, The Moon, Dreaming City, Europa, Throne World, Neomuna, Pale Heart; vaulted: Titan, Io, Mercury, Mars, Tangled Shore, Derelict Leviathan; D1: Cosmodrome, The Moon, Venus, Mars, Dreadnaught, Plaguelands.
 */
export const SOCIAL_SPACE_AND_PATROL_REF = {
  socialD1: ['The Tower (Original)', 'Vestian Outpost', 'The Lighthouse', 'Iron Temple'],
  socialD2: ['The Tower (Current)', 'The Farm', 'H.E.L.M.', 'The Enclave', 'Eliksni Quarter'],
  patrolD2: ['European Dead Zone (EDZ)', 'Cosmodrome', 'Nessus', 'The Moon', 'Dreaming City', 'Europa', "Savathûn's Throne World", 'Neomuna', 'The Pale Heart'],
  patrolD2Vaulted: ['Titan', 'Io', 'Mercury', 'Mars', 'Tangled Shore', 'Derelict Leviathan'],
  patrolD1: ['Cosmodrome', 'The Moon', 'Venus', 'Mars', 'Dreadnaught', 'Plaguelands']
};

@Injectable({
  providedIn: 'root'
})
export class ActivityBreakdownService {

  /** Bumped when row shape changes so stale cached rows are not reused. */
  private readonly activityCountsCacheVersion = 'v7-raid-dungeon-strike';

  /** Cached full breakdown per sorted membership+game scope key. */
  private activityCountsCache = new Map<string, ActivityCountRow[]>();

  /** Cached Trials detail (W/L, weekends) per scope key. */
  private trialsDetailCache = new Map<string, TrialsBreakdownDetail>();

  constructor(
    private activityDb: ActivityDbService,
    private manifest: DestinyManifestService,
    private pgcrCache: PGCRCacheService
  ) {}

  clearActivityCountsCache(): void {
    this.activityCountsCache.clear();
    this.trialsDetailCache.clear();
  }

  private scopeCacheKey(scopes: BreakdownMembershipScope[]): string {
    const parts = scopes
      .map(s => `${s.game}:${s.membershipId}`)
      .sort();
    return `${this.activityCountsCacheVersion}|${parts.join('|')}`;
  }

  /** @deprecated Prefer scopeCacheKey — kept for any mid-only callers. */
  private membershipCacheKey(membershipIds: string[]): string {
    return `${this.activityCountsCacheVersion}|mids|${[...membershipIds].sort().join('|')}`;
  }

  /**
   * Get activity duration in seconds. Same logic for D1 and D2: read from stored activity.
   * Supports D2 shape (timePlayedSeconds) and D1 alternate keys (secondsPlayed, activityDurationSeconds, or top-level).
   */
  private getActivityDurationSeconds(a: StoredActivity): number {
    const v = (a as any).values;
    if (v?.timePlayedSeconds?.basic?.value != null) return Number(v.timePlayedSeconds.basic.value);
    if (v?.secondsPlayed?.basic?.value != null) return Number(v.secondsPlayed.basic.value);
    if (v?.activityDurationSeconds?.basic?.value != null) return Number(v.activityDurationSeconds.basic.value);
    if (typeof v?.secondsPlayed === 'number') return v.secondsPlayed;
    if (typeof v?.timePlayedSeconds === 'number') return v.timePlayedSeconds;
    if (typeof v?.activityDurationSeconds === 'number') return v.activityDurationSeconds;
    const raw = a as any;
    if (typeof raw.secondsPlayed === 'number') return raw.secondsPlayed;
    if (typeof raw.timePlayedSeconds === 'number') return raw.timePlayedSeconds;
    if (raw?.values?.timePlayedSeconds != null && typeof raw.values.timePlayedSeconds === 'number') return raw.values.timePlayedSeconds;
    return 0;
  }

  /**
   * Aggregates activity counts per (referenceId, game) for explicit membership+game scopes.
   * Prefer this over mid-only loads so D1/D2 never bleed when they share a membershipId.
   */
  async getActivityCountsForScopes(
    scopes: BreakdownMembershipScope[],
    identityByMembership?: Record<string, string>,
    startedBeforeUtc?: string
  ): Promise<ActivityCountRow[]> {
    if (scopes.length === 0) return [];

    const cacheKey = `${this.scopeCacheKey(scopes)}|id:${Object.entries(identityByMembership || {})
      .map(([id, ident]) => `${id}:${ident}`)
      .sort()
      .join(',')}${startedBeforeUtc ? `|before:${startedBeforeUtc}` : ''}`;
    const cached = this.activityCountsCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const allActivities = await this.loadScopedActivities(scopes);
    const scoped = startedBeforeUtc
      ? allActivities.filter((row) => activityStartedBefore(row, startedBeforeUtc))
      : allActivities;
    return this.aggregateActivityCounts(scoped, cacheKey, identityByMembership);
  }

  /**
   * Raw activity rows for explicit membership+game scopes (D1/D2 never bleed).
   * Shared by Activity Breakdown and "Your Destiny, by the hours".
   */
  async loadScopedActivities(scopes: BreakdownMembershipScope[]): Promise<StoredActivity[]> {
    const allActivities: StoredActivity[] = [];
    for (const scope of scopes) {
      let list = await this.activityDb.getActivitiesForMembershipAndGame(scope.membershipId, scope.game);
      // Legacy D1 rows sometimes omit `game`; treat untagged rows on a D1 scope as D1.
      // Do not pull untagged into D2 (would mix games on shared membership ids).
      if (scope.game === 'D1') {
        const all = await this.activityDb.getAllActivitiesForMembershipOptimized(
          scope.membershipId,
          'D1'
        );
        const tagged = new Set(
          list.map(a => a.activityDetails?.instanceId).filter(Boolean).map(String)
        );
        for (const a of all) {
          if (a.game === 'D2' || a.game === 'D1') continue; // D1 already in list; never pull D2
          const iid = a.activityDetails?.instanceId != null ? String(a.activityDetails.instanceId) : '';
          if (iid && tagged.has(iid)) continue;
          list = list.concat([{ ...a, game: 'D1' }]);
        }
      }
      for (const a of list) {
        // Force scope game so mistagged rows cannot flip D1 into D2 tiles.
        allActivities.push({ ...a, game: scope.game });
      }
    }
    return allActivities;
  }

  /** Breakdown section key (override or mode-N) for a count row. */
  sectionKeyForRow(row: ActivityCountRow): string {
    return this.getSectionOverride(row) ?? `mode-${row.mode ?? 0}`;
  }

  timeStoryGroupForRow(row: ActivityCountRow): TimeStoryGroupId {
    return timeStoryGroupFromSection(this.sectionKeyForRow(row), row.mode ?? 0);
  }

  /**
   * Classify one stored/history activity with the same rules as Activity Breakdown.
   * Returns null for excluded encounter nodes so both views skip them.
   */
  timeStoryGroupForActivity(activity: StoredActivity): TimeStoryGroupId | null {
    const row = this.countRowStubForActivity(activity);
    if (!row) return null;
    return this.timeStoryGroupForRow(row);
  }

  /** Visible Breakdown section label (no game suffix). */
  labelForSectionKey(sectionKey: string, game?: 'D1' | 'D2'): string {
    if (sectionKey in SECTION_OVERRIDE_LABELS) return SECTION_OVERRIDE_LABELS[sectionKey as SectionOverrideKey];
    const mode = sectionKey.startsWith('mode-') ? parseInt(sectionKey.slice(5), 10) : NaN;
    if (Number.isFinite(mode)) return this.modeToLabel(mode, game);
    return sectionKey;
  }

  sectionOrder(sectionKey: string): number {
    const mode = sectionKey.startsWith('mode-') ? parseInt(sectionKey.slice(5), 10) : undefined;
    return this.getSectionOrder(sectionKey, Number.isFinite(mode as number) ? (mode as number) : undefined);
  }

  /**
   * Classify a lean history row with the same section rules and names as the
   * detailed Activity Breakdown table.
   */
  describeLeanRow(row: TimeStorySourceRow): UnifiedBreakdownSource | null {
    const hash = row.activityHash;
    const stub = this.countRowStubForActivity({
      membershipId: row.membershipId,
      game: row.game,
      period: row.period,
      activityDetails: {
        instanceId: row.instanceId,
        referenceId: hash != null && String(hash) !== '' ? String(hash) : undefined,
        mode: row.mode,
      },
    } as StoredActivity);
    if (!stub) return null;
    const sectionKey = this.sectionKeyForRow(stub);
    const seconds = timeStorySourceSeconds(row);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return {
      instanceId: row.instanceId,
      period: row.period,
      membershipId: row.membershipId,
      game: stub.game,
      sectionKey,
      sectionLabel: this.labelForSectionKey(sectionKey, stub.game),
      referenceId: stub.referenceId,
      baseName: stub.baseName,
      variantName: stub.variantName,
      mode: stub.mode,
      seconds,
      completed: normalizeCompletedFlag(row.completed) === 1,
    };
  }

  private namesForReference(referenceId: string, game: 'D1' | 'D2'): { baseName: string; variantName: string } {
    const isD1 = game === 'D1';
    const name = this.manifest.getActivityName(referenceId, isD1);
    if (isD1) {
      const d1Family = ActivityDbService.getD1FamilyName(referenceId);
      if (d1Family) {
        const full = name || d1Family;
        const variantName = full === d1Family ? '' : full.replace(d1Family, '').replace(/^[:\s-]+/, '').trim();
        return { baseName: d1Family, variantName };
      }
      return { baseName: name || `Unknown (${referenceId})`, variantName: '' };
    }
    const baseName = this.manifest.getActivityFamilyName(referenceId) || name || `Unknown (${referenceId})`;
    const fullName = name || baseName;
    if (fullName === baseName) return { baseName, variantName: '' };
    let v = fullName.replace(baseName, '').trim();
    if (v.startsWith(':')) v = v.slice(1).trim();
    return { baseName, variantName: v || '' };
  }

  /** Build the fields getSectionOverride needs from a stored activity. */
  private countRowStubForActivity(a: StoredActivity): ActivityCountRow | null {
    const refId = a.activityDetails?.referenceId;
    if (refId == null || refId === '') return null;
    const game: 'D1' | 'D2' = a.game || 'D2';
    const details = a.activityDetails as {
      mode?: number;
      modes?: number[];
      directorActivityHash?: string | number;
      referenceId?: string | number;
      activityTypeHash?: string | number;
    };
    if (
      game === 'D2' &&
      isD2SocialSpace(
        details?.mode,
        this.manifest?.getActivityDefinitionRaw?.(refId),
        details?.activityTypeHash,
        refId
      )
    ) {
      return null;
    }
    const rawMode = srlGroupingMode(a, game) ?? details?.mode ?? 0;
    const classified = classifyPvp({
      game,
      modes: details?.modes ?? (a as { modes?: number[] }).modes,
      mode: rawMode,
      directorActivityHash: details?.directorActivityHash,
      referenceId: refId,
      activityTypeHash: details?.activityTypeHash,
    });
    let effectiveMode = rawMode;
    if (classified.bucket === 'trials-nine') effectiveMode = 39;
    else if (classified.bucket === 'trials-d1') effectiveMode = 14;
    else if (classified.bucket === 'trials-too' || classified.bucket === 'trials-freelance') effectiveMode = 84;
    else if (rawMode === 94 || rawMode === 29) effectiveMode = rawMode;

    const referenceId = String(refId);
    const { baseName: rawBaseName, variantName: rawVariantName } = this.namesForReference(referenceId, game);
    const baseNameLower = rawBaseName.toLowerCase().trim();
    const rebucket = game === 'D2' ? REBUCKET_ENCOUNTER_ROWS[baseNameLower] : undefined;
    if (!rebucket && EXCLUDE_FROM_BREAKDOWN.has(baseNameLower)) return null;

    return {
      referenceId,
      game,
      baseName: rebucket ? rebucket.baseName : rawBaseName,
      variantName: rebucket ? rebucket.variantName : rawVariantName,
      mode: rebucket ? rebucket.mode : effectiveMode,
      runs: 1,
      clears: 0,
      fails: 0,
      timeSeconds: 0,
    };
  }

  /**
   * @deprecated Prefer getActivityCountsForScopes. Mid-only loads mix D1+D2 on shared mids.
   */
  async getActivityCounts(
    membershipIds: string[],
    identityByMembership?: Record<string, string>
  ): Promise<ActivityCountRow[]> {
    if (membershipIds.length === 0) return [];
    const scopes: BreakdownMembershipScope[] = membershipIds.flatMap(membershipId => [
      { membershipId, game: 'D1' as const },
      { membershipId, game: 'D2' as const },
    ]);
    return this.getActivityCountsForScopes(scopes, identityByMembership);
  }

  private async aggregateActivityCounts(
    allActivities: StoredActivity[],
    cacheKey: string,
    identityByMembership?: Record<string, string>
  ): Promise<ActivityCountRow[]> {

    // Aggregate per (referenceId, game, effectiveMode). Never merge Trials into Control on the same map.
    const aggByKey = new Map<string, { runs: number; clears: number; timeSeconds: number; atLeast?: boolean; mode: number; lastPlayed?: string; lastPlayedInstanceId?: string }>();
    const instanceIdsByKey = new Map<string, string[]>();
    /** First-pass winner per PGCR instance; prefer clear / longer duration over ghost copies. */
    const chosenByInstance = new Map<string, StoredActivity>();
    const ordered: StoredActivity[] = [];

    for (const a of allActivities) {
      const refId = a.activityDetails?.referenceId;
      if (refId == null || refId === '') continue;
      const dedupeKey = breakdownActivityDedupeKey(a, identityByMembership);
      if (dedupeKey) {
        const prior = chosenByInstance.get(dedupeKey);
        if (!prior) {
          chosenByInstance.set(dedupeKey, a);
          ordered.push(a);
        } else {
          const preferred = preferBreakdownActivityRow(prior, a);
          if (preferred !== prior) {
            chosenByInstance.set(dedupeKey, preferred);
            const at = ordered.indexOf(prior);
            if (at >= 0) ordered[at] = preferred;
          }
        }
        continue;
      }
      ordered.push(a);
    }

    for (const a of ordered) {
      const refId = a.activityDetails?.referenceId;
      if (refId == null || refId === '') continue;
      const game: 'D1' | 'D2' = a.game || 'D2';
      const details = a.activityDetails as {
        mode?: number;
        modes?: number[];
        directorActivityHash?: string | number;
        referenceId?: string | number;
        activityTypeHash?: string | number;
      };
      const rawMode = srlGroupingMode(a, game) ?? details?.mode ?? 0;
      const classified = classifyPvp({
        game,
        modes: details?.modes ?? (a as { modes?: number[] }).modes,
        mode: rawMode,
        directorActivityHash: details?.directorActivityHash,
        referenceId: refId,
        activityTypeHash: details?.activityTypeHash,
      });
      // Canonical mode so Trials rows stay in Trials tiles even when history reported AllPvP (5).
      let effectiveMode = rawMode;
      if (classified.bucket === 'trials-nine') effectiveMode = 39;
      else if (classified.bucket === 'trials-d1') effectiveMode = 14;
      else if (classified.bucket === 'trials-too' || classified.bucket === 'trials-freelance') effectiveMode = 84;
      else if (rawMode === 94 || rawMode === 29) effectiveMode = rawMode;

      const key = `${refId}|${game}|${effectiveMode}`;
      const existing = aggByKey.get(key) || { runs: 0, clears: 0, timeSeconds: 0, mode: effectiveMode };
      existing.runs += 1;
      if (isActivityCompleted(a)) {
        existing.clears += 1;
      }
      const seconds = this.getActivityDurationSeconds(a);
      existing.timeSeconds += seconds;
      if (isDurationCappedSeconds(seconds)) {
        existing.atLeast = true;
      }
      existing.mode = effectiveMode;
      const instanceId = a.activityDetails?.instanceId != null ? String(a.activityDetails.instanceId) : undefined;
      const period = a.period;
      if (period) {
        if (!existing.lastPlayed || new Date(period).getTime() > new Date(existing.lastPlayed).getTime()) {
          existing.lastPlayed = period;
          existing.lastPlayedInstanceId = instanceId;
        }
      }
      aggByKey.set(key, existing);
      if (instanceId) {
        const list = instanceIdsByKey.get(key) || [];
        list.push(instanceId);
        instanceIdsByKey.set(key, list);
      }
    }

    const rows: ActivityCountRow[] = [];
    for (const [key, agg] of aggByKey) {
      const [referenceId, game] = key.split('|');
      const isD1 = game === 'D1';
      const name = this.manifest.getActivityName(referenceId, isD1);
      let mode = agg.mode ?? 0;
      let baseName: string;
      let variantName: string;
      if (isD1) {
        // Prefer D1 raid family map so VoG/Crota/KF/WotM variants roll up like Firsts.
        const d1Family = ActivityDbService.getD1FamilyName(referenceId);
        if (d1Family) {
          baseName = d1Family;
          const full = name || d1Family;
          variantName = full === d1Family ? '' : full.replace(d1Family, '').replace(/^[:\s-]+/, '').trim();
        } else {
          baseName = name || `Unknown (${referenceId})`;
          variantName = '';
        }
      } else {
        baseName = this.manifest.getActivityFamilyName(referenceId) || name || `Unknown (${referenceId})`;
        const fullName = name || baseName;
        if (fullName === baseName) {
          variantName = '';
        } else {
          let v = fullName.replace(baseName, '').trim();
          if (v.startsWith(':')) v = v.slice(1).trim();
          variantName = v || '';
        }
      }
      const baseNameLower = baseName.toLowerCase().trim();
      const rebucket = !isD1 ? REBUCKET_ENCOUNTER_ROWS[baseNameLower] : undefined;
      if (rebucket) {
        baseName = rebucket.baseName;
        variantName = rebucket.variantName;
        mode = rebucket.mode;
      } else if (EXCLUDE_FROM_BREAKDOWN.has(baseNameLower)) {
        // Exclude dungeon/raid encounter nodes so they don't appear as standalone activities
        continue;
      }
      const runs = agg.runs;
      const clears = agg.clears;
      const fails = Math.max(0, runs - clears);
      rows.push({
        referenceId,
        game: game as 'D1' | 'D2',
        baseName,
        variantName,
        mode,
        runs,
        clears,
        fails,
        timeSeconds: agg.timeSeconds,
        ...(agg.atLeast ? { atLeast: true } : {}),
        lastPlayed: agg.lastPlayed,
        lastPlayedInstanceId: agg.lastPlayedInstanceId
      });
    }

    // When the stored activity has no duration (common for D1 — the D1 list API often omits it), use PGCR cache.
    // D2 list API includes duration per activity so we rarely need this; same read path for both (getActivityDurationSeconds).
    const d1ZeroTimeInstanceIds: string[] = [];
    const keyToInstanceIdsForBackfill = new Map<string, string[]>();
    for (const [key, agg] of aggByKey) {
      const parts = key.split('|');
      const game = parts[1];
      if (game !== 'D1' || agg.timeSeconds !== 0) continue;
      const ids = instanceIdsByKey.get(key);
      if (!ids?.length) continue;
      d1ZeroTimeInstanceIds.push(...ids);
      keyToInstanceIdsForBackfill.set(key, ids);
    }
    if (d1ZeroTimeInstanceIds.length > 0) {
      // D1 PGCRs are prefetched (throttled) when activity history is synced; we only read from cache here
      const pgcrBatch = await this.pgcrCache.getBatch(d1ZeroTimeInstanceIds);
      for (const row of rows) {
        if (row.game !== 'D1' || row.timeSeconds !== 0) continue;
        const key = `${row.referenceId}|${row.game}|${row.mode}`;
        const ids = keyToInstanceIdsForBackfill.get(key);
        if (!ids?.length) continue;
        let sum = 0;
        for (const id of ids) {
          const pgcr = pgcrBatch.get(id);
          if (pgcr?.duration != null) {
            sum += pgcr.duration;
            if (isDurationCappedSeconds(pgcr.duration)) row.atLeast = true;
          }
        }
        if (sum > 0) row.timeSeconds = sum;
      }
    }

    // Optional deduplication step: merge different variants of the same activity
    // (e.g. normal vs. Nightfall versions of the same strike) into a single row
    // using the manifest's activity family name.
    const familyMap = new Map<string, ActivityCountRow>();
    for (const row of rows) {
      // Group by base activity + variant + game + type so that distinct
      // variants (e.g. Nightfall vs Grandmaster) stay separate, but exact
      // duplicates merge.
      const key = `${row.baseName}|${row.variantName}|${row.game}|${row.mode}`;
      const existing = familyMap.get(key);
      if (!existing) {
        familyMap.set(key, { ...row });
      } else {
        existing.runs += row.runs;
        existing.clears += row.clears;
        existing.fails += row.fails;
        existing.timeSeconds += row.timeSeconds;
        if (row.atLeast) existing.atLeast = true;
        if (row.lastPlayed) {
          if (!existing.lastPlayed || new Date(row.lastPlayed).getTime() > new Date(existing.lastPlayed).getTime()) {
            existing.lastPlayed = row.lastPlayed;
            existing.lastPlayedInstanceId = row.lastPlayedInstanceId;
          }
        }
      }
    }

    const dedupedRows = Array.from(familyMap.values());

    const modeOrder = (m: number) => MODE_ORDER[m] ?? MODE_ORDER_DEFAULT;
    dedupedRows.sort((a, b) => {
      const orderA = modeOrder(a.mode);
      const orderB = modeOrder(b.mode);
      if (orderA !== orderB) return orderA - orderB;
      const runDiff = b.runs - a.runs;
      if (runDiff !== 0) return runDiff;
      // Within the same type and count, sort by base name then variant.
      const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
      if (baseCmp !== 0) return baseCmp;
      return (a.variantName || '').localeCompare(b.variantName || '');
    });

    this.activityCountsCache.set(cacheKey, dedupedRows);
    return dedupedRows;
  }

  /**
   * Resolve story mission to campaign/season for ordering. Uses curated list when
   * manifest/API don't provide season. Unknown missions sort last.
   */
  getStorySortKey(baseName: string): { order: number; season: string } {
    const key = (baseName || '').toLowerCase().trim();
    const entry = STORY_CAMPAIGN_BY_BASE_NAME[key];
    return entry ?? { order: STORY_UNKNOWN_ORDER, season: STORY_UNKNOWN_SEASON };
  }

  /** Exotic mission sort order by release; unknown missions sort last. */
  getExoticMissionSortKey(baseName: string): number {
    const key = (baseName || '').toLowerCase().trim();
    return EXOTIC_MISSION_ORDER[key] ?? EXOTIC_MISSION_UNKNOWN_ORDER;
  }

  /** Raid sort order by release (same as Firsts view); unknown sort last. */
  getRaidSortKey(baseName: string, game: 'D1' | 'D2'): number {
    const key = (baseName || '').toLowerCase().trim();
    const order = game === 'D1' ? RAID_RELEASE_ORDER_D1 : RAID_RELEASE_ORDER_D2;
    const idx = order.indexOf(key);
    return idx >= 0 ? idx : RELEASE_ORDER_UNKNOWN;
  }

  /** Dungeon sort order by release (D2); unknown sort last. */
  getDungeonSortKey(baseName: string): number {
    const key = (baseName || '').toLowerCase().trim();
    const idx = DUNGEON_RELEASE_ORDER.indexOf(key);
    return idx >= 0 ? idx : RELEASE_ORDER_UNKNOWN;
  }

  /**
   * Determine if a row belongs to a name-based override section. Returns the override key or null.
   * Order of checks: Battlegrounds → Story Strikes → Exotic Story Missions → Seasonal Arena.
   */
  private getSectionOverride(row: ActivityCountRow): SectionOverrideKey | null {
    const base = (row.baseName || '').toLowerCase().trim();
    const mode = row.mode ?? 0;
    const game = row.game || 'D2';

    if (game === 'D1' && PRISON_OF_ELDERS_MODES.has(mode)) return 'prison-of-elders';
    // Dungeons are Destiny 2 only.
    if (game === 'D2' && DUNGEON_MODES.has(mode)) return 'dungeon';
    // Gambit is Destiny 2 only. Never treat bare mode 0 as Gambit (dumps Crucible/seasonal into Gambit).
    if (game === 'D2') {
      if (GAMBIT_MODES.has(mode)) return 'gambit';
      if (mode === 0 && (GAMBIT_MODE_ZERO_NAMES.has(base) || base.includes('emerald coast'))) {
        return 'gambit';
      }
    }
    if (NIGHTFALL_MODES.has(mode)) return 'nightfall';
    // Battlegrounds before Strike — they share playlist strike modes (3/18/46/47).
    if (game === 'D2' && BATTLEGROUNDS_MODES.has(mode) && base.includes('battleground')) {
      return 'battlegrounds';
    }
    if (STRIKE_MODES.has(mode)) return 'strikes';
    if (isSrlActivity(row.referenceId, row.baseName, mode, game)) return 'sparrow-racing-league';
    // Trials peeled above Crucible; Osiris vs Nine are separate tiles (separate modes).
    {
      const classified = classifyPvp({
        game: game === 'D1' ? 'D1' : 'D2',
        mode,
        referenceId: row.referenceId,
      });
      const trialsKey = trialsSectionKey(classified.bucket);
      if (trialsKey) return trialsKey;
      if (PVP_MODES.has(mode)) return 'pvp';
    }
    // Mode 0 / untyped: use manifest activity type so Crucible/Gambit/etc. land correctly.
    if (mode === 0) {
      const typed = this.manifest.getActivityType(row.referenceId, mode, game === 'D1');
      if (typed === 'crucible') return 'pvp';
      if (typed === 'gambit' && game === 'D2') return 'gambit';
      if (typed === 'sparrow-racing-league') return 'sparrow-racing-league';
      if (typed === 'nightfall') return 'nightfall';
      if (typed === 'strike') return 'strikes';
      if (typed === 'dungeon' && game === 'D2') return 'dungeon';
    }
    // D1 archive/history often leaves mode 0; use D1 activity type so PvP maps land in Crucible.
    if (game === 'D1') {
      const d1Type = this.manifest.getActivityType(row.referenceId, mode, true);
      if (d1Type === 'crucible') return 'pvp';
      if (d1Type === 'sparrow-racing-league') return 'sparrow-racing-league';
      if (d1Type === 'nightfall') return 'nightfall';
      if (d1Type === 'strike') return 'strikes';
    }
    // D2-only curated peels — never apply to Destiny 1 rows (same class of bug as D1 Gambit).
    if (game === 'D2') {
      if (STORY_STRIKES_MODES.has(mode)) {
        if (base.includes('pirate hideout')) return 'story-strikes';
        if (base.startsWith('sever - ') || base === 'sever') return 'story-strikes';
        if (STORY_STRIKES_BASE_NAMES.has(base)) return 'story-strikes';
      }

      if (EXOTIC_STORY_MODES.has(mode)) {
        if (EXOTIC_STORY_BASE_NAMES.has(base)) return 'exotic-story-missions';
        if (base.includes('avalon') || base.includes('node.ovrd')) return 'exotic-story-missions';
      }

      if (
        SEASONAL_ARENA_MODES.has(mode) &&
        (SEASONAL_ARENA_BASE_NAMES.has(base) || [77, 78, 83, 85, 86].includes(mode))
      ) {
        return 'seasonal-arena';
      }
    }

    return null;
  }

  /** Resolve section order for grouping. Override sections use SECTION_OVERRIDE_ORDER; mode sections use MODE_ORDER. */
  private getSectionOrder(sectionKey: string, mode?: number): number {
    if (sectionKey in SECTION_OVERRIDE_ORDER) return SECTION_OVERRIDE_ORDER[sectionKey as SectionOverrideKey];
    if (mode != null) return MODE_ORDER[mode] ?? MODE_ORDER_DEFAULT;
    return MODE_ORDER_DEFAULT;
  }

  /** Group rows by section (override or mode), then by game (D1/D2). Override sections pull activities by name. */
  groupRowsByType(rows: ActivityCountRow[]): { type: string; label: string; game?: 'D1' | 'D2'; rows: ActivityCountRow[] }[] {
    // Group by (sectionKey, game). sectionKey is override key string or 'mode-N'
    const groupMap = new Map<string, Map<'D1' | 'D2', ActivityCountRow[]>>();

    for (const row of rows) {
      const override = this.getSectionOverride(row);
      const sectionKey = override ?? `mode-${row.mode ?? 0}`;
      const game = row.game || 'D2';

      if (!groupMap.has(sectionKey)) groupMap.set(sectionKey, new Map());
      const byGame = groupMap.get(sectionKey)!;
      if (!byGame.has(game)) byGame.set(game, []);
      byGame.get(game)!.push(row);
    }

    const modeOrder = (m: number) => MODE_ORDER[m] ?? MODE_ORDER_DEFAULT;
    const entries = Array.from(groupMap.entries()).sort((a, b) => {
      const [keyA, keyB] = [a[0], b[0]];
      const modeA = keyA.startsWith('mode-') ? parseInt(keyA.slice(5), 10) : undefined;
      const modeB = keyB.startsWith('mode-') ? parseInt(keyB.slice(5), 10) : undefined;
      const orderA = this.getSectionOrder(keyA, modeA);
      const orderB = this.getSectionOrder(keyB, modeB);
      if (orderA !== orderB) return orderA - orderB;
      return keyA.localeCompare(keyB);
    });

    const result: { type: string; label: string; game?: 'D1' | 'D2'; rows: ActivityCountRow[] }[] = [];
    for (const [sectionKey, byGame] of entries) {
      const isOverride = sectionKey in SECTION_OVERRIDE_LABELS;
      const mode = sectionKey.startsWith('mode-') ? parseInt(sectionKey.replace('mode-', ''), 10) : undefined;
      const games = [...byGame.keys()].sort((a, b) => (a === 'D1' ? 0 : 1) - (b === 'D1' ? 0 : 1));
      for (const game of games) {
        const labelBase = isOverride ? SECTION_OVERRIDE_LABELS[sectionKey as SectionOverrideKey] : this.modeToLabel(mode ?? 0, game);
        const groupRows = byGame.get(game)!;
        result.push({
          type: sectionKey,
          label: `${labelBase} – ${game}`,
          game,
          rows: this.sortRowsForSection(sectionKey, mode, groupRows, game)
        });
      }
    }
    return result;
  }

  /** Sort rows within a section. Delegates to sortRowsForMode for mode sections; uses section-specific sort for overrides. */
  private sortRowsForSection(sectionKey: string, mode: number | undefined, list: ActivityCountRow[], game?: 'D1' | 'D2'): ActivityCountRow[] {
    if (sectionKey === 'dungeon') {
      return list.sort((a, b) => {
        const oa = this.getDungeonSortKey(a.baseName);
        const ob = this.getDungeonSortKey(b.baseName);
        if (oa !== ob) return oa - ob;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (
      sectionKey === 'prison-of-elders' ||
      sectionKey === 'gambit' ||
      sectionKey === 'nightfall' ||
      sectionKey === 'strikes' ||
      sectionKey === 'trials-osiris' ||
      sectionKey === 'trials-nine' ||
      sectionKey === 'pvp' ||
      sectionKey === 'sparrow-racing-league'
    ) {
      return list.sort((a, b) => {
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (sectionKey === 'seasonal-arena') {
      return list.sort((a, b) => {
        const ka = SEASONAL_ARENA_ORDER[(a.baseName || '').toLowerCase().trim()] ?? SEASONAL_ARENA_UNKNOWN;
        const kb = SEASONAL_ARENA_ORDER[(b.baseName || '').toLowerCase().trim()] ?? SEASONAL_ARENA_UNKNOWN;
        if (ka !== kb) return ka - kb;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (sectionKey === 'battlegrounds' || sectionKey === 'story-strikes') {
      return list.sort((a, b) => {
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (sectionKey === 'exotic-story-missions') {
      return list.sort((a, b) => {
        const oa = this.getExoticMissionSortKey(a.baseName);
        const ob = this.getExoticMissionSortKey(b.baseName);
        if (oa !== ob) return oa - ob;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    return this.sortRowsForMode(mode ?? 0, list, game);
  }

  /** Sort rows within a mode: Story (2) by campaign; Raid (4)/Dungeon (82) by release; Relic/Dares/etc by exotic order; others by name. */
  private sortRowsForMode(mode: number, list: ActivityCountRow[], game?: 'D1' | 'D2'): ActivityCountRow[] {
    if (mode === 2) { // Story
      return list.sort((a, b) => {
        const ka = this.getStorySortKey(a.baseName);
        const kb = this.getStorySortKey(b.baseName);
        if (ka.order !== kb.order) return ka.order - kb.order;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (mode === 4 && game) { // Raid
      return list.sort((a, b) => {
        const oa = this.getRaidSortKey(a.baseName, game);
        const ob = this.getRaidSortKey(b.baseName, game);
        if (oa !== ob) return oa - ob;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    if (mode === 82 && game === 'D2') { // Dungeon (D2 only)
      return list.sort((a, b) => {
        const oa = this.getDungeonSortKey(a.baseName);
        const ob = this.getDungeonSortKey(b.baseName);
        if (oa !== ob) return oa - ob;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    // Relic (92), Dares (85), Sundial (83), Menagerie (77), and exotic-style activities
    if ([92, 85, 83, 77, 78, 86].includes(mode)) {
      return list.sort((a, b) => {
        const oa = this.getExoticMissionSortKey(a.baseName);
        const ob = this.getExoticMissionSortKey(b.baseName);
        if (oa !== ob) return oa - ob;
        const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
        if (baseCmp !== 0) return baseCmp;
        return (a.variantName || '').localeCompare(b.variantName || '');
      });
    }
    // Default: sort by activity name (baseName then variantName)
    return list.sort((a, b) => {
      const baseCmp = (a.baseName || '').localeCompare(b.baseName || '');
      if (baseCmp !== 0) return baseCmp;
      return (a.variantName || '').localeCompare(b.variantName || '');
    });
  }

  private modeToLabel(mode: number, game?: 'D1' | 'D2'): string {
    if (mode === 0) return 'Unknown activity';
    if (game === 'D1' && mode === 82) return 'Unknown'; // Dungeons do not exist in D1
    if (game === 'D1' && D1_MODE_DISPLAY_OVERRIDES[mode]) return D1_MODE_DISPLAY_OVERRIDES[mode];
    const name = DESTINY_ACTIVITY_MODE_NAMES[mode];
    if (name) return name;
    return `Mode ${mode}`;
  }

  /**
   * Per-match Trials stats from stored history (standing / KDA / time).
   * Source: IndexedDB activity history values — not inferred flawless/Lighthouse.
   */
  async getTrialsDetailForScopes(scopes: BreakdownMembershipScope[]): Promise<TrialsBreakdownDetail> {
    if (scopes.length === 0) {
      return aggregateTrialsBreakdown([]);
    }
    const cacheKey = `trials|${this.scopeCacheKey(scopes)}`;
    const cached = this.trialsDetailCache.get(cacheKey);
    if (cached) return cached;

    const allActivities: StoredActivity[] = [];
    for (const scope of scopes) {
      const list = await this.activityDb.getActivitiesForMembershipAndGame(scope.membershipId, scope.game);
      for (const a of list) {
        allActivities.push({ ...a, game: scope.game });
      }
    }

    const detail = aggregateTrialsBreakdown(allActivities, (ref, game) => {
      const name = this.manifest.getActivityName(ref, game === 'D1');
      if (name) return name;
      const family = game === 'D2' ? this.manifest.getActivityFamilyName(ref) : '';
      return family || 'Unknown activity';
    });
    this.trialsDetailCache.set(cacheKey, detail);
    return detail;
  }

  /** @deprecated Prefer getTrialsDetailForScopes. */
  async getTrialsDetail(membershipIds: string[]): Promise<TrialsBreakdownDetail> {
    const scopes: BreakdownMembershipScope[] = membershipIds.flatMap(membershipId => [
      { membershipId, game: 'D1' as const },
      { membershipId, game: 'D2' as const },
    ]);
    return this.getTrialsDetailForScopes(scopes);
  }

  /**
   * Top Trials teammates from Played With partners filtered to Trials instance overlap.
   * When partner rows lack per-instance data, returns [] (do not invent).
   */
  trialsTeammatesFromPartners(
    partners: Array<{ membershipId: string; displayName: string; instanceIds?: string[] }>,
    trialsInstanceIds: string[],
    limit = 10
  ): TrialsTeammateRow[] {
    if (!partners?.length || !trialsInstanceIds?.length) return [];
    const trialsSet = new Set(trialsInstanceIds.map(String));
    const rows: TrialsTeammateRow[] = [];
    for (const p of partners) {
      const ids = p.instanceIds || [];
      let matchesTogether = 0;
      for (const id of ids) {
        if (trialsSet.has(String(id))) matchesTogether++;
      }
      if (matchesTogether > 0) {
        rows.push({
          membershipId: p.membershipId,
          displayName: p.displayName || p.membershipId,
          matchesTogether,
        });
      }
    }
    return rows.sort((a, b) => b.matchesTogether - a.matchesTogether).slice(0, limit);
  }

  /**
   * Top Trials fireteam partners from cached PGCRs for Trials instance IDs.
   * Opponents are out of scope — only players on the same team as a selected membership.
   */
  async getTrialsTeammatesFromPgcr(
    membershipIds: string[],
    trialsInstanceIds: string[],
    limit = 10
  ): Promise<TrialsTeammateRow[]> {
    if (!membershipIds.length || !trialsInstanceIds.length) return [];
    const ourIds = new Set(membershipIds.map(String));
    const counts = new Map<string, { displayName: string; matchesTogether: number }>();
    // Cap PGCR lookups so a huge Trials history does not stall Breakdown.
    const ids = trialsInstanceIds.slice(0, 800);
    const batch = await this.pgcrCache.getBatch(ids);
    for (const pgcr of batch.values()) {
      const players = pgcr?.players;
      if (!players?.length) continue;
      const ours = players.filter(p => p.id && ourIds.has(String(p.id)));
      if (!ours.length) continue;
      const ourTeams = new Set(ours.map(p => p.team).filter(t => t != null));
      for (const p of players) {
        if (!p.id || ourIds.has(String(p.id))) continue;
        if (ourTeams.size && p.team != null && !ourTeams.has(p.team)) continue;
        const id = String(p.id);
        const name = p.name || id;
        const prev = counts.get(id);
        if (prev) {
          prev.matchesTogether += 1;
          if (name && name !== id) prev.displayName = name;
        } else {
          counts.set(id, { displayName: name, matchesTogether: 1 });
        }
      }
    }
    return [...counts.entries()]
      .map(([membershipId, v]) => ({
        membershipId,
        displayName: v.displayName,
        matchesTogether: v.matchesTogether,
      }))
      .sort((a, b) => b.matchesTogether - a.matchesTogether)
      .slice(0, limit);
  }
}
