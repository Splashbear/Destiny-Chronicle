# Destiny Chronicle - Cursor <-> Bot STATUS

> **Grokbot / handoff read this section first.**
> Bot owns `~/agent-tools/cursor-handoff/BOT_DECISIONS.md` (Cursor does not overwrite it).

## Progress (2026-12-16) — timeInActivitiesLoaded after IDB write (review only, no merge)

### Website (branch `fix/time-in-activities-loaded-after-idb-write`, [PR #194](https://github.com/Splashbear/Destiny-Chronicle/pull/194))
- **#193 flake (partial after strict loaded wait):** `d2-psn-splashbear` acts **17697→17526** / time **18147287→17875316**; `d2-xbox-splashbear` **1749→1743** / **1745898→1738519**; aggregate **28932→28755** / **30438071→30158721**.
- Root cause: `timeInActivitiesLoaded` flipped true on any IDB rows while chunked `addActivities` / account sync still running (and `loadAccountRows` could overwrite the in-memory cache with a mid-write IDB snapshot).
- Fix: `ActivityDbService` write-depth around chunked put/add; readers `whenActivityWritesIdle` before cache/IDB read; calculator `loaded` only when rows + `isAccountActivitySyncComplete` + writes idle; UI `statsPending` / `—` while sync or writes in flight.
- Follow-up: status `error` is **not** sync-complete — `timeInActivitiesLoaded=false` and Account Summary shows **Incomplete — retry** (error styling).
- Unit: flag stays false until write promise resolves; error → loaded false + incomplete.
- Five cold-IDB gated accuracy captures back-to-back: all **MATCH** baseline (`28932` / `30438071`), no retries.
- Cold 6-account loadMs (same machine, cold IDB, 2 runs each): **master** 295313 / 299224; **this branch** 297138 / 295272 (~same).
- Gated accuracy once after incomplete follow-up: **MATCH**.
- **Do not merge** until Travis reviews.

## Progress (2026-12-16) — Step 2 Fix 5 GA page_location path only (review only, no merge)

### Website (branch `fix/ga-page-location-path`, [PR #193](https://github.com/Splashbear/Destiny-Chronicle/pull/193))
- **Sole `gtag('config')`:** `src/index.html` only (`send_page_view: false`). `SiteAnalyticsService` no longer calls `config` / injects gtag.js (previously both could run in production).
- SPA: on Router `NavigationEnd`, `gtag('set', {page_location,page_path,page_title})` then `event('page_view', …)`.
- page fields = matched Angular **route template** (e.g. `/date/:date/players/:membershipId`); unmatched → `/other`. `page_title` = fixed label per route — **never** `document.title`.
- Outbound collect scrub: `assets/ga-page-scrub.js` rewrites `dl`/`dp`/`dt` on google-analytics collect (covers Enhanced Measurement history PVs until admin toggle is off).
- **GA admin:** still turn OFF Enhanced measurement → “Page changes based on browser history events” (raw URL client-side; scrubber is belt-and-suspenders).
- Verify (`e2e/ga-page-location-verify.spec.ts`): 6-account lookup + 3+ in-app navigations; **9 collect hits**, no `dl`/`dp`/`dt` with 10+ digit runs or splashbear/puddlecubs.
- Splashbear gated accuracy: first probe flaked (partial IDB on d2-psn/d2-xbox); **re-run MATCH** (no diffs).
- **Do not merge** until Travis reviews.

## Progress (2026-12-16) — Step 2 Fix 4 D1 medals current characters only (merged #192)

