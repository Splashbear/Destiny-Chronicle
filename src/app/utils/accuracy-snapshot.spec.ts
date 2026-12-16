import {
  ACCURACY_DEFAULT_KNOWN_WRONG,
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_JOURNAL_DATES,
  ACCURACY_SNAPSHOT_VERSION,
  ACCURACY_TIMEZONE_ID,
  canonicalAccuracySnapshot,
  diffAccuracySnapshots,
  type AccuracySnapshot,
} from './accuracy-snapshot';

function sample(overrides: Partial<AccuracySnapshot> = {}): AccuracySnapshot {
  const account = ACCURACY_FIXTURE_ACCOUNTS[0];
  const journalCounts: Record<string, number> = {};
  for (const d of ACCURACY_JOURNAL_DATES) journalCounts[d] = 0;
  journalCounts['2024-04-23'] = 12;
  journalCounts['2015-09-15'] = 0;

  return {
    version: ACCURACY_SNAPSHOT_VERSION,
    label: 'test',
    source: 'local-prod-archive',
    baseUrl: 'http://localhost:4200',
    capturedAt: '2026-12-15T00:00:00.000Z',
    timezoneId: ACCURACY_TIMEZONE_ID,
    loadTimeMs: 12345,
    loadTimeInformational: true,
    knownWrong: [...ACCURACY_DEFAULT_KNOWN_WRONG],
    playedWithProbe: { nonEmpty: true, partnerCount: 5, diagnosis: 'probe-ok' },
    accounts: [
      {
        key: account.key,
        game: account.game,
        membershipId: account.membershipId,
        membershipType: account.membershipType,
        totalActivities: 100,
        cardTotalTimeSeconds: 3600,
        timeInActivitiesSeconds: 3500,
        timeInActivitiesAtLeast: false,
        timeInActivitiesLoaded: true,
        totalSeals: 2,
        activityTypeCounts: { raid: 10, strike: 20 },
        firstsCount: 3,
        firstsTop10: [
          { name: 'Last Wish', type: 'raid', completionDate: '2018-11-17', referenceId: '1' },
        ],
        breakdownRowCount: 5,
        breakdownTotalCount: 50,
        d1MedalCount: 0,
        journalCounts,
        playedWithPartnerCount: 5,
        playedWithTop10: [{ displayName: 'Partner', activitiesTogether: 10 }],
      },
    ],
    aggregate: {
      totalActivities: 100,
      timeInActivitiesSeconds: 3500,
      timeInActivitiesAtLeast: false,
      bungiePlayedSeconds: 3600,
      sealCount: 2,
      perTypeCounts: { raid: 10, strike: 20 },
    },
    tabsNonEmpty: {
      activities: true,
      firsts: true,
      breakdown: true,
      titles: true,
      playedWith: true,
      tyra: true,
    },
    ...overrides,
  };
}

describe('accuracy-snapshot', () => {
  it('lists the standard 6 accounts', () => {
    expect(ACCURACY_FIXTURE_ACCOUNTS.length).toBe(6);
  });

  it('documents knownWrong debt for IDB/breakdown duplicate counts only', () => {
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.path.includes('timeInActivities'))).toBe(false);
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.path.includes('totalActivities'))).toBe(true);
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.expected === 5108)).toBe(true);
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.path.includes('d2-psn-splashbear'))).toBe(true);
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.path.includes('d1-psn-puddlecubs'))).toBe(true);
    expect(ACCURACY_DEFAULT_KNOWN_WRONG.some((k) => k.path.includes('d1-psn-splashbear'))).toBe(true);
  });

  it('includes a dense D1 PSN Splashbear journal date', () => {
    expect(ACCURACY_JOURNAL_DATES).toContain('2017-07-24');
  });

  it('pins America/New_York for journal calendar days', () => {
    expect(ACCURACY_TIMEZONE_ID).toBe('America/New_York');
    expect(canonicalAccuracySnapshot(sample()).timezoneId).toBe('America/New_York');
  });

  it('canonical form ignores informational load time', () => {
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
    const paths = diffAccuracySnapshots(a, b).map((d) => d.path);
    expect(paths).toContain('accounts[0].totalActivities');
    expect(paths).toContain('accounts[0].cardTotalTimeSeconds');
    expect(paths).toContain('aggregate.timeInActivitiesSeconds');
  });

  it('canonicalAccuracySnapshot sorts type keys and keeps d1MedalCount numeric', () => {
    const snap = sample({
      accounts: [
        {
          ...sample().accounts[0],
          activityTypeCounts: { strike: 1, raid: 2 },
          d1MedalCount: 0,
        },
      ],
    });
    const canon = canonicalAccuracySnapshot(snap);
    expect(Object.keys(canon.accounts[0].activityTypeCounts)).toEqual(['raid', 'strike']);
    expect(canon.accounts[0].d1MedalCount).toBe(0);
    expect(canon.loadTimeInformational).toBe(true);
  });
});
