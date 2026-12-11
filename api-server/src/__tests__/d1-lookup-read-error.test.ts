/**
 * Lookup must never return a silent empty success when a D1 root read fails.
 * Played With slow builder must not cause lookup to invent 0 rows.
 */
import express from 'express';
import type { AddressInfo } from 'net';
import { createPlayerActivitiesRouter } from '../routes/player-activities.routes';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { d1PlayedWithJobs } from '../services/d1-played-with-jobs';
import { isRetryableDuckDbError } from '../utils/duckdb-retry';

const MID = '1000000000001';

describe('D1 lookup read errors + Played With isolation', () => {
  afterEach(() => d1PlayedWithJobs.clear());

  test('Serialization / Parameter Not Resolved is retryable', () => {
    expect(isRetryableDuckDbError({ errorType: 'Serialization', message: 'Parameter Not Resolved' })).toBe(
      true
    );
    expect(isRetryableDuckDbError(new Error('Serialization Error: Parameter Not Resolved'))).toBe(true);
  });

  test('GET /players/:id/activities returns 503 on readError empty (not 0-row success)', async () => {
    const archive = {
      isAvailable: () => true,
      isGapLeanEnabled: () => false,
      getPlayerActivitiesMultiTier: async () => ({
        activities: [],
        knownPlayer: false,
        readError: true,
        tier: { level: 'absent', source: 'none', notes: ['Error reading D1 index'] },
      }),
    };
    const watermark = { getWatermark: async () => null, getCoverage: () => null };
    const app = express();
    app.use('/players', createPlayerActivitiesRouter(archive as any, watermark as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities?game=D1`);
      expect(r.status).toBe(503);
      const j: any = await r.json();
      expect(j.readError).toBe(true);
      expect(j.activities).toEqual([]);
      expect(j.error).toBe('archive_read_failed');
    } finally {
      srv.close();
    }
  });

  test('lookup stays correct while a slow Played With job runs (fake builder + prior cache)', async () => {
    let releasePw!: () => void;
    const pwGate = new Promise<void>((r) => {
      releasePw = r;
    });
    let lookupCalls = 0;
    const goodRow = {
      instance_id: '100001',
      membership_id: MID,
      membership_type: 2,
      character_id: '1',
      activity_hash: 111,
      mode: 4,
      duration_seconds: 100,
      period: '2015-01-01T12:00:00Z',
      game: 'D1',
    };
    const archive = {
      isAvailable: () => true,
      isGapLeanEnabled: () => false,
      getPlayerActivitiesMultiTier: async () => {
        lookupCalls += 1;
        return {
          activities: [goodRow],
          tier: { source: 'd1_act', level: 'partial', notes: [] },
          knownPlayer: true,
        };
      },
      getPlayerActivitiesForPlayedWith: async () => {
        await pwGate;
        return {
          activities: [goodRow],
          tier: { source: 'd1_act', level: 'partial', notes: [] },
          knownPlayer: true,
        };
      },
    };
    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'D1 coverage: test',
      d1ConfiguredRoots: () => ['root-a'],
      getPartners: async () => {
        await pwGate;
        return { partners: [], totalPartners: 0, coverage: { complete: false } };
      },
    };
    const watermark = { getWatermark: async () => null, getCoverage: () => null };
    const app = express();
    app.use(express.json());
    app.use('/players', createPlayerActivitiesRouter(archive as any, watermark as any));
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      void fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: [MID], game: 'D1', limit: 10 }),
      });
      await new Promise((r) => setTimeout(r, 40));
      const lookup = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities?game=D1`);
      expect(lookup.status).toBe(200);
      const body: any = await lookup.json();
      expect(body.activities?.length || body.coverage?.rowCount).toBeGreaterThan(0);
      expect(lookupCalls).toBeGreaterThanOrEqual(1);
    } finally {
      releasePw();
      srv.close();
    }
  });

  test('simulated mid-read failure surfaces as error after retry success path', async () => {
    let attempts = 0;
    const archive = {
      isAvailable: () => true,
      isGapLeanEnabled: () => false,
      getPlayerActivitiesMultiTier: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            activities: [],
            readError: true,
            knownPlayer: false,
            tier: { level: 'absent', source: 'none', notes: ['fail'] },
          };
        }
        return {
          activities: [
            {
              instance_id: '9',
              membership_id: MID,
              membership_type: 1,
              character_id: '1',
              activity_hash: 1,
              mode: 4,
              duration_seconds: 10,
              period: '2015-01-01T00:00:00Z',
              game: 'D1',
            },
          ],
          knownPlayer: true,
          tier: { level: 'partial', source: 'd1_act', notes: [] },
        };
      },
    };
    const watermark = { getWatermark: async () => null, getCoverage: () => null };
    const app = express();
    app.use('/players', createPlayerActivitiesRouter(archive as any, watermark as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      const fail = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities?game=D1`);
      expect(fail.status).toBe(503);
      const ok = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities?game=D1`);
      expect(ok.status).toBe(200);
    } finally {
      srv.close();
    }
  });
});
