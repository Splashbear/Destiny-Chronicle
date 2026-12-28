# Destiny 1 Played With (archive roots)

Config-only feature. The UI appears only when `GET /played-with/capabilities` reports `d1.available: true` (at least one root configured in `D1_PLAYED_WITH_ROOTS` on the API).

## Root layout

Each billion root looks like:

```
<root>/
  coverage.json          # required for accurate end dates: { "maxPeriod": "2016-05-14T…" }
  pw/
    iid_band=0/
      pw.parquet
    iid_band=1000/
      pw.parquet
    …
```

`pw.parquet` columns: `instance_id`, `membership_id`, `membership_type`, `period`, `activity_hash`, `mode`, `iid_band`.

Band size is 1,000,000 instance IDs. Boundary bands (1000, 2000, …) can appear in neighbouring roots.

### Writing coverage.json for a new billion

When a new root arrives, run (from `api-server/`):

```bash
node scripts/write-d1-coverage.mjs <rootDir>
```

That reads `max(period)` from the root’s `pw/**/pw.parquet` files and writes `<rootDir>/coverage.json`. Do not invent dates. Without `coverage.json`, root counts that have no fallback table entry show **end date unknown**.

## Cheap capability probe

`GET /played-with/capabilities` → `{ d1: { available, coverageNote } }`.

No archive or parquet reads. The site calls this once per session (not per D1 account selection). Transient failures are retried later; they do not stick as `available: false`.

`POST /played-with/stats` with `{ "game": "D1", "probe": true }` is the same cheap path for older clients.

## Cache and pending behaviour

- Per-account results are computed once at a fixed ceiling (default 5000 partners) and cached by game, platform and membership id — **not** by request `limit`. Different limits only slice the cached bag.
- `POST /played-with/stats` accepts optional `membershipTypes`: `{ "<membershipId>": <membershipType> }` with types 1–6. The site sends this on every Destiny 1 Played With request (load, poll, refresh, account switch and retry). A request that names a platform reads only that platform's summary and never another platform's summary for the same membership id.
- If `membershipTypes` is omitted, the platform is unknown. The lookup then uses the newest stored Destiny 1 summary for that membership id. It does not merge platforms. Callers that know the platform must send it, or a newer summary from the other platform can be returned.
- Results also persist under `PLAYED_WITH_SUMMARY_DIR/summaries/acct/D1-<membershipType>-<membershipId>.json.gz` (game and platform qualified). `D1_PLAYED_WITH_CACHE_DIR` overrides this directory. Stored summaries do not expire. After `D1_PLAYED_WITH_CACHE_MS` (default 6 hours) or a roots change, the stored summary is served while a background job adds new games. Removed games (for example from a deleted character), changed durations, or changed coverage rebuild the whole summary. Older `D1-<membershipId>.json.gz` files are ignored and left on disk.
- Unfinished jobs are recorded in `<summary dir>/d1-played-with-jobs/`. On startup they are requeued up to three times; after that the client receives a failure reason. `GET /played-with/d1-jobs` lists in-flight and recent jobs without account identifiers.
- Each build logs `D1 Played With stages`. Set `D1_PLAYED_WITH_TRACE_READS=1` to also record DuckDB files opened, row groups and bytes read.
- Identical in-flight requests join one job (no duplicate DuckDB work). Client disconnect only releases a waiter; a finished result is always cached. A queued job with zero waiters is dropped before it starts.
- Cold builds are queued (at most 1–2 runners). The first HTTP call waits briefly, then returns `pending: true` (202) so the client polls — same protocol as Destiny 2 summaries. The site shows queue position / building progress (not a silent spinner).
- `totalPartners` is the true distinct count from the partner CTE (or merged distinct across accounts); `truncated = totalPartners > returned.length`.
- Activity loads for Played With use a dedicated DuckDB connection (and reuse a short-lived lookup activity cache when present) so they do not share the lookup interrupt/reset path.
- Changing `D1_PLAYED_WITH_ROOTS` keeps stored summaries and refreshes them in the background.

## Partner index

The partner index stores, for each owner membership and game, the filtered list of partners. It is bucketed by membership id and sorted by owner and instance. It is not split by the `membership_type` in `pw` files, because many of those rows have type 0. The account's own activity list still decides which games and durations count, so deleted characters remain excluded.

Build it from `api-server/` after compiling, into a directory outside the D1 roots:

