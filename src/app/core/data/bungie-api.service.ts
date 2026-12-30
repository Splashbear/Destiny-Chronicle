import { Injectable, Optional } from '@angular/core';
import { HttpClient, HttpHeaders, HttpErrorResponse } from '@angular/common/http';
import { Observable, throwError, of, timer, forkJoin, from, defer, firstValueFrom } from 'rxjs';
import { catchError, map, switchMap, retryWhen, delayWhen, retry, mergeMap, reduce } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { BungieMembershipType } from 'bungie-api-ts/user';
import { LocaleService } from '../../services/locale.service';
import { unwrapD1PgcrBody } from '../../utils/pgcr-prune';
import { isD1Player } from '../../utils/is-d1-player';
import { bungieRequestUrl } from '../../utils/bungie-request-url';
import { PgcrApiService } from './archive-api.service';
import { ArchivePgcrBatchService } from './archive-pgcr-batch.service';
import { pgcrLiteToBungieShape } from '../../utils/pgcr-lite-to-bungie-shape';
import { createConcurrencyLimiter } from '../../utils/concurrency-limit';
import {
  ARCHIVE_PGCR_COOLDOWN_MS,
  ARCHIVE_PGCR_MAX_PARALLEL,
  ARCHIVE_PGCR_MAX_RETRIES,
  ArchivePgcrProbe,
  BUNGIE_PGCR_COOLDOWN_MS,
  BUNGIE_PGCR_MAX_PARALLEL,
  computeArchiveThrottleDelayMs,
  httpStatusOf,
  isArchiveThrottleStatus,
  isBungieThrottleError,
  type PgcrSourceMode,
} from '../../utils/pgcr-fetch-policy';

export type { PgcrSourceMode } from '../../utils/pgcr-fetch-policy';

export interface PlayerSearchResult {
  displayName: string;
  membershipType: number;
  membershipId: string;
  bungieGlobalDisplayName?: string;
  bungieGlobalDisplayNameCode?: string;
  isCrossSavePrimary?: boolean;
}

export interface BungieResponse<T> {
  Response: T;
  ErrorCode: number;
  ErrorStatus: string;
  Message: string;
  MessageData: { [key: string]: string };
}

interface BungieApiResponse<T> {
  ErrorCode: number;
  ErrorStatus: string;
  Message: string;
  MessageData: { [key: string]: string };
  Response: T;
  ThrottleSeconds: number;
}

interface ProfileRecordsResponse {
  data: {
    records: {
      [key: string]: {
        objectives: Array<{ complete: boolean }>;
        state: number;
      };
    };
  };
}

interface TitleRecord {
  completed: boolean;
  objectives?: Array<{
    complete: boolean;
    progress?: number;
    completionValue?: number;
  }>;
  state: number;
  completedCount?: number;
}

interface TitleResponse {
  profileRecords?: {
    data?: {
      records?: { [key: string]: TitleRecord }
    }
  };
  characterRecords?: {
    data?: {
      records?: { [key: string]: TitleRecord }
    }
  };
  // Add other fields if needed
}

@Injectable({
  providedIn: 'root'
})
export class BungieApiService {
  private readonly API_KEY = environment.bungie.API_KEY;
  private readonly D1_BASE_URL = 'https://www.bungie.net/d1/Platform';
  private readonly D2_BASE_URL = 'https://www.bungie.net/Platform';

  /** Shared across Tyra / fireteam / prefetch / firsts so parallel callers cannot stack storms. */
  private readonly bungiePgcrLimiter = createConcurrencyLimiter(BUNGIE_PGCR_MAX_PARALLEL);
  /** Shared across all archive PGCR calls to stay under api-server PGCR_MAX_INFLIGHT. */
  private readonly archivePgcrLimiter = createConcurrencyLimiter(ARCHIVE_PGCR_MAX_PARALLEL);
  private readonly archivePgcrInflight = new Map<string, Promise<ArchivePgcrProbe>>();
  private archivePgcrCooldownUntil = 0;
  /** Once a retry wave exhausts attempts on 429/503, fail fast for the cooldown window instead of sleeping per character. */
  private archivePgcrWaveThrottledUntil = 0;
  private bungiePgcrCooldownUntil = 0;

  constructor(
    private http: HttpClient,
    private locale: LocaleService,
    private pgcrApi: PgcrApiService,
    @Optional() private archivePgcrBatch?: ArchivePgcrBatchService
  ) {}

  private buildUrl(url: string): string {
    return bungieRequestUrl(url);
  }

  private getHeaders(): HttpHeaders {
    return new HttpHeaders({
      'X-API-Key': this.API_KEY,
      'Content-Type': 'application/json',
      'Accept-Language': this.locale.acceptLanguage
    });
  }

