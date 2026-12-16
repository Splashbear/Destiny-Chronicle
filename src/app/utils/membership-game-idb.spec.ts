import {
  activityMatchesMembershipGame,
  filterActivitiesForMembershipGame,
} from './membership-game-idb';

describe('membership-game IDB isolation', () => {
  const shared = '4611686018465122437'; // Splashbear PSN — same mid for D1 + D2

  it('same membershipId with D1 and D2 rows — each read returns only its game', () => {
    const rows = [
      { membershipId: shared, game: 'D1' as const, instanceId: 'd1-a' },
      { membershipId: shared, game: 'D1' as const, instanceId: 'd1-b' },
      { membershipId: shared, game: 'D2' as const, instanceId: 'd2-a' },
      { membershipId: shared, game: 'D2' as const, instanceId: 'd2-b' },
      { membershipId: 'other', game: 'D2' as const, instanceId: 'x' },
    ];

    const d1 = filterActivitiesForMembershipGame(rows, shared, 'D1');
    const d2 = filterActivitiesForMembershipGame(rows, shared, 'D2');

    expect(d1.map(r => r.instanceId)).toEqual(['d1-a', 'd1-b']);
    expect(d2.map(r => r.instanceId)).toEqual(['d2-a', 'd2-b']);
    expect(d1.every(r => r.game === 'D1')).toBe(true);
    expect(d2.every(r => r.game === 'D2')).toBe(true);
  });

  it('untagged legacy rows match D1 only', () => {
    expect(activityMatchesMembershipGame({ game: undefined }, 'D1')).toBe(true);
    expect(activityMatchesMembershipGame({ game: null }, 'D1')).toBe(true);
    expect(activityMatchesMembershipGame({ game: undefined }, 'D2')).toBe(false);
  });
});
