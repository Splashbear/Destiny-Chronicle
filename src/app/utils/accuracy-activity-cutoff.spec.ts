import {
  activityStartMissing,
  activityStartedBefore,
  filterActivitiesStartedBefore,
  partnersBeforeCutoff,
} from './accuracy-activity-cutoff';

describe('accuracy activity cutoff', () => {
  const cutoff = '2026-12-27T03:23:02.000Z';

  it('keeps games that started before the cutoff and drops the cutoff instant', () => {
    expect(activityStartedBefore({ period: '2026-12-27T03:23:01Z' }, cutoff)).toBe(true);
    expect(activityStartedBefore({ period: '2026-12-27T03:23:02Z' }, cutoff)).toBe(false);
    expect(activityStartedBefore({ period: '2026-12-27T03:44:40Z' }, cutoff)).toBe(false);
    expect(activityStartedBefore({ period: '' }, cutoff)).toBe(true);
    expect(activityStartMissing({ period: '' })).toBe(true);
    expect(activityStartMissing({ period: 'not-a-date' })).toBe(true);
    expect(activityStartMissing({ period: '2026-12-27T03:23:01Z' })).toBe(false);
  });

  it('filters a mixed list only when a cutoff is set', () => {
    const rows = [
      { period: '2026-12-26T18:00:00Z', id: 'old' },
      { period: '2026-12-27T03:23:02Z', id: 'new' },
    ];
    expect(filterActivitiesStartedBefore(rows, cutoff).map((r) => r.id)).toEqual(['old']);
    expect(filterActivitiesStartedBefore(rows, undefined).map((r) => r.id)).toEqual(['old', 'new']);
  });

  it('subtracts a post-cutoff roster only after Played With has ingested it', () => {
    const next = partnersBeforeCutoff(
      [
        {
          membershipId: '1',
          displayName: 'KaiserHughes',
          activitiesTogether: 1557,
          lastPlayedTogether: '2026-12-27T03:44:40Z',
        },
        {
          membershipId: '2',
          displayName: 'TheYevinn',
          activitiesTogether: 1666,
          lastPlayedTogether: '2026-12-20T05:36:58Z',
        },
        {
          membershipId: '3',
          displayName: 'SoloOnly',
          activitiesTogether: 1,
          lastPlayedTogether: '2026-12-27T03:32:02Z',
        },
      ],
      [
        { period: '2026-12-27T03:32:02Z', membershipIds: ['3'] },
        { period: '2026-12-27T03:44:40Z', membershipIds: ['1'] },
        { period: '2026-12-27T04:53:42Z', membershipIds: ['1'] },
      ]
    );
    expect(next).toEqual([
      { membershipId: '1', displayName: 'KaiserHughes', activitiesTogether: 1556 },
      { membershipId: '2', displayName: 'TheYevinn', activitiesTogether: 1666 },
    ]);
  });
});
