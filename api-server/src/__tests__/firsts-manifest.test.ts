import { compactFromManifest, loadD2ActivityDefs } from '../services/firsts-manifest';
import { FIRSTS_SUMMARY_VERSION, getActivityName } from '../services/firsts-rules';

describe('live D2 manifest definitions', () => {
  test('compacts live manifest fields the same way the site reads them', () => {
    const defs = compactFromManifest({
      '1044919065': {
        displayProperties: { name: 'The Desert Perpetual: Standard' },
        activityTypeHash: 2043403989,
        directActivityModeType: 4,
        activityModeTypes: [4],
      },
      '1': { displayProperties: {} },
    });
    expect(defs['1044919065']).toEqual({
      name: 'The Desert Perpetual: Standard',
      typeHash: 2043403989,
      directMode: 4,
      modeTypes: [4],
    });
    expect(defs['1']).toBeUndefined();
    expect(FIRSTS_SUMMARY_VERSION).toBe(3);
  });

  test('unreachable manifest falls back to bundled definitions with provisional names', async () => {
    const original = global.fetch;
    global.fetch = (async () => {
      throw new Error('network down');
    }) as any;
    try {
      const loaded = await loadD2ActivityDefs();
      expect(loaded.provisional).toBe(true);
      expect(loaded.source).toBe('bundled-fallback');
      expect(getActivityName('2122313384', 'D2', loaded.defs)).toBe('Last Wish: Standard');
      expect(getActivityName('999000111', 'D2', loaded.defs)).toBe('Provisional Activity 999000111');
    } finally {
      global.fetch = original;
    }
  }, 20000);
});
