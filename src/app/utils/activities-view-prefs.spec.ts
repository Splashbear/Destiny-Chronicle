import {
  ACTIVITY_COLLAPSE_YEARS_KEY,
  hasStoredCollapsedActivityYears,
  loadActivitiesViewPreferences,
  loadCollapsedActivityGames,
  persistActivitiesViewPreferences,
  persistActivityCollapseState,
  syncMobileCollapsedYears,
} from './activities-view-prefs';

describe('activities-view-prefs', () => {
  it('round-trips collapse and view prefs', () => {
    const store: Record<string, string> = {};
    const storage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    } as Storage;

    expect(hasStoredCollapsedActivityYears(storage)).toBe(false);
    persistActivityCollapseState(storage, new Set(['D1']), new Set(['D2|2020']));
    expect([...loadCollapsedActivityGames(storage)]).toEqual(['D1']);
    expect(hasStoredCollapsedActivityYears(storage)).toBe(true);
    expect(store[ACTIVITY_COLLAPSE_YEARS_KEY]).toContain('D2|2020');

    persistActivitiesViewPreferences(storage, 'chronological', 'oldest');
    expect(loadActivitiesViewPreferences(storage)).toEqual({
      mode: 'chronological',
      sort: 'oldest',
    });
  });

  it('syncMobileCollapsedYears keeps user-expanded years open and folds the rest', () => {
    const { collapsed, changed } = syncMobileCollapsedYears({
      yearKeys: ['D2-2025', 'D2-2024', 'D2-2017'],
      collapsed: new Set(['D2-2025']),
      userExpanded: new Set(['D2-2024']),
    });
    expect(changed).toBe(true);
    expect([...collapsed].sort()).toEqual(['D2-2017', 'D2-2025']);
    expect(collapsed.has('D2-2024')).toBe(false);
  });
});
