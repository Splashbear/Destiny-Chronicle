import { environment } from '../../environments/environment';
import { FireteamStatsService } from './fireteam-stats.service';

describe('FireteamStatsService.createSession Played With API fallback', () => {
  const prevPw = environment.enablePlayedWith;

  afterEach(() => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = prevPw;
  });

  function makeSvc(fetchPlayedWithStats: jasmine.Spy) {
    const activityDb = {
      getActivityIdentityForMembership: async (_id: string, _game: 'D1' | 'D2') =>
        Array.from({ length: 3 }, (_, i) => ({
          instanceId: String(100 + i),
          period: '2024-01-01T00:00:00Z',
          game: 'D2' as const,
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

  it('treats stats null as unreachable pending when enablePlayedWith is on', async () => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = true;
    const fetchPlayedWithStats = jasmine
      .createSpy('fetchPlayedWithStats')
      .and.resolveTo(null);
    const svc = makeSvc(fetchPlayedWithStats);
    const session = await svc.createSession(['111']);
    expect(fetchPlayedWithStats).toHaveBeenCalled();
    expect(session.fromApi).toBe(true);
    expect(session.pendingBuild).toBe(true);
    expect(session.statsUnreachable).toBe(true);
    expect(session.pendingStatus).toBe('pending');
    expect(session.coverage.pgcrCached).toBe(0);
  });

  it('fails fast as unreachable when Played With is on but archive API is disabled', async () => {
    (environment as { enablePlayedWith: boolean }).enablePlayedWith = true;
    const fetchPlayedWithStats = jasmine.createSpy('fetchPlayedWithStats');
    const activityDb = {
      getActivityIdentityForMembership: async (_id: string, _game: 'D1' | 'D2') => [],
    };
    const pgcrCache = { getBatch: async () => new Map() };
    const svc = new FireteamStatsService(activityDb as any, pgcrCache as any, {
      enabled: false,
      fetchPlayedWithStats,
    } as any);
    const session = await svc.createSession(['111']);
    expect(fetchPlayedWithStats).not.toHaveBeenCalled();
    expect(session.statsUnreachable).toBe(true);
    expect(session.pendingBuild).toBe(true);
    expect(session.pendingStatus).toBe('unavailable');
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
