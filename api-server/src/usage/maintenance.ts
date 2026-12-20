import fs from 'fs';
import path from 'path';

/**
 * W29 maintenance run by the API process itself: log retention, weekly usage
 * summary, nightly self-check (HEALTH.json / HEALTH.md). No visitor data is read
 * or written: usage lines only hold route, game, membership IDs looked up,
 * status, timing and row counts.
 */

export interface UsageLine {
  ts_utc?: string;
  /** Eastern Time stamp, "MM/DD/YYYY, HH:mm:ss". Older lines may not have it; ts_utc is the fallback. */
  ts_et?: string;
  route?: string;
  /** mobile | tablet | desktop | bot | unknown. Absent on lines written before this field existed. */
  device?: string;
  /** Two-letter country, "XX", or "unknown". Absent on lines written before this field existed. */
  country?: string;
  game?: string | null;
  membership_ids?: string[];
  status?: number;
  ms?: number;
  self?: boolean;
  /** web, bot, or other. Older lines may still say archive or bungie; those count as other. */
  source?: string;
}

/** Device buckets in summaries. "not recorded" = line written before the device field existed. */
export const DEVICE_BUCKETS = ['mobile', 'tablet', 'desktop', 'bot', 'unknown', 'not recorded'] as const;
export type DeviceBucket = (typeof DEVICE_BUCKETS)[number];
export const DOW_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type DowName = (typeof DOW_NAMES)[number];
export const COUNTRY_TOP_N = 15;

/** What a request was for: activities lookups, Played With, or a single game report (PGCR). */
export type UsageFeature = 'activities' | 'played_with' | 'game_report' | 'other';

/** Request counts split by game (D1/D2/none) and by feature. Counts requests, not accounts. */
export interface SplitCounts {
  requests: number;
  D1: number;
  D2: number;
  none: number;
  activities: number;
  played_with: number;
  game_report: number;
  other: number;
}

const emptySplit = (): SplitCounts => ({
  requests: 0, D1: 0, D2: 0, none: 0, activities: 0, played_with: 0, game_report: 0, other: 0,
});

/** Group a route (from routeKey) into the feature the UI/UX cares about. */
export function featureOf(route: string): UsageFeature {
  const p = route.replace(/^[A-Z]+\s+/, '');
  if (/^\/(?:api\/)?played-with(?:\/|$)/.test(p)) return 'played_with';
  if (/^\/(?:api\/)?pgcr\/:id\/?$/.test(p)) return 'game_report';
  if (/\/activities(?:\/batch)?\/?$/.test(p)) return 'activities';
  return 'other';
}

const ET_STAMP_RE = /^(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}):\d{2}:\d{2}/;
const ET_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23',
});

/**
 * Hour (0-23) and weekday (0 = Mon ... 6 = Sun) in America/New_York for a usage line.
 * Uses ts_et when present, otherwise converts ts_utc (so existing logs work). null if neither parses.
 */
export function etHourAndDay(l: Pick<UsageLine, 'ts_et' | 'ts_utc'>): { hour: number; dow: number } | null {
  if (typeof l.ts_et === 'string') {
    const m = l.ts_et.match(ET_STAMP_RE);
    if (m) {
      let hour = parseInt(m[4], 10);
      let day = Date.UTC(parseInt(m[3], 10), parseInt(m[1], 10) - 1, parseInt(m[2], 10));
      if (hour === 24) { hour = 0; day += 86400000; } // some ICU builds print midnight as 24
      if (hour >= 0 && hour <= 23 && Number.isFinite(day)) {
        return { hour, dow: (new Date(day).getUTCDay() + 6) % 7 };
      }
    }
  }
  if (typeof l.ts_utc === 'string') {
    const d = new Date(l.ts_utc);
    if (!Number.isNaN(d.getTime())) {
      const parts = ET_PARTS.formatToParts(d);
      const wd = parts.find((p) => p.type === 'weekday')?.value as DowName | undefined;
      const hr = parseInt(parts.find((p) => p.type === 'hour')?.value || '', 10);
      const dow = wd ? DOW_NAMES.indexOf(wd) : -1;
      if (dow >= 0 && Number.isFinite(hr)) return { hour: hr % 24, dow };
    }
  }
  return null;
}

