import { D1_HISTORY_MODES, dedupeByInstanceId, isSocialActivity, SOCIAL_ACTIVITY_MODE } from './activity-history-filters';

describe('activity-history-filters', () => {
  it('D1 history pages a single all-modes request', () => {
    expect([...D1_HISTORY_MODES]).toEqual([0]);
  });

  it('mode 0 games are not social (e.g. Dark Priestess Adept, Chasm of Screams)', () => {
    expect(isSocialActivity(0)).toBeFalse();
    expect(isSocialActivity(0, { directActivityModeType: 18, activityModeTypes: [18, 7] })).toBeFalse();
    expect(isSocialActivity(0, null)).toBeFalse();
  });

  it('social mode or social manifest definition is excluded', () => {
    expect(isSocialActivity(SOCIAL_ACTIVITY_MODE)).toBeTrue();
    expect(isSocialActivity(0, { directActivityModeType: 40 })).toBeTrue();
    expect(isSocialActivity(0, { activityModeTypes: [40] })).toBeTrue();
    expect(isSocialActivity(undefined, { isSocial: true })).toBeTrue();
  });

  it('D1 Tower hashes are social regardless of mode (including the three live overcount hashes)', () => {
    expect(isSocialActivity(2, null, '2330516073')).toBeTrue();
    expect(isSocialActivity(0, null, '1522220810')).toBeTrue();
    expect(isSocialActivity(0, null, '2370413227')).toBeTrue();
    expect(isSocialActivity(0, null, '3743955707')).toBeTrue();
    expect(isSocialActivity(0, null, '1390160729')).toBeTrue();
    expect(isSocialActivity(0, null, '2244550959')).toBeTrue();
    expect(isSocialActivity(0, null, '2151413729')).toBeTrue();
    expect(isSocialActivity(0, null, '4060895971')).toBeTrue();
  });

  it('exact definition name Tower is social; longer names containing Tower are not', () => {
    expect(isSocialActivity(4, { activityName: 'Tower' }, '1')).toBeTrue();
    expect(isSocialActivity(4, { activityName: 'Vestian Outpost' }, '1')).toBeTrue();
    expect(isSocialActivity(4, { activityName: "Devil's Lair: The Tower Falls" }, '1')).toBeFalse();
  });

  it('Tower social time is excluded from activity count but can be summed separately', () => {
    const rows = [
      { mode: 2, referenceId: '4239017990', seconds: 600 },
      { mode: 0, referenceId: '2244550959', seconds: 120 },
      { mode: 0, referenceId: '2151413729', seconds: 90 },
      { mode: 4, referenceId: '1111', seconds: 900 },
    ];
    let activitySeconds = 0;
    let socialSeconds = 0;
    let activityCount = 0;
    for (const r of rows) {
      if (isSocialActivity(r.mode, null, r.referenceId)) {
        socialSeconds += r.seconds;
      } else {
        activitySeconds += r.seconds;
        activityCount += 1;
      }
    }
    expect(activityCount).toBe(2);
    expect(activitySeconds).toBe(1500);
    expect(socialSeconds).toBe(210);
  });

  it('dedupes by instance id across stored and history row shapes', () => {
    const rows = [
      { instanceId: '1', n: 1 },
      { activityDetails: { instanceId: '1' }, n: 2 },
      { instanceId: 2, n: 3 },
      { instanceId: '2', n: 4 },
      { n: 5 },
    ];
    expect(dedupeByInstanceId(rows).map(r => r.n)).toEqual([1, 3, 5]);
  });
});
