import {
  collectTyraInsights,
  pickTyraInsights,
  selectBusiestMonthInsight,
  selectEraLeadStreakInsight,
  selectLargestEraRecordInsight,
  selectLongestDailyStreakInsight,
  selectModeMixShiftInsight,
  selectRareRaidOnDateInsight,
  selectThenVsNowEraInsight,
  selectThisDateRankInsight,
  selectThisDateThenVsNowInsight,
  type TyraTodayYearSlice,
} from './tyra-insights';
import { buildTyraDayRollup } from './tyra-day-rollup';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TimeStoryYearBar } from './time-story-by-year';
import { formatSelectedDateLabel } from './format-selected-date-label';
import { buildTodayYearSlices } from './build-tyra-notes-context';

const HOUR = 3600;

function era(
  partial: Partial<TimeStoryEraItem> & Pick<TimeStoryEraItem, 'eraName' | 'activityName' | 'seconds'>
): TimeStoryEraItem {
  return {
    game: 'D2',
    eraStart: { year: 2017, month: 9, day: 6, name: partial.eraName },
    activityHash: partial.activityHash || '1',
    games: 10,
    hoursLabel: `${Math.round(partial.seconds / HOUR)}h`,
    label: `${partial.eraName} · ${partial.activityName}`,
    ...partial,
  };
}

describe('tyra insights — idea 1 then vs now era', () => {
  it('matches the Splashbear-shaped Red War → Equilibrium fixture', () => {
    // Newest-first (buildTimeStoryEras order).
    const eras = [
      era({ eraName: 'Monument of Triumph', activityName: 'Equilibrium', seconds: 31 * HOUR }),
      era({ eraName: 'The Final Shape', activityName: 'The Pale Heart', seconds: 20 * HOUR }),
      era({ eraName: 'Red War', activityName: 'European Dead Zone', seconds: 52 * HOUR }),
    ];
    const line = selectThenVsNowEraInsight(eras);
    expect(line?.lineId).toBe(37);
    expect(line?.text).toContain('Red War');
    expect(line?.text).toContain('52h');
    expect(line?.text).toContain('European Dead Zone');
    expect(line?.text).toContain('Equilibrium');
    expect(line?.text).toContain('31h');
  });

  it('stays silent on ties / below-floor / single era / mid-load empty', () => {
    expect(selectThenVsNowEraInsight([])).toBeNull();
    expect(selectThenVsNowEraInsight(null)).toBeNull();
    expect(
      selectThenVsNowEraInsight([
        era({ eraName: 'Now', activityName: 'A', seconds: 5 * HOUR }),
        era({ eraName: 'Then', activityName: 'B', seconds: 5 * HOUR }),
      ])
    ).toBeNull();
    expect(
      selectThenVsNowEraInsight([
        era({ eraName: 'Now', activityName: 'Same', seconds: 40 * HOUR }),
        era({ eraName: 'Then', activityName: 'Same', seconds: 50 * HOUR }),
      ])
    ).toBeNull();
  });

  it('does not merge D1 into D2', () => {
    const eras = [
      era({ game: 'D2', eraName: 'Now', activityName: 'Equilibrium', seconds: 31 * HOUR }),
      era({ game: 'D1', eraName: 'Age of Triumph', activityName: "King's Fall", seconds: 80 * HOUR }),
    ];
    // Only one era per game → silent.
    expect(selectThenVsNowEraInsight(eras)).toBeNull();
  });
});

