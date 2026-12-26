/** Shared types for player-search view models (CODE_CLEANUP_SPEC). */
import { ChangeDetectorRef } from '@angular/core';
import { SafeHtml } from '@angular/platform-browser';
import { DestinyManifestService } from '../../core/data/manifest.service';
import { PlayerSearchResult } from '../../core/data/bungie-api.service';
import { ActivityHistory, Character } from '../../models/activity-history.model';
import { ActivityWithMembership } from '../../models/activity-with-membership.model';
import { DungeonSoloFirst } from '../../models/dungeon-solo-first.model';
import { ActivityFirstCompletion } from '../../models/guardian-firsts.model';
import { PlayerSearchDisplay } from '../../models/player-search-display.model';
import { AssetUrlService } from '../../services/asset-url.service';
import { FirstActivityService } from '../../services/first-activity.service';
import type { PantheonEventId } from '../../config/pantheon.config';
import type { FirstsVariantGroup } from '../../utils/firsts-variant-grouping';

export interface TypeGroup {
  name: string;
  type: string;
  icon: SafeHtml | null;
  activities: ActivityWithMembership[];
  image?: SafeHtml | null;
  isD1: boolean;
  /** Track PGCR instanceIds already included to prevent cross-platform duplicates */
  seenInstanceIds?: Set<string>;
}

export interface YearGroup {
  year: string;
  typeGroups: TypeGroup[];
}

export interface ChronologicalActivityRow {
  activity: ActivityWithMembership;
  activityName: string;
  activityType: string;
  version: string;
  isD1: boolean;
  game: 'D1' | 'D2';
}

export interface GameGroup {
  game: 'D1' | 'D2';
  yearGroups: YearGroup[];
}

export type CharacterWithGame = Character & {
  game?: 'D1' | 'D2';
  mode?: number;
  membershipType: number;
  membershipId: string;
};

export interface ActivityCache {
  activities: ActivityHistory[];
  timestamp: number;
  type: string;
  game: string;
}

export interface VerificationResult {
  profileName: string;
  characterId: string;
  characterClass: string;
  apiCount: number;
  dbCount: number;
  synced: boolean;
  missingIds: string[];
}

export interface TitleObjective {
  complete: boolean;
  progress?: number;
  completionValue?: number;
  objectiveHash?: number;
  visible?: boolean;
}

export interface TitleRecord {
  completed: boolean;
  objectives?: TitleObjective[];
  state: number;
  completedCount?: number;
}

export interface ProfileRecordsResponse {
  data?: {
    records?: { [key: string]: TitleRecord };
    privacy?: number;
  };
  error?: string;
}

/** Fields getFirstClearElapsedLabel reads when naming a first clear. */
export interface FirstClearElapsedSource {
  game?: string;
  completionDate?: string;
  period?: string;
  name?: string;
  storySubtitle?: string;
  referenceId?: string | number;
  activityDetails?: { referenceId?: string };
}

export interface FirstsBaseNameGroup {
  baseName: string;
  versions: ActivityFirstCompletion[];
}

export interface PantheonFirstsGroup extends FirstsBaseNameGroup {
  cardTitle: string;
}

/**
 * Host surface for the firsts-tab free functions.
 * firsts-mixin can reuse this when that file is typed.
 * Protected state fields are listed here so the helpers can read them.
 */
export interface PlayerSearchFirstsMethodsHost {
  guardianFirsts: ActivityFirstCompletion[];
  guardianFirstsMap: { [membershipId: string]: ActivityFirstCompletion[] };
  aggregateGuardianFirsts: ActivityFirstCompletion[];
  selectedPlayers: PlayerSearchDisplay[];
  characters: { [key: string]: readonly unknown[] };
  dungeonSoloFirsts: { [membershipId: string]: DungeonSoloFirst[] };
  selectedAccountKeysForFirsts: Set<string>;
  activeFirstsGame: 'D1' | 'D2';
  activeFirstsTab: string;
  firstsSectionFilter: 'all' | 'first-ever' | 'story' | 'pantheon-events' | 'raids' | 'dungeons';
  perCharacterExpanded: { [key: string]: boolean };
  firstEverActivities: { [playerKey: string]: ActivityHistory | undefined };
  manifest: DestinyManifestService;
  assetUrl: AssetUrlService;
  cdr: ChangeDetectorRef;
  firstActivityService: FirstActivityService;
  getPlayerKey(player: { membershipId: string; membershipType: number; game?: 'D1' | 'D2' }): string;
  getActivityName(first: FirstClearElapsedSource, isD1: boolean): string;
  getExpandKey(player: PlayerSearchDisplay, kind: 'first-ever' | 'raid' | 'dungeon'): string;
  getFirstsForPlayer(player: PlayerSearchDisplay): ActivityFirstCompletion[];
  sortRaids(list: ActivityFirstCompletion[], game: 'D1' | 'D2'): ActivityFirstCompletion[];
  sortDungeons(list: ActivityFirstCompletion[]): ActivityFirstCompletion[];
  getGroupedPantheonEvent(eventId: PantheonEventId): PantheonFirstsGroup[];
  getGroupedLegacyPantheonRaids(): PantheonFirstsGroup[];
  getAggregateRaids(game: 'D1' | 'D2'): ActivityFirstCompletion[];
  getAggregateDungeons(game: 'D1' | 'D2'): ActivityFirstCompletion[];
  groupActivitiesByBaseName(activities: ActivityFirstCompletion[]): FirstsBaseNameGroup[];
  getActivityVersion(activityName: string): string;
  getGroupedRaids(game: 'D1' | 'D2'): FirstsBaseNameGroup[];
  getGroupedRegularRaids(): FirstsBaseNameGroup[];
  getD1RaidVariantName(referenceId: string, manifestName: string): string;
  isD1Player(player: PlayerSearchResult | PlayerSearchDisplay | undefined): boolean;
  openExternalPGCRForFirst(first: ActivityFirstCompletion): void;
  openExternalPGCR(activity: ActivityHistory, isD1: boolean, event?: MouseEvent): void;
  getPlatformIconUrl(membershipType: number): string;
  deriveFirstEverFromLoadedFirsts(
    player: PlayerSearchDisplay,
    loadedFirsts?: ActivityFirstCompletion[]
  ): ActivityHistory | undefined;
  firstCompletionToActivityHistory(first: ActivityFirstCompletion): ActivityHistory;
  getFirstEverForPlayer(player: PlayerSearchDisplay): ActivityHistory | undefined;
  updatePlatformTabs(): void;
  getPlayerRaids(player: PlayerSearchDisplay, game: 'D1' | 'D2'): ActivityFirstCompletion[];
  getPlayerDungeons(player: PlayerSearchDisplay, game: 'D1' | 'D2'): ActivityFirstCompletion[];
  onSiteAccountCardToggle(accountKey: string): void;
  getAccountKeyForPlayer(player: {
    game?: string;
    membershipId?: string;
    membershipType?: number;
  }): string;
  getFirstsFilteredPlayers(): PlayerSearchDisplay[];
  getFirstsWeightForPlayer(player: PlayerSearchDisplay): number;
  getPlatformName(membershipType: number | undefined): string;
  groupRaidsByBaseName(activities: ActivityFirstCompletion[], game: 'D1' | 'D2'): FirstsVariantGroup[];
}
