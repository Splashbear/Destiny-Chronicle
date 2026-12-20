/**
 * Instance-id range routing for D2 archive roots.
 *
 * A single-game PGCR lookup used to open every configured root (each is a 256-file
 * `mid_bucket=*` glob, partitioned by membership, not by instance id) one after another, so a hit in
 * a late root could run out of the lookup budget before it was reached. Each root's
 * [min, max] instance_id is read once from parquet footers (see ArchiveService); this module decides
 * which roots can contain an id and in what order to try them.
 *
 * Safety rules (a wrong prune is a false "not archived", so when unsure we still look):
 * - A root with no known range ("unknown") is always a candidate.
 * - A root is skipped only when its range is known and the id is outside it.
 * - The root(s) with the highest known max are the "growth edge": new data lands there, so an id
 *   above their max is still tried (after the roots that contain it), in case the range is stale.
 */

export interface RootIdRange {
  min: bigint;
  max: bigint;
}

/** Parse an instance id string; null for anything that is not a plain non-negative integer. */
export function parseInstanceId(instanceId: string): bigint | null {
  const trimmed = String(instanceId ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  try {
    return BigInt(trimmed);
  } catch {
    return null;
  }
}

/**
 * Roots to query for `instanceId`, best first:
 *   1. roots whose known range contains the id (narrowest span first - the most specific root),
 *   2. roots with no known range (configured order),
 *   3. growth-edge roots whose known max is just below the id (possible stale range).
 * Roots whose known range excludes the id are dropped.
 */
export function orderRootsForInstance(
  roots: readonly string[],
  ranges: ReadonlyMap<string, RootIdRange>,
  instanceId: bigint
): string[] {
  const unique = [...new Set(roots.filter(Boolean))];
  let topMax: bigint | null = null;
  for (const root of unique) {
    const range = ranges.get(root);
    if (range && (topMax === null || range.max > topMax)) topMax = range.max;
  }

  const containing: Array<{ root: string; span: bigint; index: number }> = [];
  const unknown: string[] = [];
  const growthEdge: string[] = [];
  unique.forEach((root, index) => {
    const range = ranges.get(root);
    if (!range) {
      unknown.push(root);
    } else if (instanceId >= range.min && instanceId <= range.max) {
      containing.push({ root, span: range.max - range.min, index });
    } else if (instanceId > range.max && range.max === topMax) {
      growthEdge.push(root);
    }
  });
  containing.sort((a, b) => (a.span < b.span ? -1 : a.span > b.span ? 1 : a.index - b.index));
  return [...containing.map((c) => c.root), ...unknown, ...growthEdge];
}
