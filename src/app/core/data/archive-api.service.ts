import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom, TimeoutError, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface ExternalPgcrPartner {
  membershipId: string;
  displayName: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  firstPlayedTogether?: string;
  lastPlayedTogether?: string;
  firstInstanceId?: string;
  lastInstanceId?: string;
  /** Split by the looked-up account (only accounts that shared at least one game). */
  perAccount?: PlayedWithPerAccount[];
}

export interface PlayedWithPerAccount {
  id: string;
  activitiesTogether: number;
  timeTogetherSeconds: number;
  firstPlayedTogether?: string;
  lastPlayedTogether?: string;
}

/** One looked-up account in a Played With response. */
export interface PlayedWithAccount {
  id: string;
  name: string | null;
  platform: string | null;
  game: 'D1' | 'D2';
  status: 'ready' | 'building' | 'queued' | string;
  refreshing?: boolean;
  included: boolean;
  error?: string;
  games?: number;
  bungieGames?: number;
  d1Games?: number;
  position?: number | null;
  progress?: PlayedWithBuildProgress | null;
}

export interface PlayedWithCoverageInfo {
  complete?: boolean;
  games?: number;
  coveredInstances?: number;
  totalInstances?: number;
  bungieGames?: number;
  d1GamesNotCounted?: number;
  accountsReady?: number;
  accountsIncluded?: number;
}

/** Result of POST /played-with/stats (summary hit or queued build). */
export interface PlayedWithApiResult {
  partners: ExternalPgcrPartner[];
  pending: boolean;
  queued?: boolean;
  status?: string;
  position?: number | null;
  source?: string;
  games?: number;
  /** Real counts from the server's summary worker while it builds (null when not started). */
  progress?: PlayedWithBuildProgress | null;
  /** Per-account status (server v2); empty for older servers. */
  accounts?: PlayedWithAccount[];
  /** Some included accounts are still building; partners cover the ready ones. */
  partial?: boolean;
  coverage?: PlayedWithCoverageInfo | null;
  /** D1 Played With: false when roots are not configured (site keeps today's behaviour). */
  available?: boolean;
  game?: 'D1' | 'D2';
  d1CoverageCaveat?: string | null;
}

/** One instance roster from POST /played-with/rosters (Activities fireteam toggle). */
export interface PlayedWithRosterName {
  displayName: string;
  membershipId: string;
}

export interface PlayedWithInstanceRoster {
  state: 'with' | 'solo' | 'unknown';
  names?: PlayedWithRosterName[];
}

export interface PlayedWithRostersResult {
  pending: boolean;
  partial: boolean;
  rosters: Record<string, PlayedWithInstanceRoster>;
}

export interface PlayedWithBuildProgress {
  stage: 'loading_games' | 'scanning' | 'cap_times' | 'ranking' | 'bungie_history' | 'bungie_pgcrs';
  accountsLoaded: number;
  accountsTotal: number;
  games: number;
  batchesDone?: number;
  batchesTotal?: number;
  bungieGames?: number;
  pgcrsDone?: number;
  pgcrsTotal?: number;
  updatedAt?: string;
}

export interface LightActivityRow {
  instanceId: string;
  period: string;
  activityHash: string;
  mode: number;
  membershipId: string;
  membershipType: number;
  characterId: string;
  completed: number;
  deaths: number;
  kills: number;
  assists: number;
  durationSeconds: number;
  game: 'D1' | 'D2';
  displayName: string;
}

export interface PlayerActivitiesCoverage {
  level: 'full' | 'partial' | 'absent';
  source:
    | 'lite'
    | 'extract'
    | 'compact_ids'
    | 'gap_lean'
    | 'merged'
    | 'none'
    | 'pending'
    | 'archive';
  rowCount: number;
  distinctInstances?: number;
  minPeriod?: string | null;
  maxPeriod?: string | null;
  watermarkNote?: string;
  indexComplete?: boolean;
  filtersApplied?: boolean;
  notes?: string[];
  archiveCompleteBelowIid?: string;
}

export interface PlayerActivitiesResponse {
  membershipId: string;
  coverage: PlayerActivitiesCoverage;
  activities: LightActivityRow[];
  partialInstanceIds?: string[];
}

@Injectable({
  providedIn: 'root'
})
export class PgcrApiService {
  /** Dedupe concurrent cold-start character loads for the same mid+game. */
  private playerActivitiesInflight = new Map<string, Promise<PlayerActivitiesResponse | null>>();
  private playerActivitiesCache = new Map<string, PlayerActivitiesResponse | null>();

  constructor(private http: HttpClient) {}

  get enabled(): boolean {
    return environment.useExternalPgcr && !!environment.pgcrApiRoot?.trim();
  }

