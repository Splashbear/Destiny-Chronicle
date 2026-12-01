import { selectTyraLoadingLine, selectTyraLoadingSubline } from './tyra-select-line';

describe('selectTyraLoadingLine', () => {
  it('uses searching line when no accounts are lit yet', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 0,
      total: 4,
      guardianCount: 4,
      allTerminal: false,
      opening: false,
    });
    expect(line?.id).toBe(7);
    expect(line?.text).toBe('Searching the archive for Splashbear…');
  });

  it('uses decrypting line with lit/total', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 2,
      total: 4,
      guardianCount: 4,
      allTerminal: false,
      opening: false,
    });
    expect(line?.id).toBe(8);
    expect(line?.text).toBe('Decrypting the records. 2 of 4 Guardians on file.');
  });

  it('uses records-found when lit catches total before terminal', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 4,
      total: 4,
      guardianCount: 4,
      allTerminal: false,
      opening: false,
    });
    expect(line?.id).toBe(9);
    expect(line?.text).toBe('Records found. 4 Guardians.');
  });

  it('uses assembling when every account is terminal', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 4,
      total: 4,
      guardianCount: 4,
      allTerminal: true,
      opening: false,
    });
    expect(line?.id).toBe(10);
    expect(line?.text).toBe('Assembling the dossier. Almost there.');
  });

  it('uses opening ledger when dossier is ready', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 4,
      total: 4,
      guardianCount: 4,
      allTerminal: true,
      opening: true,
    });
    expect(line?.id).toBe(11);
    expect(line?.text).toBe('The records are in order. Opening the ledger.');
  });

  it('falls back to Guardian when name is empty', () => {
    const line = selectTyraLoadingLine({
      name: '',
      lit: 0,
      total: 1,
      guardianCount: 1,
      allTerminal: false,
      opening: false,
    });
    expect(line?.text).toBe('Searching the archive for Guardian…');
  });

  it('idle search uses Shall I decrypt more', () => {
    const line = selectTyraLoadingLine({
      name: 'Splashbear',
      lit: 0,
      total: 0,
      guardianCount: 0,
      allTerminal: false,
      opening: false,
      idle: 'search',
    });
    expect(line?.id).toBe(30);
  });

  it('idle sealed uses sealed-engram caption', () => {
    const line = selectTyraLoadingLine({
      name: '',
      lit: 0,
      total: 0,
      guardianCount: 0,
      allTerminal: false,
      opening: false,
      idle: 'sealed',
    });
    expect(line?.id).toBe(31);
    expect(line?.text).toContain('sealed engram');
  });
});

describe('selectTyraLoadingSubline', () => {
  it('mentions four Guardians when count is 4', () => {
    const line = selectTyraLoadingSubline({
      name: 'Splashbear',
      lit: 2,
      total: 4,
      guardianCount: 4,
      allTerminal: false,
      opening: false,
    });
    expect(line?.id).toBe(29);
    expect(line?.text).toBe('Splashbear. Four Guardians are on this dossier.');
  });

  it('says nothing when count is not 4', () => {
    expect(
      selectTyraLoadingSubline({
        name: 'Splashbear',
        lit: 1,
        total: 2,
        guardianCount: 2,
        allTerminal: false,
        opening: false,
      })
    ).toBeNull();
  });
});
