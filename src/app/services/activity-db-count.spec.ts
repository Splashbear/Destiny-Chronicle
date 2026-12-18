import '@angular/compiler';
import { ActivityDbService, StoredActivity } from './activity-db.service';

describe('ActivityDbService.countActivitiesForMembershipAndGame', () => {
  function makeStub(rowsByKey: Record<string, StoredActivity[]>): ActivityDbService {
    const db = Object.create(ActivityDbService.prototype) as unknown as {
      initPromise: Promise<void>;
      readAccountRows: (membershipId: string, game: 'D1' | 'D2') => Promise<StoredActivity[]>;
    };
    db.initPromise = Promise.resolve();
    db.readAccountRows = async (membershipId: string, game: 'D1' | 'D2') =>
      rowsByKey[`${membershipId}|${game}`] || [];
    return db as unknown as ActivityDbService;
  }

  it('counts unique instanceIds across same-character and cross-character duplicates and isolates D1/D2', async () => {
    const row = (instanceId: string, characterId: string, game: 'D1' | 'D2'): StoredActivity =>
      ({
        membershipId: '4611686018429785995',
        characterId,
        game,
        instanceId,
        period: '2016-01-01T00:00:00Z',
        activityDetails: { instanceId, referenceId: 1, mode: 4 },
      }) as unknown as StoredActivity;

    const db = makeStub({
      '4611686018429785995|D1': [
        row('10', 'c1', 'D1'),
        row('10', 'c1', 'D1'), // same-character duplicate
        row('20', 'c1', 'D1'),
        row('20', 'c2', 'D1'), // cross-character duplicate
        row('30', 'c3', 'D1'),
      ],
      '4611686018429785995|D2': [
        row('10', 'c4', 'D2'), // same instanceId as D1, must be counted separately
        row('10', 'c4', 'D2'),
      ],
    });

    expect(await db.countActivitiesForMembershipAndGame('4611686018429785995', 'D1')).toBe(3);
    expect(await db.countActivitiesForMembershipAndGame('4611686018429785995', 'D2')).toBe(1);
    expect(await db.countActivitiesForMembershipAndGame('', 'D1')).toBe(0);
  });
});
