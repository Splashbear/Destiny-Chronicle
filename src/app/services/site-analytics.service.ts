import { Injectable, Optional } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import {
  currentSanitizedGaPageFields,
  resolveGaPageFields,
  type GaPageFields,
} from '../utils/ga-page-location';

/** Coarse game label for account_lookup (never per-account identifiers). */
export type AnalyticsGame = 'D1' | 'D2' | 'mixed';

/** Where activity history came from for this lookup. */
export type AnalyticsSource = 'archive' | 'bungie' | 'mixed';

/** Named UI surfaces we count without attaching who viewed them. */
export type AnalyticsFeature =
  | 'heatmap'
  | 'breakdown'
  | 'titles'
  | 'seal_poster'
  | 'played_with'
  | 'activities'
  | 'firsts';

export type AccountLookupParams = {
  game: AnalyticsGame;
  platform: string;
  account_count: number;
  source: AnalyticsSource;
  load_ms_bucket: string | number;
};

/** Params that may never be sent to GA (exact key match, case-insensitive). */
export const FORBIDDEN_ANALYTICS_KEYS = [
  'membershipid',
  'membership_id',
  'membershipids',
  'membership_ids',
  'displayname',
  'display_name',
  'bungiename',
  'bungie_name',
  'bungie_global_display_name',
  'username',
  'name',
  'player',
  'playerid',
  'player_id',
  'characterid',
  'character_id',
  'accountid',
  'account_id',
  'mid',
  'id',
  'search',
  'query',
  'email'
] as const;

/** Only these keys are forwarded on custom events. */
export const ALLOWED_ANALYTICS_KEYS = [
  'game',
  'platform',
  'account_count',
  'source',
  'load_ms_bucket',
  'error_type',
  'feature',
  'scroll_depth',
  'viewport_class'
] as const;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/**
 * Privacy-preserving GA4 + Cloudflare analytics.
 *
 * Sole `gtag('config')` lives in `index.html` (send_page_view: false).
 * This service never calls `gtag('config')` — it only:
 * - sends manual `page_view` on Router NavigationEnd (after gtag('set', …))
 * - sends allowlisted custom events with the same route-template page fields
 *
 * See docs/analytics-setup.md and STATUS.md (enhanced-measurement history toggle).
 */
@Injectable({
  providedIn: 'root'
})
export class SiteAnalyticsService {
  private initialized = false;
  private spaWired = false;

  constructor(@Optional() private readonly router: Router | null = null) {
    this.init();
  }

  private init(): void {
    if (this.initialized) return;
    this.initialized = true;

    // Cloudflare only in production. GA bootstrap is index.html only.
    if (environment.production) {
      const config = (
        environment as { analytics?: { cloudflareToken?: string } }
      ).analytics;
      const cfToken = config?.cloudflareToken?.trim();
      if (cfToken) this.loadCloudflareAnalytics(cfToken);
    }

    this.wireSpaPageViews();
  }

  /**
   * Manual SPA page_views. Enhanced-measurement "browser history" PVs must stay
   * off in GA admin — they use the raw URL and bypass our templates.
   */
  private wireSpaPageViews(): void {
    if (this.spaWired) return;
    if (!this.router) return;
    this.spaWired = true;
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe(() => {
        this.sendPageView();
      });
  }

  /** gtag('set', page fields) then event page_view — never document.title / live IDs. */
  sendPageView(href?: string): void {
    const page = href
      ? resolveGaPageFields(href)
      : currentSanitizedGaPageFields();
    this.pushPageFields(page, true);
  }

  private pushPageFields(page: GaPageFields, sendPageView: boolean): void {
    try {
      if (typeof window === 'undefined' || typeof window.gtag !== 'function') return;
      window.gtag('set', {
        page_location: page.page_location,
        page_path: page.page_path,
        page_title: page.page_title,
      });
      if (sendPageView) {
        window.gtag('event', 'page_view', {
          page_location: page.page_location,
          page_path: page.page_path,
          page_title: page.page_title,
        });
      }
    } catch {
      // Never let analytics break the app
    }
  }

