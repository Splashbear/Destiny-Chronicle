/**
 * Shallow guard: after decrypt completes, the loading overlay must not
 * intercept activity-card / PGCR clicks (pointer-events pass-through + hidden).
 */
import { DecryptLandingService } from '../services/decrypt-landing.service';

function installSessionStorageStub(): void {
  if (typeof (globalThis as any).sessionStorage !== 'undefined') return;
  const store = new Map<string, string>();
  (globalThis as any).sessionStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

describe('decrypt overlay click guard', () => {
  beforeEach(() => installSessionStorageStub());

  it('after complete + finishUnzip (or 3D off), visible is false so the overlay is gone', () => {
    const svc = new DecryptLandingService();
    spyOn(svc, 'prefersReducedMotion').and.returnValue(false);
    spyOn(svc, 'uses3dEngram').and.returnValue(false);
    svc.offerIfEligible({ fromUrlRestore: false });
    expect(svc.visible()).toBe(true);
    svc.complete();
    expect(svc.visible()).toBe(false);
    expect(svc.phase()).toBe('done');
  });

  it('unzip fail-safe clears a stuck visible overlay', () => {
    jasmine.clock().install();
    try {
      const svc = new DecryptLandingService();
      spyOn(svc, 'prefersReducedMotion').and.returnValue(false);
      spyOn(svc, 'uses3dEngram').and.returnValue(true);
      svc.offerIfEligible({ fromUrlRestore: false });
      svc.complete();
      expect(svc.visible()).toBe(true);
      jasmine.clock().tick(2600);
      expect(svc.visible()).toBe(false);
    } finally {
      jasmine.clock().uninstall();
    }
  });
});