```bash
npm run build
node scripts/build-d1-partner-index.mjs --out <index dir> --temp-dir <temp dir> --hidden
```

Roots default to `D1_PLAYED_WITH_ROOTS`; repeat `--root` to override. Other options: `--threads`, `--memory`, `--chunk-bands` (default 10), `--buckets` (default 64), `--restart` (discard an unfinished build), `--rebuild`, `--hidden`. Each chunk runs in a fresh process, because a long-lived build process slows later chunks even after DuckDB is closed. The build commits each chunk, writes `<index dir>/_build/heartbeat.json`, and resumes after validating committed files when rerun. A stale lock from a dead process does not block resume. The index is published atomically to `<index dir>/manifest.json`. Each bucket's chunk shards are deleted as soon as that bucket is merged, so peak disk stays close to the staging size until publishing. Build the full index on a disk with room for that peak, then copy the finished index directory to the live server.

Set `D1_PLAYED_WITH_INDEX_ROOT=<index dir>` on the API and worker. Without it, D1 reads scan the original band files. Games missing from the index also fall back to the original scan.

## Background worker

`workers/played-with-summary.worker.ts` builds D1 summaries for `seeds.json` and optional `d1-seeds.json` in `PLAYED_WITH_SUMMARY_DIR` when D1 roots are configured. Set `D1_PLAYED_WITH_WORKER=0` to disable this. It can also run alone:

```bash
node dist/workers/d1-played-with.worker.js [--once]
```

When new roots are configured, the worker extends an existing published index in a hidden process. Cold lookups use the index directly and do not depend on the worker.

## Names

D1 partner names come from `PLAYED_WITH_NAME_TABLE`, then from D1 overrides and D1 archive reports for the same D1 instance. D2 reports are never used for D1 partners.

## Local API against roots

1. Set env on the API process (placeholders — use your local archive paths):

   ```
   D1_PLAYED_WITH_ROOTS=<root1>;<root2>;…;<rootN>
   D1_PLAYED_WITH_ROOT=<root1>
   ```

   Optionally set `D1_INDEX_ROOTS` the same way so D1 lookup also uses the archive.

2. Start the API locally.

3. Probe: `GET /played-with/capabilities`

4. `POST /played-with/stats` with body:

   ```json
   { "membershipIds": ["<d1-membership-id>"], "game": "D1", "limit": 50, "membershipTypes": { "<d1-membership-id>": 2 } }
   ```

   Poll while `pending: true`. Inspect `partners`, `totalPartners`, `truncated`, `d1CoverageCaveat`, and timing.

Smoke with a single root: set only one path in `D1_PLAYED_WITH_ROOTS`.

## Measured timing

| Scenario | Measured? | Notes |
| --- | --- | --- |
| Synthetic fixture roots (unit tests) | Yes | Cache hit = 0 rebuilds across limits; disk persist survives new store instance; probe = 0 archive calls |
| Real billion 1–5 cold/warm (reviewer) | Reviewer-measured on API host | Cold single ~7–32 s; warm 5–11 ms; probe 3–32 ms — not re-measured on this agent |
| Real 3-account concurrent | Reviewer | Serialized runners; pending UI must stay honest |

## Synthetic fixture (unit tests)

```bash
cd api-server
node scripts/generate-d1-pw-fixture-roots.mjs [outDir] [rootCount]
```

Tests under `src/__tests__/d1-played-with-*.test.ts` build their own temp layout and must not depend on live billion disks.

## Adding billion 6 / 7 later

Append another root to `D1_PLAYED_WITH_ROOTS` (semicolon-separated). Run `write-d1-coverage.mjs` on the new root. No code change. Cap, band plan, and coverage note derive from root count / `coverage.json`.

## Enable on the API (operator only)

Configure the desired billion roots in `D1_PLAYED_WITH_ROOTS` (e.g. `<root1>;<root2>;…;<rootN>`) on the API server process environment, then restart the API. The feature is controlled strictly by API config rather than a site deploy.

## What this does **not** cover

- Games after the archive end date are not in Played With (no per-game Bungie PGCR crawl).
- Social spaces (Tower, Vestian Outpost, …) never count as activities or partners; their time still belongs under orbit/social totals elsewhere.
- membership_id `0` rows never appear as partners.
- D1 and D2 partners are never merged (same membership ID in both games keeps separate bags).
- Live enablement is controlled by configuring `D1_PLAYED_WITH_ROOTS` on the API server environment.
