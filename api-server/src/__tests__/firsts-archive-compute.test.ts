import fs from 'fs';
import os from 'os';
import path from 'path';
import { DuckDBInstance } from '@duckdb/node-api';
import { buildFirstsFacts, FIRSTS_FACTS_FORMAT_VERSION } from '../services/firsts-facts-index';
import { computeAccountArchiveFirsts } from '../services/firsts-archive-compute';
import {
  D1_ACTIVITY_NAMES,
  D1_FAMILY_MAP,
  D1_RAID_VARIANT_BY_REFERENCE_ID,
  D2_ACTIVITY_DEFS,
  D2_ACTIVITY_FAMILY_MAP,
} from '../services/firsts-activity-defs';
import {
  FIRSTS_SUMMARY_VERSION,
  LEGACY_PANTHEON_HASHES,
  MOT_PANTHEON_HASHES,
  baseActivityNameFromVersioned,
  computeArchiveFirstsFromRows,
  computePlatformFirstScopes,
  getActivityName,
  getD2ActivityType,
  guardianFirstsDedupKey,
  isHistoryActivityClear,
  isLocusOfWailingGrief,
  pantheonEventForActivity,
  firstsMembershipTypeSql,
  platformNameFromMembershipType,
  summaryKey,
  type FactsIndexRow,
} from '../services/firsts-rules';

const mkRow = (over: Partial<FactsIndexRow>): FactsIndexRow => ({
  game: 'D2',
  instanceId: '100',
  period: '2024-06-07T17:00:00.000Z',
  activityHash: '1541433876', // Salvation's Edge: Standard
  mode: 4,
  membershipId: '1001',
  membershipType: 2,
  characterId: 'c1',
  completed: true,
  deaths: 1,
  rosterSize: 6,
  teamDeaths: 4,
  deathsMissing: 0,
  ...over,
});

