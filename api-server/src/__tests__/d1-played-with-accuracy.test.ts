import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { Database } from '../utils/duckdb';
import { planBands, PlayedWithService } from '../services/played-with.service';
import { buildD1Summary } from '../services/d1-played-with-builder';
import {
  D1PlayedWithJobStore,
  d1AccountCacheKey,
  d1DiskCachePath,
  readD1Summary,
  writeD1Summary,
  type D1PlayedWithCached,
} from '../services/d1-played-with-jobs';
import { PostArchiveStore } from '../services/post-archive';
import { currentD1Capture, type D1StoredPartner } from '../utils/d1-played-with-timing';
import type { D1Job } from '../services/d1-played-with-jobs';

const q = (p: string) => p.replace(/\\/g, '/');
const SELF = '4611686018427387905';
const PARTNER = '4611686018427387906';
const ABOVE = '6446256404';

function fakeJob(): D1Job {
  return {
    key: 'test',
    membershipId: SELF,
    started: Date.now(),
    aborted: false,
    promise: Promise.resolve(),
    status: 'running',
    position: null,
    progress: null,
    waiters: 0,
    signal: { aborted: false },
  };
}

function oldSummary(mid: string, membershipType: number): D1PlayedWithCached {
  return {
    partners: [{ membershipId: '9', displayName: 'Old', activitiesTogether: 1, timeTogetherSeconds: 0 }],
    totalPartners: 1,
    truncated: false,
    games: 1,
    account: {
      id: mid,
      name: null,
      membershipType,
      platform: membershipType === 2 ? 'PSN' : 'Xbox',
      game: 'D1',
      status: 'ready',
      included: true,
      games: 1,
    },
    coverage: { complete: false },
    d1CoverageCaveat: 'old',
    builtAt: Date.now(),
    rootsFingerprint: 'roots',
    accountKey: `D1|${membershipType}|${mid}`,
  };
}

