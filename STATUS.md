# Destiny Chronicle - Cursor <-> Bot STATUS

> **Grokbot / handoff read this section first.**
> Bot owns `~/agent-tools/cursor-handoff/BOT_DECISIONS.md` (Cursor does not overwrite it).

## Progress (2026-12-10) — D1 Tower overcount + D1 Played With (ONE PR, review only)

### Website / API
- **Open:** [PR #184](https://github.com/Splashbear/Destiny-Chronicle/pull/184) — branch `feat/d1-played-with-and-tower-fix` @ `ce91434` from `0194cfe` (master).
- **Part A (live bug):** Shared D1 social hubs (`shared/d1-social-hubs.json` + API/site data modules + parity test). Added hashes **2244550959, 2151413729, 4060895971** (and brought site list to full parity). Exact name match for `Tower` / `Vestian Outpost` only. Mode 0 alone is not social. Dedupe prefers typed membership_type over 0. Social time still counts; games do not. Loader passes `referenceId` into `isSocialActivity`.
- **Part B (gated, not live):** `POST /played-with/stats` with `game: 'D1'` serves from `D1_PLAYED_WITH_ROOTS` (`available: false` when unset). Site D1 Played With section appears only after capability probe `available: true`. Coverage note from root count + optional `coverage.json` maxPeriod (5/6/7 extensible). Docs: `docs/d1-played-with.md`. Fixture generator: `api-server/scripts/generate-d1-pw-fixture-roots.mjs`.
- **Do not merge / deploy / change live `D1_PLAYED_WITH_ROOTS`.** To enable later: append billion 5 root to `D1_PLAYED_WITH_ROOTS` on the API server only.
- **Tests:** API jest `d1-|played-with|social-hub|dedupe` → 134 passed. `ng build` development OK. Local Karma blocked here by missing `@angular/platform-browser-dynamic` in this checkout’s node_modules (env), not by this PR. Real billion-root timing not measured on this machine (no archive disks) — see docs for the exact local POST.
- **Discord bot:** separate repo; may still have its own D1 social hash list — follow up there if bot game counts drift.
- **Does NOT cover:** Bungie per-game PGCR crawl for D1 partners; games after archive end; mid=`0` as partners; D1↔D2 merge.

### Requirement checklist (brief → evidence)
| Requirement | Where |
| --- | --- |
| Shared 8+ hashes + parity | `shared/d1-social-hubs.json`, `*-social-hubs-data.ts`, `d1-social-hubs-parity.test.ts` |
| Exact Tower / Vestian; mode 0 alone not social | `social-hubs.ts`, `activity-history-filters.ts` + specs |
| Social time ≠ activity count | `d1-tower-overcount.test.ts` |
| Type-0 dedupe | `dedupe-activities.ts` |
| D1 PW API gated | `played-with.routes.ts` `serveD1PlayedWith`, `d1PlayedWithAvailable` |
| Roots 5–7 config-only | `d1-roots.ts`, `d1-played-with-roots.test.ts` |
| mid 0 / social excluded in PW SQL | `HUB_CLAUSE` + `mid <> '0'` in `played-with.service.ts` |
| Site gated UI | `playedWithD1Accounts` probe; `game="D1"` section |
| Docs / enable steps | `docs/d1-played-with.md` |
| Lookup ≠ PW | `d1-played-with-roots.test.ts` + player-activities routes |

### Self-check
- [x] No new unbounded Bungie PW crawl (DB-first)
- [x] Stale client responses ignored (`reloadToken`)
- [x] Account list cached (no CD array thrash)
- [x] Loading resolves success / error / not-available
- [x] Mobile select `min-h-[44px]`
- [x] No machine paths / personal IDs in PR files
- [x] API tests green; site build green; Karma env gap noted
- [x] Analytics: feature view only (no membership IDs)

