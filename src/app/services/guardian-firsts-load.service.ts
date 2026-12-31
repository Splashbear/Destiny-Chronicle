import { Injectable, Optional } from '@angular/core';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { environment } from '../../environments/environment';
import { ActivityHistory } from '../models/activity-history.model';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { ActivityDbService } from './activity-db.service';
import { DungeonSoloFirst } from '../models/dungeon-solo-first.model';
import {
  collectPlayerFirstCompletionsDetailed,
  selectGuardianFirstsForRefresh,
} from '../utils/collect-guardian-firsts';
import { aggregateGuardianFirstsFromLists } from '../utils/guardian-firsts-dedupe';

/**
 * Host for loading / aggregating Guardian Firsts (CODE_CLEANUP_SPEC).
 */
export interface GuardianFirstsLoadHost {
  setLoadingGuardianFirsts(loading: boolean): void;
  setCheckingServerFirsts?(checking: boolean): void;
  setDungeonSoloFirsts?(membershipId: string, data: DungeonSoloFirst[]): void;
  setFlawlessRaidClears?(accountKey: string, clears: Array<{ baseName: string; instanceId: string; period?: string; membershipId?: string }>): void;
  isD1Player(player: PlayerSearchDisplay): boolean;
  getPlayerKey(player: PlayerSearchDisplay): string;
  getCharacterIdsForPlayer(player: PlayerSearchDisplay): string[];
  getGuardianFirstsForPlayer?(playerKey: string): ActivityFirstCompletion[] | undefined;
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
}

/**
 * Per-player Firsts load + aggregate update (CODE_CLEANUP_SPEC).
 * Off the browse-ready critical path — does not touch accountLoadingStatus.
 */
@Injectable({ providedIn: 'root' })
export class GuardianFirstsLoadService {
  private lookupGeneration = 0;
  /** Accounts (per generation) still loading Firsts, so one account finishing cannot clear a sibling's loading state. */
  private readonly activeLoads = new Map<number, number>();
  /** Accounts currently waiting on a server Firsts build (202). */
  private readonly checkingKeys = new Set<string>();

  constructor(
    private activityDb: ActivityDbService,
    @Optional() private archiveApi?: ArchiveApiService
  ) {}

  /** Cancel any in-flight server Firsts poll when the user switches lookup. */
  cancelPendingServerFirsts(): void {
    this.lookupGeneration++;
    this.checkingKeys.clear();
  }

  private setChecking(host: GuardianFirstsLoadHost, key: string, checking: boolean): void {
    if (checking) this.checkingKeys.add(key);
    else this.checkingKeys.delete(key);
    host.setCheckingServerFirsts?.(this.checkingKeys.size > 0);
  }

  async loadDungeonSoloFirsts(
    host: {
      setLoadingSolo(membershipId: string, loading: boolean): void;
      setDungeonSoloFirsts(membershipId: string, data: DungeonSoloFirst[]): void;
      detectChanges(): void;
    },
    membershipId: string
  ): Promise<void> {
    host.setLoadingSolo(membershipId, true);
    try {
      const data = await this.activityDb.getDungeonSoloFirsts(membershipId);
      host.setDungeonSoloFirsts(membershipId, data);
    } catch (error) {
      console.error('[SoloFirsts] Error loading dungeon solos:', error);
      host.setDungeonSoloFirsts(membershipId, []);
    } finally {
      host.setLoadingSolo(membershipId, false);
      host.detectChanges();
    }
  }

