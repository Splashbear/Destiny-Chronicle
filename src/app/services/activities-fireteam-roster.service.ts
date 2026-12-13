import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { BungieApiService } from '../core/data/bungie-api.service';
import { ActivitiesFireteamService } from './activities-fireteam.service';
import { FireteamStatsService } from './fireteam-stats.service';
import { PGCRCacheService } from './pgcr-cache.service';
import {
  ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY,
  ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP,
  ActivityFireteamLike,
  FireteamInstanceRoster,
  FireteamLineView,
  capLivePgcrQueue,
  fireteamCacheKey,
  fireteamPgcrCacheKey,
  formatFireteamLine,
  instanceIdOfActivity,
  isPostWatermarkInstance,
  livePgcrQueueRemainingSlots,
  rosterFromPrunedPgcr,
  shouldBumpVersionAfterEmptyEnqueue,
  shouldClearFireteamLoadingIndicator,
  shouldEnqueueLivePgcrFill,
  shouldRunLoadingCancel,
  splitFireteamInstanceIds,
  unknownIdsForPgcrFill,
} from '../utils/activities-fireteam-line';
import {
  ARCHIVE_PGCR_COOLDOWN_MS,
  isPgcrCooldownError,
  pgcrSourceForFireteamFill,
} from '../utils/pgcr-fetch-policy';