export interface UsageSummary {
  from: string;
  to: string;
  generated_utc: string;
  requests: number;
  self_requests_excluded: number;
  errors_4xx: number;
  errors_5xx: number;
  unique_accounts: number;
  account_lookups: number;
  ms_p50: number | null;
  ms_p95: number | null;
  by_route: Record<string, number>;
  by_game: Record<string, number>;
  lookups_by_source: { web: number; bot: number; other: number };
  /**
   * Access picture for UI/UX. The four "lookups_by_*" tables below count ACCOUNT LOOKUPS
   * (one per membership ID on a request, same unit as lookups_by_source). Own/smoke rows excluded.
   */
  lookups_by_device: Record<DeviceBucket, number>;
  /** Top countries, then "other", "unknown" (XX / missing / invalid), "not recorded" (old lines). */
  lookups_by_country: Array<{ country: string; lookups: number }>;
  /** Index = hour 0-23, America/New_York. Lines with no parseable timestamp are skipped. */
  lookups_by_hour_et: number[];
  lookups_by_day_et: Record<DowName, number>;
  /**
   * REQUEST counts (same unit as `requests`, own/smoke excluded) split by game and feature, because
   * game reports (/pgcr/:id) carry no account ID and would vanish from account-lookup tables.
   */
  access_split: {
    by_device: Record<DeviceBucket, SplitCounts>;
    by_hour_et: SplitCounts[];
  };
  top_accounts: Array<{ membership_id: string; lookups: number }>;
}

function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

/** Collapse numeric path segments so routes group (e.g. GET /players/:id/activities). */
export function routeKey(route: string): string {
  return route.replace(/\/\d{3,}(?=\/|$)/g, '/:id');
}

export function summarize(lines: UsageLine[], from: string, to: string, topN = 100): UsageSummary {
  const perAcct = new Map<string, number>();
  const byRoute: Record<string, number> = {};
  const byGame: Record<string, number> = {};
  const lookupsBySource = { web: 0, bot: 0, other: 0 };
  const byDevice = Object.fromEntries(DEVICE_BUCKETS.map((b) => [b, 0])) as Record<DeviceBucket, number>;
  const byCountry = new Map<string, number>();
  const byHour: number[] = Array.from({ length: 24 }, () => 0);
  const byDow = Object.fromEntries(DOW_NAMES.map((d) => [d, 0])) as Record<DowName, number>;
  const splitDevice = Object.fromEntries(DEVICE_BUCKETS.map((b) => [b, emptySplit()])) as Record<DeviceBucket, SplitCounts>;
  const splitHour: SplitCounts[] = Array.from({ length: 24 }, emptySplit);
  const ms: number[] = [];
  let requests = 0, self = 0, e4 = 0, e5 = 0, lookups = 0;
  for (const l of lines) {
    if (l.self) { self++; continue; }
    requests++;
    const st = Number(l.status) || 0;
    if (st >= 400 && st < 500) e4++;
    if (st >= 500) e5++;
    if (typeof l.ms === 'number') ms.push(l.ms);
    const rk = routeKey(l.route || '?');
    byRoute[rk] = (byRoute[rk] || 0) + 1;
    const g = l.game || 'none';
    byGame[g] = (byGame[g] || 0) + 1;
    const src = l.source === 'web' || l.source === 'bot' ? l.source : 'other';
    for (const id of l.membership_ids || []) {
      lookups++;
      lookupsBySource[src]++;
      perAcct.set(id, (perAcct.get(id) || 0) + 1);
    }

    // Access picture. Lines written before these fields existed are "not recorded", never "unknown".
    const nIds = (l.membership_ids || []).length;
    const device: DeviceBucket = (DEVICE_BUCKETS as readonly string[]).includes(l.device as string) && l.device !== 'not recorded'
      ? (l.device as DeviceBucket)
      : 'not recorded';
    byDevice[device] += nIds;
    let country: string;
    if (typeof l.country !== 'string') country = 'not recorded';
    else country = /^[A-Z]{2}$/.test(l.country) && l.country !== 'XX' ? l.country : 'unknown';
    if (nIds) byCountry.set(country, (byCountry.get(country) || 0) + nIds);
    const when = etHourAndDay(l);
    if (when) {
      byHour[when.hour] += nIds;
      byDow[DOW_NAMES[when.dow]] += nIds;
    }
    const feature = featureOf(rk);
    const gameKey: 'D1' | 'D2' | 'none' = l.game === 'D1' || l.game === 'D2' ? l.game : 'none';
    for (const s of when ? [splitDevice[device], splitHour[when.hour]] : [splitDevice[device]]) {
      s.requests++;
      s[gameKey]++;
      s[feature]++;
    }
  }
  const realCountries = [...byCountry.entries()]
    .filter(([c]) => c !== 'unknown' && c !== 'not recorded')
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const countryRows: Array<{ country: string; lookups: number }> = realCountries
    .slice(0, COUNTRY_TOP_N)
    .map(([country, n]) => ({ country, lookups: n }));
  const otherN = realCountries.slice(COUNTRY_TOP_N).reduce((n, [, v]) => n + v, 0);
  if (otherN) countryRows.push({ country: 'other', lookups: otherN });
  for (const extra of ['unknown', 'not recorded']) {
    const n = byCountry.get(extra) || 0;
    if (n) countryRows.push({ country: extra, lookups: n });
  }
  ms.sort((a, b) => a - b);
  const top = [...perAcct.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topN)
    .map(([membership_id, n]) => ({ membership_id, lookups: n }));
  return {
    from, to, generated_utc: new Date().toISOString(), requests, self_requests_excluded: self,
    errors_4xx: e4, errors_5xx: e5, unique_accounts: perAcct.size, account_lookups: lookups,
    ms_p50: pct(ms, 50), ms_p95: pct(ms, 95), by_route: byRoute, by_game: byGame,
    lookups_by_source: lookupsBySource,
    lookups_by_device: byDevice,
    lookups_by_country: countryRows,
    lookups_by_hour_et: byHour,
    lookups_by_day_et: byDow,
    access_split: { by_device: splitDevice, by_hour_et: splitHour },
    top_accounts: top,
  };
}

