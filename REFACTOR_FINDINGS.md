# Refactor findings

## player-search-host-adapters.ts

- File: `src/app/components/player-search/player-search-host-adapters.ts`
- Line: 95
- What's wrong: `build_asFavoritesLoadHost` `clearAccountLoadingStatuses` only assigns `c.accountLoadingStatuses = []`. The date-select and clear-all adapters also call `c.accountLoadingStatus.clear()`. Favorites load calls this when `opts.clearStatuses` is set.
- Likely impact: the loading-status map can keep rows from the previous lookup after a favorites load, so later status reads (`accountLoadingStatus.get`) can see stale account phases.
