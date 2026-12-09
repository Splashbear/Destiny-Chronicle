import {
  tyraStoryActivitiesFromRecords,
  tyraStoryInstanceKey,
} from './tyra-story-sources';
import type { UnifiedBreakdownSource } from './unified-breakdown-year';
import { FireteamStatsService } from '../services/fireteam-stats.service';

describe('tyra-story-sources', () => {
  it('dedupes by game + instanceId so D1 and D2 id 1 both keep', () => {
    const records = [
      {
        instanceId: '1',
        period: '2015-01-01T12:00:00Z',
        game: 'D1',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '1',
        baseName: 'Crota',
        variantName: '',
        mode: 4,
        seconds: 100,
        completed: true,
      },
      {
        instanceId: '1',
        period: '2018-01-01T12:00:00Z',
        game: 'D2',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '2',
        baseName: 'Leviathan',
        variantName: '',
        mode: 4,
        seconds: 200,
        completed: true,
      },
      {
        instanceId: '1',
        period: '2018-01-02T12:00:00Z',
        game: 'D2',
        sectionKey: 'mode-4',
        sectionLabel: 'Raid',
        referenceId: '2',
        baseName: 'Leviathan',
        variantName: '',
        mode: 4,
        seconds: 50,
        completed: true,
      },
    ] as UnifiedBreakdownSource[];
    const acts = tyraStoryActivitiesFromRecords(records);
    expect(acts.length).toBe(2);
    expect(acts.map(a => tyraStoryInstanceKey(a.game, a.instanceId)).sort()).toEqual([
      'D1|1',
      'D2|1',
    ]);
  });
});

describe('FireteamStatsService partner lookup key', () => {
  it('returns empty partners when the lookup key changes', () => {
    const svc = Object.create(FireteamStatsService.prototype) as FireteamStatsService;
    (svc as any).lastKnownPartners = [
      {
        membershipId: 'x',
        displayName: 'OldFriend',
        activitiesTogether: 99,
        timeTogetherSeconds: 1,
      },
    ];
    (svc as any).lastKnownPartnersLookupKey = FireteamStatsService.lookupKey([
      { game: 'D2', membershipType: 3, membershipId: '111' },
    ]);
    expect(svc.getLastKnownPartners((svc as any).lastKnownPartnersLookupKey).length).toBe(1);
    expect(
      svc.getLastKnownPartners(
        FireteamStatsService.lookupKey([
          { game: 'D2', membershipType: 3, membershipId: '222' },
        ])
      ).length
    ).toBe(0);
    svc.clearLastKnownPartners();
    expect(svc.getLastKnownPartners().length).toBe(0);
  });
});
