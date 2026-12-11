/**
 * D1 Played With job store: cache, in-flight de-dupe, abort, roots invalidation.
 */
import {
  D1PlayedWithJobStore,
  d1AccountCacheKey,
  d1RootsFingerprint,
} from '../services/d1-played-with-jobs';
import express from 'express';
import type { AddressInfo } from 'net';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { d1PlayedWithJobs } from '../services/d1-played-with-jobs';

describe('D1PlayedWithJobStore', () => {
  let store: D1PlayedWithJobStore;

  beforeEach(() => {
    store = new D1PlayedWithJobStore();
  });

  afterEach(() => {
    store.clear();
  });

  test('second identical key is served from cache without rebuilding', async () => {
    let builds = 0;
    const key = d1AccountCacheKey('1000000000001', 'r1;r2', 50);
    const build = async () => {
      builds += 1;
      return {
        partners: [{ membershipId: '2000000000001', activitiesTogether: 1 }],
        totalPartners: 1,
        truncated: false,
        games: 3,
        account: {
          id: '1000000000001',
          name: null,
          membershipType: 1,
          platform: 'Xbox',
          game: 'D1' as const,
          status: 'ready' as const,
          included: true,
          games: 3,
        },
        coverage: { complete: false },
        d1CoverageCaveat: 'test',
        builtAt: Date.now(),
        rootsFingerprint: 'r1;r2',
      };
    };
    const j1 = store.ensureJob(key, '1000000000001', build);
    await j1.promise;
    expect(builds).toBe(1);
    const j2 = store.ensureJob(key, '1000000000001', build);
    await j2.promise;
    expect(builds).toBe(1);
    expect(j2.result?.games).toBe(3);
  });

  test('concurrent identical keys share one in-flight job', async () => {
    let builds = 0;
    const key = d1AccountCacheKey('1000000000002', 'roots', 50);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const build = async () => {
      builds += 1;
      await gate;
      return {
        partners: [],
        totalPartners: 0,
        truncated: false,
        games: 1,
        account: {
          id: '1000000000002',
          name: null,
          membershipType: 2,
          platform: 'PSN',
          game: 'D1' as const,
          status: 'ready' as const,
          included: true,
          games: 1,
        },
        coverage: {},
        d1CoverageCaveat: 'x',
        builtAt: Date.now(),
        rootsFingerprint: 'roots',
      };
    };
    const a = store.ensureJob(key, '1000000000002', build);
    const b = store.ensureJob(key, '1000000000002', build);
    expect(a).toBe(b);
    release();
    await a.promise;
    expect(builds).toBe(1);
  });

  test('abort marks job failed and cache stays empty', async () => {
    const key = d1AccountCacheKey('1000000000003', 'roots', 50);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const job = store.ensureJob(key, '1000000000003', async (_j, signal) => {
      await gate;
      if (signal.aborted) throw new Error('aborted');
      return {
        partners: [],
        totalPartners: 0,
        truncated: false,
        games: 0,
        account: {
          id: '1000000000003',
          name: null,
          membershipType: null,
          platform: null,
          game: 'D1' as const,
          status: 'ready' as const,
          included: true,
          games: 0,
        },
        coverage: {},
        d1CoverageCaveat: 'x',
        builtAt: Date.now(),
        rootsFingerprint: 'roots',
      };
    });
    store.abort(key);
    release();
    await job.promise;
    expect(job.error).toBe('aborted');
    expect(store.getCached(key)).toBeUndefined();
  });

  test('roots fingerprint change invalidates cache', async () => {
    const key = d1AccountCacheKey('1000000000004', 'old', 50);
    store.ensureJob(key, '1000000000004', async () => ({
      partners: [],
      totalPartners: 0,
      truncated: false,
      games: 9,
      account: {
        id: '1000000000004',
        name: null,
        membershipType: null,
        platform: null,
        game: 'D1' as const,
        status: 'ready' as const,
        included: true,
        games: 9,
      },
      coverage: {},
      d1CoverageCaveat: 'x',
      builtAt: Date.now(),
      rootsFingerprint: 'old',
    }));
    await store.getJob(key)!.promise;
    expect(store.getCached(key)?.games).toBe(9);
    store.invalidateIfRootsChanged('new');
    expect(store.getCached(key)).toBeUndefined();
  });

  test('d1RootsFingerprint is stable and order-preserving', () => {
    expect(d1RootsFingerprint(['a', 'b'])).toBe('a;b');
    expect(d1RootsFingerprint([' a ', '', 'b'])).toBe('a;b');
  });
});

describe('GET /played-with/capabilities', () => {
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
});