### Website (branch `fix/d1-medals-current-chars`, [PR #192](https://github.com/Splashbear/Destiny-Chronicle/pull/192))
- D1 medal collector no longer reads `mergedDeletedCharacters`; counts **current characters only** (`deleted !== true`), max-within-char then sum-across-chars (`collectD1MedalCounts`).
- Pre-change deleted-character medal contribution (Bungie Stats/Account, same filter as `totalEarned`): **d1-xbox-splashbear 425** (3 deleted chars), **d1-psn-splashbear 0**, **d1-psn-puddlecubs 70**.
- Splashbear snapshot: only those two `d1MedalCount` drops (15100→14675, 8723→8653); D2 and every other gated field unchanged on clean re-run.
- Flaky first probe (pre-wait): **d2-psn-splashbear** `timeInActivitiesSeconds` **18122678** (baseline 18147287); aggregate **30413462** (baseline 30438071).
- Accuracy probe now waits until every account’s `timeInActivitiesLoaded === true` (recompute via `calculateAccountStats`, 180s loud timeout) before capture; snapshot flag is strict `=== true`.
- Triple gated capture (back-to-back): run-1/2/3 **MATCH** each other and committed baseline (`30438071` aggregate; d2-psn `18147287`).
- Unit: one current + one deleted character → only current medals count.
- **Merged** into master.

## Progress (2026-12-15) — Step 2 Fix 3 membershipId+game IDB reads (merged #191)

### Website (branch `fix/idb-membership-game`, [PR #191](https://github.com/Splashbear/Destiny-Chronicle/pull/191))
- Every activities / firsts / Played With / heatmap IDB read is keyed by **membershipId + game** (D1/D2 share IDs on PSN/Xbox).
- Cache key `membershipId|game`; `readAccountRows(mid, game)` is the shared path.
- Expected Splashbear snapshot diff: **NONE**.
- **Merged** into master.

## Progress (2026-12-15) — Step 2 Fix 2 Time in activities from IDB (merged #190)

### Website (branch `fix/time-in-activities-idb`, [PR #190](https://github.com/Splashbear/Destiny-Chronicle/pull/190))
- Account Summary **Time in activities** = IndexedDB durations per `membershipId`+game (dedupe instanceId, exclude social, **current characters only**). Never Bungie profile minutes under that label.
- Empty history → **not loaded** (aggregate + per-account chips); Bungie total stays its own labeled number. **at least** from Fix 1 when any uint16-capped row is included.
- Soft warn (no throw) if activity time > Bungie + 1h; hard gate stays in accuracy e2e / unit tests.
- Splashbear: aggregate `30,438,071`; `timeInActivitiesAtLeast` true (d2-psn only). Character filter: **no time change** on any of the 6 accounts. Counts/medals/seals/PW/journal unchanged.
- **Do not merge** until Travis reviews.

## Progress (2026-12-15) — Step 2 Fix 1 duration cap (merged #189)

### Website (branch `fix/duration-cap`, [PR #189](https://github.com/Splashbear/Destiny-Chronicle/pull/189))
- Shared `ACTIVITY_DURATION_CAP_SECONDS` (32767) in duration helpers; Tyra reuses it.
- Sums expose `capped`; Account Summary **Time in activities** shows **“at least”** when the activity-duration total includes a capped row.
- Accuracy snapshot gates `aggregate.timeInActivitiesAtLeast`. Splashbear gated diff vs baseline A: MATCH.
- Parity: `e2e/baselines/duration-parity.json` — legacy vs delegated duration over all IDB rows for the 6 accounts (expect 0 diffs + per-account capped counts).
- **Not in this PR (follow-up):** Time Story, exports, and breakdown time do **not** yet show “at least”.
- Cold accuracy load ~3 → ~19 min: local setup (ng serve + cold `/dc-archive` + journal/PW probes), not a real product regression.
- **Merged** into master; Fix 2 is next.

## Progress (2026-12-15) — PR #188 Step 0 accuracy safety net (merged)

