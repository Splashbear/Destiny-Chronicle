import { SimpleChange } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TextViewService } from '../../services/text-view.service';
import { BungieApiService } from '../../core/data/bungie-api.service';
import { ActivityDbService } from '../../services/activity-db.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { FireteamStatsService } from '../../services/fireteam-stats.service';
import { PlayedWithPrefetchService } from '../../services/played-with-prefetch.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { UiI18nService } from '../../services/ui-i18n.service';
import { PlayedWithComponent, formatBuildProgress } from './played-with.component';

describe('PlayedWithComponent D1 long polling', () => {
  interface Request {
    resolve: (session: any) => void;
    onChunk?: (session: any) => void;
  }

  let fixture: ComponentFixture<PlayedWithComponent>;
  let requests: Request[];
  let timers: Map<unknown, () => void>;
  let originalMaxWait: number;

  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    fixture.changeDetectorRef.detectChanges();
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent || '';
  const panel = () =>
    Array.from(el().querySelectorAll('.played-with-panel')).find(p =>
      (p.textContent || '').includes('playedWith.building')
    ) as HTMLElement | undefined;
  const bar = () => el().querySelector('progress');

  const pending = (progress: any = null, pendingStatus = 'running') => ({
    fromApi: true,
    pendingBuild: true,
    pendingStatus,
    pendingProgress: progress,
    coverage: { pgcrCached: 0, totalActivities: 10, percent: 0 },
    sortPartners: () => [],
  });
  const scanning = (done: number) =>
    pending({ stage: 'scanning', games: 5129, batchesDone: done, batchesTotal: 66 });
  const ready = () => ({
    fromApi: true,
    pendingBuild: false,
    coverage: { pgcrCached: 1, totalActivities: 1, percent: 100 },
    sortPartners: () => [{ membershipId: 'p1', displayName: 'Final Partner', activitiesTogether: 1, timeTogetherSeconds: 1 }],
  });

  const respond = async (session: any, index = requests.length - 1) => {
    const request = requests[index];
    request.onChunk?.(session);
    request.resolve(session);
    await flush();
  };

  const startPoll = () => {
    const c = fixture.componentInstance as any;
    const id = c.pollTimer;
    expect(id).not.toBeNull();
    const callback = timers.get(id);
    expect(callback).toBeDefined();
    callback!();
    fixture.changeDetectorRef.detectChanges();
  };

  const expectBuilding = (progressText: string, done: number) => {
    expect(panel()).toBeDefined();
    expect(panel()!.textContent).toContain(progressText);
    expect(bar()).not.toBeNull();
    expect((bar() as HTMLProgressElement).value).toBe(done);
    expect(text()).not.toContain('playedWith.loading');
    expect(text()).not.toContain('playedWith.empty');
    expect(text()).not.toContain('playedWith.noPartners');
  };

  beforeEach(async () => {
    requests = [];
    timers = new Map();
    originalMaxWait = PlayedWithComponent.MAX_BUILD_WAIT_MS;
    const realSetTimeout = window.setTimeout.bind(window);
    spyOn(window, 'setTimeout').and.callFake(((handler: any, delay?: number, ...args: any[]) => {
      const id = realSetTimeout(handler, delay, ...args);
      if (typeof handler === 'function' && (delay === 2000 || delay === 5000 || delay === 15000)) {
        timers.set(id, handler);
      }
      return id;
    }) as any);

    const createSession = jasmine.createSpy('createSession').and.callFake(
      (_ids: string[], onChunk?: (s: any) => void) =>
        new Promise(resolve => requests.push({ resolve, onChunk }))
    );
    await TestBed.configureTestingModule({
      imports: [PlayedWithComponent],
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: BungieApiService, useValue: {} },
        { provide: ActivityDbService, useValue: {} },
        { provide: PGCRModalService, useValue: { openPgcrLite: () => {} } },
        {
          provide: FireteamStatsService,
          useValue: {
            createSession,
            peekPartnerFocus: () => null,
            consumePartnerFocus: () => null,
            getPartnersEpoch: () => 0,
          },
        },
        { provide: PlayedWithPrefetchService, useValue: { cancel: () => {}, progress$: { subscribe: () => ({ unsubscribe() {} }) } } },
        { provide: SiteAnalyticsService, useValue: { trackFeatureView: () => {} } },
        { provide: UiI18nService, useValue: { t: (k: string) => k } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PlayedWithComponent);
    const c = fixture.componentInstance;
    c.game = 'D1';
    c.accounts = [
      { id: '1001', label: 'Guardian (Xbox)', membershipType: 1 },
      { id: '1001', label: 'Guardian (PlayStation)', membershipType: 2 },
    ];
    fixture.detectChanges();
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    fixture.detectChanges();
  });

  afterEach(() => {
    PlayedWithComponent.MAX_BUILD_WAIT_MS = originalMaxWait;
    fixture.destroy();
  });


  describe('long D1 builds', () => {
    let now: number;
    let delays: number[];
    let fakeTimerId = 1000000;

    beforeEach(() => {
      now = Date.now();
      spyOn(Date, 'now').and.callFake(() => now);
      delays = [];
      (window.setTimeout as unknown as jasmine.Spy).and.callFake(((handler: any, delay?: number) => {
        // Capture poll timers without waiting in real time.
        const id = ++fakeTimerId;
        if (typeof handler === 'function') {
          timers.set(id, handler);
          delays.push(delay || 0);
        }
        return id;
      }) as any);
    });

    it('keeps the panel and polls with capped backoff past 20 minutes until results arrive', async () => {
      await respond(scanning(1));
      expect(delays[delays.length - 1]).toBe(2000);
      const first = panel();

      const steps: Array<[number, number]> = [
        [60_000, 5000],
        [6 * 60_000, 15000],
        [20 * 60_000, 30000],
        [90 * 60_000, 30000],
      ];
      const start = now;
      let done = 2;
      for (const [elapsed, delay] of steps) {
        startPoll();
        now = start + elapsed;
        await respond(scanning(done++));
        expect(delays[delays.length - 1]).toBe(delay);
        expect(panel()).toBe(first);
        expect(fixture.componentInstance.buildTimedOut).toBeFalse();
      }

      startPoll();
      await respond(ready());
      expect(panel()).toBeUndefined();
      expect(text()).toContain('Final Partner');
      expect(fixture.componentInstance.loading).toBeFalse();
      expect((fixture.componentInstance as any).pollTimer).toBeNull();
    });

    it('stops polling and shows the timed-out state when a D1 build is still pending after two hours', async () => {
      await respond(scanning(1));
      const start = now;
      startPoll();
      now = start + PlayedWithComponent.MAX_D1_BUILD_WAIT_MS - 10_000;
      await respond(scanning(2));
      expect(panel()).toBeDefined();
      expect(delays[delays.length - 1]).toBe(10_000);

      startPoll();
      now = start + PlayedWithComponent.MAX_D1_BUILD_WAIT_MS;
      await respond(scanning(3));
      expect(fixture.componentInstance.buildTimedOut).toBeTrue();
      expect(fixture.componentInstance.building).toBeFalse();
      expect(fixture.componentInstance.loading).toBeFalse();
      expect(panel()).toBeUndefined();
      expect(text()).toContain('playedWith.buildTimeout');
      expect((fixture.componentInstance as any).pollTimer).toBeNull();

      // A new lookup starts a fresh waiting period.
      const c = fixture.componentInstance as any;
      c.partnerLookupKey = 'D1|after-timeout';
      c.ngOnChanges({ partnerLookupKey: new SimpleChange('', c.partnerLookupKey, false) });
      await respond(scanning(1));
      expect(fixture.componentInstance.buildTimedOut).toBeFalse();
      expect(delays[delays.length - 1]).toBe(2000);
    });

    it('stops polling a D1 background refresh after two hours', async () => {
      const refreshing = () => ({ ...ready(), accounts: [{ refreshing: true }] });
      await respond(refreshing());
      const start = now;
      startPoll();
      now = start + 60 * 60_000;
      await respond(refreshing());
      expect((fixture.componentInstance as any).pollTimer).not.toBeNull();
      startPoll();
      now = start + PlayedWithComponent.MAX_D1_BUILD_WAIT_MS;
      await respond(refreshing());
      expect(fixture.componentInstance.buildTimedOut).toBeTrue();
      expect(fixture.componentInstance.loading).toBeFalse();
      expect((fixture.componentInstance as any).pollTimer).toBeNull();
      expect(text()).toContain('Final Partner');
    });

    it('stops a long D1 build when the server reports an error', async () => {
      await respond(scanning(1));
      startPoll();
      now += 25 * 60_000;
      await respond(scanning(2));
      startPoll();
      await respond({ fromApi: true, pendingBuild: false, d1Error: true, coverage: null, sortPartners: () => [] });
      expect(panel()).toBeUndefined();
      expect(fixture.componentInstance.d1Error).toBeTrue();
      expect(fixture.componentInstance.loading).toBeFalse();
      expect((fixture.componentInstance as any).pollTimer).toBeNull();
    });

    it('cancels long D1 polling when the platform or lookup changes', async () => {
      await respond(scanning(5));
      startPoll();
      now += 25 * 60_000;
      await respond(scanning(6));
      const c = fixture.componentInstance as any;
      const staleTimer = timers.get(c.pollTimer)!;

      c.selectAccount('2:1001');
      await flush();
      const count = requests.length;
      staleTimer();
      await flush();
      expect(requests.length).toBe(count);
      await respond(scanning(1));
      expect(delays[delays.length - 1]).toBe(2000);

      startPoll();
      const oldPoll = requests.length - 1;
      c.partnerLookupKey = 'D1|new-lookup';
      c.ngOnChanges({ partnerLookupKey: new SimpleChange('', c.partnerLookupKey, false) });
      expect(requests.length).toBe(oldPoll + 2);
      await respond(ready(), oldPoll);
      expect(text()).not.toContain('Final Partner');
      await respond(ready());
      expect(text()).toContain('Final Partner');
    });

    it('does not restart polling when a request finishes after the component is destroyed', async () => {
      await respond(scanning(1));
      startPoll();
      const c = fixture.componentInstance as any;
      fixture.destroy();
      const request = requests[requests.length - 1];
      request.resolve(scanning(2));
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(c.pollTimer).toBeNull();
    });

    it('still stops when the D1 stats service is unreachable', async () => {
      await respond({ ...pending(), statsUnreachable: true });
      startPoll();
      now += PlayedWithComponent.MAX_UNREACHABLE_WAIT_MS;
      await respond({ ...pending(), statsUnreachable: true });
      expect(fixture.componentInstance.buildTimedOut).toBeTrue();
      expect(fixture.componentInstance.building).toBeFalse();
      expect((fixture.componentInstance as any).pollTimer).toBeNull();
    });
  });

  it('shows D1 Bungie fill progress from the server counts', () => {
    expect(formatBuildProgress('running', null, {
      stage: 'bungie_pgcrs', games: 2526, pgcrsDone: 10, pgcrsTotal: 748,
    } as any)).toBe('Loading 748 newer games from Bungie: 10 of 748');
  });

});
