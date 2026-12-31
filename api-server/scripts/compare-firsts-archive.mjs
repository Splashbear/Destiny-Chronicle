#!/usr/bin/env node
/**
 * Compare server-side archive Guardian Firsts (from the facts index) against the
 * live API's activity history + PGCRs using the site's exact Firsts rules, and
 * measure cold per-account compute time.
 *
 * Usage:
 *   node scripts/compare-firsts-archive.mjs \
 *     --index <firsts_facts dir> \
 *     --api http://127.0.0.1:3001 \
 *     --account D2:2:<membershipId>:Label \
 *     [--accounts-file <path to json>] \
 *     [--threads 2] [--memory 512MB] [--pgcr-limit 200]
 *
 * Runs at low process priority. Does not modify any live data.
 */
import fs from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { setLowPriority } = require('../dist/services/firsts-facts-index.js');
const { computeAccountArchiveFirsts } = require('../dist/services/firsts-archive-compute.js');
const {
  computeArchiveFirstsFromRows,
  getActivityName,
  getD2ActivityType,
  isHistoryActivityClear,
  isLocusOfWailingGrief,
} = require('../dist/services/firsts-rules.js');
const { D1_FAMILY_MAP } = require('../dist/services/firsts-activity-defs.js');

setLowPriority();

const args = process.argv.slice(2);
let indexDir = '';
let apiBase = 'http://127.0.0.1:3001';
let threads = 2;
let memoryLimit = '512MB';
let accountsFile = '';
let pgcrConcurrency = 2;
let pgcrDelayMs = 100;
const accounts = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => {
    if (i + 1 >= args.length) throw new Error('Missing value for ' + a);
    return args[++i];
  };
  if (a === '--index') indexDir = next();
  else if (a === '--api') apiBase = next().replace(/\/$/, '');
  else if (a === '--threads') threads = Number(next());
  else if (a === '--memory') memoryLimit = next();
  else if (a === '--accounts-file') accountsFile = next();
  else if (a === '--pgcr-concurrency') pgcrConcurrency = Math.max(1, Number(next()));
  else if (a === '--pgcr-delay-ms') pgcrDelayMs = Math.max(0, Number(next()));
  else if (a === '--account') {
    const parts = next().split(':');
    if (parts.length < 3) throw new Error('--account must be GAME:TYPE:ID[:LABEL]');
    accounts.push({
      game: parts[0],
      membershipType: Number(parts[1]),
      membershipId: parts[2],
      label: parts.slice(3).join(':') || (parts[0] + '-' + parts[1]),
      activeCharacterIds: null,
    });
  } else {
    throw new Error('Unknown argument: ' + a);
  }
}

if (accountsFile) {
  const list = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
  for (const item of list) accounts.push(item);
}
if (!indexDir) throw new Error('Set --index');
if (!accounts.length) throw new Error('Provide at least one --account or --accounts-file');
for (const acct of accounts) {
  if (!Array.isArray(acct.activeCharacterIds) || acct.activeCharacterIds.length === 0) {
    throw new Error('Every account needs a non-empty activeCharacterIds list (deleted characters must never count): ' + acct.label);
  }
}

async function fetchJson(url, timeoutMs = 60000, maxRetries = 4) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (res.status === 429 || res.status === 503) {
        if (attempt < maxRetries) {
          const ra = Number(res.headers.get('retry-after') || 0);
          const waitMs = ra > 0 ? Math.min(ra * 1000, 15000) : Math.min(1500 * (attempt + 1), 8000);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        return { ok: false, status: res.status, data: null };
      }
      if (!res.ok) return { ok: false, status: res.status, data: null };
      return { ok: true, status: res.status, data: await res.json() };
    } catch (e) {
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      return { ok: false, status: 0, error: String(e && e.message || e), data: null };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 429, data: null };
}

function rosterFromPgcr(pgcr) {
  if (!pgcr) return null;
  if (Array.isArray(pgcr.entries) && pgcr.entries.length > 0) {
    const ids = new Set();
    let totalDeaths = 0;
    let missing = 0;
    for (const e of pgcr.entries) {
      const id = e?.player?.destinyUserInfo?.membershipId;
      if (id) ids.add(String(id));
      const d = e?.values?.deaths?.basic?.value;
      if (typeof d === 'number') totalDeaths += d;
      else missing++;
    }
    if (ids.size > 0) return { rosterSize: ids.size, teamDeaths: totalDeaths, deathsMissing: missing };
  }
  if (Array.isArray(pgcr.players) && pgcr.players.length > 0) {
    const ids = new Set();
    let totalDeaths = 0;
    let missing = 0;
    for (const p of pgcr.players) {
      if (p?.id) ids.add(String(p.id));
      if (typeof p?.deaths === 'number') totalDeaths += p.deaths;
      else missing++;
    }
    if (ids.size > 0) return { rosterSize: ids.size, teamDeaths: totalDeaths, deathsMissing: missing };
  }
  return null;
}