### Website / test setup
- **Merged:** [PR #188](https://github.com/Splashbear/Destiny-Chronicle/pull/188) — SAFE_ACCURACY Step 0 baseline + util CI + Played With proxy/gap audit/`knownWrong`/NY timezone pin.
- Handoff: `agent-tools/cursor-handoff/STEP0_ACCURACY_SAFETY_STATUS.md`
- Baseline A ~28,932 activities (`America/New_York`).

## Progress (2026-12-07) — Anniversary "cleared alone" + chip DOM stability (review only)

### Website
- **Chip taps (follow-up to #179):** #179 did not fix the Activities tab on a real iPhone; its `overflow-x` / sticky root-cause claim below was not proven. Likely cause: Today-card year chips come from a getter that rebuilds objects every change detection, and the `*ngFor` had no `trackBy`, so the buttons were recreated between touchstart and touchend (iOS Safari then drops the `click`). Fix: stable `trackBy` keys for the year chips and the mobile account chips (`todayYearChipTrackKey`, `mobileAccountChipTrackKey`). Confirmed working on a phone against a LAN dev server by Splashbear.
- **Anniversary "you cleared X alone" was wrong for first clears:** the Guardian Firsts dedupe copies `isSolo` from a LATER solo clear onto the earliest clear record (Firsts tab "has been soloed" tag). The On This Day card then read that merged flag against the first-clear date. Data source: per-clear flags from each clear's own PGCR roster (`soloFromPgcr`). Fix: new `firstClearWasSolo` / `firstClearWasSoloFlawless` stamped before any merge; the anniversary card and its fireteam line use those. Firsts tab behavior is unchanged.
- **Fireteam toggle placement:** on phones the Activities toolbar (Fireteam / Collapse / view) was ordered after every year (`order: 20` in `mobile-layout.scss`) and was easy to miss. It now leads the list (`order: 0`). Fireteam stays off by default; names come from PGCR rosters only when it is on.
- **Do not merge / deploy** until Splashbear reviews.

## Progress (2026-12-06) — Mobile account/year chip taps (#179, superseded above)

### Website
- **Merged:** PR #179 — `overflow-x: clip` on the shell, `touch-action`/z-index on chip rows, day-swipe `elementFromPoint` ignore, embers `pointer-events: none`, `data-tyra-year` wired. Its stated root cause (`overflow-x: hidden` breaking the sticky bar) was not confirmed and did not resolve the Activities tab on iPhone; see the 2026-12-07 entry.

## Progress (2026-12-06) — Tyra notes / Hard labels / Year in Review page (review only)

### Website
- **Open:** [PR #176](https://github.com/Splashbear/Destiny-Chronicle/pull/176) — (A) pure tab notes that keep Titles line 59 across CD / while Time Story pending, (B) Hard/Master/Prestige firsts display names on On This Day + share, (C) Year in Review dossier page with year picker (no hardcoded 2025) and panel teaser.
- **Follow-up on #176:** Year in Review added to the mobile bottom-bar More menu (with Accomplishments / Heatmap / Played With), More `aria-selected` includes `yearInReview`, `onMobileMoreTab('yearInReview')` opens the tab.
- **Do not merge / deploy** until Splashbear reviews.

## Progress (2026-12-06) — Activities Fireteam display / post-watermark fill (review only)

### Website
- **Open:** [PR #178](https://github.com/Splashbear/Destiny-Chronicle/pull/178) — wrap Activities fireteam names like Firsts raid cards (`Fireteam: …`), fill unknown/post-watermark D2 PvE+PvP from client PGCR cache/live (expanded years, concurrency 3, cache `D2|instanceId`). No api-server change.
- **Follow-up on #178:** stop live PGCR retries after any session attempt (including unknown); cancel live queue on date change / while lookup loading (once per episode; clear toolbar loading; invalidate in-flight date load); live-queue **ceiling** 24; kick via ngDoCheck fingerprint / explicit expand triggers (not template CD).
- **Do not merge / deploy** until Splashbear reviews.

## Progress (2026-12-06) — Activities Fireteam toggle (review only)

### Website / API
- **Open:** [PR #177](https://github.com/Splashbear/Destiny-Chronicle/pull/177) — optional Fireteam switch on Activities / On This Day (`dc-activities-fireteam`), `POST /played-with/rosters` (PvE from `AccountSummary.g`, PvP/Gambit from archive `fireteam_id`).
- **Follow-up:** Gambit routing uses shared `{33,63,75,76}` (Nightfall 47 stays PvE); rosters path is heavy-limiter + ~20s deadline/abort with partial unknown; client skips collect/sync when toggle off and shows a loading cue.
- **Do not merge / deploy** until Splashbear reviews.

## Progress (2026-12-06) — Tyra P1 fix-ups on PR #174 (review only)

### Website
- **Open:** [PR #174](https://github.com/Splashbear/Destiny-Chronicle/pull/174) — Phase P1 insights + fix-ups (wire P1 lean sources through `insightSourcesFor`, D1 firsts-gap game label, tap focus helper + Today tappable, gate `titlesLean` while titles load, heatmap year-mode per-game columns).
- **Do not merge / deploy** until Splashbear reviews.
- Part B (Load Selected preselect + decrypt overlay clicks) is a separate PR from `master`.

## Progress (2026-12-06) — Load Selected + decrypt overlay (review only)

### Website
- **Open:** PR for Load Selected preselect (every playable favorite keyed by game+platform+mid, merge favorites into picker) + decrypt overlay pointer-events / unzip fail-safe so PGCR clicks are not swallowed.
- Related Tyra P1 fix-ups remain on [PR #174](https://github.com/Splashbear/Destiny-Chronicle/pull/174).
- **Do not merge / deploy** until Splashbear reviews.

## Progress (2026-10-26) - username search (Bot options 1 + 2 scaffold)

### Website / API (dev)
- **Option 1 in-dev:** favorites + last Played With partners + selected accounts when Bungie empty. Min 3 / max 10. LinkedProfiles verify; unverified = no auto-load.
- **Option 2 scaffolded (flag OFF):** `enableArchiveNameSearch: false`. Server `GET /players/search-by-name` when `PLAYED_WITH_NAME_SEARCH_ROOT` set; build script `api-server/scripts/build-username-search-index.mjs`; client hydrates after option 1. Label: Found in archive, name as of <day>.
- Key files: `local-account-search.ts`, `username-search.service.ts` (+ jest), `username-search.routes.ts`, `pgcr-api.searchPlayersByName`.

### Gate before full ChronicleServer name-index build (Bot)
1. Sample build from `PLAYED_WITH_NAME_TABLE`; measure size + lookup latency.
2. 20 mids Bungie cannot find; index hits >= 18; LinkedProfiles confirms every hit.
3. Report ETA/storage to Splashbear; no full build / no prod flag without explicit yes.
4. Skip option 3 (summary reverse-scan).
## Ask Bot (2026-10-26) � archive indexed username search (post-Hollz333)

### Context (website search � local, not shipped)
- **Hollz333:** Bungie GlobalName / D2 `SearchDestinyPlayer` empty (no Bungie Name / private net profile); D1 PSN still finds the mid; Played With already knew them (~745 with Splashbear). Live LinkedProfiles on that mid still returns D2.
- **Shipped-in-dev mitigations (not necessarily on `master` yet):** (1) D2 prefix empty ? `SearchDestinyPlayer` fallback; (2) D1 hit + D2 empty ? hydrate D2 via `LinkedProfiles`; (3) `crossSaveOverride` on all D2 search mappings. Unit tests on helpers in `src/app/utils/destiny-membership.ts`.
- That covers �D1 still indexes the gamertag.� It does **not** cover D2-only / no D1 hit / Bungie name search dead forever.

### Idea � search our indexed usernames
- Today `PLAYED_WITH_NAME_TABLE` (and Played With summaries) are **mid ? historical name** only. No **name ? mid** API; player search never queries the archive by display name.
- **Proposal:** when Bungie D2/D1 (+ LinkedProfiles hydrate) still return nothing, call a new archive endpoint e.g. `GET /players/search-by-name?q=�` backed by a **derived** name index (latest name per mid, prefix-bucketed parquet from the existing name table / legacy PW `display_name` ETL � not a cold full scan of `PLAYED_WITH_NAME_TABLE` on every query).
- Client maps hits ? picker rows labeled archive-sourced (names can be stale), then resolves platform via LinkedProfiles before load � same accuracy rule as other mids.
- Coverage = guardians who appear in PGCR/name-table history only; not a substitute for exact `Name#1234`.

### Options for Bot to weigh
1. **Client-only half-step (S):** match query against favorites + in-memory Played With partners already loaded � helps Splashbear?Hollz after PW tab; no ETL/API.
2. **Real fix (M):** ETL `names_latest` + `names_by_prefix/` + `GET /players/search-by-name` on api-server / public archive; hook `addPlayer` after empty Bungie. Ops cost to build/refresh parquet on ChronicleServer.
3. **Weaker alt:** reverse-scan built `summaries/acct/*.json.gz` partner names � smaller corpus, no new parquet, incomplete.

### Ask
- Worth scheduling (2) as a W-item / archive API feature, or prefer (1) only for now?
- Any ops/size caveats on prefix-bucketing the name table at current scale?
- Please record decision in `BOT_DECISIONS.md` when you weigh in.

## Ship note (2026-10-24) � Discord bot: /help + Firsts = site Firsts (deploy)

### Discord bot (ChronicleServer)
- **Merged to `main`:** [PR #10](https://github.com/Splashbear/destiny-chronicle-discord-bot/pull/10) `/help`; [PR #11](https://github.com/Splashbear/destiny-chronicle-discord-bot/pull/11) Firsts match site tab (First Ever, story, raids, dungeons, Pantheon, Rite) + anniversaries.
- **Ops (Bot):** on ChronicleServer, in the discord-bot repo: `git pull`, `npm install` if needed, `npm run build`, restart the single `node dist/index.js` supervisor (do not run two copies). Guild slash commands re-register on ready (`/help` + updated `/first` `/firsts` descriptions).
## Ship note (2026-10-23) � W64 D1 billion 2 merged

### API / ChronicleServer
- **Shipped:** [PR #87](https://github.com/Splashbear/Destiny-Chronicle/pull/87) � multi-root D1 billions 1�2 on `master`.
- Env: `D1_INDEX_ROOTS` / `D1_PLAYED_WITH_ROOTS` (`;`-separated), fall back to single-root vars.
- **Ops (Bot / ChronicleServer):** set both ROOTS to `d1_final;d1_b2` in `home-pc.env`, pull/build api-server, restart API. Example lines in `api-server/scripts/home-pc.env.example`.

## Ship note (2026-10-20 ~21:20 ET) � Accomplishments medals organize live

### Website
- **Shipped:** [PR #66](https://github.com/Splashbear/Destiny-Chronicle/pull/66) � D2 medals from MEDALS_LIST records (Crucible/Gambit/Vanguard + subtype tabs with earned/total); D1 Record Books pages collapsible + 2-col; D1 medals flat 2-col; snapshot Excel/Text; lean snapshot in `.chronicle.zip`.
- Live via GitHub Pages. Bot restart not required.

## Ship note (2026-10-20 ~13:15 ET) � W63 Accomplishments complete

### Website
- **Shipped:** [PR #65](https://github.com/Splashbear/Destiny-Chronicle/pull/65) � D1 Record Books, D1 medals, Save snapshot (lean IDs/counts) + `data/accomplishments-snapshot.json` in `.chronicle.zip`.
- Prior same day: #64 Seal Triumphs, #63 Badges/Emblems, #62 Medals, #61 spec.
- W63 build order done (Medals ? Badges ? Emblems ? Seal Triumphs ? D1 ? snapshot). Snapshot compare is later/not now.
- Live via GitHub Pages. Bot restart not required.

## Ship note (2026-10-20 ~13:00 ET) � W63 D1 + snapshot

### Website
- **Seal Triumphs shipped:** [PR #64](https://github.com/Splashbear/Destiny-Chronicle/pull/64) merged.
- **Building:** D1 Record Books + D1 medals + Save snapshot (lean IDs/counts) + include in `.chronicle.zip`. Completes W63 spec build order.

## Ship note (2026-10-20 ~12:50 ET) � W63 Seal Triumphs

### Website
- **Building:** Seal Triumphs on Accomplishments � completed seals only (same Redeemed check as Titles & Seals); list child triumphs. Incomplete seals stay on Titles. Not merged until user says yes.

## Ship note (2026-10-20 ~12:45 ET) � W63 Badges/Emblems shipped

### Website
- **Shipped:** [PR #63](https://github.com/Splashbear/Destiny-Chronicle/pull/63) merged � Accomplishments Badges + Emblems (Collections GetProfile 100/200/800, lazy DestinyCollectibleDefinition). Lean rows / owned-only emblem grid.
- Live via GitHub Pages on merge to `master`. Next: Seal Triumphs ? D1 Record Books ? snapshot.
- Bot restart not required.

## Ship note (2026-10-20 ~12:30 ET) � W63 build

### Website
- **W63 docs merged:** PR #61 ? `docs/specs/ACCOMPLISHMENTS_SPEC.md` on master.
- **Building:** [PR #62](https://github.com/Splashbear/Destiny-Chronicle/pull/62) at `87489b5` � Accomplishments tab, D2 Medals first. Lean paginated rows (no Braytech-style cards). Not merged until user says yes.

## Ship note (2026-10-20 ~12:20 ET) � W63

### Website
- **W63 docs:** [PR #61](https://github.com/Splashbear/Destiny-Chronicle/pull/61) merged � `docs/specs/ACCOMPLISHMENTS_SPEC.md`.

## Ship note (2026-10-20 ~11:42 ET)

### Website
- **Shipped:** PR #60 � restore `#share=` daily links + HTML archive Firsts after-release/fireteam columns.
- Prior ship (same day): PR #59 Firsts fireteam wrap + release elapsed across sections.

## Ship note (2026-10-20 ~11:28 ET)

### Website
- **Shipped:** PR #59 � Guardian Firsts fireteam names (wrap) + elapsed from release?first clear.
- Covers Raid/Dungeon, Story, Pantheon, Rite of the Nine, First Ever (when data exists).
- Story PGCR enrichment for fireteam; release dates include expansions/seasons/Pantheon/Rite/Desert Perpetual (Epic Sept 27).
- Live via GitHub Pages on merge to `master`. Bot restart not required.

## Current state (2026-10-08 ~00:10 ET)

### Website
- **Shipped on `master`:** see latest merge (W26 favorites/First Ever fix shipping). Live site stays on **Bungie** for now � no archive cutover / no `ENABLE_GAP_LEAN` on `:3001`.
- D1: keep live Bungie until raw D1 PGCRs exist (D1 DECISION Oct 2).
- **Played With UI:** prod `enablePlayedWith: true` (PR feat/pw-go-live-enable). Dev still false until you opt in. Tab routed when flag is on; cold accounts show building/queued state.

### W26 headline (6-account favorites + First Ever)
- **Root cause (accounts):** `0a69190` load-token guards + mid-sync `loadAllFilteredActivities` bumping `currentLoadToken` cancelled queued favorites after the first 1�2 finished.
- **Root cause (First Ever empty while story firsts show):** cold-start (`b754b2f`) removed D1 force-backfill and left First Ever on a separate IDB scan; story milestones still populate from `getFirstCompletions`.
- **Fix:** derive First Ever from already-loaded Guardian Firsts (prefer A Guardian Rises / Homecoming), with IDB scan as fallback only. Also: load-token / game-scoped character keys from prior W26 ship.
- **Deploy:** user approved ship to live GitHub Pages.

### Gap-fill (Brief 5) - COMPLETE + light validate PASSED
- Extract + finish **DONE:** **256/256** ready, pieces empty. Live compact on D: **untouched**.
- Light validate **`passed: true`** ? 25,458,831,283 rows.

### Launch order / work items
1. ~~**W11?W17**~~ mostly **DONE** (see headlines below)
2. ~~**W12** partial delta fill~~ **DONE** in client (`archiveBungieDeltaFill`, default OFF) ? lean `partial` uses newest-first stop at archive max iid when flag ON
3. **W18** Played With raw extract � **STOPPED** (Oct 3). Replaced by W22, then deferred to W1 by W23. Feature stays off.
4. **W19** ship prep without Played With ? **DONE** (docs/scripts; no `:3001` deploy)
5. **W20** hardware note ? **DONE** (in launch_prep REPORT)
6. **W21** slim rebuild � buckets **COMPLETE**; range coverage **partial** (see W21 headline). Not fully verified until Splashbear/Kaiser spot checks.
7. **W1 PARKED** ? 16B?17B dump incoming
8. No merge / no `:3001` gap without Splashear yes

### W18 headline (Played With raw extract)
- **STOPPED** Oct 3 when W22 replaced the raw re-scan. W23 (Oct 5) then deferred the long-term Played With build to W1. `enablePlayedWith` stays false.
- Do not treat `played_with_index` as a live job.

### W19 / W20 headline (home PC ship prep)
- Report: `~/agent-tools/pgcr-proof/launch_prep/REPORT.md`
- Scripts: `api-server/scripts/home-pc.env.example`, `start-api-home.cmd`, `register-home-api-task.ps1`, `smoke-home-api.mjs`
- CORS: `PGCR_CORS_ORIGIN` allowlist support added (empty = `*` as before)
- Storage plans: **(a) 1 TB** slim+compact only; **(b) 2 TB** + Played With. Hardware-agnostic env roots.
- Scratch: 45 files already archived under `~/agent-tools/pgcr-proof/repo-scratch-archive/2026-10-03-w17/`

### W15 / W16 / W17 (prior)
- W15 size study: `~/agent-tools/pgcr-proof/size_reduction/REPORT.md` (~340 GiB slim)
- W16 plan: `~/agent-tools/pgcr-proof/played_with/REPORT.md`
- W17 on-demand timing: `~/agent-tools/pgcr-proof/played_with/ON_DEMAND_TIMING.md` (200 games ~10?16 min; full veteran hours ? prefer prebuilt)

### Option A dual-root API
- **Branch:** `cursor/brief5-option-a-gap-dual-root`
- Staging `:3002` gap lean on; live `:3001` unchanged

### Do not
- Touch live `:3001` / enable `ENABLE_GAP_LEAN` there without yes
- Rewrite compact or ready in place
- Overwrite `BOT_DECISIONS.md`
- Start W21 slim rebuild without user go
- Wire Played With into API/site before validation

### W21 headline (slim serve copy � variant E)
- Build **COMPLETE** `E_typed_light_sorted` ? `<data-drive>\DestinyChronicleDB\ready_slim_E` (finished 2026-10-08 00:07 ET)
- **256/256** buckets, validate ok/fail **256/0**, **25,458,831,283** rows, **342.69 GiB**, ~14.45 B/row
- Range **11.79M..10B is partial**: **77,660** missing instance IDs in **2,313** runs. Same hole set as the 2026-10-02 source scan (row total matches; slim was not DISTINCT-scanned again). The 40 largest runs cover 75,387 of those IDs; the other 2,273 runs are single IDs. Sampled holes are absent in raw and Bungie 404 (never existed or purged).
- List: `%USERPROFILE%\agent-tools\pgcr-proof\size_reduction\W21_COVERAGE.md`
- Splashbear/Kaiser spot checks against the slim files are still open. Source `ready/` untouched. Not wired to `:3001`.

### W25 headline (D1 PGCR backup)
- **DONE** 2026-10-06. Out: `<data-drive>\DestinyChronicleDB\d1_pgcr_raw`
- **8,344 / 8,344** files, validate `passed: true`, missing 0, parse fails 0, ~12.7 MiB
- Source list: `<data-drive>\DestinyChronicleDB\lean\cl_patch_d1_activity_history_w25.parquet`
- Log: `%USERPROFILE%\agent-tools\pgcr-proof\d1_backup\w25_pgcr_backup.log`
- This is the dumped-account D1 PGCR backup only. Live site D1 still comes from Bungie (D1 DECISION Oct 2).

