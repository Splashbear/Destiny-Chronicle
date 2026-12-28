import {
  d1PlayedWithAccounts,
  d1PlayedWithMembershipIds,
  d2PlayedWithAccounts,
  d2PlayedWithMembershipIds,
  playedWithAccountFromAccountKeys,
  playedWithMembershipIdFromAccountKeys,
} from './played-with-accounts';

describe('playedWithMembershipIdFromAccountKeys', () => {
  const accounts = [
    { id: '4611686018465122437', label: 'Splashbear#1078 (PlayStation)' },
    { id: '4611686018467188288', label: 'Splashbear#1078 (Steam)' },
    { id: '4611686018429785995', label: 'Splashbear#1078 (Xbox)' },
  ];

  it('returns null when no account cards are selected', () => {
    expect(playedWithMembershipIdFromAccountKeys([], accounts, '4611686018465122437')).toBeNull();
  });

  it('selects the D2 membership for a single selected account card', () => {
    expect(playedWithMembershipIdFromAccountKeys(
      ['D2|3|4611686018467188288'],
      accounts,
      '4611686018465122437'
    )).toBe('4611686018467188288');
  });

  it('keeps the current dropdown account when it is still among selected cards', () => {
    expect(playedWithMembershipIdFromAccountKeys(
      ['D2|2|4611686018465122437', 'D2|3|4611686018467188288'],
      accounts,
      '4611686018467188288'
    )).toBe('4611686018467188288');
  });

  it('ignores Destiny 1-only card selections for a D2 dropdown', () => {
    expect(playedWithMembershipIdFromAccountKeys(
      ['D1|2|4611686018465122437'],
      accounts,
      '4611686018467188288'
    )).toBeNull();
  });

  it('selects a Destiny 1 card when game is D1', () => {
    const d1Accounts = [{ id: '4611686018452484164', label: 'puddlecubs (PSN)' }];
    expect(playedWithMembershipIdFromAccountKeys(
      ['D1|2|4611686018452484164'],
      d1Accounts,
      null,
      'D1'
    )).toBe('4611686018452484164');
  });
});

describe('d1PlayedWithMembershipIds', () => {
  it('keeps Destiny 1 profiles and drops Destiny 2-only', () => {
    expect(d1PlayedWithMembershipIds([
      { membershipId: '4611686018452484164', game: 'D1' },
      { membershipId: '4611686018465122437', game: 'D2' },
      { membershipId: '4611686018452484164', game: 'D2' },
    ])).toEqual(['4611686018452484164']);
  });

  it('labels platform so same-named accounts stay distinct', () => {
    expect(d1PlayedWithAccounts([
      { membershipId: '1001', membershipType: 2, game: 'D1', displayName: 'puddlecubs', platform: 'PSN' },
      { membershipId: '1002', membershipType: 1, game: 'D1', displayName: 'puddlecubs', platform: 'Xbox' },
    ])).toEqual([
      { id: '1001', label: 'puddlecubs (PSN)', membershipType: 2 },
      { id: '1002', label: 'puddlecubs (Xbox)', membershipType: 1 },
    ]);
  });

  it('selects the Destiny 1 card platform when the membership id is shared', () => {
    const d1Accounts = [
      { id: '1001', label: 'Player (Xbox)', membershipType: 1 },
      { id: '1001', label: 'Player (PSN)', membershipType: 2 },
    ];
    expect(playedWithAccountFromAccountKeys(
      ['D1|2|1001'],
      d1Accounts,
      d1Accounts[0],
      'D1'
    )).toEqual(d1Accounts[1]);
  });

  it('keeps the same Destiny 1 membership id on two platforms', () => {
    expect(d1PlayedWithAccounts([
      { membershipId: '1001', membershipType: 1, game: 'D1', displayName: 'Player', platform: 'Xbox' },
      { membershipId: '1001', membershipType: 2, game: 'D1', displayName: 'Player', platform: 'PSN' },
    ])).toEqual([
      { id: '1001', label: 'Player (Xbox)', membershipType: 1 },
      { id: '1001', label: 'Player (PSN)', membershipType: 2 },
    ]);
  });
});

describe('d2PlayedWithMembershipIds', () => {
  it('keeps Destiny 2 profiles and drops a Destiny 1-only membership', () => {
    expect(d2PlayedWithMembershipIds([
      { membershipId: '4611686018429785995', game: 'D2' },
      { membershipId: '4611686018429785995', game: 'D1' },
      { membershipId: '4611686018465122437', game: 'D2' },
      { membershipId: '4611686018465122437', game: 'D1' },
      { membershipId: '4611686018467188288', game: 'D2' },
      { membershipId: '4611686018452484164', game: 'D1' }
    ])).toEqual([
      '4611686018429785995',
      '4611686018465122437',
      '4611686018467188288'
    ]);
  });

  it('labels the Destiny 2 account from the loaded profile', () => {
    expect(d2PlayedWithAccounts([
      { membershipId: '4611686018465122437', game: 'D2', displayName: 'Splashbear#1078', platform: 'PSN' },
      { membershipId: '4611686018452484164', game: 'D1', displayName: 'puddlecubs', platform: 'PSN' }
    ])).toEqual([{ id: '4611686018465122437', label: 'Splashbear#1078 (PSN)' }]);
  });

  it('returns nothing when every selected profile is Destiny 1', () => {
    expect(d2PlayedWithMembershipIds([
      { membershipId: '4611686018452484164', game: 'D1' }
    ])).toEqual([]);
  });
});
