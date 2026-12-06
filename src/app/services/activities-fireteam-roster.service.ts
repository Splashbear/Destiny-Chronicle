import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { BungieApiService } from '../core/data/bungie-api.service';
import { ActivitiesFireteamService } from './activities-fireteam.service';
import { FireteamStatsService } from './fireteam-stats.service';
import { PGCRCacheService } from './pgcr-cache.service';
import {
  ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY,
  ACTIVITIES_FIRETEAM_LIVE_PGCR_CAP,
  ActivityFireteamLike,
  FireteamInstanceRoster,
  FireteamLineView,
  fireteamCacheKey,
  formatFireteamLine,
  instanceIdOfActivity,
  rosterFromPrunedPgcr,
  splitFireteamInstanceIds,
} from '../utils/activities-fireteam-line';

/**
 * Loads and caches per-instance fireteam lines for the viewed Activities date.
 * No work when the toggle is off. Live PGCR is last resort (cap 10, concurrency 3).
 */
@Injectable({ providedIn: 'root' })
export class ActivitiesFireteamRosterService {
  private readonly toggle = inject(ActivitiesFireteamService);
  private readonly api = inject(ArchiveApiService);
  private readonly pgcrCache = inject(PGCRCacheService);
  private readonly bungie = inject(BungieApiService);
  private readonly fireteamStats = inject(FireteamStatsService);

  /** Signal so OnPush / bindings redraw when rosters arrive. */
  readonly version = signal(0);
  /** True while a roster request (and optional cache/live fill) is in flight. */
  readonly loading = signal(false);

  private rosters = new Map<string, FireteamInstanceRoster>();
  /** membershipId by `${instanceId}\0${nameIndex}` for name taps (not in the DOM). */
  private nameIds = new Map<string, string>();
  private memoryCache = new Map<string, Record<string, FireteamInstanceRoster>>();
  private lastKey = '';
  private inflight: Promise<void> | null = null;
  private liveFetchesForKey = 0;
  private syncToken = 0;

  clear(): void {
    this.syncToken++;
    this.rosters.clear();
    this.nameIds.clear();
    this.lastKey = '';
    this.inflight = null;
    this.liveFetchesForKey = 0;
    this.loading.set(false);
    this.version.update(v => v + 1);
  }

  lineFor(instanceId: string | number | null | undefined): FireteamLineView | null {
    if (!this.toggle.enabled()) return null;
    const id = instanceId == null ? '' : String(instanceId);
    if (!id) return null;
    const roster = this.rosters.get(id);
    const view = formatFireteamLine(roster);
    if (view?.kind === 'with') {
      view.allNames.forEach((n, i) => {
        this.nameIds.set(`${id}\0${i}`, n.membershipId);
      });
    }
    return view;
  }

  membershipIdForName(instanceId: string, nameIndex: number): string | null {
    return this.nameIds.get(`${instanceId}\0${nameIndex}`) || null;
  }

  /**
   * Idempotent sync for the viewed date. No-op when toggle off or still loading.
   * Ignores late responses after toggle-off or date change.
   */
  sync(opts: {
    date: string;
    loading: boolean;
    membershipIds: string[];
    activities: ActivityFireteamLike[];
  }): void {
    if (!this.toggle.enabled()) {
      if (this.rosters.size || this.lastKey) {
        this.clear();
      }
      return;
    }
    if (opts.loading || !opts.date || !opts.membershipIds.length) {
      return;
    }
    const { instanceIds, fireteamInstanceIds } = splitFireteamInstanceIds(opts.activities);
    if (!instanceIds.length && !fireteamInstanceIds.length) {
      return;
    }
    const key = fireteamCacheKey(opts.date, opts.membershipIds, instanceIds, fireteamInstanceIds);
    if (key === this.lastKey && this.rosters.size) {
      return;
    }
    const cached = this.memoryCache.get(key);
    if (cached) {
      this.applyRosters(cached, key);
      this.loading.set(false);
      return;
    }
    if (this.inflight && this.lastKey === key) {
      return;
    }
    const token = ++this.syncToken;
    this.lastKey = key;
    this.liveFetchesForKey = 0;
    this.loading.set(true);
    this.inflight = this.load(token, key, opts.membershipIds, instanceIds, fireteamInstanceIds).finally(() => {
      if (this.syncToken === token) {
        this.inflight = null;
        this.loading.set(false);
        this.version.update(v => v + 1);
      }
    });
  }

  private applyRosters(map: Record<string, FireteamInstanceRoster>, key: string): void {
    this.rosters.clear();
    this.nameIds.clear();
    for (const [id, r] of Object.entries(map)) {
      this.rosters.set(id, r);
    }
    this.lastKey = key;
    this.memoryCache.set(key, { ...map });
    this.version.update(v => v + 1);
  }

