import { buildHeatmapYearColumnsLean } from './heatmap-year-columns';

describe('buildHeatmapYearColumnsLean', () => {
  it('tags a D1-only year as D1, not D2', () => {
    const cols = buildHeatmapYearColumnsLean(
      [2015],
      [
        {
          period: '2015-06-01T12:00:00Z',
          game: 'D1',
          values: { timePlayedSeconds: { basic: { value: 3600 } } },
        },
      ]
    );
    expect(cols.length).toBe(1);
    expect(cols[0].name).toBe('2015');
    expect(cols[0].game).toBe('D1');
    expect(cols[0].totalActivities).toBe(1);
    expect(cols[0].totalTime).toBe(3600);
    expect(cols.every(c => c.game !== 'D2')).toBe(true);
  });

  it('emits separate D1 and D2 columns for the same calendar year', () => {
    const cols = buildHeatmapYearColumnsLean(
      [2017],
      [
        {
          period: '2017-03-01T12:00:00Z',
          game: 'D1',
          values: { timePlayedSeconds: { basic: { value: 7200 } } },
        },
        {
          period: '2017-10-01T12:00:00Z',
          game: 'D2',
          values: { timePlayedSeconds: { basic: { value: 1800 } } },
        },
      ]
    );
    expect(cols.map(c => c.game).sort()).toEqual(['D1', 'D2']);
    const d1 = cols.find(c => c.game === 'D1');
    const d2 = cols.find(c => c.game === 'D2');
    expect(d1?.totalTime).toBe(7200);
    expect(d2?.totalTime).toBe(1800);
  });

  it('never merges D1 hours into a D2-tagged column', () => {
    const cols = buildHeatmapYearColumnsLean(
      [2016, 2018],
      [
        {
          period: '2016-05-01T12:00:00Z',
          game: 'D1',
          values: { timePlayedSeconds: { basic: { value: 5000 } } },
        },
        {
          period: '2018-05-01T12:00:00Z',
          game: 'D2',
          values: { timePlayedSeconds: { basic: { value: 9000 } } },
        },
      ]
    );
    expect(cols.find(c => c.name === '2016')?.game).toBe('D1');
    expect(cols.find(c => c.name === '2018')?.game).toBe('D2');
    expect(cols.some(c => c.game === 'D2' && c.totalTime === 5000)).toBe(false);
  });
});
