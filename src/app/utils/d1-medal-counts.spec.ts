import { collectD1MedalCounts } from './d1-medal-counts';

function medalAllTime(statId: string, value: number): Record<string, unknown> {
  return {
    [statId]: { basic: { value } },
  };
}

function characterBlock(opts: {
  characterId: string;
  deleted: boolean;
  medals: Record<string, number>;
}): Record<string, unknown> {
  const allTime: Record<string, unknown> = {};
  for (const [statId, value] of Object.entries(opts.medals)) {
    allTime[statId] = { basic: { value } };
  }
  return {
    characterId: opts.characterId,
    deleted: opts.deleted,
    merged: { allTime },
    results: {
      allPvP: { allTime: medalAllTime(Object.keys(opts.medals)[0], opts.medals[Object.keys(opts.medals)[0]]) },
    },
  };
}

describe('collectD1MedalCounts', () => {
  it('counts only the current character when one current and one deleted are present', () => {
    const response = {
      data: {
        mergedAllCharacters: {
          merged: {
            allTime: {
              ...medalAllTime('medalsAvenger', 10),
              ...medalAllTime('medalsPaybackKill', 5),
            },
          },
        },
        // Deleted-only medals — must never be read.
        mergedDeletedCharacters: {
          merged: {
            allTime: {
              ...medalAllTime('medalsPaybackKill', 5),
              ...medalAllTime('medalsOnlyOnDeleted', 99),
            },
          },
        },
        characters: {
          '0': characterBlock({
            characterId: 'current-1',
            deleted: false,
            medals: { medalsAvenger: 10 },
          }),
          '1': characterBlock({
            characterId: 'deleted-1',
            deleted: true,
            medals: { medalsPaybackKill: 5, medalsOnlyOnDeleted: 99 },
          }),
        },
      },
    };

    const counts = collectD1MedalCounts(response);
    expect(counts.get('medalsAvenger')).toBe(10);
    expect(counts.has('medalsPaybackKill')).toBe(false);
    expect(counts.has('medalsOnlyOnDeleted')).toBe(false);
    expect([...counts.keys()].sort()).toEqual(['medalsAvenger']);
  });

  it('sums medals across multiple current characters', () => {
    const response = {
      data: {
        characters: {
          '0': characterBlock({
            characterId: 'a',
            deleted: false,
            medals: { medalsAvenger: 3 },
          }),
          '1': characterBlock({
            characterId: 'b',
            deleted: false,
            medals: { medalsAvenger: 4 },
          }),
        },
      },
    };
    const counts = collectD1MedalCounts(response);
    expect(counts.get('medalsAvenger')).toBe(7);
  });

  it('falls back to mergedAllCharacters when characters are absent (never deleted)', () => {
    const response = {
      data: {
        mergedAllCharacters: {
          merged: { allTime: medalAllTime('medalsAvenger', 2) },
        },
        mergedDeletedCharacters: {
          merged: { allTime: medalAllTime('medalsOnlyOnDeleted', 50) },
        },
      },
    };
    const counts = collectD1MedalCounts(response);
    expect(counts.get('medalsAvenger')).toBe(2);
    expect(counts.has('medalsOnlyOnDeleted')).toBe(false);
  });
});
