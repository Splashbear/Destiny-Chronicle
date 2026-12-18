import {
  characterDisplayLabel,
  characterKey,
  classFromProfileCharacter,
  clipRangeToYear,
  filterHeatmapActivities,
  formatDaysHours,
  heatmapHasActivity,
  monthAbbrev,
  platformName,
  platformShortName,
  seasonOverlapsYear,
  uniqueCharacters,
  uniquePlatforms,
  uniqueYears,
  weekMonthLabels
} from './heatmap-filters';

const xboxTitan = {
  period: '2021-05-11T12:00:00Z',
  membershipId: '111',
  membershipType: 1,
  characterId: 'char-titan',
  characterClass: 'Titan',
  game: 'D2' as const,
  values: { timePlayedSeconds: { basic: { value: 3600 } } }
};

const steamHunter = {
  period: '2021-06-01T12:00:00Z',
  membershipId: '222',
  membershipType: 3,
  characterId: 'char-hunter',
  characterClass: 'Hunter',
  game: 'D2' as const,
  values: { timePlayedSeconds: { basic: { value: 1800 } } }
};

const d1Psn = {
  period: '2015-09-18T12:00:00Z',
  membershipId: '111',
  membershipType: 2,
  characterId: 'char-d1',
  characterClass: 'Warlock',
  game: 'D1' as const,
  values: { timePlayedSeconds: { basic: { value: 7200 } } }
};

