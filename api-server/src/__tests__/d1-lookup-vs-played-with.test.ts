/**
 * Behavioural: D1 lookup returns while a slow Played With job is in flight.
 */
import express from 'express';
import type { AddressInfo } from 'net';
import { createPlayerActivitiesRouter } from '../routes/player-activities.routes';
import { createPlayedWithRouter } from '../routes/played-with.routes';
import { d1PlayedWithJobs } from '../services/d1-played-with-jobs';

const MID = '1000000000001';

describe('D1 lookup vs Played With independence (behavioural)', () => {
  afterEach(() => d1PlayedWithJobs.clear());

  test('GET /players/:id/activities finishes while D1 PW is intentionally slow', async () => {
    let releasePw!: () => void;
    const pwGate = new Promise<void>((r) => {
      releasePw = r;
    });
    let pwStarted = false;

    const archive = {
      isAvailable: () => true,
      isGapLeanEnabled: () => false,
      getPlayerActivitiesMultiTier: async () => ({
        activities: [
          {
            instance_id: '100001',
            membership_id: MID,
            membership_type: 2,
            character_id: '1',
            activity_hash: 111,
            mode: 4,
            duration_seconds: 100,
            period: '2015-01-01T12:00:00Z',
            game: 'D1',
            completed: true,
          },
        ],
        tier: { source: 'd1_act', level: 'full', notes: [] },
      }),
    };

    const pw = {
      d1PlayedWithAvailable: () => true,
      d1CoverageNote: () => 'D1 coverage: test',
      d1ConfiguredRoots: () => ['root-a'],
      getPartners: async () => {
        pwStarted = true;
        await pwGate;
        return { partners: [], coverage: { complete: false } };
      },
    };

    const watermark = {
      getWatermark: async () => null,
      getCoverage: () => null,
    };

    const app = express();
    app.use(express.json());
    app.use('/players', createPlayerActivitiesRouter(archive as any, watermark as any));
    app.use('/played-with', createPlayedWithRouter(archive as any, pw as any));
    const srv = app.listen(0);
    const port = (srv.address() as AddressInfo).port;
    try {
      // Start a cold D1 PW (will hang in getPartners until release).
      void fetch(`http://127.0.0.1:${port}/played-with/stats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ membershipIds: [MID], game: 'D1', limit: 10 }),
      });
      // Give the PW handler a tick to start loading activities.
      await new Promise((r) => setTimeout(r, 50));

      const t0 = Date.now();
      const lookup = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities?game=D1`);
      const elapsed = Date.now() - t0;
      expect(lookup.status).toBe(200);
      expect(elapsed).toBeLessThan(2000);
      const body: any = await lookup.json();
      expect(Array.isArray(body.activities) || body.membershipId === MID).toBe(true);
    } finally {
      releasePw();
      srv.close();
      void pwStarted;
    }
  });
});
