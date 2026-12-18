import { ExportService } from './export.service';
import { formatSecondsToHoursMinutes } from '../utils/format-duration';

describe('ExportService duration-cap at-least formatting', () => {
  function createService(): ExportService {
    return new ExportService(
      { activities: { toArray: async () => [] } } as any,
      { getPlayerTitles: async () => [] } as any,
      {} as any
    );
  }

  it('flags capped account summary and breakdown sheets while keeping numeric columns unchanged', async () => {
    const svc = createService();
    let captured: Record<string, any[]> = {};
    spyOn<any>(svc, 'writeWorkbook').and.callFake(async (sheets: Record<string, any[]>) => {
      captured = sheets;
      return true;
    });

    await svc.exportMultiSheet(
      { includeActivities: false, includeSummary: true, includeBreakdown: true, allDates: true },
      {
        selectedPlayers: [
          { displayName: 'Capped', membershipId: '1', membershipType: 2, game: 'D2', platform: 'PSN' },
          { displayName: 'Uncapped', membershipId: '2', membershipType: 3, game: 'D2', platform: 'Steam' },
        ],
        activityDb: {
          getAllActivitiesForMembershipOptimized: async () => [],
          getAccountSummary: async (id: string) =>
            id === '1'
              ? { totalTime: 36367, totalTimeAtLeast: true, totalActivities: 2, totalSeals: 0, totalFirsts: 1 }
              : { totalTime: 7200, totalTimeAtLeast: false, totalActivities: 1, totalSeals: 0, totalFirsts: 1 },
        },
        manifestService: {},
        characters: {},
        getPlayerKey: p => `${p.game}-${p.membershipId}`,
        titleService: { getPlayerTitles: async () => [] } as any,
        breakdownSummary: [
          { label: 'Dungeon', runs: 2, clears: 2, timeSeconds: 36367, clearRate: 100, atLeast: true },
          { label: 'Raid', runs: 1, clears: 1, timeSeconds: 7200, clearRate: 100 },
        ],
        breakdownGroups: [
          {
            label: 'Dungeon',
            rows: [
              { baseName: 'Duality', variantName: 'Standard', game: 'D2', runs: 1, clears: 1, fails: 0, timeSeconds: 32767, atLeast: true },
              { baseName: 'Prophecy', variantName: '', game: 'D2', runs: 1, clears: 1, fails: 0, timeSeconds: 3600 },
            ],
          },
        ],
      }
    );

    const summary = captured['Account Summary'];
    expect(summary[0].TotalTimeSeconds).toBe(36367);
    expect(summary[0]['TotalTime (h:m)']).toBe('at least 10h 06m');
    expect(summary[0].TotalTimeAtLeast).toBeTrue();
    expect(summary[1].TotalTimeSeconds).toBe(7200);
    expect(summary[1]['TotalTime (h:m)']).toBe('2h 00m');
    expect(summary[1].TotalTimeAtLeast).toBeFalse();

    const bSummary = captured['Breakdown Summary'];
    expect(bSummary[0]['Total Time (h:m)']).toBe('at least 10h 06m');
    expect(bSummary[0]['Time (seconds)']).toBe(36367);
    expect(bSummary[1]['Total Time (h:m)']).toBe('2h 00m');
    expect(bSummary[1]['Time (seconds)']).toBe(7200);

    const bDetail = captured['Breakdown Detail'];
    expect(bDetail[0]['Time (h:m)']).toBe('at least 9h 06m');
    expect(bDetail[0]['Time (seconds)']).toBe(32767);
    expect(bDetail[1]['Time (h:m)']).toBe('1h 00m');
  });

  it('passes atLeast through exportActivityBreakdownToExcel formatTime callback', async () => {
    const svc = createService();
    let captured: Record<string, any[]> = {};
    spyOn<any>(svc, 'writeWorkbook').and.callFake(async (sheets: Record<string, any[]>) => {
      captured = sheets;
      return true;
    });

    await svc.exportActivityBreakdownToExcel({
      summaryCards: [{ label: 'Dungeon', runs: 1, clears: 1, timeSeconds: 32767, clearRate: 100, atLeast: true }],
      groups: [
        {
          label: 'Dungeon',
          rows: [{ baseName: 'Duality', variantName: 'Standard', game: 'D2', runs: 1, clears: 1, fails: 0, timeSeconds: 32767, atLeast: true }],
        },
      ],
      formatTime: (s, opts) => formatSecondsToHoursMinutes(s, opts),
    });

    expect(captured['Breakdown Summary'][0]['Total Time (h:m)']).toBe('at least 9h 06m');
    expect(captured['Breakdown Detail'][0]['Time (h:m)']).toBe('at least 9h 06m');
  });
});
