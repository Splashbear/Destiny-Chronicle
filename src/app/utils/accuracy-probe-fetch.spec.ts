import { describeAccuracyProbeError, fetchAccuracyCutoffPgcr } from './accuracy-probe-fetch';

describe('accuracy probe PGCR fetch', () => {
  it('retries transient errors and returns the D2 report', async () => {
    const delays: number[] = [];
    let calls = 0;
    const report = { entries: [{ membershipId: '1' }] };
    const result = await fetchAccuracyCutoffPgcr(async (id, game) => {
      calls++;
      expect(id).toBe('123');
      expect(game).toBe('D2');
      if (calls === 1) throw { status: 503 };
      if (calls === 2) throw { status: 429 };
      if (calls === 3) throw { status: 0 };
      return report;
    }, '123', { sleep: async ms => { delays.push(ms); } });
    expect(result).toBe(report);
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it('does not retry permanent errors and describes the failure', async () => {
    let calls = 0;
    let message = '';
    try {
      await fetchAccuracyCutoffPgcr(async () => {
        calls++;
        throw { status: 403, statusText: 'Forbidden' };
      }, '123', { sleep: async () => undefined });
    } catch (e) {
      message = describeAccuracyProbeError(e);
    }
    expect(calls).toBe(1);
    expect(message).toContain('HTTP 403 Forbidden');
  });

  it('returns a missing report without inventing data', async () => {
    const result = await fetchAccuracyCutoffPgcr(async () => null, '123');
    expect(result).toBeNull();
  });
});
