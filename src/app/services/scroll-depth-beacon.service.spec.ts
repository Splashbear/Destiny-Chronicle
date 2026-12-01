import { SiteAnalyticsService } from './site-analytics.service';
import { ScrollDepthBeaconService } from './scroll-depth-beacon.service';

describe('ScrollDepthBeaconService', () => {
  let events: Array<{ name: string; params: Record<string, unknown> }>;
  let analytics: SiteAnalyticsService;
  let beacon: ScrollDepthBeaconService;
  let originalMatchMedia: typeof window.matchMedia;
  let mediaMatches: boolean;
  let mediaListeners: Array<(ev: MediaQueryListEvent) => void>;

  function installMatchMedia(matches: boolean): void {
    mediaMatches = matches;
    mediaListeners = [];
    window.matchMedia = ((query: string) => {
      const mql = {
        matches: mediaMatches,
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mediaListeners.push(cb);
        },
        removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mediaListeners = mediaListeners.filter((l) => l !== cb);
        },
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false
      };
      return mql as MediaQueryList;
    }) as typeof window.matchMedia;
  }

  beforeEach(() => {
    events = [];
    originalMatchMedia = window.matchMedia;
    analytics = {
      event: (name: string, params?: Record<string, unknown>) => {
        events.push({
          name,
          params: SiteAnalyticsService.sanitizeParams(params)
        });
      }
    } as unknown as SiteAnalyticsService;
  });

  afterEach(() => {
    beacon?.ngOnDestroy();
    window.matchMedia = originalMatchMedia;
  });

  it('does not attach or emit on desktop (≥1025 / media mismatch)', () => {
    installMatchMedia(false);
    beacon = new ScrollDepthBeaconService(analytics);
    beacon.sync('activities', true);
    expect(beacon.isListening()).toBe(false);
    expect(events.length).toBe(0);
  });

  it('emits scroll_depth buckets on phone and strips identifier keys', () => {
    installMatchMedia(true);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 2000
    });
    Object.defineProperty(document.documentElement, 'scrollTop', {
      configurable: true,
      value: 0
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

    beacon = new ScrollDepthBeaconService(analytics);
    beacon.sync('activities', true);
    expect(beacon.isListening()).toBe(true);

    // At top: 500/2000 = 25% → fire 25
    expect(events.some((e) => e.name === 'scroll_depth' && e.params['scroll_depth'] === 25)).toBe(
      true
    );
    expect(events.every((e) => !('membershipId' in e.params))).toBe(true);

    events.length = 0;
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 1500 });
    Object.defineProperty(document.documentElement, 'scrollTop', {
      configurable: true,
      value: 1500
    });
    // Force measure via scroll handler path: sync again
    beacon.sync('activities', true);
    const depths = events
      .filter((e) => e.name === 'scroll_depth')
      .map((e) => e.params['scroll_depth']);
    expect(depths).toEqual([50, 75, 100]);
    for (const e of events) {
      const blob = JSON.stringify(e.params).toLowerCase();
      expect(blob).not.toContain('splashbear');
      expect(Object.keys(e.params).every((k) => ['feature', 'scroll_depth', 'viewport_class'].includes(k))).toBe(
        true
      );
    }
  });

  it('does not measure heatmap / empty landing', () => {
    installMatchMedia(true);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 });
    beacon = new ScrollDepthBeaconService(analytics);
    beacon.sync('heatmap', true);
    expect(beacon.isListening()).toBe(false);
    beacon.sync('activities', false);
    expect(beacon.isListening()).toBe(false);
    expect(events.length).toBe(0);
  });

  it('second sync with the same tab is idempotent (no duplicate depths / one listener)', () => {
    installMatchMedia(true);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 2000
    });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    Object.defineProperty(document.documentElement, 'scrollTop', {
      configurable: true,
      value: 0
    });

    beacon = new ScrollDepthBeaconService(analytics);
    beacon.sync('activities', true);
    expect(beacon.isListening()).toBe(true);
    const firstCount = events.filter((e) => e.name === 'scroll_depth').length;
    expect(firstCount).toBeGreaterThan(0);

    beacon.sync('activities', true);
    expect(beacon.isListening()).toBe(true);
    expect(events.filter((e) => e.name === 'scroll_depth').length).toBe(firstCount);
  });
});
