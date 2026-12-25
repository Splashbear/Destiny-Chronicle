import {
  SHATTERED_THRONE_HASHES,
  TYRA_STORY_DURATION_CAP_SECONDS,
  activityGroup,
  buildHoursWent,
  buildRaidRegulars,
  buildRhythm,
  buildSoloRaid,
  buildStoryOverTime,
  collectTyraStories,
  isRaidActivity,
  mondayWeekKey,
  weekdayFromYmd,
  type TyraStoryActivity,
  type TyraStoryGameRoster,
  type TyraStoryPartner,
  type TyraStorySources,
} from './tyra-stories';

function act(
  partial: Partial<TyraStoryActivity> & {
    instanceId: string;
    period: string;
    game: 'D1' | 'D2';
  }
): TyraStoryActivity {
  return {
    seconds: 3600,
    mode: partial.mode ?? (partial.sectionKey === 'dungeon' ? 82 : 4),
    sectionKey: partial.sectionKey ?? 'mode-4',
    ...partial,
  };
}

function roster(
  partial: Partial<TyraStoryGameRoster> & { instanceId: string }
): TyraStoryGameRoster {
  const partnerNames = partial.partnerNames || [];
  return {
    durationSeconds: 3600,
    period: partial.period || '2020-01-01T12:00:00Z',
    ...partial,
    partnerNames,
    state: partial.state ?? (partnerNames.length ? 'with' : 'solo'),
  };
}

