import {
  ARCHIVE_PGCR_COOLDOWN_MS,
  httpStatusOf,
  isArchiveThrottleStatus,
  isBungieThrottleError,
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
});
