import { resolveClassFromLoadedCharacters } from './character-class-from-characters';

const MID = '100';
const OTHER = '200';

describe('resolveClassFromLoadedCharacters', () => {
  const lists: Record<string, unknown[]> = {
    'D2|2|100': [{ characterId: 'c1', classType: 1 }],
    'D1|2|100': [{ characterBase: { characterId: 'c1', classType: 2 } }],
    'D2|1|100': [{ characterId: 'c1', classType: 0 }],
    'D2|2|200': [{ characterId: 'c9', classType: 0 }],
  };

  it('resolves the class from the matching account character list', () => {
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'c1', membershipId: MID, membershipType: 2, game: 'D2' },
        { game: 'D2', membershipType: 2, membershipId: MID },
        lists
      )
    ).toBe('Hunter');
  });

  it('does not use the same characterId from the other game', () => {
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'c1', membershipId: MID, membershipType: 2, game: 'D1' },
        { game: 'D1', membershipType: 2, membershipId: MID },
        lists
      )
    ).toBe('Warlock');
  });

  it('does not use the same characterId from another platform', () => {
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'c1', membershipId: MID, membershipType: 1, game: 'D2' },
        { game: 'D2', membershipType: 1, membershipId: MID },
        lists
      )
    ).toBe('Titan');
  });

  it('refuses an activity stamped for a different platform or account', () => {
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'c1', membershipId: MID, membershipType: 1, game: 'D2' },
        { game: 'D2', membershipType: 2, membershipId: MID },
        lists
      )
    ).toBeUndefined();
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'c1', membershipId: OTHER, membershipType: 2, game: 'D2' },
        { game: 'D2', membershipType: 2, membershipId: MID },
        lists
      )
    ).toBeUndefined();
  });

  it('returns undefined for a character missing from the loaded list', () => {
    expect(
      resolveClassFromLoadedCharacters(
        { characterId: 'deleted', membershipId: MID, membershipType: 2, game: 'D2' },
        { game: 'D2', membershipType: 2, membershipId: MID },
        lists
      )
    ).toBeUndefined();
  });
});
