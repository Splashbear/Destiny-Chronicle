import { Injectable } from '@angular/core';
import { ActivityDbService } from './activity-db.service';
import { PGCRCacheService } from './pgcr-cache.service';
import { PgcrApiService, PlayedWithAccount, PlayedWithBuildProgress, PlayedWithCoverageInfo, PlayedWithPerAccount } from './pgcr-api.service';
import { PrunedPgcr } from '../utils/pgcr-prune';
import { pickBestPlayerDisplayName } from '../utils/pgcr-player-name';

export interface FireteamPartnerRow {
  membershipId: string;
  displayName: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  firstPlayedTogether?: string;
  lastPlayedTogether?: string;
  firstInstanceId?: string;
  lastInstanceId?: string;
  perAccount?: PlayedWithPerAccount[];
}

export interface FireteamCoverage {
  totalActivities: number;
  pgcrCached: number;
  percent: number;
}

export interface MissingPgcrEntry {
  id: string;
  isD1: boolean;
  period: string;
}

export type PlayedWithSortColumn = 'activities' | 'time' | 'firstPlayed' | 'lastPlayed';

/** Games together with one account (0 when the partner never played with it). */
export function perAccountGames(row: FireteamPartnerRow, accountId: string): number {
  return row.perAccount?.find(a => a.id === accountId)?.activitiesTogether ?? 0;
}

/** Incremental partner stats — avoids rescanning the full PGCR cache on every update. */
export class FireteamStatsSession {
  private readonly partners = new Map<string, FireteamPartnerRow>();
  private readonly processedIds = new Set<string>();
  private readonly ourIds: Set<string>;

  readonly totalActivities: number;
  pgcrCached = 0;
  fromApi = false;
  /** True when the archive API queued a Played With summary build (no partners yet). */
  pendingBuild = false;
  pendingStatus?: string;
  pendingPosition?: number | null;
  pendingProgress?: PlayedWithBuildProgress | null;
  /** Per-account status from the server (v2). */
  accounts: PlayedWithAccount[] = [];
  /** Some selected accounts are still building. */
  partial = false;
  serverCoverage: PlayedWithCoverageInfo | null = null;

  constructor(membershipIds: string[], totalActivities: number) {
    this.ourIds = new Set(membershipIds);
    this.totalActivities = totalActivities;
  }

  get coverage(): FireteamCoverage {
    const percent =
      this.totalActivities > 0
        ? Math.round((100 * this.pgcrCached) / this.totalActivities)
        : 0;
    return {
      totalActivities: this.totalActivities,
      pgcrCached: this.pgcrCached,
      percent
    };
  }

  /** Returns true when this PGCR was newly ingested. */
  mergePgcr(pgcr: PrunedPgcr): boolean {
    if (!pgcr?.id || this.processedIds.has(pgcr.id)) {
      return false;
    }
    if (!pgcr.players?.length) {
      this.processedIds.add(pgcr.id);
      this.pgcrCached++;
      return true;
    }

    const ourPresent = pgcr.players.some(p => p.id && this.ourIds.has(p.id));
    if (!ourPresent) {
      this.processedIds.add(pgcr.id);
      this.pgcrCached++;
      return true;
    }

    this.processedIds.add(pgcr.id);
    this.pgcrCached++;

    const period = pgcr.period;
    const fallbackDuration = pgcr.duration ?? 0;

    for (const player of pgcr.players) {
      if (!player.id || this.ourIds.has(player.id)) {
        continue;
      }

      let row = this.partners.get(player.id);
      if (!row) {
        row = {
          membershipId: player.id,
          displayName: player.name || 'Guardian',
          activitiesTogether: 0,
          timeTogetherSeconds: 0
        };
        this.partners.set(player.id, row);
      }

      row.activitiesTogether++;
      row.timeTogetherSeconds += player.timeSeconds || fallbackDuration;
      row.displayName = pickBestPlayerDisplayName(row.displayName, player.name);
      if (period && (!row.firstPlayedTogether || period < row.firstPlayedTogether)) {
        row.firstPlayedTogether = period;
        row.firstInstanceId = pgcr.id || row.firstInstanceId;
      }
      if (period && (!row.lastPlayedTogether || period > row.lastPlayedTogether)) {
        row.lastPlayedTogether = period;
        row.lastInstanceId = pgcr.id || row.lastInstanceId;
      }
    }

    return true;
  }

