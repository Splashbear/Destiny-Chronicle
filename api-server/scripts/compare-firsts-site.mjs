#!/usr/bin/env node
/**
 * Site-vs-server Guardian Firsts comparison.
 *
 * Bundles the SITE's own Firsts code (ActivityDbService.getFirstCompletions via
 * collectPlayerFirstCompletionsDetailed, getDungeonSoloFirsts, getFlawlessRaidClears)
 * for Node with an in-memory IndexedDB, feeds it Bungie activity history (the same
 * source the real site loads, including D2 Battle.net-era rows stored as membershipType 4)
 * and the live Bungie D2 manifest, converted with the site's own
 * convertLightActivityToHistory, plus paced PGCRs from the API under test,
 * and compares its output field by field with the server's archive Firsts up to each
 * account's archive watermark.
 *
 * Usage:
 *   node scripts/compare-firsts-site.mjs --repo <repo root> --index <facts index dir> \
 *     --api http://127.0.0.1:3001 --accounts-file <json> [--firsts-api http://127.0.0.1:3099] [--esbuild <esbuild package dir>] [--bundle <prebuilt site bundle>]
 *
 * Bungie API key for the site side: BUNGIE_API_KEY, or the file named by BUNGIE_API_KEY_FILE.
 *
 * Accounts file: [{ label, game, membershipType, membershipId, activeCharacterIds: [...] }]
 * Read-only. Low priority. Paced PGCR fetches with retry on 429/503.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
if (!opt.repo || !opt.index || !opt['accounts-file']) throw new Error('Need --repo, --index, --accounts-file');
const repo = path.resolve(opt.repo);
const apiBase = (opt.api || 'http://127.0.0.1:3001').replace(/\/$/, '');
const apiRequire = createRequire(path.join(repo, 'api-server', 'package.json'));

const { setLowPriority } = apiRequire('./dist/services/firsts-facts-index.js');
const { computeAccountArchiveFirsts } = apiRequire('./dist/services/firsts-archive-compute.js');
setLowPriority();

// Bundle the site code.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-site-firsts-'));
let bundle;
if (opt.bundle) {
  bundle = path.resolve(opt.bundle);
} else {
  const esbuild = require(opt.esbuild ? path.resolve(opt.esbuild) : 'esbuild');
  const entry = path.join(repo, 'api-server', 'scripts', 'site-firsts-entry.ts');
  bundle = path.join(tmp, 'site-firsts.cjs');
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundle,
    absWorkingDir: repo,
    nodePaths: [path.join(repo, 'node_modules')],
    logLevel: 'error',
    loader: { '.json': 'json' },
    define: { 'window': 'globalThis' },
  });
}
const site = require(bundle);

const d1Defs = JSON.parse(fs.readFileSync(path.join(repo, 'src/assets/manifest/d1-activity-definitions.json'), 'utf8'));
// Live Bungie D2 manifest, the same definitions the site loads at runtime (the bundled
// JSON is stale and lacks newer activities such as the 2026 Pantheon variants).
const manifestMeta = await fetchJson('https://www.bungie.net/Platform/Destiny2/Manifest/', 60000);
if (!manifestMeta.ok) throw new Error('Bungie manifest metadata failed: HTTP ' + manifestMeta.status);
const d2ManifestPath = manifestMeta.data?.Response?.jsonWorldComponentContentPaths?.en?.DestinyActivityDefinition;
if (!d2ManifestPath) throw new Error('Bungie manifest path missing');
const d2Manifest = await fetchJson('https://www.bungie.net' + d2ManifestPath, 180000);
if (!d2Manifest.ok) throw new Error('Bungie manifest download failed: HTTP ' + d2Manifest.status);
const d2Defs = d2Manifest.data.DestinyActivityDefinition || d2Manifest.data;

const accounts = JSON.parse(fs.readFileSync(opt['accounts-file'], 'utf8'));
for (const a of accounts) {
  if (!Array.isArray(a.activeCharacterIds) || !a.activeCharacterIds.length) throw new Error('activeCharacterIds required for ' + a.label);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchJson(url, timeoutMs = 60000, maxRetries = 6) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (res.status === 429 || res.status === 503) {
        if (attempt < maxRetries) { await sleep(Math.min(1500 * (attempt + 1), 8000)); continue; }
        return { ok: false, status: res.status };
      }
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, status: res.status, data: await res.json() };
    } catch (e) {
      if (attempt < maxRetries) { await sleep(1000 * (attempt + 1)); continue; }
      return { ok: false, status: 0, error: String(e && e.message || e) };
    } finally { clearTimeout(timer); }
  }
  return { ok: false, status: 429 };
}

function bungieKey() {
  if (process.env.BUNGIE_API_KEY) return process.env.BUNGIE_API_KEY.trim();
  if (process.env.BUNGIE_API_KEY_FILE) return fs.readFileSync(process.env.BUNGIE_API_KEY_FILE, 'utf8').trim();
  throw new Error('Bungie API key not configured (BUNGIE_API_KEY or BUNGIE_API_KEY_FILE)');
}
async function fetchBungie(url) {
  const key = bungieKey();
  for (let attempt = 0; attempt <= 6; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'X-API-Key': key } });
      if ((res.status === 429 || res.status >= 500) && attempt < 6) { await sleep(Math.min(1500 * (attempt + 1), 8000)); continue; }
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.ErrorCode !== 1) {
        if (body && /Privacy|NotFound/i.test(String(body.ErrorStatus || ''))) return { activities: [], privacy: true };
        throw new Error('Bungie HTTP ' + res.status + ' ' + (body && body.ErrorStatus || ''));
      }
      return body.Response || {};
    } catch (e) {
      if (attempt < 6 && !(e && /Bungie HTTP/.test(String(e.message)))) { await sleep(1000 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw new Error('Bungie retries exhausted');
}
async function fetchBungieHistory(acct) {
  const out = [];
  for (const characterId of acct.activeCharacterIds.map(String)) {
    for (let page = 0; page < 400; page++) {
      const url = acct.game === 'D1'
        ? 'https://www.bungie.net/d1/Platform/Destiny/Stats/ActivityHistory/' + acct.membershipType + '/' + encodeURIComponent(acct.membershipId) + '/' + encodeURIComponent(characterId) + '/?count=250&page=' + page + '&mode=0'
        : 'https://www.bungie.net/Platform/Destiny2/' + acct.membershipType + '/Account/' + encodeURIComponent(acct.membershipId) + '/Character/' + encodeURIComponent(characterId) + '/Stats/Activities/?count=250&page=' + page + '&mode=0';
      await sleep(Number(opt['history-delay-ms'] || 80));
      const resp = await fetchBungie(url);
      const acts = acct.game === 'D1' ? (resp?.data?.activities || resp?.activities || []) : (resp?.activities || []);
      for (const a of acts) {
        const d = a.activityDetails || {};
        out.push({
          period: a.period,
          activityHash: d.referenceId ?? d.directorActivityHash,
          instanceId: d.instanceId,
          mode: d.mode,
          completed: a.values?.completed?.basic?.value,
          deaths: a.values?.deaths?.basic?.value,
          kills: a.values?.kills?.basic?.value,
          assists: a.values?.assists?.basic?.value,
          durationSeconds: a.values?.timePlayedSeconds?.basic?.value ?? a.values?.activityDurationSeconds?.basic?.value,
          membershipType: d.membershipType ?? acct.membershipType,
          characterId,
          game: acct.game,
        });
      }
      if (acts.length < 250) break;
    }
  }
  return out;
}

const results = [];
for (const acct of accounts) {
  let archive;
  let fullMode = false;
  let endpointColdMs = null;
  if (opt['firsts-api']) {
    fullMode = true;
    const baseFirsts = opt['firsts-api'].replace(/\/$/, '');
    const tStart = Date.now();
    let summary = null;
    for (let poll = 0; poll < 90; poll++) {
      const r = await fetchJson(
        baseFirsts + '/firsts/' + encodeURIComponent(acct.game) + '/' + acct.membershipType + '/' + encodeURIComponent(acct.membershipId),
        60000,
        2
      );
      if (r.ok && r.status === 200 && r.data?.summary) {
        summary = r.data.summary;
        break;
      }
      if (r.ok && r.status === 202) {
        await sleep(Math.min(2000, Number(r.data?.retryAfterMs) || 1000));
        continue;
      }
      throw new Error('Firsts endpoint failed for ' + acct.label + ': HTTP ' + r.status);
    }
    if (!summary) throw new Error('Timed out waiting for Firsts endpoint for ' + acct.label);
    endpointColdMs = Date.now() - tStart;
    archive = { summary, meta: { computeMs: endpointColdMs } };
  } else {
    archive = await computeAccountArchiveFirsts({
      indexDir: opt.index,
      game: acct.game,
      membershipType: acct.membershipType,
      membershipId: acct.membershipId,
      activeCharacterIds: acct.activeCharacterIds,
      threads: 2,
      memoryLimit: '512MB',
    });
  }
  const wm = fullMode ? null : archive.summary.archiveWatermark;

  // Site side: Bungie activity history per active character, as the real site loads it.
  const acts = await fetchBungieHistory(acct);

  // Candidate instances for PGCR: every raid/dungeon-ish clear on active characters. Fetch all of them, paced.
  const active = new Set(acct.activeCharacterIds.map(String));
  const ids = new Set();
  for (const a of acts) {
    if (!active.has(String(a.characterId))) continue;
    const mt = Number(a.membershipType ?? 0);
    const blizzardToSteam = acct.game === 'D2' && acct.membershipType === 3 && mt === 4;
    if (acct.membershipType > 0 && mt !== 0 && mt !== acct.membershipType && !blizzardToSteam) continue;
    const c = a.completed;
    if (!(c === true || c === 1)) continue;
    if (a.instanceId != null) ids.add(String(a.instanceId));
  }
  // Narrow to raid/dungeon hashes using the server defs to keep PGCR reads small (same set the site asks PGCRs for).
  const defs = apiRequire('./dist/services/firsts-activity-defs.js');
  const rules = apiRequire('./dist/services/firsts-rules.js');
  const wanted = new Set();
  for (const a of acts) {
    const id = String(a.instanceId);
    if (!ids.has(id)) continue;
    const h = String(a.activityHash);
    if (acct.game === 'D1') { if (defs.D1_FAMILY_MAP[h]) wanted.add(id); }
    else {
      const t = rules.getD2ActivityType(h, Number(a.mode ?? 0));
      if (t === 'raid' || t === 'dungeon' || defs.D2_ACTIVITY_FAMILY_MAP[h]) wanted.add(id);
    }
  }
  const pgcrs = {};
  let throttled = 0, missing = 0;
  for (const id of wanted) {
    await sleep(Number(opt['pgcr-delay-ms'] || 120));
    const r = await fetchJson(apiBase + '/pgcr/' + encodeURIComponent(id) + '?game=' + encodeURIComponent(acct.game), 20000);
    if (r.ok && r.data) pgcrs[id] = r.data; else { missing++; if (r.status === 429) throttled++; }
  }

  const siteOut = await site.runSiteFirsts({
    game: acct.game,
    membershipType: acct.membershipType,
    membershipId: acct.membershipId,
    activeCharacterIds: acct.activeCharacterIds,
    activities: acts,
    pgcrs,
    d1Defs,
    d2Defs,
  });

  const upTo = (p) => !wm || (p && Date.parse(p) <= Date.parse(wm));
  const siteFirsts = siteOut.firstCompletions.filter((f) => f.type === 'raid' || f.type === 'dungeon');
  const siteKeysSeen = siteFirsts[0] ? Object.keys(siteFirsts[0]).sort() : [];
  const siteOther = siteOut.firstCompletions.filter((f) => f.type !== 'raid' && f.type !== 'dungeon').map((f) => f.type);
  const sIn = siteFirsts.filter((f) => upTo(f.completionDate || f.period));
  const sAfter = siteFirsts.filter((f) => !upTo(f.completionDate || f.period));
  const aIn = archive.summary.firstCompletions;

  const key = (f) => String(f.referenceId);
  const sMap = new Map(sIn.map((f) => [key(f), f]));
  const aMap = new Map(aIn.map((f) => [key(f), f]));
  const diffs = [];
  let matches = 0;
  const fields = ['instanceId', 'type', 'name', 'mode', 'characterId', 'game'];
  for (const k of new Set([...sMap.keys(), ...aMap.keys()])) {
    const s = sMap.get(k), a = aMap.get(k);
    if (!s || !a) {
      diffs.push({ referenceId: k, kind: s ? 'site-only' : 'archive-only', site: s ? { instanceId: s.instanceId, period: s.completionDate, name: s.name } : null, archive: a ? { instanceId: a.instanceId, period: a.period, name: a.name } : null });
      continue;
    }
    const fd = [];
    for (const f of fields) if (String(s[f] ?? '') !== String(a[f] ?? '')) fd.push({ field: f, site: s[f], archive: a[f] });
    if (Date.parse(s.completionDate || s.period) !== Date.parse(a.completionDate || a.period)) fd.push({ field: 'completionDate', site: s.completionDate || s.period, archive: a.completionDate });
    for (const f of ['isSolo', 'isSoloFlawless', 'isFlawless']) {
      const sv = s[f], av = a[f];
      if (Boolean(sv) !== Boolean(av)) fd.push({ field: f, site: sv, archive: av });
    }
    for (const f of ['firstClearWasSolo', 'firstClearWasSoloFlawless']) {
      if (Boolean(s[f]) !== Boolean(a[f])) fd.push({ field: f, site: s[f], archive: a[f] });
    }
    if (s.fireteamSize != null && a.fireteamSize != null && Number(s.fireteamSize) !== Number(a.fireteamSize)) fd.push({ field: 'fireteamSize', site: s.fireteamSize, archive: a.fireteamSize });
    // family / d1Variant are not fields of the site's ActivityFirstCompletion output; the site derives
    // the D1 variant from referenceId at display time, so matching referenceId covers it.
    if (fd.length) diffs.push({ referenceId: k, kind: 'field', name: a.name, instanceId: a.instanceId, fields: fd, sitePgcrUnverified: !!s.pgcrUnverified });
    else matches++;
  }

  // Dungeon solo firsts
  const soloDiffs = [];
  let soloMatches = 0;
  if (acct.game === 'D2') {
    const norm = (d) => d ? String(d.activityDetails?.instanceId ?? d.instanceId ?? '') : undefined;
    const sS = new Map(siteOut.dungeonSoloFirsts.map((d) => [d.fullName || d.family, d]));
    const aS = new Map(archive.summary.dungeonSoloFirsts.map((d) => [d.fullName, d]));
    for (const k of new Set([...sS.keys(), ...aS.keys()])) {
      const s = sS.get(k), a = aS.get(k);
      const pick = (d, f) => {
        const ref = d && d[f];
        if (!ref) return undefined;
        const p = ref.period;
        if (!upTo(p)) return 'after-watermark';
        return norm(ref);
      };
      const row = {};
      let same = true;
      for (const f of ['firstSolo', 'firstFlawless', 'firstFireteamFlawless']) {
        const sv = pick(s, f), av = a && a[f] ? a[f].instanceId : undefined;
        row[f] = { site: sv, archive: av };
        if (sv === 'after-watermark' && av === undefined) continue;
        if (sv !== av) same = false;
      }
      if (!s && !a) continue;
      const anyS = s && (s.firstSolo || s.firstFlawless || s.firstFireteamFlawless);
      const anyA = a && (a.firstSolo || a.firstFlawless || a.firstFireteamFlawless);
      if (!anyS && !anyA) continue;
      if (same) soloMatches++; else soloDiffs.push({ fullName: k, ...row });
    }
  }

  const flawDiffs = [];
  let flawMatches = 0;
  if (acct.game === 'D2') {
    const sF = new Map(siteOut.flawlessRaidClears.filter((c) => upTo(c.period)).map((c) => [c.baseName, c]));
    const aF = new Map(archive.summary.flawlessRaidClears.map((c) => [c.baseName, c]));
    for (const k of new Set([...sF.keys(), ...aF.keys()])) {
      const s = sF.get(k), a = aF.get(k);
      if (s && a && String(s.instanceId) === String(a.instanceId)) flawMatches++;
      else flawDiffs.push({ baseName: k, site: s ? { instanceId: s.instanceId, period: s.period } : null, archive: a ? { instanceId: a.instanceId, period: a.period } : null });
    }
  }

  // Post-watermark games for Bungie fill sizing: distinct instances after watermark on active characters.
  const seen = new Set();
  let postRows = 0;
  for (const a of acts) {
    if (!active.has(String(a.characterId))) continue;
    const mt = Number(a.membershipType ?? 0);
    const blizzardToSteam = acct.game === 'D2' && acct.membershipType === 3 && mt === 4;
    if (acct.membershipType > 0 && mt !== 0 && mt !== acct.membershipType && !blizzardToSteam) continue;
    if (wm && !(Date.parse(a.period) > Date.parse(wm))) continue;
    postRows++;
    seen.add(String(a.instanceId));
  }

  results.push({
    label: acct.label,
    game: acct.game,
    archiveWatermark: wm,
    mode: fullMode ? 'full-endpoint' : 'archive-only',
    archiveComputeMs: archive.meta.computeMs,
    fill: archive.summary.fill || null,
    siteSource: 'bungie-activity-history',
    bungieHistoryRows: acts.length,
    siteStoredRows: siteOut.storedRows,
    pgcr: { wanted: wanted.size, fetched: Object.keys(pgcrs).length, missing, throttled, siteMisses: siteOut.pgcrMisses.length },
    siteIncomplete: siteOut.incomplete,
    siteUnverified: siteOut.unverifiedCount,
    siteRaidDungeonFirstsUpToWatermark: sIn.length,
    siteRaidDungeonFirstsAfterWatermark: sAfter.map((f) => ({ name: f.name, referenceId: f.referenceId, period: f.completionDate || f.period })),
    siteOtherTypes: siteOther.length,
    siteFirstKeys: siteKeysSeen,
    archiveFirsts: aIn.length,
    firstMatches: matches,
    firstDiffs: diffs,
    dungeonSoloMatches: soloMatches,
    soloDiffs,
    flawlessRaidMatches: flawMatches,
    flawDiffs,
    postWatermark: { rows: postRows, distinctInstances: seen.size },
  });
}
console.log(JSON.stringify(results, null, 2));
fs.rmSync(tmp, { recursive: true, force: true });
