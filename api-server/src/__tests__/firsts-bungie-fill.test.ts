import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import http from 'http';
import { DuckDBInstance } from '@duckdb/node-api';
import { buildFirstsFacts } from '../services/firsts-facts-index';
import { readGameSegmentCoverage } from '../services/firsts-archive-compute';
import {
  FirstsPgcrFactsStore,
  computeFullAccountFirsts,
  extractPgcrFacts,
  selectInstanceIdsNeedingPgcr,
} from '../services/firsts-bungie-fill';
import { FirstsSummaryStore } from '../services/firsts-summary.store';
import { createFirstsRouter } from '../routes/firsts.routes';
import { runFirstsWorkerPass } from '../workers/firsts-summary.worker';
import type { FactsIndexRow } from '../services/firsts-rules';

async function writeParquetRoot(dir: string, game: 'D1' | 'D2', rows: Array<Record<string, unknown>>): Promise<void> {
  const base = game === 'D1' ? path.join(dir, 'act') : dir;
  const d = path.join(base, 'mid_bucket=0');
  fs.mkdirSync(d, { recursive: true });
  const inst = await DuckDBInstance.create(':memory:');
  const conn = await inst.connect();
  await conn.run("SET TimeZone='UTC'");
  try {
    const vals = rows
      .map(
        (r) =>
          '(' +
          [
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
          ].join(', ') +
          ')'
      )
      .join(', ');
    await conn.run(
      'COPY (SELECT * FROM (VALUES ' +
        vals +
        ") AS t(instance_id, period, activity_hash, mode, membership_id, membership_type, character_id, completed, deaths, duration_seconds)) TO '" +
        path.join(d, 'instances.parquet').replace(/\\/g, '/') +
        "' (FORMAT parquet)"
    );
  } finally {
    conn.closeSync();
    inst.closeSync();
  }
}

