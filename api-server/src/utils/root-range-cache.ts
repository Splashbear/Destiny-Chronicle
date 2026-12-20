/**
 * Small on-disk cache of each root's probed instance-id [min, max], so routing is active within
 * moments of a restart instead of after a minutes-long footer probe.
 *
 * An entry is only ever used when its fingerprint (see root-fingerprint.ts) still equals the root's
 * current one, so a changed root can never be routed with stale numbers. Every failure here
 * (missing/corrupt/unwritable file) degrades to "probe again": it can cost time, never correctness.
 */
import * as fs from 'fs/promises';
import * as path from 'path';

export interface RootRangeCacheEntry {
  fingerprint: string;
  min: string;
  max: string;
}

const CACHE_VERSION = 1;
const DIGITS = /^\d+$/;

function validEntry(value: unknown): value is RootRangeCacheEntry {
  const e = value as Partial<RootRangeCacheEntry> | null;
  return (
    !!e &&
    typeof e.fingerprint === 'string' &&
    e.fingerprint.length > 0 &&
    typeof e.min === 'string' &&
    typeof e.max === 'string' &&
    DIGITS.test(e.min) &&
    DIGITS.test(e.max) &&
    BigInt(e.min) <= BigInt(e.max)
  );
}

/** Read the cache; an empty path (disabled), missing file or bad content yields an empty map. */
export async function loadRootRangeCache(file: string): Promise<Map<string, RootRangeCacheEntry>> {
  const out = new Map<string, RootRangeCacheEntry>();
  if (!file) return out;
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    if (parsed?.version !== CACHE_VERSION || typeof parsed.roots !== 'object' || !parsed.roots) return out;
    for (const [root, entry] of Object.entries(parsed.roots)) {
      if (validEntry(entry)) out.set(root, entry);
    }
  } catch {
    /* missing or corrupt: start empty */
  }
  return out;
}

/**
 * Merge `updates` (and drop `removals`) into the cache file and replace it atomically.
 * Returns false (never throws) when it cannot be written.
 */
export async function saveRootRangeCache(
  file: string,
  updates: ReadonlyMap<string, RootRangeCacheEntry>,
  removals: Iterable<string> = []
): Promise<boolean> {
  if (!file) return false;
  try {
    const merged = await loadRootRangeCache(file);
    for (const root of removals) merged.delete(root);
    for (const [root, entry] of updates) merged.set(root, entry);
    const body = JSON.stringify({ version: CACHE_VERSION, roots: Object.fromEntries(merged) });
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, body, 'utf8');
    await fs.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}
