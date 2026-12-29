/**
 * D1 Played With job store: cache (no limit key), disk persist, waiters, roots invalidation.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  D1PlayedWithJobStore,
  d1AccountCacheKey,
  d1DiskCachePath,
  d1RootsFingerprint,
} from '../services/d1-played-with-jobs';
import express from 'express';
import type { AddressInfo } from 'net';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { d1PlayedWithJobs } from '../services/d1-played-with-jobs';

function bag(mid: string, rootsFp: string, partnerCount: number, games = 3) {
  const partners = Array.from({ length: partnerCount }, (_, i) => ({
    membershipId: String(2000000000000 + i),
    displayName: `P${i}`,
    activitiesTogether: partnerCount - i,
    timeTogetherSeconds: 60,
  }));
  return {
    partners,
    totalPartners: partnerCount,
    truncated: false,
    games,
    account: {
      id: mid,
      name: null,
      membershipType: 1 as number | null,
      platform: 'Xbox' as string | null,
      game: 'D1' as const,
      status: 'ready' as const,
      included: true,
      games,
    },
    coverage: { complete: false },
    d1CoverageCaveat: 'test',
    builtAt: Date.now(),
    rootsFingerprint: rootsFp,
  };
}

describe('D1PlayedWithJobStore', () => {
  let store: D1PlayedWithJobStore;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd1pw-cache-'));
    store = new D1PlayedWithJobStore(tmpDir);
  });

  afterEach(() => {
    store.clear();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* */
    }
  });

  test('second identical key is served from cache without rebuilding', async () => {
    let builds = 0;
    const key = d1AccountCacheKey('1000000000001', 'r1;r2');
    const build = async () => {
      builds += 1;
      return bag('1000000000001', 'r1;r2', 1);
    };
    const j1 = store.ensureJob(key, '1000000000001', build);
    await j1.promise;
    expect(builds).toBe(1);
    const j2 = store.ensureJob(key, '1000000000001', build);
    await j2.promise;
    expect(builds).toBe(1);
    expect(j2.result?.games).toBe(3);
  });

  test('cache key ignores limit — different limits share one build', async () => {
    let builds = 0;
    const key = d1AccountCacheKey('1000000000099', 'roots');
    const build = async () => {
      builds += 1;
      return bag('1000000000099', 'roots', 50);
    };
    await store.ensureJob(key, '1000000000099', build).promise;
    await store.ensureJob(key, '1000000000099', build).promise;
    expect(builds).toBe(1);
    // Key shape has the schema segment and no limit segment.
    expect(key.split('|')).toEqual(['D1', '1000000000099', 's2', 'roots']);
  });

  test('new store instance reads persisted disk cache', async () => {
    const key = d1AccountCacheKey('1000000000005', 'roots');
    await store.ensureJob(key, '1000000000005', async () => bag('1000000000005', 'roots', 4, 7)).promise;
    expect(fs.existsSync(d1DiskCachePath(tmpDir, '1000000000005', 1))).toBe(true);

    const store2 = new D1PlayedWithJobStore(tmpDir);
    let builds = 0;
    const j = store2.ensureJob(key, '1000000000005', async () => {
      builds += 1;
      return bag('1000000000005', 'roots', 4, 7);
    });
    await j.promise;
    expect(builds).toBe(0);
    expect(j.result?.games).toBe(7);
    store2.clear();
  });

  test('roots fingerprint change keeps memory and disk summary for a background refresh', async () => {
    const key = d1AccountCacheKey('1000000000004', 'old');
    await store.ensureJob(key, '1000000000004', async () => bag('1000000000004', 'old', 0, 9)).promise;
    expect(store.getCached(key)?.games).toBe(9);
    store.invalidateIfRootsChanged('old;new');
    const newKey = d1AccountCacheKey('1000000000004', 'old;new');
    const kept = store.getCached(newKey);
    expect(kept?.games).toBe(9);
    expect(store.isStale(kept!, 'old;new')).toBe(true);
    const reopened = new D1PlayedWithJobStore(tmpDir);
    expect(reopened.getCached(newKey)?.games).toBe(9);
    reopened.clear();
  });

  test('concurrent identical keys share one in-flight job', async () => {
    let builds = 0;
    const key = d1AccountCacheKey('1000000000002', 'roots');
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const build = async () => {
      builds += 1;
      await gate;
      return bag('1000000000002', 'roots', 0, 1);
    };
    const a = store.ensureJob(key, '1000000000002', build);
    const b = store.ensureJob(key, '1000000000002', build);
    expect(a).toBe(b);
    expect(a.waiters).toBe(2);
    release();
    await a.promise;
    expect(builds).toBe(1);
  });

  test('disconnect during wait still caches finished result', async () => {
    const key = d1AccountCacheKey('1000000000003', 'roots');
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const job = store.ensureJob(key, '1000000000003', async () => {
      await gate;
      return bag('1000000000003', 'roots', 2, 5);
    });
    // Wait until the build is actually running, then simulate disconnect.
    for (let i = 0; i < 40 && job.status !== 'running'; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(job.status).toBe('running');
    store.releaseWaiter(key);
    release();
    await job.promise;
    expect(job.status).toBe('done');
    expect(store.getCached(key)?.games).toBe(5);
  });

  test('two joiners, one leaves, other still gets the result', async () => {
    const key = d1AccountCacheKey('1000000000010', 'roots');
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const a = store.ensureJob(key, '1000000000010', async () => {
      await gate;
      return bag('1000000000010', 'roots', 3, 4);
    });
    const b = store.ensureJob(key, '1000000000010', async () => bag('1000000000010', 'roots', 3, 4));
    expect(a).toBe(b);
    store.releaseWaiter(key); // one leaves
    release();
    await b.promise;
    expect(b.result?.games).toBe(4);
    expect(store.getCached(key)?.partners).toHaveLength(3);
  });

  test('queued job with zero waiters is dropped before start', async () => {
    // Force a busy gate so the second job stays queued.
    const busyKey = d1AccountCacheKey('1000000000020', 'roots');
    let releaseBusy!: () => void;
    const busyGate = new Promise<void>((r) => {
      releaseBusy = r;
    });
    store.ensureJob(busyKey, '1000000000020', async () => {
      await busyGate;
      return bag('1000000000020', 'roots', 0);
    });

    const queuedKey = d1AccountCacheKey('1000000000021', 'roots');
    let builds = 0;
    const queued = store.ensureJob(queuedKey, '1000000000021', async () => {
      builds += 1;
      return bag('1000000000021', 'roots', 0);
    });
    expect(queued.status).toBe('queued');
    store.releaseWaiter(queuedKey);
    releaseBusy();
    await busyGate;
    await new Promise((r) => setTimeout(r, 50));
    await queued.promise;
    expect(builds).toBe(0);
    expect(store.getCached(queuedKey)).toBeUndefined();
  });

  test('d1RootsFingerprint is stable and order-preserving', () => {
    expect(d1RootsFingerprint(['a', 'b'])).toBe('a;b');
    expect(d1RootsFingerprint([' a ', '', 'b'])).toBe('a;b');
  });
});

