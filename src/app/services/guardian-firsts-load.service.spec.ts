import { of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { GuardianFirstsLoadService } from './guardian-firsts-load.service';

describe('GuardianFirstsLoadService server fallback', () => {
  const original = environment.enableServerFirsts;
  const realTimeout = globalThis.setTimeout;
  beforeEach(() => {
    (environment as any).enableServerFirsts = true;
    (globalThis as any).setTimeout = (fn: any) => realTimeout(fn, 0);
  });
  afterEach(() => {
    (environment as any).enableServerFirsts = original;
    (globalThis as any).setTimeout = realTimeout;
  });

  const client = { game: 'D2', type: 'raid', name: 'Last Wish', referenceId: '10', completed: 1, completionDate: '2020-01-01' };
  const server = { ...client, completionDate: '2021-02-02' };

  async function run(httpGet: () => any) {
    let calls = 0;
    const api: any = Object.create(ArchiveApiService.prototype);
    Object.defineProperties(api, {
      enabled: { value: true },
      http: { value: { get: () => { calls++; return httpGet(); } } },
      headers: { value: () => ({}) },
      url: { value: (p: string) => p },
    });
    const db: any = {
      getFirstCompletions: async () => ({ firstCompletions: [ { ...client } ] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    };
    let shown: any[] = [];
    let loading = true;
    const host: any = new Proxy({
      isD1Player: () => false,
      getPlayerKey: () => 'D2:2:m1',
      getCharacterIdsForPlayer: () => ['c1'],
      getGuardianFirstsForPlayer: () => undefined,
      getGuardianFirstsMapValues: () => [shown],
      setGuardianFirstsForPlayer: (_k: string, rows: any[]) => { shown = rows; },
      setLoadingGuardianFirsts: (v: boolean) => { loading = v; },
      deriveFirstEverFromLoadedFirsts: () => undefined,
      computeFirstEverActivityForPlayer: async () => undefined,
    }, {
      get(target: any, key: string) { return key in target ? target[key] : () => undefined; },
    });
    const service = new GuardianFirstsLoadService(db, api);
    await service.loadGuardianFirsts(host, { membershipId: 'm1', membershipType: 2 } as any);
    return { dates: shown.map(x => x.completionDate), loading, calls };
  }

  it('uses a complete server summary', async () => {
    const r = await run(() => of({ status: 200, body: { summary: { firstCompletions: [server] } } }));
    expect(r.dates).toEqual(['2021-02-02']);
    expect(r.loading).toBe(false);
  });

  for (const status of [503, 404, 429]) {
    it('falls back to the client result on HTTP ' + status, async () => {
      const r = await run(() => throwError(() => new HttpErrorResponse({ status })));
      expect(r.dates).toEqual(['2020-01-01']);
      expect(r.loading).toBe(false);
    });
  }

  it('falls back to the client result on a timeout error', async () => {
    const r = await run(() => throwError(() => ({ name: 'TimeoutError' })));
    expect(r.dates).toEqual(['2020-01-01']);
    expect(r.loading).toBe(false);
  });

  it('falls back to the client result when the server stays building', async () => {
    const r = await run(() => of({ status: 202, body: { retryAfterMs: 1000 } }));
    expect(r.dates).toEqual(['2020-01-01']);
    expect(r.calls).toBe(12);
    expect(r.loading).toBe(false);
  });

  it('ignores an incomplete server summary', async () => {
    const r = await run(() => of({ status: 200, body: { summary: { firstCompletions: [server], fill: { incomplete: true } } } }));
    expect(r.dates).toEqual(['2020-01-01']);
    expect(r.loading).toBe(false);
  });
});