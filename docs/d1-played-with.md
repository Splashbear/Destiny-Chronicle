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

- Per-account results are computed once at a fixed ceiling (default 5000 partners) and cached keyed by `D1|<membershipId>|<rootsFingerprint>` — **not** by request `limit`. Different limits only slice the cached bag.
- Results also persist under `PLAYED_WITH_SUMMARY_DIR/summaries/acct/D1-<membershipId>.json.gz` (game-qualified) so an API restart does not force every visitor through a cold rebuild. Invalidated when the roots fingerprint changes.
- Identical in-flight requests join one job (no duplicate DuckDB work). Client disconnect only releases a waiter; a finished result is always cached. A queued job with zero waiters is dropped before it starts.
- Cold builds are queued (at most 1–2 runners). The first HTTP call waits briefly, then returns `pending: true` (202) so the client polls — same protocol as Destiny 2 summaries. The site shows queue position / building progress (not a silent spinner).
- `totalPartners` is the true distinct count from the partner CTE (or merged distinct across accounts); `truncated = totalPartners > returned.length`.
- Activity loads for Played With use a dedicated DuckDB connection (and reuse a short-lived lookup activity cache when present) so they do not share the lookup interrupt/reset path.
- Changing `D1_PLAYED_WITH_ROOTS` changes the fingerprint and invalidates the cache.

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
   { "membershipIds": ["<d1-membership-id>"], "game": "D1", "limit": 50 }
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