describe('firsts-rules', () => {
  test('D1 clear rule: only completed=true counts as a raid clear (false and null are excluded)', () => {
    const rows: FactsIndexRow[] = [
      mkRow({ game: 'D1', instanceId: '10', period: '2014-10-13T08:51:43.000Z', activityHash: '2659248071', mode: 4, membershipType: 1, completed: false, rosterSize: 6, teamDeaths: 12 }),
      mkRow({ game: 'D1', instanceId: '11', period: '2014-11-01T08:00:00.000Z', activityHash: '2659248071', mode: 4, membershipType: 1, completed: null, rosterSize: 6, teamDeaths: 3 }),
      mkRow({ game: 'D1', instanceId: '12', period: '2015-06-29T09:03:41.000Z', activityHash: '2659248071', mode: 4, membershipType: 1, completed: true, rosterSize: 6, teamDeaths: 0 }),
      // Non-raid hash ignored for D1
      mkRow({ game: 'D1', instanceId: '13', period: '2015-01-01T00:00:00.000Z', activityHash: '999999999', mode: 4, membershipType: 1, completed: true }),
    ];
    const res = computeArchiveFirstsFromRows(rows, { game: 'D1', membershipType: 1, membershipId: '1001', activeCharacterIds: ['c1', 'active-char', 'deleted-char'] });
    expect(res.firstCompletions).toHaveLength(1);
    expect(res.firstCompletions[0].instanceId).toBe('12');
    expect(res.firstCompletions[0].name).toBe('Vault of Glass');
    expect(res.firstCompletions[0].d1Variant).toBe('Normal');
    expect(res.firstCompletions[0].isFlawless).toBe(true);
    expect(res.archiveWatermark).toBe('2015-06-29T09:03:41.000Z');
  });

  test('active-characters-only excludes deleted characters while keeping archive watermark', () => {
    const rows: FactsIndexRow[] = [
      mkRow({ game: 'D1', instanceId: '1', period: '2015-05-01T00:00:00.000Z', activityHash: '2659248071', characterId: 'deleted-char', completed: true }),
      mkRow({ game: 'D1', instanceId: '2', period: '2015-06-01T00:00:00.000Z', activityHash: '2659248071', characterId: 'active-char', completed: true }),
      mkRow({ game: 'D1', instanceId: '3', period: '2016-12-01T00:00:00.000Z', activityHash: '2659248071', characterId: 'deleted-char', completed: false }),
    ];
    const res = computeArchiveFirstsFromRows(rows, {
      game: 'D1',
      membershipType: 2,
      membershipId: '1001',
      activeCharacterIds: ['active-char'],
    });
    expect(res.firstCompletions).toHaveLength(1);
    expect(res.firstCompletions[0].instanceId).toBe('2');
    expect(res.firstCompletions[0].characterId).toBe('active-char');
    expect(res.archiveWatermark).toBe('2016-12-01T00:00:00.000Z');
  });

  test('D2 excludes Locus of Wailing Grief encounter sub-node everywhere', () => {
    const locusHash = Object.entries(D2_ACTIVITY_DEFS).find(([, v]) =>
      v.name.toLowerCase().startsWith('locus of wailing grief')
    )?.[0] || '999000111';
    const d2ActivityDefs = {
      ...D2_ACTIVITY_DEFS,
      [locusHash]: { name: 'Locus of Wailing Grief', directMode: 82, modeTypes: [82] },
    };
    const rows: FactsIndexRow[] = [
      mkRow({ instanceId: '20', activityHash: locusHash, mode: 82, rosterSize: 1, teamDeaths: 0, deaths: 0 }),
      mkRow({ instanceId: '21', activityHash: '2004855007', mode: 82, rosterSize: 1, teamDeaths: 0, deaths: 0 }), // Warlord's Ruin: Standard
    ];
    const res = computeArchiveFirstsFromRows(rows, {
      game: 'D2',
      membershipType: 2,
      membershipId: '1001',
      activeCharacterIds: ['c1', 'c2'],
      d2ActivityDefs,
    });
    expect(res.firstCompletions.map((f) => f.instanceId)).toEqual(['21']);
    expect(res.dungeonSoloFirsts.map((d) => d.fullName)).toEqual(["Warlord's Ruin: Standard"]);
  });

  test('D2 Pantheon (Legacy and MoT) and contest/known-name fallbacks', () => {
    const customContestHash = '999000222';
    const d2ActivityDefs = {
      ...D2_ACTIVITY_DEFS,
      [customContestHash]: { name: 'Last Wish: Contest', directMode: 0, modeTypes: [] },
    };
    const rows: FactsIndexRow[] = [
      mkRow({ instanceId: '30', period: '2024-05-01T18:00:00.000Z', activityHash: '4169648179', mode: 0, rosterSize: 6, teamDeaths: 0, deaths: 0 }),
      mkRow({ instanceId: '31', period: '2026-08-01T18:00:00.000Z', activityHash: '2530656885', mode: 0, rosterSize: 6, teamDeaths: 3, deaths: 1 }),
      mkRow({ instanceId: '32', period: '2018-09-14T18:00:00.000Z', activityHash: customContestHash, mode: 0, rosterSize: 6, teamDeaths: 10, deaths: 2 }),
    ];
    const res = computeArchiveFirstsFromRows(rows, {
      game: 'D2',
      membershipType: 2,
      membershipId: '1001',
      activeCharacterIds: ['c1', 'c2'],
      d2ActivityDefs,
    });
    const byInst = new Map(res.firstCompletions.map((f) => [f.instanceId, f]));
    expect(byInst.get('30')?.type).toBe('raid');
    expect(byInst.get('30')?.pantheonEvent).toBe('legacy-pantheon');
    expect(byInst.get('31')?.type).toBe('raid');
    expect(byInst.get('31')?.pantheonEvent).toBe('mot-pantheon');
    expect(byInst.get('32')?.type).toBe('raid');
    expect(byInst.get('32')?.family).toBe('Last Wish: Contest');
    expect(res.flawlessRaidClears.map((c) => c.baseName)).toContain('The Pantheon');
  });

  test('D2 dungeon solo, solo flawless, fireteam flawless, and firstClearWasSolo vs merged isSolo', () => {
    // Prophecy: Normal = 1077850348
    const rows: FactsIndexRow[] = [
      // Character 1: first clear is 3-person fireteam, NOT flawless
      mkRow({ instanceId: '40', period: '2020-06-10T01:00:00.000Z', activityHash: '1077850348', mode: 82, characterId: 'c1', rosterSize: 3, teamDeaths: 5, deaths: 2 }),
      // Character 2: first clear on c2 is solo (with deaths)
      mkRow({ instanceId: '41', period: '2020-07-10T01:00:00.000Z', activityHash: '1077850348', mode: 82, characterId: 'c2', rosterSize: 1, teamDeaths: 2, deaths: 2 }),
      // Character 1: later 3-person fireteam flawless
      mkRow({ instanceId: '42', period: '2020-08-10T01:00:00.000Z', activityHash: '1077850348', mode: 82, characterId: 'c1', rosterSize: 3, teamDeaths: 0, deaths: 0 }),
      // Character 1: later solo flawless
      mkRow({ instanceId: '43', period: '2020-09-10T01:00:00.000Z', activityHash: '1077850348', mode: 82, characterId: 'c1', rosterSize: 1, teamDeaths: 0, deaths: 0 }),
    ];
    const res = computeArchiveFirstsFromRows(rows, { game: 'D2', membershipType: 2, membershipId: '1001', activeCharacterIds: ['c1', 'c2'] });
    expect(res.firstCompletions).toHaveLength(1);
    const fc = res.firstCompletions[0];
    expect(fc.instanceId).toBe('40');
    expect(fc.firstClearWasSolo).toBe(false);
    expect(fc.firstClearWasSoloFlawless).toBe(false);
    // Merged from character 2's first clear (which was solo)
    expect(fc.isSolo).toBe(true);
    expect(fc.isSoloFlawless).toBe(false);

    expect(res.dungeonSoloFirsts).toHaveLength(1);
    const ds = res.dungeonSoloFirsts[0];
    expect(ds.family).toBe('Prophecy');
    expect(ds.fullName).toBe('Prophecy: Normal');
    expect(ds.firstSolo?.instanceId).toBe('41');
    expect(ds.firstFireteamFlawless?.instanceId).toBe('42');
    expect(ds.firstFlawless?.instanceId).toBe('43');
    expect(ds.hasFlawless).toBe(true);
  });

  test('platform-only wording helper names the platform when a first is platform-only', () => {
    const psn = computeArchiveFirstsFromRows(
      [mkRow({ instanceId: '50', period: '2017-09-23T02:00:00.000Z', activityHash: '2693136601', mode: 4, membershipType: 2 })],
      { game: 'D2', membershipType: 2, membershipId: '2002', activeCharacterIds: ['c1'] }
    );
    const xbox = computeArchiveFirstsFromRows(
      [mkRow({ instanceId: '51', period: '2017-11-11T04:00:00.000Z', activityHash: '2693136601', mode: 4, membershipType: 1 })],
      { game: 'D2', membershipType: 1, membershipId: '1001', activeCharacterIds: ['c1'] }
    );
    const scopes = computePlatformFirstScopes([
      { game: 'D2', platform: 'PlayStation', firstCompletions: psn.firstCompletions },
      { game: 'D2', platform: 'Xbox', firstCompletions: xbox.firstCompletions },
    ]);
    expect(scopes.find((s) => s.instanceId === '50')).toMatchObject({ firstScope: 'overall', label: 'Raid First' });
    expect(scopes.find((s) => s.instanceId === '51')).toMatchObject({ firstScope: 'platform', label: 'Raid First on Xbox' });
  });

  test('overlapping segments deduplicate deterministically by (instanceId, characterId)', () => {
    const rows: FactsIndexRow[] = [
      mkRow({ game: 'D1', instanceId: '77', period: '2015-06-29T09:03:41.000Z', activityHash: '2659248071', completed: false, deaths: 1 }),
      mkRow({ game: 'D1', instanceId: '77', period: '2015-06-29T09:03:41.000Z', activityHash: '2659248071', completed: true, deaths: 1 }),
    ];
    const res = computeArchiveFirstsFromRows(rows, { game: 'D1', membershipType: 1, membershipId: '1001', activeCharacterIds: ['c1', 'active-char', 'deleted-char'] });
    expect(res.archiveRowCount).toBe(1);
    expect(res.firstCompletions).toHaveLength(1);
  });
});


  test('deleted characters never count by omission: missing or empty activeCharacterIds is refused', async () => {
    const rows: FactsIndexRow[] = [
      mkRow({ game: 'D1', instanceId: '1', period: '2015-05-01T00:00:00.000Z', activityHash: '2659248071', characterId: 'deleted-char', completed: true }),
      mkRow({ game: 'D1', instanceId: '2', period: '2015-06-01T00:00:00.000Z', activityHash: '2659248071', characterId: 'active-char', completed: true }),
    ];
    const base = { game: 'D1' as const, membershipType: 2, membershipId: '1001' };
    expect(() => computeArchiveFirstsFromRows(rows, base as never)).toThrow(/activeCharacterIds is required/);
    expect(() => computeArchiveFirstsFromRows(rows, { ...base, activeCharacterIds: [] })).toThrow(/activeCharacterIds is required/);
    expect(() => computeArchiveFirstsFromRows(rows, { ...base, activeCharacterIds: null as never })).toThrow(/activeCharacterIds is required/);
    const onlyActive = computeArchiveFirstsFromRows(rows, { ...base, activeCharacterIds: ['active-char'] });
    expect(onlyActive.firstCompletions.map((f) => f.instanceId)).toEqual(['2']);
  });

  test('missing roster deaths follow the site: site counts a missing deaths value as 0 (?? 0)', () => {
    // soloFromPgcr / flawlessFromPgcr: sum + (deaths ?? 0). A roster of 3 with one missing
    // deaths value and the others at 0 is flawless on the site, so the server matches that.
    const rows: FactsIndexRow[] = [
      mkRow({ instanceId: '60', period: '2021-01-01T00:00:00.000Z', activityHash: '1077850348', mode: 82, rosterSize: 3, teamDeaths: 0, deathsMissing: 1, deaths: null }),
      mkRow({ instanceId: '61', period: '2020-01-01T00:00:00.000Z', activityHash: '1541433876', mode: 4, rosterSize: 6, teamDeaths: 0, deathsMissing: 1, deaths: null }),
    ];
    const res = computeArchiveFirstsFromRows(rows, { game: 'D2', membershipType: 2, membershipId: '1001', activeCharacterIds: ['c1'] });
    const dungeon = res.dungeonSoloFirsts.find((d) => d.fullName === 'Prophecy: Normal');
    expect(dungeon?.firstFireteamFlawless?.instanceId).toBe('60');
    expect(dungeon?.hasFlawless).toBe(true);
    expect(res.flawlessRaidClears.map((c) => c.instanceId)).toEqual(['61']);
    const siteSrc = fs.readFileSync(path.join(__dirname, '../../../src/app/utils/solo-from-pgcr.ts'), 'utf8');
    expect(siteSrc).toContain('e?.values?.deaths?.basic?.value ?? 0');
    expect(siteSrc).toContain('p?.deaths ?? 0');
  });

