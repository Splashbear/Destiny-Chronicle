import {
  buildCareerCompactLine,
  compactCareerHoursLabel,
  pickTodayFeaturedMoment,
  summarizeTodayCard,
} from './today-card';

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

  it('buildCareerCompactLine stays — while loading', () => {
    expect(
      buildCareerCompactLine({
        hoursLabel: '—',
        gamesLabel: '—',
        sealsLabel: '—',
      })
    ).toBe('—');
  });

  it('summarizeTodayCard counts activities and years', () => {
    const summary = summarizeTodayCard(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2025,
              typeGroups: [{ name: 'Raid', activities: [{}, {}] }],
            },
            {
              year: 2024,
              typeGroups: [{ name: 'Strike', activities: [{}] }],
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

  it('pickTodayFeaturedMoment prefers raids', () => {
    const featured = pickTodayFeaturedMoment(
      [
        {
          game: 'D2',
          yearGroups: [
            {
              year: 2025,
              typeGroups: [
                { name: 'Patrol', activities: [{ period: '2025-01-01T00:00:00Z' }] },
                {
                  name: 'Raid',
                  activities: [{ period: '2025-01-01T05:34:00Z', activityDetails: { referenceId: 1 } }],
                },
              ],
            },
          ],
        },
      ],
      {
        getActivityName: () => 'Last Wish',
        getActivityType: () => 'Raid',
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
});
