# Destiny Chronicle - Cursor <-> Bot STATUS

> **Grokbot / handoff read this section first.**
> Bot owns `~/agent-tools/cursor-handoff/BOT_DECISIONS.md` (Cursor does not overwrite it).

## Progress (2026-12-11) — PR #184 fix round 2 (review only)

### Website / API
- **Open:** [PR #184](https://github.com/Splashbear/Destiny-Chronicle/pull/184) — branch `feat/d1-played-with-and-tower-fix` (push fixes to same branch; do not merge/deploy).
- **Lockfile (CI):** `package-lock.json` was regenerated with npm 11 and dropped nested `chokidar@5` / `readdirp@5` that npm 10 / `npm ci` on Node 20 still needs. Restored from master, then added only `@angular/platform-browser-dynamic@^19.2.25` with `npx npm@10 install --package-lock-only`. Verified: clean-dir `npx npm@10 ci --ignore-scripts` (exit 0) + `npx tsc -p tsconfig.app.json --noEmit` (exit 0).
- **Blocking fixes in this round:**
  1. D1 PW cache keyed by `D1|<mid>|<rootsFp>` only (not limit); build at ceiling 5000; slice per request; disk persist `summaries/acct/D1-<mid>.json.gz` under `PLAYED_WITH_SUMMARY_DIR`.
  2. Honest `totalPartners` / `truncated` via SQL `count(*) OVER()` (+ multi-account distinct merge).
  3. Waiter refcount: disconnect never discards finished work; queued + zero waiters dropped; polling does not abort.
  4. Lookup vs PW: isolated Played With activity DuckDB + short activity-list cache; Serialization/Parameter Not Resolved retryable; lookup `readError` → 503 (never silent empty 200).
- **Should-fix:** `api-server/scripts/write-d1-coverage.mjs`; Tower lookup-path test; deleted grep-only PW import test; mobile wrap/`min-h-[44px]`; docs + STATUS.
- **Not measured here (reviewer already measured on API host):** real cold 7–32 s single, warm 5–11 ms, probe 3–32 ms. Do not claim those as agent numbers. Synthetic: limit-agnostic cache, disk restart, truncated fixtures. Cold-build band JOIN optimization not measured without the real archive.
- **Do not** append billion 5 to live `D1_PLAYED_WITH_ROOTS` from this PR.

### Suites run
- api-server jest: **326 passed** (46 suites)
- npm 10 `ci --ignore-scripts` in clean temp copy: **pass**
- `npx tsc -p tsconfig.app.json --noEmit`: **pass**
- `ng build --configuration=development`: **pass**
- `ng lint`: no lint target configured
- Karma **PR184-related** (`played-with*`, `activity-history-filters`, `fireteam-stats*`, `played-with-accounts*`): **41 SUCCESS**
- Karma **near-full** (excluded 4 pre-existing Node `fs`/`path` specs that fail webpack load): **813 SUCCESS, 17 FAILED** — failures are pre-existing (BungieApiService cache, TyraNarrator panel, etc.), not introduced by this round. Cannot-run without exclude: `mobile-chip-tap-hit-guard.spec.ts`, `decrypt-overlay-click-guard.spec.ts`, `tyra-dossier-notes.spec.ts`, `time-story-tab.component.spec.ts` (Node `fs`/`path` in browser bundle; present on master).

### Self-check
- [x] DB-first D1 PW; cached once per account (not per limit); disk persist; de-duped; probe reads no archive
- [x] Disconnect never discards finished work; waiter refcount; no write after headersSent
- [x] No getter side-effect probe; account list still cached
- [x] Loading resolves: success / pending / error / not-available / timeout; D1 errors are errors; lookup read failure ≠ empty success
- [x] D1/D2 never merged (isolation spec + no rememberPartners for D1)
- [x] Mobile: select + retry min-h 44px; overflow-x-hidden / break-words / max-w-full
- [x] No machine paths / personal IDs in diff
- [x] Analytics: feature view only
- [x] Gated on roots — merge does not enable live
- [x] Suites as listed above (full Karma has pre-existing failures / unloadable fs specs)
