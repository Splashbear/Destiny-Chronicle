# Refactor findings

## player-search-host-adapters.ts

- File: `src/app/components/player-search/player-search-host-adapters.ts`
- Line: 95
- What's wrong: `build_asFavoritesLoadHost` `clearAccountLoadingStatuses` only assigns `c.accountLoadingStatuses = []`. The date-select and clear-all adapters also call `c.accountLoadingStatus.clear()`. Favorites load calls this when `opts.clearStatuses` is set.
- Likely impact: the loading-status map can keep rows from the previous lookup after a favorites load, so later status reads (`accountLoadingStatus.get`) can see stale account phases.

## Karma specs that fail once `ng test` can run

These failed on the first full Karma run after the missing testing package was restored. They are recorded here and are not fixed in that restore.

- `src/app/services/bungie-api-player-records.spec.ts` — concurrent `getPlayerRecords` callers issued two records requests, and the session cache did not reuse the flushed body.
- `src/app/services/tyra-narrator-panel.spec.ts` — reopening a finished panel build leaves `storiesBuilding` true.
- `src/app/app.component.spec.ts` — should create the app fails because TestBed has no `HttpClient` provider.
- `src/app/app.component.spec.ts` — should have the `destiny-chronicle` title fails because TestBed has no `HttpClient` provider.
- `src/app/app.component.spec.ts` — should render title fails because TestBed has no `HttpClient` provider.
- `src/app/services/activities-fireteam.service.spec.ts` — restores on fails because Chrome rejects replacing `window.localStorage`.
- `src/app/services/activities-fireteam.service.spec.ts` — defaults off fails because Chrome rejects replacing `window.localStorage`.
- `src/app/services/activities-fireteam.service.spec.ts` — persists toggle fails because Chrome rejects replacing `window.localStorage`.
- `src/app/core/data/bungie-api.service.spec.ts` — should get activity history times out because the mocked HTTP request is never flushed.
- `src/app/core/data/bungie-api.service.spec.ts` — should search for a D1 player times out because the mocked HTTP request is never flushed.
- `src/app/core/data/bungie-api.service.spec.ts` — should get D1 manifest times out because the mocked HTTP request is never flushed.
- `src/app/core/data/bungie-api.service.spec.ts` — should get player profile times out because the mocked HTTP request is never flushed.
- `src/app/services/titles-tab-load.service.spec.ts` — `loadTitlesForPlayer` stores undefined instead of `[]` when the title load throws.

## Breakdown header before the first year view

- File: `src/app/features/breakdown/breakdown-tab.component.html`
- Line: 17
- Status: fixed. The text-view total stays "—" until the first `onUnifiedYearView`, including after account stats have settled and `activityBreakdownTotalTimeSeconds` is still 0.
- Check: `src/app/components/player-search/breakdown-late-rows.spec.ts` expects `activityBreakdownRows` to stay null until that first year view.