  /** Drop memoized player activity lists (e.g. after IDB wipe / new sync session). */
  clearPlayerActivitiesCache(): void {
    this.playerActivitiesCache.clear();
    this.playerActivitiesInflight.clear();
  }

  private headers(): HttpHeaders {
    const h: Record<string, string> = { 'Content-Type': 'application/json', 'X-DC-Client': 'web' };
    const key = environment.pgcrApiKey?.trim();
    if (key) {
      h['X-API-Key'] = key;
    }
    return new HttpHeaders(h);
  }

  private url(path: string): string {
    const root = environment.pgcrApiRoot.replace(/\/+$/, '');
    return `${root}${path.startsWith('/') ? path : `/${path}`}`;
  }

  /** Stable archive high-water mark. Not a per-account activity date. */
  async fetchWatermark(): Promise<{ max_instance_id: string; as_of: string } | null> {
    if (!this.enabled) {
      return null;
    }
    try {
      const body = await firstValueFrom(
        this.http.get<{ max_instance_id?: string; as_of?: string }>(
          this.url('/api/pgcr/watermark'),
          { headers: this.headers() }
        )
      );
      if (!body?.max_instance_id) {
        return null;
      }
      const instanceId = String(body.max_instance_id);
      let asOf = String(body.as_of || '');
      // Live watermark JSON has no as_of. The date is the period of that instance.
      if (!/^\d{4}-\d{2}-\d{2}/.test(asOf)) {
        const pgcr = await this.fetchPgcr(instanceId, 'D2') as { activityDetails?: { period?: string } } | null;
        const period = pgcr?.activityDetails?.period || '';
        if (/^\d{4}-\d{2}-\d{2}/.test(period)) {
          asOf = period;
        }
      }
      return {
        max_instance_id: instanceId,
        as_of: asOf,
      };
    } catch {
      return null;
    }
  }