  private loadCloudflareAnalytics(token: string): void {
    const script = document.createElement('script');
    script.defer = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.setAttribute('data-cf-beacon', JSON.stringify({ token, spa: true }));
    document.head.appendChild(script);
  }

  /** Bucket raw milliseconds so GA never stores exact timings. */
  static bucketLoadMs(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return 'unknown';
    if (ms < 5000) return '0_5s';
    if (ms < 15000) return '5_15s';
    if (ms < 30000) return '15_30s';
    if (ms < 60000) return '30_60s';
    if (ms < 120000) return '60_120s';
    return '120s_plus';
  }

  /**
   * Strip forbidden keys and keep only the allowlist. Safe to call from tests.
   * Values are coerced to string | number | boolean; objects/arrays are dropped.
   */
  static sanitizeParams(
    params: Record<string, unknown> | null | undefined
  ): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    if (!params) return out;

    const allowed = new Set<string>(ALLOWED_ANALYTICS_KEYS);
    const forbidden = new Set<string>(FORBIDDEN_ANALYTICS_KEYS);

    for (const [rawKey, value] of Object.entries(params)) {
      const key = String(rawKey);
      const keyLower = key.toLowerCase();
      if (forbidden.has(keyLower)) continue;
      if (!allowed.has(keyLower) && !allowed.has(key)) continue;
      if (value == null) continue;
      const t = typeof value;
      if (t === 'string' || t === 'number' || t === 'boolean') {
        const canonical =
          (ALLOWED_ANALYTICS_KEYS as readonly string[]).find(
            (a) => a === key || a === keyLower
          ) ?? keyLower;
        out[canonical] = value as string | number | boolean;
      }
    }
    return out;
  }

  /**
   * Attach route-template page_location / page_path / page_title to every event.
   * Caller-supplied page_* values are ignored (always re-resolved from URL/route).
   */
  static withSanitizedPageFields(
    params?: Record<string, unknown> | null
  ): Record<string, string | number | boolean> {
    const page = currentSanitizedGaPageFields();
    const safe = SiteAnalyticsService.sanitizeParams(params);
    if (page.page_location) safe['page_location'] = page.page_location;
    if (page.page_path) safe['page_path'] = page.page_path;
    if (page.page_title) safe['page_title'] = page.page_title;
    return safe;
  }

  /** Fire a GA4 event via the existing gtag setup. No-op if gtag is absent. */
  event(name: string, params?: Record<string, unknown>): void {
    if (typeof name !== 'string' || !name.trim()) return;
    const safe = SiteAnalyticsService.withSanitizedPageFields(params);
    try {
      if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
        // Keep gtag's notion of "current page" aligned before custom events.
        window.gtag('set', {
          page_location: safe['page_location'],
          page_path: safe['page_path'],
          page_title: safe['page_title'],
        });
        window.gtag('event', name.trim(), safe);
      }
    } catch {
      // Never let analytics break the app
    }
  }

  trackAccountLookup(params: AccountLookupParams): void {
    this.event('account_lookup', {
      game: params.game,
      platform: params.platform,
      account_count: params.account_count,
      source: params.source,
      load_ms_bucket: params.load_ms_bucket
    });
  }

  /** Fixed allowlist only — never forward free-text (may contain names/IDs). */
  private static readonly LOOKUP_ERROR_TYPES = new Set([
    'account_load_failed',
    'cancelled',
    'display_failed',
    'archive_unavailable',
    'unknown'
  ]);

  trackLookupError(errorType: string): void {
    const cleaned = String(errorType || 'unknown')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    const safe = SiteAnalyticsService.LOOKUP_ERROR_TYPES.has(cleaned) ? cleaned : 'unknown';
    this.event('lookup_error', { error_type: safe });
  }

  trackFeatureView(feature: AnalyticsFeature | string): void {
    const cleaned = String(feature || '')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    if (!cleaned) return;
    this.event('feature_view', { feature: cleaned });
  }
}