describe('site-vs-server parity', () => {
  const repoRoot = path.join(__dirname, '../../..');

  function extractRecord(fileRel: string, marker: string): Record<string, string> {
    const src = fs.readFileSync(path.join(repoRoot, fileRel), 'utf8');
    const idx = src.indexOf(marker);
    expect(idx).toBeGreaterThan(-1);
    const eq = src.indexOf('=', idx); const start = src.indexOf('{', eq);
    let depth = 0;
    let end = -1;
    for (let i = start; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    return Function('return (' + src.slice(start, end + 1) + ');')();
  }

  test('D1_FAMILY_MAP, D1_RAID_VARIANT_BY_REFERENCE_ID, and ACTIVITY_FAMILY_MAP match site exactly', () => {
    const siteD1 = extractRecord('src/app/services/activity-db.service.ts', 'static readonly D1_FAMILY_MAP: Record<string, string> =');
    const siteD2 = extractRecord('src/app/services/activity-db.service.ts', 'static readonly ACTIVITY_FAMILY_MAP: Record<string, string> =');
    const siteD1Var = extractRecord('src/app/utils/d1-raid-variants.ts', 'D1_RAID_VARIANT_BY_REFERENCE_ID: { [key: string]: string } =');
    expect(D1_FAMILY_MAP).toEqual(siteD1);
    expect(D2_ACTIVITY_FAMILY_MAP).toEqual(siteD2);
    expect(D1_RAID_VARIANT_BY_REFERENCE_ID).toEqual(siteD1Var);
  });

  test('Pantheon hashes, dedupe key, base name, and platform-only labels match site utilities', () => {
    const pantheonSrc = fs.readFileSync(path.join(repoRoot, 'src/app/config/pantheon.config.ts'), 'utf8');
    for (const h of LEGACY_PANTHEON_HASHES) expect(pantheonSrc).toContain(h);
    for (const h of MOT_PANTHEON_HASHES) expect(pantheonSrc).toContain(h);
    expect(pantheonEventForActivity('4169648179')).toBe('legacy-pantheon');
    expect(pantheonEventForActivity('2530656885')).toBe('mot-pantheon');
    expect(baseActivityNameFromVersioned("Warlord's Ruin: Standard")).toBe("Warlord's Ruin");
    expect(isLocusOfWailingGrief('Locus of Wailing Grief')).toBe(true);
    expect(isHistoryActivityClear(true)).toBe(true);
    expect(isHistoryActivityClear(false)).toBe(false);
    expect(isHistoryActivityClear(null)).toBe(false);
    expect(guardianFirstsDedupKey({ game: 'D2', type: 'raid', name: 'Last Wish', referenceId: '2122313384' }))
      .toBe('D2|raid|Last Wish|2122313384');
    expect(platformNameFromMembershipType(1)).toBe('Xbox');
    expect(platformNameFromMembershipType(2)).toBe('PlayStation');
    expect(platformNameFromMembershipType(3)).toBe('Steam');
    expect(getActivityName('2659248071', 'D1')).toBe('Vault of Glass');
    expect(D1_ACTIVITY_NAMES['2659248071']).toBe('Vault of Glass');
    expect(getD2ActivityType('2032534090', 0)).toBe('dungeon');
    expect(getD2ActivityType('4169648179', 0)).toBe('raid');
  });
});

describe('computeAccountArchiveFirsts (DuckDB end-to-end)', () => {
  async function writeRoot(dir: string, game: 'D1' | 'D2', rows: Array<Record<string, unknown>>): Promise<void> {
    const base = game === 'D1' ? path.join(dir, 'act') : dir;
    const d = path.join(base, 'mid_bucket=0');
    fs.mkdirSync(d, { recursive: true });
    const inst = await DuckDBInstance.create(':memory:');
    const conn = await inst.connect();
    await conn.run("SET TimeZone='UTC'");
    try {
      const vals = rows.map((r) =>
        '(' + [
          r.instance_id,
          game === 'D1' ? "TIMESTAMP '" + r.period + "'" : "'" + r.period + "'",
          r.activity_hash,
          r.mode,
          r.membership_id,
          r.membership_type,
          r.character_id,
          r.completed === null ? 'NULL' : r.completed ? 'true' : 'false',
          r.deaths,
          r.duration_seconds,
        ].join(', ') + ')'
      ).join(', ');
      await conn.run(
        'COPY (SELECT * FROM (VALUES ' + vals + ') AS t(instance_id, period, activity_hash, mode, membership_id, membership_type, character_id, completed, deaths, duration_seconds)) TO \'' +
        path.join(d, 'instances.parquet').replace(/\\/g, '/') + "' (FORMAT parquet)"
      );
    } finally {
      conn.closeSync();
    }
  }

  test('reads only the account bucket, computes versioned summary, and handles empty archive accounts', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firsts-compute-'));
    try {
      const d2Root = path.join(tmp, 'src-d2');
      const d1Root = path.join(tmp, 'src-d1');
      const out = path.join(tmp, 'idx');

      await writeRoot(d2Root, 'D2', [
        // Account 1001: Prophecy solo flawless + Salvation's Edge clear with teammate
        { instance_id: 500, period: '2024-06-07T17:00:00Z', activity_hash: 1541433876, mode: 4, membership_id: 1001, membership_type: 2, character_id: 901, completed: true, deaths: 0, duration_seconds: 3600 },
        { instance_id: 500, period: '2024-06-07T17:00:00Z', activity_hash: 1541433876, mode: 4, membership_id: 2002, membership_type: 2, character_id: 902, completed: true, deaths: 0, duration_seconds: 3600 },
        { instance_id: 501, period: '2024-07-01T12:00:00Z', activity_hash: 1077850348, mode: 82, membership_id: 1001, membership_type: 2, character_id: 901, completed: true, deaths: 0, duration_seconds: 1800 },
        // Deleted character row that should be excluded when activeCharacterIds is passed
        { instance_id: 499, period: '2024-06-01T12:00:00Z', activity_hash: 1541433876, mode: 4, membership_id: 1001, membership_type: 2, character_id: 999, completed: true, deaths: 2, duration_seconds: 3000 },
      ]);
      await writeRoot(d1Root, 'D1', [
        { instance_id: 600, period: '2015-06-29 09:03:41', activity_hash: 2659248071, mode: 4, membership_id: 1001, membership_type: 1, character_id: 801, completed: true, deaths: 1, duration_seconds: 2400 },
      ]);

      await buildFirstsFacts({
        out,
        roots: [
          { game: 'D2', name: 'r1', path: d2Root },
          { game: 'D1', name: 'd1r1', path: d1Root },
        ],
        threads: 2,
        memoryLimit: '512MB',
      });

      const d2Res = await computeAccountArchiveFirsts({
        indexDir: out,
        game: 'D2',
        membershipType: 2,
        membershipId: '1001',
        activeCharacterIds: ['901'],
      });
      expect(d2Res.summary.summaryVersion).toBe(FIRSTS_SUMMARY_VERSION);
      expect(d2Res.summary.indexFormatVersion).toBe(FIRSTS_FACTS_FORMAT_VERSION);
      expect(d2Res.summary.key).toBe(summaryKey('D2', 2, '1001'));
      expect(d2Res.summary.platform).toBe('PlayStation');
      expect(d2Res.summary.archiveWatermark).toBe('2024-07-01T12:00:00.000Z');
      expect(d2Res.meta.bucketFilesRead).toBe(1);
      // Deleted character 999 excluded -> first Salvation's Edge is 500, not 499
      expect(d2Res.summary.firstCompletions.map((f) => f.instanceId)).toEqual(['500', '501']);
      expect(d2Res.summary.flawlessRaidClears).toHaveLength(1);
      expect(d2Res.summary.flawlessRaidClears[0].instanceId).toBe('500');
      expect(d2Res.summary.dungeonSoloFirsts[0].firstFlawless?.instanceId).toBe('501');

      await expect(
        computeAccountArchiveFirsts({ indexDir: out, game: 'D2', membershipType: 2, membershipId: '1001' } as never)
      ).rejects.toThrow(/activeCharacterIds is required/);
      await expect(
        computeAccountArchiveFirsts({ indexDir: out, game: 'D2', membershipType: 2, membershipId: '1001', activeCharacterIds: [] })
      ).rejects.toThrow(/activeCharacterIds is required/);
      // Without the active list the deleted character 999 would have won Salvation's Edge.
      const deletedExcluded = await computeAccountArchiveFirsts({
        indexDir: out,
        game: 'D2',
        membershipType: 2,
        membershipId: '1001',
        activeCharacterIds: ['901'],
      });
      expect(deletedExcluded.summary.firstCompletions.map((f) => f.instanceId)).not.toContain('499');

      // Account not present in D1 archive -> empty summary with null watermark (all Bungie fill)
      const emptyD1 = await computeAccountArchiveFirsts({
        indexDir: out,
        game: 'D1',
        membershipType: 2,
        membershipId: '3003',
        activeCharacterIds: ['801'],
      });
      expect(emptyD1.summary.key).toBe('D1-2-3003');
      expect(emptyD1.summary.archiveWatermark).toBeNull();
      expect(emptyD1.summary.firstCompletions).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60000);
});
describe('missing Firsts fixes', () => {
  test('D2 Steam accounts include Battle.net-era membershipType 4 rows; other accounts stay platform-distinct', () => {
    expect(firstsMembershipTypeSql('D2', 3)).toBe(' AND (membership_type IN (3, 4) OR membership_type = 0 OR membership_type IS NULL)');
    expect(firstsMembershipTypeSql('D2', 2)).toBe(' AND (membership_type IN (2) OR membership_type = 0 OR membership_type IS NULL)');
    expect(firstsMembershipTypeSql('D2', 4)).toBe(' AND (membership_type IN (4) OR membership_type = 0 OR membership_type IS NULL)');
    expect(firstsMembershipTypeSql('D1', 3)).toBe(' AND (membership_type IN (3) OR membership_type = 0 OR membership_type IS NULL)');
    expect(firstsMembershipTypeSql('D2', 1)).toBe(' AND (membership_type IN (1) OR membership_type = 0 OR membership_type IS NULL)');
  });

  test('2026 Pantheon variants missing from the bundled manifest count as raid Firsts', () => {
    const variants: Array<[string, string]> = [
      ['747671496', 'Pantheon: Insurrection Prime Revolutionary: Customize'],
      ['1566552947', 'Featured Reprise: Calus: The Pantheon'],
      ['206811036', 'Featured Encore: Insurrection Prime: The Pantheon'],
      ['1953549041', 'Featured Reprise: Gahlran: The Pantheon'],
      ['3975235718', 'Featured Encore: Consecrated Mind: The Pantheon'],
    ];
    const rows = variants.map(([h], i) =>
      mkRow({ instanceId: String(900 + i), period: '2026-07-01T00:00:00.000Z', activityHash: h, mode: 4, membershipType: 2 })
    );
    const res = computeArchiveFirstsFromRows(rows, { game: 'D2', membershipType: 2, membershipId: '1001', activeCharacterIds: ['c1'] });
    expect(res.firstCompletions.map((f) => f.referenceId).sort()).toEqual(variants.map(([h]) => h).sort());
    for (const f of res.firstCompletions) expect(f.type).toBe('raid');
    expect(FIRSTS_SUMMARY_VERSION).toBeGreaterThan(1);
  });
});
