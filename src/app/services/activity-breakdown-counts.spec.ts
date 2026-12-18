import { ActivityBreakdownService } from './activity-breakdown.service';
import { StoredActivity } from './activity-db.service';

describe('ActivityBreakdownService.getActivityCounts', () => {
  function stored(
    membershipId: string,
    instanceId: string,
    seconds: number,
    characterId = 'c1'
  ): StoredActivity {
    return {
      membershipId,
      characterId,
      game: 'D2',
      period: '2020-01-01T00:00:00Z',
      activityDetails: { instanceId, referenceId: '111', mode: 4 },
      values: {
        timePlayedSeconds: { basic: { value: seconds } },
        completed: { basic: { value: 1 } },
      },
    } as StoredActivity;
  }

  function service(rows: StoredActivity[]): ActivityBreakdownService {
    const db = {
      getAllActivitiesForMembershipOptimized(membershipId: string, game: 'D1' | 'D2') {
        return Promise.resolve(
          rows.filter(row => row.membershipId === membershipId && (row.game || 'D2') === game)
        );
      },
      getActivitiesForMembershipAndGame(membershipId: string, game: 'D1' | 'D2') {
        return this.getAllActivitiesForMembershipOptimized(membershipId, game);
      },
    };
    const manifest = {
      getActivityName: () => 'Vault of Glass',
      getActivityFamilyName: () => 'Vault of Garden',
    };
    return new ActivityBreakdownService(db as any, manifest as any, {
      getBatch: async () => new Map(),
    } as any);
  }

  it('counts a cross-save copy once when identities match', async () => {
    const breakdown = service([
      stored('ps', 'raid-1', 3600),
      stored('steam', 'raid-1', 3600),
      stored('xbox', 'raid-1', 3600),
    ]);
    const identity = {
      ps: 'D2:splashbear#1078',
      steam: 'D2:splashbear#1078',
      xbox: 'D2:splashbear#1078',
    };
    const rows = await breakdown.getActivityCounts(['ps', 'steam', 'xbox'], identity);
    expect(rows[0].runs).toBe(1);
    expect(rows[0].timeSeconds).toBe(3600);
  });

  it('adds time when two different accounts played the same instance', async () => {
    const breakdown = service([
      stored('splash', 'raid-1', 3600),
      stored('puddle', 'raid-1', 1800),
    ]);
    const identity = {
      splash: 'D2:splashbear#1078',
      puddle: 'D2:puddlecubbs#',
    };
    const rows = await breakdown.getActivityCounts(['splash', 'puddle'], identity);
    expect(rows[0].runs).toBe(2);
    expect(rows[0].timeSeconds).toBe(5400);
    expect(rows[0].atLeast).toBeUndefined();
  });

  it('sets atLeast when an included run hits the 32,767 s duration cap', async () => {
    const breakdown = service([
      stored('ps', 'raid-1', 1800),
      stored('ps', 'raid-2', 32767),
    ]);
    const rows = await breakdown.getActivityCounts(['ps'], { ps: 'D2:player#1' });
    expect(rows[0].runs).toBe(2);
    expect(rows[0].timeSeconds).toBe(34567);
    expect(rows[0].atLeast).toBeTrue();
  });

  it('rebuckets Locus of Wailing Grief into Dungeon under Warlord\'s Ruin instead of excluding or Patrol', async () => {
    const encounter: StoredActivity = {
      membershipId: 'ps',
      characterId: 'c1',
      game: 'D2',
      period: '2024-01-15T12:00:00Z',
      activityDetails: { instanceId: 'enc-1', referenceId: '555001', mode: 6 },
      values: {
        timePlayedSeconds: { basic: { value: 900 } },
        completed: { basic: { value: 1 } },
      },
    } as StoredActivity;
    const db = {
      getAllActivitiesForMembershipOptimized: async (_mid: string, game: 'D1' | 'D2') =>
        game === 'D2' ? [encounter] : [],
      getActivitiesForMembershipAndGame: async (_mid: string, game: 'D1' | 'D2') =>
        game === 'D2' ? [encounter] : [],
    };
    const manifest = {
      getActivityName: () => 'Locus of Wailing Grief',
      getActivityFamilyName: () => 'Locus of Wailing Grief',
    };
    const breakdown = new ActivityBreakdownService(db as any, manifest as any, {
      getBatch: async () => new Map(),
    } as any);

    const rows = await breakdown.getActivityCounts(['ps'], { ps: 'D2:player#1' });
    expect(rows.length).toBe(1);
    expect(rows[0].baseName).toBe("Warlord's Ruin");
    expect(rows[0].variantName).toBe('Locus of Wailing Grief');
    expect(rows[0].mode).toBe(82);

    const groups = breakdown.groupRowsByType(rows);
    expect(groups.length).toBe(1);
    expect(groups[0].label.toLowerCase()).toContain('dungeon');

    const lean = breakdown.describeLeanRow({
      membershipId: 'ps',
      game: 'D2',
      instanceId: 'enc-1',
      period: '2024-01-15T12:00:00Z',
      activityHash: '555001',
      mode: 6,
      durationSeconds: 900,
      completed: 1,
    });
    expect(lean?.baseName).toBe("Warlord's Ruin");
    expect(lean?.variantName).toBe('Locus of Wailing Grief');
    expect(lean?.mode).toBe(82);
  });
});
