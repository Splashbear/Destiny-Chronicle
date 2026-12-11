# Destiny 1 Played With (archive roots)

Config-only feature. Merging the site/API PR does **not** turn D1 Played With on live. The UI appears only when `GET /played-with/capabilities` reports `d1.available: true` (at least one root in `D1_PLAYED_WITH_ROOTS`).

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

Write `coverage.json` next to each root (or the latest root) so the coverage note can name the archive end. Without it the note says **end date unknown** for root counts that have no fallback table entry.

## Cheap capability probe

`GET /played-with/capabilities` → `{ d1: { available, coverageNote } }`.

No archive or parquet reads. The site calls this once per session (not per D1 account selection). Transient failures are retried later; they do not stick as `available: false`.

`POST /played-with/stats` with `{ "game": "D1", "probe": true }` is the same cheap path for older clients.

## Cache and pending behaviour

- Per-account results are cached in memory keyed by `D1|<membershipId>|<rootsFingerprint>|<limit>` with a multi-hour TTL.
- Identical in-flight requests join one job (no duplicate DuckDB work).
- Cold builds are queued (at most 1–2 runners). The first HTTP call waits briefly, then returns `pending: true` (202) so the client polls — same protocol as Destiny 2 summaries.
- Client disconnect / timeout aborts the job; the handler never writes after `headersSent`.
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
| Synthetic fixture roots (unit tests) | Yes | Job store cache hit = 0 rebuilds; probe = 0 archive calls |
| Real billion 1–5 cold Xbox (~5k games) | Not on this agent machine | Previously ~33–48 s blocking; after this change expect pending + warm cache &lt; ~3 s on the API host — re-measure there |
| Real 3-account concurrent | Not measured here | Queue caps runners; avoid 120 s timeouts |

## Synthetic fixture (unit tests)

```bash
cd api-server
node scripts/generate-d1-pw-fixture-roots.mjs [outDir] [rootCount]
```

Tests under `src/__tests__/d1-played-with-*.test.ts` build their own temp layout and must not depend on live billion disks.

## Adding billion 6 / 7 later

Append another root to `D1_PLAYED_WITH_ROOTS` (semicolon-separated). No code change. Cap, band plan, and coverage note derive from root count / `coverage.json`.

## Enable on the live API (operator only)

Append the billion 5 root to `D1_PLAYED_WITH_ROOTS` on the API server process environment, then restart the API. Do **not** enable from a site deploy alone.

## What this does **not** cover

- Games after the archive end date are not in Played With (no per-game Bungie PGCR crawl).
- Social spaces (Tower, Vestian Outpost, …) never count as activities or partners; their time still belongs under orbit/social totals elsewhere.
- membership_id `0` rows never appear as partners.
- D1 and D2 partners are never merged (same membership ID in both games keeps separate bags).
- Live enablement requires appending the next billion root on the API server env — not shipping this PR.
