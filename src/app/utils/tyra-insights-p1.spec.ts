import {
  selectClosestUnearnedSealInsight,
  selectFirstClearWithTopFireteammateInsight,
  selectFirstTogetherOnDayOneInsight,
  selectHeaviestSeasonHoursVsDaysInsight,
  selectMissingMedalInSetInsight,
  selectPlayedWithSplitLeadInsight,
  selectSameCalendarDayFirstsGapInsight,
  selectTallestYearInsight,
} from './tyra-insights-p1';
import { collectTyraInsights, pickTyraInsights } from './tyra-insights';

describe('tyra insights P1', () => {
  describe('same-calendar-day firsts gap', () => {
    it('fires when the later activity is the first of its kind (raid → first dungeon)', () => {
      const line = selectSameCalendarDayFirstsGapInsight([
        { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-11-10' },
        { name: 'Last Wish', kind: 'raid', game: 'D2', date: '2018-09-14' },
        { name: 'The Shattered Throne', kind: 'dungeon', game: 'D2', date: '2018-11-10' },
      ]);
      expect(line?.lineId).toBe(55);
      expect(line?.exactYearGap).toBe(true);
      expect(line?.text).toContain('Your first dungeon on file, The Shattered Throne');
      expect(line?.text).toContain('Leviathan');
      expect(line?.text).not.toContain('Last Wish');
    });

    it('stays silent when later is not the first raid/dungeon on file (Datto Crota case)', () => {
      // Firsts dates from Datto#6446 Guardian Firsts (screenshot) + Throne from the bad Tyra line.
      const dattoFirsts = [
        { name: 'Leviathan', kind: 'raid' as const, game: 'D2' as const, date: '2017-09-13' },
        { name: 'Eater of Worlds', kind: 'raid' as const, game: 'D2' as const, date: '2017-12-08' },
        { name: 'Last Wish', kind: 'raid' as const, game: 'D2' as const, date: '2018-09-14' },
        { name: 'The Shattered Throne', kind: 'dungeon' as const, game: 'D2' as const, date: '2018-09-25' },
        { name: 'Scourge of the Past', kind: 'raid' as const, game: 'D2' as const, date: '2018-12-07' },
        { name: 'Crown of Sorrow', kind: 'raid' as const, game: 'D2' as const, date: '2019-06-04' },
        { name: 'Garden of Salvation', kind: 'raid' as const, game: 'D2' as const, date: '2019-10-05' },
        { name: 'Deep Stone Crypt', kind: 'raid' as const, game: 'D2' as const, date: '2020-11-21' },
        { name: 'Vault of Glass', kind: 'raid' as const, game: 'D2' as const, date: '2021-05-22' },
        { name: 'Vow of the Disciple', kind: 'raid' as const, game: 'D2' as const, date: '2022-03-05' },
        { name: "King's Fall", kind: 'raid' as const, game: 'D2' as const, date: '2022-08-26' },
        { name: "Crota's End", kind: 'raid' as const, game: 'D2' as const, date: '2023-09-25' },
      ];
      const line = selectSameCalendarDayFirstsGapInsight(dattoFirsts);
      expect(line).toBeNull();
      expect(line?.text || '').not.toContain("Crota's End");
      expect(line?.text || '').not.toMatch(/first raid on file/i);
    });

    it('stays silent for a later raid that is not the first raid (Leviathan → Last Wish)', () => {
      expect(
        selectSameCalendarDayFirstsGapInsight([
          { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-09-13' },
          { name: 'Last Wish', kind: 'raid', game: 'D2', date: '2018-09-13' },
        ])
      ).toBeNull();
    });

    it('stays silent on same activity or missing dates', () => {
      expect(
        selectSameCalendarDayFirstsGapInsight([
          { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-09-13' },
          { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2018-09-13' },
        ])
      ).toBeNull();
      expect(
        selectSameCalendarDayFirstsGapInsight([
          { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-09-13' },
        ])
      ).toBeNull();
    });

    it('does not merge D1 and D2', () => {
      expect(
        selectSameCalendarDayFirstsGapInsight([
          { name: 'Vault of Glass', kind: 'raid', game: 'D1', date: '2014-09-16' },
          { name: 'Vault of Glass', kind: 'raid', game: 'D2', date: '2021-09-16' },
        ])
      ).toBeNull();
    });

    it('keeps D2 lines D2-only; D1 raid→raid stays silent when later is not first raid', () => {
      // D1 has no dungeons in firstsLean — two raids on the same MD cannot satisfy
      // "later is the first raid on file" when an earlier raid exists.
      expect(
        selectSameCalendarDayFirstsGapInsight([
          { name: "Crota's End", kind: 'raid', game: 'D1', date: '2014-12-09' },
          { name: "King's Fall", kind: 'raid', game: 'D1', date: '2015-12-09' },
        ])
      ).toBeNull();

      const d2 = selectSameCalendarDayFirstsGapInsight([
        { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-11-10' },
        { name: 'The Shattered Throne', kind: 'dungeon', game: 'D2', date: '2018-11-10' },
      ]);
      expect(d2?.lineId).toBe(55);
      expect(d2?.text).toMatch(/\bD2\b|Destiny 2/);
      expect(d2?.text).not.toMatch(/\bD1\b|Destiny 1/);
    });
  });

  describe('first-clear with top fireteammate', () => {
    it('requires exact display-name match', () => {
      const partners = [
        { displayName: 'Ally', activitiesTogether: 50 },
        { displayName: 'Backup', activitiesTogether: 20 },
      ];
      expect(
        selectFirstClearWithTopFireteammateInsight(
          [
            {
              name: 'Last Wish',
              kind: 'raid',
              game: 'D2',
              date: '2018-09-14',
              fireteamNames: ['Luna'],
            },
          ],
          partners
        )
      ).toBeNull();
      const hit = selectFirstClearWithTopFireteammateInsight(
        [
          {
            name: 'Last Wish',
            kind: 'raid',
            game: 'D2',
            date: '2018-09-14',
            fireteamNames: ['Ally', 'Other'],
          },
        ],
        partners
      );
      expect(hit?.lineId).toBe(56);
      expect(hit?.text).toContain('Ally');
      expect(hit?.text).toContain('1st');
    });
  });

  describe('tallest year', () => {
    const bar = (year: number, hours: number) => ({
      year,
      seconds: hours * 3600,
      games: Math.max(1, Math.round(hours / 2)),
      groups: [],
    });

    it('names the runner-up when the lead is under 1.25×', () => {
      const line = selectTallestYearInsight(
        {
          D2: {
            years: [bar(2020, 100), bar(2021, 90), bar(2022, 80)],
          },
        },
        new Date('2026-12-06T12:00:00Z')
      );
      expect(line?.lineId).toBe(57);
      expect(line?.text).toContain('2020');
      expect(line?.text).toContain('2021');
    });

    it('stays silent with fewer than 3 complete years or a tie', () => {
      expect(
        selectTallestYearInsight(
          { D2: { years: [bar(2020, 100), bar(2021, 90)] } },
          new Date('2026-12-06T12:00:00Z')
        )
      ).toBeNull();
      expect(
        selectTallestYearInsight(
          {
            D2: {
              years: [bar(2020, 100), bar(2021, 100), bar(2022, 80)],
            },
          },
          new Date('2026-12-06T12:00:00Z')
        )
      ).toBeNull();
    });

    it('never uses the incomplete current year', () => {
      expect(
        selectTallestYearInsight(
          {
            D2: {
              years: [bar(2026, 500), bar(2024, 100), bar(2023, 90), bar(2022, 80)],
            },
          },
          new Date('2026-12-06T12:00:00Z')
        )?.text
      ).not.toContain('2026');
    });
  });

  describe('heaviest season hours vs days', () => {
    it('requires different hours and days leaders', () => {
      const seasons = [
        { name: 'Season A', game: 'D2' as const, totalTime: 100 * 3600, daysPlayed: 10, totalActivities: 5 },
        { name: 'Season B', game: 'D2' as const, totalTime: 50 * 3600, daysPlayed: 40, totalActivities: 5 },
        { name: 'Season C', game: 'D2' as const, totalTime: 40 * 3600, daysPlayed: 12, totalActivities: 5 },
      ];
      const line = selectHeaviestSeasonHoursVsDaysInsight(seasons);
      expect(line?.lineId).toBe(58);
      expect(line?.splitLead).toBe(true);
      expect(line?.text).toContain('Season A');
      expect(line?.text).toContain('Season B');
    });

    it('stays silent when the same season leads both', () => {
      expect(
        selectHeaviestSeasonHoursVsDaysInsight([
          { name: 'A', game: 'D2', totalTime: 100 * 3600, daysPlayed: 50, totalActivities: 5 },
          { name: 'B', game: 'D2', totalTime: 40 * 3600, daysPlayed: 10, totalActivities: 5 },
          { name: 'C', game: 'D2', totalTime: 30 * 3600, daysPlayed: 8, totalActivities: 5 },
        ])
      ).toBeNull();
    });
  });

  describe('closest unearned seal', () => {
    it('picks unique max percent ≥ 50 among unearned', () => {
      const line = selectClosestUnearnedSealInsight([
        { name: 'Unbroken', completed: false, progressPercent: 89 },
        { name: 'Flawless', completed: false, progressPercent: 40 },
        { name: 'Done', completed: true, progressPercent: 100 },
        // Owned seal with leftover % must never win (regression for Elephantking Unbroken).
        { name: 'Ghost Writer', completed: true, progressPercent: 99 },
      ]);
      expect(line?.lineId).toBe(59);
      expect(line?.text).toContain('Unbroken');
      expect(line?.text).toContain('89%');
    });

    it('stays silent on ties or missing percents', () => {
      expect(
        selectClosestUnearnedSealInsight([
          { name: 'A', completed: false, progressPercent: 80 },
          { name: 'B', completed: false, progressPercent: 80 },
        ])
      ).toBeNull();
      expect(
        selectClosestUnearnedSealInsight([{ name: 'A', completed: false, progressPercent: null }])
      ).toBeNull();
    });
  });

  describe('played-with split lead', () => {
    it('fires when games and time leaders differ', () => {
      const line = selectPlayedWithSplitLeadInsight([
        { displayName: 'GamesLead', activitiesTogether: 40, timeTogetherSeconds: 10 * 3600 },
        { displayName: 'TimeLead', activitiesTogether: 25, timeTogetherSeconds: 30 * 3600 },
      ]);
      expect(line?.lineId).toBe(60);
      expect(line?.text).toContain('GamesLead');
      expect(line?.text).toContain('TimeLead');
      expect(line?.splitLead).toBe(true);
    });

    it('stays silent when the same person leads both', () => {
      expect(
        selectPlayedWithSplitLeadInsight([
          { displayName: 'Solo', activitiesTogether: 40, timeTogetherSeconds: 30 * 3600 },
          { displayName: 'Other', activitiesTogether: 10, timeTogetherSeconds: 5 * 3600 },
        ])
      ).toBeNull();
    });
  });

  describe('first-together on day one', () => {
    it('lists partners sharing the D2 first-ever day', () => {
      const line = selectFirstTogetherOnDayOneInsight(
        [
          { displayName: 'A', activitiesTogether: 30, firstPlayedTogether: '2017-09-06' },
          { displayName: 'B', activitiesTogether: 20, firstPlayedTogether: '2017-09-06' },
          { displayName: 'C', activitiesTogether: 10, firstPlayedTogether: '2018-01-01' },
        ],
        [{ game: 'D2', name: 'Homecoming', date: '2017-09-06' }]
      );
      expect(line?.lineId).toBe(61);
      expect(line?.text).toContain('A');
      expect(line?.text).toContain('B');
    });

    it('stays silent without a D2 first-ever date', () => {
      expect(
        selectFirstTogetherOnDayOneInsight(
          [{ displayName: 'A', activitiesTogether: 30, firstPlayedTogether: '2017-09-06' }],
          []
        )
      ).toBeNull();
    });
  });

  describe('missing medal in set', () => {
    it('fires when exactly one medal is missing in a subtype of ≥5', () => {
      const medals = [
        { name: 'M1', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
        { name: 'M2', count: 2, modeGroup: 'Crucible', subtype: 'Combat' },
        { name: 'M3', count: 3, modeGroup: 'Crucible', subtype: 'Combat' },
        { name: 'M4', count: 4, modeGroup: 'Crucible', subtype: 'Combat' },
        { name: 'Missing', count: 0, modeGroup: 'Crucible', subtype: 'Combat' },
      ];
      const line = selectMissingMedalInSetInsight(medals);
      expect(line?.lineId).toBe(62);
      expect(line?.text).toContain('Missing');
      expect(line?.text).toContain('4 of 5');
    });

    it('stays silent when more than one is missing or the set is complete', () => {
      expect(
        selectMissingMedalInSetInsight([
          { name: 'M1', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M2', count: 0, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M3', count: 0, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M4', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M5', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
        ])
      ).toBeNull();
      expect(
        selectMissingMedalInSetInsight([
          { name: 'M1', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M2', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M3', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M4', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
          { name: 'M5', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
        ])
      ).toBeNull();
    });
  });

  describe('picker surprise × size', () => {
    it('prefers higher surprise×size and stays silent on empty pool', () => {
      expect(pickTyraInsights([], { seed: 'a|b|c', max: 1 })).toEqual([]);
      const pool = collectTyraInsights({
        pending: false,
        titlesLean: [
          { name: 'Unbroken', completed: false, progressPercent: 95 },
          { name: 'Other', completed: false, progressPercent: 60 },
        ],
      });
      const picked = pickTyraInsights(pool, { seed: 'x|y|titles', max: 1 });
      expect(picked.length).toBe(1);
      expect(picked[0].lineId).toBe(59);
    });

    it('skips seen fact ids', () => {
      const pool = collectTyraInsights({
        pending: false,
        titlesLean: [
          { name: 'Unbroken', completed: false, progressPercent: 95 },
          { name: 'Other', completed: false, progressPercent: 60 },
        ],
      });
      const factId = pool[0]?.factId;
      expect(factId).toBeTruthy();
      expect(
        pickTyraInsights(pool, { seed: 's', seenFactIds: [factId!], max: 1 })
      ).toEqual([]);
    });
  });
});