  mergePgcrBatch(pgcrs: PrunedPgcr[]): number {
    let added = 0;
    for (const pgcr of pgcrs) {
      if (this.mergePgcr(pgcr)) {
        added++;
      }
    }
    return added;
  }

  getPartners(): FireteamPartnerRow[] {
    return [...this.partners.values()];
  }

  sortPartners(
    column: PlayedWithSortColumn,
    direction: 'asc' | 'desc',
    byAccount?: string
  ): FireteamPartnerRow[] {
    const dir = direction === 'asc' ? 1 : -1;
    return this.getPartners().sort((a, b) => {
      if (byAccount && column === 'activities') {
        const d = perAccountGames(a, byAccount) - perAccountGames(b, byAccount);
        if (d !== 0) {
          return d * dir;
        }
      }
      switch (column) {
        case 'time':
          return (a.timeTogetherSeconds - b.timeTogetherSeconds) * dir;
        case 'firstPlayed': {
          const aT = a.firstPlayedTogether ? Date.parse(a.firstPlayedTogether) : 0;
          const bT = b.firstPlayedTogether ? Date.parse(b.firstPlayedTogether) : 0;
          return (aT - bT) * dir;
        }
        case 'lastPlayed': {
          const aT = a.lastPlayedTogether ? Date.parse(a.lastPlayedTogether) : 0;
          const bT = b.lastPlayedTogether ? Date.parse(b.lastPlayedTogether) : 0;
          return (aT - bT) * dir;
        }
        case 'activities':
        default:
          return (a.activitiesTogether - b.activitiesTogether) * dir;
      }
    });
  }

  /** Preload partner rows from Chronicle PGCR API (full corpus). */
  seedFromApiPartners(partners: FireteamPartnerRow[]): void {
    for (const p of partners) {
      this.partners.set(p.membershipId, { ...p });
    }
    this.pgcrCached = this.totalActivities;
  }
}

