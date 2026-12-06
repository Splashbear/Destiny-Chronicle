import {
  collectTyraInsights,
  pickTyraInsights,
  selectBusiestMonthInsight,
  selectClassSplitInsight,
  selectComebackInsight,
  selectEraLeadStreakInsight,
  selectFirstsAnniversaryInsight,
  selectFirstTogetherAnniversaryInsight,
  selectLargestEraRecordInsight,
  selectLongestDailyStreakInsight,
  selectModeMixShiftInsight,
  selectMostPlayedTypeInsight,
  selectRaidShareInsight,
  selectRareRaidOnDateInsight,
  selectThenVsNowEraInsight,
  selectThisDateRankInsight,
  selectThisDateThenVsNowInsight,
  selectTopFireteammateInsight,
  stripLeadingThe,
  type TyraTodayYearSlice,
} from './tyra-insights';
import { buildTyraDayRollup } from './tyra-day-rollup';
import type { TimeStoryEraItem } from './time-story-eras';
import type { TimeStoryYearBar } from './time-story-by-year';
import { formatSelectedDateLabel } from './format-selected-date-label';
import { buildTodayYearSlices } from './build-tyra-notes-context';
import { ratioTimesPhrase } from './format-duration';
import {
  assembleYearInReviewCard,
  pickYearReviewLines,
  selectYearReviewFavoriteVsNowLines,
  selectYearReviewModeMixLines,
  selectYearReviewStreakLines,
  selectYearReviewSurpriseLines,
  yearReviewGameOfLine,
} from './tyra-year-review';
import type { TyraInsightLine } from './tyra-insights';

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
    const asOf = new Date(2026, 5, 15); // mid-2026 → 2025 is last complete
    const line = selectModeMixShiftInsight(
      {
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
      },
      asOf
    );
    expect(line?.lineId).toBe(38);
    expect(line?.text).toMatch(/Raids/);
    expect(line?.text).toContain('(D2)');
    expect(line?.text).toContain('2024');
    expect(line?.text).toContain('2025');
    expect(line?.text).not.toContain('2026');
  });

  it('never pairs the incomplete current year against the previous', () => {
    const asOf = new Date(2026, 11, 4);
    // 2024≈2025 shares (no ≥10pp shift); 2026 would be a huge shift if wrongly paired.
    const line = selectModeMixShiftInsight(
      {
        D2: {
          years: [
            bar(2024, 40 * HOUR, [
              { group: 'raids', seconds: 20 * HOUR },
              { group: 'crucible', seconds: 20 * HOUR },
            ]),
            bar(2025, 40 * HOUR, [
              { group: 'raids', seconds: 21 * HOUR },
              { group: 'crucible', seconds: 19 * HOUR },
            ]),
            bar(2026, 40 * HOUR, [
              { group: 'raids', seconds: 35 * HOUR },
              { group: 'crucible', seconds: 5 * HOUR },
            ]),
          ],
        },
      },
      asOf
    );
    expect(line).toBeNull();
    const withShift = selectModeMixShiftInsight(
      {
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
            bar(2026, 80 * HOUR, [
              { group: 'raids', seconds: 70 * HOUR },
              { group: 'crucible', seconds: 10 * HOUR },
            ]),
          ],
        },
      },
      asOf
    );
    expect(withShift?.text).toContain('2024');
    expect(withShift?.text).toContain('2025');
    expect(withShift?.text).not.toMatch(/2026/);
    expect(withShift?.factId).not.toContain(':2026:');
  });

  it('stays silent below 20h floor or without a real shift', () => {
    const asOf = new Date(2026, 5, 15);
    expect(
      selectModeMixShiftInsight(
        {
          D2: {
            years: [
              bar(2024, 10 * HOUR, [{ group: 'raids', seconds: 10 * HOUR }]),
              bar(2025, 10 * HOUR, [{ group: 'raids', seconds: 10 * HOUR }]),
            ],
          },
        },
        asOf
      )
    ).toBeNull();
    expect(
      selectModeMixShiftInsight(
        {
          D2: {
            years: [
              bar(2024, 40 * HOUR, [{ group: 'raids', seconds: 20 * HOUR }]),
              bar(2025, 40 * HOUR, [{ group: 'raids', seconds: 21 * HOUR }]),
            ],
          },
        },
        asOf
      )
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
    expect(line?.text).not.toMatch(/The The /);
    expect(line?.text).toMatch(/^The Desert Perpetual led/);
    expect(line?.text).toContain('Equilibrium');
    expect(line?.text).toContain('3');
    expect(stripLeadingThe('The Desert Perpetual')).toBe('Desert Perpetual');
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

describe('tyra insights batch 2 — idea 6 class split', () => {
  // Splashbear#1078 design-audit shape (Hunter 6,156h 19m / Titan 1,566h 02m / Warlock 579h 08m).
  const splashbearClass = {
    Hunter: (6156 * 3600) + (19 * 60),
    Titan: (1566 * 3600) + (2 * 60),
    Warlock: (579 * 3600) + (8 * 60),
  };

  it('matches the Splashbear fixture wording (almost four times)', () => {
    const ratio = splashbearClass.Hunter / splashbearClass.Titan;
    expect(ratioTimesPhrase(ratio)).toBe('almost four times');
    const line = selectClassSplitInsight(splashbearClass);
    expect(line?.lineId).toBe(45);
    expect(line?.text).toContain('Hunter playtime at 6,156h 19m');
    expect(line?.text).toContain('almost four times that of Titan');
  });

  it('stays silent on ties, below 1.25×, mid-load zeros, or a single class', () => {
    expect(selectClassSplitInsight(null)).toBeNull();
    expect(selectClassSplitInsight({ Hunter: 0, Titan: 0, Warlock: 0 })).toBeNull();
    expect(selectClassSplitInsight({ Hunter: 100, Titan: 0, Warlock: 0 })).toBeNull();
    expect(
      selectClassSplitInsight({ Hunter: 100 * HOUR, Titan: 100 * HOUR, Warlock: 50 * HOUR })
    ).toBeNull();
    expect(
      selectClassSplitInsight({ Hunter: 120 * HOUR, Titan: 100 * HOUR, Warlock: 80 * HOUR })
    ).toBeNull();
  });
});

describe('tyra insights batch 2 — idea 8 comeback', () => {
  it('fires on a unique ≥30-day gap with a return', () => {
    const rows = [
      { period: '2023-01-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2023-03-15T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2023-04-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
    ];
    const rollup = buildTyraDayRollup(rows, 'UTC');
    expect(rollup.D2.longestGap?.days).toBeGreaterThanOrEqual(30);
    const line = selectComebackInsight(rollup, true);
    expect(line?.lineId).toBe(46);
    expect(line?.text).toMatch(/After \d+ days away/);
    expect(line?.text).toContain('records resume');
    expect(line?.text).toContain('(D2)');
  });

  it('stays silent when history is incomplete, gap <30, or D1/D2 gap lengths tie', () => {
    const rows = [
      { period: '2023-01-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2023-01-20T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
    ];
    const short = buildTyraDayRollup(rows, 'UTC');
    expect(selectComebackInsight(short, true)).toBeNull();
    expect(selectComebackInsight(short, false)).toBeNull();

    const tied = [];
    for (const game of ['D1', 'D2'] as const) {
      tied.push({
        period: '2022-01-01T12:00:00Z',
        game,
        mode: 4,
        referenceId: '1',
        seconds: 3600,
      });
      tied.push({
        period: '2022-03-15T12:00:00Z',
        game,
        mode: 4,
        referenceId: '1',
        seconds: 3600,
      });
    }
    const rollup = buildTyraDayRollup(tied, 'UTC');
    expect(rollup.D1.longestGap?.days).toBe(rollup.D2.longestGap?.days);
    expect(selectComebackInsight(rollup, true)).toBeNull();
  });

  it('does not count social-only days toward the gap window play days', () => {
    const rows = [
      { period: '2023-01-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
      // Social mode 40 — must not create a play day.
      { period: '2023-02-01T12:00:00Z', game: 'D2' as const, mode: 40, referenceId: 'tower', seconds: 7200 },
      { period: '2023-04-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
    ];
    const rollup = buildTyraDayRollup(rows, 'UTC');
    expect(rollup.D2.daySeconds['2023-02-01']).toBeUndefined();
    expect(selectComebackInsight(rollup, true)?.lineId).toBe(46);
  });
});

describe('tyra insights batch 2 — idea 10 type / raid share', () => {
  const rows = [
    { game: 'D2' as const, mode: 4, baseName: 'Last Wish', timeSeconds: 80 * HOUR, runs: 40 },
    { game: 'D2' as const, mode: 4, baseName: 'Vault of Glass', timeSeconds: 30 * HOUR, runs: 20 },
    { game: 'D2' as const, mode: 82, baseName: 'Duality', timeSeconds: 25 * HOUR, runs: 30 },
    { game: 'D2' as const, mode: 3, baseName: 'Strike', timeSeconds: 22 * HOUR, runs: 50 },
    { game: 'D1' as const, mode: 4, baseName: "King's Fall", timeSeconds: 40 * HOUR, runs: 15 },
    { game: 'D1' as const, mode: 3, baseName: 'Strike', timeSeconds: 10 * HOUR, runs: 20 },
  ];

  it('picks a unique most-played type (D2 preferred) above the hour floor', () => {
    const line = selectMostPlayedTypeInsight(rows);
    expect(line?.lineId).toBe(47);
    expect(line?.text).toMatch(/Raids accounts for \d+% of your time in activities in Destiny 2/);
  });

  it('picks raid share within D2 raid time', () => {
    const line = selectRaidShareInsight(rows);
    expect(line?.lineId).toBe(48);
    expect(line?.text).toContain('Last Wish is');
    expect(line?.text).toContain('of your raid time in Destiny 2');
  });

  it('stays silent below floor, on ties, or when year-filtered thin rows leak in', () => {
    expect(selectMostPlayedTypeInsight([])).toBeNull();
    expect(
      selectMostPlayedTypeInsight([
        { game: 'D2', mode: 4, baseName: 'A', timeSeconds: 10 * HOUR },
        { game: 'D2', mode: 3, baseName: 'B', timeSeconds: 8 * HOUR },
      ])
    ).toBeNull();
    expect(
      selectRaidShareInsight([
        { game: 'D2', mode: 4, baseName: 'A', timeSeconds: 50 * HOUR },
        { game: 'D2', mode: 4, baseName: 'B', timeSeconds: 50 * HOUR },
      ])
    ).toBeNull();
    // Social-only must not invent a type lead.
    expect(
      selectMostPlayedTypeInsight([
        { game: 'D2', mode: 40, baseName: 'Tower', timeSeconds: 100 * HOUR },
        { game: 'D2', mode: 4, baseName: 'Raid', timeSeconds: 5 * HOUR },
      ])
    ).toBeNull();
  });
});

describe('tyra insights batch 2 — Firsts anniversary + fireteammate', () => {
  it('speaks only when viewed month-day matches first-ever', () => {
    const firstEver = [{ game: 'D2' as const, name: 'The Arms Dealer', date: '2017-09-06' }];
    expect(selectFirstsAnniversaryInsight(firstEver, '2024-09-06')?.lineId).toBe(49);
    expect(selectFirstsAnniversaryInsight(firstEver, '2024-09-06')?.text).toContain(
      'On this date in 2017'
    );
    expect(selectFirstsAnniversaryInsight(firstEver, '2024-04-23')).toBeNull();
  });

  it('top fireteammate requires in-memory partners, ≥20 games, and 1.25× lead', () => {
    expect(selectTopFireteammateInsight(null)).toBeNull();
    expect(selectTopFireteammateInsight([])).toBeNull();
    expect(
      selectTopFireteammateInsight([
        { displayName: 'Ally', activitiesTogether: 40 },
        { displayName: 'Backup', activitiesTogether: 35 },
      ])
    ).toBeNull();
    const line = selectTopFireteammateInsight([
      { displayName: 'Ally', activitiesTogether: 50 },
      { displayName: 'Backup', activitiesTogether: 20 },
    ]);
    expect(line?.lineId).toBe(50);
    expect(line?.text).toContain('In Destiny 2, Ally has joined you for 50 games');
  });

  it('first-together anniversary is date-tied', () => {
    const partners = [
      {
        displayName: 'Ally',
        activitiesTogether: 50,
        firstPlayedTogether: '2019-04-23',
      },
    ];
    expect(selectFirstTogetherAnniversaryInsight(partners, '2024-04-23')?.lineId).toBe(51);
    expect(selectFirstTogetherAnniversaryInsight(partners, '2024-04-24')).toBeNull();
  });
});

describe('tyra insights batch 2 — Year in Review assembly', () => {
  const asOf = new Date(2026, 5, 15);

  function bar(
    year: number,
    seconds: number,
    groups: Array<{ group: string; seconds: number }>
  ): TimeStoryYearBar {
    return {
      year,
      seconds,
      games: 10,
      groups: groups.map(g => ({ group: g.group, seconds: g.seconds, games: 5 })),
    };
  }

  function daysIn2025(): Array<{
    period: string;
    game: 'D1' | 'D2';
    mode: number;
    referenceId: string;
    seconds: number;
  }> {
    const rows: Array<{
      period: string;
      game: 'D1' | 'D2';
      mode: number;
      referenceId: string;
      seconds: number;
    }> = [];
    // Three months of play + an 8-day streak in May.
    for (const [m, dMax, secs] of [
      [1, 3, 8 * HOUR],
      [3, 2, 5 * HOUR],
      [5, 8, 2 * HOUR],
    ] as const) {
      for (let d = 1; d <= dMax; d++) {
        rows.push({
          period: `2025-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T12:00:00Z`,
          game: 'D2',
          mode: 4,
          referenceId: '1',
          seconds: secs,
        });
      }
    }
    // Career-wide streak in 2019 must not appear in YIR.
    for (let d = 1; d <= 20; d++) {
      rows.push({
        period: `2019-10-${String(d).padStart(2, '0')}T12:00:00Z`,
        game: 'D2',
        mode: 4,
        referenceId: '1',
        seconds: HOUR,
      });
    }
    return rows;
  }

  it('assembles only 2025-scoped lines (2024 ok as mode-mix compare); never 2026 or career eras', () => {
    const rollup = buildTyraDayRollup(daysIn2025(), 'UTC');
    const card = assembleYearInReviewCard(
      {
        pending: false,
        historyComplete: true,
        eras: [
          era({ eraName: 'Monument of Triumph', activityName: 'Equilibrium', seconds: 31 * HOUR }),
          era({ eraName: 'The Final Shape', activityName: 'The Pale Heart', seconds: 20 * HOUR }),
        ],
        yearBarsByGame: {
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
              bar(2026, 80 * HOUR, [
                { group: 'raids', seconds: 70 * HOUR },
                { group: 'strikes', seconds: 10 * HOUR },
              ]),
            ],
          },
        },
        dayRollup: rollup,
        playedWithPartners: [
          { displayName: 'Ally', activitiesTogether: 99 },
          { displayName: 'Backup', activitiesTogether: 10 },
        ],
      },
      2025,
      asOf
    );
    expect(card?.year).toBe(2025);
    expect(card!.lines.length).toBeGreaterThanOrEqual(1);
    expect(card!.lines.length).toBeLessThanOrEqual(6);
    expect(card!.lines.every(l => l.lineId !== 50 && l.lineId !== 51)).toBe(true);
    for (const line of card!.lines) {
      expect(line.text).not.toMatch(/2026/);
      expect(line.text).not.toMatch(/on file is \d+ days/i); // career streak wording
      expect(line.text).not.toMatch(/largest single-era record/i);
      expect(line.text).not.toMatch(/led \d+ eras? in a row/i);
      const about2025 = line.text.includes('2025');
      const about2024 = line.text.includes('2024');
      expect(about2025 || about2024).toBe(true);
      if (about2024 && !about2025) {
        expect(line.lineId).toBe(38); // mode-mix prior year only
      }
    }
    // D1/D2 stay labeled separately when both appear.
    const games = card!.lines.map(l => {
      if (/\(D2\)/.test(l.text) || /Destiny 2/.test(l.text)) return 'D2';
      if (/\(D1\)/.test(l.text) || /Destiny 1/.test(l.text)) return 'D1';
      return null;
    });
    expect(games.every(g => g === 'D2' || g === 'D1' || g === null)).toBe(true);
  });

  it('mode-mix / favorite / streak helpers stay year-scoped and skip 2026', () => {
    const mix = selectYearReviewModeMixLines(
      {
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
            bar(2026, 80 * HOUR, [{ group: 'raids', seconds: 80 * HOUR }]),
          ],
        },
      },
      2025,
      asOf
    );
    expect(mix.length).toBe(1);
    expect(mix[0].text).toContain('2024');
    expect(mix[0].text).toContain('2025');
    expect(mix[0].text).not.toContain('2026');

    const fav = selectYearReviewFavoriteVsNowLines(
      {
        D2: {
          years: [
            bar(2025, 40 * HOUR, [
              { group: 'raids', seconds: 30 * HOUR },
              { group: 'crucible', seconds: 10 * HOUR },
            ]),
          ],
        },
      },
      [era({ eraName: 'Monument of Triumph', activityName: 'Equilibrium', seconds: 31 * HOUR })],
      2025,
      asOf
    );
    expect(fav[0]?.text).toContain('2025');
    expect(fav[0]?.text).toContain('Equilibrium');
    expect(fav[0]?.text).not.toContain('2026');

    const streak = selectYearReviewStreakLines(
      buildTyraDayRollup(daysIn2025(), 'UTC'),
      2025,
      asOf
    );
    expect(streak.some(l => l.text.includes('2025'))).toBe(true);
    expect(streak.every(l => !l.text.includes('2019'))).toBe(true);
    expect(streak.every(l => !l.text.includes('2026'))).toBe(true);
  });

  it('reserves at least one slot per game when D2 would otherwise fill the cap', () => {
    const d2Heavy: TyraInsightLine[] = [
      {
        factId: 'yir-busy:D2:2025-5',
        lineId: 54,
        rarity: 'uncommon',
        text: 'In 2025, your busiest month in Destiny 2 was May: 40h in activities.',
      },
      {
        factId: 'yir-mode-mix:D2:2024:2025:raids',
        lineId: 38,
        rarity: 'uncommon',
        text: 'In 2024, Raids was 20% of your time in activities. In 2025 it is 70%. (D2)',
      },
      {
        factId: 'yir-fav:D2:2025:raids',
        lineId: 52,
        rarity: 'uncommon',
        text: 'In 2025, Raids led your time in activities in Destiny 2. Now, Equilibrium leads the current era.',
      },
      {
        factId: 'yir-streak:D2:2025-05-01:2025-05-10',
        lineId: 53,
        rarity: 'rare',
        text: 'In 2025, your longest stretch of daily play in Destiny 2 was 10 days (May 1, 2025 to May 10, 2025).',
      },
      {
        factId: 'yir-comeback:D2:40:2025-06-01',
        lineId: 46,
        rarity: 'rare',
        text: 'After 40 days away, the records resume on June 1, 2025. (D2)',
      },
      {
        factId: 'yir-busy:D2:2025-1',
        lineId: 54,
        rarity: 'uncommon',
        text: 'In 2025, your busiest month in Destiny 2 was January: 12h in activities.',
      },
      {
        factId: 'yir-streak:D1:2025-02-01:2025-02-08',
        lineId: 53,
        rarity: 'rare',
        text: 'In 2025, your longest stretch of daily play in Destiny 1 was 8 days (February 1, 2025 to February 8, 2025).',
      },
      {
        factId: 'yir-comeback:D1:35:2025-03-01',
        lineId: 46,
        rarity: 'rare',
        text: 'After 35 days away, the records resume on March 1, 2025. (D1)',
      },
    ];
    const picked = pickYearReviewLines(d2Heavy, 2025, asOf, 6);
    expect(picked.length).toBe(6);
    const games = new Set(picked.map(yearReviewGameOfLine));
    expect(games.has('D2')).toBe(true);
    expect(games.has('D1')).toBe(true);
    // D1 and D2 comebacks must not read identically.
    const comebacks = picked.filter(l => l.lineId === 46);
    if (comebacks.length >= 2) {
      expect(comebacks[0].text).not.toBe(comebacks[1].text);
      expect(comebacks.some(l => l.text.includes('(D1)'))).toBe(true);
      expect(comebacks.some(l => l.text.includes('(D2)'))).toBe(true);
    }
  });

  it('YIR comeback lines name the game', () => {
    const rows = [
      { period: '2024-01-01T12:00:00Z', game: 'D1' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2025-03-01T12:00:00Z', game: 'D1' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2024-06-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
      { period: '2025-08-01T12:00:00Z', game: 'D2' as const, mode: 4, referenceId: '1', seconds: 3600 },
    ];
    const lines = selectYearReviewSurpriseLines(buildTyraDayRollup(rows, 'UTC'), 2025, true, asOf);
    expect(lines.length).toBe(2);
    expect(lines.some(l => l.text.includes('(D1)'))).toBe(true);
    expect(lines.some(l => l.text.includes('(D2)'))).toBe(true);
    expect(lines[0].text).not.toBe(lines[1].text);
  });

  it('returns null while pending, empty, or when review year is still incomplete', () => {
    expect(assembleYearInReviewCard({ pending: true }, 2025, asOf)).toBeNull();
    expect(assembleYearInReviewCard({ pending: false }, 2025, asOf)).toBeNull();
    expect(
      assembleYearInReviewCard({ pending: false, yearBarsByGame: { D2: { years: [] } } }, 2026, asOf)
    ).toBeNull();
  });
});

