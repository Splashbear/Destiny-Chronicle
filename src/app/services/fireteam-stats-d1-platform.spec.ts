import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { ArchiveApiService } from '../core/data/archive-api.service';
import { d1PlayedWithAccounts } from '../utils/played-with-accounts';
import { FireteamStatsService } from './fireteam-stats.service';

describe('D1 Played With platform requests', () => {
  it('sends the selected D1 platform and reads only that platform summary', async () => {
    const mid = '1001';
    const bodies: Array<Record<string, unknown>> = [];
    const summaries: Record<number, string> = { 2: 'PlayStation partner' };
    const http = {
      post: (_url: string, body: Record<string, unknown>) => {
        bodies.push(body);
        const types = body['membershipTypes'] as Record<string, number> | undefined;
        const type = types?.[mid];
        const name = type != null ? summaries[type] : undefined;
        if (!name) {
          return of({
            pending: false, available: true, partners: [],
            accounts: [{ id: mid, status: 'error', error: 'D1 Played With could not be built. Try again.' }],
          });
        }
        return of({
          pending: false, available: true,
          partners: [{ membershipId: '2002', displayName: name, activitiesTogether: 1, timeTogetherSeconds: 60 }],
          accounts: [{ id: mid, membershipType: type, status: 'ready' }],
        });
      },
    };
    const api = new ArchiveApiService(http as unknown as HttpClient);
    Object.defineProperty(api, 'enabled', { value: true });
    const svc = Object.assign(Object.create(FireteamStatsService.prototype), { pgcrApi: api }) as FireteamStatsService;

    const [xbox] = d1PlayedWithAccounts([
      { membershipId: mid, membershipType: 1, game: 'D1', displayName: 'Player', platform: 'Xbox' },
    ]);
    expect(xbox.membershipType).toBe(1);

    const type1 = await svc.createSession([mid], undefined, {
      game: 'D1', membershipTypes: { [xbox.id]: xbox.membershipType! },
    });
    expect(bodies[0]['membershipTypes']).toEqual({ [mid]: 1 });
    expect(type1.d1Error).toBeTrue();
    expect(type1.getPartners()).toEqual([]);

    const type2 = await svc.createSession([mid], undefined, { game: 'D1', membershipTypes: { [mid]: 2 } });
    expect(bodies[1]['membershipTypes']).toEqual({ [mid]: 2 });
    expect(type2.getPartners().map(p => p.displayName)).toEqual(['PlayStation partner']);

    await api.fetchPlayedWithStats([mid], { membershipTypes: { [mid]: 1 } });
    expect(bodies[2]['membershipTypes']).toBeUndefined();
  });
});