describe('firsts-bungie-fill, store, worker, and endpoint', () => {
  test('extractPgcrFacts and selectInstanceIdsNeedingPgcr keep PGCR calls minimal', () => {
    const facts = extractPgcrFacts(
      {
        period: '2026-12-01T10:00:00Z',
        entries: [
          { player: { destinyUserInfo: { membershipId: '1001' } }, values: { deaths: { basic: { value: 0 } } } },
          { player: { destinyUserInfo: { membershipId: '2002' } }, values: { deaths: { basic: { value: 2 } } } },
        ],
      },
      'D2'
    );
    expect(facts).toEqual({ p: '2026-12-01T10:00:00.000Z', r: 2, td: 2, dm: 0 });

    const archiveRows: FactsIndexRow[] = [
      {
        game: 'D1', instanceId: '100', period: '2015-06-01T00:00:00.000Z', activityHash: '2659248071',
        mode: 4, membershipId: '1001', membershipType: 1, characterId: 'c1', completed: true,
        deaths: 1, rosterSize: 6, teamDeaths: 3, deathsMissing: 0,
      },
    ];
    const bungieRows: FactsIndexRow[] = [
      // Later VoG Normal clear -> already covered by earlier archive clear, no PGCR needed
      {
        game: 'D1', instanceId: '700', period: '2017-05-01T00:00:00.000Z', activityHash: '2659248071',
        mode: 4, membershipId: '1001', membershipType: 1, characterId: 'c1', completed: true,
        deaths: 0, rosterSize: 0, teamDeaths: 0, deathsMissing: 0,
      },
      // First 390 VoG clear -> needs PGCR
      {
        game: 'D1', instanceId: '701', period: '2017-06-02T00:00:00.000Z', activityHash: '856898338',
        mode: 4, membershipId: '1001', membershipType: 1, characterId: 'c1', completed: true,
        deaths: 1, rosterSize: 0, teamDeaths: 0, deathsMissing: 0,
      },
    ];
    expect(selectInstanceIdsNeedingPgcr('D1', bungieRows, archiveRows)).toEqual(['701']);
  });

  test('segment coverage + Bungie post-archive fill + store cache + worker + GET /firsts endpoint', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firsts-pr3-'));
    try {
      const d1Root = path.join(tmp, 'src-d1');
      const idxDir = path.join(tmp, 'idx');
      const summaryDir = path.join(tmp, 'summaries');

      // Archive has segment covering up to instance_id 5000 (another player has 5000; account 1001 only has 1000)
      await writeParquetRoot(d1Root, 'D1', [
        { instance_id: 1000, period: '2015-06-29 09:03:41', activity_hash: 2659248071, mode: 4, membership_id: 1001, membership_type: 1, character_id: 801, completed: true, deaths: 1, duration_seconds: 2400 },
        { instance_id: 5000, period: '2016-12-18 17:00:00', activity_hash: 2659248071, mode: 4, membership_id: 9999, membership_type: 1, character_id: 999, completed: true, deaths: 0, duration_seconds: 1800 },
      ]);

      await buildFirstsFacts({
        out: idxDir,
        roots: [{ game: 'D1', name: 'd1_b6_hs', path: d1Root }],
        threads: 2,
        memoryLimit: '512MB',
      });

      // 1) Segment coverage comes from the segment (5000), NOT account 1001's last row (1000)
      const cov = await readGameSegmentCoverage({ indexDir: idxDir, game: 'D1' });
      expect(cov.maxInstanceId).toBe(5000n);
      expect(cov.maxPeriod).toBe('2016-12-18T17:00:00.000Z');

      // Mock Bungie client: active char 801, one post-archive 390 VoG clear (6461) + one archived row (4000, skipped)
      const calls: string[] = [];
      const mockBungie = {
        async get(url: string) {
          calls.push(url);
          if (url.includes('/Account/1001/')) {
            return { data: { characters: [{ characterBase: { characterId: '801' } }] } };
          }
          if (url.includes('/Stats/ActivityHistory/1/1001/801/')) {
            return {
              data: {
                activities: [
                  {
                    period: '2017-06-02T06:54:34Z',
                    activityDetails: { instanceId: '6461', referenceId: 856898338, mode: 4 },
                    values: { completed: { basic: { value: 1 } }, deaths: { basic: { value: 0 } } },
                  },
                  {
                    period: '2016-01-01T00:00:00Z',
                    activityDetails: { instanceId: '4000', referenceId: 2659248071, mode: 4 },
                    values: { completed: { basic: { value: 1 } }, deaths: { basic: { value: 0 } } },
                  },
                ],
              },
            };
          }
          if (url.includes('/PostGameCarnageReport/6461/')) {
            return {
              period: '2017-06-02T06:54:34Z',
              entries: [
                { player: { destinyUserInfo: { membershipId: '1001' } }, values: { deaths: { basic: { value: 0 } } } },
                { player: { destinyUserInfo: { membershipId: '2002' } }, values: { deaths: { basic: { value: 0 } } } },
              ],
            };
          }
          throw new Error('Unexpected URL: ' + url);
        },
      };

      const pgcrStore = new FirstsPgcrFactsStore(path.join(summaryDir, 'pgcr_facts'));
      const full = await computeFullAccountFirsts({
        indexDir: idxDir,
        game: 'D1',
        membershipType: 1,
        membershipId: '1001',
        pgcrFactsStore: pgcrStore,
        bungieClient: mockBungie,
        pgcrDelayMs: 0,
      });

      expect(full.summary.source).toBe('archive+bungie');
      expect(full.summary.archiveWatermark).toBe('2015-06-29T09:03:41.000Z');
      expect(full.summary.fill.segmentMaxInstanceId).toBe('5000');
      expect(full.summary.fill.pgcrsFromBungie).toBe(1);
      expect(full.summary.firstCompletions.map((f) => f.instanceId)).toEqual(['1000', '6461']);
      expect(full.summary.firstCompletions[1].isFlawless).toBe(true);
      expect(calls.some((u) => u.includes('mode=4'))).toBe(true);

      // Second run reuses PGCR facts cache (0 Bungie PGCR calls)
      const full2 = await computeFullAccountFirsts({
        indexDir: idxDir,
        game: 'D1',
        membershipType: 1,
        membershipId: '1001',
        pgcrFactsStore: pgcrStore,
        bungieClient: mockBungie,
        pgcrDelayMs: 0,
      });
      expect(full2.summary.fill.pgcrsFromCache).toBe(1);
      expect(full2.summary.fill.pgcrsFromBungie).toBe(0);

      // 2) Store + HTTP endpoint (202 on cold waitMs=0, then 200 cached, 400 on bad params)
      const store = new FirstsSummaryStore({
        indexDir: idxDir,
        summaryDir: path.join(tmp, 'store'),
        waitMs: 0,
        cacheMs: 4 * 3600_000,
        bungieClient: mockBungie,
        pgcrDelayMs: 0,
      });
      const app = express();
      app.use('/firsts', createFirstsRouter(store));
      const server = await new Promise<http.Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const port = (server.address() as { port: number }).port;
        const base = 'http://127.0.0.1:' + port;

        const bad = await fetch(base + '/firsts/D3/1/1001');
        expect(bad.status).toBe(400);

        const first = await fetch(base + '/firsts/D1/1/1001');
        expect(first.status).toBe(202);
        const body202 = (await first.json()) as any;
        expect(body202.status).toBe('building');

        // Wait briefly for in-flight job to complete, then expect 200
        let readyBody: any = null;
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 100));
          const r = await fetch(base + '/firsts/D1/1/1001');
          if (r.status === 200) {
            readyBody = await r.json();
            break;
          }
        }
        expect(readyBody?.status).toBe('ready');
        expect(readyBody?.summary?.firstCompletions?.map((f: any) => f.instanceId)).toEqual(['1000', '6461']);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      // 3) Worker pass drains requests.jsonl
      const workerStore = new FirstsSummaryStore({
        indexDir: idxDir,
        summaryDir: path.join(tmp, 'worker-store'),
        bungieClient: mockBungie,
        pgcrDelayMs: 0,
      });
      workerStore.appendRequest({ game: 'D1', membershipType: 1, membershipId: '1001' });
      const processed = await runFirstsWorkerPass(workerStore);
      expect(processed).toBe(1);
      expect(workerStore.readCached('D1-1-1001')?.firstCompletions.length).toBe(2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60000);
  test('failed or skipped history is saved as incomplete, never served as ready, and backs off', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firsts-pr3-inc-'));
    try {
      const d1Root = path.join(tmp, 'src-d1');
      const idxDir = path.join(tmp, 'idx');
      await writeParquetRoot(d1Root, 'D1', [
        { instance_id: 1000, period: '2015-06-29 09:03:41', activity_hash: 2659248071, mode: 4, membership_id: 1001, membership_type: 1, character_id: 801, completed: true, deaths: 1, duration_seconds: 2400 },
      ]);
      await buildFirstsFacts({ out: idxDir, roots: [{ game: 'D1', name: 'd1_b6_hs', path: d1Root }], threads: 2, memoryLimit: '512MB' });

      // No Bungie client (active ids supplied): post-archive range unchecked -> incomplete
      const noClient = await computeFullAccountFirsts({
        indexDir: idxDir, game: 'D1', membershipType: 1, membershipId: '1001', activeCharacterIds: ['801'], bungieApiKey: '',
      });
      expect(noClient.summary.fill.historyIncomplete).toBe(true);
      expect(noClient.summary.fill.incomplete).toBe(true);

      // Privacy error on history -> incomplete
      let historyCalls = 0;
      const privateBungie = {
        async get(url: string) {
          if (url.includes('/Stats/ActivityHistory/')) {
            historyCalls++;
            const err: any = new Error('Bungie 500 DestinyPrivacyRestriction');
            err.errorStatus = 'DestinyPrivacyRestriction';
            throw err;
          }
          throw new Error('Unexpected URL: ' + url);
        },
      };
      const priv = await computeFullAccountFirsts({
        indexDir: idxDir, game: 'D1', membershipType: 1, membershipId: '1001', activeCharacterIds: ['801'], bungieApiKey: '',
        bungieClient: privateBungie, pgcrDelayMs: 0,
      });
      expect(priv.summary.fill.historyIncomplete).toBe(true);
      expect(priv.summary.fill.incomplete).toBe(true);

      // Store: cold build that is incomplete is not served as ready (503 failed), and polls during backoff do not rebuild
      let clock = Date.now();
      const store = new FirstsSummaryStore({
        indexDir: idxDir, summaryDir: path.join(tmp, 'store'), waitMs: 5000,
        bungieClient: privateBungie, pgcrDelayMs: 0, now: () => clock,
      });
      const app = express();
      app.use('/firsts', createFirstsRouter(store));
      const server = await new Promise<http.Server>((resolve) => {
        const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      });
      try {
        const port = (server.address() as { port: number }).port;
        const url = 'http://127.0.0.1:' + port + '/firsts/D1/1/1001';
        const first = await fetch(url);
        expect(first.status).toBe(503);
        expect(((await first.json()) as any).status).toBe('failed');
        expect(store.readCached('D1-1-1001')?.fill.incomplete).toBe(true);
        const callsAfterFirst = historyCalls;
        for (let i = 0; i < 3; i++) expect((await fetch(url)).status).toBe(503);
        expect(historyCalls).toBe(callsAfterFirst);
        clock += 61_000;
        expect((await fetch(url)).status).toBe(503);
        expect(historyCalls).toBeGreaterThan(callsAfterFirst);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 60000);
});
