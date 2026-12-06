import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { BungieApiService } from '../core/data/bungie-api.service';
import { ActivitiesFireteamService } from './activities-fireteam.service';
import { FireteamStatsService } from './fireteam-stats.service';
import { PGCRCacheService } from './pgcr-cache.service';
import {
  ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY,
  ActivityFireteamLike,
  FireteamInstanceRoster,
  FireteamLineView,
  fireteamCacheKey,
  fireteamPgcrCacheKey,
  formatFireteamLine,
  instanceIdOfActivity,
  rosterFromPrunedPgcr,
  splitFireteamInstanceIds,
  unknownIdsForPgcrFill,
} from '../utils/activities-fireteam-line';

/**
 * Loads and caches per-instance fireteam lines for the viewed Activities date.
 * No work when the toggle is off. After /played-with/rosters, unknown D2 ids
 * (PvE + PvP, including post-watermark) fill from PGCR cache then live getPGCR.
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
  /** True while the date roster request or a PGCR fill batch is in flight. */
  readonly loading = signal(false);

  private rosters = new Map<string, FireteamInstanceRoster>();
  /** membershipId by `${instanceId}\0${nameIndex}` for name taps (not in the DOM). */
  private nameIds = new Map<string, string>();
  /** Date-level memory of API+fill results. */
  private memoryCache = new Map<string, Record<string, FireteamInstanceRoster>>();
  /** Per-instance PGCR-derived roster: key `D2|instanceId`. */
  private pgcrRosterCache = new Map<string, FireteamInstanceRoster>();
  private lastKey = '';
  private inflight: Promise<void> | null = null;
  private syncToken = 0;
  private ownIds: string[] = [];
  private pendingIds = new Set<string>();
  private fillQueue: string[] = [];
  private fillWorkers = 0;
  private fillToken = 0;

  clear(): void {
    this.syncToken++;
    this.fillToken++;
    this.rosters.clear();
    this.nameIds.clear();
    this.lastKey = '';
    this.inflight = null;
    this.pendingIds.clear();
    this.fillQueue = [];
    this.fillWorkers = 0;
    this.ownIds = [];
    this.loading.set(false);
    this.version.update(v => v + 1);
  }

  lineFor(instanceId: string | number | null | undefined): FireteamLineView | null {
    if (!this.toggle.enabled()) return null;
    const id = instanceId == null ? '' : String(instanceId);
    if (!id) return null;
    if (this.pendingIds.has(id)) {
      return { kind: 'loading', shownNames: [], more: 0, allNames: [] };
    }
    const roster = this.rosters.get(id);
    if (!roster) {
      // Eligible card not yet in the map while the date request is running.
      if (this.loading() || this.inflight) {
        return { kind: 'loading', shownNames: [], more: 0, allNames: [] };
      }
      return null;
    }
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
    /** Expanded-year (or viewport) activities eligible for live PGCR fill. */
    fillActivities?: ActivityFireteamLike[];
    archiveMaxInstanceId?: string | null;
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
    this.ownIds = opts.membershipIds.map(String);
    const { instanceIds, fireteamInstanceIds } = splitFireteamInstanceIds(opts.activities);
    if (!instanceIds.length && !fireteamInstanceIds.length) {
      return;
    }
    const key = fireteamCacheKey(opts.date, opts.membershipIds, instanceIds, fireteamInstanceIds);
    const fillIds = this.fillTargetIds(opts.fillActivities ?? opts.activities);

    if (key === this.lastKey && this.rosters.size) {
      this.enqueuePgcrFill(fillIds);
      return;
    }
    const cached = this.memoryCache.get(key);
    if (cached) {
      this.applyRosters(cached, key);
      this.hydrateFromPgcrCache(instanceIds, fireteamInstanceIds);
      this.enqueuePgcrFill(fillIds);
      this.loading.set(false);
      return;
    }
    if (this.inflight && this.lastKey === key) {
      this.enqueuePgcrFill(fillIds);
      return;
    }
    const token = ++this.syncToken;
    this.lastKey = key;
    this.loading.set(true);
    this.inflight = this.load(token, key, opts.membershipIds, instanceIds, fireteamInstanceIds, fillIds).finally(
      () => {
        if (this.syncToken === token) {
          this.inflight = null;
          if (!this.fillWorkers && !this.fillQueue.length) {
            this.loading.set(false);
          }
          this.version.update(v => v + 1);
        }
      }
    );
  }

  private fillTargetIds(activities: ActivityFireteamLike[]): string[] {
    const { instanceIds, fireteamInstanceIds } = splitFireteamInstanceIds(activities);
    return [...instanceIds, ...fireteamInstanceIds];
  }

  private hydrateFromPgcrCache(instanceIds: string[], fireteamInstanceIds: string[]): void {
    for (const id of [...instanceIds, ...fireteamInstanceIds]) {
      const hit = this.pgcrRosterCache.get(fireteamPgcrCacheKey('D2', id));
      if (!hit || hit.state === 'unknown') continue;
      const cur = this.rosters.get(id);
      if (!cur || cur.state === 'unknown') {
        this.rosters.set(id, hit);
      }
    }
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

  private persistDateCache(): void {
    if (!this.lastKey) return;
    const map: Record<string, FireteamInstanceRoster> = {};
    for (const [id, r] of this.rosters) map[id] = r;
    this.memoryCache.set(this.lastKey, map);
  }

  private async load(
    token: number,
    key: string,
    membershipIds: string[],
    instanceIds: string[],
    fireteamInstanceIds: string[],
    fillIds: string[]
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
    for (const id of [...instanceIds, ...fireteamInstanceIds]) {
      if (!merged[id]) merged[id] = { state: 'unknown' };
    }

    // Cache hits for every remaining unknown (PvE + PvP).
    const unknownAfterApi = unknownIdsForPgcrFill(merged, instanceIds, fireteamInstanceIds);
    if (unknownAfterApi.length) {
      const fromCache = await this.fillFromCache(unknownAfterApi, membershipIds);
      if (token !== this.syncToken || !this.toggle.enabled()) {
        return;
      }
      Object.assign(merged, fromCache);
    }

    if (token !== this.syncToken || !this.toggle.enabled()) {
      return;
    }
    this.applyRosters(merged, key);
    this.enqueuePgcrFill(fillIds);
  }

  private enqueuePgcrFill(candidateIds: string[]): void {
    if (!this.toggle.enabled()) return;
    const need = candidateIds.filter(id => {
      const r = this.rosters.get(id);
      if (r && r.state !== 'unknown') return false;
      if (this.pendingIds.has(id)) return false;
      if (this.fillQueue.includes(id)) return false;
      const cached = this.pgcrRosterCache.get(fireteamPgcrCacheKey('D2', id));
      if (cached && cached.state !== 'unknown') {
        this.rosters.set(id, cached);
        this.persistDateCache();
        return false;
      }
      return true;
    });
    if (!need.length) {
      this.version.update(v => v + 1);
      return;
    }
    for (const id of need) {
      this.fillQueue.push(id);
      this.pendingIds.add(id);
    }
    this.loading.set(true);
    this.version.update(v => v + 1);
    this.pumpFillQueue();
  }

  private pumpFillQueue(): void {
    const token = this.fillToken;
    while (
      this.fillWorkers < ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY &&
      this.fillQueue.length &&
      this.toggle.enabled()
    ) {
      const id = this.fillQueue.shift()!;
      this.fillWorkers++;
      void this.fillOneLive(id, token).finally(() => {
        this.fillWorkers--;
        this.pendingIds.delete(id);
        if (token !== this.fillToken || !this.toggle.enabled()) {
          return;
        }
        this.persistDateCache();
        this.version.update(v => v + 1);
        if (this.fillQueue.length) {
          this.pumpFillQueue();
        } else if (!this.fillWorkers && !this.inflight) {
          this.loading.set(false);
          this.version.update(v => v + 1);
        }
      });
    }
  }

  private async fillOneLive(id: string, token: number): Promise<void> {
    if (token !== this.fillToken || !this.toggle.enabled()) return;
    // Prefer IndexedDB PGCR cache again (may have been written by Firsts / report open).
    try {
      const batch = await this.pgcrCache.getBatch([id]);
      if (token !== this.fillToken || !this.toggle.enabled()) return;
      const pruned = batch.get(id);
      if (pruned) {
        const roster = rosterFromPrunedPgcr(pruned, this.ownIds);
        this.pgcrRosterCache.set(fireteamPgcrCacheKey('D2', id), roster);
        if (roster.state !== 'unknown') {
          this.rosters.set(id, roster);
          return;
        }
      }
    } catch {
      // Fall through to live.
    }
    try {
      const raw = await firstValueFrom(this.bungie.getPGCR(id, false));
      if (token !== this.fillToken || !this.toggle.enabled()) return;
      await this.pgcrCache.cacheD2PGCR(id, raw);
      const pruned = await this.pgcrCache.get(id);
      const roster = rosterFromPrunedPgcr(pruned, this.ownIds);
      this.pgcrRosterCache.set(fireteamPgcrCacheKey('D2', id), roster);
      this.rosters.set(id, roster.state === 'unknown' ? { state: 'unknown' } : roster);
    } catch {
      this.rosters.set(id, { state: 'unknown' });
      this.pgcrRosterCache.set(fireteamPgcrCacheKey('D2', id), { state: 'unknown' });
    }
  }

  private async fillFromCache(
    instanceIds: string[],
    ownIds: string[]
  ): Promise<Record<string, FireteamInstanceRoster>> {
    const out: Record<string, FireteamInstanceRoster> = {};
    const batch = await this.pgcrCache.getBatch(instanceIds);
    for (const id of instanceIds) {
      const cached = this.pgcrRosterCache.get(fireteamPgcrCacheKey('D2', id));
      if (cached && cached.state !== 'unknown') {
        out[id] = cached;
        continue;
      }
      const pruned = batch.get(id);
      if (!pruned) continue;
      const roster = rosterFromPrunedPgcr(pruned, ownIds);
      this.pgcrRosterCache.set(fireteamPgcrCacheKey('D2', id), roster);
      if (roster.state !== 'unknown') {
        out[id] = roster;
      }
    }
    return out;
  }

  /**
   * Collect D2 activities for the selected date from host year groups.
   * When expandedOnly, skip collapsed game/year sections (visible fill gate).
   */
  collectActivitiesFromHost(
    ps: {
      getDisplayedAccountGroupsForGame: (game: 'D1' | 'D2') => Array<{
        yearGroups?: Array<{
          year?: string | number;
          typeGroups?: Array<{ activities?: ActivityFireteamLike[] }>;
        }>;
      }>;
      isActivityGameCollapsed?: (game: 'D1' | 'D2') => boolean;
      isActivityYearCollapsed?: (game: 'D1' | 'D2', year: string) => boolean;
    },
    opts: { expandedOnly?: boolean } = {}
  ): ActivityFireteamLike[] {
    const out: ActivityFireteamLike[] = [];
    if (opts.expandedOnly && ps.isActivityGameCollapsed?.('D2')) {
      return out;
    }
    for (const group of ps.getDisplayedAccountGroupsForGame('D2') || []) {
      for (const yearGroup of group.yearGroups || []) {
        const year = String(yearGroup.year ?? '');
        if (opts.expandedOnly && year && ps.isActivityYearCollapsed?.('D2', year)) {
          continue;
        }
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

  _debugPgcrCache(): Map<string, FireteamInstanceRoster> {
    return this.pgcrRosterCache;
  }

  instanceIdOf = instanceIdOfActivity;
}
