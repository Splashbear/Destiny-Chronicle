import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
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

  totalActivities: number;
  pgcrCached = 0;
  fromApi = false;
  /** True when the archive API queued a Played With summary build (no partners yet). */
  pendingBuild = false;
  /**
   * Stats call failed or Played With API is unreachable — poll briefly, then timeout.
   * Distinct from a real server-side build (`pending` with progress).
   */
  statsUnreachable = false;
  pendingStatus?: string;
  pendingPosition?: number | null;
  pendingProgress?: PlayedWithBuildProgress | null;
  /** Per-account status from the server (v2). */
  accounts: PlayedWithAccount[] = [];
  /** Some selected accounts are still building. */
  partial = false;
  serverCoverage: PlayedWithCoverageInfo | null = null;
  /** D1 roots not configured on the API — hide D1 UI / show not-available. */
  d1Unavailable = false;
  /** D1 fetch failed (network / 503 / timeout) — never show as empty success. */
  d1Error = false;
  d1ErrorMessage = '';
  d1CoverageCaveat: string | null = null;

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

  /** Update coverage explicitly from server-reported instance counts (e.g. partial D1 archive roots). */
  setCoverage(covered: number, total: number): void {
    const safeTotal = Math.max(0, Math.round(Number(total) || 0));
    const safeCovered = Math.max(0, Math.min(safeTotal, Math.round(Number(covered) || 0)));
    this.totalActivities = safeTotal;
    this.pgcrCached = safeCovered;
  }

  /** Preload partner rows from Chronicle PGCR API (full corpus). */
  seedFromApiPartners(partners: FireteamPartnerRow[]): void {
    for (const p of partners) {
      this.partners.set(p.membershipId, { ...p });
    }
    this.pgcrCached = this.totalActivities;
  }
}

/** One account's finished Played With partner bag for client-side merge. */
export interface FireteamPartnerBag {
  accountId: string;
  partners: FireteamPartnerRow[];
}

/**
 * Merge per-account partner bags by membership id.
 * Prefers each bag's `perAccount` slice for that accountId when present (avoids
 * re-adding an already-combined total). Otherwise sums `activitiesTogether` —
 * that can double-count a game both of the visitor's accounts were in.
 * Drops partners whose membership id is in `ownIds` (the loaded lookup accounts).
 */
