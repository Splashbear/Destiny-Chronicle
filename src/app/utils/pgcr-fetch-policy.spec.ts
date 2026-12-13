import { isPostWatermarkInstance } from './activities-fireteam-line';
import {
  ARCHIVE_PGCR_COOLDOWN_MS,
  httpStatusOf,
  isArchiveThrottleStatus,
  isBungieThrottleError,
  isPgcrCooldownError,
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
});
