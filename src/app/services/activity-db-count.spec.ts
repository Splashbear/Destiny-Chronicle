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
    (db as unknown as { readAccountRowsUnfiltered: typeof db.readAccountRows }).readAccountRowsUnfiltered =
      db.readAccountRows;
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

  it('sets totalTimeAtLeast in getAccountSummary when any activity hits the 32,767 s cap', async () => {
    const row = (instanceId: string, seconds: number): StoredActivity =>
      ({
        membershipId: '1',
        characterId: 'c1',
        game: 'D2',
        instanceId,
        period: '2023-06-19T22:50:33Z',
        activityDetails: { instanceId, referenceId: 1, mode: 82 },
        values: { timePlayedSeconds: { basic: { value: seconds } } },
      }) as unknown as StoredActivity;

    const db = makeStub({
      '1|D2': [row('1', 32767), row('2', 1200)],
      '2|D2': [row('3', 32766), row('4', 1200)],
    });
    (db as unknown as { manifest: unknown }).manifest = { getActivityType: () => 'dungeon' };

    const capped = await db.getAccountSummary('1', 'D2');
    expect(capped.totalTime).toBe(33967);
    expect(capped.totalTimeAtLeast).toBeTrue();

    const uncapped = await db.getAccountSummary('2', 'D2');
    expect(uncapped.totalTime).toBe(33966);
    expect(uncapped.totalTimeAtLeast).toBeFalse();
  });
});