describe('heatmap filters', () => {
  it('maps membership types to platform names', () => {
    expect(platformName(1)).toBe('Xbox');
    expect(platformName(2)).toBe('PlayStation');
    expect(platformName(3)).toBe('Steam');
    expect(platformName(5)).toBe('Stadia');
    expect(platformName(6)).toBe('Epic');
    expect(platformShortName(1)).toBe('Xbox');
    expect(platformShortName(2)).toBe('PSN');
    expect(platformShortName(3)).toBe('Steam');
    expect(platformShortName(5)).toBe('Stadia');
    expect(platformShortName(6)).toBe('Epic');
  });

  it('filters by platform, character, year, and selected memberships', () => {
    const all = [xboxTitan, steamHunter, d1Psn];
    expect(filterHeatmapActivities(all, { membershipType: 1 }).map(a => a.characterId))
      .toEqual(['char-titan']);
    expect(filterHeatmapActivities(all, { characterKey: characterKey(steamHunter) }).map(a => a.characterId))
      .toEqual(['char-hunter']);
    expect(filterHeatmapActivities(all, { year: 2015 }).map(a => a.game))
      .toEqual(['D1']);
    expect(filterHeatmapActivities(all, { membershipIds: ['222'] }).map(a => a.membershipId))
      .toEqual(['222']);
  });

  it('filters by canonical account keys from header cards (game|type|id)', () => {
    const all = [xboxTitan, steamHunter, d1Psn];
    // Same membershipId 111 on D2 Xbox vs D1 PSN — keys must not collide.
    expect(
      filterHeatmapActivities(all, { accountKeys: ['D1|2|111'] }).map(a => a.characterId)
    ).toEqual(['char-d1']);
    expect(
      filterHeatmapActivities(all, { accountKeys: ['D2|1|111', 'D2|3|222'] }).map(a => a.characterId)
    ).toEqual(['char-titan', 'char-hunter']);
    expect(filterHeatmapActivities(all, { accountKeys: [] }).map(a => a.characterId))
      .toEqual(['char-titan', 'char-hunter', 'char-d1']);
  });

  it('lists unique platforms, characters, and years', () => {
    const all = [xboxTitan, steamHunter, d1Psn];
    expect(uniquePlatforms(all).map(p => p.name)).toEqual(['Xbox', 'PSN', 'Steam']);
    expect(uniqueCharacters(all).map(c => c.label)).toEqual([
      'D1 PSN Warlock',
      'D2 Steam Hunter',
      'D2 Xbox Titan'
    ]);
    expect(uniqueYears(all)).toEqual([2015, 2021]);
  });

  it('detects season overlap with a calendar year', () => {
    expect(seasonOverlapsYear(new Date(2021, 4, 11), new Date(2021, 7, 24), 2021)).toBe(true);
    expect(seasonOverlapsYear(new Date(2021, 4, 11), new Date(2021, 7, 24), 2022)).toBe(false);
    expect(seasonOverlapsYear(new Date(2020, 10, 10), new Date(2021, 1, 9), 2021)).toBe(true);
  });

  it('formats Braytech-style day/hour totals', () => {
    expect(formatDaysHours(3 * 3600, 1)).toBe('1 day, 3 hours');
    expect(formatDaysHours(0, 0)).toBe('0 days, 0 hours');
  });

  it('labels characters from profile classType when activities omit class', () => {
    const unlabeled = [
      { ...xboxTitan, characterClass: undefined, characterId: 'char-1' },
      { ...xboxTitan, characterClass: undefined, characterId: 'char-2' },
      { ...d1Psn, characterClass: undefined, characterId: 'char-3' }
    ];
    expect(classFromProfileCharacter({ characterBase: { classType: 1 } })).toBe('Hunter');
    expect(uniqueCharacters(unlabeled, {
      [characterKey(unlabeled[0])]: { className: 'Hunter', membershipType: 1 },
      [characterKey(unlabeled[1])]: { className: 'Titan', membershipType: 1 },
      [characterKey(unlabeled[2])]: { className: 'Warlock', membershipType: 2 }
    }).map(c => c.label)).toEqual([
      'D1 PSN Warlock',
      'D2 Xbox Hunter',
      'D2 Xbox Titan'
    ]);
  });

  it('uses profile membershipType when activities omit platform', () => {
    const unlabeled = {
      period: '2015-01-01T12:00:00Z',
      membershipId: '111',
      characterId: 'char-hunter',
      game: 'D1' as const,
      values: { timePlayedSeconds: { basic: { value: 60 } } }
    };
    expect(uniqueCharacters([unlabeled], {
      [characterKey(unlabeled)]: { className: 'Hunter', membershipType: 1 }
    }).map(c => c.label)).toEqual(['D1 Xbox Hunter']);
  });

  it('labels D2 characters as platform plus class for Xbox, PSN, Steam, Epic, and Stadia', () => {
    expect(classFromProfileCharacter({ classType: 0 })).toBe('Titan');
    const d2 = [
      { period: '2024-01-01T12:00:00Z', membershipId: 'xbox', membershipType: 1, characterId: 'c-xbox', game: 'D2' as const, values: { timePlayedSeconds: { basic: { value: 60 } } } },
      { period: '2024-01-01T12:00:00Z', membershipId: 'psn', membershipType: 2, characterId: 'c-psn', game: 'D2' as const, values: { timePlayedSeconds: { basic: { value: 60 } } } },
      { period: '2024-01-01T12:00:00Z', membershipId: 'steam', membershipType: 3, characterId: 'c-steam', game: 'D2' as const, values: { timePlayedSeconds: { basic: { value: 60 } } } },
      { period: '2024-01-01T12:00:00Z', membershipId: 'stadia', membershipType: 5, characterId: 'c-stadia', game: 'D2' as const, values: { timePlayedSeconds: { basic: { value: 60 } } } },
      { period: '2024-01-01T12:00:00Z', membershipId: 'epic', membershipType: 6, characterId: 'c-epic', game: 'D2' as const, values: { timePlayedSeconds: { basic: { value: 60 } } } }
    ];
    expect(uniquePlatforms(d2).map(p => p.name)).toEqual(['Xbox', 'PSN', 'Steam', 'Stadia', 'Epic']);
    expect(uniqueCharacters(d2, {
      [characterKey(d2[0])]: { className: 'Hunter', membershipType: 1, displayName: 'Splashbear' },
      [characterKey(d2[1])]: { className: 'Titan', membershipType: 2, displayName: 'Splashbear' },
      [characterKey(d2[2])]: { className: 'Warlock', membershipType: 3, displayName: 'Splashbear' },
      [characterKey(d2[3])]: { className: 'Hunter', membershipType: 5, displayName: 'Splashbear' },
      [characterKey(d2[4])]: { className: 'Titan', membershipType: 6, displayName: 'Splashbear' }
    }).map(c => c.label)).toEqual([
      'D2 Splashbear Epic Titan',
      'D2 Splashbear PSN Titan',
      'D2 Splashbear Stadia Hunter',
      'D2 Splashbear Steam Warlock',
      'D2 Splashbear Xbox Hunter'
    ]);
  });

  it('builds character labels with game, account name, platform, and class', () => {
    expect(characterDisplayLabel('D2', 'Splashbear', 'PSN', 'Hunter'))
      .toBe('D2 Splashbear PSN Hunter');
  });

  it('clips a season range to a calendar year', () => {
    const clipped = clipRangeToYear(new Date(2014, 11, 9), new Date(2015, 4, 19), 2014);
    expect(clipped?.start.getFullYear()).toBe(2014);
    expect(clipped?.end.getMonth()).toBe(11);
    expect(clipped?.end.getDate()).toBe(31);
  });

  it('detects whether a year has playtime on a platform', () => {
    const all = [xboxTitan, steamHunter, d1Psn];
    expect(heatmapHasActivity(all, { year: 2015, membershipType: 2 })).toBe(true);
    expect(heatmapHasActivity(all, { year: 2015, membershipType: 1 })).toBe(false);
  });

  it('shows 2014 activity across all platforms even when PSN has no 2014 playtime', () => {
    const xbox2014 = {
      period: '2014-10-15T12:00:00Z',
      membershipId: '111',
      membershipType: 1,
      characterId: 'char-d1-xbox',
      characterClass: 'Hunter',
      game: 'D1' as const,
      values: { timePlayedSeconds: { basic: { value: 900 } } }
    };
    const psnLater = {
      period: '2018-04-01T12:00:00Z',
      membershipId: '222',
      membershipType: 2,
      characterId: 'char-d2-psn',
      characterClass: 'Hunter',
      game: 'D2' as const,
      values: { timePlayedSeconds: { basic: { value: 900 } } }
    };
    const all = [xbox2014, psnLater];
    expect(heatmapHasActivity(all, { year: 2014 })).toBe(true);
    expect(heatmapHasActivity(all, { year: 2014, membershipType: 1 })).toBe(true);
    expect(heatmapHasActivity(all, { year: 2014, membershipType: 2 })).toBe(false);
    expect(uniqueCharacters(all, {
      [characterKey(psnLater)]: { className: 'Hunter', membershipType: 2, displayName: 'Splashbear' }
    }).map(c => c.label)).toContain('D2 Splashbear PSN Hunter');
  });

  it('labels the first visible week and each week that contains the 1st of a month', () => {
    expect(monthAbbrev(new Date(2014, 8, 9))).toBe('Sep');
    const pad = { day: 0, date: new Date(0) };
    const sep9 = { day: 9, date: new Date(2014, 8, 9) };
    const sep10 = { day: 10, date: new Date(2014, 8, 10) };
    const oct1 = { day: 1, date: new Date(2014, 9, 1) };
    const oct2 = { day: 2, date: new Date(2014, 9, 2) };
    expect(weekMonthLabels([
      [pad, pad, sep9, sep10, { day: 11, date: new Date(2014, 8, 11) }, { day: 12, date: new Date(2014, 8, 12) }, { day: 13, date: new Date(2014, 8, 13) }],
      [{ day: 28, date: new Date(2014, 8, 28) }, { day: 29, date: new Date(2014, 8, 29) }, { day: 30, date: new Date(2014, 8, 30) }, oct1, oct2, { day: 3, date: new Date(2014, 9, 3) }, { day: 4, date: new Date(2014, 9, 4) }],
      [{ day: 5, date: new Date(2014, 9, 5) }, { day: 6, date: new Date(2014, 9, 6) }, { day: 7, date: new Date(2014, 9, 7) }, { day: 8, date: new Date(2014, 9, 8) }, { day: 9, date: new Date(2014, 9, 9) }, { day: 10, date: new Date(2014, 9, 10) }, { day: 11, date: new Date(2014, 9, 11) }]
    ])).toEqual(['Sep', 'Oct', null]);
  });
});

