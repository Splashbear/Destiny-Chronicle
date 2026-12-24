import { anniversaryFireteamFacts, buildAnniversaryBannerRows } from './anniversary-banner-rows';
import { anniversaryFirstTypeLabel } from './anniversary-first-label';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';

describe('buildAnniversaryBannerRows', () => {
  it('returns empty without date or players', () => {
    expect(
      buildAnniversaryBannerRows({
        selectedDate: '',
        selectedPlayersLength: 1,
        rawFirstsByPlayer: [],
        displayedRaidDungeonFirsts: [],
        firstEvers: [],
        resolvers: {} as any,
      })
    ).toEqual([]);
  });

  it('builds a guardian-first anniversary row for matching month-day', () => {
    const first: ActivityFirstCompletion = {
      type: 'raid',
      name: 'Last Wish',
      game: 'D2',
      period: '2020-06-15T12:00:00Z',
      completionDate: '2020-06-15T12:00:00Z',
      instanceId: '1',
      referenceId: '123',
      mode: 4,
      characterId: 'c',
      membershipId: 'm',
      completed: 1,
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2024-06-15',
      selectedPlayersLength: 1,
      rawFirstsByPlayer: [[first]],
      displayedRaidDungeonFirsts: [first],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'Last Wish',
        formatDate: () => 'Jun 15, 2020',
        resolveIconUrl: () => '/icon.png',
        resolveFirstCompletionImage: () => '/pgcr.png',
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'Steam',
      },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].activityName).toBe('Last Wish');
    expect(rows[0].yearsAgo).toBe(4);
    expect(rows[0].platform).toBe('Steam');
    expect(rows[0].iconUrl).toBe('/icon.png');
    expect(rows[0].pgcrImageUrl).toBe('/pgcr.png');
  });

  it('falls back iconUrl to pgcr art when resolver returns Bungie missing_icon', () => {
    const first: ActivityFirstCompletion = {
      type: 'dungeon',
      name: 'Pit of Heresy: Normal',
      game: 'D2',
      period: '2019-11-02T12:00:00Z',
      completionDate: '2019-11-02T12:00:00Z',
      instanceId: '3',
      referenceId: '1375089621',
      mode: 82,
      characterId: 'c',
      membershipId: 'm',
      completed: 1,
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2026-11-02',
      selectedPlayersLength: 1,
      rawFirstsByPlayer: [[first]],
      displayedRaidDungeonFirsts: [first],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'Pit of Heresy: Normal',
        formatDate: () => 'November 2, 2019',
        resolveIconUrl: () => 'https://www.bungie.net/img/misc/missing_icon_d2.png',
        resolveFirstCompletionImage: () =>
          'https://www.bungie.net/img/destiny_content/pgcr/dungeon_pit_of_heresy.jpg',
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'PlayStation',
      },
    });
    expect(rows[0].iconUrl).toContain('dungeon_pit_of_heresy.jpg');
  });

  it('falls back iconUrl to pgcr art when manifest icon is missing', () => {
    const first: ActivityFirstCompletion = {
      type: 'dungeon',
      name: 'Pit of Heresy: Normal',
      game: 'D2',
      period: '2019-11-02T12:00:00Z',
      completionDate: '2019-11-02T12:00:00Z',
      instanceId: '2',
      referenceId: '1375089621',
      mode: 82,
      characterId: 'c',
      membershipId: 'm',
      completed: 1,
      fireteamSize: 4,
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2026-11-02',
      selectedPlayersLength: 1,
      rawFirstsByPlayer: [[first]],
      displayedRaidDungeonFirsts: [first],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'Pit of Heresy: Normal',
        formatDate: () => 'November 2, 2019',
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () =>
          'https://www.bungie.net/img/destiny_content/pgcr/dungeon_pit_of_heresy.jpg',
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'PlayStation',
      },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].iconUrl).toBe(
      'https://www.bungie.net/img/destiny_content/pgcr/dungeon_pit_of_heresy.jpg'
    );
    expect(rows[0].pgcrImageUrl).toBe(
      'https://www.bungie.net/img/destiny_content/pgcr/dungeon_pit_of_heresy.jpg'
    );
    expect(rows[0].fireteamLabel).toBe('Fireteam of 4');
    expect(rows[0].fireteamNames).toEqual([]);
  });

  it('puts PGCR fireteam names on the anniversary row for the share card', () => {
    const first: ActivityFirstCompletion = {
      type: 'raid',
      name: 'Last Wish',
      game: 'D2',
      period: '2020-06-15T12:00:00Z',
      completionDate: '2020-06-15T12:00:00Z',
      instanceId: '9',
      referenceId: '123',
      mode: 4,
      characterId: 'c',
      membershipId: 'm',
      completed: 1,
      fireteamSize: 6,
      fireteamNames: ['Splashbear', 'PuddleCubs', 'Knight'],
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2024-06-15',
      selectedPlayersLength: 1,
      rawFirstsByPlayer: [[first]],
      displayedRaidDungeonFirsts: [first],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'Last Wish',
        formatDate: () => 'Jun 15, 2020',
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () => null,
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => 'Ignored, Other',
        resolvePlatform: () => 'Steam',
      },
    });
    expect(rows[0].fireteamNames).toEqual(['Splashbear', 'PuddleCubs', 'Knight']);
    expect(rows[0].fireteamLabel).toBeNull();
  });

  it('keeps solo clears as alone with no roster', () => {
    const first = { isSolo: true, fireteamNames: ['Splashbear'] } as ActivityFirstCompletion;
    expect(anniversaryFireteamFacts(first, 'solo', () => 'Splashbear')).toEqual({
      label: 'alone',
      names: [],
    });
  });

  it('does not call a first clear alone when isSolo was merged in from a later solo clear', () => {
    const first = {
      isSolo: true,
      firstClearWasSolo: false,
      fireteamNames: ['Splashbear', 'PuddleCubs'],
    } as ActivityFirstCompletion;
    expect(anniversaryFireteamFacts(first, 'guardian-first', () => null)).toEqual({
      label: null,
      names: ['Splashbear', 'PuddleCubs'],
    });
  });

  it('does not call a later platform clear Dungeon First when an earlier clear exists on another account', () => {
    const earlier: ActivityFirstCompletion = {
      type: 'dungeon',
      name: 'The Shattered Throne',
      game: 'D2',
      period: '2018-11-07T12:00:00',
      completionDate: '2018-11-07T12:00:00',
      instanceId: 'throne-psn',
      referenceId: '2032534090',
      mode: 82,
      characterId: 'psn-char',
      membershipId: 'psn',
      completed: 1,
      fireteamNames: ['Splashbear', 'hollz333', 'hugie18'],
    };
    const laterXbox: ActivityFirstCompletion = {
      ...earlier,
      period: '2018-12-24T12:00:00',
      completionDate: '2018-12-24T12:00:00',
      instanceId: 'throne-xbox',
      characterId: 'xbox-char',
      membershipId: 'xbox',
      fireteamNames: ['KaiserHughes', 'Splashbear', 'Luna'],
    };
    const resolvers = {
      getActivityName: () => 'The Shattered Throne',
      formatDate: (d: string) => d.slice(0, 10),
      resolveIconUrl: () => null,
      resolveFirstCompletionImage: () => null,
      resolvePgcrImageUrl: () => null,
      getFirstClearFireteam: () => null,
      resolvePlatform: ({ first }: { first: ActivityFirstCompletion }) =>
        first.membershipId === 'xbox' ? 'Xbox' : 'PlayStation',
    };

    const onLaterDate = buildAnniversaryBannerRows({
      selectedDate: '2018-12-24',
      selectedPlayersLength: 2,
      rawFirstsByPlayer: [[earlier], [laterXbox]],
      displayedRaidDungeonFirsts: [earlier],
      firstEvers: [],
      platformScopes: [{
        platform: 'Xbox',
        game: 'D2',
        firsts: [laterXbox],
        displayedRaidDungeonFirsts: [laterXbox],
        firstEvers: [],
      }],
      resolvers: resolvers as any,
    });
    expect(onLaterDate.length).toBe(1);
    expect(onLaterDate[0].instanceId).toBe('throne-xbox');
    expect(onLaterDate[0].firstScope).toBe('platform');
    expect(onLaterDate[0].platform).toBe('Xbox');
    expect(anniversaryFirstTypeLabel(onLaterDate[0])).toBe('Dungeon First on Xbox');
    expect(anniversaryFirstTypeLabel(onLaterDate[0])).not.toBe('Dungeon First');

    const onOverallDate = buildAnniversaryBannerRows({
      selectedDate: '2018-11-07',
      selectedPlayersLength: 2,
      rawFirstsByPlayer: [[earlier], [laterXbox]],
      displayedRaidDungeonFirsts: [earlier],
      firstEvers: [],
      platformScopes: [{
        platform: 'PlayStation',
        game: 'D2',
        firsts: [earlier],
        displayedRaidDungeonFirsts: [earlier],
        firstEvers: [],
      }],
      resolvers: resolvers as any,
    });
    expect(onOverallDate.length).toBe(1);
    expect(onOverallDate[0].instanceId).toBe('throne-psn');
    expect(onOverallDate[0].firstScope).toBe('overall');
    expect(anniversaryFirstTypeLabel(onOverallDate[0])).toBe('Dungeon First');
  });

  it('does not call a later platform tutorial First Ever Activity', () => {
    const psnEver = {
      period: '2017-09-06T12:00:00',
      activityDetails: { referenceId: 'homecoming', instanceId: 'ever-psn', mode: 0 },
      values: { completed: { basic: { value: 1 } } },
      game: 'D2' as const,
    };
    const xboxEver = {
      period: '2017-09-20T12:00:00',
      activityDetails: { referenceId: 'homecoming', instanceId: 'ever-xbox', mode: 0 },
      values: { completed: { basic: { value: 1 } } },
      game: 'D2' as const,
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2017-09-20',
      selectedPlayersLength: 2,
      rawFirstsByPlayer: [[], []],
      displayedRaidDungeonFirsts: [],
      firstEvers: [
        { activity: psnEver as any, name: 'Homecoming', game: 'D2', platform: 'PlayStation', membershipId: 'psn' },
        { activity: xboxEver as any, name: 'Homecoming', game: 'D2', platform: 'Xbox', membershipId: 'xbox' },
      ],
      platformScopes: [{
        platform: 'Xbox',
        game: 'D2',
        firsts: [],
        displayedRaidDungeonFirsts: [],
        firstEvers: [
          { activity: xboxEver as any, name: 'Homecoming', game: 'D2', platform: 'Xbox', membershipId: 'xbox' },
        ],
      }],
      resolvers: {
        getActivityName: () => 'Homecoming',
        formatDate: () => 'September 20, 2017',
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () => null,
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'Xbox',
      },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].type).toBe('first-ever');
    expect(rows[0].firstScope).toBe('platform');
    expect(anniversaryFirstTypeLabel(rows[0])).toBe('First Ever on Xbox');
    expect(anniversaryFirstTypeLabel(rows[0])).not.toBe('First Ever Activity');
  });

  it('still emits the anniversary row for a first clear whose solo flag was merged from a later clear', () => {
    const first = {
      type: 'dungeon',
      name: 'Grasp of Avarice',
      game: 'D2',
      period: '2021-12-07T12:00:00Z',
      completionDate: '2021-12-07T12:00:00Z',
      instanceId: '9',
      referenceId: '3774021532',
      mode: 82,
      characterId: 'c',
      membershipId: 'm',
      completed: 1,
      isSolo: true,
      isSoloFlawless: false,
      firstClearWasSolo: false,
      firstClearWasSoloFlawless: false,
      fireteamNames: ['Splashbear', 'PuddleCubs'],
    } as ActivityFirstCompletion;
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2026-12-07',
      selectedPlayersLength: 1,
      rawFirstsByPlayer: [[first]],
      displayedRaidDungeonFirsts: [first],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'Grasp of Avarice',
        formatDate: () => 'December 7, 2021',
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () => null,
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'PlayStation',
      },
    });
    expect(rows.length).toBe(1);
    expect(rows[0].type).toBe('guardian-first');
    expect(rows[0].fireteamLabel).toBeNull();
    expect(rows[0].fireteamNames).toEqual(['Splashbear', 'PuddleCubs']);
  });

  it('does not copy solo flags onto cached first objects when pooling displayed clears', () => {
    const psn = {
      type: 'dungeon',
      name: 'The Shattered Throne',
      game: 'D2',
      period: '2018-11-07T12:00:00',
      completionDate: '2018-11-07T12:00:00',
      instanceId: 'throne-psn',
      referenceId: '2032534090',
      mode: 82,
      characterId: 'psn-char',
      membershipId: 'psn',
      completed: 1,
      isSolo: false,
      isSoloFlawless: false,
    } as ActivityFirstCompletion;
    const xbox = {
      ...psn,
      period: '2018-12-24T12:00:00',
      completionDate: '2018-12-24T12:00:00',
      instanceId: 'throne-xbox',
      characterId: 'xbox-char',
      membershipId: 'xbox',
      isSolo: true,
      isSoloFlawless: true,
    } as ActivityFirstCompletion;
    buildAnniversaryBannerRows({
      selectedDate: '2018-12-24',
      selectedPlayersLength: 2,
      rawFirstsByPlayer: [[psn], [xbox]],
      displayedRaidDungeonFirsts: [psn, xbox],
      firstEvers: [],
      resolvers: {
        getActivityName: () => 'The Shattered Throne',
        formatDate: (d: string) => d.slice(0, 10),
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () => null,
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: () => 'Xbox',
      },
    });
    expect(psn.isSolo).toBe(false);
    expect(psn.isSoloFlawless).toBe(false);
    expect(xbox.isSolo).toBe(true);
  });

  it('keeps D1 and D2 firsts separate when they share an instance ID', () => {
    const d1: ActivityFirstCompletion = {
      type: 'raid',
      name: 'Vault of Glass',
      game: 'D1',
      period: '2015-06-29T12:00:00',
      completionDate: '2015-06-29T12:00:00',
      instanceId: '9001',
      referenceId: 'd1-vog',
      mode: 4,
      characterId: 'd1-char',
      membershipId: 'psn',
      completed: 1,
    };
    const d2: ActivityFirstCompletion = {
      type: 'dungeon',
      name: 'The Shattered Throne',
      game: 'D2',
      period: '2015-06-29T18:00:00',
      completionDate: '2015-06-29T18:00:00',
      instanceId: '9001',
      referenceId: '2032534090',
      mode: 82,
      characterId: 'xbox-char',
      membershipId: 'xbox',
      completed: 1,
    };
    const rows = buildAnniversaryBannerRows({
      selectedDate: '2026-06-29',
      selectedPlayersLength: 2,
      rawFirstsByPlayer: [[d1], [d2]],
      displayedRaidDungeonFirsts: [d1, d2],
      firstEvers: [],
      platformScopes: [{
        platform: 'Xbox',
        game: 'D2',
        firsts: [d2],
        displayedRaidDungeonFirsts: [d2],
        firstEvers: [],
      }],
      resolvers: {
        getActivityName: (first: { name?: string }) => first.name || '',
        formatDate: (d: string) => d.slice(0, 10),
        resolveIconUrl: () => null,
        resolveFirstCompletionImage: () => null,
        resolvePgcrImageUrl: () => null,
        getFirstClearFireteam: () => null,
        resolvePlatform: ({ first }: { first: ActivityFirstCompletion }) =>
          first.game === 'D1' ? 'PlayStation' : 'Xbox',
      } as any,
    });
    expect(rows.map((row) => `${row.game}:${row.instanceId}:${row.firstScope}`).sort()).toEqual([
      'D1:9001:overall',
      'D2:9001:overall',
    ]);
  });
});
