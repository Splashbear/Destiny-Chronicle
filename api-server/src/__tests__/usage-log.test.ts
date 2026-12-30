import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { classifyDevice, clientCountry, clientSource, extractLookup, installApiGuard } from '../usage/usage';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  androidPhone: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  chromeos: 'Mozilla/5.0 (X11; CrOS x86_64 15662.76.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  windowsPhone: 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 Mobile Safari/537.36 Edge/14.14263',
  silk: 'Mozilla/5.0 (Linux; Android 11; KFRAWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.1.1 like Chrome/120.0.0.0 Safari/537.36',
};

const hdr = (headers: Record<string, string | string[]>) => ({ headers: headers as any });

describe('classifyDevice', () => {
  it('classifies phones, tablets and desktops from the User-Agent', () => {
    expect(classifyDevice(hdr({ 'user-agent': UA.iphone }), 'web')).toBe('mobile');
    expect(classifyDevice(hdr({ 'user-agent': UA.androidPhone }), 'web')).toBe('mobile');
    expect(classifyDevice(hdr({ 'user-agent': UA.windowsPhone }), 'web')).toBe('mobile');
    expect(classifyDevice(hdr({ 'user-agent': UA.androidTablet }), 'web')).toBe('tablet');
    expect(classifyDevice(hdr({ 'user-agent': UA.ipad }), 'web')).toBe('tablet');
    expect(classifyDevice(hdr({ 'user-agent': UA.silk }), 'web')).toBe('tablet');
    expect(classifyDevice(hdr({ 'user-agent': UA.windows }), 'web')).toBe('desktop');
    expect(classifyDevice(hdr({ 'user-agent': UA.mac }), 'web')).toBe('desktop');
    expect(classifyDevice(hdr({ 'user-agent': UA.linux }), 'web')).toBe('desktop');
    expect(classifyDevice(hdr({ 'user-agent': UA.chromeos }), 'web')).toBe('desktop');
  });
  it('counts iPadOS Safari (desktop Mac UA) as desktop: the documented known limit', () => {
    expect(classifyDevice(hdr({ 'user-agent': UA.mac }), 'web')).toBe('desktop');
  });
  it('labels crawlers, HTTP libraries and the Discord bot as bot', () => {
    for (const ua of ['curl/8.4.0', 'Wget/1.21', 'python-requests/2.31.0', 'Go-http-client/1.1', 'node', 'node-fetch/1.0', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; Discordbot/2.0)', 'Mozilla/5.0 HeadlessChrome/124.0']) {
      expect(classifyDevice(hdr({ 'user-agent': ua }), 'web')).toBe('bot');
    }
    // X-DC-Client: discord-bot wins even with a browser-looking User-Agent
    expect(classifyDevice(hdr({ 'user-agent': UA.windows }), 'bot')).toBe('bot');
    expect(classifyDevice(hdr({}), 'bot')).toBe('bot');
    // a bot User-Agent beats the mobile client hint
    expect(classifyDevice(hdr({ 'user-agent': 'Googlebot-Mobile', 'sec-ch-ua-mobile': '?1' }), 'web')).toBe('bot');
  });
  it('uses Sec-CH-UA-Mobile ?1 as mobile; ?0 does not force desktop', () => {
    expect(classifyDevice(hdr({ 'user-agent': UA.windows, 'sec-ch-ua-mobile': '?1' }), 'web')).toBe('mobile');
    expect(classifyDevice(hdr({ 'sec-ch-ua-mobile': '?1' }), 'web')).toBe('mobile');
    expect(classifyDevice(hdr({ 'user-agent': UA.androidTablet, 'sec-ch-ua-mobile': '?0' }), 'web')).toBe('tablet');
  });
  it('is unknown for a missing, unrecognized or hostile User-Agent, and never throws', () => {
    expect(classifyDevice(hdr({}), 'web')).toBe('unknown');
    expect(classifyDevice(hdr({ 'user-agent': '' }), 'other')).toBe('unknown');
    expect(classifyDevice(hdr({ 'user-agent': 'SomethingNew/1.0' }), 'web')).toBe('unknown');
    expect(classifyDevice(hdr({ 'user-agent': 'x'.repeat(100_000) }), 'web')).toBe('unknown');
    expect(classifyDevice(hdr({ 'user-agent': ['<script>alert(1)</script>'] }), 'web')).toBe('unknown');
    expect(classifyDevice({ headers: undefined as any }, 'web')).toBe('unknown');
  });
});

