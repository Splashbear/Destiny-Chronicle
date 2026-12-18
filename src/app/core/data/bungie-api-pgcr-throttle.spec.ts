import '@angular/compiler';
import { firstValueFrom } from 'rxjs';
import { BungieApiService } from './bungie-api.service';
import { ARCHIVE_PGCR_MAX_PARALLEL } from '../../utils/pgcr-fetch-policy';

function makeLitePgcr(instanceId: string) {
  return {
    game: 'D2' as const,
    activityDetails: {
      instanceId,
      period: '2024-01-01T00:00:00Z',
      mode: 4,
      referenceId: 2122313384,
    },
    entries: [],
  };
}

function makeService(pgcrApi: Record<string, unknown>) {
  const http = { get: jasmine.createSpy('get'), post: jasmine.createSpy('post') };
  const locale = { culture: 'en' };
  return new BungieApiService(http as any, locale as any, { enabled: true, ...pgcrApi } as any);
}

describe('BungieApiService archive PGCR pacing and 429 retry', () => {
  it('retries archive 429 honoring Retry-After and succeeds without throwing', async () => {
    let calls = 0;
    const svc = makeService({
      fetchPgcr: async (id: string) => {
        calls += 1;
        if (calls === 1) {
          throw { status: 429, headers: { get: (k: string) => (k === 'Retry-After' ? '0' : null) } };
        }
        return makeLitePgcr(id);
      },
    });

    const pgcr = await firstValueFrom(svc.getPGCR('12345', false));
    expect(calls).toBe(2);
    expect(pgcr).toBeTruthy();
  });

  it('deduplicates concurrent in-flight archive probes for the same instanceId', async () => {
    let calls = 0;
    const svc = makeService({
      fetchPgcr: async (id: string) => {
        calls += 1;
        await new Promise(r => setTimeout(r, 15));
        return makeLitePgcr(id);
      },
    });

    const [a, b, c] = await Promise.all([
      firstValueFrom(svc.getPGCR('999', false)),
      firstValueFrom(svc.getPGCR('999', false)),
      firstValueFrom(svc.getPGCR('999', false)),
    ]);
    expect(calls).toBe(1);
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(c).toBeTruthy();
  });

  it('limits concurrent archive PGCR fetches to ARCHIVE_PGCR_MAX_PARALLEL', async () => {
    let inflight = 0;
    let peak = 0;
    const svc = makeService({
      fetchPgcr: async (id: string) => {
        inflight += 1;
        peak = Math.max(peak, inflight);
        await new Promise(r => setTimeout(r, 15));
        inflight -= 1;
        return makeLitePgcr(id);
      },
    });

    await Promise.all(['1', '2', '3', '4', '5', '6'].map(id => firstValueFrom(svc.getPGCR(id, false))));
    expect(peak).toBeLessThanOrEqual(ARCHIVE_PGCR_MAX_PARALLEL);
  });

  it('fails fast on subsequent calls during cooldown after retries exhaust on 429', async () => {
    let calls = 0;
    const svc = makeService({
      fetchPgcr: async () => {
        calls += 1;
        throw { status: 429, headers: { get: () => '0' } };
      },
    });

    await expectAsync(firstValueFrom(svc.getPGCR('100', false))).toBeRejectedWithError(/cooling down/i);
    const afterFirst = calls;
    expect(afterFirst).toBe(3); // 1 initial + 2 retries
    await expectAsync(firstValueFrom(svc.getPGCR('101', false))).toBeRejectedWithError(/cooling down/i);
    expect(calls).toBe(afterFirst);
  });
});
