import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  applyRetention,
  etHourAndDay,
  featureOf,
  isoWeekLabel,
  routeKey,
  runSelfCheck,
  summarize,
  toMarkdown,
  writeWeeklySummary,
} from '../usage/maintenance';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dc-maint-'));

describe('summarize', () => {
  it('counts per account and overall, skips self lines', () => {
    const s = summarize(
      [
        { route: 'GET /players/111111111/activities', game: 'D2', membership_ids: ['111111111'], status: 200, ms: 10 },
        { route: 'GET /players/111111111/activities', game: 'D2', membership_ids: ['111111111'], status: 200, ms: 30 },
        { route: 'POST /players/activities/batch', game: 'D1', membership_ids: ['222222222', '111111111'], status: 500, ms: 20 },
        { route: 'GET /players/999999999/activities', membership_ids: [], status: 200, ms: 5, self: true },
      ],
      '2026-10-05',
      '2026-10-11'
    );
    expect(s.requests).toBe(3);
    expect(s.self_requests_excluded).toBe(1);
    expect(s.unique_accounts).toBe(2);
    expect(s.account_lookups).toBe(4);
    expect(s.top_accounts[0]).toEqual({ membership_id: '111111111', lookups: 3 });
    expect(s.errors_5xx).toBe(1);
    expect(s.ms_p50).toBe(20);
    expect(s.by_route['GET /players/:id/activities']).toBe(2);
    expect(s.lookups_by_source).toEqual({ web: 0, bot: 0, other: 4 });
  });
  it('splits account lookups by web, bot, and other', () => {
    const s = summarize(
      [
        { membership_ids: ['111111111'], status: 200, source: 'web' },
        { membership_ids: ['111111111', '222222222'], status: 200, source: 'bot' },
        { membership_ids: ['333333333'], status: 200, source: 'archive' },
        { membership_ids: ['444444444'], status: 200, source: 'discord-bot' },
        { membership_ids: ['555555555'], status: 200, self: true, source: 'web' },
      ],
      '2026-10-05',
      '2026-10-11'
    );
    expect(s.lookups_by_source).toEqual({ web: 1, bot: 2, other: 2 });
    expect(s.account_lookups).toBe(5);
  });
  it('groups numeric route segments', () => {
    expect(routeKey('GET /pgcr/15994814966')).toBe('GET /pgcr/:id');
  });
});

