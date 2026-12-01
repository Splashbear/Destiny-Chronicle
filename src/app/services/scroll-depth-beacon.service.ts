import { Injectable, OnDestroy } from '@angular/core';
import { SiteAnalyticsService } from './site-analytics.service';
import {
  nextScrollDepthBuckets,
  scrollPercent,
  ScrollDepthBucket,
  viewportClass,
  ViewportClass
} from '../utils/scroll-depth';

/** Tabs Phase 7 measures (matches AnalyticsFeature names). */
export type ScrollDepthFeature = 'activities' | 'firsts' | 'breakdown' | 'titles';

const MEASURED_FEATURES = new Set<ScrollDepthFeature>([
  'activities',
  'firsts',
  'breakdown',
  'titles'
]);

const MQ = '(max-width: 1024px)';
const FIRST_CARD_SELECTOR = '.activity-card-row, .activity-chrono-row';

/**
 * Anonymous scroll-depth + first-card beacon for ≤1024px dossier tabs.
 * All events go through SiteAnalyticsService.event(); no identifiers.
 */
@Injectable({ providedIn: 'root' })
export class ScrollDepthBeaconService implements OnDestroy {
  private media: MediaQueryList | null = null;
  private mediaListener: ((ev: MediaQueryListEvent) => void) | null = null;
  private scrollListening = false;
  private rafPending = false;
  private onScrollBound: (() => void) | null = null;
  private observer: IntersectionObserver | null = null;
  private activeFeature: ScrollDepthFeature | null = null;
  private dossierActive = false;
  /** Depths already sent this page view, keyed by feature. */
  private firedByFeature = new Map<ScrollDepthFeature, Set<ScrollDepthBucket>>();
  private firstCardSent = false;

  constructor(private analytics: SiteAnalyticsService) {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    this.media = window.matchMedia(MQ);
    this.mediaListener = () => this.syncListeners();
    if (typeof this.media.addEventListener === 'function') {
      this.media.addEventListener('change', this.mediaListener);
    } else if (typeof (this.media as MediaQueryList & { addListener?: Function }).addListener === 'function') {
      (this.media as MediaQueryList & { addListener: (cb: (ev: MediaQueryListEvent) => void) => void }).addListener(
        this.mediaListener
      );
    }
  }

  ngOnDestroy(): void {
    this.detachAll();
    if (this.media && this.mediaListener) {
      if (typeof this.media.removeEventListener === 'function') {
        this.media.removeEventListener('change', this.mediaListener);
      } else if (
        typeof (this.media as MediaQueryList & { removeListener?: Function }).removeListener === 'function'
      ) {
        (
          this.media as MediaQueryList & { removeListener: (cb: (ev: MediaQueryListEvent) => void) => void }
        ).removeListener(this.mediaListener);
      }
    }
    this.media = null;
    this.mediaListener = null;
  }

  /**
   * Keep the beacon in sync with dossier visibility and the active tab.
   * Leave feature_view alone — this only arms scroll / first-card measurement.
   */
  sync(feature: string | null | undefined, dossierActive: boolean): void {
    const next =
      dossierActive && feature && MEASURED_FEATURES.has(feature as ScrollDepthFeature)
        ? (feature as ScrollDepthFeature)
        : null;
    this.dossierActive = !!dossierActive && !!next;
    this.activeFeature = next;
    this.syncListeners();
  }

  /** Test / diagnostics: whether a scroll listener is currently attached. */
  isListening(): boolean {
    return this.scrollListening;
  }

  private syncListeners(): void {
    const shouldListen = this.shouldAttach();
    if (shouldListen) {
      this.attachScroll();
      this.measureNow();
      this.attachFirstCardObserver();
    } else {
      this.detachScroll();
      this.detachObserver();
    }
  }

  private shouldAttach(): boolean {
    if (!this.dossierActive || !this.activeFeature) return false;
    if (!this.media) return false;
    return this.media.matches;
  }

  private attachScroll(): void {
    if (this.scrollListening || typeof window === 'undefined') return;
    this.onScrollBound = () => {
      if (this.rafPending) return;
      this.rafPending = true;
      const run = () => {
        this.rafPending = false;
        this.measureNow();
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(run);
      } else {
        setTimeout(run, 16);
      }
    };
    window.addEventListener('scroll', this.onScrollBound, { passive: true });
    this.scrollListening = true;
  }