export function mergeFireteamPartnerRows(
  bags: FireteamPartnerBag[],
  ownIds: ReadonlySet<string> = new Set()
): FireteamPartnerRow[] {
  const byId = new Map<string, FireteamPartnerRow>();
  for (const bag of bags || []) {
    const accountId = String(bag.accountId || '').trim();
    for (const p of bag.partners || []) {
      const pid = String(p.membershipId || '').trim();
      if (pid && ownIds.has(pid)) continue;
      const slice = accountId
        ? p.perAccount?.find(a => String(a.id) === accountId)
        : undefined;
      const games = Number(slice?.activitiesTogether ?? p.activitiesTogether) || 0;
      const time = Number(slice?.timeTogetherSeconds ?? p.timeTogetherSeconds) || 0;
      const firstPlayed = slice?.firstPlayedTogether || p.firstPlayedTogether;
      const lastPlayed = slice?.lastPlayedTogether || p.lastPlayedTogether;
      const key = pid || `name:${p.displayName}`;
      const cur = byId.get(key);
      if (!cur) {
        byId.set(key, {
          membershipId: pid || p.membershipId,
          displayName: p.displayName,
          activitiesTogether: games,
          timeTogetherSeconds: time,
          firstPlayedTogether: firstPlayed,
          lastPlayedTogether: lastPlayed,
          firstInstanceId: p.firstInstanceId,
          lastInstanceId: p.lastInstanceId,
        });
        continue;
      }
      cur.activitiesTogether += games;
      cur.timeTogetherSeconds += time;
      if (
        firstPlayed &&
        (!cur.firstPlayedTogether || firstPlayed < cur.firstPlayedTogether)
      ) {
        cur.firstPlayedTogether = firstPlayed;
        cur.firstInstanceId = p.firstInstanceId;
      }
      if (
        lastPlayed &&
        (!cur.lastPlayedTogether || lastPlayed > cur.lastPlayedTogether)
      ) {
        cur.lastPlayedTogether = lastPlayed;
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

/** Drop the visitor's own loaded accounts from a partner list. */
export function excludeOwnAccountsFromPartners(
  partners: FireteamPartnerRow[],
  ownIds: ReadonlySet<string>
): FireteamPartnerRow[] {
  if (!ownIds.size) return partners.map(p => ({ ...p }));
  return partners
    .filter(p => {
      const id = String(p.membershipId || '').trim();
      return !id || !ownIds.has(id);
    })
    .map(p => ({ ...p }));
}

/** True when a multi-account Played With response is complete for every expected id. */
export function isCompleteCombinedPlayedWith(
  opts: {
    pending?: boolean;
    partial?: boolean;
    source?: string;
    accounts?: Array<{ id?: string; status?: string; refreshing?: boolean }> | null;
  },
  expectedIds: string[]
): boolean {
  const ids = [...new Set((expectedIds || []).map(String).filter(Boolean))];
  if (!ids.length) return false;
  if (opts.pending || opts.partial) return false;
  const accounts = opts.accounts || [];
  const byId = new Map(accounts.map(a => [String(a.id || ''), a]));
  for (const id of ids) {
    const a = byId.get(id);
    if (!a) return false;
    if (a.status && a.status !== 'ready') return false;
    if (a.refreshing) return false;
  }
  // Legacy combined summary is only acceptable when not partial (already gated) and
  // every expected account is present as ready above.
  if (opts.source === 'summary' && accounts.length && accounts.length !== ids.length) {
    return false;
  }
  return true;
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
  /** Per-account partner lists from single-account Played With sessions this visit. */
  private partnersByAccountId = new Map<string, FireteamPartnerRow[]>();
  /** Combined partners only from a complete multi-id session or /peek. */
  private combinedPartners: FireteamPartnerRow[] = [];
  private partnersChangedHandlers = new Set<() => void>();
  /** Bumps when stored partner data for stories actually changes (notes refresh gate). */
  private partnersEpoch = 0;
  /** Lookups for which /played-with/peek already ran (including incomplete/404). */
  private peekAttemptedKeys = new Set<string>();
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
    this.partnersEpoch++;
    for (const h of this.partnersChangedHandlers) {
      try {
        h();
      } catch {
        /* ignore */
      }
    }
  }

  /** Epoch for partner-store changes — Played With emits partnersReady only when this moves. */
  getPartnersEpoch(): number {
    return this.partnersEpoch;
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
    const own = new Set(ids);
    if (
      dossierLookupKey &&
      dossierLookupKey === this.lastKnownPartnersLookupKey &&
      this.combinedPartners.length
    ) {
      return excludeOwnAccountsFromPartners(this.combinedPartners, own);
    }
    if (ids.length === 1) {
      if (!this.partnersByAccountId.has(ids[0])) return [];
      return excludeOwnAccountsFromPartners(
        this.partnersByAccountId.get(ids[0]) || [],
        own
      );
    }
    const bags: FireteamPartnerBag[] = [];
    for (const id of ids) {
      if (!this.partnersByAccountId.has(id)) return []; // incomplete — stay silent
      bags.push({ accountId: id, partners: this.partnersByAccountId.get(id) || [] });
    }
    return mergeFireteamPartnerRows(bags, own);
  }

  /** Replace the cached combined partners for a full dossier lookup (tests / explicit set). */
  setLastKnownPartners(lookupKey: string, partners: FireteamPartnerRow[]): void {
    this.lastKnownPartnersLookupKey = lookupKey || '';
    this.combinedPartners = (partners || []).map(p => ({ ...p }));
    this.lastKnownPartners = this.combinedPartners.map(p => ({ ...p }));
    this.notifyPartnersChanged();
  }

  /** True when /peek already ran for this lookup (complete or not) — do not refetch. */
  hasPeekAttempted(lookupKey: string): boolean {
    return !!lookupKey && this.peekAttemptedKeys.has(lookupKey);
  }

  markPeekAttempted(lookupKey: string): void {
    if (lookupKey) this.peekAttemptedKeys.add(lookupKey);
  }

  /**
   * Store a complete /peek result as the combined partners for this lookup.
   * Drops the visitor's own membership ids. No-op when partners empty.
   */
  applyPeekPartners(
    lookupKey: string,
    partners: FireteamPartnerRow[],
    ownMembershipIds: string[]
  ): void {
    const key = String(lookupKey || '').trim();
    if (!key) return;
    this.markPeekAttempted(key);
    const own = new Set((ownMembershipIds || []).map(String).filter(Boolean));
    const cleaned = excludeOwnAccountsFromPartners(partners || [], own);
    if (!cleaned.length) return;
    const prevSig = `${this.lastKnownPartnersLookupKey}|${this.combinedPartners
      .map(p => `${p.membershipId}:${p.activitiesTogether}`)
      .join(',')}`;
    this.lastKnownPartnersLookupKey = key;
    this.combinedPartners = cleaned;
    this.lastKnownPartners = cleaned.map(p => ({ ...p }));
    const nextSig = `${key}|${cleaned
      .map(p => `${p.membershipId}:${p.activitiesTogether}`)
      .join(',')}`;
    if (prevSig !== nextSig) this.notifyPartnersChanged();
  }

  clearLastKnownPartners(): void {
    this.lastKnownPartners = [];
    this.lastKnownPartnersLookupKey = '';
    this.combinedPartners = [];
    this.partnersByAccountId?.clear?.();
    this.peekAttemptedKeys?.clear?.();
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
   * Single-account sessions → per-account bag only (never under the dossier combined key).
   * Multi-id sessions → combined store only when the response is complete for every id.
   * Combined bags are never written into per-account slots (would multiply on merge).
   */
  private rememberPartners(
    session: FireteamStatsSession,
    opts: {
      accountIds: string[];
      dossierLookupKey?: string;
      apiPartial?: boolean;
      apiPending?: boolean;
      apiSource?: string;
    }
  ): void {
    const accountIds = [...new Set((opts.accountIds || []).map(String).filter(Boolean))];
    if (!accountIds.length) return;
    const partners = session.getPartners().map(p => ({ ...p }));
    this.lastKnownPartners = partners.map(p => ({ ...p }));

    if (accountIds.length === 1) {
      const id = accountIds[0];
      const prev = this.partnersByAccountId.get(id);
      const same =
        prev &&
        prev.length === partners.length &&
        prev.every(
          (p, i) =>
            p.membershipId === partners[i]?.membershipId &&
            p.activitiesTogether === partners[i]?.activitiesTogether
        );
      this.partnersByAccountId.set(id, partners);
      if (!same) this.notifyPartnersChanged();
      return;
    }

    // Multi-id: store as combined only when complete; never fan out into per-account bags.
    const complete = isCompleteCombinedPlayedWith(
      {
        pending: opts.apiPending || session.pendingBuild,
        partial: opts.apiPartial ?? session.partial,
        source: opts.apiSource,
        accounts: session.accounts,
      },
      accountIds
    );
    if (!complete || !opts.dossierLookupKey) return;
    const own = new Set(accountIds);
    const cleaned = excludeOwnAccountsFromPartners(partners, own);
    const prevSig = `${this.lastKnownPartnersLookupKey}|${this.combinedPartners
      .map(p => `${p.membershipId}:${p.activitiesTogether}`)
      .join(',')}`;
    this.lastKnownPartnersLookupKey = opts.dossierLookupKey;
    this.combinedPartners = cleaned;
    const nextSig = `${opts.dossierLookupKey}|${cleaned
      .map(p => `${p.membershipId}:${p.activitiesTogether}`)
      .join(',')}`;
    if (prevSig !== nextSig) this.notifyPartnersChanged();
  }

  async createSession(
    membershipIds: string[],
    onChunk?: (session: FireteamStatsSession) => void,
    opts: { include?: string[]; sortBy?: string; lookupKey?: string; game?: 'D1' | 'D2'; membershipTypes?: Record<string, number> } = {}
  ): Promise<FireteamStatsSession> {
    const dossierKey = String(opts.lookupKey || '').trim();
    const accountIds = [...new Set((membershipIds || []).map(String).filter(Boolean))];
    // D1 Played With is archive/pw-root based — do not walk local D2 PGCR instance ids.
    const allIds =
      opts.game === 'D1' ? [] : await this.collectInstanceIds(membershipIds);
    const session = new FireteamStatsSession(membershipIds, allIds.length);

    if (environment.enablePlayedWith && !this.pgcrApi.enabled) {
      // Feature on but archive API off — fail fast; never crawl local PGCRs.
      session.fromApi = true;
      session.pendingBuild = true;
      session.statsUnreachable = true;
      session.pendingStatus = 'unavailable';
      onChunk?.(session);
      return session;
    }

    if (this.pgcrApi.enabled) {
      const api = await this.pgcrApi.fetchPlayedWithStats(membershipIds, opts);
      if (opts.game === 'D1') {
        // D1 never falls through to the local D2 PGCR scan (would look like empty success).
        session.fromApi = true;
        if (!api) {
          session.d1Error = true;
          onChunk?.(session);
          return session;
        }
        session.d1CoverageCaveat = api.d1CoverageCaveat || null;
        session.accounts = api.accounts ?? [];
        session.partial = !!api.partial;
        session.serverCoverage = api.coverage ?? null;
        if (api.available === false) {
          session.d1Unavailable = true;
          onChunk?.(session);
          return session;
        }
        const failed = !api.pending ? (api.accounts || []).find(a => a.status === 'error') : undefined;
        if (failed) {
          session.d1Error = true;
          session.d1ErrorMessage = failed.error || '';
          onChunk?.(session);
          return session;
        }
        if (api.pending) {
          session.pendingBuild = true;
          session.pendingStatus = api.status;
          session.pendingPosition = api.position ?? null;
          session.pendingProgress = api.progress ?? null;
          onChunk?.(session);
          return session;
        }
        if (api.partners.length) {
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
        }
        // Populate honest D1 root coverage when the API reports coveredInstances/totalInstances.
        // Never fabricate 100% from api.games alone because D1 roots cover only configured billions.
        const covered = api.coverage?.coveredInstances;
        const total = api.coverage?.totalInstances;
        if (typeof total === 'number' && total > 0 && typeof covered === 'number' && covered >= 0) {
          session.setCoverage(covered, total);
        }
        // Never rememberPartners for D1 — same membership ID exists in D2 and would overwrite Tyra/D2 bags.
        onChunk?.(session);
        return session;
      }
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
          apiPartial: !!api.partial,
          apiPending: false,
          apiSource: api.source,
        });
        onChunk?.(session);
        return session;
      }
      // Empty ready summary (0 partners) — still treat as API so we skip local scan.
      if (api && !api.pending) {
        session.fromApi = true;
        // Mark single-account as finished with an empty bag so merge can proceed.
        this.rememberPartners(session, {
          accountIds,
          dossierLookupKey: dossierKey,
          apiPartial: !!api.partial,
          apiPending: false,
          apiSource: api.source,
        });
        onChunk?.(session);
        return session;
      }
      // Played With feature on but stats returned null (network / 429 / error):
      // poll briefly as unreachable — never crawl tens of thousands of PGCRs via Bungie.
      if (environment.enablePlayedWith) {
        session.fromApi = true;
        session.pendingBuild = true;
        session.statsUnreachable = true;
        session.pendingStatus = 'pending';
        session.pendingPosition = null;
        session.pendingProgress = null;
        onChunk?.(session);
        return session;
      }
    }

    if (opts.game === 'D1') {
      session.fromApi = true;
      session.d1Error = true;
      onChunk?.(session);
      return session;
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
    });
    return session;
  }

  /** Missing PGCRs newest-first so partner stats populate from recent play first. */
  async collectMissingPgcrQueue(membershipIds: string[]): Promise<MissingPgcrEntry[]> {
    const metaById = new Map<string, MissingPgcrEntry>();

    for (const membershipId of membershipIds) {
      // Played With is D2 — never pull shared-membership D1 rows.
      const acts = await this.activityDb.getActivityIdentityForMembership(membershipId, 'D2');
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
      const acts = await this.activityDb.getActivityIdentityForMembership(membershipId, 'D2');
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