describe('Eastern Time hour and weekday', () => {
  const sunday = 6;
  const monday = 0;
  it('reads ts_et ("MM/DD/YYYY, HH:mm:ss") and matches what the logger actually prints', () => {
    expect(etHourAndDay({ ts_et: '10/12/2026, 21:10:00' })).toEqual({ hour: 21, dow: monday });
    const printed = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).format(new Date('2026-10-12T04:00:00Z')); // exactly midnight Monday in New York
    expect(etHourAndDay({ ts_et: printed })).toEqual({ hour: 0, dow: monday });
    // some ICU builds print midnight as 24: belongs to the NEXT day
    expect(etHourAndDay({ ts_et: '10/11/2026, 24:05:00' })).toEqual({ hour: 0, dow: monday });
  });
  it('prefers ts_et and falls back to ts_utc converted to New York (old logs)', () => {
    expect(etHourAndDay({ ts_et: '10/12/2026, 21:10:00', ts_utc: '2026-01-01T00:00:00Z' })).toEqual({ hour: 21, dow: monday });
    expect(etHourAndDay({ ts_utc: '2026-10-13T01:05:00Z' })).toEqual({ hour: 21, dow: monday }); // EDT, UTC-4
    expect(etHourAndDay({ ts_et: 'garbage', ts_utc: '2026-10-13T01:05:00Z' })).toEqual({ hour: 21, dow: monday });
    expect(etHourAndDay({})).toBeNull();
    expect(etHourAndDay({ ts_utc: 'not a date' })).toBeNull();
  });
  it('handles the spring-forward DST boundary (Sun 2026-03-08, 02:00 EST -> 03:00 EDT)', () => {
    expect(etHourAndDay({ ts_utc: '2026-03-08T06:59:59Z' })).toEqual({ hour: 1, dow: sunday }); // 01:59:59 EST
    expect(etHourAndDay({ ts_utc: '2026-03-08T07:00:00Z' })).toEqual({ hour: 3, dow: sunday }); // 03:00:00 EDT, hour 2 never happens
    expect(etHourAndDay({ ts_et: '03/08/2026, 03:30:00' })).toEqual({ hour: 3, dow: sunday });
  });
  it('handles the fall-back DST boundary (Sun 2026-11-01, 02:00 EDT -> 01:00 EST)', () => {
    expect(etHourAndDay({ ts_utc: '2026-11-01T05:30:00Z' })).toEqual({ hour: 1, dow: sunday }); // 01:30 EDT
    expect(etHourAndDay({ ts_utc: '2026-11-01T06:30:00Z' })).toEqual({ hour: 1, dow: sunday }); // 01:30 EST (repeat hour)
    expect(etHourAndDay({ ts_utc: '2026-11-01T07:00:00Z' })).toEqual({ hour: 2, dow: sunday });
  });
  it('puts lines around midnight UTC on the right ET day (UTC is already tomorrow)', () => {
    expect(etHourAndDay({ ts_utc: '2026-10-12T00:30:00Z' })).toEqual({ hour: 20, dow: sunday }); // Mon UTC, Sun 20:30 EDT
    expect(etHourAndDay({ ts_utc: '2026-10-12T03:59:59Z' })).toEqual({ hour: 23, dow: sunday });
    expect(etHourAndDay({ ts_utc: '2026-10-12T04:00:00Z' })).toEqual({ hour: 0, dow: monday });
    expect(etHourAndDay({ ts_utc: '2026-01-05T04:59:00Z' })).toEqual({ hour: 23, dow: sunday }); // EST, UTC-5
    expect(etHourAndDay({ ts_utc: '2026-01-05T05:00:00Z' })).toEqual({ hour: 0, dow: monday });
  });
});

describe('featureOf', () => {
  it('groups routes into activities, Played With, game report, other', () => {
    expect(featureOf('GET /players/:id/activities')).toBe('activities');
    expect(featureOf('GET /:id/activities')).toBe('activities'); // legacy
    expect(featureOf('POST /players/activities/batch')).toBe('activities');
    expect(featureOf('GET /players/:excluded/activities')).toBe('activities');
    expect(featureOf('POST /played-with/stats')).toBe('played_with');
    expect(featureOf('GET /played-with/rosters')).toBe('played_with');
    expect(featureOf('GET /pgcr/:id')).toBe('game_report');
    expect(featureOf('GET /api/pgcr/:id')).toBe('game_report');
    expect(featureOf('GET /something/else')).toBe('other');
    expect(featureOf(routeKey('GET /pgcr/15994814966'))).toBe('game_report');
  });
});

