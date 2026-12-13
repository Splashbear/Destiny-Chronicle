import { environment } from '../../environments/environment';
import { FireteamStatsService } from './fireteam-stats.service';

describe('FireteamStatsService.createSession Played With API fallback', () => {
  const prevPw = environment.enablePlayedWith;

  afterEach(() => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = prevPw;
  });

  function makeSvc(fetchPlayedWithStats: jasmine.Spy) {
    const activityDb = {
      getActivityIdentityForMembership: async () =>
        Array.from({ length: 3 }, (_, i) => ({
          instanceId: String(100 + i),
          period: '2024-01-01T00:00:00Z',
          game: 'D2',
        })),
    };
    const pgcrCache = {
      getBatch: async () => new Map(),
      getMissingPGCRs: async (ids: string[]) => ids,
    };
    const pgcrApi = {
      enabled: true,
      fetchPlayedWithStats,
    };
    return new FireteamStatsService(activityDb as any, pgcrCache as any, pgcrApi as any);
  }

  it('treats stats null as pending when enablePlayedWith is on (no local PGCR crawl)', async () => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = true;
    const fetchPlayedWithStats = jasmine
      .createSpy('fetchPlayedWithStats')
      .and.resolveTo(null);
    const svc = makeSvc(fetchPlayedWithStats);
    const session = await svc.createSession(['111']);
    expect(fetchPlayedWithStats).toHaveBeenCalled();
    expect(session.fromApi).toBe(true);
    expect(session.pendingBuild).toBe(true);
    expect(session.pendingStatus).toBe('pending');
    expect(session.coverage.pgcrCached).toBe(0);
  });

  it('falls through to local cache scan when Played With feature is off', async () => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = false;
    const fetchPlayedWithStats = jasmine
      .createSpy('fetchPlayedWithStats')
      .and.resolveTo(null);
    const svc = makeSvc(fetchPlayedWithStats);
    const session = await svc.createSession(['111']);
    expect(session.fromApi).toBe(false);
    expect(session.pendingBuild).toBe(false);
  });
});
