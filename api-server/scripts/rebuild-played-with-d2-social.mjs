#!/usr/bin/env node
/**
 * Rebuild stored Played With summaries after the D2 social-space rule change.
 *
 * Manual only. The API and the summary worker never start this script.
 * Requires `npm run build`, PLAYED_WITH_SUMMARY_DIR, a Played With index config,
 * and the archive API up with the new social filter already deployed.
 *
 * What it rebuilds:
 *   Per-account v2 summaries under PLAYED_WITH_SUMMARY_DIR/summaries/acct.
 *   An account is affected when any unfiltered D2 archive row, or any stored
 *   post-archive Bungie game, is classified differently by the old hub rule and
 *   the site #220 rule. Each affected account gets a forced full archive rescan
 *   (incremental refresh would keep the old games).
 *
 * Usage:
 *   node scripts/rebuild-played-with-d2-social.mjs              # detect only
 *   node scripts/rebuild-played-with-d2-social.mjs --apply      # rebuild affected accounts
 *
 * Options:
 *   --dir DIR          summary dir (default PLAYED_WITH_SUMMARY_DIR)
 *   --api URL          archive API (default PLAYED_WITH_SUMMARY_API or http://127.0.0.1:3001)
 *   --state FILE       resume file (default <dir>/d2-social-rebuild-state.json)
 *   --chunk N          accounts per checkpoint (default 5)
 *   --sample N         timed full rebuilds used for the ETA (default 2)
 *   --apply            write rebuilt summaries
 *   --restart          ignore an existing resume file
 *
 * Resume: rerun the same --apply command. Completed membership ids are skipped.
 * Stop the Played With worker before --apply so it cannot rewrite the same summaries.
 * --apply requires a Bungie API key so post-archive games can be refilled.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const apply = flag('--apply');
const restart = flag('--restart');
const chunkSize = Math.max(1, Number(opt('--chunk', '5')) || 5);
const sampleN = Math.max(1, Number(opt('--sample', '2')) || 2);
const dir = (opt('--dir') || process.env.PLAYED_WITH_SUMMARY_DIR || '').trim();
const api = (opt('--api') || process.env.PLAYED_WITH_SUMMARY_API || 'http://127.0.0.1:3001').replace(/\/$/, '');
const statePath = opt('--state') || (dir ? path.join(dir, 'd2-social-rebuild-state.json') : '');

if (!dir) {
  console.error('PLAYED_WITH_SUMMARY_DIR or --dir is required');
  process.exit(2);
}

// Worker module reads PLAYED_WITH_SUMMARY_API; set it before load so --api is honored on --apply.
process.env.PLAYED_WITH_SUMMARY_API = api;

function loadDist(rel) {
  const p = path.join(here, '..', 'dist', rel);
  if (!fs.existsSync(p)) {
    console.error('Missing', p, '- run npm run build in api-server first.');
    process.exit(2);
  }
  return require(p);
}

const {
  accountAffectedBySocialParity,
  chunkIds,
  defaultRebuildState,
  estimateRebuildEtaMs,
  formatEta,
  listAccountSummaryIds,
  readRebuildState,
  summaryAffectedByPostArchiveSocialParity,
  forcedRebuildDroppedCountedGames,
  writeRebuildState,
} = loadDist('utils/played-with-social-rebuild.js');
const { loadPlayedWithConfig, PlayedWithService } = loadDist('services/played-with.service.js');
const { buildAccount, bungieKey } = loadDist('workers/played-with-summary.worker.js');
const { BungieLite, PostArchiveStore } = loadDist('services/post-archive.js');
const { readAccountSummary, writeAccountSummary: writeSummary } = loadDist('services/played-with-account.js');

const httpFetch = (u) => globalThis.fetch(u);
const postRoot = (process.env.PLAYED_WITH_POST_ARCHIVE_DIR || '').trim() || path.join(path.dirname(path.resolve(dir)), 'pgcr_post_archive');
const post = new PostArchiveStore(postRoot);

async function loadUnfilteredD2(id) {
  const r = await httpFetch(`${api}/players/${id}/activities?limit=100000&includePartial=1&game=D2&includeSocialHubs=1`);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`activities ${id}: HTTP ${r.status}`);
  const j = await r.json();
  return (j.activities || []).filter((a) => (a.game ?? 'D2') === 'D2');
}

function accountNeedsRebuild(id, archiveRows) {
  if (accountAffectedBySocialParity(archiveRows)) return true;
  const prev = readAccountSummary(dir, id);
  return summaryAffectedByPostArchiveSocialParity(prev?.g, (iid) => post.get(iid));
}

async function main() {
  const ids = listAccountSummaryIds(dir);
  console.log(JSON.stringify({ msg: 'scan start', summaries: ids.length, apply, api }));

  const affected = [];
  for (const id of ids) {
    const rows = await loadUnfilteredD2(id);
    if (accountNeedsRebuild(id, rows)) affected.push(id);
  }
  console.log(JSON.stringify({ msg: 'affected', count: affected.length, summaries: ids.length }));

  if (!apply) {
    console.log('Detect-only. Stop the Played With worker, then re-run with --apply after the API release.');
    console.log('A full rebuild historically takes about 2 minutes median / 4 minutes average per account.');
    return;
  }

  const cfg = loadPlayedWithConfig();
  if (!cfg) {
    console.error('Played With index roots are required to rebuild summaries');
    process.exit(2);
  }

  const key = bungieKey();
  if (!key) {
    console.error('BUNGIE_API_KEY or BUNGIE_API_KEY_FILE is required for --apply so post-archive games are not dropped.');
    process.exit(2);
  }

  let state = restart ? defaultRebuildState() : readRebuildState(statePath);
  const done = new Set(state.completed);
  const todo = affected.filter((id) => !done.has(id));
  console.log(JSON.stringify({ msg: 'rebuild plan', todo: todo.length, alreadyDone: affected.length - todo.length, chunkSize, sampleN }));

  const bungie = new BungieLite(key);

  const rebuildOne = async (id) => {
    const prev = readAccountSummary(dir, id);
    const svc = new PlayedWithService(cfg);
    const t0 = Date.now();
    try {
      const next = await buildAccount(
        { svc, cfg, dir, bungie, post },
        { key: id },
        () => undefined,
        { forceFullRebuild: true, apiBase: api }
      );
      if (forcedRebuildDroppedCountedGames(prev, next)) {
        if (prev) writeSummary(dir, prev);
        const status = next?.coverage?.bungie ?? 'missing';
        throw new Error(`rebuild ${id} did not refill counted post-archive games (bungie=${status}); previous summary restored`);
      }
    } finally {
      await svc.close();
    }
    return Date.now() - t0;
  };

  let remaining = todo.length;
  // Measure a sample first so the remaining ETA is based on this machine, not a guess.
  while (state.sampleMs.length < sampleN && todo.length) {
    const id = todo.shift();
    const ms = await rebuildOne(id);
    remaining -= 1;
    state.sampleMs.push(ms);
    state.completed.push(id);
    writeRebuildState(statePath, state);
    console.log(JSON.stringify({
      msg: 'sample rebuild',
      id,
      ms,
      samples: state.sampleMs.length,
      remaining,
      eta: formatEta(estimateRebuildEtaMs(state.sampleMs, remaining)),
    }));
  }

  for (const chunk of chunkIds(todo, chunkSize)) {
    for (const id of chunk) {
      const ms = await rebuildOne(id);
      remaining -= 1;
      state.completed.push(id);
      console.log(JSON.stringify({
        msg: 'rebuilt',
        id,
        ms,
        remaining,
        eta: formatEta(estimateRebuildEtaMs(state.sampleMs, remaining)),
      }));
    }
    writeRebuildState(statePath, state);
    console.log(JSON.stringify({ msg: 'chunk checkpoint', completed: state.completed.length }));
  }

  console.log(JSON.stringify({ msg: 'done', rebuilt: state.completed.length, state: path.basename(statePath) }));
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