describe('summarize access picture (device, country, time of day)', () => {
  const lines = [
    { route: 'GET /players/111111111/activities', game: 'D2', membership_ids: ['111111111'], status: 200, device: 'mobile', country: 'US', ts_et: '10/12/2026, 21:10:00' },
    { route: 'GET /222222222/activities', game: 'D1', membership_ids: ['222222222'], status: 200, device: 'mobile', country: 'US', ts_utc: '2026-10-13T01:05:00Z' },
    { route: 'POST /played-with/stats', game: 'D2', membership_ids: ['111111111', '333333333'], status: 200, device: 'desktop', country: 'GB', ts_et: '10/13/2026, 09:00:00' },
    { route: 'GET /pgcr/15994814966', game: 'D2', membership_ids: [], status: 200, device: 'desktop', country: 'GB', ts_et: '10/13/2026, 09:30:00' },
    { route: 'GET /players/444444444/activities', membership_ids: ['444444444'], status: 200, device: 'bot', country: 'XX', ts_et: '10/14/2026, 03:00:00' },
    { route: 'GET /players/555555555/activities', game: 'D2', membership_ids: ['555555555'], status: 200, device: 'unknown', country: 'unknown', ts_et: '10/14/2026, 03:15:00' },
    // written before device/country/ts existed
    { route: 'GET /players/666666666/activities', game: 'D2', membership_ids: ['666666666'], status: 200 },
    { route: 'GET /something/else', game: null, membership_ids: [], status: 200, device: 'tablet', country: 'CA', ts_et: '10/15/2026, 23:59:59' },
    // own/smoke traffic never counts
    { route: 'GET /players/777777777/activities', membership_ids: ['777777777'], status: 200, self: true, device: 'mobile', country: 'FR', ts_et: '10/12/2026, 21:00:00' },
  ];
  const s = summarize(lines, '2026-10-12', '2026-10-18');

  it('counts account lookups by device and keeps old lines as "not recorded", not "unknown"', () => {
    expect(s.lookups_by_device).toEqual({ mobile: 2, tablet: 0, desktop: 2, bot: 1, unknown: 1, 'not recorded': 1 });
  });
  it('counts account lookups by country; XX/unknown fold into "unknown"; old lines are "not recorded"', () => {
    expect(s.lookups_by_country).toEqual([
      { country: 'GB', lookups: 2 },
      { country: 'US', lookups: 2 },
      { country: 'unknown', lookups: 2 },
      { country: 'not recorded', lookups: 1 },
    ]);
  });
  it('keeps the top 15 countries and rolls the rest into "other"', () => {
    const codes = Array.from({ length: 17 }, (_, i) => 'A' + String.fromCharCode(65 + i)); // AA..AQ
    const many = codes.flatMap((c, i) => Array.from({ length: 100 - i }, () => ({ membership_ids: ['111111111'], status: 200, country: c })));
    const m = summarize(many, '2026-10-12', '2026-10-18');
    expect(m.lookups_by_country.slice(0, 15).map((c) => c.country)).toEqual(codes.slice(0, 15));
    expect(m.lookups_by_country[15]).toEqual({ country: 'other', lookups: 85 + 84 });
    expect(m.lookups_by_country.length).toBe(16);
  });
  it('counts account lookups by ET hour and weekday (ts_et, or ts_utc on old lines); skips lines with no time', () => {
    expect(s.lookups_by_hour_et).toHaveLength(24);
    expect(s.lookups_by_hour_et[21]).toBe(2);
    expect(s.lookups_by_hour_et[9]).toBe(2);
    expect(s.lookups_by_hour_et[3]).toBe(2);
    expect(s.lookups_by_hour_et.reduce((a, b) => a + b, 0)).toBe(6); // the undated old line adds nothing
    expect(s.lookups_by_day_et).toEqual({ Mon: 2, Tue: 2, Wed: 2, Thu: 0, Fri: 0, Sat: 0, Sun: 0 });
  });
  it('splits REQUESTS by game and feature per device and per ET hour', () => {
    const d = s.access_split.by_device;
    expect(d.mobile).toMatchObject({ requests: 2, D1: 1, D2: 1, none: 0, activities: 2, played_with: 0, game_report: 0, other: 0 });
    expect(d.desktop).toMatchObject({ requests: 2, D2: 2, played_with: 1, game_report: 1, activities: 0 });
    expect(d.bot).toMatchObject({ requests: 1, none: 1, activities: 1 });
    expect(d.unknown).toMatchObject({ requests: 1, D2: 1, activities: 1 });
    expect(d['not recorded']).toMatchObject({ requests: 1, D2: 1, activities: 1 });
    expect(d.tablet).toMatchObject({ requests: 1, none: 1, other: 1 });
    const h = s.access_split.by_hour_et;
    expect(h[9]).toMatchObject({ requests: 2, D2: 2, played_with: 1, game_report: 1 }); // pgcr counts here though it has no account id
    expect(h[21]).toMatchObject({ requests: 2, D1: 1, D2: 1, activities: 2 });
    expect(h[3]).toMatchObject({ requests: 2, none: 1, D2: 1, activities: 2 });
    expect(h[23]).toMatchObject({ requests: 1, other: 1 });
    expect(s.requests).toBe(8);
    expect(s.self_requests_excluded).toBe(1);
  });
  it('prints every table with a label saying what it counts', () => {
    const md = toMarkdown('t', s);
    expect(md).toContain('## Lookups by device (account lookups');
    expect(md).toContain('- not recorded: 1');
    expect(md).toContain('## Lookups by country');
    expect(md).toContain('- GB: 2');
    expect(md).toContain('## Lookups by hour of day (Eastern Time, 00-23; account lookups');
    expect(md).toContain('| 21 | 2 |');
    expect(md).toContain('## Lookups by day of week (Eastern Time; account lookups');
    expect(md).toContain('- Mon: 2');
    expect(md).toContain('## Requests by device, split by game and feature (REQUESTS');
    expect(md).toContain('## Requests by hour of day (Eastern Time), split by game and feature (REQUESTS');
    expect(md).toContain('| desktop | 2 | 0 | 2 | 0 | 0 | 1 | 1 | 0 |');
    // existing sections are still there
    expect(md).toContain('## Lookups by source');
    expect(md).toContain('## Top accounts');
  });
  it('summarizes an all-old log without inventing unknowns', () => {
    const old = summarize([{ route: 'GET /players/111111111/activities', membership_ids: ['111111111'], status: 200, ts_utc: '2026-10-13T01:05:00Z' }], 'a', 'b');
    expect(old.lookups_by_device['not recorded']).toBe(1);
    expect(old.lookups_by_device.unknown).toBe(0);
    expect(old.lookups_by_country).toEqual([{ country: 'not recorded', lookups: 1 }]);
    expect(old.lookups_by_hour_et[21]).toBe(1); // time of day still works on existing logs
  });
});