describe('clientCountry', () => {
  const via = (remoteAddress: string, h: Record<string, string | string[]>) =>
    ({ headers: h as any, socket: { remoteAddress } as any });
  it('uppercases a two-letter code from Cloudflare when the hop is loopback', () => {
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': 'us' }))).toBe('US');
    expect(clientCountry(via('::1', { 'cf-ipcountry': 'GB' }))).toBe('GB');
    expect(clientCountry(via('::ffff:127.0.0.1', { 'cf-ipcountry': ['de'] }))).toBe('DE');
  });
  it('keeps XX (Cloudflare unknown) and maps everything else invalid to unknown', () => {
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': 'XX' }))).toBe('XX');
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': 'T1' }))).toBe('unknown'); // Tor: not two letters
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': 'USA' }))).toBe('unknown');
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': 'U' }))).toBe('unknown');
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': '<script>' }))).toBe('unknown');
    expect(clientCountry(via('127.0.0.1', { 'cf-ipcountry': '' }))).toBe('unknown');
    expect(clientCountry(via('127.0.0.1', {}))).toBe('unknown');
  });
  it('ignores the header from a non-loopback client so it cannot be spoofed', () => {
    expect(clientCountry(via('203.0.113.9', { 'cf-ipcountry': 'US' }))).toBe('unknown');
    expect(clientCountry({ headers: { 'cf-ipcountry': 'US' } as any, socket: undefined as any })).toBe('unknown');
  });
});

describe('extractLookup', () => {
  it('reads the account from /players/:id/activities', () => {
    expect(extractLookup('/players/4611686018465122437/activities?game=D2&limit=10', {})).toEqual({
      membershipIds: ['4611686018465122437'],
      instanceId: null,
    });
  });
  it('reads membershipId query and batch bodies, dedupes, drops junk', () => {
    expect(extractLookup('/api/pgcr/activities?membershipId=4611686018429785995', null).membershipIds).toEqual([
      '4611686018429785995',
    ]);
    const b = { membershipIds: ['4611686018465122437', { membershipId: '4611686018443970323' }, '4611686018465122437', 'x<script>'] };
    expect(extractLookup('/players/activities/batch', b).membershipIds).toEqual([
      '4611686018465122437',
      '4611686018443970323',
    ]);
  });
  it('reads PGCR instance ids, not as accounts', () => {
    expect(extractLookup('/pgcr/15994814966?game=D2', {})).toEqual({ membershipIds: [], instanceId: '15994814966' });
    expect(extractLookup('/api/pgcr/4186826216', {}).instanceId).toBe('4186826216');
  });
});