  searchD1Player(searchTerm: string, membershipType: number): Observable<PlayerSearchResult[]> {
    const url = `${this.D1_BASE_URL}/Destiny/SearchDestinyPlayer/${membershipType}/${encodeURIComponent(searchTerm)}/`;
    const finalUrl = this.buildUrl(url);
    
    return this.http.get<any>(finalUrl, { headers: this.getHeaders() }).pipe(
      map(response => {
        if (response.ErrorCode === 1) {
          return response.Response.map((player: any) => ({
            displayName: player.displayName,
            membershipType: player.membershipType,
            membershipId: player.membershipId
          }));
        }
        return [];
      }),
                     catchError(error => {
          console.error('Error in D1 search:', error);
          return of([]);
        })
    );
  }

  searchD2Player(searchTerm: string): Observable<BungieResponse<PlayerSearchResult[]>> {
    // Check if the search term contains a Bungie Name (contains #)
    if (searchTerm.includes('#')) {
      const [displayName, displayNameCode] = searchTerm.split('#');
      return this.searchDestinyPlayerByBungieName(displayName, parseInt(displayNameCode));
    }
    
    // Regular search for non-Bungie Names
    const encodedTerm = encodeURIComponent(searchTerm);
    const url = `${this.D2_BASE_URL}/Destiny2/SearchDestinyPlayer/-1/${encodedTerm}/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<PlayerSearchResult[]>>(finalUrl, { headers: this.getHeaders() });
  }

  getLinkedProfiles(membershipType: BungieMembershipType, membershipId: string): Observable<any> {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/LinkedProfiles/?getAllMemberships=true`;
    const finalUrl = this.buildUrl(url);
    return this.http.get(
      finalUrl,
      { headers: this.getHeaders() }
    ).pipe(
      catchError(error => {
        console.error('Error fetching linked profiles:', error);
        return of({});
      })
    );
  }

