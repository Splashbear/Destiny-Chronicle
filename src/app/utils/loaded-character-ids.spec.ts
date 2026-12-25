import { countedActivityCount, countedActivityRows } from './counted-activity-rows';
import { awaitLoadedCharacterLists, loadedCharacterIds } from './loaded-character-ids';

function row(instanceId: string, characterId: string) {
  return {
    game: 'D2',
    characterId,
    instanceId,
    activityDetails: { instanceId, referenceId: '1', mode: 4 },
    values: { timePlayedSeconds: { basic: { value: 60 } } },
  };
}

describe('loadedCharacterIds', () => {
  it('returns null when the character list is not loaded', () => {
    expect(loadedCharacterIds(undefined)).toBeNull();
    expect(loadedCharacterIds(null)).toBeNull();
    expect(loadedCharacterIds([])).toBeNull();
  });

  it('returns current character ids once the list is loaded', () => {
    expect(
      loadedCharacterIds([{ characterId: 'live' }, { characterBase: { characterId: 'live-2' } }])
    ).toEqual(['live', 'live-2']);
  });
});

describe('activity count before characters load', () => {
  const rows = [row('live', 'char-live'), row('gone', 'char-gone')];

  it('card path produces no number when characters are not loaded', () => {
    const ids = loadedCharacterIds([]);
    expect(countedActivityCount(rows, ids)).toBeNull();
    expect(countedActivityRows(rows).length).toBe(2);
    expect(countedActivityRows(rows, []).length).toBe(0);
  });

  it('loaded path counts current characters only', () => {
    const ids = loadedCharacterIds([{ characterId: 'char-live' }]);
    expect(countedActivityCount(rows, ids)).toBe(1);
  });
});

describe('awaitLoadedCharacterLists', () => {
  it('waits, then reports the pending account key', async () => {
    let pendingError = '';
    try {
      await awaitLoadedCharacterLists(
        () => [
          { key: 'd2-psn-example', characters: [] },
          { key: 'd1-xbox-example', characters: [{ characterId: 'c1' }] },
        ],
        { timeoutMs: 30 }
      );
    } catch (err) {
      pendingError = err instanceof Error ? err.message : String(err);
    }
    expect(pendingError).toContain('d2-psn-example');
    expect(pendingError).not.toContain('d1-xbox-example');
  });

  it('returns ids after the list loads', async () => {
    let ready = false;
    const pending = awaitLoadedCharacterLists(
      () => [{ key: 'd2-steam-example', characters: ready ? [{ characterId: 'c9' }] : [] }],
      { timeoutMs: 500 }
    );
    setTimeout(() => {
      ready = true;
    }, 20);
    await expectAsync(pending).toBeResolvedTo({ 'd2-steam-example': ['c9'] });
  });
});
