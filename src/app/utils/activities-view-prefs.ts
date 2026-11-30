export type ActivitiesViewMode = 'cards' | 'chronological';
export type ActivitiesChronologicalSort = 'oldest' | 'newest';

export const ACTIVITY_COLLAPSE_GAMES_KEY = 'destiny-chronicle-collapsed-activity-games';
export const ACTIVITY_COLLAPSE_YEARS_KEY = 'destiny-chronicle-collapsed-activity-years';
/** Years the user explicitly expanded on phone/tablet (survives date changes). */
export const ACTIVITY_EXPANDED_YEARS_KEY = 'destiny-chronicle-expanded-activity-years';
export const ACTIVITIES_VIEW_MODE_KEY = 'destinyChronicle.activitiesViewMode';
export const ACTIVITIES_CHRON_SORT_KEY = 'destinyChronicle.activitiesChronSort';

export function loadCollapsedActivityGames(storage: Storage | undefined): Set<'D1' | 'D2'> {
  if (!storage) return new Set();
  try {
    const games = storage.getItem(ACTIVITY_COLLAPSE_GAMES_KEY);
    if (!games) return new Set();
    const parsed = JSON.parse(games) as ('D1' | 'D2')[];
    return new Set(parsed.filter(g => g === 'D1' || g === 'D2'));
  } catch {
    return new Set();
  }
}

export function loadCollapsedActivityYears(storage: Storage | undefined): Set<string> {
  if (!storage) return new Set();
  try {
    const years = storage.getItem(ACTIVITY_COLLAPSE_YEARS_KEY);
    if (!years) return new Set();
    return new Set(JSON.parse(years) as string[]);
  } catch {
    return new Set();
  }
}

/** True when the user (or a prior default collapse) has written the years key. */
export function hasStoredCollapsedActivityYears(storage: Storage | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(ACTIVITY_COLLAPSE_YEARS_KEY) != null;
  } catch {
    return false;
  }
}

export function loadExpandedActivityYears(storage: Storage | undefined): Set<string> {
  if (!storage) return new Set();
  try {
    const raw = storage.getItem(ACTIVITY_EXPANDED_YEARS_KEY);
    if (!raw) return new Set();
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

export function persistExpandedActivityYears(
  storage: Storage | undefined,
  years: Set<string>
): void {
  if (!storage) return;
  storage.setItem(ACTIVITY_EXPANDED_YEARS_KEY, JSON.stringify([...years]));
}

export function persistActivityCollapseState(
  storage: Storage | undefined,
  games: Set<'D1' | 'D2'>,
  years: Set<string>
): void {
  if (!storage) return;
  storage.setItem(ACTIVITY_COLLAPSE_GAMES_KEY, JSON.stringify([...games]));
  storage.setItem(ACTIVITY_COLLAPSE_YEARS_KEY, JSON.stringify([...years]));
}

/**
 * Mobile default: every known year key is collapsed unless the user explicitly expanded it.
 * Returns whether the collapsed set changed.
 */
export function syncMobileCollapsedYears(input: {
  yearKeys: string[];
  collapsed: Set<string>;
  userExpanded: Set<string>;
}): { collapsed: Set<string>; changed: boolean } {
  const next = new Set(input.collapsed);
  let changed = false;
  for (const key of input.yearKeys) {
    if (input.userExpanded.has(key)) {
      if (next.has(key)) {
        next.delete(key);
        changed = true;
      }
    } else if (!next.has(key)) {
      next.add(key);
      changed = true;
    }
  }
  return { collapsed: next, changed };
}

export function loadActivitiesViewPreferences(storage: Storage | undefined): {
  mode: ActivitiesViewMode;
  sort: ActivitiesChronologicalSort;
} {
  let mode: ActivitiesViewMode = 'cards';
  /** Match PlayerSearchComponent field default when storage is empty. */
  let sort: ActivitiesChronologicalSort = 'oldest';
  if (!storage) return { mode, sort };
  try {
    const m = storage.getItem(ACTIVITIES_VIEW_MODE_KEY);
    if (m === 'cards' || m === 'chronological') mode = m;
    const s = storage.getItem(ACTIVITIES_CHRON_SORT_KEY);
    if (s === 'oldest' || s === 'newest') sort = s;
  } catch {
    // ignore
  }
  return { mode, sort };
}

export function persistActivitiesViewPreferences(
  storage: Storage | undefined,
  mode: ActivitiesViewMode,
  sort: ActivitiesChronologicalSort
): void {
  if (!storage) return;
  storage.setItem(ACTIVITIES_VIEW_MODE_KEY, mode);
  storage.setItem(ACTIVITIES_CHRON_SORT_KEY, sort);
}