const DAY_FILE = /^usage-(\d{4}-\d{2}-\d{2})\.jsonl$/;

export function readUsageDays(dir: string, fromDay: string, toDay: string): UsageLine[] {
  const out: UsageLine[] = [];
  if (!dir || !fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).sort()) {
    const m = f.match(DAY_FILE);
    if (!m || m[1] < fromDay || m[1] > toDay) continue;
    for (const raw of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      try { out.push(JSON.parse(raw)); } catch { /* skip torn line */ }
    }
  }
  return out;
}

/** Delete usage-YYYY-MM-DD.jsonl files older than `days`. Only touches files matching that pattern. */
export function applyRetention(dir: string, days: number, now = new Date()): string[] {
  if (!dir || !fs.existsSync(dir) || !(days > 0)) return [];
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
  const removed: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(DAY_FILE);
    if (m && m[1] < cutoff) {
      fs.unlinkSync(path.join(dir, f));
      removed.push(f);
    }
  }
  return removed;
}

/** Monday (UTC date) of the ISO week containing d. */
function mondayOf(d: Date): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - dow);
  return x;
}

export function isoWeekLabel(monday: Date): string {
  const t = new Date(monday.getTime());
  t.setUTCDate(t.getUTCDate() + 3); // Thursday
  const y = t.getUTCFullYear();
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const wk = 1 + Math.round((t.getTime() - mondayOf(jan4).getTime()) / (7 * 86400000));
  return `${y}-W${String(wk).padStart(2, '0')}`;
}

/** Write weekly-YYYY-Www.json/.md for the last completed week if missing; also refresh SUMMARY.md (last 7 days). */
export function writeWeeklySummary(logDir: string, outDir: string, now = new Date()): string | null {
  if (!logDir || !outDir) return null;
  fs.mkdirSync(outDir, { recursive: true });
  const thisMon = mondayOf(now);
  const lastMon = new Date(thisMon.getTime() - 7 * 86400000);
  const lastSun = new Date(thisMon.getTime() - 86400000);
  const from = lastMon.toISOString().slice(0, 10);
  const to = lastSun.toISOString().slice(0, 10);
  const label = isoWeekLabel(lastMon);
  const jsonPath = path.join(outDir, `weekly-${label}.json`);
  let written: string | null = null;
  if (!fs.existsSync(jsonPath)) {
    const s = summarize(readUsageDays(logDir, from, to), from, to);
    fs.writeFileSync(jsonPath, JSON.stringify(s, null, 2));
    fs.writeFileSync(jsonPath.replace(/\.json$/, '.md'), toMarkdown(`Usage week ${label}`, s));
    written = jsonPath;
  }
  const rFrom = new Date(now.getTime() - 6 * 86400000).toISOString().slice(0, 10);
  const rTo = now.toISOString().slice(0, 10);
  const rolling = summarize(readUsageDays(logDir, rFrom, rTo), rFrom, rTo);
  fs.writeFileSync(path.join(outDir, 'SUMMARY.md'), toMarkdown('Usage, last 7 days', rolling));
  return written;
}

