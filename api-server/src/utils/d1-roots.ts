import * as fs from 'fs';
import * as path from 'path';
import { logger } from './logger';

/** Max D1 instance id served from archive when billions 1–4 are configured. */
export const D1_MAX_INSTANCE_ID_B4 = 4_000_000_000;
/** Max D1 instance id served from archive when billions 1–3 are configured. */
export const D1_MAX_INSTANCE_ID_B3 = 3_000_000_000;
/** Max D1 instance id served from archive when billions 1–2 are configured. */
export const D1_MAX_INSTANCE_ID_B2 = 2_000_000_000;
/** Legacy single-root cap (billion 1). */
export const D1_MAX_INSTANCE_ID_B1 = 1_000_000_000;
/** One D1 "billion" root covers this many instance ids (root i → ((i)*B, (i+1)*B]). */
export const D1_BILLION = 1_000_000_000;
/** D1 played-with band size: pw/iid_band=N with N = floor(instance_id / BAND). */
export const D1_PW_BAND_SIZE = 1_000_000;

/**
 * Parse `;`-separated multi-root env, falling back to a single-root var.
 * Empty entries are dropped; order is preserved; duplicates removed.
 */
export function parseRootList(multi?: string | null, single?: string | null): string[] {
  const raw = String(multi || '').trim() || String(single || '').trim();
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(';')) {
    const p = part.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** Keep roots that exist on disk; log and skip the rest. */
export function filterExistingRoots(roots: string[], label: string): string[] {
  const ok: string[] = [];
  for (const root of roots) {
    try {
      if (fs.existsSync(root)) ok.push(root);
      else logger.warn(`${label} missing, skipping`, { root });
    } catch {
      logger.warn(`${label} inaccessible, skipping`, { root });
    }
  }
  return ok;
}

/**
 * Fallback end labels by configured root count when a root has no
 * `coverage.json` / max-period metadata. Prefer `d1CoverageEndFromRoots`.
 * Extensible for 6–7 without per-billion constants in callers.
 */
/**
 * Fallback end labels by root count when roots have no coverage.json.
 * Prefer `d1CoverageEndFromRoots`. Unknown → "end date unknown" (never invent dates).
 */
const D1_COVERAGE_END_BY_ROOTS: Record<number, string> = {
  1: 'Dec 9 2014',
  2: '~Mar 2015',
  3: '~Jul 2015',
  4: '~Oct 2015',
  5: '~May 14 2016',
  // Billion 6 archive max(period) is 2016-12-18. No billion 7 root is published, so 7 stays unknown.
  6: '~Dec 18 2016',
};

/**
 * Coverage note from how many roots were configured (env list length),
 * not how many currently exist on disk. Never implies complete D1 coverage.
 * Newer D1 games come from Bungie. The archive note still names the configured roots.
 */
export function d1CoverageCaveat(
  configuredRootCount: number,
  endOverride?: string | null
): string {
  const n = Math.max(0, Math.floor(Number(configuredRootCount) || 0));
  if (n <= 0) {
    return 'D1 coverage: no played-with roots configured. D1 Played With is not available.';
  }
  const end =
    (endOverride && String(endOverride).trim()) ||
    D1_COVERAGE_END_BY_ROOTS[n] ||
    'end date unknown';
  if (n === 1) {
    return `Destiny 1: archive games through ${end}. Newer D1 games come from Bungie.`;
  }
  return `Destiny 1: archive games through ${end}. Newer D1 games come from Bungie.`;
}

/**
 * Read optional per-root coverage end (ISO date or label) from
 * `<root>/coverage.json` `{ "maxPeriod": "2016-05-14T..." }` when present.
 * Returns the latest maxPeriod date (YYYY-MM-DD) across roots, or null.
 */
export function d1CoverageEndFromRoots(roots: string[]): string | null {
  let best: string | null = null;
  for (const root of roots || []) {
    try {
      const p = path.join(root, 'coverage.json');
      if (!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8')) as {
        maxPeriod?: string;
        end?: string;
      };
      const raw = String(j.maxPeriod || j.end || '').trim();
      if (!raw) continue;
      const day = raw.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (!best || day > best) best = day;
    } catch {
      /* ignore bad metadata */
    }
  }
  if (!best) return null;
  // Friendly label: 2016-05-14 → ~May 14 2016
  const [y, m, d] = best.split('-').map(Number);
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const mon = months[(m || 1) - 1] || String(m);
  return `~${mon} ${d} ${y}`;
}

/** Inclusive archive cap: configuredRootCount * D1_BILLION (1 root → 1B, 4 roots → 4B). */
export function d1MaxInstanceId(configuredRootCount: number): number {
  const n = Math.max(0, Math.floor(Number(configuredRootCount) || 0));
  return n * D1_BILLION;
}

/**
 * Which configured D1 root indexes (0-based, same order as D1_INDEX_ROOTS) can
 * contain this instance id. Derived from root count × D1_BILLION — not a hardcoded
 * path list. Exact billion boundaries may exist in adjacent roots (shared bands).
 */
export function d1RootIndexesForInstanceId(
  instanceId: string | number,
  configuredRootCount: number
): number[] {
  const id = typeof instanceId === 'number' ? instanceId : Number(instanceId);
  if (!Number.isFinite(id) || id < 1 || configuredRootCount < 1) return [];
  const maxId = d1MaxInstanceId(configuredRootCount);
  if (id > maxId) return [];

  const primary = Math.min(configuredRootCount - 1, Math.floor((id - 1) / D1_BILLION));
  const out = new Set<number>([primary]);
  // Shared boundary bands (e.g. iid 1e9 in billion-1 and band 1000 in billion-2).
  if (id % D1_BILLION === 0 && primary + 1 < configuredRootCount) {
    out.add(primary + 1);
  }
  return [...out].sort((a, b) => a - b);
}

/** Played-with iid_band for a D1 instance id. */
export function d1PlayedWithBand(instanceId: string | number): number {
  const id = typeof instanceId === 'number' ? instanceId : Number(instanceId);
  if (!Number.isFinite(id) || id < 0) return 0;
  return Math.floor(id / D1_PW_BAND_SIZE);
}

export function activityDedupeKey(a: {
  game?: string;
  instance_id?: string;
  membership_id?: string;
  character_id?: string;
}): string {
  return `${a.game || 'D1'}|${a.instance_id}|${a.membership_id}|${a.character_id}`;
}
