import {
  anniversaryFirstDedupeKey,
  firstsDisplayNameWithDifficulty,
} from './firsts-display-name';

describe('firstsDisplayNameWithDifficulty', () => {
  it('labels Wrath Hard and leaves Normal bare', () => {
    expect(
      firstsDisplayNameWithDifficulty({
        game: 'D1',
        name: 'Wrath of the Machine',
        referenceId: '1387993552',
      })
    ).toBe('Wrath of the Machine (Hard)');
    expect(
      firstsDisplayNameWithDifficulty({
        game: 'D1',
        name: 'Wrath of the Machine',
        referenceId: '2578867903',
      })
    ).toBe('Wrath of the Machine');
  });

  it('labels Wrath 390 Light', () => {
    expect(
      firstsDisplayNameWithDifficulty({
        game: 'D1',
        name: 'Wrath of the Machine',
        referenceId: '430160982',
      })
    ).toBe('Wrath of the Machine (390 Light)');
  });

  it('keeps D2 Master / Prestige without double-labeling', () => {
    expect(
      firstsDisplayNameWithDifficulty({
        game: 'D2',
        name: 'Last Wish: Master',
      })
    ).toBe('Last Wish: Master');
    expect(
      firstsDisplayNameWithDifficulty({
        game: 'D2',
        name: 'Leviathan',
        version: 'Prestige',
      })
    ).toBe('Leviathan: Prestige');
  });

  it('never merges D1 and D2 Vault of Glass keys', () => {
    const d1 = anniversaryFirstDedupeKey({
      type: 'raid',
      game: 'D1',
      activityName: 'Vault of Glass (Hard)',
      completionDate: '2015-01-01',
      referenceId: '708693006',
    });
    const d2 = anniversaryFirstDedupeKey({
      type: 'raid',
      game: 'D2',
      activityName: 'Vault of Glass: Master',
      completionDate: '2015-01-01',
      referenceId: '999',
    });
    expect(d1).not.toBe(d2);
  });

  it('keeps two difficulties distinct in banner dedupe', () => {
    const hard = anniversaryFirstDedupeKey({
      type: 'raid',
      game: 'D1',
      activityName: 'Wrath of the Machine (Hard)',
      completionDate: '2016-12-06',
      referenceId: '1387993552',
    });
    const normal = anniversaryFirstDedupeKey({
      type: 'raid',
      game: 'D1',
      activityName: 'Wrath of the Machine',
      completionDate: '2016-12-06',
      referenceId: '2578867903',
    });
    expect(hard).not.toBe(normal);
  });
});
