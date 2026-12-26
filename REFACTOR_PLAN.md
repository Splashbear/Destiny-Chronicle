# Player-search `@ts-nocheck` refactor plan

0 files under `src/app/components/player-search` currently start with `// @ts-nocheck`.

The `@ts-nocheck` refactor is complete. 0 files left.

Type-error counts were measured with `npx tsc -p tsconfig.app.json --noEmit` after removing `@ts-nocheck` from that file only. Every error landed in the file being measured.

Order: host adapters first, then state files, then the rest from fewest to most type errors.

## Host adapters

- [x] `player-search-host-adapters.ts` — 113 type errors; typed with host return types; 0 `any` added
- [x] `player-search-host-adapters-mixin.ts` — 6 type errors; typed with host return types; 0 `any` added
- [x] `player-search-activity-history-host.ts` — 0 type errors before; 0 after removing `@ts-nocheck`

## State files

- [x] `player-search-state.ts` — 18 type errors; imported the missing state types and declared the visibility hook; 0 `any` added

## Rest, fewest to most type errors

- [x] `player-search-activities-view.ts` — 0 type errors before; 0 after removing `@ts-nocheck`
- [x] `player-search-keyboard.ts` — 0 type errors before; 0 after removing `@ts-nocheck`
- [x] `player-search-session-reset.ts` — 0 type errors before; 0 after removing `@ts-nocheck`
- [x] `player-search-regression.ts` — 5 type errors; typed the probe meta, selected-player callbacks, and the accuracy prepare return; 0 `any` added
- [x] `player-search-activities-mixin.ts` — 17 type errors; declared the component services and later-mixin methods the activities helpers call; 0 `any` added
- [x] `player-search-breakdown-mixin.ts` — 19 type errors; declared the component services and later-mixin methods the breakdown helpers call; 0 `any` added
- [x] `player-search-load-mixin.ts` — 61 type errors; declared the component services and UI-mixin methods the load helpers call; 0 `any` added
- [x] `player-search-firsts-methods.ts` — 128 type errors; typed the firsts helper host and removed the existing `any` parameters; 0 `any` added
- [x] `player-search-ui-mixin.ts` — 95 type errors; typed the UI mixin, declared the component services it calls, and removed the existing `any` parameters; 0 `any` added
- [x] `player-search-firsts-mixin.ts` — 98 type errors; typed the firsts wrappers and removed the existing `any` parameters; 0 `any` added

## Intentional leftovers

- No player-search file still starts with `// @ts-nocheck`.
- `player-search.component.ts` still has a comment that mentions `@ts-nocheck` while explaining why a typed member stays on the component. That comment is not a directive.
- Other player-search files that were typed earlier still contain existing `any` annotations that were outside this last file. They were not part of the UI mixin error list.