describe('GET /played-with/capabilities + D1 stats limit/truncate', () => {
  afterEach(() => d1PlayedWithJobs.clear());

  test('probe is cheap: no archive getPlayerActivitiesMultiTier', async () => {
    let archiveCalls = 0;
    const archive = {
      getPlayerActivitiesMultiTier: async () => {
        archiveCalls += 1;
        return { activities: [] };
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'D1 coverage: test',
      cfg: { d1Roots: ['/tmp/fake'] },
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/capabilities`);
      expect(r.status).toBe(200);
      const j: any = await r.json();
      expect(j.d1.available).toBe(true);
      expect(j.d1.coverageNote).toMatch(/D1 coverage/);
      expect(archiveCalls).toBe(0);
    } finally {
      srv.close();
    }
  });

  test('probe available:false when no roots', async () => {
    const pw = {
      d1PlayedWithAvailable: () => false,
      d1CoverageNote: () => 'D1 coverage: no played-with roots configured. D1 Played With is not available.',
    };
    const app = express();
    app.use('/played-with', createPlayedWithRouter({} as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const j: any = await (
        await fetch(`http://127.0.0.1:${port}/played-with/capabilities`)
      ).json();
      expect(j.d1.available).toBe(false);
    } finally {
      srv.close();
    }
  });

  test('different request limits share one build; truncated/totalPartners honest', async () => {
    process.env.D1_PLAYED_WITH_WAIT_MS = '50';
    let builds = 0;
    const partners = Array.from({ length: 12 }, (_, i) => ({
      membershipId: String(3000000000000 + i),
      displayName: `P${i}`,
      activitiesTogether: 12 - i,
      timeTogetherSeconds: 10,
    }));
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({
        activities: Array.from({ length: 5 }, (_, i) => ({
          instance_id: String(1000 + i),
          membership_type: 1,
          duration_seconds: 60,
          period: '2015-01-01T00:00:00Z',
          mode: 4,
          activity_hash: 1,
        })),
      }),
      getPlayerActivitiesForPlayedWith: async function (this: any, mid: string, opts: any) {
        return this.getPlayerActivitiesMultiTier(mid, opts);
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'note',
      d1ConfiguredRoots: () => ['root-a'],
      getPartners: async (_s: string[], _i: unknown[], limit: number) => {
        builds += 1;
        return {
          partners: partners.slice(0, limit),
          totalPartners: partners.length,
          coverage: { complete: false },
        };
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      // Cold with limit 5
      let r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ['1000000000001'], game: 'D1', limit: 5 }),
      });
      let j: any = await r.json();
      for (let i = 0; i < 40 && j.pending; i++) {
        await new Promise((x) => setTimeout(x, 50));
        r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ membershipIds: ['1000000000001'], game: 'D1', limit: 5 }),
        });
        j = await r.json();
      }
      expect(j.pending).toBe(false);
      expect(j.partners.length).toBe(5);
      expect(j.totalPartners).toBe(12);
      expect(j.truncated).toBe(true);
      const buildsAfterFirst = builds;

      // Different limit must not rebuild.
      r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ['1000000000001'], game: 'D1', limit: 100 }),
      });
      j = await r.json();
      expect(j.pending).toBe(false);
      expect(j.partners.length).toBe(12);
      expect(j.totalPartners).toBe(12);
      expect(j.truncated).toBe(false);
      expect(builds).toBe(buildsAfterFirst);
    } finally {
      srv.close();
      delete process.env.D1_PLAYED_WITH_WAIT_MS;
    }
  });

  test('3-account merge counts shared partners once; 4th account dequeues instead of staying stuck', async () => {
    process.env.D1_PLAYED_WITH_WAIT_MS = '30';
    const mkPartners = (offset: number, shared: boolean) => {
      const list = Array.from({ length: 8 }, (_, i) => ({
        membershipId: String(4000000000000 + offset + i),
        displayName: `A${offset}-${i}`,
        activitiesTogether: 1,
        timeTogetherSeconds: 10,
      }));
      if (shared) {
        list.push({
          membershipId: '4000000000999',
          displayName: 'Shared',
          activitiesTogether: 5,
          timeTogetherSeconds: 50,
        });
      }
      return list;
    };
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({
        activities: [{ instance_id: '1', membership_type: 2, duration_seconds: 10, period: '2015-01-01T00:00:00Z', mode: 4, activity_hash: 1 }],
      }),
      getPlayerActivitiesForPlayedWith: async function (this: any, mid: string, opts: any) {
        return this.getPlayerActivitiesMultiTier(mid, opts);
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'note',
      d1ConfiguredRoots: () => ['root-a'],
      getPartners: async (selfIds: string[]) => {
        const mid = selfIds[0];
        const offset = mid.endsWith('1') ? 0 : mid.endsWith('2') ? 100 : 200;
        const partners = mkPartners(offset, true);
        return { partners, totalPartners: partners.length, coverage: {} };
      },
    };
    const ids = ['1000000000001', '1000000000002', '1000000000003', '1000000000004'];
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      let r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ids, game: 'D1', limit: 50 }),
      });
      let j: any = await r.json();
      // Initial poll caps concurrent cold builds at 3 → 4th id starts queued
      expect(j.accounts.some((a: any) => a.id === '1000000000004' && a.status === 'queued')).toBe(true);
      for (let i = 0; i < 60 && j.pending; i++) {
        await new Promise((x) => setTimeout(x, 40));
        r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ membershipIds: ids, game: 'D1', limit: 50 }),
        });
        j = await r.json();
      }
      // Once polling settles, all 4 accounts are ready (none stuck in queued)
      expect(j.pending).toBe(false);
      expect(j.accounts.every((a: any) => a.status === 'ready')).toBe(true);
      // 8*3 + 1 shared = 25 distinct (4th reuses offset 200 in this mock)
      expect(j.totalPartners).toBe(25);
      expect(j.partners.filter((p: any) => p.membershipId === '4000000000999')).toHaveLength(1);
      expect(j.partners.some((p: any) => ids.includes(p.membershipId))).toBe(false);
    } finally {
      srv.close();
      delete process.env.D1_PLAYED_WITH_WAIT_MS;
    }
  });

  test('POST /stats probe:true skips archive reads', async () => {
    let archiveCalls = 0;
    const archive = {
      getPlayerActivitiesMultiTier: async () => {
        archiveCalls += 1;
        return { activities: [] };
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'note',
      getPartners: async () => ({ partners: [], coverage: {} }),
      cfg: { d1Roots: ['root'] },
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ['1000000000001'], game: 'D1', probe: true }),
      });
      const j: any = await r.json();
      expect(j.available).toBe(true);
      expect(j.probe).toBe(true);
      expect(archiveCalls).toBe(0);
    } finally {
      srv.close();
    }
  });

  test('decrements job waiters at most once on response finish without cancelling a queued job', async () => {
    const store = new D1PlayedWithJobStore('');
    let releaseFirst!: () => void;
    const blocker = new Promise<void>((r) => { releaseFirst = r; });
    const k1 = d1AccountCacheKey('1001', 'fp');
    const k2 = d1AccountCacheKey('1002', 'fp');
    store.ensureJob(k1, '1001', async () => { await blocker; return bag('1001', 'fp', 0, 0); });
    const j2 = store.ensureJob(k2, '1002', async () => bag('1002', 'fp', 0, 0));
    expect(j2.status).toBe('queued');
    expect(j2.waiters).toBe(1);

    // Normal 202 response finish decrements waiter to 0 without aborting the queued job
    store.releaseWaiter(k2, { cancelIfIdle: false });
    expect(j2.waiters).toBe(0);
    expect(j2.aborted).toBe(false);
    expect(j2.status).toBe('queued');

    // Also verify HTTP 202 finish + close decrements route waiter count cleanly back to 0 (at most once)
    const rootsFp = d1RootsFingerprint(['root-waiter']);
    const mid = '1000000000099';
    const key = d1AccountCacheKey(mid, rootsFp);
    let releaseHttp!: () => void;
    const httpBlocker = new Promise<void>((r) => { releaseHttp = r; });
    const archive = {
      getPlayerActivitiesMultiTier: async () => {
        await httpBlocker;
        return { activities: [] };
      },
      getPlayerActivitiesForPlayedWith: async function (this: any, m: string, opts: any) {
        return this.getPlayerActivitiesMultiTier(m, opts);
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1ConfiguredRoots: () => ['root-waiter'],
      d1CoverageNote: () => 'note',
      getPartners: async () => ({ partners: [], coverage: {} }),
    };
    const releaseSpy = jest.spyOn(d1PlayedWithJobs, 'releaseWaiter');
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: [mid], game: 'D1', limit: 10 }),
      });
      expect(r.status).toBe(202);
      await new Promise((res) => setTimeout(res, 25));
      const job = d1PlayedWithJobs.getJob(key);
      expect(job).toBeDefined();
      expect(job!.waiters).toBe(0);
      expect(job!.aborted).toBe(false);
      // Both 'finish' and 'close' can fire for the response, but releaseWaiter must run once for this key.
      const callsForKey = releaseSpy.mock.calls.filter((c) => c[0] === key);
      expect(callsForKey).toHaveLength(1);
    } finally {
      releaseSpy.mockRestore();
      releaseHttp();
      releaseFirst();
      srv.close();
    }
  });

  test('POST /stats with >3 D1 accounts dequeues and finishes remaining accounts across polls', async () => {
    const ids = ['1000000000011', '1000000000012', '1000000000013', '1000000000014'];
    const built = new Set<string>();
    const archive = {
      getPlayerActivitiesMultiTier: async (mid: string) => {
        built.add(mid);
        return { activities: [] };
      },
      getPlayerActivitiesForPlayedWith: async function (this: any, mid: string, opts: any) {
        return this.getPlayerActivitiesMultiTier(mid, opts);
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1ConfiguredRoots: () => ['root-four'],
      d1CoverageNote: () => 'note',
      getPartners: async () => ({ partners: [], coverage: {} }),
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      // First request builds up to 3 uncached accounts and marks the 4th queued
      const r1 = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ids, game: 'D1', limit: 10 }),
      });
      const j1: any = await r1.json();
      expect(r1.status).toBe(202);
      expect(j1.pending).toBe(true);
      expect(j1.accounts.find((a: any) => a.id === ids[3])?.status).toBe('queued');

      // Second request serves the 3 cached accounts and builds the 4th (never stuck in queued)
      const r2 = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ids, game: 'D1', limit: 10 }),
      });
      const j2: any = await r2.json();
      expect(r2.status).toBe(200);
      expect(j2.pending).toBe(false);
      expect(j2.accounts.length).toBe(4);
      expect(built.size).toBe(4);
    } finally {
      srv.close();
    }
  });

  test('POST /stats forwards coveredInstances and totalInstances in D1 coverage', async () => {
    const archive = {
      getPlayerActivitiesMultiTier: async () => ({
        activities: [
          { instance_id: '1', membership_type: 1, duration_seconds: 60, period: '2015-01-01T00:00:00Z', mode: 4, activity_hash: 1 },
          { instance_id: '2', membership_type: 1, duration_seconds: 60, period: '2016-10-01T00:00:00Z', mode: 4, activity_hash: 1 },
        ],
      }),
      getPlayerActivitiesForPlayedWith: async function (this: any, mid: string, opts: any) {
        return this.getPlayerActivitiesMultiTier(mid, opts);
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1ConfiguredRoots: () => ['root-cov'],
      d1CoverageNote: () => 'note',
      getPartners: async () => ({
        partners: [],
        coverage: { complete: false, coveredInstances: 1, totalInstances: 2 },
      }),
    };
    const app = express();
    app.use(express.json());
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: ['1000000000077'], game: 'D1', limit: 10 }),
      });
      const j: any = await r.json();
      expect(r.status).toBe(200);
      expect(j.coverage.coveredInstances).toBe(1);
      expect(j.coverage.totalInstances).toBe(2);
      expect(j.coverage.complete).toBe(false);
    } finally {
      srv.close();
    }
  });
});
