import { Injectable, signal } from '@angular/core';

const SESSION_SKIP_KEY = 'dc-decrypt-landing-skip';

export type DecryptLandingPhase = 'idle' | 'searchOpen' | 'loading' | 'unzipping' | 'done';

/**
 * Engram decrypt landing (ENGRAM_THEME_SPEC + bronze transition).
 * Fresh searches only; direct links and Skip-for-session skip it.
 * Progress must come from the real load — this service never invents timers.
 */
@Injectable({ providedIn: 'root' })
export class DecryptLandingService {
  /** Full-screen loading/unzip overlay is visible. */
  readonly visible = signal(false);
  /** Brief materialize class on the dossier after landing dismisses. */
  readonly materialize = signal(false);
  /** Presentation phase for the gate / overlay. */
  readonly phase = signal<DecryptLandingPhase>('idle');
  /**
   * This Decrypt used the bronze theater — keep the legacy loading strip hidden
   * for the rest of the load even after the overlay unzips away.
   * Cleared on early skip so the strip can take over while data is still loading.
   */
  readonly ownsLoad = signal(false);

  private materializeTimer: ReturnType<typeof setTimeout> | null = null;
  /** If engram-3d never emits unzipComplete, dismiss so the gate cannot swallow clicks. */
  private unzipFailSafeTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly UNZIP_FAIL_SAFE_MS = 2500;

  /** Hard-light dossier CSS is on (experiment default: on). */
  readonly hardlightEnabled = signal(true);

  prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /**
   * Same viewport rule as `engram-3d` (phones / coarse tablets / reduced motion → 2D).
   * When false, `complete()` dismisses without entering the unzip phase.
   */
  uses3dEngram(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (window.matchMedia('(max-width: 767px)').matches) return false;
    if (window.matchMedia('(pointer: coarse) and (max-width: 1024px)').matches) return false;
    return true;
  }

  private sessionFlag(key: string): boolean {
    try {
      return sessionStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }

  private setSessionFlag(key: string): void {
    try {
      sessionStorage.setItem(key, '1');
    } catch {
      /* private mode */
    }
  }

  /**
   * Whether this load may show the landing.
   * Skip: URL-restored players, user chose Skip this session, reduced motion.
   */
  shouldOffer(opts: { fromUrlRestore: boolean }): boolean {
    if (opts.fromUrlRestore) return false;
    if (this.prefersReducedMotion()) return false;
    if (this.sessionFlag(SESSION_SKIP_KEY)) return false;
    return true;
  }

  /** Call when a fresh profile load starts (not URL restore). */
  offerIfEligible(opts: { fromUrlRestore: boolean }): void {
    if (!this.shouldOffer(opts)) {
      this.visible.set(false);
      this.phase.set('done');
      this.ownsLoad.set(false);
      return;
    }
    this.ownsLoad.set(true);
    this.phase.set('loading');
    this.visible.set(true);
  }

  openSearchPanel(): void {
    if (this.phase() === 'idle' || this.phase() === 'done') {
      this.phase.set('searchOpen');
    }
  }

  /**
   * Dismiss the theater for this session.
   * Early skip (`dataReady: false`) clears `ownsLoad` so the legacy progress strip
   * can show until the load finishes. Skip-after-ready keeps `ownsLoad` true.
   */
  skip(opts?: { dataReady?: boolean }): void {
    this.setSessionFlag(SESSION_SKIP_KEY);
    this.dismissWithMaterialize();
    if (!opts?.dataReady) {
      this.ownsLoad.set(false);
    }
  }

  /**
   * Load finished — run facet unzip on 3D desktops, otherwise dismiss immediately
   * (2D / phone / reduced motion — no one-frame unzip flash).
   */
  complete(): void {
    if (!this.visible()) return;
    if (this.phase() === 'unzipping') return;
    if (this.prefersReducedMotion() || !this.uses3dEngram()) {
      this.dismissWithMaterialize();
      return;
    }
    this.phase.set('unzipping');
    this.armUnzipFailSafe();
  }

  /** Called by the landing when the facet fly-out finishes. */
  finishUnzip(): void {
    this.clearUnzipFailSafe();
    if (!this.visible() && this.phase() !== 'unzipping') return;
    this.dismissWithMaterialize();
  }

  hideQuietly(): void {
    this.clearUnzipFailSafe();
    this.visible.set(false);
    this.phase.set('done');
    this.ownsLoad.set(false);
  }

  private armUnzipFailSafe(): void {
    this.clearUnzipFailSafe();
    this.unzipFailSafeTimer = setTimeout(() => {
      this.unzipFailSafeTimer = null;
      if (this.phase() === 'unzipping' || this.visible()) {
        this.dismissWithMaterialize();
      }
    }, DecryptLandingService.UNZIP_FAIL_SAFE_MS);
  }

  private clearUnzipFailSafe(): void {
    if (this.unzipFailSafeTimer) {
      clearTimeout(this.unzipFailSafeTimer);
      this.unzipFailSafeTimer = null;
    }
  }

  private dismissWithMaterialize(): void {
    this.clearUnzipFailSafe();
    this.visible.set(false);
    this.phase.set('done');
    // Keep ownsLoad true by default so the legacy strip does not flash after a ready handoff.
    this.materialize.set(true);
    if (this.materializeTimer) clearTimeout(this.materializeTimer);
    this.materializeTimer = setTimeout(() => {
      this.materialize.set(false);
      this.materializeTimer = null;
      // ≤300ms so the post-dismiss fade never blocks interaction (MOBILE_UX Phase 0).
    }, 280);
  }
}
