/** Scroll-depth buckets fired once each per tab per page view (Phase 7). */
export type ScrollDepthBucket = 25 | 50 | 75 | 100;

export type ViewportClass = 'phone' | 'tablet';

const DEPTH_BUCKETS: readonly ScrollDepthBucket[] = [25, 50, 75, 100];

/**
 * Percent of document scrolled into view: (scrollTop + viewportHeight) / scrollHeight.
 * Clamped to 0–100. Short pages (scrollHeight <= viewportHeight) read as 100.
 */
export function scrollPercent(
  scrollTop: number,
  viewportHeight: number,
  scrollHeight: number
): number {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(viewportHeight) || !Number.isFinite(scrollHeight)) {
    return 0;
  }
  if (scrollHeight <= 0) return 0;
  if (scrollHeight <= viewportHeight) return 100;
  const raw = ((scrollTop + viewportHeight) / scrollHeight) * 100;
  if (raw <= 0) return 0;
  if (raw >= 100) return 100;
  return raw;
}

/**
 * Depth buckets newly crossed by `percent`, in ascending order.
 * Already-fired buckets are skipped; never skips ahead (e.g. 50 without 25).
 */
export function nextScrollDepthBuckets(
  percent: number,
  alreadyFired: ReadonlySet<ScrollDepthBucket> | Iterable<ScrollDepthBucket>
): ScrollDepthBucket[] {
  const fired = alreadyFired instanceof Set ? alreadyFired : new Set(alreadyFired);
  const out: ScrollDepthBucket[] = [];
  if (!Number.isFinite(percent) || percent < 25) return out;
  for (const bucket of DEPTH_BUCKETS) {
    if (percent < bucket) break;
    if (fired.has(bucket)) continue;
    out.push(bucket);
  }
  return out;
}

/**
 * Coarse viewport band for analytics. Returns null at desktop (≥1025px)
 * so the beacon does not attach or emit.
 */
export function viewportClass(width: number): ViewportClass | null {
  if (!Number.isFinite(width) || width < 0) return null;
  if (width >= 1025) return null;
  if (width <= 767) return 'phone';
  return 'tablet';
}