describe('usage log lines', () => {
  let dir: string;
  const env = { ...process.env };
  let writes: Array<{ done: Promise<void> }> = [];
  let listeners: Array<() => void> = [];
  let reverseWrites = false;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-usage-'));
    process.env.USAGE_LOG_DIR = dir;
    process.env.USAGE_EXCLUDE_MIDS = '4611686018443970323';
    writes = [];
    listeners = [];
    reverseWrites = false;
    const append = fs.promises.appendFile.bind(fs.promises);
    let releaseFirst!: () => void;
    const secondDone = new Promise<void>((resolve) => { releaseFirst = resolve; });
    jest.spyOn(fs.promises, 'appendFile').mockImplementation(((file: any, data: any, options: any) => {
      // Identify writes by content: either request may reach appendFile first.
      const payload = String(data);
      const done = (async () => {
        if (reverseWrites && payload.includes('"111111111"')) await secondDone;
        try {
          await append(file, data, options);
        } finally {
          if (reverseWrites && payload.includes('"222222222"')) releaseFirst();
        }
      })();
      writes.push({ done });
      for (const listener of listeners.splice(0)) listener();
      return done;
    }) as any);
  });
  afterEach(async () => {
    await Promise.allSettled(writes.map((w) => w.done));
    jest.restoreAllMocks();
    process.env = { ...env };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Wait for the actual append operations, without polling timers.
  async function waitForWrites(count: number): Promise<void> {
    while (writes.length < count) {
      await new Promise<void>((resolve) => listeners.push(resolve));
    }
    await Promise.all(writes.map((w) => w.done));
  }

  function readLines(): any[] {
    return fs.readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean))
      .map((l) => JSON.parse(l));
  }

  // Log writes are independent and may finish in either order; identify entries by content.
  async function lines(): Promise<any[]> {
    await waitForWrites(2);
    const rows = readLines();
    expect(rows).toHaveLength(2);
    const key = (row: any) => row.self || row.device === 'desktop' ? 1 : 0;
    return rows.sort((a, b) => key(a) - key(b));
  }

  it('records looked-up accounts, flags excluded ones as self, never stores visitor info', async () => {
    const app = express();
    app.use(express.json());
    installApiGuard(app);
    const r = express.Router();
    r.get('/:membershipId/activities', (_q, s) => { s.json({ activities: [1, 2] }); });
    app.use('/players', r);
    await request(app).get('/players/4611686018465122437/activities?game=D2').set('X-Forwarded-For', '203.0.113.9').set('User-Agent', 'ua-test');
    await request(app).get('/players/4611686018443970323/activities?game=D2');
    const [a, b] = await lines();
    expect(a.membership_ids).toEqual(['4611686018465122437']);
    expect(a.self).toBe(false);
    expect(a.route).toBe('GET /players/4611686018465122437/activities');
    expect(a.rows).toBe(2);
    expect(b.membership_ids).toEqual([]);
    expect(b.self).toBe(true);
    const raw = JSON.stringify([a, b]);
    expect(raw).not.toMatch(/203\.0\.113\.9|ua-test|127\.0\.0\.1|::1|4611686018443970323/);
    expect(b.route).toBe('GET /players/:excluded/activities');
    for (const l of [a, b]) expect(Object.keys(l).filter((k) => /^(ip|remote|addr|user_agent|ua|referer|forwarded|headers)/i.test(k))).toEqual([]);
    expect(a.source).toBe('other');
  });

  async function oneLine(header?: string): Promise<any> {
    const app = express();
    app.use(express.json());
    installApiGuard(app);
    app.get('/players/:membershipId/activities', (_q, s) => { s.json({ activities: [], coverage: { source: 'archive', level: 'partial' } }); });
    const before = readLines().length;
    const req = request(app).get('/players/111111111/activities');
    if (header !== undefined) req.set('X-DC-Client', header);
    await req;
    await waitForWrites(before + 1);
    const rows = readLines();
    expect(rows).toHaveLength(before + 1);
    return rows[rows.length - 1];
  }

  it('records both lookups when the second log write finishes first', async () => {
    reverseWrites = true;
    const app = express();
    installApiGuard(app);
    app.get('/players/:membershipId/activities', (_q, s) => { s.json({ activities: [] }); });
    await request(app).get('/players/111111111/activities?game=D2');
    await request(app).get('/players/222222222/activities?game=D1');
    await waitForWrites(2);
    expect(readLines().map((l) => l.membership_ids[0])).toEqual(['222222222', '111111111']);
    const rows = await lines();
    expect(rows.map((l) => l.game).sort()).toEqual(['D1', 'D2']);
    expect(rows.map((l) => l.membership_ids[0]).sort()).toEqual(['111111111', '222222222']);
  });

  it('labels web, bot, and anything else as other, and never stores the raw header', async () => {
    expect(clientSource('web')).toBe('web');
    expect(clientSource('discord-bot')).toBe('bot');
    expect(clientSource(['discord-bot'])).toBe('bot');
    expect(clientSource(' WEB ')).toBe('web');
    expect(clientSource('not-a-client')).toBe('other');
    expect(clientSource('discord-bot; web')).toBe('other');
    expect(clientSource(undefined)).toBe('other');

    const web = await oneLine('web');
    expect(web.source).toBe('web');
    expect(web.coverage_source).toBe('archive');
    const bot = await oneLine('discord-bot');
    expect(bot.source).toBe('bot');
    const junk = await oneLine('<script>alert(1)</script>');
    const upper = await oneLine('<SCRIPT>alert(1)</SCRIPT>');
    const spaced = await oneLine('</script >');
    const nested = await oneLine('<scr<script>ipt>');
    expect(junk.source).toBe('other');
    expect(upper.source).toBe('other');
    expect(spaced.source).toBe('other');
    expect(nested.source).toBe('other');
    const raw = JSON.stringify([web, bot, junk, upper, spaced, nested]);
    for (const needle of ['discord-bot', '<script>', '<SCRIPT>', '</script >', '<scr', 'not-a-client']) {
      expect(raw.includes(needle)).toBe(false);
    }
    expect(Object.keys(junk).filter((k) => /^(ip|remote|addr|user_agent|ua|referer|forwarded|headers)/i.test(k))).toEqual([]);
  });

  it('writes only the coarse device/country labels, never the raw inputs', async () => {
    const app = express();
    app.use(express.json());
    installApiGuard(app);
    app.get('/players/:membershipId/activities', (_q, s) => { s.json({ activities: [] }); });
    await request(app)
      .get('/players/111111111/activities?game=D2')
      .set('User-Agent', UA.iphone)
      .set('Sec-CH-UA-Mobile', '?1')
      .set('Sec-CH-UA', '"Chromium";v="124", "Not-A.Brand";v="99"')
      .set('Accept-Language', 'fr-CA,fr;q=0.9')
      .set('Referer', 'https://example.test/private/page')
      .set('CF-IPCountry', 'ca')
      .set('CF-Connecting-IP', '198.51.100.7')
      .set('X-Forwarded-For', '203.0.113.9');
    await request(app).get('/players/111111111/activities?game=D1').set('User-Agent', UA.windows);
    const [mobile, desktop] = await lines();
    expect(mobile.device).toBe('mobile');
    expect(mobile.country).toBe('CA');
    expect(desktop.device).toBe('desktop');
    expect(desktop.country).toBe('unknown');
    const raw = JSON.stringify([mobile, desktop]);
    for (const needle of ['iPhone', 'Mozilla', 'AppleWebKit', 'Windows NT', 'Chromium', 'Not-A.Brand', 'fr-CA', 'example.test', '198.51.100.7', '203.0.113.9', '127.0.0.1', '?1', 'Sec-CH', 'CF-']) {
      expect(raw.includes(needle)).toBe(false);
    }
    // only the two new coarse keys were added; no header-derived key of any kind
    expect(Object.keys(mobile).sort()).toEqual([
      'country', 'coverage_level', 'coverage_source', 'device', 'excluded_ids', 'game', 'instance_id',
      'membership_ids', 'ms', 'route', 'rows', 'self', 'source', 'status', 'ts_et', 'ts_utc',
    ]);
  });
});
