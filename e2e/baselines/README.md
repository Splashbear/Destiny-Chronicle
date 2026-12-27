# Baselines (regression + accuracy)

## Regression (CODE_CLEANUP_SPEC Step 1)

Committed snapshot for Splashbear#1078 Cross Save PSN (D2 `…2437`) + Puddlecubs PSN (D1 `…4164`).

- `splashbear-psn-puddlecubs-d1.json` — activity count, activity time (seconds), seal count, raid/dungeon firsts, Played With top 10

```bash
npm run e2e:regression
npm run e2e:regression:update
```

## Accuracy (SAFE_ACCURACY_FIXES Step 0)

Standard **6-account** Splashbear case (D2 Xbox/PSN/Steam, D1 Xbox/PSN Splashbear, D1 Puddlecubs PSN).

- `accuracy-splashbear-6.json` — per-account totals, type counts, firsts top 10, breakdown, D1 medals, journal counts for 5 fixed dates, tab non-empty flags, load time, and a SHA-256 hash of each account's counted instanceId list
- `ids/<account-key>.txt` — sorted counted instanceIds for that account, one id per line. When `totalActivities` differs, `npm run e2e:accuracy` prints the instanceIds added and removed for that account.

```bash
# Capture baseline A against production (commit the JSON)
BASE_URL=https://destinychronicle.com npm run e2e:accuracy:update

# Compare current app to committed baseline
npm run e2e:accuracy

# Diff two snapshot files
npm run accuracy:diff -- e2e/baselines/accuracy-splashbear-6.json path/to/other.json
```

Accounts are keyed by `game` + `membershipId` (+ `membershipType`), never by display name.

`activityCutoffUtc` in `accuracy-splashbear-6.json` is the UTC instant before which activities, activity time, and Played With are counted; move that timestamp forward on purpose, then recapture with `npm run e2e:accuracy:update`.
