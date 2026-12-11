import { FireteamStatsService } from './fireteam-stats.service';

describe('FireteamStatsService D1/D2 partner isolation', () => {
  it('D1 session with the same membership id does not overwrite the D2 partner bag', async () => {
    const mid = '4611686018429785995';
    const d2Partners = [
      {
        membershipId: '99',
        displayName: 'D2Pal',
        activitiesTogether: 5,
        timeTogetherSeconds: 500,
      },
    ];
    const api = {
      enabled: true,
      fetchPlayedWithStats: jasmine.createSpy('fetchPlayedWithStats').and.callFake(
        async (_ids: string[], opts: { game?: string }) => {
          if (opts?.game === 'D1') {
            return {
              pending: false,
              available: true,
              partners: [
                {
                  membershipId: '88',
                  displayName: 'D1Pal',
                  activitiesTogether: 2,
                  timeTogetherSeconds: 200,
                },
              ],
              accounts: [],
              coverage: null,
            };
          }
          return {
            pending: false,
            partners: d2Partners,
            accounts: [],
            coverage: null,
          };
        }
      ),
    };
    const svc = new FireteamStatsService(
      { getActivityIdentityForMembership: async () => [] } as any,
      { getBatch: async () => new Map() } as any,
      api as any
    );

    await svc.createSession([mid], undefined, { game: 'D2' });
    expect(svc.getStoryPartners(`D2|1|${mid}`, [mid]).map(p => p.membershipId)).toEqual(['99']);

    await svc.createSession([mid], undefined, { game: 'D1' });
    // D2 bag and Tyra sources unchanged after a D1 session with the same membership id.
    expect(svc.getStoryPartners(`D2|1|${mid}`, [mid]).map(p => p.membershipId)).toEqual(['99']);
    expect(svc.getLastKnownPartners().map(p => p.membershipId)).toEqual(['99']);
  });
});