async function fetchPgcrsForInstances(game, instanceIds) {
  const map = new Map();
  let throttled = 0;
  let missing = 0;
  const queue = [...new Set(instanceIds)];
  let idx = 0;
  async function worker() {
    while (idx < queue.length) {
      const id = queue[idx++];
      const url = apiBase + '/pgcr/' + encodeURIComponent(id) + '?game=' + encodeURIComponent(game);
      if (pgcrDelayMs > 0) await new Promise((r) => setTimeout(r, pgcrDelayMs));
      const res = await fetchJson(url, 20000, 4);
      if (res.ok && res.data) {
        map.set(id, res.data);
      } else if (res.status === 429 || res.status === 503) {
        throttled++;
      } else {
        missing++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(pgcrConcurrency, queue.length || 1) }, worker));
  return { map, throttled, missing };
}

function classifyDiff(period, watermark, pgcrMissing) {
  if (!watermark) return 'no-archive-coverage';
  if (period && Date.parse(period) > Date.parse(watermark)) return 'after-archive-watermark';
  if (pgcrMissing) return 'pgcr-unverified-or-missing';
  return 'rule-or-data-diff';
}

const results = [];

for (const acct of accounts) {
  const t0 = Date.now();
  const archive = await computeAccountArchiveFirsts({
    indexDir,
    game: acct.game,
    membershipType: acct.membershipType,
    membershipId: acct.membershipId,
    activeCharacterIds: acct.activeCharacterIds,
    threads,
    memoryLimit,
  });

  // Fetch live API activities (the site's own activity feed).
  const actUrl = apiBase + '/players/' + encodeURIComponent(acct.membershipId) +
    '/activities?game=' + encodeURIComponent(acct.game) + '&limit=50000';
  const liveRes = await fetchJson(actUrl, 90000, 5);
  if (!liveRes.ok) {
    throw new Error('Live API activities failed for ' + acct.label + ': HTTP ' + liveRes.status);
  }
  const liveActs = Array.isArray(liveRes.data?.activities) ? liveRes.data.activities : [];

  // Filter live activities to this platform (matching ActivityDbService's platform check) + raid/dungeon clears.
  const activeSet = acct.activeCharacterIds ? new Set(acct.activeCharacterIds.map(String)) : null;
  const candidateLive = [];
  for (const a of liveActs) {
    const mt = Number(a.membershipType ?? a.membership_type ?? 0);
    if (acct.membershipType > 0 && mt !== 0 && mt !== acct.membershipType) continue;
    const ch = String(a.characterId ?? a.character_id ?? '');
    if (activeSet && ch && !activeSet.has(ch)) continue;
    const hash = String(a.activityHash ?? a.activity_hash ?? a.referenceId ?? '');
    const mode = Number(a.mode ?? 0);
    const completed = a.completed;
    if (!isHistoryActivityClear(completed)) continue;
    if (acct.game === 'D1') {
      if (!D1_FAMILY_MAP[hash]) continue;
    } else {
      const name = getActivityName(hash, 'D2');
      if (isLocusOfWailingGrief(name)) continue;
      const t = getD2ActivityType(hash, mode);
      if (t !== 'raid' && t !== 'dungeon') continue;
    }
    candidateLive.push({
      game: acct.game,
      instanceId: String(a.instanceId ?? a.instance_id ?? ''),
      period: String(a.period ?? ''),
      activityHash: hash,
      mode,
      membershipId: acct.membershipId,
      membershipType: acct.membershipType,
      characterId: ch,
      completed: true,
      deaths: a.deaths == null ? null : Number(a.deaths),
      durationSeconds: a.durationSeconds == null ? null : Number(a.durationSeconds),
      rosterSize: 0,
      teamDeaths: 0,
      deathsMissing: 0,
    });
  }

  // Compute site-path earliest candidate instanceIds + dungeon solo/flawless candidates, then fetch PGCRs for them.
  const firstCandidateByKey = new Map();
  const soloOrFlawlessIds = new Set();
  for (const r of candidateLive) {
    const k = r.characterId + '|' + r.activityHash;
    const prev = firstCandidateByKey.get(k);
    if (!prev || Date.parse(r.period) < Date.parse(prev.period)) firstCandidateByKey.set(k, r);
    if (acct.game === 'D2') {
      const t = getD2ActivityType(r.activityHash, r.mode);
      if (t === 'dungeon') soloOrFlawlessIds.add(r.instanceId);
      else if (r.deaths === 0) soloOrFlawlessIds.add(r.instanceId);
    }
  }
  for (const r of firstCandidateByKey.values()) soloOrFlawlessIds.add(r.instanceId);

  const pgcrFetch = await fetchPgcrsForInstances(acct.game, [...soloOrFlawlessIds]);
  for (const r of candidateLive) {
    const p = pgcrFetch.map.get(r.instanceId);
    const rr = rosterFromPgcr(p);
    if (rr) {
      r.rosterSize = rr.rosterSize;
      r.teamDeaths = rr.teamDeaths;
      r.deathsMissing = rr.deathsMissing;
    }
    if (p?.activityDetails?.period) {
      r.period = String(p.activityDetails.period);
    }
  }

  const liveComputed = computeArchiveFirstsFromRows(candidateLive, {
    game: acct.game,
    membershipType: acct.membershipType,
    membershipId: acct.membershipId,
    activeCharacterIds: acct.activeCharacterIds,
  });

  // Compare firstCompletions by referenceId.
  const archByRef = new Map(archive.summary.firstCompletions.map((f) => [f.referenceId, f]));
  const liveByRef = new Map(liveComputed.firstCompletions.map((f) => [f.referenceId, f]));
  const allRefs = new Set([...archByRef.keys(), ...liveByRef.keys()]);
  const firstDiffs = [];
  let firstMatches = 0;

  for (const ref of allRefs) {
    const a = archByRef.get(ref);
    const l = liveByRef.get(ref);
    if (a && l && a.instanceId === l.instanceId && a.isFlawless === l.isFlawless && Boolean(a.isSolo) === Boolean(l.isSolo) && Boolean(a.isSoloFlawless) === Boolean(l.isSoloFlawless)) {
      firstMatches++;
      continue;
    }
    const inst = (l && l.instanceId) || (a && a.instanceId) || '';
    const pgcrMiss = inst ? !pgcrFetch.map.has(inst) : false;
    firstDiffs.push({
      referenceId: ref,
      name: (a && a.name) || (l && l.name) || ref,
      reason: classifyDiff(l?.period || a?.period, archive.summary.archiveWatermark, pgcrMiss),
      archive: a ? { instanceId: a.instanceId, period: a.period, solo: a.isSolo, soloFlawless: a.isSoloFlawless, flawless: a.isFlawless } : null,
      live: l ? { instanceId: l.instanceId, period: l.period, solo: l.isSolo, soloFlawless: l.isSoloFlawless, flawless: l.isFlawless } : null,
    });
  }

  // Compare dungeonSoloFirsts (D2).
  const archSolo = new Map(archive.summary.dungeonSoloFirsts.map((d) => [d.fullName, d]));
  const liveSolo = new Map(liveComputed.dungeonSoloFirsts.map((d) => [d.fullName, d]));
  const soloDiffs = [];
  for (const k of new Set([...archSolo.keys(), ...liveSolo.keys()])) {
    const a = archSolo.get(k);
    const l = liveSolo.get(k);
    const same =
      a?.firstSolo?.instanceId === l?.firstSolo?.instanceId &&
      a?.firstFlawless?.instanceId === l?.firstFlawless?.instanceId &&
      a?.firstFireteamFlawless?.instanceId === l?.firstFireteamFlawless?.instanceId;
    if (!same) {
      soloDiffs.push({
        fullName: k,
        archive: a ? { solo: a.firstSolo?.instanceId, sf: a.firstFlawless?.instanceId, ff: a.firstFireteamFlawless?.instanceId } : null,
        live: l ? { solo: l.firstSolo?.instanceId, sf: l.firstFlawless?.instanceId, ff: l.firstFireteamFlawless?.instanceId } : null,
      });
    }
  }

  // Compare flawlessRaidClears (D2).
  const archFlaw = new Map(archive.summary.flawlessRaidClears.map((c) => [c.baseName, c]));
  const liveFlaw = new Map(liveComputed.flawlessRaidClears.map((c) => [c.baseName, c]));
  const flawlessDiffs = [];
  for (const k of new Set([...archFlaw.keys(), ...liveFlaw.keys()])) {
    const a = archFlaw.get(k);
    const l = liveFlaw.get(k);
    if (a?.instanceId !== l?.instanceId) {
      flawlessDiffs.push({
        baseName: k,
        reason: classifyDiff(l?.period || a?.period, archive.summary.archiveWatermark, l?.instanceId ? !pgcrFetch.map.has(l.instanceId) : false),
        archive: a ? { instanceId: a.instanceId, period: a.period } : null,
        live: l ? { instanceId: l.instanceId, period: l.period } : null,
      });
    }
  }

  results.push({
    label: acct.label,
    game: acct.game,
    platform: archive.summary.platform,
    computeMs: archive.meta.computeMs,
    bucket: archive.meta.bucket,
    bucketFilesRead: archive.meta.bucketFilesRead,
    rawRowsRead: archive.meta.rawRowsRead,
    archiveWatermark: archive.summary.archiveWatermark,
    archiveFirsts: archive.summary.firstCompletions.length,
    liveFirsts: liveComputed.firstCompletions.length,
    firstMatches,
    firstDiffs,
    archiveDungeonSolos: archive.summary.dungeonSoloFirsts.filter((d) => d.firstSolo || d.firstFlawless || d.firstFireteamFlawless).length,
    soloDiffs,
    archiveFlawlessRaids: archive.summary.flawlessRaidClears.length,
    liveFlawlessRaids: liveComputed.flawlessRaidClears.length,
    flawlessDiffs,
    pgcrStats: { fetched: pgcrFetch.map.size, throttled: pgcrFetch.throttled, missing: pgcrFetch.missing },
    totalHarnessMs: Date.now() - t0,
  });
}

console.log(JSON.stringify(results, null, 2));
