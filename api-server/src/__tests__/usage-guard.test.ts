import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { AddressInfo } from 'net';
import { getPgcrLimiterStats, installApiGuard } from '../usage/usage';

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function readUsageLines(dir: string, min = 1): Promise<any[]> {
  for (let i = 0; i < 50; i++) {
    const f = fs.readdirSync(dir).find((n) => n.endsWith('.jsonl'));
    if (f) {
      const t = fs.readFileSync(path.join(dir, f), 'utf8').trim();
      if (t) {
        const lines = t.split('\n').map((l) => JSON.parse(l));
        if (lines.length >= min) return lines;
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('no usage lines');
}

function listen(app: express.Express): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(app);
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
    server.on('error', reject);
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

describe('PGCR inflight guard', () => {
  const env = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-guard-'));
    process.env.USAGE_LOG_DIR = dir;
    process.env.PGCR_MAX_INFLIGHT = '1';
    process.env.PGCR_MAX_QUEUE = '2';
    process.env.PGCR_RATE_PER_MIN = '1000';
    process.env.PGCR_GLOBAL_RATE_PER_MIN = '1000';
    process.env.PGCR_REQUEST_TIMEOUT_MS = '120000';
    process.env.PGCR_HEALTH_BUSY_MAX_MS = '80';
  });

  afterEach(() => {
    process.env = { ...env };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function mkApp(handler: (req: express.Request, res: express.Response) => void) {
    const app = express();
    app.use(express.json());
    installApiGuard(app);
    app.get('/health', (_q, s) => {
      const limiter = getPgcrLimiterStats();
      const body = {
        status: limiter.healthy ? 'ok' : 'busy',
        inflight: limiter.inflight,
        queued: limiter.queued,
        oldest_age_ms: limiter.oldest_age_ms,
        max_inflight: limiter.max_inflight,
        max_queue: limiter.max_queue,
        busy_503_count: limiter.busy_503_count,
      };
      if (!limiter.healthy) return s.status(503).json(body);
      return s.json(body);
    });
    app.get('/pgcr/:id', handler);
    app.get('/players/:membershipId/activities', handler);
    return app;
  }

  it('releases a slot after a handler error response', async () => {
    const app = mkApp((_q, s) => {
      s.status(500).json({ error: 'boom' });
    });
    expect((await request(app).get('/pgcr/1')).status).toBe(500);
    await waitFor(() => getPgcrLimiterStats().inflight === 0);
    expect(getPgcrLimiterStats().inflight).toBe(0);
    expect((await request(app).get('/pgcr/2')).status).toBe(500);
  });

  it('releases a slot after the hard request timeout', async () => {
    process.env.PGCR_REQUEST_TIMEOUT_MS = '60';
    const app = mkApp((_q, _s) => {
      /* never respond — hard timer must free the slot */
    });
    const r = await request(app).get('/pgcr/1');
    expect(r.status).toBe(503);
    expect(r.body.error).toBe('Request timed out');
    await waitFor(() => getPgcrLimiterStats().inflight === 0);
    expect(getPgcrLimiterStats().inflight).toBe(0);
  });

  it('drops an aborted queued client so inflight returns to 0', async () => {
    let releaseHold: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const app = mkApp(async (_q, s) => {
      await hold;
      s.json({ ok: true });
    });
    const { server, port } = await listen(app);

    const held = http.get(`http://127.0.0.1:${port}/pgcr/held`, (res) => {
      res.resume();
    });
    held.on('error', () => undefined);
    await waitFor(() => getPgcrLimiterStats().inflight === 1);

    const queued = http.get(`http://127.0.0.1:${port}/pgcr/queued`, (res) => {
      res.resume();
    });
    queued.on('error', () => undefined);
    await waitFor(() => getPgcrLimiterStats().queued === 1);

    queued.destroy();
    await waitFor(() => getPgcrLimiterStats().queued === 0);

    releaseHold();
    await waitFor(() => getPgcrLimiterStats().inflight === 0);
    expect(getPgcrLimiterStats().inflight).toBe(0);

    const after = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/pgcr/after`, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({ status: res.statusCode || 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          });
        })
        .on('error', reject);
    });
    expect(after.status).toBe(200);
    expect(after.body.ok).toBe(true);

    await closeServer(server);
  });

  it('logs 503 busy to usage JSONL without membership ids', async () => {
    process.env.PGCR_MAX_QUEUE = '1';
    let releaseHold: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const app = mkApp(async (_q, s) => {
      await hold;
      s.json({ ok: true });
    });
    const { server, port } = await listen(app);

    http.get(`http://127.0.0.1:${port}/pgcr/held`, () => undefined);
    await waitFor(() => getPgcrLimiterStats().inflight === 1);

    http.get(`http://127.0.0.1:${port}/pgcr/queued`, () => undefined);
    await waitFor(() => getPgcrLimiterStats().queued === 1);

    const busy = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${port}/players/4611686018465122437/activities`,
        {
          headers: {
            'X-DC-Client': 'discord-bot',
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) QueueFullUA',
            'CF-IPCountry': 'de',
            'CF-Connecting-IP': '198.51.100.23',
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            resolve({
              status: res.statusCode || 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
            });
          });
        }
      );
      req.on('error', reject);
    });
    expect(busy.status).toBe(503);
    expect(busy.body.error).toBe('Server busy');

    const lines = await readUsageLines(dir, 1);
    const busyLine = lines.find((l) => l.status === 503 && Array.isArray(l.membership_ids));
    expect(busyLine).toBeTruthy();
    expect(busyLine.membership_ids).toEqual([]);
    expect(JSON.stringify(busyLine)).not.toMatch(/4611686018465122437/);
    expect(busyLine.source).toBe('bot');
    // The queue-full 503 path is its own write site: it must carry the coarse labels too,
    // and still never the raw inputs.
    expect(busyLine.device).toBe('bot');
    expect(busyLine.country).toBe('DE');
    expect(JSON.stringify(busyLine)).not.toMatch(/iPhone|Mozilla|QueueFullUA|198\.51\.100\.23|cf-|ipcountry/i);
    expect(typeof busyLine.inflight).toBe('number');
    expect(typeof busyLine.queued).toBe('number');

    releaseHold();
    await waitFor(() => getPgcrLimiterStats().inflight === 0);
    await closeServer(server);
  });

  it('/health stays 200 with limiter stats while healthy, then goes non-200 after sustained saturation', async () => {
    process.env.PGCR_MAX_QUEUE = '1';
    process.env.PGCR_HEALTH_BUSY_MAX_MS = '50';
    let releaseHold: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const app = mkApp(async (_q, s) => {
      await hold;
      s.json({ ok: true });
    });
    const { server, port } = await listen(app);

    const healthy = await request(app).get('/health');
    expect(healthy.status).toBe(200);
    expect(healthy.body.status).toBe('ok');
    expect(healthy.body).toMatchObject({
      inflight: 0,
      queued: 0,
      max_inflight: 1,
      max_queue: 1,
    });

    http.get(`http://127.0.0.1:${port}/pgcr/held`, () => undefined);
    await waitFor(() => getPgcrLimiterStats().inflight === 1);
    http.get(`http://127.0.0.1:${port}/pgcr/queued`, () => undefined);
    await waitFor(() => getPgcrLimiterStats().queued === 1);

    const busyStatus = await new Promise<number>((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/pgcr/busy`, (res) => {
        res.resume();
        resolve(res.statusCode || 0);
      }).on('error', reject);
    });
    expect(busyStatus).toBe(503);

    await new Promise((r) => setTimeout(r, 70));
    const unhealthy = await request(app).get('/health');
    expect(unhealthy.status).toBe(503);
    expect(unhealthy.body.status).not.toBe('ok');
    expect(unhealthy.body.status).toBe('busy');
    expect(unhealthy.body.busy_503_count).toBeGreaterThanOrEqual(1);

    releaseHold();
    await waitFor(() => getPgcrLimiterStats().inflight === 0);
    await closeServer(server);
  });
});