import { gameInstanceKey, heatmapOptionPresence, heatmapYearRange, projectHeatmapRow, sameMembershipIds } from './heatmap-filters';

describe('heatmapYearRange', () => {
  const now = new Date(2026, 9, 14);
  it('starts at 2014 when D1 rows exist even if the earliest D1 game is later', () => {
    const years = heatmapYearRange([{ game: 'D1', period: '2017-03-01T00:00:00Z' }], now);
    expect(years[0]).toBe(2014);
    expect(years[years.length - 1]).toBe(2026);
    expect(years.length).toBe(13);
  });
  it('starts at 2017 for D2-only data', () => {
    expect(heatmapYearRange([{ game: 'D2', period: '2020-06-01T00:00:00Z' }], now)[0]).toBe(2017);
  });
  it('is empty without data', () => {
    expect(heatmapYearRange([], now)).toEqual([]);
  });
});

describe('gameInstanceKey', () => {
  it('separates D1 and D2 games that share an instance id', () => {
    const d1 = { game: 'D1', activityDetails: { instanceId: '6209109107' } };
    const d2 = { game: 'D2', activityDetails: { instanceId: '6209109107' } };
    expect(gameInstanceKey(d1)).not.toBe(gameInstanceKey(d2));
  });
  it('uses the fallback game, then D2, and blanks missing ids', () => {
    expect(gameInstanceKey({ activityDetails: { instanceId: 5 } }, 'D1')).toBe('D1|5');
    expect(gameInstanceKey({ activityDetails: { instanceId: 5 } })).toBe('D2|5');
    expect(gameInstanceKey({})).toBe('');
  });
});

