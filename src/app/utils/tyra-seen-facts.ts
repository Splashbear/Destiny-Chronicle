/**
 * Persist Tyra insight fact ids so the same fact is not repeated in-session
 * or on the same calendar day. Never stores membership ids or names.
 */
const STORAGE_KEY = 'dc-tyra-seen-facts';

export interface TyraSeenFactsStore {
  /** YYYY-MM-DD (local calendar day when the fact was shown). */
  day: string;
  ids: string[];
}

function todayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function readRaw(): TyraSeenFactsStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TyraSeenFactsStore;
    if (!parsed || typeof parsed.day !== 'string' || !Array.isArray(parsed.ids)) return null;
    return { day: parsed.day, ids: parsed.ids.map(String) };
  } catch {
    return null;
  }
}

function writeRaw(store: TyraSeenFactsStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* quota / private mode */
  }
}

/** Fact ids already shown today (empty set when the stored day rolled over). */
export function loadTyraSeenFactIds(now = new Date()): Set<string> {
  const store = readRaw();
  const day = todayKey(now);
  if (!store || store.day !== day) return new Set();
  return new Set(store.ids);
}

/** Record fact ids as seen for today. */
export function rememberTyraSeenFactIds(ids: readonly string[], now = new Date()): void {
  if (!ids.length) return;
  const day = todayKey(now);
  const store = readRaw();
  const next = new Set<string>(store && store.day === day ? store.ids : []);
  for (const id of ids) {
    if (id) next.add(String(id));
  }
  writeRaw({ day, ids: [...next] });
}
