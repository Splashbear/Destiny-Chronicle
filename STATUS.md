# Destiny Chronicle - Cursor <-> Bot STATUS

> **Grokbot / handoff read this section first.**
> Bot owns `~/agent-tools/cursor-handoff/BOT_DECISIONS.md` (Cursor does not overwrite it).

## Progress (2026-12-11) — PR #184 fix round (review only)

### Website / API
- **Open:** [PR #184](https://github.com/Splashbear/Destiny-Chronicle/pull/184) — branch `feat/d1-played-with-and-tower-fix` (push fixes to same branch; do not merge/deploy).
- **Blocking fixes shipped in this round:**
  1. D1 Played With: in-memory TTL cache + in-flight de-dupe + 1–2 runner queue; cold returns `pending:true` (202) and client polls; abort on disconnect; no write after `headersSent`.
  2. Cheap probe: `GET /played-with/capabilities` (and `probe:true` on `/stats`) — no archive reads. Site probes once per session from selection/tab paths (not a getter).
  3. D1 network/timeout → `d1Error` + retry UI (never empty “no partners” success).
  4. D1 never calls `rememberPartners` (same membership ID cannot overwrite D2/Tyra bags).
  5. `@angular/platform-browser-dynamic@^19.2.25` added; Karma ran for changed specs (31 SUCCESS for played-with / accounts / filters / D1 isolation).
- **Should-fix:** exact social parity + every Tower/Vestian def hash in list; drop risky `name` fallback; coverage note without “Bungie live fallback”; unknown end for 6+; games count after dedupe; `totalPartners`+`truncated`; i18n keys; D2-only copy hidden when only D1 section shows; docs updated.
- **Not measured here:** real billion 1–5 cold/warm wall times on the API host (no archive disks on this agent). Synthetic: cache hit = 0 rebuilds; probe = 0 archive calls. Re-measure on the API host after deploy-to-spare-port.
- **Do not** append billion 5 to live `D1_PLAYED_WITH_ROOTS` from this PR.

### Self-check
- [x] DB-first D1 PW; cached + de-duped; probe reads no archive
- [x] Abort / no write after headersSent; client stale token ignore
- [x] No getter side-effect probe; account list still cached
- [x] Loading resolves: success / pending / error / not-available / timeout (specs)
- [x] D1/D2 never merged (isolation spec)
- [x] Mobile: select + retry + heading min-h 44px; coverage note wraps
- [x] No machine paths / personal IDs in diff
- [x] Analytics: feature view only
- [x] Gated on roots — merge does not enable live
- [x] Full API jest 313 passed; ng build OK; Karma changed-spec set 31 SUCCESS