  private detachScroll(): void {
    if (!this.scrollListening || !this.onScrollBound || typeof window === 'undefined') {
      this.scrollListening = false;
      this.onScrollBound = null;
      this.rafPending = false;
      return;
    }
    window.removeEventListener('scroll', this.onScrollBound);
    this.scrollListening = false;
    this.onScrollBound = null;
    this.rafPending = false;
  }

  private detachObserver(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  private detachAll(): void {
    this.detachScroll();
    this.detachObserver();
    this.activeFeature = null;
    this.dossierActive = false;
  }

  private currentViewportClass(): ViewportClass | null {
    if (typeof window === 'undefined') return null;
    return viewportClass(window.innerWidth);
  }

  private measureNow(): void {
    if (!this.shouldAttach() || !this.activeFeature) return;
    const vp = this.currentViewportClass();
    if (!vp) return;

    const doc = typeof document !== 'undefined' ? document.documentElement : null;
    if (!doc) return;
    const top = window.scrollY || doc.scrollTop || 0;
    const vh = window.innerHeight || doc.clientHeight || 0;
    const sh = Math.max(doc.scrollHeight || 0, document.body?.scrollHeight || 0);
    const percent = scrollPercent(top, vh, sh);
    const fired = this.firedSet(this.activeFeature);
    const buckets = nextScrollDepthBuckets(percent, fired);
    for (const bucket of buckets) {
      fired.add(bucket);
      this.analytics.event('scroll_depth', {
        feature: this.activeFeature,
        scroll_depth: bucket,
        viewport_class: vp
      });
    }

    // Fallback first-card check if observer missed (e.g. already in view).
    if (this.activeFeature === 'activities' && !this.firstCardSent) {
      this.tryFirstCardFallback(vp);
    }
  }

  private firedSet(feature: ScrollDepthFeature): Set<ScrollDepthBucket> {
    let set = this.firedByFeature.get(feature);
    if (!set) {
      set = new Set();
      this.firedByFeature.set(feature, set);
    }
    return set;
  }

  private attachFirstCardObserver(): void {
    if (this.activeFeature !== 'activities' || this.firstCardSent) {
      this.detachObserver();
      return;
    }
    if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    this.detachObserver();
    const targets = document.querySelectorAll(FIRST_CARD_SELECTOR);
    if (!targets.length) {
      // Cards may mount after year expand — retry shortly.
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          if (!this.firstCardSent && this.activeFeature === 'activities') {
            this.attachFirstCardObserver();
            this.measureNow();
          }
        }, 200);
      }
      return;
    }
    this.observer = new IntersectionObserver(
      (entries) => {
        if (this.firstCardSent || this.activeFeature !== 'activities') return;
        const visible = entries.some((e) => e.isIntersecting);
        if (!visible) return;
        this.emitFirstCardVisible();
      },
      { root: null, threshold: 0, rootMargin: '0px' }
    );
    // Observe the first few cards (collapsed years may remount the first row).
    const limit = Math.min(targets.length, 6);
    for (let i = 0; i < limit; i++) {
      this.observer.observe(targets[i]);
    }
    // Cards already on screen may not emit without a scroll — check immediately.
    this.tryFirstCardFallback(this.currentViewportClass() || undefined);
  }

  private tryFirstCardFallback(vp?: ViewportClass): void {
    if (typeof document === 'undefined' || this.firstCardSent) return;
    const nodes = document.querySelectorAll(FIRST_CARD_SELECTOR);
    if (!nodes.length) return;
    const vh = window.innerHeight || 0;
    for (let i = 0; i < nodes.length; i++) {
      const rect = (nodes[i] as HTMLElement).getBoundingClientRect();
      if (rect.height <= 0 && rect.width <= 0) continue;
      if (rect.bottom > 0 && rect.top < vh) {
        this.emitFirstCardVisible(vp);
        return;
      }
    }
  }

  private emitFirstCardVisible(vp?: ViewportClass | null): void {
    if (this.firstCardSent) return;
    const clazz = vp ?? this.currentViewportClass();
    if (!clazz) return;
    this.firstCardSent = true;
    this.detachObserver();
    this.analytics.event('first_card_visible', {
      feature: 'activities',
      viewport_class: clazz
    });
  }
}
