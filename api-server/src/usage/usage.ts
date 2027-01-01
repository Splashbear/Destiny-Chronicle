import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { Express, Request, Response, NextFunction } from 'express';

const startedAt = new Date().toISOString();

/** Per-process token so only the server's own self-check is tagged self (header can't be spoofed). */
export const SELF_CHECK_TOKEN = crypto.randomBytes(16).toString('hex');

export function serverStartedAt(): string {
  return startedAt;
}

function envInt(name: string, fallback: number): number {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function excludeMids(): Set<string> {
  return new Set(
    (process.env.USAGE_EXCLUDE_MIDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function etStamp(d = new Date()): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

function logDir(): string {
  return process.env.USAGE_LOG_DIR || '';
}

export function appendUsage(line: Record<string, unknown>): void {
  const dir = logDir();
  if (!dir) return;
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `usage-${day}.jsonl`);
  const payload = JSON.stringify(line) + '\n';
  setImmediate(() => {
    fs.promises.mkdir(dir, { recursive: true }).then(() => fs.promises.appendFile(file, payload)).catch(() => {
      /* logging must not fail the request */
    });
  });
}

const MID_RE = /^\d{6,25}$/;

/**
 * Pull the account(s) and PGCR instance a request looked up from the ORIGINAL URL
 * (app-level middleware never sees router params). No visitor fields are read.
 */
export function extractLookup(
  originalUrl: string,
  body: unknown
): { membershipIds: string[]; instanceId: string | null } {
  const [p, qs] = String(originalUrl || '').split('?');
  const ids: string[] = [];
  let instanceId: string | null = null;
  const m = p.match(/^\/players\/(\d+)\/activities\/?$/);
  if (m) ids.push(m[1]);
  const q = new URLSearchParams(qs || '');
  const qm = q.get('membershipId');
  if (qm) ids.push(qm);
  const b = body as Record<string, unknown> | null;
  if (b && Array.isArray(b.membershipIds)) {
    for (const x of b.membershipIds) {
      const v = typeof x === 'object' && x !== null ? (x as any).membershipId : x;
      ids.push(String(v));
    }
  }
  const pm = p.match(/^\/(?:api\/)?pgcr\/(\d+)\/?$/);
  if (pm) instanceId = pm[1];
  const clean = [...new Set(ids.map((s) => s.trim()).filter((s) => MID_RE.test(s)))];
  return { membershipIds: clean, instanceId };
}
function isLoopback(addr: string): boolean {
  return addr === '::1' || /^(::ffff:)?127\./.test(addr);
}

/**
 * Rate-limit key for the visitor. Behind the Cloudflare tunnel every request arrives
 * from loopback (cloudflared), so only then is CF-Connecting-IP trusted; a direct
 * (non-loopback) client can't spoof it. Kept in memory only, never logged or written.
 */
export function clientKey(req: Pick<Request, 'headers' | 'socket'>): string {
  const remote = req.socket?.remoteAddress || 'unknown';
  if (isLoopback(remote)) {
    const cf = req.headers['cf-connecting-ip'];
    const v = (Array.isArray(cf) ? cf[0] : cf || '').trim();
    if (v && net.isIP(v)) return v;
  }
  return remote;
}

function retryAfterSec(oldest: number, now: number): number {
  return Math.max(1, Math.ceil((oldest + 60000 - now) / 1000));
}

/** Map X-DC-Client to a fixed label. The raw header is never stored. */
export function clientSource(header: unknown): 'web' | 'bot' | 'other' {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return 'other';
  const v = raw.trim().toLowerCase();
  if (v === 'web') return 'web';
  if (v === 'discord-bot') return 'bot';
  return 'other';
}

/** Fixed vocabulary written to the usage log. Anything else is never stored. */
export type DeviceLabel = 'mobile' | 'tablet' | 'desktop' | 'bot' | 'unknown';

/** Crawlers, bots, and HTTP libraries. Matched against the User-Agent in memory only. */
const BOT_UA_RE =
  /bot|crawl|spider|slurp|curl|wget|python-requests|python-urllib|aiohttp|httpx|node-fetch|undici|axios|\bnode\b|go-http-client|java\/|libwww|scrapy|headlesschrome|lighthouse|postman|httpclient|facebookexternalhit/i;

/** First value of a header, trimmed and length-capped. For in-memory classification only. */
function headerText(v: unknown): string {
  const raw = Array.isArray(v) ? v[0] : v;
  return typeof raw === 'string' ? raw.trim().slice(0, 512) : '';
}

/**
 * Coarse device class for the usage log. The User-Agent and Sec-CH-UA-Mobile are read in
 * memory to pick ONE label from a fixed list; neither value (nor any part of it) is stored.
 * Known limit: iPadOS Safari sends a desktop Mac User-Agent, so some iPads count as desktop.
 */
export function classifyDevice(
  req: Pick<Request, 'headers'>,
  source: 'web' | 'bot' | 'other'
): DeviceLabel {
  try {
    if (source === 'bot') return 'bot';
    const ua = headerText(req.headers['user-agent']);
    if (ua && BOT_UA_RE.test(ua)) return 'bot';
    if (headerText(req.headers['sec-ch-ua-mobile']) === '?1') return 'mobile';
    if (!ua) return 'unknown';
    if (/iPad|Tablet|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
    if (/iPhone|iPod|Android|Windows Phone|IEMobile|Opera Mini|Mobile/i.test(ua)) return 'mobile';
    if (/Windows NT|Macintosh|X11|Linux x86_64|CrOS/i.test(ua)) return 'desktop';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Two-letter country from Cloudflare's CF-IPCountry header. Only trusted when the request
 * reaches us over loopback (the Cloudflare tunnel), same rule as clientKey(), so a direct
 * client cannot spoof it. Anything that is not exactly two letters (missing, "USA", junk,
 * Cloudflare's "T1" for Tor) is "unknown"; "XX" (Cloudflare unknown) is kept as XX.
 */
export function clientCountry(req: Pick<Request, 'headers' | 'socket'>): string {
  try {
    if (!isLoopback(req.socket?.remoteAddress || '')) return 'unknown';
    const v = headerText(req.headers['cf-ipcountry']).toUpperCase();
    return /^[A-Z]{2}$/.test(v) ? v : 'unknown';
  } catch {
    return 'unknown';
  }
}

function coverageOf(body: unknown): { level?: string; source?: string; rows?: number } {
  if (!body || typeof body !== 'object') return {};
  const b = body as Record<string, unknown>;
  const cov = (b.coverage || {}) as Record<string, unknown>;
  const activities = b.activities;
  const rows = Array.isArray(activities)
    ? activities.length
    : typeof cov.rowCount === 'number'
      ? cov.rowCount
      : undefined;
  return {
    level: typeof cov.level === 'string' ? cov.level : undefined,
    source: typeof cov.source === 'string' ? cov.source : undefined,
    rows,
  };
}

export type PgcrLimiterStats = {
  inflight: number;
  queued: number;
  oldest_age_ms: number;
  max_inflight: number;
  max_queue: number;
  busy_503_count: number;
  saturated_for_ms: number;
  healthy: boolean;
};

type LimiterWaiter = {
  aborted: boolean;
  start: () => void;
};

type LimiterRuntime = {
  maxInflight: number;
  maxQueue: number;
  busyMaxMs: number;
  inflight: number;
  busy503Count: number;
  waiters: LimiterWaiter[];
  activeStartedAt: number[];
  lastReleaseAt: number;
  queueFullSince: number | null;
  inflightStuckSince: number | null;
};

let limiterRuntime: LimiterRuntime | null = null;

function syncSaturationMarkers(rt: LimiterRuntime, now: number): void {
  if (rt.waiters.length >= rt.maxQueue) {
    if (rt.queueFullSince == null) rt.queueFullSince = now;
  } else {
    rt.queueFullSince = null;
  }
  if (rt.inflight >= rt.maxInflight && now - rt.lastReleaseAt >= rt.busyMaxMs) {
    if (rt.inflightStuckSince == null) rt.inflightStuckSince = now;
  } else if (rt.inflight < rt.maxInflight) {
    rt.inflightStuckSince = null;
  }
}

/** Limiter snapshot for /health. Safe when the guard is not installed. */
export function getPgcrLimiterStats(): PgcrLimiterStats {
  const maxInflight = envInt('PGCR_MAX_INFLIGHT', 4);
  const maxQueue = envInt('PGCR_MAX_QUEUE', 32);
  const busyMaxMs = envInt('PGCR_HEALTH_BUSY_MAX_MS', 180000);
  if (!limiterRuntime) {
    return {
      inflight: 0,
      queued: 0,
      oldest_age_ms: 0,
      max_inflight: maxInflight,
      max_queue: maxQueue,
      busy_503_count: 0,
      saturated_for_ms: 0,
      healthy: true,
    };
  }
  const rt = limiterRuntime;
  const now = Date.now();
  syncSaturationMarkers(rt, now);
  const oldestStart = rt.activeStartedAt.length ? Math.min(...rt.activeStartedAt) : 0;
  const queueFullFor = rt.queueFullSince != null ? now - rt.queueFullSince : 0;
  const stuckFor = rt.inflightStuckSince != null ? now - rt.inflightStuckSince : 0;
  const saturatedFor = Math.max(queueFullFor, stuckFor);
  const healthy = saturatedFor < rt.busyMaxMs;
  return {
    inflight: rt.inflight,
    queued: rt.waiters.length,
    oldest_age_ms: oldestStart ? Math.max(0, now - oldestStart) : 0,
    max_inflight: rt.maxInflight,
    max_queue: rt.maxQueue,
    busy_503_count: rt.busy503Count,
    saturated_for_ms: saturatedFor,
    healthy,
  };
}

/**
 * Caps, in-memory rate limit, inflight queue, and usage JSONL.
 * Rate-limit keys stay in memory and are never written.
 */
export function installApiGuard(app: Express): void {
  const maxBatch = envInt('PGCR_MAX_BATCH', 20);
  const maxLimit = envInt('PGCR_MAX_ACTIVITIES_LIMIT', 100000);
  const maxSpanDays = envInt('PGCR_MAX_DATE_SPAN_DAYS', 5000);
  const maxInflight = envInt('PGCR_MAX_INFLIGHT', 4);
  const maxQueue = envInt('PGCR_MAX_QUEUE', 32);
  const ratePerMin = envInt('PGCR_RATE_PER_MIN', 1500);
  const globalPerMin = envInt('PGCR_GLOBAL_RATE_PER_MIN', 3000);
  // Firsts reads and 202 polling get their own bounded bucket, so a six-account
  // load can still read Firsts after many archive requests.
  const firstsRatePerMin = envInt('FIRSTS_RATE_PER_MIN', 300);
  const firstsGlobalPerMin = envInt('FIRSTS_GLOBAL_RATE_PER_MIN', 3000);
  const timeoutMs = envInt('PGCR_REQUEST_TIMEOUT_MS', 120000);
  const busyMaxMs = envInt('PGCR_HEALTH_BUSY_MAX_MS', 180000);
  const hits = new Map<string, number[]>();
  const globalHits: number[] = [];
  const firstsHits = new Map<string, number[]>();
  const firstsGlobalHits: number[] = [];
  const waiters: LimiterWaiter[] = [];
  const activeStartedAt: number[] = [];
  const rt: LimiterRuntime = {
    maxInflight,
    maxQueue,
    busyMaxMs,
    inflight: 0,
    busy503Count: 0,
    waiters,
    activeStartedAt,
    lastReleaseAt: Date.now(),
    queueFullSince: null,
    inflightStuckSince: null,
  };
  limiterRuntime = rt;

  const wakeNext = () => {
    while (waiters.length) {
      const nextWaiter = waiters.shift()!;
      if (nextWaiter.aborted) continue;
      nextWaiter.start();
      return;
    }
  };

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') return next();
    const started = Date.now();
    const originalUrl = req.originalUrl || req.url;
    const selfCheck = req.headers['x-dc-selfcheck'] === SELF_CHECK_TOKEN;
    const orig = res.json.bind(res);
    res.json = (body: unknown) => {
      res.locals.usageBody = body;
      return orig(body);
    };

    const limitRaw = req.query?.limit ?? req.body?.limit;
    if (limitRaw !== undefined && limitRaw !== '') {
      const n = parseInt(String(limitRaw), 10);
      if (Number.isFinite(n) && n > maxLimit) {
        return res.status(400).json({ error: `limit exceeds max ${maxLimit}` });
      }
    }
    if (Array.isArray(req.body?.membershipIds) && req.body.membershipIds.length > maxBatch) {
      return res.status(400).json({ error: `Maximum ${maxBatch} membership IDs per batch request` });
    }
    const from = String(req.query?.from || req.body?.from || '');
    const to = String(req.query?.to || req.body?.to || '');
    if (from && to) {
      const span = (Date.parse(to) - Date.parse(from)) / 86400000;
      if (Number.isFinite(span) && span > maxSpanDays) {
        return res.status(400).json({ error: `date span exceeds ${maxSpanDays} days` });
      }
    }
    const key = clientKey(req);
    const now = Date.now();
    const windowStart = now - 60000;
    const isFirstsRead =
      req.method === 'GET' && /^\/firsts\/[^/]+\/[^/]+\/[^/]+\/?$/.test(req.path);
    const clientHits = isFirstsRead ? firstsHits : hits;
    const totalHits = isFirstsRead ? firstsGlobalHits : globalHits;
    const clientLimit = isFirstsRead ? firstsRatePerMin : ratePerMin;
    const totalLimit = isFirstsRead ? firstsGlobalPerMin : globalPerMin;
    while (totalHits.length && totalHits[0] <= windowStart) totalHits.shift();
    if (totalHits.length >= totalLimit) {
      res.setHeader('Retry-After', String(retryAfterSec(totalHits[0], now)));
      return res.status(429).json({ error: 'Server is busy, try again shortly' });
    }
    const prev = (clientHits.get(key) || []).filter((t) => t > windowStart);
    if (prev.length >= clientLimit) {
      clientHits.set(key, prev);
      res.setHeader('Retry-After', String(retryAfterSec(prev[0], now)));
      return res.status(429).json({ error: 'Rate limit exceeded' });
    }
    prev.push(now);
    clientHits.set(key, prev);
    totalHits.push(now);
    if (clientHits.size > 5000) {
      for (const [k, v] of clientHits) {
        if (v.every((t) => t <= windowStart)) clientHits.delete(k);
      }
    }

    const heavy =
      req.path.startsWith('/players') ||
      req.path.startsWith('/pgcr') ||
      req.path.startsWith('/api/pgcr') ||
      req.path.startsWith('/played-with/rosters');

    const logFinishUsage = () => {
      const look = extractLookup(originalUrl, req.body);
      const excluded = excludeMids();
      const ownIds = look.membershipIds.filter((id) => excluded.has(id));
      const mids = look.membershipIds.filter((id) => !excluded.has(id));
      const self = selfCheck || (look.membershipIds.length > 0 && mids.length === 0);
      const cov = coverageOf(res.locals.usageBody);
      const source = clientSource(req.headers['x-dc-client']);
      const game = (req.query?.game || req.body?.game || '') as string;
      appendUsage({
        ts_utc: new Date().toISOString(),
        ts_et: etStamp(),
        route: `${req.method} ${ownIds.reduce((p, id) => p.split(id).join(':excluded'), originalUrl.split('?')[0])}`,
        game: game || null,
        membership_ids: mids,
        excluded_ids: ownIds.length,
        instance_id: look.instanceId,
        status: res.statusCode,
        ms: Date.now() - started,
        rows: cov.rows ?? null,
        coverage_level: cov.level ?? null,
        coverage_source: cov.source ?? null,
        source,
        device: classifyDevice(req, source),
        country: clientCountry(req),
        self,
      });
    };

    const run = () => {
      rt.inflight += 1;
      const startedAt = Date.now();
      activeStartedAt.push(startedAt);
      let released = false;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      const release = () => {
        if (released) return;
        released = true;
        if (hardTimer) clearTimeout(hardTimer);
        rt.inflight = Math.max(0, rt.inflight - 1);
        const idx = activeStartedAt.indexOf(startedAt);
        if (idx >= 0) activeStartedAt.splice(idx, 1);
        rt.lastReleaseAt = Date.now();
        syncSaturationMarkers(rt, rt.lastReleaseAt);
        wakeNext();
      };

      hardTimer = setTimeout(() => {
        if (!res.headersSent) {
          res.setHeader('Retry-After', '2');
          res.status(503).json({ error: 'Request timed out' });
        }
        release();
      }, timeoutMs);
      // Keep socket timeout as a backup; hard timer above always fires.
      res.setTimeout(timeoutMs, () => {
        if (!res.headersSent) {
          res.setHeader('Retry-After', '2');
          res.status(503).json({ error: 'Request timed out' });
        }
        release();
      });
      res.on('finish', () => {
        release();
        logFinishUsage();
      });
      const onAbortOrClose = () => release();
      req.on('aborted', onAbortOrClose);
      res.on('close', onAbortOrClose);
      next();
    };

    if (!heavy) return run();
    if (rt.inflight < maxInflight) return run();
    if (waiters.length >= maxQueue) {
      rt.busy503Count += 1;
      syncSaturationMarkers(rt, Date.now());
      res.setHeader('Retry-After', '2');
      const status = 503;
      res.status(status).json({ error: 'Server busy' });
      const queueSource = clientSource(req.headers['x-dc-client']);
      const look = extractLookup(originalUrl, req.body);
      let routePath = originalUrl.split('?')[0];
      for (const id of look.membershipIds) routePath = routePath.split(id).join(':id');
      appendUsage({
        ts_utc: new Date().toISOString(),
        ts_et: etStamp(),
        route: `${req.method} ${routePath}`,
        game: ((req.query?.game || req.body?.game || '') as string) || null,
        membership_ids: [],
        excluded_ids: 0,
        instance_id: look.instanceId,
        status,
        ms: Date.now() - started,
        rows: null,
        coverage_level: null,
        coverage_source: null,
        source: queueSource,
        device: classifyDevice(req, queueSource),
        country: clientCountry(req),
        self: selfCheck,
        inflight: rt.inflight,
        queued: waiters.length,
      });
      return;
    }

    const waiter: LimiterWaiter = {
      aborted: false,
      start: () => {
        if (waiter.aborted) {
          wakeNext();
          return;
        }
        run();
      },
    };
    const dropQueued = () => {
      if (waiter.aborted) return;
      waiter.aborted = true;
      const i = waiters.indexOf(waiter);
      if (i >= 0) waiters.splice(i, 1);
      syncSaturationMarkers(rt, Date.now());
    };
    // Attach before the request can finish waiting so a disconnect never wakes into inflight.
    req.on('aborted', dropQueued);
    res.on('close', dropQueued);
    waiters.push(waiter);
    syncSaturationMarkers(rt, Date.now());
  });
}

export function freeGiB(target: string): number | null {
  if (!target) return null;
  try {
    const st = fs.statfsSync(target);
    return Math.round((Number(st.bavail) * Number(st.bsize)) / (1024 ** 3));
  } catch {
    return null;
  }
}
