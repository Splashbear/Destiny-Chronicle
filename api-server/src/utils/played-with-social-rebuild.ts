/**
 * Helpers for the manual Played With summary rebuild after the D2 social-space rule change.
 * The API and worker never import this for request handling; the offline script does.
 */
import fs from 'fs';
import path from 'path';
import { isLegacySocialHubActivity, isSocialHubActivity, SocialHubLike } from './social-hubs';

export interface SocialRebuildState {
  version: 1;
  completed: string[];
  sampleMs: number[];
  updatedAt: string;
}

/** Counted under the #220 rule, excluded again now. Legacy and current rules both drop it. */
const TREASURE_HOARD_HASH = 2565561509;

export function socialRuleChanged(row: SocialHubLike): boolean {
  const hash = Number(row.activity_hash ?? row.activityHash ?? NaN);
  if (hash === TREASURE_HOARD_HASH) return true;
  // Played With summary rebuild is D2 only. Current rule is judged as D2; legacy stays merged.
  return isSocialHubActivity(row, 'D2') !== isLegacySocialHubActivity(row);
}

export function accountAffectedBySocialParity(rows: SocialHubLike[]): boolean {
  return rows.some((row) => socialRuleChanged(row));
}

/**
 * Stored summaries keep post-archive Bungie games that the archive activity list never returns.
 * Check those instance ids against the slim PGCR store.
 */
export function summaryAffectedByPostArchiveSocialParity(
  games: ReadonlyArray<readonly [string, ...unknown[]]> | null | undefined,
  lookup: (iid: string) => { m?: number | null; h?: number | null } | null
): boolean {
  if (!games) return false;
  for (const game of games) {
    const iid = String(game?.[0] ?? '');
    if (!iid) continue;
    const slim = lookup(iid);
    if (slim && socialRuleChanged({ mode: slim.m, activity_hash: slim.h })) return true;
  }
  return false;
}

export interface ForcedRebuildSummaryLike {
  g?: ReadonlyArray<readonly [string, ...unknown[]]>;
  bungieMissing?: readonly string[];
  coverage?: { bungie?: unknown } | null;
}

/**
 * A forced rebuild starts from archive games only. If Bungie fill is skipped or fails,
 * previously counted post-archive games disappear. `account_not_found` is left alone:
 * that membership has no D2 profile to fill from.
 */
export function forcedRebuildDroppedCountedGames(
  prev: ForcedRebuildSummaryLike | null | undefined,
  next: ForcedRebuildSummaryLike | null | undefined
): boolean {
  const status = String((next?.coverage as { bungie?: unknown } | null | undefined)?.bungie ?? '');
  if (status === 'ok' || status === 'account_not_found') return false;
  if (status === 'partial') {
    const counted = new Set((prev?.g || []).map((row) => String(row[0])));
    return (next?.bungieMissing || []).some((id) => counted.has(String(id)));
  }
  return true;
}

/** ETA for remaining accounts from a measured sample of full rebuilds. */
export function estimateRebuildEtaMs(sampleMs: readonly number[], remaining: number): number {
  if (!sampleMs.length || remaining <= 0) return 0;
  const avg = sampleMs.reduce((sum, ms) => sum + ms, 0) / sampleMs.length;
  return Math.round(avg * remaining);
}

export function formatEta(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const sec = Math.round(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function defaultRebuildState(): SocialRebuildState {
  return { version: 1, completed: [], sampleMs: [], updatedAt: new Date().toISOString() };
}

export function readRebuildState(file: string): SocialRebuildState {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as SocialRebuildState;
    if (raw?.version !== 1 || !Array.isArray(raw.completed)) return defaultRebuildState();
    return {
      version: 1,
      completed: raw.completed.map(String),
      sampleMs: Array.isArray(raw.sampleMs) ? raw.sampleMs.map(Number).filter((n) => Number.isFinite(n) && n >= 0) : [],
      updatedAt: String(raw.updatedAt || ''),
    };
  } catch {
    return defaultRebuildState();
  }
}

export function writeRebuildState(file: string, state: SocialRebuildState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const next = { ...state, updatedAt: new Date().toISOString() };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file);
}

export function listAccountSummaryIds(summaryDir: string): string[] {
  const acctDir = path.join(summaryDir, 'summaries', 'acct');
  let names: string[] = [];
  try {
    names = fs.readdirSync(acctDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json.gz'))
    .map((n) => n.slice(0, -'.json.gz'.length))
    .filter((id) => /^\d{1,20}$/.test(id))
    .sort();
}

export function chunkIds(ids: readonly string[], size: number): string[][] {
  const n = Math.max(1, Math.floor(size) || 1);
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += n) out.push(ids.slice(i, i + n));
  return out;
}