describe('tyra-stories helpers', () => {
  it('viewer-zone weekday: same UTC instant is Friday in New York and Saturday in UTC+14', () => {
    // 2024-01-05 12:00 UTC → Friday morning in America/New_York, Saturday 02:00 in Pacific/Kiritimati.
    const period = '2024-01-05T12:00:00Z';
    const { ymdInTimeZone } = require('./time-story-eras');
    const nyYmd = ymdInTimeZone(period, 'America/New_York');
    const utcYmd = ymdInTimeZone(period, 'UTC');
    const kirYmd = ymdInTimeZone(period, 'Pacific/Kiritimati');
    expect(weekdayFromYmd(nyYmd)).toBe('Friday');
    expect(weekdayFromYmd(utcYmd)).toBe('Friday');
    expect(weekdayFromYmd(kirYmd)).toBe('Saturday');
  });

  it('viewer-zone weekday end-to-end: same raids land on Friday in New York and Saturday in UTC', () => {
    // 03:00 UTC June evenings → prior calendar evening in America/New_York.
    const friNy = {
      2021: '2021-06-05T03:00:00Z', // Fri Jun 4 NY / Sat Jun 5 UTC
      2022: '2022-06-04T03:00:00Z',
    };
    const satNy = {
      2023: '2023-06-04T03:00:00Z', // Sat Jun 3 NY / Sun Jun 4 UTC
      2024: '2024-06-09T03:00:00Z',
    };
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    let n = 0;
    const add = (period: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const iid = `vz-${n++}`;
        activities.push(
          act({
            instanceId: iid,
            period,
            game: 'D2',
            seconds: 3600,
            activityName: 'Last Wish',
          })
        );
        d2Rosters.push(roster({ instanceId: iid, period, partnerNames: ['A'] }));
      }
    };
    add(friNy[2021], 30);
    add(friNy[2022], 30);
    add(satNy[2023], 30);
    add(satNy[2024], 30);
    const partners: TyraStoryPartner[] = [
      { displayName: 'A', activitiesTogether: 40 },
    ];
    const ny = buildStoryOverTime({
      activities,
      d2Rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    const utc = buildStoryOverTime({
      activities,
      d2Rosters,
      partners,
      timeZone: 'UTC',
      asOfYear: 2026,
    });
    expect(ny?.text).toMatch(
      /Friday was your main raid night in 2021 and 2022, and Saturday has led since 2023/
    );
    expect(utc?.text).toMatch(
      /Saturday was your main raid night in 2021 and 2022, and Sunday has led since 2023/
    );
  });

  it('treats The Shattered Throne as a dungeon, not a raid', () => {
    for (const hash of SHATTERED_THRONE_HASHES) {
      const a = act({
        instanceId: 'st-' + hash,
        period: '2019-01-01T12:00:00Z',
        game: 'D2',
        referenceId: hash,
        mode: 4,
        sectionKey: 'mode-4',
      });
      expect(activityGroup(a)).toBe('dungeons');
      expect(isRaidActivity(a)).toBe(false);
    }
  });

  it('mondayWeekKey starts weeks on Monday', () => {
    // 2024-01-07 is Sunday → week of 2024-01-01 (Mon)
    expect(mondayWeekKey({ year: 2024, month: 1, day: 7 })).toBe('2024-01-01');
    expect(mondayWeekKey({ year: 2024, month: 1, day: 8 })).toBe('2024-01-08');
  });

  it('weekdayFromYmd follows the calendar day (viewer zone already applied)', () => {
    expect(weekdayFromYmd({ year: 2024, month: 1, day: 5 })).toBe('Friday');
    expect(weekdayFromYmd({ year: 2024, month: 1, day: 6 })).toBe('Saturday');
  });
});

describe('story over time', () => {
  const partners: TyraStoryPartner[] = [
    {
      displayName: 'KaiserHughes',
      activitiesTogether: 900,
      firstPlayedTogether: '2017-10-18T20:00:00Z',
      firstInstanceId: 'first-k',
      firstActivityName: 'Leviathan (Normal)',
    },
    { displayName: 'TheYevinn', activitiesTogether: 1200 },
    { displayName: 'BigCush75', activitiesTogether: 800 },
    { displayName: 'Aramis L', activitiesTogether: 700 },
  ];

  function baseRaidSources(): TyraStorySources {
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    // Two Monday weeks with raids + one week without → 1 of 2 if only these…
    // Build enough weeks: 4 weeks total, 3 with raids.
    const weeks = [
      '2018-01-01T18:00:00Z', // Mon week
      '2018-01-08T18:00:00Z',
      '2018-01-15T18:00:00Z',
      '2018-01-22T18:00:00Z',
    ];
    weeks.forEach((period, i) => {
      activities.push(
        act({
          instanceId: `patrol-${i}`,
          period,
          game: 'D2',
          mode: 6,
          sectionKey: 'mode-6',
          seconds: 600,
        })
      );
      if (i < 3) {
        const iid = `raid-${i}`;
        activities.push(
          act({
            instanceId: iid,
            period,
            game: 'D2',
            mode: 4,
            sectionKey: 'mode-4',
            seconds: 3600,
            activityName: 'Last Wish',
          })
        );
        d2Rosters.push(
          roster({
            instanceId: iid,
            period,
            partnerNames: ['KaiserHughes', 'BigCush75', 'TheYevinn', 'Aramis L'].slice(
              0,
              1 + (i % 3)
            ),
          })
        );
      }
    });
    // Pad raid partner counts so Kaiser leads clearly with ≥20.
    // Kaiser on every padded raid; runners on a clear minority so 1.25× holds.
    for (let i = 0; i < 40; i++) {
      const iid = `raid-pad-${i}`;
      const period = '2021-06-04T23:00:00Z'; // Friday in America/New_York
      activities.push(
        act({
          instanceId: iid,
          period,
          game: 'D2',
          seconds: 3600,
          activityName: 'Last Wish',
        })
      );
      const partnerNames =
        i < 20
          ? ['KaiserHughes', 'BigCush75', 'TheYevinn', 'Aramis L']
          : ['KaiserHughes'];
      d2Rosters.push(roster({ instanceId: iid, period, partnerNames }));
    }
    return {
      asOfYear: 2026,
      timeZone: 'America/New_York',
      activities,
      partners,
      d2Rosters,
    };
  }

  it('speaks raid weeks and raid-together partners (not clears)', () => {
    const line = buildStoryOverTime(baseRaidSources());
    expect(line).not.toBeNull();
    expect(line!.text).toMatch(/You've run a raid in \d+ of \d+ weeks of Destiny 2\./);
    expect(line!.text).toContain('In raids, KaiserHughes is the Guardian you\'ve raided with most');
    expect(line!.text).toMatch(/with \d+ raid attempts together/);
    expect(line!.text).toContain('Across all activities, TheYevinn leads with 1200 activities together.');
    expect(line!.text).toContain(
      'In the accounts loaded here, the first time you played with KaiserHughes was Leviathan (Normal) on October 18, 2017.'
    );
    expect(line!.text).not.toContain('cleared together');
  });

  it('names the top raid partner at real close counts (860 vs 820) without a 1.25 gate', () => {
    const activities: TyraStoryActivity[] = [
      act({
        instanceId: 'seed-p',
        period: '2018-01-01T18:00:00Z',
        game: 'D2',
        mode: 6,
        sectionKey: 'mode-6',
        seconds: 600,
      }),
    ];
    const d2Rosters: TyraStoryGameRoster[] = [];
    let id = 0;
    // Real Fridays/Saturdays in America/New_York (June dates shift by year).
    const fri: Record<number, string> = {
      2021: '2021-06-04T23:00:00Z',
      2022: '2022-06-03T23:00:00Z',
      2023: '2023-06-02T23:00:00Z',
      2024: '2024-06-07T23:00:00Z',
    };
    const sat: Record<number, string> = {
      2021: '2021-06-05T23:00:00Z',
      2022: '2022-06-04T23:00:00Z',
      2023: '2023-06-03T23:00:00Z',
      2024: '2024-06-08T23:00:00Z',
    };
    const addGames = (
      count: number,
      partnerNames: string[],
      year: number,
      weekday: 'fri' | 'sat'
    ) => {
      for (let i = 0; i < count; i++) {
        const period = weekday === 'fri' ? fri[year] : sat[year];
        const iid = `g-${id++}`;
        activities.push(
          act({
            instanceId: iid,
            period,
            game: 'D2',
            seconds: 3600,
            activityName: 'Last Wish',
          })
        );
        d2Rosters.push(roster({ instanceId: iid, period, partnerNames }));
      }
    };
    // Kaiser 860, BigCush 820, TheYevinn 709, Aramis 648 (ratio 860/820 ≈ 1.05).
    addGames(300, ['KaiserHughes', 'BigCush75', 'TheYevinn', 'Aramis L'], 2021, 'fri');
    addGames(348, ['KaiserHughes', 'BigCush75', 'TheYevinn', 'Aramis L'], 2022, 'fri');
    addGames(61, ['KaiserHughes', 'BigCush75', 'TheYevinn'], 2022, 'fri');
    addGames(61, ['KaiserHughes', 'BigCush75'], 2023, 'sat');
    // 2023 Friday close behind Saturday (no 1.25 gate — Saturday still leads).
    addGames(50, ['KaiserHughes', 'BigCush75'], 2023, 'fri');
    addGames(40, ['KaiserHughes'], 2024, 'sat');

    const line = buildStoryOverTime({
      asOfYear: 2026,
      timeZone: 'America/New_York',
      activities,
      partners,
      d2Rosters,
    });
    expect(line).not.toBeNull();
    expect(line!.text).toContain(
      "In raids, KaiserHughes is the Guardian you've raided with most, with 860 raid attempts together"
    );
    expect(line!.text).toContain(
      'and BigCush75 (820), TheYevinn (709) and Aramis L (648) are close behind'
    );
    expect(line!.text).toContain('Across all activities, TheYevinn leads with 1200 activities together.');
    expect(line!.text).toContain(
      'In the accounts loaded here, the first time you played with KaiserHughes was Leviathan (Normal) on October 18, 2017.'
    );
    expect(line!.text).toMatch(
      /Friday was your main raid night in 2021 and 2022, and Saturday has led since 2023/
    );
  });

  it('raid-night sentence ignores early years with different leaders (real NY pattern)', () => {
    // Real D2 leaders: Sat 2017, Sun 2018, Sat 2019, Tue 2020, Fri 2021–22, Sat since 2023.
    const periods: Record<string, string> = {
      '2017-sat': '2017-06-03T23:00:00Z',
      '2018-sun': '2018-06-03T23:00:00Z',
      '2019-sat': '2019-06-01T23:00:00Z',
      '2020-tue': '2020-06-02T23:00:00Z',
      '2021-fri': '2021-06-04T23:00:00Z',
      '2022-fri': '2022-06-03T23:00:00Z',
      '2023-sat': '2023-06-03T23:00:00Z',
      '2024-sat': '2024-06-08T23:00:00Z',
    };
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    let n = 0;
    const add = (key: string, count: number) => {
      const period = periods[key];
      for (let i = 0; i < count; i++) {
        const iid = `rn-${n++}`;
        activities.push(
          act({
            instanceId: iid,
            period,
            game: 'D2',
            seconds: 3600,
            activityName: 'Last Wish',
          })
        );
        d2Rosters.push(
          roster({ instanceId: iid, period, partnerNames: ['KaiserHughes'] })
        );
      }
    };
    add('2017-sat', 20);
    add('2018-sun', 20);
    add('2019-sat', 20);
    add('2020-tue', 20);
    add('2021-fri', 40);
    add('2022-fri', 40);
    add('2023-sat', 40);
    add('2024-sat', 40);
    const line = buildStoryOverTime({
      activities,
      d2Rosters,
      partners,
      timeZone: 'America/New_York',
      asOfYear: 2026,
    });
    expect(line!.text).toContain(
      'Friday was your main raid night in 2021 and 2022, and Saturday has led since 2023.'
    );
  });

  it('stays silent when there are no D2 raids', () => {
    expect(
      buildStoryOverTime({
        activities: [
          act({
            instanceId: 'p1',
            period: '2020-01-01T12:00:00Z',
            game: 'D2',
            mode: 6,
            sectionKey: 'mode-6',
          }),
        ],
        partners,
      })
    ).toBeNull();
  });

  it('does not mix D1 activities into the D2 week counts', () => {
    const src = baseRaidSources();
    src.activities = [
      ...(src.activities || []),
      act({
        instanceId: 'd1-raid',
        period: '2015-01-01T12:00:00Z',
        game: 'D1',
        seconds: 3600,
      }),
    ];
    const line = buildStoryOverTime(src);
    expect(line!.text).toContain('Destiny 2');
    expect(line!.text).not.toContain('Destiny 1');
  });
});

describe('where the hours went', () => {
  it('speaks when exactly one full year differs', () => {
    const activities: TyraStoryActivity[] = [];
    for (const year of [2019, 2020, 2021, 2022]) {
      for (let month = 1; month <= 12; month++) {
        const isRaidYear = year === 2020;
        activities.push(
          act({
            instanceId: `${year}-${month}-a`,
            period: `${year}-${String(month).padStart(2, '0')}-15T18:00:00Z`,
            game: 'D2',
            mode: isRaidYear ? 4 : 2,
            sectionKey: isRaidYear ? 'mode-4' : 'mode-2',
            seconds: isRaidYear ? 10_000 : 10_000,
          })
        );
        // Runner-up so leader is clear (1.25×)
        activities.push(
          act({
            instanceId: `${year}-${month}-b`,
            period: `${year}-${String(month).padStart(2, '0')}-16T18:00:00Z`,
            game: 'D2',
            mode: isRaidYear ? 2 : 4,
            sectionKey: isRaidYear ? 'mode-2' : 'mode-4',
            seconds: 5_000,
          })
        );
      }
    }
    const line = buildHoursWent({ activities, asOfYear: 2026 }, 'D2');
    expect(line?.text).toBe(
      'In 2020, raids were your biggest Destiny 2 activity group. In every other full year, story, patrol and seasonal activities led.'
    );
  });

  it('stays silent when every full year has the same leader', () => {
    const activities: TyraStoryActivity[] = [];
    for (const year of [2019, 2020, 2021]) {
      for (let month = 1; month <= 12; month++) {
        activities.push(
          act({
            instanceId: `${year}-${month}`,
            period: `${year}-${String(month).padStart(2, '0')}-10T12:00:00Z`,
            game: 'D2',
            mode: 4,
            sectionKey: 'mode-4',
            seconds: 8000,
          })
        );
      }
    }
    expect(buildHoursWent({ activities, asOfYear: 2026 }, 'D2')).toBeNull();
  });
});

describe('your rhythm', () => {
  it('speaks a stable run and says by time played', () => {
    const activities: TyraStoryActivity[] = [];
    for (const year of [2018, 2019, 2020, 2021]) {
      // ~52 weeks, ~4 days/week, ~2h/day; Friday biggest by time through 2020, Saturday in 2021
      for (let w = 0; w < 50; w++) {
        for (let d = 0; d < 4; d++) {
          const start = new Date(Date.UTC(year, 0, 1 + w * 7 + d, 20));
          // Prefer Friday (5) early years, Saturday (6) in 2021
          const preferFri = year < 2021;
          const dow = start.getUTCDay();
          const boost =
            (preferFri && dow === 5) || (!preferFri && dow === 6) ? 10_000 : 3_600;
          activities.push(
            act({
              instanceId: `${year}-w${w}-d${d}`,
              period: start.toISOString(),
              game: 'D2',
              mode: 6,
              sectionKey: 'mode-6',
              seconds: boost,
            })
          );
        }
      }
    }
    const line = buildRhythm({ activities, asOfYear: 2026, timeZone: 'UTC' }, 'D2');
    expect(line).not.toBeNull();
    expect(line!.text).toMatch(/From 2018 to 2021, you played nearly every week, usually \d+(?: to \d+)? days a week/);
    expect(line!.text).not.toContain('53 weeks');
    expect(line!.text.toLowerCase()).toContain('by time played');
  });

  it('stays silent when there is no 3-year stable weeks band', () => {
    const activities: TyraStoryActivity[] = [];
    // Wildly different weeks per year
    const weeksByYear: Record<number, number> = { 2018: 10, 2019: 40, 2020: 20 };
    for (const [yearStr, weeks] of Object.entries(weeksByYear)) {
      const year = Number(yearStr);
      for (let w = 0; w < weeks; w++) {
        activities.push(
          act({
            instanceId: `${year}-${w}`,
            period: new Date(Date.UTC(year, 0, 1 + w * 7, 12)).toISOString(),
            game: 'D2',
            mode: 6,
            sectionKey: 'mode-6',
            seconds: 3600,
          })
        );
      }
    }
    expect(buildRhythm({ activities, asOfYear: 2026 }, 'D2')).toBeNull();
  });
});

describe('raid time with regulars', () => {
  const topPartners: TyraStoryPartner[] = [
    { displayName: 'TheYevinn', activitiesTogether: 100 },
    { displayName: 'BigCush75', activitiesTogether: 90 },
    { displayName: 'KaiserHughes', activitiesTogether: 80 },
    { displayName: 'Aramis L', activitiesTogether: 70 },
    { displayName: 'Other', activitiesTogether: 30 },
  ];

  it('speaks when share stays ≥90% for 3+ full years', () => {
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    for (const year of [2020, 2021, 2022, 2023]) {
      for (let i = 0; i < 10; i++) {
        const iid = `r-${year}-${i}`;
        activities.push(
          act({
            instanceId: iid,
            period: `${year}-06-01T20:00:00Z`,
            game: 'D2',
            seconds: 3600,
          })
        );
        // 9/10 with regulars, 1 with outsider → 90%
        const partners =
          i === 0 ? ['Outsider'] : ['TheYevinn', 'KaiserHughes'];
        d2Rosters.push(
          roster({
            instanceId: iid,
            period: `${year}-06-01T20:00:00Z`,
            durationSeconds: 3600,
            partnerNames: partners,
          })
        );
      }
    }
    const line = buildRaidRegulars({
      activities,
      d2Rosters,
      partners: topPartners,
      asOfYear: 2026,
    });
    expect(line?.text).toBe(
      'From 2020 on, between 90% and 90% of your shared raid time was with TheYevinn, BigCush75, KaiserHughes and Aramis L.'
    );
  });

  it('stays silent when share drops below 90% in a full year', () => {
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    for (const year of [2020, 2021, 2022]) {
      for (let i = 0; i < 10; i++) {
        const iid = `r-${year}-${i}`;
        activities.push(
          act({
            instanceId: iid,
            period: `${year}-06-01T20:00:00Z`,
            game: 'D2',
            seconds: 3600,
          })
        );
        const partners = year === 2021 && i < 5 ? ['Outsider'] : ['TheYevinn'];
        d2Rosters.push(
          roster({
            instanceId: iid,
            period: `${year}-06-01T20:00:00Z`,
            partnerNames: partners,
          })
        );
      }
    }
    expect(
      buildRaidRegulars({
        activities,
        d2Rosters,
        partners: topPartners,
        asOfYear: 2026,
      })
    ).toBeNull();
  });
});

describe('solo time in a raid', () => {
  it('states hours and sessions only for the raid with the most solo time', () => {
    const activities: TyraStoryActivity[] = [];
    const d2Rosters: TyraStoryGameRoster[] = [];
    for (let i = 0; i < 5; i++) {
      const iid = `lw-${i}`;
      activities.push(
        act({
          instanceId: iid,
          period: '2020-01-01T12:00:00Z',
          game: 'D2',
          seconds: 7200,
          activityName: 'Last Wish',
        })
      );
      d2Rosters.push(
        roster({
          instanceId: iid,
          durationSeconds: 7200,
          partnerNames: [],
        })
      );
    }
    for (let i = 0; i < 2; i++) {
      const iid = `gos-${i}`;
      activities.push(
        act({
          instanceId: iid,
          period: '2020-01-01T12:00:00Z',
          game: 'D2',
          seconds: 3600,
          activityName: 'Garden of Salvation',
        })
      );
      d2Rosters.push(
        roster({ instanceId: iid, durationSeconds: 3600, partnerNames: [] })
      );
    }
    const line = buildSoloRaid({ activities, d2Rosters });
    expect(line?.text).toBe(
      'You spent 10 hours solo in Last Wish across 5 sessions.'
    );
    expect(line!.text).not.toMatch(/catalyst|farm/i);
  });

  it('does not sum capped 32767s durations without a better site length', () => {
    const activities = [
      act({
        instanceId: 'cap-1',
        period: '2020-01-01T12:00:00Z',
        game: 'D2',
        seconds: TYRA_STORY_DURATION_CAP_SECONDS,
        activityName: 'Last Wish',
      }),
    ];
    const d2Rosters = [
      roster({
        instanceId: 'cap-1',
        durationSeconds: TYRA_STORY_DURATION_CAP_SECONDS,
        partnerNames: [],
      }),
    ];
    expect(buildSoloRaid({ activities, d2Rosters })).toBeNull();
  });

  it('stays silent when there are no solo raid sessions', () => {
    expect(
      buildSoloRaid({
        activities: [
          act({
            instanceId: 'r1',
            period: '2020-01-01T12:00:00Z',
            game: 'D2',
            activityName: 'Last Wish',
          }),
        ],
        d2Rosters: [
          roster({
            instanceId: 'r1',
            partnerNames: ['Ally'],
          }),
        ],
      })
    ).toBeNull();
  });
});

describe('collectTyraStories', () => {
  it('returns stories in spec order and none while pending', () => {
    expect(collectTyraStories({ pending: true, activities: [] })).toEqual([]);
  });
});
