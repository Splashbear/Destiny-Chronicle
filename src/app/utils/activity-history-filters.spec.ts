import {
  D1_HISTORY_MODES,
  D1_SOCIAL_ACTIVITY_HASHES,
  D2_SOCIAL_ACTIVITY_HASHES,
  dedupeByInstanceId,
  D2_SOCIAL_ACTIVITY_TYPE_HASH,
  isD2ManifestSocialModeZero,
  isD2SocialSpace,
  isSocialActivity,
  SOCIAL_ACTIVITY_MODE,
} from './activity-history-filters';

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

  describe('isD2ManifestSocialModeZero', () => {
    it('excludes D2 mode 0 when manifest directActivityModeType is 40 (Social)', () => {
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 40 })).toBeTrue();
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 40, activityModeTypes: [40] })).toBeTrue();
    });

    it('keeps D2 mode 0 patrol-tagged activities that are not Social type', () => {
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 6, activityModeTypes: [6] })).toBeFalse();
    });

    it('excludes a mode-0 Social activity type even when directActivityModeType is 6', () => {
      expect(isD2SocialSpace(0, {
        activityTypeHash: D2_SOCIAL_ACTIVITY_TYPE_HASH,
        directActivityModeType: 6,
        activityModeTypes: [6, 7],
        activityName: 'Tharsis Outpost',
      })).toBeTrue();
      expect(isD2ManifestSocialModeZero('D2', 0, {
        activityTypeHash: 4151112093,
        directActivityModeType: 6,
      })).toBeTrue();
    });

    it('excludes Xûr\'s Treasure Hoard by activity hash', () => {
      expect(isD2SocialSpace(0, {
        activityTypeHash: 951708808,
        directActivityModeType: 6,
        activityModeTypes: [6, 7],
      }, null, '2565561509')).toBeTrue();
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 6 }, null, 2565561509)).toBeTrue();
      expect(isD2SocialSpace(0, { directActivityModeType: 6, activityModeTypes: [6] }, null, '1148989311')).toBeFalse();
    });

    it('excludes remaining social hub hashes in any stored mode, and keeps a story mission', () => {
      const d2Hubs = [
        '2702476101', // Tower
        '3828168919', // Tower
        '2183066491', // The Farm
        '2266954523', // The Farm
        '3897198695', // The Farm
        '3110454173', // unnamed social space
        '279880503', // unnamed social space
        '3826922396', // unnamed social space
        '3864493198', // unnamed social space
        '625845730', // The Lighthouse
        '2631170088', // The Lighthouse
        '719906507', // The Third Spire
      ];
      for (const hash of d2Hubs) {
        expect(isD2SocialSpace(2, {
          activityTypeHash: 1686739444,
          directActivityModeType: 2,
          activityModeTypes: [2, 7],
        }, null, hash)).toBeTrue();
      }
      expect(isD2SocialSpace(2, {
        activityTypeHash: 1686739444,
        directActivityModeType: 2,
        activityModeTypes: [2, 7],
        activityName: 'Homecoming',
      }, null, '877831883')).toBeFalse();
      expect(isD2SocialSpace(2, null, null, '26292464')).toBeFalse();
      expect(isD2SocialSpace(2, null, null, '51616726')).toBeFalse();

      const d1Hubs = [
        '2319702946', // Iron Temple
        '2500396686',
        '3509128672',
        '3945328236',
        '4203094490',
        '860566204', // The Lighthouse
        '1378194100',
        '2316484115',
        '3346215145',
      ];
      for (const hash of d1Hubs) {
        expect(isSocialActivity(2, null, hash)).toBeTrue();
      }
      expect(isSocialActivity(2, null, '4239017990')).toBeFalse();
    });

    it('keeps Forge Ignition', () => {
      expect(isD2SocialSpace(0, {
        activityTypeHash: 838603889,
        directActivityModeType: 2,
        activityModeTypes: [2, 7],
        activityName: 'Forge Ignition',
      })).toBeFalse();
    });

    it('keeps D2 rows with missing or other manifest data, and leaves D1 rows to the D1 check', () => {
      expect(isD2ManifestSocialModeZero('D2', 0, null)).toBeFalse();
      expect(isD2ManifestSocialModeZero('D2', 0, {})).toBeFalse();
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 93 })).toBeFalse();
      expect(isD2ManifestSocialModeZero('D2', 0, { directActivityModeType: 2, activityModeTypes: [40] })).toBeTrue();
      expect(isD2ManifestSocialModeZero('D2', 6, { directActivityModeType: 40 })).toBeTrue();
      expect(isD2ManifestSocialModeZero('D2', undefined, { directActivityModeType: 40 })).toBeTrue();
      expect(isD2ManifestSocialModeZero('D1', 0, { directActivityModeType: 40 })).toBeFalse();
      expect(isD2ManifestSocialModeZero('D1', 0, { activityTypeHash: D2_SOCIAL_ACTIVITY_TYPE_HASH })).toBeFalse();
    });
  });

  it('excludes a mode-2 social hub from activity counts and from the Played With hash list', () => {
    const hub = { instanceId: 'hub', mode: 2, referenceId: '3826922396' };
    const story = { instanceId: 'story', mode: 2, referenceId: '26292464' };
    const counted = [hub, story].filter(
      (row) => !isD2SocialSpace(row.mode, null, null, row.referenceId)
    );
    expect(counted.map((row) => row.instanceId)).toEqual(['story']);
    expect(isD2SocialSpace(2, null, null, '3826922396')).toBeTrue();
    expect(D2_SOCIAL_ACTIVITY_HASHES.has('3826922396')).toBeTrue();
    expect(isSocialActivity(2, null, '2330516073')).toBeTrue();
    expect(D1_SOCIAL_ACTIVITY_HASHES.has('2330516073')).toBeTrue();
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

  it('dedupes same-character and cross-character rows sharing an instanceId on the same account', () => {
    const rows = [
      { membershipId: '4611', game: 'D1', characterId: 'c1', instanceId: '500' },
      { membershipId: '4611', game: 'D1', characterId: 'c1', instanceId: '500' },
      { membershipId: '4611', game: 'D1', characterId: 'c2', instanceId: '500' },
      { membershipId: '4611', game: 'D1', characterId: 'c2', instanceId: '501' },
    ];
    expect(dedupeByInstanceId(rows).map(r => r.instanceId)).toEqual(['500', '501']);
  });
});
