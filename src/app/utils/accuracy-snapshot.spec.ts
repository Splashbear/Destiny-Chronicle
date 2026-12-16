import {
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_JOURNAL_DATES,
  ACCURACY_SNAPSHOT_VERSION,
  canonicalAccuracySnapshot,
  diffAccuracySnapshots,
  type AccuracySnapshot,
} from './accuracy-snapshot';

function sample(overrides: Partial<AccuracySnapshot> = {}): AccuracySnapshot {
  const account = ACCURACY_FIXTURE_ACCOUNTS[0];
  const journalCounts: Record<string, number> = {};
  for (const d of ACCURACY_JOURNAL_DATES) journalCounts[d] = 0;
  journalCounts['2024-04-23'] = 12;

  return {
    version: ACCURACY_SNAPSHOT_VERSION,
    label: 'test',
    source: 'local',
    baseUrl: 'http://localhost:4200',
    capturedAt: '2026-12-15T00:00:00.000Z',
    loadTimeMs: 12345,
    accounts: [
      {
        key: account.key,
        game: account.game,
        membershipId: account.membershipId,
        membershipType: account.membershipType,
        totalActivities: 100,
        cardTotalTimeSeconds: 3600,
        totalSeals: 2,
        activityTypeCounts: { raid: 10, strike: 20 },
        firstsCount: 3,
        firstsTop10: [
          { name: 'Last Wish', type: 'raid', completionDate: '2018-11-17', referenceId: '1' },
        ],
        breakdownRowCount: 5,
        breakdownTotalCount: 50,
        d1MedalCount: null,
        journalCounts,
      },
    ],
    aggregate: {
      totalActivities: 100,
      timeInActivitiesSeconds: 3500,
      bungiePlayedSeconds: 3600,
      sealCount: 2,
      perTypeCounts: { raid: 10, strike: 20 },
    },
    tabsNonEmpty: {
      activities: true,
      firsts: true,
      breakdown: true,
      titles: true,
      playedWith: false,
      tyra: true,
    },
    ...overrides,
  };
}

describe('accuracy-snapshot', () => {
  it('lists the standard 6 accounts', () => {
    expect(ACCURACY_FIXTURE_ACCOUNTS.length).toBe(6);
    expect(ACCURACY_FIXTURE_ACCOUNTS.map((a) => a.key)).toEqual([
      'd2-xbox-splashbear',
      'd2-psn-splashbear',
      'd2-steam-splashbear',
      'd1-xbox-splashbear',
      'd1-psn-splashbear',
      'd1-psn-puddlecubs',
    ]);
  });

  it('canonical form ignores load time and capture stamp', () => {
    const a = sample({ loadTimeMs: 1, capturedAt: '2020-01-01T00:00:00.000Z' });
    const b = sample({ loadTimeMs: 99999, capturedAt: '2099-01-01T00:00:00.000Z' });
    expect(diffAccuracySnapshots(a, b)).toEqual([]);
  });

  it('diffs totalActivities and time in activities', () => {
    const a = sample();
    const b = sample({
      accounts: [
        {
          ...a.accounts[0],
          totalActivities: 101,
          cardTotalTimeSeconds: 3700,
        },
      ],
      aggregate: {
        ...a.aggregate,
        timeInActivitiesSeconds: 3600,
      },
    });
    const diffs = diffAccuracySnapshots(a, b);
    const paths = diffs.map((d) => d.path);
    expect(paths).toContain('accounts[0].totalActivities');
    expect(paths).toContain('accounts[0].cardTotalTimeSeconds');
    expect(paths).toContain('aggregate.timeInActivitiesSeconds');
  });

  it('canonicalAccuracySnapshot sorts type keys', () => {
    const snap = sample({
      accounts: [
        {
          ...sample().accounts[0],
          activityTypeCounts: { strike: 1, raid: 2 },
        },
      ],
    });
    const canon = canonicalAccuracySnapshot(snap);
    expect(Object.keys(canon.accounts[0].activityTypeCounts)).toEqual(['raid', 'strike']);
  });
});
