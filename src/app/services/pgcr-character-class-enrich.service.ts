import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
import { ActivityHistory } from '../models/activity-history.model';
import { ActivityWithMembership } from '../models/activity-with-membership.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { gameInstanceKey } from '../utils/heatmap-filters';
import { resolveClassFromLoadedCharacters } from '../utils/character-class-from-characters';
import { PgcrBatchCharacter } from './activity-pgcr-batch.service';

/**
 * Host for non-blocking PGCR character-class enrichment (CODE_CLEANUP_SPEC).
 * Must remain non-fatal and progress-friendly for weak machines.
 */
export interface PgcrCharacterClassEnrichHost {
  getSelectedPlayers(): PlayerSearchDisplay[];
  getPlayerKey(player: PlayerSearchDisplay): string;
  getSelectedCharacterId(playerKey: string): string;
  getPlatformName(membershipType: number | undefined): string;
  getPgcrBatchSize(): number;
  updateLoadingProgress(
    phase: 'pgcr',
    current: number,
    total: number,
    message: string
  ): void;
  validatePgcrBatch(
    activities: ActivityHistory[],
    character: PgcrBatchCharacter,
    startIdx: number
  ): Promise<ActivityHistory[]>;
  getFilteredActivitiesForDate(): ActivityWithMembership[];
  /** Already-loaded character lists keyed by canonical account key (game|membershipType|membershipId). */
  getCharactersByAccount?(): Record<string, readonly unknown[] | undefined>;
}

/**
 * Enrich activities with characterClass.
 * Uses the stored characterId and the already-loaded character list first, and only
 * looks up PGCRs for activities whose character is not in that list.
 * Extracted from PlayerSearchComponent.enrichActivitiesWithCharacterClass.
 */
@Injectable({ providedIn: 'root' })
export class PgcrCharacterClassEnrichService {
  async enrichActivitiesWithCharacterClass(
    host: PgcrCharacterClassEnrichHost,
    activities: ActivityHistory[]
  ): Promise<void> {
    try {
      if (!activities || activities.length === 0) return;

      const players = (host.getSelectedPlayers() || []).filter(Boolean);
      const charactersByAccount = host.getCharactersByAccount?.() || {};
      const batchSize = host.getPgcrBatchSize();

      const belongsTo = (a: ActivityHistory, player: PlayerSearchDisplay): boolean =>
        !a.characterClass &&
        (a as any).membershipId === player.membershipId &&
        (!(a as any).game || (a as any).game === player.game) &&
        ((a as any).membershipType == null ||
          player.membershipType == null ||
          Number((a as any).membershipType) === Number(player.membershipType));

      const unresolvedFor = (player: PlayerSearchDisplay): ActivityHistory[] => {
        const unresolved: ActivityHistory[] = [];
        for (const a of activities) {
          if (!belongsTo(a, player)) continue;
          const cls = resolveClassFromLoadedCharacters(
            a as any,
            {
              game: (player as any).game,
              membershipType: player.membershipType,
              membershipId: player.membershipId,
            },
            charactersByAccount
          );
          if (cls) {
            (a as any).characterClass = cls;
          } else {
            unresolved.push(a);
          }
        }
        return unresolved;
      };

      const pending = new Map<PlayerSearchDisplay, ActivityHistory[]>();
      let totalBatches = 0;
      for (const player of players) {
        const unresolved = unresolvedFor(player);
        pending.set(player, unresolved);
        if (unresolved.length > 0) {
          totalBatches += Math.ceil(unresolved.length / batchSize);
        }
      }

      // Do NOT write host.updateLoadingProgress here. Background class enrich used to
      // leave loadingProgress stuck on "PGCRs… N of N", which blocked
      // scheduleAfterBrowseReady (Firsts solos / flawless / clear counts never ran).
      let currentBatch = 0;

      for (const player of players) {
        const actsForPlayer = pending.get(player) || [];
        if (actsForPlayer.length === 0) continue;

        const character: PgcrBatchCharacter = {
          characterId: host.getSelectedCharacterId(host.getPlayerKey(player)) || '',
          membershipType: player.membershipType,
          membershipId: player.membershipId,
          game: (player as any).game === 'D1' ? 'D1' : 'D2',
        };

        for (let idx = 0; idx < actsForPlayer.length; idx += batchSize) {
          if (environment.debug) {
            console.log('[Load] PGCR batch', {
              displayName: (player as any).displayName,
              platform: host.getPlatformName(player.membershipType),
              batch: currentBatch + 1,
              of: totalBatches,
              startIdx: idx,
            });
          }
          const validated = await host.validatePgcrBatch(actsForPlayer, character, idx);
          currentBatch += 1;
          if (!validated || validated.length === 0) continue;

          const clsByInstance = new Map<string, string | undefined>();
          for (const v of validated) {
            const iid = gameInstanceKey(v as any, character.game as 'D1' | 'D2');
            if (iid && v.characterClass) {
              clsByInstance.set(iid, v.characterClass);
            }
          }
          if (clsByInstance.size === 0) continue;

          for (const a of activities) {
            const iid = gameInstanceKey(a as any);
            if (iid && !a.characterClass && clsByInstance.has(iid)) {
              (a as any).characterClass = clsByInstance.get(iid);
            }
          }
        }
      }

      for (const a of host.getFilteredActivitiesForDate()) {
        if (!a.characterClass) {
          const match = activities.find(
            x => gameInstanceKey(x as any) === gameInstanceKey(a as any)
          );
          if (match?.characterClass) {
            (a as any).characterClass = match.characterClass;
          }
        }
      }
    } catch (_) {
      // Non-fatal: if PGCR fetch fails, we simply skip class icons
    }
  }
}