  getProfile(membershipType: BungieMembershipType, membershipId: string): Observable<any> {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=100,200`;
    const finalUrl = this.buildUrl(url);
    return this.http.get(
      finalUrl,
      { headers: this.getHeaders() }
    ).pipe(
      catchError(error => {
        console.error('Error fetching profile:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * GetProfile with an explicit component list (e.g. 100,200,800 for collectibles).
   * Used by Accomplishments Badges / Emblems — one call per account per session.
   */
  getProfileComponents(
    membershipType: number,
    membershipId: string,
    components: number[]
  ): Observable<BungieResponse<any>> {
    const csv = components.join(',');
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=${csv}`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching profile components:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Account-wide historical stats. `groups=3` = Medals (DestinyStatsGroupType.Medals).
   * See Destiny2.GetHistoricalStatsForAccount.
   */
  getHistoricalStatsForAccount(
    membershipType: number,
    membershipId: string,
    groups: number[] = [3]
  ): Observable<BungieResponse<any>> {
    const groupsParam = groups.join(',');
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Account/${membershipId}/Stats/?groups=${groupsParam}`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching account historical stats:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Dictionary of DestinyHistoricalStatsDefinition (includes medals).
   * Separate from the world manifest JSON — lean to load only when Accomplishments needs it.
   */
  getHistoricalStatsDefinitions(): Observable<BungieResponse<Record<string, any>>> {
    const url = `${this.D2_BASE_URL}/Destiny2/Stats/Definition/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<Record<string, any>>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching historical stats definitions:', error);
        return throwError(() => error);
      })
    );
  }

  getPlayerTitles(membershipType: number, membershipId: string): Observable<BungieResponse<TitleResponse>> {
    const cacheBuster = Math.floor(Math.random() * 1e9);
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=900&_cb=${cacheBuster}`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<TitleResponse>>(finalUrl, {
      headers: this.getHeaders()
    }).pipe(
      catchError(error => {
        console.error('Error fetching player titles:', error);
        return throwError(() => error);
      })
    );
  }

  getD1Profile(membershipType: BungieMembershipType, membershipId: string): Observable<any> {
    const url = `${this.D1_BASE_URL}/Destiny/${membershipType}/Account/${membershipId}/Summary/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get(
      finalUrl,
      { headers: this.getHeaders() }
    ).pipe(
      catchError(error => {
        console.error('Error fetching D1 profile:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Account-level D1 advisors (includes recordBooks when present).
   * GET /Destiny/{membershipType}/Account/{membershipId}/Advisors/
   */
  getD1AccountAdvisors(membershipType: number, membershipId: string): Observable<BungieResponse<any>> {
    // definitions=true returns DestinyRecordBookDefinition / DestinyRecordDefinition alongside progress
    const url = `${this.D1_BASE_URL}/Destiny/${membershipType}/Account/${membershipId}/Advisors/?definitions=true`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 account advisors:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Character-level D1 advisors V2 (recordBooks live here for most accounts).
   * GET /Destiny/{membershipType}/Account/{membershipId}/Character/{characterId}/Advisors/V2/
   */
  getD1CharacterAdvisorsV2(
    membershipType: number,
    membershipId: string,
    characterId: string
  ): Observable<BungieResponse<any>> {
    const url = `${this.D1_BASE_URL}/Destiny/${membershipType}/Account/${membershipId}/Character/${characterId}/Advisors/V2/?definitions=true`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 character advisors:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * D1 historical stats. characterId `0` = account aggregate across characters.
   * GET /Destiny/Stats/{membershipType}/{membershipId}/{characterId}/
   */
  /**
   * D1 historical stats. characterId `0` = account aggregate.
   * Prefer Stats/Account for medals when possible. Do not include Mayhem — Bungie
   * returns ParameterParseFailure (ErrorCode 7) when Mayhem is in the modes list.
   */
  getD1HistoricalStats(
    membershipType: number,
    membershipId: string,
    characterId: string | number = 0,
    modes: string = 'AllPvP,AllPvE,AllStrikes,IronBanner,TrialsOfOsiris,Supremacy,Rift,ZoneControl,Racing'
  ): Observable<BungieResponse<any>> {
    const url = `${this.D1_BASE_URL}/Destiny/Stats/${membershipType}/${membershipId}/${characterId}/?modes=${encodeURIComponent(modes)}&groups=Medals&periodType=AllTime`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 historical stats:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Account-wide D1 historical stats (alternate to per-character Stats).
   * GET /Destiny/Stats/Account/{membershipType}/{destinyMembershipId}/
   */
  getD1HistoricalStatsForAccount(
    membershipType: number,
    membershipId: string
  ): Observable<BungieResponse<any>> {
    const url = `${this.D1_BASE_URL}/Destiny/Stats/Account/${membershipType}/${membershipId}/?groups=Medals`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 account historical stats:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * D1 historical stats definitions (medal names/icons).
   * GET /Destiny/Stats/Definition/
   */
  getD1HistoricalStatsDefinitions(): Observable<BungieResponse<Record<string, any>>> {
    const url = `${this.D1_BASE_URL}/Destiny/Stats/Definition/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<Record<string, any>>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 historical stats definitions:', error);
        return throwError(() => error);
      })
    );
  }

  getActivityHistory(membershipType: BungieMembershipType, membershipId: string, characterId: string, mode?: number, page: number = 0): Observable<any> {
    const count = 250; // Max activities per request
    const params: any = {
      count,
      page
    };
    
    if (mode !== undefined) {
      params.mode = mode;
    }

    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Account/${membershipId}/Character/${characterId}/Stats/Activities/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get(
      finalUrl,
      {
        headers: this.getHeaders(),
        params
      }
    ).pipe(
      catchError(error => {
        console.error('Error fetching activity history:', error);
        return throwError(() => error);
      })
    );
  }

  getD1ActivityHistory(
    membershipType: BungieMembershipType,
    membershipId: string,
    characterId: string,
    mode: number = 0,
    page: number = 0
  ): Observable<any> {
    const count = 250; // Max activities per request
    const params: any = {
      count,
      page,
      mode, // always include mode
      definitions: 'true' // Request activity definitions so we get names from D1 API
    };

    const url = `${this.D1_BASE_URL}/Destiny/Stats/ActivityHistory/${membershipType}/${membershipId}/${characterId}/`;
    const finalUrl = this.buildUrl(url);

    return this.http.get<BungieResponse<any>>(finalUrl, {
      headers: this.getHeaders(),
      params
    }).pipe(
      map((response: BungieResponse<any>) => {
        if (response.ErrorCode !== 1) {
          throw new Error(`Bungie API Error: ${response.ErrorStatus} - ${response.Message}`);
        }

        const raw = response.Response;
        const activities = raw?.data?.activities || [];
        const respHasMore = raw?.hasMore;
        const totalResults = raw?.data?.totalResults || 0;
        // D1 API may return definitions at top level or under data
        const definitions = raw?.definitions ?? raw?.data?.definitions ?? null;

        // Build per-activity definitions from inlined names (when API returns activityName on each item)
        const activityDefinitionsFromNames: Record<string, { activityName: string }> = {};

        // Normalize each activity: activityDetails + values.timePlayedSeconds + collect names
        const normalized = activities.map((activity: any) => {
          // D1/D2 historical stats: Bungie exposes the activity def hash as `referenceId` and/or
          // `directorActivityHash` (same manifest id). Some rows omit `referenceId` — use director hash.
          const referenceId =
            activity.activityDetails?.referenceId ??
            activity.activityDetails?.directorActivityHash ??
            activity.activityHash ??
            activity.referenceId;
          const instanceId = activity.activityDetails?.instanceId ?? activity.instanceId ?? activity.activityId;
          // Never use the HTTP request `mode` (which history page we asked for). That stamped every row
          // from a patrol fetch as mode 6, story fetch as 2, etc., even when the API omitted per-row mode —
          // which emptied `storyModeSample` and misled debugging. Use only per-activity fields from Bungie.
          const activityMode = activity.activityDetails?.mode ?? activity.mode;

          // D1 may use timePlayedSeconds like D2, or secondsPlayed, activityDurationSeconds, or top-level - normalize to D2 shape
          const durationSeconds =
            activity.values?.timePlayedSeconds?.basic?.value ??
            activity.values?.secondsPlayed?.basic?.value ??
            activity.values?.activityDurationSeconds?.basic?.value ??
            (typeof activity.values?.secondsPlayed === 'number' ? activity.values.secondsPlayed : null) ??
            (typeof activity.values?.activityDurationSeconds === 'number' ? activity.values.activityDurationSeconds : null) ??
            (typeof activity.secondsPlayed === 'number' ? activity.secondsPlayed : null) ??
            (typeof activity.timePlayedSeconds === 'number' ? activity.timePlayedSeconds : null);

          const comp = activity.values?.completed;
          let completed01: 0 | 1 | undefined;
          if (comp === true || comp === false) {
            completed01 = comp ? 1 : 0;
          } else if (typeof comp === 'number') {
            completed01 = comp === 1 ? 1 : 0;
          } else if (typeof comp === 'string') {
            completed01 = comp === '1' ? 1 : 0;
          } else if (comp && typeof comp === 'object') {
            const v = (comp as any).basic?.value ?? (comp as any).value;
            if (v === true || Number(v) === 1 || String(v) === '1') completed01 = 1;
            else if (v !== undefined && v !== null) completed01 = 0;
          }

          const values = {
            ...(activity.values || {}),
            ...(durationSeconds != null && typeof durationSeconds === 'number'
              ? { timePlayedSeconds: { basic: { value: durationSeconds } } }
              : {}),
            ...(completed01 !== undefined ? { completed: { basic: { value: completed01 } } } : {}),
          };

          if (activity.activityName && referenceId != null) {
            activityDefinitionsFromNames[String(referenceId)] = { activityName: activity.activityName };
          }

          return {
            ...activity,
            game: 'D1',
            ...(activityMode !== undefined && activityMode !== null ? { mode: activityMode } : {}),
            values,
            activityDetails: {
              ...(activity.activityDetails || {}),
              referenceId: referenceId != null ? String(referenceId) : undefined,
              instanceId: instanceId != null ? String(instanceId) : undefined,
              ...(activityMode !== undefined && activityMode !== null
                ? { mode: activityMode }
                : {})
            }
          };
        });

        return {
          data: { activities: normalized },
          totalResults,
          hasMore: typeof respHasMore === 'boolean' ? respHasMore : (activities.length === count),
          definitions,
          activityDefinitionsFromNames: Object.keys(activityDefinitionsFromNames).length > 0 ? activityDefinitionsFromNames : null
        };
      }),
      catchError(error => {
        console.error('Error fetching D1 activity history:', error);
        return throwError(() => error);
      })
    );
  }

  // Add a new method to get all D1 activities for a character
  getAllD1Activities(
    membershipType: BungieMembershipType,
    membershipId: string,
    characterId: string
  ): Observable<any> {
    // D1 activity modes
    const D1_MODES = [
      0,   // None (PvE)
      1,   // Story
      2,   // Strike
      3,   // Raid
      4,   // AllPvP
      5,   // Patrol
      6,   // AllPvE
      10,  // Control
      12,  // Clash
      15,  // Iron Banner
      16,  // Nightfall
      17,  // PrestigeNightfall
      18,  // AllStrikes
      19,  // TrialsOfOsiris
      22,  // Survival
      24,  // Rumble
      25,  // AllMayhem
      31,  // Supremacy
      32,  // PrivateMatchesAll
      37,  // Survival
      38,  // Countdown
      39,  // TrialsOfTheNine
      40,  // Breakthrough
      41,  // Doubles
      42,  // PrivateMatchesClash
      43,  // PrivateMatchesControl
      44,  // PrivateMatchesSupremacy
      45,  // Gambit
      46,  // AllPvECompetitive
      48,  // Showdown
      49,  // Lockdown
      50,  // Momentum
      51,  // CountdownClassic
      52,  // Elimination
      53   // Rift
    ];

    // Create an array of observables for each mode
    const modeObservables = D1_MODES.map(mode => {
      return this.getD1ActivityHistory(membershipType, membershipId, characterId, mode, 0).pipe(
        // Add mode information to the response
        map(response => ({
          ...response,
          mode
        }))
      );
    });

    // Combine all mode observables
    return forkJoin(modeObservables).pipe(
      map(responses => {
        // Combine all activities from different modes
        const allActivities = responses.flatMap(response => 
          response.data.activities || []
        );

        // Sort activities by period (newest first)
        allActivities.sort((a, b) => 
          new Date(b.period).getTime() - new Date(a.period).getTime()
        );

        return {
          data: {
            activities: allActivities
          }
        };
      })
    );
  }

  /**
   * D2 PGCR: archive API first (short timeout, archive-only), then Bungie.
   * `source: 'live'` skips the archive probe (post-watermark / known miss paths).
   * Always keyed with game=D2 at the API; never invents period.
   */
  getPGCR(
    activityId: string,
    isD1: boolean = false,
    opts?: { source?: PgcrSourceMode; isStale?: () => boolean }
  ): Observable<any> {
    if (isD1) {
      return this.getD1PGCR(activityId, opts);
    }
    if (opts?.source === 'live') {
      return this.fetchD2PgcrFromBungie(activityId, opts?.isStale);
    }
    return from(this.getPgcrPreferArchive(activityId, 'D2', opts?.isStale)).pipe(
      switchMap(probe => {
        if (probe.kind === 'hit') {
          return of(probe.body);
        }
        if (probe.kind === 'cooldown') {
          // Archive is throttling — do not fan out to Bungie for this wave.
          return throwError(() =>
            Object.assign(new Error('PGCR archive cooling down'), { status: 429 })
          );
        }
        return this.fetchD2PgcrFromBungie(activityId, opts?.isStale);
      })
    );
  }

  private async waitForArchiveCooldown(isStale?: () => boolean): Promise<boolean> {
    const wait = this.archivePgcrCooldownUntil - Date.now();
    if (wait <= 0) return !isStale?.();
    await new Promise<void>(r => setTimeout(r, wait));
    return !isStale?.();
  }

  private async getPgcrPreferArchive(
    activityId: string,
    game: 'D1' | 'D2',
    isStale?: () => boolean
  ): Promise<ArchivePgcrProbe> {
    if (!this.pgcrApi.enabled) {
      return { kind: 'miss' };
    }
    const inflightKey = `${game}|${activityId}`;
    const existing = this.archivePgcrInflight.get(inflightKey);
    if (existing) {
      return existing;
    }

    const probePromise = (async (): Promise<ArchivePgcrProbe> => {
      // If an archive-only batch already holds this id, use its answer instead of a second archive request.
      const batched = this.archivePgcrBatch?.waitIfBatched(game, String(activityId));
      if (batched) {
        const shared = await batched;
        if (shared.state === 'found') {
          return { kind: 'hit', body: shared.body };
        }
        if (shared.state === 'absent') {
          return { kind: 'miss' };
        }
      }
      if (Date.now() < this.archivePgcrWaveThrottledUntil) {
        return { kind: 'cooldown' };
      }
      for (let attempt = 0; attempt <= ARCHIVE_PGCR_MAX_RETRIES; attempt++) {
        if (isStale?.() || Date.now() < this.archivePgcrWaveThrottledUntil) {
          return { kind: 'cooldown' };
        }
        const ok = await this.waitForArchiveCooldown(isStale);
        if (!ok || Date.now() < this.archivePgcrWaveThrottledUntil) {
          return { kind: 'cooldown' };
        }
        try {
          const lite = await this.archivePgcrLimiter.run(async () => {
            if (isStale?.()) {
              throw Object.assign(new Error('PGCR fetch cancelled (stale)'), { status: 0 });
            }
            return this.pgcrApi.fetchPgcr(activityId, game, {
              archiveOnly: true,
              timeoutMs: 2500,
            });
          });
          this.archivePgcrWaveThrottledUntil = 0;
          const body = pgcrLiteToBungieShape(lite as any);
          return body ? { kind: 'hit', body } : { kind: 'miss' };
        } catch (err) {
          const status = httpStatusOf(err);
          if (status === 0 && isStale?.()) {
            return { kind: 'cooldown' };
          }
          if (status === 503 && (err as { error?: { timedOut?: boolean } })?.error?.timedOut === true) {
            // Archive lookup timed out (could not prove the PGCR is absent): retry once, then Bungie.
            if (attempt === 0) {
              continue;
            }
            return { kind: 'miss' };
          }
          if (isArchiveThrottleStatus(status)) {
            const delayMs = computeArchiveThrottleDelayMs(
              err,
              attempt,
              this.archivePgcrCooldownUntil - Date.now()
            );
            this.archivePgcrCooldownUntil = Math.max(this.archivePgcrCooldownUntil, Date.now() + delayMs);
            if (attempt < ARCHIVE_PGCR_MAX_RETRIES) {
              continue;
            }
            this.archivePgcrWaveThrottledUntil = Math.max(
              this.archivePgcrWaveThrottledUntil,
              Date.now() + ARCHIVE_PGCR_COOLDOWN_MS
            );
            return { kind: 'cooldown' };
          }
          console.warn(`[PGCR] archive miss/error for ${game} ${activityId}; falling back to Bungie`, err);
          return { kind: 'miss' };
        }
      }
      return { kind: 'cooldown' };
    })();

    this.archivePgcrInflight.set(inflightKey, probePromise);
    try {
      return await probePromise;
    } finally {
      this.archivePgcrInflight.delete(inflightKey);
    }
  }

  private fetchD2PgcrFromBungie(
    activityId: string,
    isStale?: () => boolean
  ): Observable<any> {
    return defer(() =>
      from(
        this.bungiePgcrLimiter.run(async () => {
          if (isStale?.()) {
            throw Object.assign(new Error('PGCR fetch cancelled (stale)'), { status: 0 });
          }
          const wait = this.bungiePgcrCooldownUntil - Date.now();
          if (wait > 0) {
            await new Promise<void>(r => setTimeout(r, wait));
          }
          if (isStale?.()) {
            throw Object.assign(new Error('PGCR fetch cancelled (stale)'), { status: 0 });
          }
          try {
            return await firstValueFrom(this.fetchD2PgcrFromBungieRaw(activityId));
          } catch (err) {
            if (isBungieThrottleError(err)) {
              this.bungiePgcrCooldownUntil = Date.now() + BUNGIE_PGCR_COOLDOWN_MS;
            }
            throw err;
          }
        })
      )
    );
  }

  private fetchD2PgcrFromBungieRaw(activityId: string): Observable<any> {
    const url = `https://stats.bungie.net/Platform/Destiny2/Stats/PostGameCarnageReport/${activityId}/`;
    const finalUrl = this.buildUrl(url);
    const headers = this.getHeaders();

    return this.http.get<BungieResponse<any>>(finalUrl, {
      headers,
      observe: 'response'
    }).pipe(
      map(response => {
        const body = response.body;
        if (!body) {
          throw new Error('Empty response body');
        }
        if (body.ErrorCode !== 1) {
          throw new Error(`Bungie API Error: ${body.ErrorStatus} - ${body.Message}`);
        }
        return body.Response;
      }),
      retry({
        count: 3,
        delay: (error, retryCount) => {
          const shouldRetry = error.status === 500 || error.status === 0 || error.status === 429;
          if (!shouldRetry) {
            return throwError(() => error);
          }
          const baseDelay = error.status === 429 ? 2000 : 1000;
          const delayMs = Math.pow(2, retryCount - 1) * baseDelay;
          return timer(delayMs);
        }
      }),
      catchError(error => {
        console.error(`Error fetching PGCR ${activityId}:`, error);
        throw error;
      })
    );
  }

  isD1Player(player: PlayerSearchResult): boolean {
    return isD1Player(player as any);
  }

  searchDestinyPlayerByBungieName(displayName: string, displayNameCode: number): Observable<BungieResponse<PlayerSearchResult[]>> {
    const url = `${this.D2_BASE_URL}/Destiny2/SearchDestinyPlayerByBungieName/-1/`;
    const finalUrl = this.buildUrl(url);
    const headers = this.getHeaders();
    const body = {
      displayName,
      displayNameCode: parseInt(displayNameCode.toString(), 10)
    };
    return this.http.post<BungieResponse<PlayerSearchResult[]>>(finalUrl, body, { headers }).pipe(
      map(response => {
        if (response.ErrorCode === 1) {
          // The response might be a single object or an array
          const responseData = response.Response;
          return {
            ...response,
            Response: Array.isArray(responseData) ? responseData : [responseData]
          };
        }
        return response;
      })
    );
  }

  getActivityCount(membershipType: number, membershipId: string, characterId: string): Observable<number> {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Account/${membershipId}/Character/${characterId}/Stats/Activities/?count=1`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<any>(
      finalUrl,
      { headers: this.getHeaders() }
    ).pipe(
      map(response => response.Response?.totalResults ?? 0),
      catchError(error => {
        console.error('Error fetching activity count:', error);
        return of(0);
      })
    );
  }

  /**
   * D1 Manifest: returns metadata (version, table paths). GET /Destiny/Manifest/
   */
  getD1Manifest(): Observable<any> {
    const url = `${this.D1_BASE_URL}/Destiny/Manifest/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      map((response: BungieResponse<any>) => {
        if (response.ErrorCode !== 1) {
          throw new Error(`Bungie D1 Manifest Error: ${response.ErrorStatus} - ${response.Message}`);
        }
        return response.Response;
      }),
      catchError(this.handleError)
    );
  }

  /**
   * D1 Manifest: returns a single definition. GET /Destiny/Manifest/{type}/{id}/
   * Use type e.g. "DestinyActivityDefinition" and id = activity hash (referenceId).
   */
  getD1SingleDefinition(type: string, id: string): Observable<any> {
    const url = `${this.D1_BASE_URL}/Destiny/Manifest/${encodeURIComponent(type)}/${encodeURIComponent(id)}/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      map((response: BungieResponse<any>) => {
        if (response.ErrorCode !== 1) {
          throw new Error(`Bungie D1 Definition Error: ${response.ErrorStatus} - ${response.Message}`);
        }
        return response.Response;
      }),
      catchError(this.handleError)
    );
  }

  /**
   * D1 PGCR: archive API first (short timeout, archive-only), then Bungie.
   * Always keyed with game=D1 (D1/D2 instance IDs collide).
   */
  getD1PGCR(
    activityId: string,
    opts?: { source?: PgcrSourceMode; isStale?: () => boolean }
  ): Observable<any> {
    if (opts?.source === 'live') {
      return this.fetchD1PgcrFromBungie(activityId, opts?.isStale);
    }
    return from(this.getPgcrPreferArchive(activityId, 'D1', opts?.isStale)).pipe(
      switchMap(probe => {
        if (probe.kind === 'hit') {
          return of(probe.body);
        }
        if (probe.kind === 'cooldown') {
          return throwError(() =>
            Object.assign(new Error('PGCR archive cooling down'), { status: 429 })
          );
        }
        return this.fetchD1PgcrFromBungie(activityId, opts?.isStale);
      })
    );
  }

  private fetchD1PgcrFromBungie(
    activityId: string,
    isStale?: () => boolean
  ): Observable<any> {
    return defer(() =>
      from(
        this.bungiePgcrLimiter.run(async () => {
          if (isStale?.()) {
            throw Object.assign(new Error('PGCR fetch cancelled (stale)'), { status: 0 });
          }
          const wait = this.bungiePgcrCooldownUntil - Date.now();
          if (wait > 0) {
            await new Promise<void>(r => setTimeout(r, wait));
          }
          if (isStale?.()) {
            throw Object.assign(new Error('PGCR fetch cancelled (stale)'), { status: 0 });
          }
          try {
            return await firstValueFrom(this.fetchD1PgcrFromBungieRaw(activityId));
          } catch (err) {
            if (isBungieThrottleError(err)) {
              this.bungiePgcrCooldownUntil = Date.now() + BUNGIE_PGCR_COOLDOWN_MS;
            }
            throw err;
          }
        })
      )
    );
  }

  private fetchD1PgcrFromBungieRaw(activityId: string): Observable<any> {
    const url = `${this.D1_BASE_URL}/Destiny/Stats/PostGameCarnageReport/${activityId}/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      map((response: BungieResponse<any>) => {
        if (response.ErrorCode !== 1) {
          throw new Error(`Bungie API Error: ${response.ErrorStatus} - ${response.Message}`);
        }
        return unwrapD1PgcrBody(response.Response);
      }),
      catchError(this.handleError)
    );
  }

  /**
   * Batch fetches multiple D2 PGCRs with concurrency control.
   * More efficient than multiple individual requests.
   */
  getD2PGCRBatch(activityIds: string[], concurrencyLimit: number = 3): Observable<any[]> {
    if (activityIds.length === 0) {
      return of([]);
    }

    // Process in chunks to avoid overwhelming the API
    const chunks = this.chunkArray(activityIds, concurrencyLimit);
    
    return from(chunks).pipe(
      mergeMap(chunk => {
        const chunkRequests = chunk.map(id => this.getPGCR(id, false));
        return forkJoin(chunkRequests);
      }, concurrencyLimit),
      reduce((acc, chunk) => acc.concat(chunk), [] as any[])
    );
  }

  /**
   * Batch fetches multiple D1 PGCRs with concurrency control.
   * More efficient than multiple individual requests.
   */
  getD1PGCRBatch(activityIds: string[], concurrencyLimit: number = 3): Observable<any[]> {
    if (activityIds.length === 0) {
      return of([]);
    }

    // Process in chunks to avoid overwhelming the API
    const chunks = this.chunkArray(activityIds, concurrencyLimit);
    
    return from(chunks).pipe(
      mergeMap(chunk => {
        const chunkRequests = chunk.map(id => this.getD1PGCR(id));
        return forkJoin(chunkRequests);
      }, concurrencyLimit),
      reduce((acc, chunk) => acc.concat(chunk), [] as any[])
    );
  }

  /**
   * Helper method to chunk arrays for concurrency control.
   */
  private chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
      chunks.push(array.slice(i, i + chunkSize));
    }
    return chunks;
  }

  /**
   * Fetches presentation node progressions (component 1005) for a player.
   * @param membershipType The membership type (1=Xbox, 2=PSN, 3=Steam, etc.)
   * @param membershipId The player's membership ID
   */
  getPresentationNodeProgressions(membershipType: number, membershipId: string): Observable<any> {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=1005`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, {
      headers: this.getHeaders()
    }).pipe(
      catchError(error => {
        console.error('Error fetching presentation node progressions:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Performs a prefix search against Bungie.net users using the stable endpoint.
   * Route: POST /User/Search/GlobalName/0/
   * Body: { displayNamePrefix: "<partialName>" }
   * Bungie returns an object with Response.searchResults (up to 25 entries).
   */
  searchUsersPrefix(term: string): Observable<BungieResponse<any>> {
    const url = `${this.D2_BASE_URL}/User/Search/GlobalName/0/`;
    const finalUrl = this.buildUrl(url);
    const body = { displayNamePrefix: term };
    const headers = this.getHeaders();
    return this.http.post<BungieResponse<any>>(finalUrl, body, { headers }).pipe(
      catchError(err => {
        console.error('[BungieApi] Error in searchUsersPrefix:', err);
        return throwError(() => err);
      })
    );
  }

  /**
   * Fetches all Destiny memberships (D1 + D2, all platforms) tied to a Bungie.net user ID.
   * The endpoint returns cross-save data and legacy accounts in one payload.
   * API doc: GET /User/GetMembershipsById/{bungieNetUserId}/254/
   */
  getMembershipData(bungieNetUserId: string | number): Observable<BungieResponse<any>> {
    const url = `${this.D2_BASE_URL}/User/GetMembershipsById/${bungieNetUserId}/254/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(err => {
        console.error('[BungieApi] Error in getMembershipData:', err);
        return throwError(() => err);
      })
    );
  }

  // Fetch both ProfileRecords (900) and CharacterRecords (1000) in a single request – used for titles & triumphs
  getPlayerRecords(membershipType: number, membershipId: string) {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=900,1000`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching player records (900/1000):', error);
        return throwError(() => error);
      })
    );
  }

  private handleError(error: HttpErrorResponse) {
    console.error('Bungie API Error:', error);
    let errorMessage = 'An error occurred';
    
    if (error.error instanceof ErrorEvent) {
      // Client-side error
      errorMessage = error.error.message;
    } else {
      // Server-side error
      errorMessage = `Error Code: ${error.status}\nMessage: ${error.message}`;
    }
    
    return throwError(() => new Error(errorMessage));
  }

  /**
   * Searches both D1 and D2 APIs for the given search term.
   *
   * IMPORTANT: Bungie Names (e.g. "Player#1234") are **only** valid for D2.
   * Destiny 1 gamertags do **not** contain the #code suffix.
   * If a Bungie Name is supplied we strip the suffix when calling the D1 API
   * so Destiny 1 accounts can still be found.
   */
  searchAllGames(searchTerm: string): Observable<[any, PlayerSearchResult[], PlayerSearchResult[]]> {
    // ---------------------
    // Destiny 2 Search
    // ---------------------
    // Choose the correct endpoint depending on whether a Bungie Name code is present
    // Try searchUsersPrefix first (as in 484354a), fall back to searchD2Player if it fails
    const d2$ = searchTerm.includes('#')
      ? this.searchD2Player(searchTerm).pipe(catchError((error) => {
          console.error('D2 search error:', error);
          return of(null);
        }))
      : this.searchUsersPrefix(searchTerm).pipe(
          catchError((error) => {
            console.error('D2 prefix search error, falling back to SearchDestinyPlayer:', error);
            // Fallback to SearchDestinyPlayer if searchUsersPrefix fails
            return this.searchD2Player(searchTerm).pipe(catchError((fallbackError) => {
              console.error('D2 fallback search error:', fallbackError);
              return of(null);
            }));
          })
        );

    // ---------------------
    // Destiny 1 Search
    // ---------------------
    // Strip the #code suffix because D1 gamertags don't include it
    const d1SearchTerm = searchTerm.includes('#') ? searchTerm.split('#')[0] : searchTerm;

    // Destiny 1 searches for Xbox (1) and PlayStation (2)
    const d1Xbox$ = this.searchD1Player(d1SearchTerm, 1).pipe(catchError((error) => {
      console.error('D1 Xbox search error:', error);
      return of([]);
    }));
    const d1Psn$  = this.searchD1Player(d1SearchTerm, 2).pipe(catchError((error) => {
      console.error('D1 PSN search error:', error);
      return of([]);
    }));

    // Run them concurrently
    return forkJoin([d2$, d1Xbox$, d1Psn$]);
  }

  /**
   * Get D2 characters for a player
   */
  getCharacters(membershipType: number, membershipId: string): Observable<BungieResponse<any>> {
    const url = `${this.D2_BASE_URL}/Destiny2/${membershipType}/Profile/${membershipId}/?components=200`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D2 characters:', error);
        return throwError(() => error);
      })
    );
  }

  /**
   * Get D1 characters for a player
   */
  getD1Characters(membershipType: number, membershipId: string): Observable<BungieResponse<any>> {
    const url = `${this.D1_BASE_URL}/Destiny/${membershipType}/Account/${membershipId}/Summary/`;
    const finalUrl = this.buildUrl(url);
    return this.http.get<BungieResponse<any>>(finalUrl, { headers: this.getHeaders() }).pipe(
      catchError(error => {
        console.error('Error fetching D1 characters:', error);
        return throwError(() => error);
      })
    );
  }
} 