const splitRow = (label: string, c: SplitCounts) =>
  `| ${label} | ${c.requests} | ${c.D1} | ${c.D2} | ${c.none} | ${c.activities} | ${c.played_with} | ${c.game_report} | ${c.other} |`;
const SPLIT_HEAD = [
  '| | requests | D1 | D2 | no game | activities | Played With | game report | other |',
  '|---|---|---|---|---|---|---|---|---|',
];

/** Device / country / time-of-day sections. Each heading says what it counts. */
function accessMarkdown(s: UsageSummary): string[] {
  const unit = 'account lookups (one per membership ID, same unit as "Lookups by source"; own accounts excluded)';
  return [
    `## Lookups by device (${unit})`,
    ...DEVICE_BUCKETS.map((b) => `- ${b}: ${s.lookups_by_device[b]}`),
    '- not recorded = lines written before device was logged. iPadOS Safari reports a desktop Mac, so some iPads count as desktop.', '',
    `## Lookups by country (${unit}; top ${COUNTRY_TOP_N})`,
    ...(s.lookups_by_country.length ? s.lookups_by_country.map((c) => `- ${c.country}: ${c.lookups}`) : ['- none']),
    '- unknown = Cloudflare XX/Tor, missing or invalid. not recorded = older log lines.', '',
    `## Lookups by hour of day (Eastern Time, 00-23; ${unit})`,
    '| hour ET | lookups |', '|---|---|',
    ...s.lookups_by_hour_et.map((n, h) => `| ${String(h).padStart(2, '0')} | ${n} |`), '',
    `## Lookups by day of week (Eastern Time; ${unit})`,
    ...DOW_NAMES.map((d) => `- ${d}: ${s.lookups_by_day_et[d]}`), '',
    '## Requests by device, split by game and feature (REQUESTS, own accounts excluded)',
    ...SPLIT_HEAD,
    ...DEVICE_BUCKETS.map((b) => splitRow(b, s.access_split.by_device[b])), '',
    '## Requests by hour of day (Eastern Time), split by game and feature (REQUESTS with a timestamp, own accounts excluded)',
    ...SPLIT_HEAD,
    ...s.access_split.by_hour_et.map((c, h) => splitRow(String(h).padStart(2, '0'), c)), '',
  ];
}

