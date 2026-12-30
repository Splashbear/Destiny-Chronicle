import express, { Express } from 'express';
import request from 'supertest';
import { createDcPgcrRouter, PGCR_ARCHIVE_BATCH_MAX } from '../routes/dc-pgcr.routes';
import { BungieApiService } from '../services/bungie-api.service';
import { WatermarkService } from '../services/watermark.service';
import { installCors } from '../http/cors';

const SHARED = '500000123';

function row(game: 'D1' | 'D2', id: string) {
  return {
    game,
    instance_id: id,
    period: '2018-01-01T00:00:00Z',
    activity_hash: 1,
    membership_id: '1001',
    membership_type: 2,
    display_name: 'Player',
    character_id: '2001',
    kills: 1,
    deaths: 0,
    assists: 0,
    completed: 1,
    time_played_seconds: 600,
  };
}

function makeApp(lookup: (id: string, game?: string) => Promise<{ rows: any[]; unproven: boolean }>) {
  const bungie = { getBungiePgcr: jest.fn(async () => null) };
  const archive: any = {
    isAvailable: () => true,
    getActivitiesByInstanceId: jest.fn(async (id: string, game?: string) => (await lookup(id, game)).rows),
    getActivitiesByInstanceIdWithStatus: jest.fn(lookup),
  };
  const watermark = new WatermarkService('');
  (watermark as any).watermark = { max_instance_id: '17309999999', as_of: '2026-09-01' };
  const app: Express = express();
  app.use(express.json());
  app.use('/pgcr', createDcPgcrRouter(archive, bungie as unknown as BungieApiService, watermark));
  return { app, archive, bungie };
}

describe('archive-only PGCR batch', () => {
  it('advertises archive-only batch support for feature detection', async () => {
    const { app } = makeApp(async () => ({ rows: [], unproven: false }));
    const res = await request(app).get('/pgcr/batch/archive-status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ archiveOnlyBatch: true, maxBatch: PGCR_ARCHIVE_BATCH_MAX });
  });

  it('returns found, missing and timed-out ids without calling Bungie, keyed by game', async () => {
    const { app, bungie } = makeApp(async (id, game) => {
      if (id === SHARED && game === 'D1') return { rows: [row('D1', SHARED)], unproven: false };
      if (id === '700') return { rows: [], unproven: true };
      return { rows: [], unproven: false };
    });
    const d1 = await request(app).post('/pgcr/batch').send({ instanceIds: [SHARED, '701', '700', SHARED], game: 'D1', archiveOnly: true });
    expect(d1.status).toBe(200);
    expect(d1.body.archiveOnly).toBe(true);
    expect(d1.body.game).toBe('D1');
    expect(Object.keys(d1.body.found)).toEqual([SHARED]);
    expect(d1.body.found[SHARED].game).toBe('D1');
    expect(d1.body.missing).toEqual(['701']);
    expect(d1.body.timedOut).toEqual(['700']);

    const d2 = await request(app).post('/pgcr/batch?source=archive').send({ instanceIds: [SHARED], game: 'D2' });
    expect(d2.status).toBe(200);
    expect(d2.body.found).toEqual({});
    expect(d2.body.missing).toEqual([SHARED]);
    expect(bungie.getBungiePgcr).not.toHaveBeenCalled();
  });

  it('rejects an archive-only batch over the cap', async () => {
    const { app } = makeApp(async () => ({ rows: [], unproven: false }));
    const ids = Array.from({ length: PGCR_ARCHIVE_BATCH_MAX + 1 }, (_, i) => String(1000 + i));
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ids, game: 'D2', archiveOnly: true });
    expect(res.status).toBe(400);
  });

  it('keeps the old batch response shape when archive-only is not requested', async () => {
    const { app } = makeApp(async (id, game) => (game === 'D2' ? { rows: [row('D2', id)], unproven: false } : { rows: [], unproven: false }));
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: [SHARED], game: 'D2' });
    expect(res.status).toBe(200);
    expect(res.body[SHARED]).toBeTruthy();
    expect(res.body.found).toBeUndefined();
  });
});

describe('archive-only single lookup timeout', () => {
  it('returns 503 with Retry-After for an unproven archive-only miss, and 404 for a proven miss', async () => {
    const { app } = makeApp(async (id) => (id === '700' ? { rows: [], unproven: true } : { rows: [], unproven: false }));
    const timed = await request(app).get('/pgcr/700?game=D2&source=archive');
    expect(timed.status).toBe(503);
    expect(timed.headers['retry-after']).toBe('1');
    const miss = await request(app).get('/pgcr/701?game=D2&source=archive');
    expect(miss.status).toBe(404);
  });

  it('still falls back to Bungie for a normal lookup when the archive lookup is unproven', async () => {
    const { app, bungie } = makeApp(async () => ({ rows: [], unproven: true }));
    const res = await request(app).get('/pgcr/700?game=D2');
    expect(bungie.getBungiePgcr).toHaveBeenCalled();
    expect(res.status).toBe(404);
  });
});

describe('CORS exposes Retry-After', () => {
  it('sets Access-Control-Expose-Headers to Retry-After', async () => {
    const app = express();
    installCors(app, { enable: true, origin: 'https://destinychronicle.com' });
    app.get('/pgcr/:id', (_q, s) => { s.status(429).setHeader('Retry-After', '5').json({}); });
    const res = await request(app).get('/pgcr/1').set('Origin', 'https://destinychronicle.com');
    expect(res.headers['access-control-expose-headers']).toBe('Retry-After');
  });
});
