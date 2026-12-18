/**
 * Shared policy for browser PGCR fetches: archive probe vs live Bungie,
 * and cool-downs that stop archive 429s from fanning out into Bungie storms.
 */

export const ARCHIVE_PGCR_COOLDOWN_MS = 5000;
export const ARCHIVE_PGCR_MAX_PARALLEL = 3;
export const ARCHIVE_PGCR_MAX_RETRIES = 2;
export const ARCHIVE_PGCR_BASE_BACKOFF_MS = 500;
export const ARCHIVE_PGCR_MAX_BACKOFF_MS = 3000;
export const BUNGIE_PGCR_COOLDOWN_MS = 3000;
export const BUNGIE_PGCR_MAX_PARALLEL = 3;

/** Cap Tyra post-archive live fills per panel open so they cannot starve Played With. */
export const TYRA_POST_ARCHIVE_BUNGIE_CAP = 40;

export type PgcrSourceMode = 'auto' | 'live';

export type ArchivePgcrProbe =
  | { kind: 'hit'; body: Record<string, unknown> }
  | { kind: 'miss' }
  | { kind: 'cooldown' };

export function httpStatusOf(err: unknown): number | undefined {
  const status = (err as { status?: number })?.status;
  return typeof status === 'number' ? status : undefined;
}

export function isArchiveThrottleStatus(status: number | undefined): boolean {
  return status === 429 || status === 503;
}

/**
 * Parse a `Retry-After` header (seconds or HTTP-date) from an HttpErrorResponse
 * or plain error object, clamped to `[0, ARCHIVE_PGCR_MAX_BACKOFF_MS]`.
 */
export function parseRetryAfterMs(err: unknown, nowMs: number = Date.now()): number | null {
  const headers = (err as { headers?: unknown })?.headers;
  let raw: string | null = null;
  if (headers && typeof (headers as { get?: unknown }).get === 'function') {
    raw = (headers as { get: (name: string) => string | null }).get('Retry-After');
  } else if (headers && typeof headers === 'object') {
    const rec = headers as Record<string, unknown>;
    const key = Object.keys(rec).find(k => k.toLowerCase() === 'retry-after');
    if (key && rec[key] != null) raw = String(rec[key]);
  }
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const ms = Math.ceil(Number(trimmed) * 1000);
    return Math.min(Math.max(0, ms), ARCHIVE_PGCR_MAX_BACKOFF_MS);
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return Math.min(Math.max(0, parsed - nowMs), ARCHIVE_PGCR_MAX_BACKOFF_MS);
  }
  return null;
}

/**
 * Bounded wait before retrying a throttled archive PGCR request.
 * Honors `Retry-After` when present, otherwise exponential backoff from
 * `ARCHIVE_PGCR_BASE_BACKOFF_MS`, and respects any active shared cooldown.
 */
export function computeArchiveThrottleDelayMs(
  err: unknown,
  attempt: number,
  cooldownRemainingMs: number = 0,
  nowMs: number = Date.now()
): number {
  const retryAfter = parseRetryAfterMs(err, nowMs);
  const exp = Math.min(
    ARCHIVE_PGCR_BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt)),
    ARCHIVE_PGCR_MAX_BACKOFF_MS
  );
  const base = retryAfter != null ? retryAfter : exp;
  return Math.min(Math.max(base, cooldownRemainingMs, 0), ARCHIVE_PGCR_MAX_BACKOFF_MS);
}

export function isBungieThrottleError(err: unknown): boolean {
  const status = httpStatusOf(err);
  if (status === 429) return true;
  const message = String((err as Error)?.message ?? err ?? '');
  return /429|throttle|rate limit/i.test(message);
}

/** Archive cool-down / throttle — callers must not cache these as permanent unknown. */
export function isPgcrCooldownError(err: unknown): boolean {
  const status = httpStatusOf(err);
  if (status === 429 || status === 503) return true;
  const message = String((err as Error)?.message ?? err ?? '');
  return /cooling down|throttle|rate limit|429/i.test(message);
}

/**
 * Activities fireteam live fill: skip archive probe only for post-watermark ids.
 * When the roster API failed, below-watermark games must stay archive-first.
 */
export function pgcrSourceForFireteamFill(
  instanceId: string,
  archiveMaxInstanceId: string | null | undefined,
  isPostWatermark: (
    id: string,
    max: string | null | undefined
  ) => boolean
): PgcrSourceMode {
  return isPostWatermark(instanceId, archiveMaxInstanceId) ? 'live' : 'auto';
}

/** Sort instance ids by period descending (newest first) for capped live fills. */
export function sortInstanceIdsNewestFirst(
  ids: string[],
  periodByIid: Map<string, string>
): string[] {
  return [...ids].sort((a, b) => {
    const pa = periodByIid.get(a) || '';
    const pb = periodByIid.get(b) || '';
    if (pa !== pb) return pb.localeCompare(pa);
    // Tie-break: higher instance id ≈ newer.
    try {
      const d = BigInt(b) - BigInt(a);
      return d > 0n ? 1 : d < 0n ? -1 : 0;
    } catch {
      return b.localeCompare(a);
    }
  });
}