export function toMarkdown(title: string, s: UsageSummary): string {
  const lines = [
    `# ${title}`, '', `${s.from} to ${s.to} (UTC days). Generated ${s.generated_utc}.`, '',
    `- Requests: ${s.requests} (own/smoke accounts excluded: ${s.self_requests_excluded})`,
    `- Account lookups: ${s.account_lookups}, unique accounts: ${s.unique_accounts}`,
    `- Errors: 4xx ${s.errors_4xx}, 5xx ${s.errors_5xx}`,
    `- Latency ms: p50 ${s.ms_p50 ?? '-'}, p95 ${s.ms_p95 ?? '-'}`, '',
    '## Lookups by source',
    `- web: ${s.lookups_by_source.web}`,
    `- bot: ${s.lookups_by_source.bot}`,
    `- other: ${s.lookups_by_source.other}`, '',
    ...accessMarkdown(s),
    '## By route', ...Object.entries(s.by_route).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`), '',
    '## Top accounts', '| membership_id | lookups |', '|---|---|',
    ...s.top_accounts.map((a) => `| ${a.membership_id} | ${a.lookups} |`), '',
  ];
  return lines.join('\n');
}

export interface SelfCheckOptions {
  port: number;
  gapRoot: string;
  compactRoot: string;
  watermarkPath: string;
  expectComplete: number;
  minFreeGiB: number;
  sampleMid?: string;
  sampleGame?: string;
  outDir: string;
  freeGiB: (p: string) => number | null;
  fetchFn?: typeof fetch;
  selfToken?: string;
}

export interface CheckResult { name: string; ok: boolean; detail: string }

export async function runSelfCheck(o: SelfCheckOptions): Promise<{ ok: boolean; checks: CheckResult[] }> {
  const checks: CheckResult[] = [];
  const f = o.fetchFn || fetch;
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  try {
    const r = await f(`http://127.0.0.1:${o.port}/health`);
    const j: any = await r.json();
    add('health', r.status === 200 && j?.status === 'ok', `HTTP ${r.status}`);
  } catch (e) { add('health', false, String((e as Error).message)); }
  if (o.gapRoot) {
    let n = 0;
    try {
      for (const d of fs.readdirSync(o.gapRoot)) if (fs.existsSync(path.join(o.gapRoot, d, '_COMPLETE.json'))) n++;
    } catch { /* counted as 0 */ }
    add('gap_complete_markers', n >= o.expectComplete, `${n}/${o.expectComplete}`);
  }
  if (o.compactRoot) add('compact_root', fs.existsSync(o.compactRoot), o.compactRoot ? 'exists check' : '');
  if (o.watermarkPath) {
    let ok = false;
    try { JSON.parse(fs.readFileSync(o.watermarkPath, 'utf8')); ok = true; } catch { /* bad */ }
    add('watermark_json', ok, ok ? 'parsed' : 'unreadable');
  }
  const free = o.freeGiB(o.gapRoot || o.compactRoot || '.');
  add('free_disk', free !== null && free >= o.minFreeGiB, `${free ?? '?'} GiB free (min ${o.minFreeGiB})`);
  if (o.sampleMid) {
    const t = Date.now();
    try {
      const r = await f(`http://127.0.0.1:${o.port}/players/${o.sampleMid}/activities?game=${o.sampleGame || 'D2'}&limit=1`, {
        headers: { 'x-dc-selfcheck': o.selfToken || '' },
      } as any);
      const j: any = await r.json();
      const ok = r.status === 200 && Array.isArray(j?.activities) && j.activities.length > 0;
      add('sample_lookup', ok, `HTTP ${r.status}, ${Date.now() - t} ms`);
    } catch (e) { add('sample_lookup', false, String((e as Error).message)); }
  }
  const ok = checks.every((c) => c.ok);
  if (o.outDir) {
    fs.mkdirSync(o.outDir, { recursive: true });
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(o.outDir, 'HEALTH.json'), JSON.stringify({ ok, at, checks }, null, 2));
    const md = [`# Health ${ok ? 'OK' : 'FAILED'}`, '', `Checked ${at}`, '',
      ...checks.map((c) => `- ${c.ok ? 'OK ' : 'FAIL'} ${c.name}: ${c.detail}`), ''].join('\n');
    fs.writeFileSync(path.join(o.outDir, 'HEALTH.md'), md);
    fs.appendFileSync(path.join(o.outDir, 'HEALTH_LOG.md'), `- ${at} ${ok ? 'ok' : 'FAILED: ' + checks.filter((c) => !c.ok).map((c) => c.name).join(',')}\n`);
  }
  return { ok, checks };
}

/** Hour (0-23) in America/New_York. */
export function etHour(d = new Date()): number {
  return parseInt(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(d), 10);
}

export function startMaintenance(o: Omit<SelfCheckOptions, 'outDir'> & { logDir: string; outDir: string; retentionDays: number; checkHourEt: number }): void {
  if (process.env.USAGE_MAINTENANCE === 'false') return;
  let lastCheckDay = '';
  const tick = async () => {
    try {
      if (o.logDir) applyRetention(o.logDir, o.retentionDays);
      if (o.logDir && o.outDir) writeWeeklySummary(o.logDir, o.outDir);
      const day = new Date().toISOString().slice(0, 10);
      if (o.outDir && etHour() === o.checkHourEt && day !== lastCheckDay) {
        lastCheckDay = day;
        await runSelfCheck(o);
      }
    } catch { /* maintenance must never crash the API */ }
  };
  setTimeout(() => { void tick(); if (o.outDir) void runSelfCheck(o).catch(() => undefined); }, 60_000).unref();
  setInterval(() => void tick(), 15 * 60_000).unref();
}
