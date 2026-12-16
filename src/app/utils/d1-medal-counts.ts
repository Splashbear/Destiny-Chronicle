import { isAggregateMedalStat } from './medal-mode-groups';

/**
 * Collect D1 medal counts from a Stats/Account (or character Stats) response.
 *
 * Current characters only: never reads `mergedDeletedCharacters`, and skips any
 * `characters[]` entry with `deleted: true`. Per character, take Math.max across
 * mode blocks; then sum across current characters (matches Bungie account merge
 * for the active roster).
 *
 * Fallback when no current character blocks exist: `mergedAllCharacters` only
 * (still never deleted).
 */
export function collectD1MedalCounts(response: unknown): Map<string, number> {
  const into = new Map<string, number>();
  const root = response as Record<string, unknown> | null | undefined;
  const responseObj = root?.['Response'] as Record<string, unknown> | undefined;
  const data = (root?.['data'] ??
    responseObj?.['data'] ??
    root?.['Response'] ??
    root) as Record<string, unknown> | null | undefined;
  if (!data || typeof data !== 'object') return into;

  const characters = data['characters'];
  if (characters && typeof characters === 'object') {
    const current = Object.values(characters as Record<string, unknown>).filter((ch) => {
      if (!ch || typeof ch !== 'object') return false;
      return !(ch as Record<string, unknown>)['deleted'];
    });
    if (current.length > 0) {
      for (const ch of current) {
        const one = new Map<string, number>();
        walkMedalStatsNode(ch, one);
        for (const [statId, value] of one) {
          into.set(statId, (into.get(statId) || 0) + value);
        }
      }
      return into;
    }
  }

  // No current character nodes — account merge without deleted.
  walkMedalStatsNode(data['mergedAllCharacters'], into);
  if (into.size > 0) return into;

  walkMedalStatsNode(data, into);
  for (const [k, v] of Object.entries(data)) {
    if (
      /^all/i.test(k) ||
      /pvp|pve|strike|raid|iron|trial|arena|rift|racing|supremacy|zone|patrol|story/i.test(k)
    ) {
      walkMedalStatsNode(v, into);
    }
  }
  return into;
}

function walkMedalStatsNode(node: unknown, into: Map<string, number>): void {
  if (!node || typeof node !== 'object') return;
  const n = node as Record<string, unknown>;
  absorbAllTime(n['allTime'], into);
  walkMedalStatsNode(n['merged'], into);
  const results = n['results'];
  if (results && typeof results === 'object') {
    for (const modeBlock of Object.values(results as Record<string, unknown>)) {
      const mb = modeBlock as Record<string, unknown> | null;
      absorbAllTime(mb?.['allTime'], into);
      walkMedalStatsNode(modeBlock, into);
    }
  }
  const characters = n['characters'];
  if (characters && typeof characters === 'object') {
    for (const ch of Object.values(characters as Record<string, unknown>)) {
      const c = ch as Record<string, unknown> | null;
      // Nested character lists (rare): still skip deleted.
      if (c?.['deleted']) continue;
      walkMedalStatsNode(ch, into);
      walkMedalStatsNode(c?.['merged'], into);
    }
  }
  // Account-root merge for current roster only — never mergedDeletedCharacters.
  if (n['mergedAllCharacters']) walkMedalStatsNode(n['mergedAllCharacters'], into);
}

function absorbAllTime(allTime: unknown, into: Map<string, number>): void {
  if (!allTime || typeof allTime !== 'object') return;
  for (const [statId, raw] of Object.entries(allTime as Record<string, unknown>)) {
    const value = Number(
      (raw as { basic?: { value?: number }; value?: number } | null)?.basic?.value ??
        (raw as { value?: number } | null)?.value ??
        0
    );
    if (!Number.isFinite(value) || value <= 0) continue;
    if (!/medal/i.test(statId)) continue;
    if (isAggregateMedalStat(statId)) continue;
    into.set(statId, Math.max(into.get(statId) || 0, value));
  }
}
