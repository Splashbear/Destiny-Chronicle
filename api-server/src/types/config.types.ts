/**
 * API server configuration from environment variables.
 */
export interface ApiConfig {
  port: number;
  
  // Archive paths (configurable via env vars)
  leanActivitiesPath: string;
  membershipPath: string;
  watermarkPath: string;
  playerActivitiesLitePath: string;
  
  // Multi-tier archive paths
  midLightExtractDir: string;
  compactIndexRoot: string;
  /** Brief 5 Option A: gap-fill ready/ root (20-col lean). Empty = disabled. */
  gapIndexRoot: string;
  /** W11: membership_id-sorted gap root; preferred per-bucket when complete. */
  gapIndexSortedRoot: string;
  /**
   * Extra gap roots (`;`-separated GAP_INDEX_EXTRA_ROOTS), same layout as gapIndexRoot
   * (mid_bucket=N/instances.parquet + _COMPLETE.json). Rows are unioned with gapIndexRoot rows
   * (e.g. the 10-16B detail rebuild while gapIndexRoot holds ids below 10B).
   */
  gapIndexExtraRoots: string[];
  /** When true, merge GAP_INDEX_ROOT lean rows with compact/lite results. */
  enableGapLean: boolean;
  /**
   * Staging only. Slim copies have instances.parquet and no _COMPLETE.json.
   * When true, an existing parquet is readable without the marker.
   */
  gapRelaxComplete: boolean;
  
  // Destiny 1 index paths (off by default; behavior unchanged when unset)
  /** D1 activity index root: act/mid_bucket=N/instances.parquet (first of d1IndexRoots). */
  d1IndexRoot: string;
  /** D1 played-with root: pw/iid_band=N/pw.parquet (first of d1PlayedWithRoots). */
  d1PlayedWithRoot: string;
  /**
   * D1 activity index roots (billion 1, billion 2, …). From D1_INDEX_ROOTS (`;`-separated)
   * or a single D1_INDEX_ROOT when ROOTS is unset.
   */
  d1IndexRoots: string[];
  /** D1 played-with roots from D1_PLAYED_WITH_ROOTS or D1_PLAYED_WITH_ROOT. */
  d1PlayedWithRoots: string[];
  
  // Bungie API
  bungieApiKey: string;
  bungieApiRoot: string;
  
  // Fix-on-view for flagged PGCRs
  flagLookupRoot: string;
  pgcrOverrideStoreRoot: string;
  fixOnViewEnabled: boolean;
  fixOnViewWaitMs: number;
  flagFilter: 'all' | 'sharp';
  
  // Server options
  enableCors: boolean;
  /** Comma-separated allowlist when CORS is on. Empty = reflect request Origin if present, else *. */
  corsOrigin: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

/**
 * Environment variable keys.
 */
export const ENV_KEYS = {
  PORT: 'PGCR_API_PORT',
  LEAN_ACTIVITIES_PATH: 'PGCR_LEAN_ACTIVITIES_PATH',
  MEMBERSHIP_PATH: 'PGCR_MEMBERSHIP_PATH',
  WATERMARK_PATH: 'PGCR_WATERMARK_PATH',
  PLAYER_ACTIVITIES_LITE_PATH: 'PLAYER_ACTIVITIES_LITE_PATH',
  MID_LIGHT_EXTRACT_DIR: 'MID_LIGHT_EXTRACT_DIR',
  COMPACT_INDEX_ROOT: 'COMPACT_INDEX_ROOT',
  GAP_INDEX_ROOT: 'GAP_INDEX_ROOT',
  GAP_INDEX_SORTED_ROOT: 'GAP_INDEX_SORTED_ROOT',
  GAP_INDEX_EXTRA_ROOTS: 'GAP_INDEX_EXTRA_ROOTS',
  ENABLE_GAP_LEAN: 'ENABLE_GAP_LEAN',
  GAP_RELAX_COMPLETE: 'GAP_RELAX_COMPLETE',
  D1_INDEX_ROOT: 'D1_INDEX_ROOT',
  D1_INDEX_ROOTS: 'D1_INDEX_ROOTS',
  D1_PLAYED_WITH_ROOT: 'D1_PLAYED_WITH_ROOT',
  D1_PLAYED_WITH_ROOTS: 'D1_PLAYED_WITH_ROOTS',
  /** When 'false', D1 single-game archive lookup misses (site/API fall back to Bungie). Default on. */
  ENABLE_D1_INSTANCE_ARCHIVE: 'ENABLE_D1_INSTANCE_ARCHIVE',
  /** Hard timeout (ms) for archive instance PGCR lookup; miss on timeout. Default 1800 (below site 2.5s). */
  PGCR_INSTANCE_LOOKUP_TIMEOUT_MS: 'PGCR_INSTANCE_LOOKUP_TIMEOUT_MS',
  /**
   * File that caches each D2 root's probed instance-id range between restarts (validated against the
   * root's file sizes/mtimes). Default: a file in the OS temp directory. `off` disables persistence.
   */
  PGCR_ROOT_RANGE_CACHE: 'PGCR_ROOT_RANGE_CACHE',
  /** Distinct memberships above this → immediate D1 archive miss (large social/patrol). Default 48. */
  PGCR_D1_INSTANCE_MAX_ROSTER: 'PGCR_D1_INSTANCE_MAX_ROSTER',
  BUNGIE_API_KEY: 'BUNGIE_API_KEY',
  BUNGIE_API_ROOT: 'BUNGIE_API_ROOT',
  FLAG_LOOKUP_ROOT: 'FLAG_LOOKUP_ROOT',
  PGCR_OVERRIDE_STORE_ROOT: 'PGCR_OVERRIDE_STORE_ROOT',
  FIX_ON_VIEW_ENABLED: 'FIX_ON_VIEW_ENABLED',
  FIX_ON_VIEW_WAIT_MS: 'FIX_ON_VIEW_WAIT_MS',
  FLAG_FILTER: 'FLAG_FILTER',
  ENABLE_CORS: 'PGCR_ENABLE_CORS',
  CORS_ORIGIN: 'PGCR_CORS_ORIGIN',
  LOG_LEVEL: 'PGCR_LOG_LEVEL',
} as const;