  async loadGuardianFirsts(
    host: GuardianFirstsLoadHost,
    player: PlayerSearchDisplay
  ): Promise<void> {
    // Read (never bump) the generation: all accounts of one multi-account load share it.
    // Only cancelPendingServerFirsts() bumps it, on a new search/reset.
    const gen = this.lookupGeneration;
    this.activeLoads.set(gen, (this.activeLoads.get(gen) ?? 0) + 1);
    host.setLoadingGuardianFirsts(true);
    const game = host.isD1Player(player) ? 'D1' : 'D2';
    try {
      // Feature-flagged server-precomputed Firsts path (default OFF).
      if (environment.enableServerFirsts && this.archiveApi?.enabled && player.membershipType) {
        const serverSummary = await this.tryLoadServerFirsts(
          host,
          game,
          player.membershipType,
          player.membershipId,
          gen
        );
        if (gen !== this.lookupGeneration) return;
        if (serverSummary) {
          const pKey = host.getPlayerKey(player);
          const serverFirsts: ActivityFirstCompletion[] = Array.isArray(serverSummary.firstCompletions)
            ? serverSummary.firstCompletions
            : [];
          host.setGuardianFirstsForPlayer(pKey, serverFirsts);
          if (game === 'D2' && Array.isArray(serverSummary.dungeonSoloFirsts)) {
            host.setDungeonSoloFirsts?.(player.membershipId, serverSummary.dungeonSoloFirsts);
          }
          if (game === 'D2' && Array.isArray(serverSummary.flawlessRaidClears)) {
            host.setFlawlessRaidClears?.(pKey, serverSummary.flawlessRaidClears);
          }
          const aggregate = aggregateGuardianFirstsFromLists(host.getGuardianFirstsMapValues());
          host.setAggregateGuardianFirsts(aggregate);
          host.setGuardianFirsts(aggregate);
          host.setFirstEverForPlayer(
            pKey,
            host.deriveFirstEverFromLoadedFirsts(player, serverFirsts) ??
              (await host.computeFirstEverActivityForPlayer(player))
          );
          host.bumpFirstEverActivities();
          return;
        }
      }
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
      const collected = await collectPlayerFirstCompletionsDetailed(this.activityDb, {
        membershipId: player.membershipId,
        characterIds: charIds,
        game,
        includeD1MembershipStoryFirsts: true,
        trace: environment.traceGuardianFirsts,
      });

      const pKey = host.getPlayerKey(player);
      const previous = host.getGuardianFirstsForPlayer?.(pKey);
      const chosen = selectGuardianFirstsForRefresh(previous, collected.firstCompletions, collected.incomplete);
      const sorted = chosen.firsts;
      if (chosen.incomplete) {
        console.warn(
          `[Firsts] Incomplete load for ${pKey} (${collected.unverifiedCount} unverified PGCRs); ` +
            (chosen.preserved ? 'preserving previous verified list' : 'keeping unverified list')
        );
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
      const aggregate = aggregateGuardianFirstsFromLists(host.getGuardianFirstsMapValues());
      host.setAggregateGuardianFirsts(aggregate);
      host.setGuardianFirsts(aggregate);
      host.setFirstEverForPlayer(
        pKey,
        host.deriveFirstEverFromLoadedFirsts(player, sorted) ??
          (await host.computeFirstEverActivityForPlayer(player))
      );
      host.bumpFirstEverActivities();
    } catch (error) {
      console.error('[Firsts] Error loading guardian firsts:', error);
      const pKey = host.getPlayerKey(player);
      host.setGuardianFirstsForPlayer(pKey, []);
      host.setFirstEverForPlayer(pKey, undefined);
      host.bumpFirstEverActivities();
      host.rebuildAggregateGuardianFirstsFromMap();
    } finally {
      const remaining = Math.max(0, (this.activeLoads.get(gen) ?? 1) - 1);
      if (remaining === 0) this.activeLoads.delete(gen);
      else this.activeLoads.set(gen, remaining);
      if (gen === this.lookupGeneration) {
        this.setChecking(host, game + ':' + player.membershipType + ':' + player.membershipId, false);
        if (remaining === 0) host.setLoadingGuardianFirsts(false);
      }
      host.updatePlatformTabs();
      host.checkAndShowAnniversaryBanner();
      host.detectChanges();
    }
  }

  /**
   * Poll GET /firsts/:game/:membershipType/:membershipId while 202 building.
   * Cancels immediately if lookupGeneration advances. Returns null on error/timeout so caller
   * falls back cleanly to the client path.
   */
  private async tryLoadServerFirsts(
    host: GuardianFirstsLoadHost,
    game: 'D1' | 'D2',
    membershipType: number,
    membershipId: string,
    gen: number
  ): Promise<any | null> {
    if (!this.archiveApi) return null;
    const checkKey = game + ':' + membershipType + ':' + membershipId;
    const maxPolls = 12;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      if (gen !== this.lookupGeneration) return null;
      const res = await this.archiveApi.fetchServerFirsts(game, membershipType, membershipId);
      if (gen !== this.lookupGeneration) return null;
      if (!res) {
        this.setChecking(host, checkKey, false);
        return null;
      }
      if (res.status === 200) {
        this.setChecking(host, checkKey, false);
        // Incomplete (unproven) server summaries are not used; fall back to the client path.
        if (res.summary?.fill?.incomplete) return null;
        return res.summary;
      }
      this.setChecking(host, checkKey, true);
      host.detectChanges();
      const waitMs = Math.max(1000, Math.min(4000, res.retryAfterMs || 2000));
      await new Promise<void>((r) => setTimeout(r, waitMs));
    }
    this.setChecking(host, checkKey, false);
    return null;
  }
}
