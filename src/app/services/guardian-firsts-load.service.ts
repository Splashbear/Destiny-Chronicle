import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
import { ActivityHistory } from '../models/activity-history.model';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { ActivityDbService } from './activity-db.service';
import { collectPlayerFirstCompletions } from '../utils/collect-guardian-firsts';
import { aggregateGuardianFirstsFromLists } from '../utils/guardian-firsts-dedupe';

/**
 * Host for loading / aggregating Guardian Firsts (CODE_CLEANUP_SPEC).
 */
export interface GuardianFirstsLoadHost {
  setLoadingGuardianFirsts(loading: boolean): void;
  isD1Player(player: PlayerSearchDisplay): boolean;
  getPlayerKey(player: PlayerSearchDisplay): string;
  getCharacterIdsForPlayer(player: PlayerSearchDisplay): string[];
  setGuardianFirstsForPlayer(playerKey: string, firsts: ActivityFirstCompletion[]): void;
  getGuardianFirstsMapValues(): ActivityFirstCompletion[][];
  setAggregateGuardianFirsts(firsts: ActivityFirstCompletion[]): void;
  setGuardianFirsts(firsts: ActivityFirstCompletion[]): void;
  deriveFirstEverFromLoadedFirsts(
    player: PlayerSearchDisplay,
    sorted: ActivityFirstCompletion[]
  ): ActivityHistory | undefined;
  computeFirstEverActivityForPlayer(
    player: PlayerSearchDisplay
  ): Promise<ActivityHistory | undefined>;
  setFirstEverForPlayer(playerKey: string, activity: ActivityHistory | undefined): void;
  bumpFirstEverActivities(): void;
  rebuildAggregateGuardianFirstsFromMap(): void;
  updatePlatformTabs(): void;
  checkAndShowAnniversaryBanner(): void;
  detectChanges(): void;
  isPlayerStillSelected(playerKey: string): boolean;
  getSelectedPlayerKeys(): string[];
}

/**
 * Per-player Firsts load + aggregate update (CODE_CLEANUP_SPEC).
 * Off the browse-ready critical path — does not touch accountLoadingStatus.
 */
@Injectable({ providedIn: 'root' })
export class GuardianFirstsLoadService {
  constructor(private activityDb: ActivityDbService) {}

  async loadDungeonSoloFirsts(
    host: {
      setLoadingSolo(membershipId: string, loading: boolean): void;
      setDungeonSoloFirsts(membershipId: string, data: unknown[]): void;
      detectChanges(): void;
      isMembershipStillSelected?(membershipId: string): boolean;
    },
    membershipId: string
  ): Promise<void> {
    host.setLoadingSolo(membershipId, true);
    try {
      const data = await this.activityDb.getDungeonSoloFirsts(membershipId);
      if (host.isMembershipStillSelected && !host.isMembershipStillSelected(membershipId)) {
        return;
      }
      host.setDungeonSoloFirsts(membershipId, data);
    } catch (error) {
      console.error('[SoloFirsts] Error loading dungeon solos:', error);
      if (!host.isMembershipStillSelected || host.isMembershipStillSelected(membershipId)) {
        host.setDungeonSoloFirsts(membershipId, []);
      }
    } finally {
      if (!host.isMembershipStillSelected || host.isMembershipStillSelected(membershipId)) {
        host.setLoadingSolo(membershipId, false);
      }
      host.detectChanges();
    }
  }

  async loadGuardianFirsts(
    host: GuardianFirstsLoadHost,
    player: PlayerSearchDisplay
  ): Promise<void> {
    host.setLoadingGuardianFirsts(true);
    const game = host.isD1Player(player) ? 'D1' : 'D2';
    const playerKeyAtStart = host.getPlayerKey(player);
    try {
      const charIds = host.getCharacterIdsForPlayer(player);
      if (environment.traceGuardianFirsts) {
        console.log('[Firsts·trace]', 'ui:loadGuardianFirsts_start', {
          displayName: player.displayName,
          game,
          membershipIdTail: player.membershipId?.slice(-8),
          characterCount: charIds.length,
          characterIdsTail: charIds.map((id) => id.slice(-8)),
        });
      }
      const sorted = await collectPlayerFirstCompletions(this.activityDb, {
        membershipId: player.membershipId,
        characterIds: charIds,
        game,
        includeD1MembershipStoryFirsts: true,
        trace: environment.traceGuardianFirsts,
      });

      const pKey = host.getPlayerKey(player);
      if (!host.isPlayerStillSelected(pKey)) {
        return;
      }
      host.setGuardianFirstsForPlayer(pKey, sorted);
      if (environment.traceGuardianFirsts) {
        const story = sorted.filter((f) => f.type === 'story');
        console.log('[Firsts·trace]', 'ui:after_account_dedupe', {
          playerKey: pKey,
          totalFirsts: sorted.length,
          storyCount: story.length,
          storySummary: story.map((f) => ({
            storyReleaseId: f.storyReleaseId,
            name: f.name,
            instanceId: f.instanceId,
            period: f.completionDate,
          })),
        });
      }
      const aggregateFromSelected = aggregateGuardianFirstsFromLists(
        host.getGuardianFirstsMapValues()
      );
      host.setAggregateGuardianFirsts(aggregateFromSelected);
      host.setGuardianFirsts(aggregateFromSelected);
      const firstEverDerived = host.deriveFirstEverFromLoadedFirsts(player, sorted);
      const firstEver =
        firstEverDerived ?? (await host.computeFirstEverActivityForPlayer(player));
      if (!host.isPlayerStillSelected(pKey)) {
        return;
      }
      host.setFirstEverForPlayer(pKey, firstEver);
      host.bumpFirstEverActivities();
    } catch (error) {
      console.error('[Firsts] Error loading guardian firsts:', error);
      const pKey = host.getPlayerKey(player);
      if (!host.isPlayerStillSelected(pKey)) {
        return;
      }
      host.setGuardianFirstsForPlayer(pKey, []);
      host.setFirstEverForPlayer(pKey, undefined);
      host.bumpFirstEverActivities();
      const aggregateFromSelected = aggregateGuardianFirstsFromLists(
        host.getGuardianFirstsMapValues()
      );
      host.setAggregateGuardianFirsts(aggregateFromSelected);
      host.setGuardianFirsts(aggregateFromSelected);
      host.rebuildAggregateGuardianFirstsFromMap();
    } finally {
      const stillSelected = host.isPlayerStillSelected(playerKeyAtStart);
      const selectionEmpty = (host.getSelectedPlayerKeys?.() || []).length === 0;
      // Do not clear the spinner for a newer player's in-flight Firsts load.
      if (stillSelected || selectionEmpty) {
        host.setLoadingGuardianFirsts(false);
      }
      if (stillSelected) {
        host.updatePlatformTabs();
        host.checkAndShowAnniversaryBanner();
      }
      host.detectChanges();
    }
  }
}