/** Merge per-account partner rows by membership id (sum games / time; earliest first). */
export function mergeFireteamPartnerRows(
  bags: FireteamPartnerRow[][]
): FireteamPartnerRow[] {
  const byId = new Map<string, FireteamPartnerRow>();
  for (const bag of bags) {
    for (const p of bag || []) {
      const id = String(p.membershipId || '').trim() || `name:${p.displayName}`;
      const cur = byId.get(id);
      if (!cur) {
        byId.set(id, { ...p, perAccount: p.perAccount ? [...p.perAccount] : undefined });
        continue;
      }
      cur.activitiesTogether += Number(p.activitiesTogether) || 0;
      cur.timeTogetherSeconds += Number(p.timeTogetherSeconds) || 0;
      if (
        p.firstPlayedTogether &&
        (!cur.firstPlayedTogether || p.firstPlayedTogether < cur.firstPlayedTogether)
      ) {
        cur.firstPlayedTogether = p.firstPlayedTogether;
        cur.firstInstanceId = p.firstInstanceId;
      }
      if (
        p.lastPlayedTogether &&
        (!cur.lastPlayedTogether || p.lastPlayedTogether > cur.lastPlayedTogether)
      ) {
        cur.lastPlayedTogether = p.lastPlayedTogether;
        cur.lastInstanceId = p.lastInstanceId;
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      b.activitiesTogether - a.activitiesTogether ||
      a.displayName.localeCompare(b.displayName)
  );
}

@Injectable({
  providedIn: 'root'
})
export class FireteamStatsService {
  /** Last Played With partner list from a finished session (for local username search). */
  private lastKnownPartners: FireteamPartnerRow[] = [];
  /**
   * Dossier lookup key for a ready *combined* partner list (all D2 accounts).
   * Single-account Played With loads never set this — that would mislabel one account as the whole lookup.
   */
  private lastKnownPartnersLookupKey = '';
  /** Per-account partner lists from Played With sessions this visit. */
  private partnersByAccountId = new Map<string, FireteamPartnerRow[]>();
  /** Combined partners when prefetch / multi-id session covered the full dossier key. */
  private combinedPartners: FireteamPartnerRow[] = [];
  private partnersChangedHandlers = new Set<() => void>();
  private combinedPrefetchInflight: Promise<void> | null = null;
  private combinedPrefetchKey = '';
  /**
   * In-memory Played With row focus after tapping a fireteam name on Activities.
   * Never written to analytics or DOM data- attributes.
   */
  private focusPartnerMembershipId: string | null = null;

  constructor(
    private activityDb: ActivityDbService,
    private pgcrCache: PGCRCacheService,
    private pgcrApi: PgcrApiService
  ) {}

  /** Stable key for the loaded accounts so partners cannot leak across lookups. */
  static lookupKey(
    players: Array<{ game?: string; membershipType?: number | string; membershipId?: string }>
  ): string {
    return (players || [])
      .map(
        p =>
          `${p.game || ''}|${p.membershipType ?? ''}|${p.membershipId || ''}`
      )
      .sort()
      .join(',');
  }

  /** Subscribe to partner-cache updates (Tyra notes refresh). Returns unsubscribe. */
  onPartnersChanged(handler: () => void): () => void {
    this.partnersChangedHandlers.add(handler);
    return () => this.partnersChangedHandlers.delete(handler);
  }

  private notifyPartnersChanged(): void {
    for (const h of this.partnersChangedHandlers) {
      try {
        h();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Partners from the most recent Played With session (empty if never loaded).
   * When `lookupKey` is passed, returns the combined list only if that key was stored
   * as a full-lookup combined result — never a single-account list under a multi-account key.
   */
  getLastKnownPartners(lookupKey?: string): FireteamPartnerRow[] {
    if (lookupKey != null && lookupKey !== '') {
      if (lookupKey === this.lastKnownPartnersLookupKey && this.combinedPartners.length) {
        return this.combinedPartners.map(p => ({ ...p }));
      }
      return [];
    }
    return this.lastKnownPartners.map(p => ({ ...p }));
  }

  /**
   * Partners for Tyra stories: combined across every expected D2 membership id, or [].
   * Never returns a single-account list when more than one account is expected.
   */
  getStoryPartners(
    dossierLookupKey: string,
    d2MembershipIds: string[]
  ): FireteamPartnerRow[] {
    const ids = [...new Set((d2MembershipIds || []).map(String).filter(Boolean))];
    if (!ids.length) return [];
    if (
      dossierLookupKey &&
      dossierLookupKey === this.lastKnownPartnersLookupKey &&
      this.combinedPartners.length
    ) {
      return this.combinedPartners.map(p => ({ ...p }));
    }
    if (ids.length === 1) {
      const bag = this.partnersByAccountId.get(ids[0]);
      return bag ? bag.map(p => ({ ...p })) : [];
    }
    const bags: FireteamPartnerRow[][] = [];
    for (const id of ids) {
      const bag = this.partnersByAccountId.get(id);
      if (!bag) return []; // incomplete — stay silent
      bags.push(bag);
    }
    return mergeFireteamPartnerRows(bags);
  }

  /** Replace the cached combined partners for a full dossier lookup. */
  setLastKnownPartners(lookupKey: string, partners: FireteamPartnerRow[]): void {
    this.lastKnownPartnersLookupKey = lookupKey || '';
    this.combinedPartners = (partners || []).map(p => ({ ...p }));
    this.lastKnownPartners = this.combinedPartners.map(p => ({ ...p }));
    this.notifyPartnersChanged();
  }

  clearLastKnownPartners(): void {
    this.lastKnownPartners = [];
    this.lastKnownPartnersLookupKey = '';
    this.combinedPartners = [];
    this.partnersByAccountId.clear();
    this.combinedPrefetchKey = '';
    this.combinedPrefetchInflight = null;
  }

  /** Ask Played With to highlight this partner once the list is ready. */
  requestPartnerFocus(membershipId: string): void {
    const id = String(membershipId || '').trim();
    this.focusPartnerMembershipId = id || null;
  }

  /** Read and clear the pending focus id (Played With tab). */
  consumePartnerFocus(): string | null {
    const id = this.focusPartnerMembershipId;
    this.focusPartnerMembershipId = null;
    return id;
  }

  peekPartnerFocus(): string | null {
    return this.focusPartnerMembershipId;
  }

  /**
   * Remember partners from a finished session.
   * Single-account sessions are stored per membership id only.
   * Multi-id sessions (or an explicit combined prefetch) may set the dossier combined key.
   */
  private rememberPartners(
    session: FireteamStatsSession,
    opts: { accountIds: string[]; dossierLookupKey?: string; asCombined?: boolean }
  ): void {
    const partners = session.getPartners();
    if (!partners.length) return;
    const accountIds = [...new Set((opts.accountIds || []).map(String).filter(Boolean))];
    const copy = partners.map(p => ({ ...p }));
    this.lastKnownPartners = copy.map(p => ({ ...p }));
    for (const id of accountIds) {
      this.partnersByAccountId.set(id, copy.map(p => ({ ...p })));
    }
    if (opts.asCombined && opts.dossierLookupKey) {
      this.lastKnownPartnersLookupKey = opts.dossierLookupKey;
      this.combinedPartners = copy.map(p => ({ ...p }));
    }
    this.notifyPartnersChanged();
  }

  /**
   * Read-only combined Played With stats for Tyra (no local PGCR walk, no wait on pending).
   * Called from the Played With tab after a per-account load — never from story builders.
   */
  async prefetchCombinedPartnersForStories(
    membershipIds: string[],
    dossierLookupKey: string
  ): Promise<void> {
    const ids = [...new Set((membershipIds || []).map(String).filter(Boolean))];
    const key = String(dossierLookupKey || '').trim();
    if (ids.length < 2 || !key || !this.pgcrApi.enabled) return;
    if (key === this.lastKnownPartnersLookupKey && this.combinedPartners.length) return;
    if (this.combinedPrefetchInflight && this.combinedPrefetchKey === key) {
      await this.combinedPrefetchInflight;
      return;
    }
    this.combinedPrefetchKey = key;
    const run = (async () => {
      try {
        const api = await this.pgcrApi.fetchPlayedWithStats(ids, {});
        if (!api || api.pending || !api.partners?.length) return;
        if (this.combinedPrefetchKey !== key) return; // stale
        this.lastKnownPartnersLookupKey = key;
        this.combinedPartners = api.partners.map(p => ({
          membershipId: p.membershipId,
          displayName: p.displayName,
          activitiesTogether: p.activitiesTogether,
          timeTogetherSeconds: p.timeTogetherSeconds,
          firstPlayedTogether: p.firstPlayedTogether,
          lastPlayedTogether: p.lastPlayedTogether,
          firstInstanceId: p.firstInstanceId,
          lastInstanceId: p.lastInstanceId,
          perAccount: p.perAccount,
        }));
        this.lastKnownPartners = this.combinedPartners.map(p => ({ ...p }));
        this.notifyPartnersChanged();
      } catch {
        /* stories stay silent */
      }
    })();
    this.combinedPrefetchInflight = run.finally(() => {
      if (this.combinedPrefetchInflight === run) this.combinedPrefetchInflight = null;
    });
    await this.combinedPrefetchInflight;
  }

  async createSession(
    membershipIds: string[],
    onChunk?: (session: FireteamStatsSession) => void,
    opts: { include?: string[]; sortBy?: string; lookupKey?: string } = {}
  ): Promise<FireteamStatsSession> {
    const dossierKey = String(opts.lookupKey || '').trim();
    const accountIds = [...new Set((membershipIds || []).map(String).filter(Boolean))];
    const allIds = await this.collectInstanceIds(membershipIds);
    const session = new FireteamStatsSession(membershipIds, allIds.length);
    const asCombined = accountIds.length > 1 && !!dossierKey;

    if (this.pgcrApi.enabled) {
      const api = await this.pgcrApi.fetchPlayedWithStats(membershipIds, opts);
      if (api) {
        session.accounts = api.accounts ?? [];
        session.partial = !!api.partial;
        session.serverCoverage = api.coverage ?? null;
      }
      if (api?.pending) {
        // Queued on the server — do not fall through to a local PGCR scan (that can hang).
        session.fromApi = true;
        session.pendingBuild = true;
        session.pendingStatus = api.status;
        session.pendingPosition = api.position ?? null;
        session.pendingProgress = api.progress ?? null;
        onChunk?.(session);
        return session;
      }
      if (api && !api.pending && api.partners.length) {
        session.fromApi = true;
        session.seedFromApiPartners(
          api.partners.map(p => ({
            membershipId: p.membershipId,
            displayName: p.displayName,
            activitiesTogether: p.activitiesTogether,
            timeTogetherSeconds: p.timeTogetherSeconds,
            firstPlayedTogether: p.firstPlayedTogether,
            lastPlayedTogether: p.lastPlayedTogether,
            firstInstanceId: p.firstInstanceId,
            lastInstanceId: p.lastInstanceId,
            perAccount: p.perAccount
          }))
        );
        this.rememberPartners(session, {
          accountIds,
          dossierLookupKey: dossierKey,
          asCombined,
        });
        onChunk?.(session);
        return session;
      }
      // Empty ready summary (0 partners) — still treat as API so we skip local scan.
      if (api && !api.pending) {
        session.fromApi = true;
        onChunk?.(session);
        return session;
      }
    }

    const chunkSize = 400;
    for (let i = 0; i < allIds.length; i += chunkSize) {
      const chunk = allIds.slice(i, i + chunkSize);
      const batch = await this.pgcrCache.getBatch(chunk);
      const pgcrs: PrunedPgcr[] = [];
      for (const id of chunk) {
        const pgcr = batch.get(id);
        if (pgcr) {
          pgcrs.push(pgcr);
        }
      }
      if (pgcrs.length > 0) {
        session.mergePgcrBatch(pgcrs);
        onChunk?.(session);
      }
      await yieldToUi();
    }

    this.rememberPartners(session, {
      accountIds,
      dossierLookupKey: dossierKey,
      asCombined,
    });
    return session;
  }

  /** Missing PGCRs newest-first so partner stats populate from recent play first. */
  async collectMissingPgcrQueue(membershipIds: string[]): Promise<MissingPgcrEntry[]> {
    const metaById = new Map<string, MissingPgcrEntry>();

    for (const membershipId of membershipIds) {
      const acts = await this.activityDb.getActivityIdentityForMembership(membershipId);
      for (const a of acts) {
        const inst = a.instanceId;
        if (!inst) {
          continue;
        }
        const period = a.period || '';
        const isD1 = a.game === 'D1';
        const existing = metaById.get(inst);
        if (!existing || period > existing.period) {
          metaById.set(inst, { id: inst, isD1, period });
        }
      }
    }

    const allIds = [...metaById.keys()];
    if (allIds.length === 0) {
      return [];
    }

    const missingSet = new Set(await this.pgcrCache.getMissingPGCRs(allIds));
    return [...metaById.values()]
      .filter(entry => missingSet.has(entry.id))
      .sort((a, b) => b.period.localeCompare(a.period));
  }

  private async collectInstanceIds(membershipIds: string[]): Promise<string[]> {
    const ids = new Set<string>();
    for (const membershipId of membershipIds) {
      const acts = await this.activityDb.getActivityIdentityForMembership(membershipId);
      for (const a of acts) {
        if (a.instanceId) {
          ids.add(a.instanceId);
        }
      }
    }
    return [...ids];
  }
}

function yieldToUi(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}