describe('tyra insights — idea 2 mode-mix shift', () => {
  function bar(year: number, seconds: number, groups: Array<{ group: string; seconds: number }>): TimeStoryYearBar {
    return {
      year,
      seconds,
      games: 10,
      groups: groups.map(g => ({ group: g.group, seconds: g.seconds, games: 5 })),
    };
  }

  it('fires when share moves ≥10pp between eligible years', () => {
    const line = selectModeMixShiftInsight({
      D2: {
        years: [
          bar(2024, 40 * HOUR, [
            { group: 'raids', seconds: 8 * HOUR },
            { group: 'crucible', seconds: 32 * HOUR },
          ]),
          bar(2025, 40 * HOUR, [
            { group: 'raids', seconds: 28 * HOUR },
            { group: 'crucible', seconds: 12 * HOUR },
          ]),
        ],
      },
    });
    expect(line?.lineId).toBe(38);
    expect(line?.text).toMatch(/Raids/);
    expect(line?.text).toContain('(D2)');
  });

  it('stays silent below 20h floor or without a real shift', () => {
    expect(
      selectModeMixShiftInsight({
        D2: {
          years: [
            bar(2024, 10 * HOUR, [{ group: 'raids', seconds: 10 * HOUR }]),
            bar(2025, 10 * HOUR, [{ group: 'raids', seconds: 10 * HOUR }]),
          ],
        },
      })
    ).toBeNull();
    expect(
      selectModeMixShiftInsight({
        D2: {
          years: [
            bar(2024, 40 * HOUR, [{ group: 'raids', seconds: 20 * HOUR }]),
            bar(2025, 40 * HOUR, [{ group: 'raids', seconds: 21 * HOUR }]),
          ],
        },
      })
    ).toBeNull();
  });
});

describe('tyra insights — idea 3 this-date', () => {
  const nov30: TyraTodayYearSlice[] = [
    { year: 2017, game: 'D2', activityCount: 8, highlight: 'Red War campaign: 1AU and Larceny', hasRaid: false },
    { year: 2018, game: 'D2', activityCount: 26, highlight: 'Forsaken', hasRaid: false },
    { year: 2025, game: 'D2', activityCount: 5, highlight: 'Last Wish', hasRaid: true },
  ];

  it('ranks the busiest date year with share', () => {
    const line = selectThisDateRankInsight(nov30, 'November 30');
    expect(line?.lineId).toBe(39);
    expect(line?.text).toContain('2018');
    expect(line?.text).toContain('26');
    expect(line?.text).toContain('39'); // 8+26+5
  });

  it('strips the year from a real formatSelectedDateLabel() path for line 39', () => {
    // Production label always includes the year; greetings keep it, rank must not.
    const full = formatSelectedDateLabel(2026, 12, 2);
    expect(full).toBe('December 2, 2026');
    const line = selectThisDateRankInsight(nov30, full);
    expect(line?.lineId).toBe(39);
    expect(line?.text).toContain('Your busiest December 2 on file is');
    expect(line?.text).not.toMatch(/December 2, 2026/);
    expect(line?.text).toContain('2018'); // rank year stays
  });

  it('then-vs-now uses different highlights', () => {
    const line = selectThisDateThenVsNowInsight(nov30);
    expect(line?.lineId).toBe(40);
    expect(line?.text).toContain('2017');
    expect(line?.text).toContain('Last Wish');
  });

  it('rare raid requires exactly one raid year across ≥3 years', () => {
    expect(selectRareRaidOnDateInsight(nov30)?.lineId).toBe(14);
    expect(selectRareRaidOnDateInsight(nov30)?.text).toMatch(/uncommon/);
    expect(
      selectRareRaidOnDateInsight([
        { year: 2018, game: 'D2', activityCount: 5, highlight: 'Last Wish', hasRaid: true, raidName: 'Last Wish' },
        { year: 2019, game: 'D2', activityCount: 5, highlight: 'Garden', hasRaid: true, raidName: 'Garden' },
        { year: 2020, game: 'D2', activityCount: 5, highlight: 'Strike', hasRaid: false },
      ])
    ).toBeNull();
    expect(
      selectRareRaidOnDateInsight([
        { year: 2018, game: 'D2', activityCount: 5, highlight: 'Last Wish', hasRaid: true, raidName: 'Last Wish' },
        { year: 2019, game: 'D2', activityCount: 5, highlight: 'Strike', hasRaid: false },
      ])
    ).toBeNull();
  });

  it('names the raid even when a non-raid highlight leads the year', () => {
    const slices = buildTodayYearSlices([
      {
        game: 'D2',
        yearGroups: [
          {
            year: 2018,
            typeGroups: [
              { name: 'The Arms Dealer', type: 'Strike', activities: [{}, {}, {}, {}, {}] },
              { name: 'Last Wish', type: 'Raid', activities: [{}] },
            ],
          },
          {
            year: 2019,
            typeGroups: [{ name: 'Strike', type: 'Strike', activities: [{}] }],
          },
          {
            year: 2020,
            typeGroups: [{ name: 'Nightfall', type: 'Nightfall', activities: [{}] }],
          },
        ],
      },
    ]);
    const y2018 = slices.find(s => s.year === 2018);
    expect(y2018?.highlight).toBe('The Arms Dealer');
    expect(y2018?.hasRaid).toBe(true);
    expect(y2018?.raidName).toBe('Last Wish');
    const line = selectRareRaidOnDateInsight(slices);
    expect(line?.text).toContain('Last Wish');
    expect(line?.text).not.toContain('The Arms Dealer');
  });

  it('stays silent on ties / single year / n < 5', () => {
    expect(
      selectThisDateRankInsight(
        [
          { year: 2018, game: 'D2', activityCount: 4, highlight: 'A', hasRaid: false },
          { year: 2019, game: 'D2', activityCount: 4, highlight: 'B', hasRaid: false },
        ],
        'November 30'
      )
    ).toBeNull();
    expect(
      selectThisDateRankInsight(
        [{ year: 2018, game: 'D2', activityCount: 26, highlight: 'A', hasRaid: false }],
        'November 30'
      )
    ).toBeNull();
  });
});

