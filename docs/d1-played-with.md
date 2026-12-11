# Destiny 1 Played With (archive roots)

Config-only feature. Merging the site/API PR does **not** turn D1 Played With on live. The UI appears only when the API reports `available: true` (at least one root in `D1_PLAYED_WITH_ROOTS`).

## Root layout

Each billion root looks like:

```
<root>/
  coverage.json          # optional { "maxPeriod": "2016-05-14T…" }
  pw/
    iid_band=0/
      pw.parquet
    iid_band=1000/
      pw.parquet
    …
```

`pw.parquet` columns: `instance_id`, `membership_id`, `membership_type`, `period`, `activity_hash`, `mode`, `iid_band`.

Band size is 1,000,000 instance IDs. Boundary bands (1000, 2000, …) can appear in neighbouring roots.

## Local API against roots

1. Set env on the API process (placeholders — use your local archive paths):

   ```
   D1_PLAYED_WITH_ROOTS=<root1>;<root2>;…;<rootN>
   D1_PLAYED_WITH_ROOT=<root1>
   ```

   Optionally set `D1_INDEX_ROOTS` the same way so D1 lookup also uses the archive.

2. Start the API locally.

3. `POST /played-with/stats` with body:

   ```json
   { "membershipIds": ["<d1-membership-id>"], "game": "D1", "limit": 50 }
   ```

4. Inspect `available`, `partners`, `d1CoverageCaveat`, and response timing.

Smoke with a single root: set only one path in `D1_PLAYED_WITH_ROOTS`.

## Synthetic fixture (unit tests)

Generate a tiny multi-root tree (no real archive data):

```bash
cd api-server
node scripts/generate-d1-pw-fixture-roots.mjs [outDir] [rootCount]
```

Default writes under a temp folder with 5 roots. Tests under `src/__tests__/d1-played-with-roots.test.ts` build their own temp layout and must not depend on live billion disks.

## Adding billion 6 / 7 later

Append another root to `D1_PLAYED_WITH_ROOTS` (semicolon-separated). No code change. Cap, band plan, and coverage note derive from root count / optional `coverage.json`.

## What this does **not** cover

- Games after the archive end date are not in Played With (no per-game Bungie PGCR crawl).
- Social spaces (Tower, Vestian Outpost, …) never count as activities or partners; their time still belongs under orbit/social totals elsewhere.
- membership_id `0` rows never appear as partners.
- D1 and D2 partners are never merged.
- Live enablement requires appending the next billion root on the API server env — not shipping this PR.
