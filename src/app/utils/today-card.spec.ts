import {
  buildCareerCompactLine,
  compactCareerHoursLabel,
  mobileAccountChipTrackKey,
  pickTodayFeaturedMoment,
  summarizeActivityYearHeading,
  summarizeTodayCard,
  dedupeTodayYearChips,
  todayYearChipTrackKey,
} from './today-card';
import { anniversaryPlatformKindLabel } from './anniversary-first-label';

describe('today-card helpers', () => {
  it('compactCareerHoursLabel drops minutes', () => {
    expect(compactCareerHoursLabel('5993h 18m')).toBe('5993h');
    expect(compactCareerHoursLabel('≥ 100h 00m')).toBe('≥ 100h');
    expect(compactCareerHoursLabel('—')).toBe('—');
  });

  it('buildCareerCompactLine formats career line', () => {
    expect(
      buildCareerCompactLine({
        hoursLabel: '5993h 18m',
        gamesLabel: '21,275',
        sealsLabel: '148',
      })
    ).toBe('5993h · 21,275 games · 148 seals');
  });

  it('buildCareerCompactLine stays — while loading and never flashes 0 games', () => {
    expect(
      buildCareerCompactLine({
        hoursLabel: '—',
        gamesLabel: '—',
        sealsLabel: '—',
        statsPending: true,
      })
    ).toBe('—');
    expect(
      buildCareerCompactLine({
        hoursLabel: '—',
        gamesLabel: '0',
        sealsLabel: '0',
        statsPending: true,
      })
    ).toBe('—');
    expect(
      buildCareerCompactLine({
        hoursLabel: '10h 00m',
        gamesLabel: '0',
        sealsLabel: '1',
        statsPending: false,
      })
    ).toBe('—');
  });

  it('buildCareerCompactLine does not mix real hours with incomplete games/seals', () => {
    expect(
      buildCareerCompactLine({
        hoursLabel: '4418h 36m',
        gamesLabel: '—',
        sealsLabel: '0',
        statsPending: false,
      })
    ).toBe('—');
    expect(
      buildCareerCompactLine({
        hoursLabel: '4418h 36m',
        gamesLabel: '—',
        sealsLabel: '74',
        statsPending: false,
      })
    ).toBe('—');
    expect(
      buildCareerCompactLine({
        hoursLabel: '4418h 36m',
        gamesLabel: '17,693',
        sealsLabel: '74',
        statsPending: false,
      })
    ).toBe('4418h · 17,693 games · 74 seals');
  });

  it('summarizeActivityYearHeading counts and summarizes type groups', () => {
    const meta = summarizeActivityYearHeading({
      year: 2017,
      typeGroups: [
        { name: '1AU', activities: [{}] },
        { name: 'Larceny', activities: [{}, {}, {}] },
        { name: 'Other', activities: [{}, {}, {}, {}, {}] },
      ],
    });
    expect(meta.count).toBe(9);
    expect(meta.line).toBe('1AU · Larceny ×3');
  });

  it('summarizeTodayCard counts activities and years', () => {
    const summary = summarizeTodayCard(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2025,
              typeGroups: [{ name: 'Last Wish', type: 'Raid', activities: [{}, {}] }],
            },
            {
              year: 2024,
              typeGroups: [{ name: 'Strike', type: 'Strike', activities: [{}] }],
            },
          ],
        },
      ],
      13 * 3600 + 47 * 60,
      (s) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
    );
    expect(summary.activityCount).toBe(3);
    expect(summary.yearCount).toBe(2);
    expect(summary.durationLabel).toContain('13h');
  });

  it('pickTodayFeaturedMoment prefers raids over patrols', () => {
    const featured = pickTodayFeaturedMoment(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2025,
              typeGroups: [
                {
                  name: 'Cosmodrome',
                  type: 'Patrol',
                  activities: [{ period: '2025-01-01T00:00:00Z' }],
                },
                {
                  name: 'Last Wish',
                  type: 'Raid',
                  activities: [
                    { period: '2025-01-01T05:34:00Z', activityDetails: { referenceId: 1 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
      {
        getActivityName: () => 'Last Wish',
        getActivityType: (_a, _d1) => 'Raid',
        formatTime: () => '12:34 AM',
        resolveThumb: () => 'https://example.com/lw.jpg',
        playerName: 'splashbear',
      }
    );
    expect(featured?.name).toBe('Last Wish');
    expect(featured?.kind).toBe('RAID');
    expect(featured?.game).toBe('D2');
    expect(featured?.thumbUrl).toContain('lw.jpg');
  });

  it('pickTodayFeaturedMoment prefers first/flawless when no raid', () => {
    const featured = pickTodayFeaturedMoment(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2024,
              typeGroups: [
                {
                  name: 'Strike',
                  type: 'Strike',
                  activities: [
                    { period: '2024-01-01T01:00:00Z', activityDetails: { instanceId: 'a' } },
                    {
                      period: '2024-01-01T02:00:00Z',
                      activityDetails: { instanceId: 'b' },
                      isFlawless: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      {
        getActivityName: (a) =>
          a.activityDetails?.instanceId === 'b' ? 'Flawless Strike' : 'Strike',
        getActivityType: () => 'Strike',
        formatTime: () => '2:00 AM',
        resolveThumb: () => null,
        isFirstOrFlawless: (a) => !!a.isFlawless || a.activityDetails?.instanceId === 'b',
      }
    );
    expect(featured?.name).toBe('Flawless Strike');
    expect(featured?.kind).toBe('FLAWLESS');
  });

  it('pickTodayFeaturedMoment names the platform when the first is platform-only', () => {
    const featured = pickTodayFeaturedMoment(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2018,
              typeGroups: [
                {
                  name: 'The Shattered Throne',
                  type: 'Dungeon',
                  activities: [{ period: '2018-12-24T18:00:00', activityDetails: { instanceId: 'throne-xbox' } }],
                },
              ],
            },
          ],
        },
      ],
      {
        getActivityName: () => 'The Shattered Throne',
        getActivityType: () => 'Dungeon',
        formatTime: () => '6:55 PM',
        resolveThumb: () => null,
        isFirstOrFlawless: () => true,
        firstKindLabel: () => 'DUNGEON FIRST ON XBOX',
      }
    );
    expect(featured?.kind).toBe('DUNGEON FIRST ON XBOX');
  });

  it('pickTodayFeaturedMoment labels only the matching game when D1 and D2 share an instance ID', () => {
    const sharedId = '9001';
    const firsts = [
      {
        game: 'D1',
        instanceId: sharedId,
        type: 'guardian-first',
        first: { type: 'raid' },
        firstScope: 'overall' as const,
        platform: 'PlayStation',
      },
      {
        game: 'D2',
        instanceId: sharedId,
        type: 'guardian-first',
        first: { type: 'dungeon' },
        firstScope: 'platform' as const,
        platform: 'Xbox',
      },
    ];
    const label = (activity: { activityDetails?: { instanceId?: string } }, isD1: boolean) =>
      anniversaryPlatformKindLabel(firsts, activity.activityDetails?.instanceId, isD1);
    const opts = {
      getActivityName: (_a: unknown, isD1: boolean) => (isD1 ? 'Vault of Glass' : 'The Shattered Throne'),
      getActivityType: (_a: unknown, isD1: boolean) => (isD1 ? 'Raid' : 'Dungeon'),
      formatTime: () => '6:55 PM',
      resolveThumb: () => null,
      isFirstOrFlawless: () => true,
      firstKindLabel: label,
    };
    const d1 = pickTodayFeaturedMoment(
      [{
        game: 'D1',
        yearGroups: [{
          year: 2015,
          typeGroups: [{
            name: 'Vault of Glass',
            type: 'Raid',
            activities: [{ period: '2015-06-29T18:00:00', activityDetails: { instanceId: sharedId } }],
          }],
        }],
      }],
      opts
    );
    const d2 = pickTodayFeaturedMoment(
      [{
        game: 'D2',
        yearGroups: [{
          year: 2018,
          typeGroups: [{
            name: 'The Shattered Throne',
            type: 'Dungeon',
            activities: [{ period: '2018-12-24T18:00:00', activityDetails: { instanceId: sharedId } }],
          }],
        }],
      }],
      opts
    );
    expect(d1?.kind).not.toBe('DUNGEON FIRST ON XBOX');
    expect(d2?.kind).toBe('DUNGEON FIRST ON XBOX');
  });

  it('todayYearChipTrackKey is stable across rebuilt objects (iOS tap needs the same DOM node)', () => {
    const a = { year: 2025, game: 'D2' as const, season: null, line: 'x' };
    const b = { year: 2025, game: 'D2' as const, season: null, line: 'x' };
    expect(a).not.toBe(b);
    expect(todayYearChipTrackKey(a)).toBe(todayYearChipTrackKey(b));
    expect(todayYearChipTrackKey({ year: 2025, game: 'D1' })).toBe(todayYearChipTrackKey(a));
  });

  it('dedupes Today-card chips by year without dropping the first game card', () => {
    const chips = dedupeTodayYearChips([
      { year: 2025, game: 'D2' as const },
      { year: 2018, game: 'D2' as const },
      { year: 2018, game: 'D1' as const },
      { year: 2015, game: 'D1' as const },
    ]);
    expect(chips.map((c) => `${c.game}-${c.year}`)).toEqual(['D2-2025', 'D2-2018', 'D1-2015']);
  });

  it('mobileAccountChipTrackKey prefers accountKey and falls back to index', () => {
    expect(mobileAccountChipTrackKey({ accountKey: 'steam-1' }, 3)).toBe('steam-1');
    expect(mobileAccountChipTrackKey({}, 3)).toBe('idx-3');
  });
});