describe('tyra insights — idea 4 era records', () => {
  it('fires era-lead streak when prior eras share a leader', () => {
    const eras = [
      era({ eraName: 'Monument of Triumph', activityName: 'Equilibrium', seconds: 31 * HOUR }),
      era({ eraName: 'Renegades', activityName: 'The Desert Perpetual', seconds: 40 * HOUR }),
      era({ eraName: 'Ash & Iron', activityName: 'The Desert Perpetual', seconds: 35 * HOUR }),
      era({ eraName: 'Edge of Fate', activityName: 'The Desert Perpetual', seconds: 30 * HOUR }),
    ];
    const line = selectEraLeadStreakInsight(eras);
    expect(line?.lineId).toBe(41);
    expect(line?.text).toContain('Desert Perpetual');
    expect(line?.text).toContain('Equilibrium');
    expect(line?.text).toContain('3');
  });

  it('fires largest unmatched era record', () => {
    const eras = [
      era({ eraName: 'Episode: Echoes', activityName: 'The Pale Heart', seconds: 59 * HOUR }),
      era({ eraName: 'The Final Shape', activityName: 'The Pale Heart', seconds: 40 * HOUR }),
      era({ eraName: 'Warmind', activityName: 'Hellas Basin', seconds: 66 * HOUR }),
    ];
    const line = selectLargestEraRecordInsight(eras);
    expect(line?.lineId).toBe(42);
    expect(line?.text).toContain('Hellas Basin');
    expect(line?.text).toContain('Warmind');
    expect(line?.text).toContain('66h');
  });

  it('skips largest when the max is the current era or tied', () => {
    expect(
      selectLargestEraRecordInsight([
        era({ eraName: 'Now', activityName: 'A', seconds: 80 * HOUR }),
        era({ eraName: 'Then', activityName: 'B', seconds: 40 * HOUR }),
      ])
    ).toBeNull();
    expect(
      selectLargestEraRecordInsight([
        era({ eraName: 'Later', activityName: 'A', seconds: 50 * HOUR }),
        era({ eraName: 'Mid', activityName: 'B', seconds: 66 * HOUR }),
        era({ eraName: 'Early', activityName: 'C', seconds: 66 * HOUR }),
      ])
    ).toBeNull();
  });
});

