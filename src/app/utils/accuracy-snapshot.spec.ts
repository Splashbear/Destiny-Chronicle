import {
  ACCURACY_BROWSE_READY_DEFINITION,
  ACCURACY_DEFAULT_KNOWN_WRONG,
  ACCURACY_FIXTURE_ACCOUNTS,
  ACCURACY_JOURNAL_DATES,
  ACCURACY_SNAPSHOT_VERSION,
  ACCURACY_TIMEZONE_ID,
  canonicalAccuracySnapshot,
  diffAccuracyInstanceIds,
  diffAccuracySnapshots,
  formatAccuracyInstanceIdList,
  sortAccuracyInstanceIds,
  isValidPhaseTiming,
  makePhaseTiming,
  shiftPhaseTiming,
  type AccuracySnapshot,
  type AccuracyTimings,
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

  function sampleTimings(scale = 1): AccuracyTimings {
    const s = (n: number) => n * scale;
    return {
      browseReadyDefinition: ACCURACY_BROWSE_READY_DEFINITION,
      browseReady: makePhaseTiming(0, s(1000)),
      titles: makePhaseTiming(s(1000), s(1200)),
      tabs: makePhaseTiming(s(1200), s(5000), {
        combinedWith: ['breakdownTabLoad', 'playedWith'],
        perTab: {
          activities: makePhaseTiming(s(1200), s(1500)),
          firsts: makePhaseTiming(s(1500), s(1800)),
        },
      }),
      breakdownTabLoad: makePhaseTiming(s(1800), s(2400)),
      breakdown: makePhaseTiming(s(6000), s(6500), {
        perAccount: { 'd2-xbox-splashbear': makePhaseTiming(s(6000), s(6200)) },
      }),
      playedWith: makePhaseTiming(s(2400), s(4500), {
        perAccount: { 'd2-xbox-splashbear': makePhaseTiming(s(2500), s(4000)) },
      }),
      journal: makePhaseTiming(s(5000), s(6000), {
        perDate: { '2024-04-23': makePhaseTiming(s(5100), s(5500)) },
      }),
      typeCounts: makePhaseTiming(s(6500), s(7000)),
      medals: makePhaseTiming(s(7000), s(8000), {
        perAccount: { 'd1-xbox-splashbear': makePhaseTiming(s(7000), s(7500)) },
      }),
      timeInActivities: makePhaseTiming(s(8000), s(8100)),
    };
  }

  it('carries through browseReadyMs and timings and validates phase invariants', () => {
    const timings = sampleTimings();
    const snap = sample({
      browseReadyMs: 1000,
      timings,
      timingsInformational: true,
    });
    expect(snap.browseReadyMs).toBe(1000);
    expect(snap.timingsInformational).toBe(true);
    expect(snap.timings?.browseReadyDefinition).toBe(ACCURACY_BROWSE_READY_DEFINITION);
    expect(snap.timings?.tabs.combinedWith).toEqual(['breakdownTabLoad', 'playedWith']);
    for (const key of [
      'browseReady',
      'titles',
      'tabs',
      'breakdownTabLoad',
      'breakdown',
      'playedWith',
      'journal',
      'typeCounts',
      'medals',
      'timeInActivities',
    ] as const) {
      expect(isValidPhaseTiming(snap.timings?.[key])).toBe(true);
    }

    const shifted = shiftPhaseTiming(timings.playedWith, 500);
    expect(shifted.startMs).toBe(2900);
    expect(shifted.endMs).toBe(5000);
    expect(shifted.durationMs).toBe(2100);
    expect(shifted.perAccount?.['d2-xbox-splashbear'].startMs).toBe(3000);
    expect(isValidPhaseTiming(shifted)).toBe(true);

    expect(isValidPhaseTiming({ startMs: -1, endMs: 5, durationMs: 6 })).toBe(false);
    expect(isValidPhaseTiming({ startMs: 10, endMs: 5, durationMs: -5 })).toBe(false);
    expect(isValidPhaseTiming({ startMs: 10, endMs: 20, durationMs: 5 })).toBe(false);
    expect(isValidPhaseTiming({ startMs: Number.NaN, endMs: 20, durationMs: 0 })).toBe(false);
    expect(
      isValidPhaseTiming({
        startMs: 0,
        endMs: 10,
        durationMs: 10,
        perAccount: { a: { startMs: 5, endMs: 3, durationMs: -2 } },
      })
    ).toBe(false);
  });

  it('sorts counted instance ids and reports added and removed ids', () => {
    expect(sortAccuracyInstanceIds(['10', '2', '2', '0', ''])).toEqual(['2', '10']);
    expect(formatAccuracyInstanceIdList(['10', '2'])).toBe('2\n10\n');
    expect(diffAccuracyInstanceIds(['1', '2', '3'], ['2', '3', '4'])).toEqual({
      added: ['4'],
      removed: ['1'],
    });
  });

  it('diffs instanceIdHash when the counted set changes', () => {
    const a = sample();
    const b = sample({
      accounts: [{ ...a.accounts[0], instanceIdHash: 'abc' }],
    });
    expect(diffAccuracySnapshots(a, b).map((d) => d.path)).toContain('accounts[0].instanceIdHash');
  });

  it('allows Bungie profile minutes to grow after an activity cutoff and fails a decrease', () => {
    const a = sample({ activityCutoffUtc: '2026-12-27T03:23:02.000Z' });
    const grown = sample({
      activityCutoffUtc: '2026-12-27T03:23:02.000Z',
      accounts: [{ ...a.accounts[0], cardTotalTimeSeconds: 9999 }],
      aggregate: { ...a.aggregate, bungiePlayedSeconds: 9999 },
    });
    expect(diffAccuracySnapshots(a, grown)).toEqual([]);
    const shrunk = sample({
      activityCutoffUtc: '2026-12-27T03:23:02.000Z',
      accounts: [{ ...a.accounts[0], cardTotalTimeSeconds: 1 }],
      aggregate: { ...a.aggregate, bungiePlayedSeconds: 1 },
    });
    const paths = diffAccuracySnapshots(a, shrunk).map((d) => d.path);
    expect(paths).toContain('accounts[0].cardTotalTimeSeconds');
    expect(paths).toContain('aggregate.bungiePlayedSeconds');
    const moved = sample({ activityCutoffUtc: '2026-12-28T00:00:00.000Z' });
    expect(diffAccuracySnapshots(a, moved).map((d) => d.path)).toContain('activityCutoffUtc');
  });

  it('diffs snapshots with and without browseReadyMs/timings identically', () => {
    const legacy = sample();
    const withTimings = sample({
      browseReadyMs: 1000,
      timings: sampleTimings(1),
      timingsInformational: true,
    });
    const withDifferentTimings = sample({
      browseReadyMs: 9999,
      timings: sampleTimings(3),
      timingsInformational: true,
    });
    expect(diffAccuracySnapshots(legacy, withTimings)).toEqual([]);
    expect(diffAccuracySnapshots(withTimings, legacy)).toEqual([]);
    expect(diffAccuracySnapshots(withTimings, withDifferentTimings)).toEqual([]);
    const canon = canonicalAccuracySnapshot(withTimings) as Record<string, unknown>;
    expect('browseReadyMs' in canon).toBe(false);
    expect('timings' in canon).toBe(false);
    expect('timingsInformational' in canon).toBe(false);
  });
  it('accepts only the recorded alias for the same account and partner position', () => {
    const a = sample();
    a.accounts[0].playedWithTop10 = [
      { displayName: 'Heat', activitiesTogether: 16, knownAlias: 'Evil' },
      { displayName: 'Calcifer', activitiesTogether: 16 },
    ];
    const clone = () => JSON.parse(JSON.stringify(a)) as AccuracySnapshot;
    const b = clone();
    b.accounts[0].playedWithTop10 = [
      { displayName: 'Evil', activitiesTogether: 16 },
      { displayName: 'Calcifer', activitiesTogether: 16 },
    ];
    expect(diffAccuracySnapshots(a, b)).toEqual([]);

    const unknown = clone();
    unknown.accounts[0].playedWithTop10[0].displayName = 'Someone else';
    expect(diffAccuracySnapshots(a, unknown).map((d) => d.path)).toEqual([
      'accounts[0].playedWithTop10[0].displayName',
    ]);

    const wrongCount = clone();
    wrongCount.accounts[0].playedWithTop10[0] = { displayName: 'Evil', activitiesTogether: 15 };
    expect(diffAccuracySnapshots(a, wrongCount).map((d) => d.path).sort()).toEqual([
      'accounts[0].playedWithTop10[0].activitiesTogether',
      'accounts[0].playedWithTop10[0].displayName',
    ]);

    const swapped = clone();
    swapped.accounts[0].playedWithTop10[0].displayName = 'Calcifer';
    swapped.accounts[0].playedWithTop10[1].displayName = 'Evil';
    expect(diffAccuracySnapshots(a, swapped).length).toBe(2);

    const otherAccount = clone();
    otherAccount.accounts[0].membershipType = 3;
    a.accounts[0].membershipType = 2;
    otherAccount.accounts[0].playedWithTop10[0].displayName = 'Evil';
    expect(diffAccuracySnapshots(a, otherAccount).map((d) => d.path)).toContain(
      'accounts[0].playedWithTop10[0].displayName'
    );
  });

});
