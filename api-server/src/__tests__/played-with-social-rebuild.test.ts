import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  accountAffectedBySocialParity,
  chunkIds,
  estimateRebuildEtaMs,
  forcedRebuildDroppedCountedGames,
  formatEta,
  listAccountSummaryIds,
  readRebuildState,
  socialRuleChanged,
  summaryAffectedByPostArchiveSocialParity,
  writeRebuildState,
} from '../utils/played-with-social-rebuild';

describe('Played With D2 social rebuild helpers', () => {
  test('Social type mode 6 is a rule change; Tower mode 40 is not', () => {
    expect(socialRuleChanged({ mode: 6, activity_hash: 1477356389 })).toBe(true);
    expect(socialRuleChanged({ mode: 0, activity_hash: 3965088759 })).toBe(true);
    expect(socialRuleChanged({ mode: 40, activity_hash: 3737830648 })).toBe(false);
    expect(socialRuleChanged({ mode: 4, activity_hash: 2693136602 })).toBe(false);
    expect(socialRuleChanged({ mode: 0, activity_hash: 2565561509 })).toBe(false);
  });

  test('account is affected when any row classification changes', () => {
    expect(accountAffectedBySocialParity([
      { mode: 4, activity_hash: 1 },
      { mode: 6, activity_hash: 1477356389 },
    ])).toBe(true);
    expect(accountAffectedBySocialParity([
      { mode: 4, activity_hash: 1 },
      { mode: 40, activity_hash: 3 },
    ])).toBe(false);
  });

  test('stored post-archive games are checked when the archive list has no social extras', () => {
    const games: Array<[string, number, string, number[]]> = [
      ['16000000001', 60, '2026-12-01T00:00:00Z', []],
      ['16000000002', 90, '2026-12-02T00:00:00Z', []],
    ];
    const store = new Map<string, { m: number; h: number }>([
      ['16000000002', { m: 6, h: 1477356389 }],
    ]);
    expect(summaryAffectedByPostArchiveSocialParity(games, (iid) => store.get(iid) || null)).toBe(true);
    expect(summaryAffectedByPostArchiveSocialParity(
      [['16000000001', 60, '2026-12-01T00:00:00Z', []]],
      () => ({ m: 4, h: 2693136602 })
    )).toBe(false);
    expect(summaryAffectedByPostArchiveSocialParity(games, () => null)).toBe(false);
  });

  test('forced rebuild keeps the previous summary when Bungie fill skips or drops counted games', () => {
    const prev = {
      g: [['17000000001', 60, '2026-12-01T00:00:00Z', []]] as Array<[string, number, string, number[]]>,
      bungieMissing: [],
    };
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'ok' }, bungieMissing: [] })).toBe(false);
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'account_not_found' }, bungieMissing: [] })).toBe(false);
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'skipped_no_key' }, bungieMissing: [] })).toBe(true);
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'error: timeout' }, bungieMissing: [] })).toBe(true);
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'partial' }, bungieMissing: ['17000000001'] })).toBe(true);
    expect(forcedRebuildDroppedCountedGames(prev, { coverage: { bungie: 'partial' }, bungieMissing: ['17000000099'] })).toBe(false);
  });

  test('ETA uses the measured sample average', () => {
    expect(estimateRebuildEtaMs([60_000, 120_000], 4)).toBe(360_000);
    expect(estimateRebuildEtaMs([], 4)).toBe(0);
    expect(formatEta(360_000)).toBe('6m 0s');
    expect(formatEta(3_661_000)).toBe('1h 1m');
  });

  test('chunks and resume state skip completed ids', () => {
    expect(chunkIds(['1', '2', '3', '4', '5'], 2)).toEqual([['1', '2'], ['3', '4'], ['5']]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-social-'));
    const statePath = path.join(dir, 'state.json');
    writeRebuildState(statePath, {
      version: 1,
      completed: ['11', '22'],
      sampleMs: [1000, 2000],
      updatedAt: '',
    });
    const state = readRebuildState(statePath);
    expect(state.completed).toEqual(['11', '22']);
    expect(state.sampleMs).toEqual([1000, 2000]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('lists per-account summary ids only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-social-ids-'));
    const acct = path.join(dir, 'summaries', 'acct');
    fs.mkdirSync(acct, { recursive: true });
    fs.writeFileSync(path.join(acct, '111.json.gz'), 'x');
    fs.writeFileSync(path.join(acct, 'not-an-id.json.gz'), 'x');
    fs.writeFileSync(path.join(dir, 'summaries', '111+222.json'), '{}');
    expect(listAccountSummaryIds(dir)).toEqual(['111']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
