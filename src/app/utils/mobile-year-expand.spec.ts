import { applyUserYearExpandPreference } from './mobile-year-expand';

describe('applyUserYearExpandPreference', () => {
  it('adds the key before a later persist would run when expanding', () => {
    const before = new Set<string>();
    const after = applyUserYearExpandPreference({
      key: 'D2-2025',
      wasCollapsed: true,
      userExpanded: before,
    });
    expect(after.has('D2-2025')).toBe(true);
    expect(before.has('D2-2025')).toBe(false);
  });

  it('removes the key when collapsing', () => {
    const after = applyUserYearExpandPreference({
      key: 'D2-2025',
      wasCollapsed: false,
      userExpanded: new Set(['D2-2025', 'D2-2024']),
    });
    expect([...after].sort()).toEqual(['D2-2024']);
  });
});