  private async load(
    token: number,
    key: string,
    membershipIds: string[],
    instanceIds: string[],
    fireteamInstanceIds: string[]
  ): Promise<void> {
    const merged: Record<string, FireteamInstanceRoster> = {};
    const api = await this.api.fetchPlayedWithRosters({
      membershipIds,
      instanceIds,
      fireteamInstanceIds,
    });
    if (token !== this.syncToken || !this.toggle.enabled()) {
      return;
    }
    if (api?.rosters) {
      Object.assign(merged, api.rosters);
    }

    const unknownFireteam = fireteamInstanceIds.filter(
      id => !merged[id] || merged[id].state === 'unknown'
    );
    if (unknownFireteam.length) {
      const fromCache = await this.fillFromCache(unknownFireteam, membershipIds);
      if (token !== this.syncToken || !this.toggle.enabled()) {
        return;
      }
      Object.assign(merged, fromCache);
    }

    const stillUnknown = fireteamInstanceIds.filter(
      id => !merged[id] || merged[id].state === 'unknown'
    );
    if (stillUnknown.length && this.toggle.enabled()) {
      const fromLive = await this.fillFromLive(stillUnknown, membershipIds, token);
      if (token !== this.syncToken || !this.toggle.enabled()) {
        return;
      }
      Object.assign(merged, fromLive);
    }

    if (token !== this.syncToken || !this.toggle.enabled()) {
      return;
    }
    this.applyRosters(merged, key);
  }

  private async fillFromCache(
    instanceIds: string[],
    ownIds: string[]
  ): Promise<Record<string, FireteamInstanceRoster>> {
    const out: Record<string, FireteamInstanceRoster> = {};
    const batch = await this.pgcrCache.getBatch(instanceIds);
    for (const id of instanceIds) {
      const pruned = batch.get(id);
      if (!pruned) continue;
      const roster = rosterFromPrunedPgcr(pruned, ownIds);
      if (roster.state !== 'unknown') {
        out[id] = roster;
      }
    }
    return out;
  }

  private async fillFromLive(
    instanceIds: string[],
    ownIds: string[],
    token: number
  ): Promise<Record<string, FireteamInstanceRoster>> {
    const out: Record<string, FireteamInstanceRoster> = {};
    const remaining = ACTIVITIES_FIRETEAM_LIVE_PGCR_CAP - this.liveFetchesForKey;
    if (remaining <= 0) return out;
    const targets = instanceIds.slice(0, remaining);
    let i = 0;
    const workers = Array.from(
      { length: Math.min(ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY, targets.length) },
      async () => {
        while (i < targets.length) {
          if (token !== this.syncToken || !this.toggle.enabled()) return;
          const idx = i++;
          const id = targets[idx];
          this.liveFetchesForKey++;
          try {
            const raw = await firstValueFrom(this.bungie.getPGCR(id, false));
            if (token !== this.syncToken || !this.toggle.enabled()) return;
            await this.pgcrCache.cacheD2PGCR(id, raw);
            const pruned = await this.pgcrCache.get(id);
            const roster = rosterFromPrunedPgcr(pruned, ownIds);
            if (roster.state !== 'unknown') {
              out[id] = roster;
            }
          } catch {
            // Leave unknown / blank.
          }
        }
      }
    );
    await Promise.all(workers);
    return out;
  }

  /** Collect D2 activities currently shown for the selected date from host year groups. */
  collectActivitiesFromHost(ps: {
    getDisplayedAccountGroupsForGame: (game: 'D1' | 'D2') => Array<{
      yearGroups?: Array<{
        typeGroups?: Array<{ activities?: ActivityFireteamLike[] }>;
      }>;
    }>;
  }): ActivityFireteamLike[] {
    const out: ActivityFireteamLike[] = [];
    for (const group of ps.getDisplayedAccountGroupsForGame('D2') || []) {
      for (const yearGroup of group.yearGroups || []) {
        for (const typeGroup of yearGroup.typeGroups || []) {
          for (const activity of typeGroup.activities || []) {
            out.push(activity);
          }
        }
      }
    }
    return out;
  }

  openPlayedWithPartner(membershipId: string, setTab: (tab: string) => void): void {
    const id = String(membershipId || '').trim();
    if (!id) return;
    this.fireteamStats.requestPartnerFocus(id);
    setTab('playedWith');
  }

  /** Expose for tests. */
  _debugRosters(): Map<string, FireteamInstanceRoster> {
    return this.rosters;
  }

  instanceIdOf = instanceIdOfActivity;
}