  /**
   * Fetch one PGCR from the archive API.
   * @param opts.archiveOnly skip server-side Bungie (fast 404 on miss)
   * @param opts.timeoutMs abort the request after this many ms (null on timeout)
   */
  async fetchPgcr(
    instanceId: string,
    game: 'D1' | 'D2',
    opts?: { archiveOnly?: boolean; timeoutMs?: number }
  ): Promise<unknown | null> {
    if (!this.enabled) {
      return null;
    }
    const params: Record<string, string> = { game, format: 'lite' };
    if (opts?.archiveOnly) {
      params['source'] = 'archive';
    }
    const timeoutMs = opts?.timeoutMs ?? 0;
    try {
      const req$ = this.http.get(this.url(`/pgcr/${instanceId}`), {
        headers: this.headers(),
        params,
      });
      if (timeoutMs > 0) {
        try {
          return await firstValueFrom(req$.pipe(timeout({ first: timeoutMs })));
        } catch (err: unknown) {
          if (err instanceof TimeoutError || (err as { name?: string })?.name === 'TimeoutError') {
            return null;
          }
          const status = (err as { status?: number })?.status;
          if (status === 404) return null;
          throw err;
        }
      }
      return await firstValueFrom(req$);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status === 404) {
        return null;
      }
      throw err;
    }
  }

  async fetchPgcrBatch(instanceIds: string[], game: 'D1' | 'D2'): Promise<Map<string, unknown>> {
    const out = new Map<string, unknown>();
    if (!this.enabled || !instanceIds.length) {
      return out;
    }
    const chunkSize = 100;
    for (let i = 0; i < instanceIds.length; i += chunkSize) {
      const chunk = instanceIds.slice(i, i + chunkSize);
      try {
        const body = await firstValueFrom(
          this.http.post<Record<string, unknown>>(
            this.url('/pgcr/batch'),
            { instanceIds: chunk, game },
            { headers: this.headers(), params: { format: 'lite' } }
          )
        );
        for (const [id, pgcr] of Object.entries(body || {})) {
          if (pgcr) {
            out.set(id, pgcr);
          }
        }
      } catch {
        // Fall back to Bungie for this chunk
      }
    }
    return out;
  }

  async fetchPrunedPgcr(instanceId: string, game: 'D1' | 'D2'): Promise<unknown | null> {
    if (!this.enabled) {
      return null;
    }
    try {
      return await firstValueFrom(
        this.http.get(this.url(`/pgcr/${instanceId}`), {
          headers: this.headers(),
          params: { game, format: 'pruned' }
        })
      );
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status === 404) {
        return null;
      }
      return null;
    }
  }

  /**
   * POST /played-with/peek — read-only combined partners from ready summaries.
   * 404 / errors / complete:false → null (stay silent). Never queues a build.
   */
  async fetchPlayedWithPeek(
    membershipIds: string[],
    opts: { include?: string[]; sortBy?: string } = {}
  ): Promise<{
    complete: boolean;
    partners: ExternalPgcrPartner[];
    accounts?: PlayedWithAccount[];
  } | null> {
    if (!environment.enablePlayedWith) {
      return null;
    }
    if (!this.enabled || !membershipIds.length) {
      return null;
    }
    try {
      const resp = await firstValueFrom(
        this.http.post<{
          complete?: boolean;
          partners?: ExternalPgcrPartner[];
          accounts?: PlayedWithAccount[];
        }>(
          this.url('/played-with/peek'),
          { membershipIds, include: opts.include, sortBy: opts.sortBy, limit: 500 },
          { headers: this.headers() }
        )
      );
      if (!resp || resp.complete !== true) {
        return { complete: false, partners: [], accounts: resp?.accounts ?? [] };
      }
      return {
        complete: true,
        partners: resp.partners ?? [],
        accounts: resp.accounts ?? [],
      };
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      // 404 on older APIs — stay silent.
      if (status === 404 || status == null) return null;
      return null;
    }
  }

  /**
   * Cheap GET /played-with/capabilities — no archive / parquet work.
   * Used once per session to gate the D1 Played With UI.
   */
  async fetchPlayedWithCapabilities(): Promise<{
    d1: { available: boolean; coverageNote?: string };
  } | null> {
    if (!environment.enablePlayedWith || !this.enabled) {
      return null;
    }
    try {
      return await firstValueFrom(
        this.http.get<{ d1?: { available?: boolean; coverageNote?: string } }>(
          this.url('/played-with/capabilities'),
          { headers: this.headers() }
        )
      ).then((resp) => ({
        d1: {
          available: resp?.d1?.available === true,
          coverageNote: resp?.d1?.coverageNote,
        },
      }));
    } catch {
      return null;
    }
  }

  async fetchPlayedWithStats(
    membershipIds: string[],
    opts: { include?: string[]; sortBy?: string; game?: 'D1' | 'D2'; membershipTypes?: Record<string, number> } = {}
  ): Promise<PlayedWithApiResult | null> {
    if (!environment.enablePlayedWith) {
      return null;
    }
    if (!this.enabled || !membershipIds.length) {
      return null;
    }
    try {
      // 202 Accepted (pending build) is still a success body for HttpClient.
      const resp = await firstValueFrom(
        this.http.post<{
          partners?: ExternalPgcrPartner[];
          pending?: boolean;
          queued?: boolean;
          status?: string;
          position?: number | null;
          source?: string;
          games?: number;
          progress?: PlayedWithBuildProgress | null;
          accounts?: PlayedWithAccount[];
          partial?: boolean;
          coverage?: PlayedWithCoverageInfo | null;
          available?: boolean;
          game?: 'D1' | 'D2';
          d1CoverageCaveat?: string | null;
        }>(
          this.url('/played-with/stats'),
          {
            membershipIds,
            include: opts.include,
            sortBy: opts.sortBy,
            limit: 500,
            game: opts.game,
            ...(opts.game === 'D1' && opts.membershipTypes ? { membershipTypes: opts.membershipTypes } : {}),
          },
          { headers: this.headers() }
        )
      );
      const pending = !!resp?.pending;
      return {
        partners: resp?.partners ?? [],
        pending,
        queued: resp?.queued,
        status: resp?.status,
        position: resp?.position ?? null,
        source: resp?.source,
        games: resp?.games,
        progress: resp?.progress ?? null,
        accounts: resp?.accounts ?? [],
        partial: !!resp?.partial,
        coverage: resp?.coverage ?? null,
        available: resp?.available,
        game: resp?.game,
        d1CoverageCaveat: resp?.d1CoverageCaveat ?? null,
      };
    } catch {
      return null;
    }
  }

  /**
   * POST /played-with/rosters — per-instance fireteam for the Activities toggle.
   * Does not enqueue a Played With build. Returns null when the feature/API is off.
   */
  async fetchPlayedWithRosters(opts: {
    membershipIds: string[];
    instanceIds?: string[];
    fireteamInstanceIds?: string[];
  }): Promise<PlayedWithRostersResult | null> {
    if (!environment.enablePlayedWith) {
      return null;
    }
    if (!this.enabled || !opts.membershipIds.length) {
      return null;
    }
    const instanceIds = opts.instanceIds || [];
    const fireteamInstanceIds = opts.fireteamInstanceIds || [];
    if (!instanceIds.length && !fireteamInstanceIds.length) {
      return { pending: false, partial: false, rosters: {} };
    }
    try {
      const resp = await firstValueFrom(
        this.http.post<PlayedWithRostersResult>(
          this.url('/played-with/rosters'),
          {
            membershipIds: opts.membershipIds,
            instanceIds,
            fireteamInstanceIds,
          },
          { headers: this.headers() }
        )
      );
      return {
        pending: !!resp?.pending,
        partial: !!resp?.partial,
        rosters: resp?.rosters || {},
      };
    } catch {
      return null;
    }
  }

  /**
   * Fetch archived activity history for a single player from the local PGCR archive API.
   * Returns light activity rows (without full PGCR bodies) for fast cold-start loading.
   * Returns null if the API is disabled or the player has no archived data (404).
   * Throws on hard failures (5xx / network) so callers can surface a Bungie-fallback notice.
   */
  async fetchPlayerActivities(
    membershipId: string,
    options?: { game?: 'D1' | 'D2'; from?: string; to?: string; limit?: number }
  ): Promise<PlayerActivitiesResponse | null> {
    if (!this.enabled) {
      return null;
    }

    const cacheKey = [
      membershipId,
      options?.game ?? '',
      options?.from ?? '',
      options?.to ?? '',
      String(options?.limit ?? '')
    ].join('|');

    if (this.playerActivitiesCache.has(cacheKey)) {
      return this.playerActivitiesCache.get(cacheKey) ?? null;
    }
    const inflight = this.playerActivitiesInflight.get(cacheKey);
    if (inflight) {
      return inflight;
    }

    const request = (async (): Promise<PlayerActivitiesResponse | null> => {
      try {
        const params: Record<string, string> = {};
        if (options?.game) params['game'] = options.game;
        if (options?.from) params['from'] = options.from;
        if (options?.to) params['to'] = options.to;
        // Default high enough for PSN-scale histories (~7.4k); callers may override.
        params['limit'] = String(options?.limit ?? 10000);

        const response = await firstValueFrom(
          this.http.get<PlayerActivitiesResponse>(
            this.url(`/players/${membershipId}/activities`),
            { headers: this.headers(), params }
          )
        );
        this.playerActivitiesCache.set(cacheKey, response);
        return response;
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status === 404) {
          // Player not in archive — expected miss; caller falls back without treating as outage.
          this.playerActivitiesCache.set(cacheKey, null);
          return null;
        }
        console.warn(`[Archive] fetchPlayerActivities failed for ${membershipId}:`, err);
        // Hard failure (5xx / network / etc.): rethrow so the UI can show Bungie-fallback notice.
        // Do not cache — allow retry on next character / sync.
        throw err;
      } finally {
        this.playerActivitiesInflight.delete(cacheKey);
      }
    })();

    this.playerActivitiesInflight.set(cacheKey, request);
    return request;
  }

  /**
   * Batch fetch archived activity history for multiple players.
   * More efficient than multiple individual requests when loading multiple accounts.
   */
  async fetchPlayerActivitiesBatch(
    membershipIds: string[]
  ): Promise<Map<string, PlayerActivitiesResponse>> {
    const result = new Map<string, PlayerActivitiesResponse>();
    if (!this.enabled || !membershipIds.length) {
      return result;
    }
    try {
      const response = await firstValueFrom(
        this.http.post<Record<string, PlayerActivitiesResponse>>(
          this.url('/players/activities/batch'),
          { membershipIds },
          { headers: this.headers() }
        )
      );
      for (const [membershipId, data] of Object.entries(response || {})) {
        if (data && data.coverage && data.activities) {
          result.set(membershipId, data);
        }
      }
      return result;
    } catch (err) {
      console.warn('[PgcrApiService] Failed to batch fetch player activities:', err);
      return result;
    }
  }

  /**
   * Fetch server-precomputed Guardian Firsts for one account.
   * Returns { status: 200, summary, stale, refreshing } when ready,
   * { status: 202, retryAfterMs } while building, or null on 404/503/error.
   */
  async fetchServerFirsts(
    game: 'D1' | 'D2',
    membershipType: number,
    membershipId: string
  ): Promise<
    | { status: 200; summary: any; stale: boolean; refreshing: boolean }
    | { status: 202; retryAfterMs: number; progress?: any }
    | null
  > {
    if (!this.enabled || !membershipId || !membershipType) {
      return null;
    }
    try {
      const resp = await firstValueFrom(
        this.http.get<any>(
          this.url(`/firsts/${game}/${membershipType}/${encodeURIComponent(membershipId)}`),
          { headers: this.headers(), observe: 'response' }
        )
      );
      if (resp.status === 200 && resp.body?.summary) {
        return {
          status: 200,
          summary: resp.body.summary,
          stale: !!resp.body.stale,
          refreshing: !!resp.body.refreshing,
        };
      }
      if (resp.status === 202) {
        return {
          status: 202,
          retryAfterMs: Number(resp.body?.retryAfterMs) || 2000,
          progress: resp.body?.progress,
        };
      }
      return null;
    } catch {
      return null;
    }
  }
}

/** CODE_CLEANUP_SPEC name for Chronicle archive HTTP (same injectable). */
export { PgcrApiService as ArchiveApiService };