describe('heatmap reload guard', () => {
  const rows = [xboxTitan, steamHunter];

  it('treats a new array with the same ids as unchanged', () => {
    expect(sameMembershipIds(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameMembershipIds(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameMembershipIds(['a'], ['a', 'b'])).toBe(false);
  });

  it('marks the same platform, character, and year options as heatmapHasActivity', () => {
    const platforms = heatmapOptionPresence(rows, { year: 2021 });
    const characters = heatmapOptionPresence(rows, { membershipType: 1, year: 2021 });
    const years = heatmapOptionPresence(rows, { membershipType: 1, characterKey: characterKey(xboxTitan) });
    expect(platforms.platforms.has(1)).toBe(heatmapHasActivity(rows, { membershipType: 1, year: 2021 }));
    expect(platforms.platforms.has(3)).toBe(heatmapHasActivity(rows, { membershipType: 3, year: 2021 }));
    expect(characters.characters.has(characterKey(steamHunter))).toBe(
      heatmapHasActivity(rows, { membershipType: 1, characterKey: characterKey(steamHunter), year: 2021 })
    );
    expect(years.years.has(2021)).toBe(heatmapHasActivity(rows, { membershipType: 1, characterKey: characterKey(xboxTitan), year: 2021 }));
    expect(years.years.has(2014)).toBe(heatmapHasActivity(rows, { membershipType: 1, characterKey: characterKey(xboxTitan), year: 2014 }));
  });

  it('does not copy a row that already has its class and platform', () => {
    const extra = { ...xboxTitan, extraField: 'keep-off-the-copy' };
    const same = projectHeatmapRow(extra, {}, new Map());
    expect(same).toBe(extra);
    const bare = {
      period: '2021-05-11T12:00:00Z',
      membershipId: '111',
      characterId: 'char-titan',
      game: 'D2' as const,
      values: xboxTitan.values,
      extraField: 'stored-only'
    };
    const projected = projectHeatmapRow(bare, {
      [characterKey(bare)]: { className: 'Titan', membershipType: 1 }
    }, new Map());
    expect(projected).not.toBe(bare);
    expect(projected.membershipType).toBe(1);
    expect(projected.characterClass).toBe('Titan');
    expect((projected as { extraField?: string }).extraField).toBeUndefined();
  });
});

import { buildMondayStartWeeks, HEATMAP_WEEKDAY_LABELS, mondayBasedWeekdayIndex } from './heatmap-filters';

describe('Monday-start heatmap weeks', () => {
  const pad = () => ({ day: 0, date: new Date(0), count: 0 });

  it('maps Monday to 0 and Sunday to 6', () => {
    // 2026-01-05 is Monday; 2026-01-11 is Sunday
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 5))).toBe(0);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 6))).toBe(1);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 7))).toBe(2);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 8))).toBe(3);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 9))).toBe(4);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 10))).toBe(5);
    expect(mondayBasedWeekdayIndex(new Date(2026, 0, 11))).toBe(6);
  });

  it('orders weekday header labels Monday through Sunday', () => {
    expect(HEATMAP_WEEKDAY_LABELS.map(w => w.short)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
    expect(HEATMAP_WEEKDAY_LABELS[0].label).toBe('Monday');
    expect(HEATMAP_WEEKDAY_LABELS[6].label).toBe('Sunday');
  });

  it('places a Sunday start in column 6 with 6 leading pads and Monday in the next week column 0', () => {
    // 2025-06-01 is Sunday, 2025-06-02 is Monday
    const weeks = buildMondayStartWeeks(
      new Date(2025, 5, 1),
      new Date(2025, 5, 2),
      d => ({ day: d.getDate(), date: d, count: d.getDate() * 10 }),
      pad
    );
    expect(weeks.length).toBe(2);
    expect(weeks[0].slice(0, 6).every(c => c.day === 0)).toBe(true);
    expect(weeks[0][6].day).toBe(1);
    expect(weeks[0][6].count).toBe(10);
    expect(weeks[1][0].day).toBe(2);
    expect(weeks[1][0].count).toBe(20);
    expect(weeks[1].slice(1).every(c => c.day === 0)).toBe(true);
  });

  it('starts with zero leading pads on a Monday', () => {
    // 2025-09-01 is Monday
    const weeks = buildMondayStartWeeks(
      new Date(2025, 8, 1),
      new Date(2025, 8, 7),
      d => ({ day: d.getDate(), date: d, count: 1 }),
      pad
    );
    expect(weeks.length).toBe(1);
    expect(weeks[0].map(c => c.day)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('anchors exact dates, counts, and month labels across month and year boundaries without off-by-one shifts', () => {
    // 2025-12-29 (Mon) .. 2026-01-04 (Sun) spans year boundary; 2026-01-01 is Thursday (index 3)
    const counts = new Map<string, number>([
      ['2025-12-29', 3],
      ['2025-12-31', 7],
      ['2026-01-01', 11],
      ['2026-01-04', 5],
      ['2026-02-28', 2],
      ['2026-03-01', 9],
    ]);
    const keyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const yearWeeks = buildMondayStartWeeks(
      new Date(2025, 11, 29),
      new Date(2026, 0, 4),
      d => ({ day: d.getDate(), date: d, count: counts.get(keyOf(d)) ?? 0 }),
      pad
    );
    expect(yearWeeks.length).toBe(1);
    expect(yearWeeks[0][0].day).toBe(29);
    expect(yearWeeks[0][0].count).toBe(3);
    expect(yearWeeks[0][2].day).toBe(31);
    expect(yearWeeks[0][2].count).toBe(7);
    expect(yearWeeks[0][3].day).toBe(1);
    expect(yearWeeks[0][3].date.getFullYear()).toBe(2026);
    expect(yearWeeks[0][3].count).toBe(11);
    expect(yearWeeks[0][6].day).toBe(4);
    expect(yearWeeks[0][6].count).toBe(5);
    expect(weekMonthLabels(yearWeeks)).toEqual(['Jan']);

    // 2026-02-26 (Thu) .. 2026-03-03 (Tue): 2026-02-28 is Sat (5), 2026-03-01 is Sun (6)
    const monthWeeks = buildMondayStartWeeks(
      new Date(2026, 1, 26),
      new Date(2026, 2, 3),
      d => ({ day: d.getDate(), date: d, count: counts.get(keyOf(d)) ?? 0 }),
      pad
    );
    expect(monthWeeks.length).toBe(2);
    expect(monthWeeks[0].map(c => c.day)).toEqual([0, 0, 0, 26, 27, 28, 1]);
    expect(monthWeeks[0][5].count).toBe(2);
    expect(monthWeeks[0][6].count).toBe(9);
    expect(monthWeeks[1].map(c => c.day)).toEqual([2, 3, 0, 0, 0, 0, 0]);
    expect(weekMonthLabels(monthWeeks)).toEqual(['Mar', null]);

    // Every non-pad cell's weekday column matches mondayBasedWeekdayIndex(cell.date)
    for (const week of [...yearWeeks, ...monthWeeks]) {
      week.forEach((cell, col) => {
        if (cell.day > 0) {
          expect(mondayBasedWeekdayIndex(cell.date)).toBe(col);
        }
      });
    }
  });
});
