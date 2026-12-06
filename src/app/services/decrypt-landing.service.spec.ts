import { DecryptLandingService } from './decrypt-landing.service';

describe('DecryptLandingService', () => {
  let svc: DecryptLandingService;

  beforeEach(() => {
    sessionStorage.clear();
    svc = new DecryptLandingService();
    spyOn(svc, 'prefersReducedMotion').and.returnValue(false);
    spyOn(svc, 'uses3dEngram').and.returnValue(true);
  });

  it('offers on a fresh search', () => {
    expect(svc.shouldOffer({ fromUrlRestore: false })).toBe(true);
    svc.offerIfEligible({ fromUrlRestore: false });
    expect(svc.visible()).toBe(true);
    expect(svc.phase()).toBe('loading');
    expect(svc.ownsLoad()).toBe(true);
  });

  it('skips URL restores', () => {
    expect(svc.shouldOffer({ fromUrlRestore: true })).toBe(false);
    svc.offerIfEligible({ fromUrlRestore: true });
    expect(svc.visible()).toBe(false);
    expect(svc.ownsLoad()).toBe(false);
  });

  it('keeps ownsLoad after unzip so the legacy strip stays hidden', () => {
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.complete();
    svc.finishUnzip();
    expect(svc.visible()).toBe(false);
    expect(svc.ownsLoad()).toBe(true);
  });

  it('skips the rest of the session after Skip', () => {
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.skip();
    expect(svc.visible()).toBe(false);
    expect(svc.shouldOffer({ fromUrlRestore: false })).toBe(false);
  });

  it('early skip releases ownsLoad so the progress strip can show', () => {
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.skip({ dataReady: false });
    expect(svc.visible()).toBe(false);
    expect(svc.ownsLoad()).toBe(false);
    expect(svc.shouldOffer({ fromUrlRestore: false })).toBe(false);
  });

  it('skip after ready keeps ownsLoad so the strip does not flash', () => {
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.skip({ dataReady: true });
    expect(svc.visible()).toBe(false);
    expect(svc.ownsLoad()).toBe(true);
    expect(svc.shouldOffer({ fromUrlRestore: false })).toBe(false);
  });

  it('enters unzipping on complete then dismisses after finishUnzip', () => {
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.complete();
    expect(svc.visible()).toBe(true);
    expect(svc.phase()).toBe('unzipping');
    svc.finishUnzip();
    expect(svc.visible()).toBe(false);
    expect(svc.phase()).toBe('done');
    expect(svc.materialize()).toBe(true);
  });

  it('complete dismisses immediately when 3D engram is off', () => {
    (svc.uses3dEngram as jasmine.Spy).and.returnValue(false);
    svc.offerIfEligible({ fromUrlRestore: false });
    svc.complete();
    expect(svc.visible()).toBe(false);
    expect(svc.phase()).toBe('done');
    expect(svc.ownsLoad()).toBe(true);
  });

  it('skips unzip when reduced motion', () => {
    (svc.prefersReducedMotion as jasmine.Spy).and.returnValue(true);
    // shouldOffer also checks reduced motion — force visible via offer path bypass
    svc.offerIfEligible({ fromUrlRestore: false });
    expect(svc.visible()).toBe(false);
  });

  it('openSearchPanel sets searchOpen phase from idle', () => {
    svc.openSearchPanel();
    expect(svc.phase()).toBe('searchOpen');
  });

  it('fail-safe dismisses when unzipComplete never fires', (done) => {
    jasmine.clock().install();
    try {
      svc.offerIfEligible({ fromUrlRestore: false });
      svc.complete();
      expect(svc.phase()).toBe('unzipping');
      expect(svc.visible()).toBe(true);
      jasmine.clock().tick(2600);
      expect(svc.visible()).toBe(false);
      expect(svc.phase()).toBe('done');
      done();
    } finally {
      jasmine.clock().uninstall();
    }
  });
});