/**
 * Loads and caches per-instance fireteam lines for the viewed Activities date.
 * No work when the toggle is off. After /played-with/rosters, unknown D2 ids
 * (PvE + PvP, including post-watermark) fill from PGCR cache then live getPGCR.
 * Live attempts are once-per-session per D2|instanceId (including unknown).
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
  /**
   * Per-instance PGCR attempt result: key `D2|instanceId`.
   * Presence (including state unknown) means live was already attempted — never re-queue.
   */
  private pgcrRosterCache = new Map<string, FireteamInstanceRoster>();
  private lastKey = '';
  private inflight: Promise<void> | null = null;
  private syncToken = 0;
  private ownIds: string[] = [];
  private pendingIds = new Set<string>();
  private fillQueue: string[] = [];
  private fillWorkers = 0;
  private fillToken = 0;
  /** True after we cancel once for the current opts.loading episode. */
  private loadingCancelArmed = false;
  /** Last sync watermark — post-watermark ids may skip archive probe. */
  private archiveMaxInstanceId: string | null = null;

  clear(): void {
    this.syncToken++;
    this.loadingCancelArmed = false;
    this.cancelLiveFill();
    this.rosters.clear();
    this.nameIds.clear();
    this.lastKey = '';
    this.inflight = null;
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
   * Idempotent sync for the viewed date. No-op when toggle off.
   * Cancels live fill while profile/date load is running or the date key changes.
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
    if (opts.loading) {
      // Once per loading episode, and only when there is pipeline work to cancel.
      if (
        !shouldRunLoadingCancel({
          alreadyCanceledThisEpisode: this.loadingCancelArmed,
          hasInflight: !!this.inflight,
          fillQueueLength: this.fillQueue.length,
          pendingCount: this.pendingIds.size,
          fillWorkers: this.fillWorkers,
        })
      ) {
        return;
      }
      this.loadingCancelArmed = true;
      this.invalidateDateLoad();
      this.cancelLiveFill();
      return;
    }
    this.loadingCancelArmed = false;
    if (!opts.date || !opts.membershipIds.length) {
      return;
    }
    this.archiveMaxInstanceId = opts.archiveMaxInstanceId
      ? String(opts.archiveMaxInstanceId)
      : null;
    this.ownIds = opts.membershipIds.map(String);
    const { instanceIds, fireteamInstanceIds } = splitFireteamInstanceIds(opts.activities);
    if (!instanceIds.length && !fireteamInstanceIds.length) {
      return;
    }
    const key = fireteamCacheKey(opts.date, opts.membershipIds, instanceIds, fireteamInstanceIds);
    const fillIds = this.fillTargetIds(opts.fillActivities ?? opts.activities);

    if (key !== this.lastKey) {
      this.invalidateDateLoad();
      this.cancelLiveFill();
    }

    if (key === this.lastKey && this.rosters.size) {
      this.enqueuePgcrFill(fillIds);
      return;
    }
    const cached = this.memoryCache.get(key);
    if (cached) {
      this.applyRosters(cached, key);
      this.hydrateFromPgcrCache(instanceIds, fireteamInstanceIds);
      this.enqueuePgcrFill(fillIds);
      if (!this.fillWorkers && !this.fillQueue.length) {
        this.loading.set(false);
      }
      return;
    }
    if (this.inflight && this.lastKey === key) {
      // Date request already running; do not start more live fills until it finishes.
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

  /** Drop an in-flight date roster request so its completion cannot enqueue live fills. */
  private invalidateDateLoad(): void {
    if (!this.inflight) return;
    this.syncToken++;
    this.inflight = null;
  }

  /**
   * Drop the live queue when there is work to cancel (in-flight workers no-op on write).
   * Clears toolbar loading when no date request remains (pendingIds already cleared →
   * rows stay on names / Fireteam unavailable, not "Loading fireteam…").
   */
  private cancelLiveFill(): void {
    const hadPipeline =
      this.fillQueue.length > 0 || this.pendingIds.size > 0 || this.fillWorkers > 0;
    if (hadPipeline) {
      this.fillToken++;
      this.fillQueue = [];
      this.pendingIds.clear();
    }
    if (!this.inflight && this.loading()) {
      this.loading.set(false);
      this.version.update(v => v + 1);
    }
  }

  /** Clear toolbar loading only when idle and the indicator is still on. Returns whether it cleared. */
  private maybeClearLoading(): boolean {
    if (
      !shouldClearFireteamLoadingIndicator({
        fillQueueLength: this.fillQueue.length,
        fillWorkers: this.fillWorkers,
        hasInflightDateRequest: !!this.inflight,
      })
    ) {
      return false;
    }
    if (!this.loading()) return false;
    this.loading.set(false);
    this.version.update(v => v + 1);
    return true;
  }

  private fillTargetIds(activities: ActivityFireteamLike[]): string[] {
    const { instanceIds, fireteamInstanceIds } = splitFireteamInstanceIds(activities);
    return [...instanceIds, ...fireteamInstanceIds];
  }

  private hydrateFromPgcrCache(instanceIds: string[], fireteamInstanceIds: string[]): void {
    for (const id of [...instanceIds, ...fireteamInstanceIds]) {
      const hit = this.pgcrRosterCache.get(fireteamPgcrCacheKey('D2', id));
      if (!hit) continue;
      // Usable hit: apply. Unknown attempt: keep roster unknown (unavailable in UI).
      if (hit.state !== 'unknown') {
        this.rosters.set(id, hit);
      } else if (!this.rosters.has(id) || this.rosters.get(id)?.state === 'unknown') {
        this.rosters.set(id, { state: 'unknown' });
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

  private persistDateCache(syncTok: number, fillTok: number): void {
    if (syncTok !== this.syncToken || fillTok !== this.fillToken) return;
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
    const need: string[] = [];
    let appliedRosterFromCache = false;
    for (const id of candidateIds) {
      const cacheKey = fireteamPgcrCacheKey('D2', id);
      const pgcrCacheEntry = this.pgcrRosterCache.has(cacheKey)
        ? this.pgcrRosterCache.get(cacheKey)!
        : null;
      // Already attempted (including unknown) → apply unavailable, never re-queue.
      if (pgcrCacheEntry != null && pgcrCacheEntry.state !== 'unknown') {
        if (this.rosters.get(id) !== pgcrCacheEntry) {
          this.rosters.set(id, pgcrCacheEntry);
          appliedRosterFromCache = true;
        }
        continue;
      }
      if (pgcrCacheEntry != null && pgcrCacheEntry.state === 'unknown') {
        const cur = this.rosters.get(id);
        if (!cur || cur.state !== 'unknown') {
          this.rosters.set(id, { state: 'unknown' });
          appliedRosterFromCache = true;
        }
        continue;
      }
      if (
        !shouldEnqueueLivePgcrFill({
          roster: this.rosters.get(id),
          pending: this.pendingIds.has(id),
          queued: this.fillQueue.includes(id),
          pgcrCacheEntry: null,
        })
      ) {
        continue;
      }
      need.push(id);
    }
    // Ceiling: at most CAP ids in the pipeline across CD kicks, not CAP per wave.
    const remaining = livePgcrQueueRemainingSlots(
      Math.max(this.fillQueue.length, this.pendingIds.size),
      ACTIVITIES_FIRETEAM_LIVE_QUEUE_CAP
    );
    const capped = capLivePgcrQueue(need, remaining);
    if (!capped.length) {
      this.persistDateCache(this.syncToken, this.fillToken);
      const clearedLoading = this.maybeClearLoading();
      if (
        shouldBumpVersionAfterEmptyEnqueue({
          appliedRosterFromCache,
          clearedLoading,
        })
      ) {
        // maybeClearLoading already bumped when it cleared; only bump for roster applies.
        if (appliedRosterFromCache && !clearedLoading) {
          this.version.update(v => v + 1);
        }
      }
      return;
    }
    for (const id of capped) {
      this.fillQueue.push(id);
      this.pendingIds.add(id);
    }
    this.loading.set(true);
    this.version.update(v => v + 1);
    this.pumpFillQueue();
  }

  private pumpFillQueue(): void {
    const fillTok = this.fillToken;
    const syncTok = this.syncToken;
    while (
      this.fillWorkers < ACTIVITIES_FIRETEAM_LIVE_CONCURRENCY &&
      this.fillQueue.length &&
      this.toggle.enabled() &&
      fillTok === this.fillToken &&
      syncTok === this.syncToken
    ) {
      const id = this.fillQueue.shift()!;
      this.fillWorkers++;
      void this.fillOneLive(id, fillTok, syncTok).finally(() => {
        this.fillWorkers--;
        this.pendingIds.delete(id);
        if (fillTok !== this.fillToken || syncTok !== this.syncToken || !this.toggle.enabled()) {
          // Stale after cancel: clear loading once the pipeline is idle.
          this.maybeClearLoading();
          return;
        }
        this.persistDateCache(syncTok, fillTok);
        this.version.update(v => v + 1);
        if (this.fillQueue.length) {
          this.pumpFillQueue();
        } else {
          this.maybeClearLoading();
        }
      });
    }
  }

  private async fillOneLive(id: string, fillTok: number, syncTok: number): Promise<void> {
    const stale = () =>
      fillTok !== this.fillToken || syncTok !== this.syncToken || !this.toggle.enabled();
    if (stale()) return;

    const cacheKey = fireteamPgcrCacheKey('D2', id);
    // Prefer IndexedDB PGCR (Firsts / report). Usable hit only — unknown still needs live once.
    try {
      const batch = await this.pgcrCache.getBatch([id]);
      if (stale()) return;
      const pruned = batch.get(id);
      if (pruned) {
        const roster = rosterFromPrunedPgcr(pruned, this.ownIds);
        if (roster.state !== 'unknown') {
          if (stale()) return;
          this.pgcrRosterCache.set(cacheKey, roster);
          this.rosters.set(id, roster);
          return;
        }
      }
    } catch {
      // Fall through to live.
    }

    if (stale()) return;
    const source = pgcrSourceForFireteamFill(
      id,
      this.archiveMaxInstanceId,
      isPostWatermarkInstance
    );
    try {
      const raw = await firstValueFrom(
        this.bungie.getPGCR(id, false, {
          source,
          isStale: stale,
        })
      );
      if (stale()) return;
      await this.pgcrCache.cacheD2PGCR(id, raw);
      if (stale()) return;
      const pruned = await this.pgcrCache.get(id);
      if (stale()) return;
      const roster = rosterFromPrunedPgcr(pruned, this.ownIds);
      // Mark attempted even when unknown so CD/kickFireteamSync cannot retry.
      this.pgcrRosterCache.set(cacheKey, roster.state === 'unknown' ? { state: 'unknown' } : roster);
      this.rosters.set(id, roster.state === 'unknown' ? { state: 'unknown' } : roster);
    } catch (err) {
      if (stale()) return;
      // Cool-down / throttle: do not cache as permanent unknown — retry after cool-down.
      if (isPgcrCooldownError(err)) {
        this.rosters.set(id, { state: 'unknown' });
        setTimeout(() => {
          if (stale()) return;
          if (this.pgcrRosterCache.has(cacheKey)) return;
          this.enqueuePgcrFill([id]);
        }, ARCHIVE_PGCR_COOLDOWN_MS);
        return;
      }
      this.pgcrRosterCache.set(cacheKey, { state: 'unknown' });
      this.rosters.set(id, { state: 'unknown' });
    }
  }

  private async fillFromCache(
    instanceIds: string[],
    ownIds: string[]
  ): Promise<Record<string, FireteamInstanceRoster>> {
    const out: Record<string, FireteamInstanceRoster> = {};
    const batch = await this.pgcrCache.getBatch(instanceIds);
    for (const id of instanceIds) {
      const cacheKey = fireteamPgcrCacheKey('D2', id);
      const cached = this.pgcrRosterCache.get(cacheKey);
      if (cached && cached.state !== 'unknown') {
        out[id] = cached;
        continue;
      }
      // Prior live attempt that stayed unknown — leave as unknown, do not re-read as fresh.
      if (cached && cached.state === 'unknown') {
        continue;
      }
      const pruned = batch.get(id);
      if (!pruned) continue;
      const roster = rosterFromPrunedPgcr(pruned, ownIds);
      // Only record session attempt for usable hits from IndexedDB; unknown may still live-fill once.
      if (roster.state !== 'unknown') {
        this.pgcrRosterCache.set(cacheKey, roster);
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