describe('D1 Played With accuracy', () => {
  test('a D1 game above 6B never matches D2 data with the same instance ID', async () => {
    const cfg = {
      legacyRoot: '/d2/legacy',
      compactRoot: '/d2/compact',
      splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000,
      d1Root: '/d1/b1',
      d1Roots: ['/d1/b1', '/d1/b2', '/d1/b3', '/d1/b4', '/d1/b5', '/d1/b6'],
    };
    const band = Math.floor(Number(ABOVE) / 1_000_000);
    const d1 = planBands([ABOVE, '6000000000'], cfg, new Set(), new Set([band]), 'D1');
    expect(d1.d1.get(Math.floor(6_000_000_000 / 1_000_000))).toContain('6000000000');
    expect(d1.uncovered).toContain(ABOVE);
    expect([...d1.minimal.values()].flat()).not.toContain(ABOVE);
    expect([...d1.legacy.values()].flat()).not.toContain(ABOVE);
    expect([...d1.compact.values()].flat()).not.toContain(ABOVE);

    const d2 = planBands([ABOVE], cfg, new Set(), new Set([band]), 'D2');
    expect([...d2.minimal.values()].flat()).toContain(ABOVE);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-iso-'));
    const minRoot = path.join(tmp, 'min');
    const bandDir = path.join(minRoot, 'legacy', 'by_iid_1m', `iid_band=${band}`);
    fs.mkdirSync(bandDir, { recursive: true });
    fs.mkdirSync(path.join(minRoot, 'markers', 'legacy'), { recursive: true });
    fs.writeFileSync(path.join(minRoot, 'markers', 'legacy', `${band}.json`), '{}');
    const db = await Database.create(':memory:');
    await db.all(`COPY (SELECT * FROM (VALUES
      (${ABOVE}::BIGINT, 1::BIGINT, TIMESTAMP '2020-06-01', 1::UINTEGER, 4::SMALLINT),
      (${ABOVE}, 2, TIMESTAMP '2020-06-01', 1, 4)
    ) t(instance_id, membership_id, period, activity_hash, mode))
      TO '${q(path.join(bandDir, 'instances.parquet'))}' (FORMAT parquet)`);
    await db.close();
    const pw = new PlayedWithService({
      legacyRoot: '',
      compactRoot: '',
      compactDoneDir: '',
      splitIid: 10_000_000_000,
      compactMaxIid: 16_000_000_000,
      threads: 1,
      memoryLimit: '512MB',
      tempDir: path.join(tmp, 'duck'),
      minRoot,
      d1Roots: cfg.d1Roots,
      d1Root: cfg.d1Root,
    });
    try {
      const d1Result = await pw.getPartners(['1'], [{ instanceId: ABOVE, durationSeconds: 60 }], 10, undefined, 'D1');
      expect(d1Result.partners).toEqual([]);
      expect(d1Result.coverage.coveredInstances).toBe(0);
      const d2Result = await pw.getPartners(['1'], [{ instanceId: ABOVE, durationSeconds: 60 }], 10, undefined, 'D2');
      expect(d2Result.partners.map((p) => p.membershipId)).toContain('2');
    } finally {
      await pw.close();
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handles */ }
    }
  });

  test('D1 fill-in merges partners with nonzero time together', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-fill-'));
    const store = new PostArchiveStore(path.join(tmp, 'D1'));
    const historyUrl = `/ActivityHistory/`;
    const bungie = {
      async get(url: string) {
        if (url.includes(historyUrl)) {
          return {
            data: {
              activities: [{
                period: '2017-03-26T20:00:00Z',
                activityDetails: { instanceId: '6262248315', mode: 4, referenceId: 1 },
                values: { timePlayedSeconds: { basic: { value: 1800 } } },
              }],
            },
          };
        }
        return {
          data: {
            period: '2017-03-26T20:00:00Z',
            activityDetails: { mode: 4, referenceId: 1 },
            entries: [
              { player: { destinyUserInfo: { membershipId: SELF, displayName: 'Splashbear' } }, values: { timePlayedSeconds: { basic: { value: 1800 } } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'hollz333' } }, values: { timePlayedSeconds: { basic: { value: 1800 } } } },
            ],
          },
        };
      },
    };
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({ activities: [] }),
    };
    const pw = {
      d1ConfiguredRoots: () => ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'],
      getPartners: async () => ({ partners: [], totalPartners: 0, coverage: { complete: false, coveredInstances: 0 } }),
    };
    try {
      const result = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: 'b1;b2;b3;b4;b5;b6',
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        fill: {
          bungie,
          store,
          account: async () => ({ membershipType: 2, characterIds: ['2305843009213693952'] }),
        },
      });
      const partner = result.partners.find((p) => p.membershipId === PARTNER);
      expect(partner).toBeDefined();
      expect(Number(partner?.timeTogetherSeconds)).toBe(1800);
      expect(Number(partner?.activitiesTogether)).toBe(1);
      expect(result.schema).toBe(2);

      const again = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: 'b1;b2;b3;b4;b5;b6',
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        previous: result,
        fill: {
          bungie,
          store,
          account: async () => ({ membershipType: 2, characterIds: ['2305843009213693952'] }),
        },
      });
      const refreshed = again.partners.find((p) => p.membershipId === PARTNER);
      expect(Number(refreshed?.timeTogetherSeconds)).toBe(1800);
      expect(Number(refreshed?.activitiesTogether)).toBe(1);
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handles */ }
    }
  });

  test('the same partner on two roster rows in one PGCR counts once', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-dup-'));
    const store = new PostArchiveStore(path.join(tmp, 'D1'));
    const bungie = {
      async get(url: string) {
        if (url.includes('/ActivityHistory/')) {
          return {
            data: {
              activities: [{
                period: '2019-03-21T20:00:00Z',
                activityDetails: { instanceId: '6809884693', mode: 4, referenceId: 1 },
                values: { timePlayedSeconds: { basic: { value: 2400 } } },
              }],
            },
          };
        }
        return {
          data: {
            period: '2019-03-21T20:00:00Z',
            activityDetails: { mode: 4, referenceId: 1 },
            entries: [
              { player: { destinyUserInfo: { membershipId: SELF, displayName: 'Splashbear' } }, values: { timePlayedSeconds: { basic: { value: 2400 } } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'hugie18' } }, values: { timePlayedSeconds: { basic: { value: 2400 } } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'hugie18' } }, values: { timePlayedSeconds: { basic: { value: 1200 } } } },
            ],
          },
        };
      },
    };
    try {
      const result = await buildD1Summary({
        archive: { getPlayerActivitiesMultiTier: async () => ({ activities: [] }) } as never,
        pw: {
          d1ConfiguredRoots: () => ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'],
          getPartners: async () => ({ partners: [], totalPartners: 0, coverage: { complete: false, coveredInstances: 0 } }),
        } as never,
        mid: SELF,
        rootsFp: 'b1;b2;b3;b4;b5;b6',
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        fill: {
          bungie,
          store,
          account: async () => ({ membershipType: 2, characterIds: ['2305843009213693952'] }),
        },
      });
      const partner = result.partners.find((p) => p.membershipId === PARTNER);
      expect(Number(partner?.activitiesTogether)).toBe(1);
      expect(Number(partner?.timeTogetherSeconds)).toBe(2400);
      expect(result.games).toBe(1);
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handles */ }
    }
  });

  test('refresh after a new uncovered D1 game does not double the earlier Bungie fill', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-refresh-gap-'));
    const store = new PostArchiveStore(path.join(tmp, 'D1'));
    const first = '6262248315';
    const second = '6446256404';
    const history = [{ id: first, period: '2017-03-26T20:00:00Z', seconds: 1800 }];
    const bungie = {
      async get(url: string) {
        if (url.includes('/ActivityHistory/')) {
          return {
            data: {
              activities: history.map((game) => ({
                period: game.period,
                activityDetails: { instanceId: game.id, mode: 4, referenceId: 1 },
                values: { timePlayedSeconds: { basic: { value: game.seconds } } },
              })),
            },
          };
        }
        const id = history.find((game) => url.includes(game.id))?.id || first;
        const game = history.find((row) => row.id === id) || history[0];
        return {
          data: {
            period: game.period,
            activityDetails: { mode: 4, referenceId: 1 },
            entries: [
              { player: { destinyUserInfo: { membershipId: SELF, displayName: 'Splashbear' } }, values: { timePlayedSeconds: { basic: { value: game.seconds } } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'hollz333' } }, values: { timePlayedSeconds: { basic: { value: game.seconds } } } },
            ],
          },
        };
      },
    };
    const roots = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'];
    const pw = {
      d1ConfiguredRoots: () => roots,
      d1CoveragePlan: (_mid: string, unique: Array<{ instanceId: string }>) => {
        const games = new Map<string, string>();
        for (const game of unique) {
          games.set(game.instanceId, Number(game.instanceId) <= 6_000_000_000 ? 'covered:d1' : 'uncovered:above');
        }
        return { coverage: { complete: false, coveredInstances: 0 }, games };
      },
      fillD1Names: async () => undefined,
      getPartners: async () => {
        const capture = currentD1Capture();
        if (capture) capture.partners = [];
        return { partners: [], totalPartners: 0, coverage: { complete: false, coveredInstances: 0 } };
      },
    };
    const activities: Array<{ instance_id: string; duration_seconds: number; period: string; membership_type: number }> = [];
    const archive = { getPlayerActivitiesMultiTier: async () => ({ activities }) };
    const fill = {
      bungie,
      store,
      account: async () => ({ membershipType: 2, characterIds: ['2305843009213693952'] }),
    };
    try {
      const firstBuild = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: roots.join(';'),
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        fill,
      });
      expect(firstBuild.incremental?.partners).toEqual([]);
      expect(Number(firstBuild.partners.find((p) => p.membershipId === PARTNER)?.activitiesTogether)).toBe(1);

      history.push({ id: second, period: '2017-04-02T20:00:00Z', seconds: 900 });
      activities.push({
        instance_id: second,
        duration_seconds: 900,
        period: '2017-04-02T20:00:00Z',
        membership_type: 2,
      });
      const refreshed = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: roots.join(';'),
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        previous: firstBuild,
        fill,
      });
      const partner = refreshed.partners.find((p) => p.membershipId === PARTNER);
      expect(Number(partner?.activitiesTogether)).toBe(2);
      expect(Number(partner?.timeTogetherSeconds)).toBe(2700);
      const filledIds = (refreshed.bungieFilled || []).map((row) => row[0]);
      expect(filledIds.sort()).toEqual([first, second].sort());
      expect(new Set(filledIds).size).toBe(filledIds.length);
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handles */ }
    }
  });

  test('refresh after a newly covered archive game does not double the earlier Bungie fill', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-refresh-cover-'));
    const store = new PostArchiveStore(path.join(tmp, 'D1'));
    const archiveId = '5500000001';
    const bungieId = '6262248315';
    const bungie = {
      async get(url: string) {
        if (url.includes('/ActivityHistory/')) {
          return {
            data: {
              activities: [{
                period: '2017-03-26T20:00:00Z',
                activityDetails: { instanceId: bungieId, mode: 4, referenceId: 1 },
                values: { timePlayedSeconds: { basic: { value: 1800 } } },
              }],
            },
          };
        }
        return {
          data: {
            period: '2017-03-26T20:00:00Z',
            activityDetails: { mode: 4, referenceId: 1 },
            entries: [
              { player: { destinyUserInfo: { membershipId: SELF, displayName: 'Splashbear' } }, values: { timePlayedSeconds: { basic: { value: 1800 } } } },
              { player: { destinyUserInfo: { membershipId: PARTNER, displayName: 'hollz333' } }, values: { timePlayedSeconds: { basic: { value: 1800 } } } },
            ],
          },
        };
      },
    };
    let covered = false;
    const activities = [{
      instance_id: archiveId,
      duration_seconds: 600,
      period: '2016-06-01T20:00:00Z',
      membership_type: 2,
    }];
    const archivePartner = (): D1StoredPartner[] => covered
      ? [[PARTNER, 1, 600, '2016-06-01T20:00:00Z', archiveId, '2016-06-01T20:00:00Z', archiveId]]
      : [];
    const pw = {
      d1ConfiguredRoots: () => (covered ? ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'] : ['b1', 'b2', 'b3', 'b4', 'b5']),
      d1CoveragePlan: (_mid: string, unique: Array<{ instanceId: string }>) => {
        const cutoff = covered ? 6_000_000_000 : 5_000_000_000;
        const games = new Map<string, string>();
        for (const game of unique) {
          games.set(game.instanceId, Number(game.instanceId) <= cutoff ? 'covered:d1' : 'uncovered:above');
        }
        return { coverage: { complete: false, coveredInstances: covered ? 1 : 0 }, games };
      },
      fillD1Names: async () => undefined,
      getPartners: async (_ids: string[], instances: Array<{ instanceId: string }>) => {
        const rows = archivePartner().filter((row) => instances.some((game) => game.instanceId === row[4]));
        const capture = currentD1Capture();
        if (capture) capture.partners = rows;
        return {
          partners: rows.map((row) => ({
            membershipId: row[0],
            displayName: 'hollz333',
            activitiesTogether: row[1],
            timeTogetherSeconds: row[2],
            firstPlayedTogether: row[3] || undefined,
            firstInstanceId: row[4] || undefined,
            lastPlayedTogether: row[5] || undefined,
            lastInstanceId: row[6] || undefined,
          })),
          totalPartners: rows.length,
          coverage: { complete: false, coveredInstances: rows.length },
        };
      },
    };
    const archive = { getPlayerActivitiesMultiTier: async () => ({ activities }) };
    const fill = {
      bungie,
      store,
      account: async () => ({ membershipType: 2, characterIds: ['2305843009213693952'] }),
    };
    try {
      const firstBuild = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: 'b1;b2;b3;b4;b5',
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        fill,
      });
      // Above the 5-root cutoff, the archive game is a Bungie fill.
      expect(Number(firstBuild.partners.find((p) => p.membershipId === PARTNER)?.activitiesTogether)).toBe(2);
      expect(Number(firstBuild.partners.find((p) => p.membershipId === PARTNER)?.timeTogetherSeconds)).toBe(2400);

      covered = true;
      const refreshed = await buildD1Summary({
        archive: archive as never,
        pw: pw as never,
        mid: SELF,
        rootsFp: 'b1;b2;b3;b4;b5;b6',
        caveat: 'note',
        job: fakeJob(),
        signal: { aborted: false },
        membershipType: 2,
        previous: firstBuild,
        fill,
      });
      const partner = refreshed.partners.find((p) => p.membershipId === PARTNER);
      expect(Number(partner?.activitiesTogether)).toBe(2);
      expect(Number(partner?.timeTogetherSeconds)).toBe(2400);
      const filledIds = (refreshed.bungieFilled || []).map((row) => row[0]);
      expect(filledIds).toEqual([bungieId]);
      expect(new Set(filledIds).size).toBe(filledIds.length);
      expect(refreshed.incremental?.partners).toEqual(archivePartner());
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows handles */ }
    }
  });

  test('the schema bump invalidates old D1 caches', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-schema-'));
    const mid = '4611686018427387907';
    const acct = path.join(dir, 'summaries', 'acct');
    fs.mkdirSync(acct, { recursive: true });
    const legacy = oldSummary(mid, 2);
    fs.writeFileSync(path.join(acct, `D1-${mid}.json.gz`), zlib.gzipSync(JSON.stringify(legacy)));
    fs.writeFileSync(d1DiskCachePath(dir, mid, 2), zlib.gzipSync(JSON.stringify(legacy)));
    expect(readD1Summary(dir, mid, 2)).toBeUndefined();
    expect(readD1Summary(dir, mid)).toBeUndefined();

    const store = new D1PlayedWithJobStore(dir);
    const key = d1AccountCacheKey(mid, 'roots', 2);
    expect(store.getCached(key)).toBeUndefined();

    const current = { ...legacy, schema: 2, partners: [{ membershipId: PARTNER, displayName: 'hollz333', activitiesTogether: 1, timeTogetherSeconds: 1800 }] };
    writeD1Summary(dir, current);
    expect(readD1Summary(dir, mid, 2)?.partners[0]?.membershipId).toBe(PARTNER);
    expect(store.getCached(key)?.schema).toBe(2);
    store.clear();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows handles */ }
  });
});
