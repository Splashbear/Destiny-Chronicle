
import express, { Express } from 'express';
import request from 'supertest';
import { createDcPgcrRouter } from '../routes/dc-pgcr.routes';
import { BungieApiService } from '../services/bungie-api.service';
import { WatermarkService } from '../services/watermark.service';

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

function makeApp(opts: {
  available?: boolean;
  batch?: (ids: string[], game: 'D1' | 'D2') => Promise<Map<string, { rows: any[]; unproven: boolean }>>;
  single?: (id: string, game?: string) => Promise<{ rows: any[]; unproven: boolean }>;
}) {
  const bungie = { getBungiePgcr: jest.fn(async () => null) };
  const single = jest.fn(opts.single ?? (async () => ({ rows: [], unproven: false })));
  const archive: any = {
    isAvailable: () => opts.available ?? true,
    getActivitiesByInstanceId: jest.fn(async (id: string, game?: string) => (await single(id, game)).rows),
    getActivitiesByInstanceIdWithStatus: single,
  };
  if (opts.batch) archive.getActivitiesByInstanceIdsWithStatus = jest.fn(opts.batch);
  const watermark = new WatermarkService('');
  (watermark as any).watermark = { max_instance_id: '17309999999', as_of: '2026-09-01' };
  const app: Express = express();
  app.use(express.json());
  app.use('/pgcr', createDcPgcrRouter(archive, bungie as unknown as BungieApiService, watermark));
  return { app, archive, bungie, single };
}

describe('archive-only PGCR batch review fixes', () => {
  it('answers 503 with Retry-After when the archive is unavailable', async () => {
    const { app, bungie } = makeApp({ available: false, batch: async () => new Map() });
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ['100', '101'], game: 'D2', archiveOnly: true });
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('1');
    expect(res.body.missing).toBeUndefined();
    expect(bungie.getBungiePgcr).not.toHaveBeenCalled();
  });

  it('marks a D2 id past the archive watermark as timed out, not missing', async () => {
    const batch = jest.fn(async (ids: string[]) => new Map(ids.map((id) => [id, { rows: [row('D2', id)], unproven: false }])));
    const { app } = makeApp({ batch });
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ['18089103988', '9000'], game: 'D2', archiveOnly: true });
    expect(res.status).toBe(200);
    expect(res.body.timedOut).toEqual(['18089103988']);
    expect(res.body.missing).toEqual([]);
    expect(Object.keys(res.body.found)).toEqual(['9000']);
    expect(batch.mock.calls[0][0]).toEqual(['9000']);
  });

  it('marks an archive-only single lookup past the watermark as 503, not 404', async () => {
    const { app } = makeApp({});
    const res = await request(app).get('/pgcr/18089103988?game=D2&source=archive');
    expect(res.status).toBe(503);
    expect(res.body.timedOut).toBe(true);
  });

  it('lists non-numeric ids as invalid instead of dropping them', async () => {
    const { app } = makeApp({ batch: async (ids) => new Map(ids.map((id) => [id, { rows: [], unproven: false }])) });
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ['abc', '12', ''], game: 'D1', archiveOnly: true });
    expect(res.status).toBe(200);
    expect(res.body.invalid).toEqual(['abc', '']);
    expect(res.body.missing).toEqual(['12']);
  });

  it('resolves the batch with one set-based call and reports unproven ids as timed out with Retry-After', async () => {
    const batch = jest.fn(async (ids: string[], _game?: string, _deadline?: number): Promise<Map<string, { rows: any[]; unproven: boolean }>> => new Map<string, { rows: any[]; unproven: boolean }>(ids.map((id): [string, { rows: any[]; unproven: boolean }] => {
      if (id === '3') return [id, { rows: [], unproven: true }];
      if (id === '2') return [id, { rows: [], unproven: false }];
      return [id, { rows: [row('D1', id)], unproven: false }];
    })));
    const { app, single } = makeApp({ batch });
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ['1', '2', '3'], game: 'D1', archiveOnly: true });
    expect(res.status).toBe(200);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][2]).toBe(5000);
    expect(single).not.toHaveBeenCalled();
    expect(Object.keys(res.body.found)).toEqual(['1']);
    expect(res.body.missing).toEqual(['2']);
    expect(res.body.timedOut).toEqual(['3']);
    expect(res.headers['retry-after']).toBe('1');
  });

  it('reports every id as timed out when the set-based read throws', async () => {
    const { app } = makeApp({ batch: async () => { throw new Error('boom'); } });
    const res = await request(app).post('/pgcr/batch').send({ instanceIds: ['1', '2'], game: 'D2', archiveOnly: true });
    expect(res.status).toBe(200);
    expect(res.body.timedOut.sort()).toEqual(['1', '2']);
    expect(res.body.missing).toEqual([]);
  });
});