describe('retention and weekly summary', () => {
  it('deletes only old usage-*.jsonl files', () => {
    const d = tmp();
    for (const f of ['usage-2026-01-01.jsonl', 'usage-2026-10-10.jsonl', 'notes.txt', 'usage-2026-01-01.md']) fs.writeFileSync(path.join(d, f), '');
    const removed = applyRetention(d, 30, new Date('2026-10-12T12:00:00Z'));
    expect(removed).toEqual(['usage-2026-01-01.jsonl']);
    expect(fs.readdirSync(d).sort()).toEqual(['notes.txt', 'usage-2026-01-01.md', 'usage-2026-10-10.jsonl']);
  });
  it('writes last completed ISO week once, plus rolling SUMMARY.md', () => {
    const logs = tmp();
    const out = tmp();
    const line = (ts: string, id: string) => JSON.stringify({ ts_utc: ts, route: `GET /players/${id}/activities`, membership_ids: [id], status: 200, ms: 5 });
    fs.writeFileSync(path.join(logs, 'usage-2026-10-06.jsonl'), line('2026-10-06T01:00:00Z', '111111111') + '\n');
    fs.writeFileSync(path.join(logs, 'usage-2026-10-11.jsonl'), line('2026-10-11T01:00:00Z', '111111111') + '\n{torn');
    fs.writeFileSync(path.join(logs, 'usage-2026-10-12.jsonl'), line('2026-10-12T01:00:00Z', '222222222') + '\n');
    const now = new Date('2026-10-12T15:00:00Z');
    const p = writeWeeklySummary(logs, out, now);
    expect(path.basename(p!)).toBe('weekly-2026-W41.json');
    const s = JSON.parse(fs.readFileSync(p!, 'utf8'));
    expect(s.from).toBe('2026-10-05');
    expect(s.to).toBe('2026-10-11');
    expect(s.top_accounts).toEqual([{ membership_id: '111111111', lookups: 2 }]);
    expect(fs.existsSync(path.join(out, 'weekly-2026-W41.md'))).toBe(true);
    expect(fs.readFileSync(path.join(out, 'SUMMARY.md'), 'utf8')).toContain('222222222');
    expect(writeWeeklySummary(logs, out, now)).toBeNull();
  });
  it('puts the new access tables in the weekly JSON/MD and SUMMARY.md', () => {
    const logs = tmp();
    const out = tmp();
    const l = (o: object) => JSON.stringify({ route: 'GET /players/111111111/activities', membership_ids: ['111111111'], status: 200, ms: 5, ...o });
    fs.writeFileSync(path.join(logs, 'usage-2026-10-06.jsonl'), [
      l({ ts_utc: '2026-10-06T14:00:00Z', device: 'mobile', country: 'US', game: 'D2' }),
      l({ ts_utc: '2026-10-06T15:00:00Z' }), // old line, no new fields
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(logs, 'usage-2026-10-12.jsonl'), l({ ts_utc: '2026-10-12T14:00:00Z', device: 'desktop', country: 'GB' }) + '\n');
    const p = writeWeeklySummary(logs, out, new Date('2026-10-12T15:00:00Z'));
    const s = JSON.parse(fs.readFileSync(p!, 'utf8'));
    expect(s.lookups_by_device).toMatchObject({ mobile: 1, desktop: 0, 'not recorded': 1 });
    expect(s.lookups_by_country).toEqual([{ country: 'US', lookups: 1 }, { country: 'not recorded', lookups: 1 }]);
    // 14:00Z and 15:00Z on 2026-10-06 are 10:00 and 11:00 EDT (the old line has no ts_et: ts_utc is used)
    expect(s.lookups_by_hour_et[10]).toBe(1);
    expect(s.lookups_by_hour_et[11]).toBe(1);
    expect(fs.readFileSync(p!.replace(/\.json$/, '.md'), 'utf8')).toContain('## Lookups by device');
    expect(fs.readFileSync(path.join(out, 'SUMMARY.md'), 'utf8')).toContain('## Lookups by hour of day');
  });
  it('labels ISO weeks across a year boundary', () => {
    expect(isoWeekLabel(new Date('2026-12-28T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeekLabel(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01');
  });
});

describe('runSelfCheck', () => {
  it('writes HEALTH.json/md and fails on missing markers', async () => {
    const gap = tmp();
    const out = tmp();
    fs.mkdirSync(path.join(gap, 'mid_bucket=0'));
    fs.writeFileSync(path.join(gap, 'mid_bucket=0', '_COMPLETE.json'), '{}');
    const wm = path.join(out, 'wm.json');
    fs.writeFileSync(wm, '{"x":1}');
    const fetchFn: any = async (url: string) => ({
      status: 200,
      json: async () => (url.endsWith('/health') ? { status: 'ok' } : { activities: [1] }),
    });
    const r = await runSelfCheck({
      port: 1, gapRoot: gap, compactRoot: gap, watermarkPath: wm, expectComplete: 2, minFreeGiB: 1,
      sampleMid: '111111111', outDir: out, freeGiB: () => 100, fetchFn,
    });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === 'gap_complete_markers')).toMatchObject({ ok: false, detail: '1/2' });
    expect(r.checks.find((c) => c.name === 'sample_lookup')!.ok).toBe(true);
    const h = JSON.parse(fs.readFileSync(path.join(out, 'HEALTH.json'), 'utf8'));
    expect(h.ok).toBe(false);
    expect(fs.readFileSync(path.join(out, 'HEALTH.md'), 'utf8')).toContain('FAIL gap_complete_markers');
  });
});
