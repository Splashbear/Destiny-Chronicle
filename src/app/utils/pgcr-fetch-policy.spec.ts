import { isPostWatermarkInstance } from './activities-fireteam-line';
import {
  ARCHIVE_PGCR_BASE_BACKOFF_MS,
  ARCHIVE_PGCR_COOLDOWN_MS,
  ARCHIVE_PGCR_MAX_BACKOFF_MS,
  ARCHIVE_PGCR_MAX_PARALLEL,
  computeArchiveThrottleDelayMs,
  httpStatusOf,
  isArchiveThrottleStatus,
  isBungieThrottleError,
  isPgcrCooldownError,
  parseRetryAfterMs,
  pgcrSourceForFireteamFill,
  sortInstanceIdsNewestFirst,
} from './pgcr-fetch-policy';

describe('pgcr-fetch-policy', () => {
  it('reads HTTP status from error-shaped objects', () => {
    expect(httpStatusOf({ status: 429 })).toBe(429);
    expect(httpStatusOf(new Error('nope'))).toBeUndefined();
  });

  it('treats archive 429/503 as throttle', () => {
    expect(isArchiveThrottleStatus(429)).toBe(true);
    expect(isArchiveThrottleStatus(503)).toBe(true);
    expect(isArchiveThrottleStatus(404)).toBe(false);
    expect(ARCHIVE_PGCR_COOLDOWN_MS).toBeGreaterThan(0);
  });

  it('detects Bungie throttle messages', () => {
    expect(isBungieThrottleError({ status: 429 })).toBe(true);
    expect(isBungieThrottleError(new Error('ThrottleExceeded'))).toBe(true);
    expect(isBungieThrottleError(new Error('not found'))).toBe(false);
  });

  it('treats cool-down errors as retryable, not permanent misses', () => {
    expect(isPgcrCooldownError(Object.assign(new Error('PGCR archive cooling down'), { status: 429 }))).toBe(
      true
    );
    expect(isPgcrCooldownError(new Error('not found'))).toBe(false);
  });

  it('sorts instance ids newest-first by period', () => {
    const periods = new Map([
      ['1', '2020-01-01T00:00:00Z'],
      ['2', '2024-06-01T00:00:00Z'],
      ['3', '2022-01-01T00:00:00Z'],
    ]);
    expect(sortInstanceIdsNewestFirst(['1', '2', '3'], periods)).toEqual(['2', '3', '1']);
  });

  it('keeps archive-first for below-watermark fireteam fills (roster API miss path)', () => {
    expect(
      pgcrSourceForFireteamFill('100', '15999999999', isPostWatermarkInstance)
    ).toBe('auto');
    expect(
      pgcrSourceForFireteamFill('16000000000', '15999999999', isPostWatermarkInstance)
    ).toBe('live');
  });

  it('parses Retry-After headers in seconds or HTTP-date and clamps to max backoff', () => {
    const now = Date.parse('2026-12-18T00:00:00.000Z');
    expect(parseRetryAfterMs({ headers: { get: () => '2' } }, now)).toBe(2000);
    expect(parseRetryAfterMs({ headers: { 'retry-after': '120' } }, now)).toBe(ARCHIVE_PGCR_MAX_BACKOFF_MS);
    expect(parseRetryAfterMs({ headers: { 'Retry-After': 'Fri, 18 Dec 2026 00:00:02 GMT' } }, now)).toBe(2000);
    expect(parseRetryAfterMs({ headers: { 'Retry-After': 'Fri, 17 Dec 2026 23:59:59 GMT' } }, now)).toBe(0);
    expect(parseRetryAfterMs({ status: 429 }, now)).toBeNull();
  });

  it('computes bounded exponential backoff when Retry-After is absent and respects cooldown', () => {
    expect(ARCHIVE_PGCR_MAX_PARALLEL).toBeLessThanOrEqual(3);
    expect(computeArchiveThrottleDelayMs({ status: 429 }, 0, 0)).toBe(ARCHIVE_PGCR_BASE_BACKOFF_MS);
    expect(computeArchiveThrottleDelayMs({ status: 429 }, 1, 0)).toBe(ARCHIVE_PGCR_BASE_BACKOFF_MS * 2);
    expect(computeArchiveThrottleDelayMs({ status: 429 }, 10, 0)).toBe(ARCHIVE_PGCR_MAX_BACKOFF_MS);
    expect(computeArchiveThrottleDelayMs({ headers: { get: () => '1' } }, 0, 2500)).toBe(2500);
    expect(computeArchiveThrottleDelayMs({ headers: { get: () => '2' } }, 0, 500)).toBe(2000);
  });
});