describe('tyra insights — idea 7 day rollup', () => {
  it('finds a ≥7 day streak and excludes social-only days', () => {
    const rows = [];
    for (let d = 1; d <= 8; d++) {
      rows.push({
        period: `2024-01-${String(d).padStart(2, '0')}T12:00:00Z`,
        game: 'D2' as const,
        mode: 4,
        referenceId: 'raid',
        seconds: 3600,
      });
    }
    // Social day should not bridge a gap.
    rows.push({
      period: '2024-01-09T12:00:00Z',
      game: 'D2' as const,
      mode: 40,
      referenceId: 'tower',
      seconds: 3600,
    });
    const rollup = buildTyraDayRollup(rows, 'UTC');
    expect(rollup.D2.longestStreak?.days).toBe(8);
    expect(rollup.D2.daySeconds['2024-01-09']).toBeUndefined();
    const line = selectLongestDailyStreakInsight(rollup);
    expect(line?.lineId).toBe(43);
    expect(line?.text).toContain('8 days');
  });

  it('stays silent below 7 days or with fewer than 3 months', () => {
    const short = buildTyraDayRollup(
      [
        { period: '2024-01-01T12:00:00Z', game: 'D2', mode: 4, referenceId: '1', seconds: 3600 },
        { period: '2024-01-02T12:00:00Z', game: 'D2', mode: 4, referenceId: '1', seconds: 3600 },
      ],
      'UTC'
    );
    expect(selectLongestDailyStreakInsight(short)).toBeNull();
    expect(selectBusiestMonthInsight(short)).toBeNull();
  });

  it('stays silent when D1 and D2 streaks are equal length', () => {
    const rows = [];
    for (let d = 1; d <= 8; d++) {
      rows.push({
        period: `2024-01-${String(d).padStart(2, '0')}T12:00:00Z`,
        game: 'D2' as const,
        mode: 4,
        referenceId: 'raid',
        seconds: 3600,
      });
      rows.push({
        period: `2024-02-${String(d).padStart(2, '0')}T12:00:00Z`,
        game: 'D1' as const,
        mode: 4,
        referenceId: 'raid',
        seconds: 3600,
      });
    }
    const rollup = buildTyraDayRollup(rows, 'UTC');
    expect(rollup.D1.longestStreak?.days).toBe(8);
    expect(rollup.D2.longestStreak?.days).toBe(8);
    expect(selectLongestDailyStreakInsight(rollup)).toBeNull();
  });

  it('picks a unique busiest month across ≥3 months', () => {
    const rows = [
      { period: '2024-01-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 10 * HOUR },
      { period: '2024-02-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 40 * HOUR },
      { period: '2024-03-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 12 * HOUR },
    ];
    const line = selectBusiestMonthInsight(buildTyraDayRollup(rows, 'UTC'));
    expect(line?.lineId).toBe(44);
    expect(line?.text).toContain('February');
    expect(line?.text).toContain('2024');
  });
});

describe('collect + pick', () => {
  it('returns nothing while pending and skips seen facts', () => {
    expect(collectTyraInsights({ pending: true, eras: [] })).toEqual([]);
    const pool = collectTyraInsights({
      todayYears: [
        { year: 2017, game: 'D2', activityCount: 8, highlight: 'A', hasRaid: false },
        { year: 2018, game: 'D2', activityCount: 26, highlight: 'B', hasRaid: false },
      ],
      dateLabel: 'November 30',
    });
    expect(pool.some(p => p.lineId === 39)).toBe(true);
    const picked = pickTyraInsights(pool, {
      seed: 'x',
      seenFactIds: pool.map(p => p.factId),
      max: 1,
    });
    expect(picked).toEqual([]);
  });
});
