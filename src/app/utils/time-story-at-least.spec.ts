import { ACTIVITY_DURATION_CAP_SECONDS } from './activity-duration-seconds';
import { buildTimeStoryByYear, timeStoryGroupTable } from './time-story-by-year';
import { buildTimeStoryEras, formatTimeStoryEraHours, formatTimeStoryEraLabel } from './time-story-eras';

describe('Time Story duration-cap at-least labeling', () => {
  it('flags eras with a capped row and leaves uncapped eras unchanged', () => {
    const eras = buildTimeStoryEras(
      [
        { game: 'D2', period: '2023-06-19T22:50:33Z', activityHash: '1', timeSeconds: ACTIVITY_DURATION_CAP_SECONDS },
        { game: 'D2', period: '2023-06-20T12:00:00Z', activityHash: '2', timeSeconds: 36000 },
        { game: 'D2', period: '2022-03-01T12:00:00Z', activityHash: '3', timeSeconds: 7200 },
      ],
      {
        timeZone: 'UTC',
        resolveActivityName: (_game, hash) =>
          hash === '1' ? 'Duality' : hash === '2' ? 'Ghosts of the Deep' : 'Vow of the Disciple',
      }
    );

    const deep = eras.find(e => e.eraName === 'Season of the Deep');
    expect(deep?.atLeast).toBeTrue();
    expect(deep?.hoursLabel).toBe('at least 10h');
    expect(deep?.label).toBe('Season of the Deep · Ghosts of the Deep · at least 10h');

    const wq = eras.find(e => e.eraName === 'Witch Queen');
    expect(wq?.atLeast).toBeUndefined();
    expect(wq?.hoursLabel).toBe('2h');
    expect(wq?.label).toBe('Witch Queen · Vow of the Disciple · 2h');

    expect(formatTimeStoryEraHours(1800, { atLeast: true })).toBe('at least 30m');
    expect(formatTimeStoryEraLabel('Era', 'Raid', 3600)).toBe('Era · Raid · 1h');
  });

  it('propagates atLeast to year bars, groups, total, and group table when capped', () => {
    const result = buildTimeStoryByYear(
      [
        { period: '2023-06-19T22:50:33Z', timeSeconds: ACTIVITY_DURATION_CAP_SECONDS, activity: { group: 'dungeons' } },
        { period: '2023-07-01T10:00:00Z', timeSeconds: 3600, activity: { group: 'raids' } },
        { period: '2022-03-01T10:00:00Z', timeSeconds: 7200, activity: { group: 'dungeons' } },
      ],
      (a: { group: string }) => a.group,
      'UTC'
    );

    expect(result.atLeast).toBeTrue();
    expect(result.totalSeconds).toBe(ACTIVITY_DURATION_CAP_SECONDS + 3600 + 7200);

    const y2023 = result.years.find(y => y.year === 2023)!;
    expect(y2023.atLeast).toBeTrue();
    expect(y2023.groups.find(g => g.group === 'dungeons')?.atLeast).toBeTrue();
    expect(y2023.groups.find(g => g.group === 'raids')?.atLeast).toBeUndefined();

    const y2022 = result.years.find(y => y.year === 2022)!;
    expect(y2022.atLeast).toBeUndefined();
    expect(y2022.groups.find(g => g.group === 'dungeons')?.atLeast).toBeUndefined();

    const allTable = timeStoryGroupTable(result, 'all');
    expect(allTable.atLeast).toBeTrue();
    expect(allTable.rows.find(r => r.group === 'dungeons')?.atLeast).toBeTrue();
    expect(allTable.rows.find(r => r.group === 'raids')?.atLeast).toBeUndefined();

    const table2022 = timeStoryGroupTable(result, 2022);
    expect(table2022.atLeast).toBeUndefined();
  });

  it('leaves atLeast unset when all rows are uncapped', () => {
    const result = buildTimeStoryByYear(
      [{ period: '2024-01-01T00:00:00Z', timeSeconds: 32766, activity: { group: 'raids' } }],
      (a: { group: string }) => a.group,
      'UTC'
    );
    expect(result.atLeast).toBeUndefined();
    expect(result.years[0].atLeast).toBeUndefined();
  });
});
