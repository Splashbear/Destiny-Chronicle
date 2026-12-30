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
import { PlayedWithComponent } from './played-with.component';

describe('PlayedWithComponent D1 build panel', () => {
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

  it('keeps the same panel and forward-only progress across polls until results arrive', async () => {
    expect(panel()).toBeUndefined();
    await respond(scanning(42));
    const first = panel();
    const firstBar = bar();
    const at42 = 'Scanning 5,129 games for fireteam members: 63% (42 of 66 archive batches)';
    expectBuilding(at42, 42);

    startPoll();
    expect(requests.length).toBe(2);
    expectBuilding(at42, 42);
    expect(panel()).toBe(first);
    expect(bar()).toBe(firstBar);

    await respond(scanning(50));
    const at50 = 'Scanning 5,129 games for fireteam members: 75% (50 of 66 archive batches)';
    expectBuilding(at50, 50);

    for (const response of [
      scanning(10),
      pending({ stage: 'scanning', games: 5129 }),
      pending({ stage: 'loading_games' }),
      pending(null, 'requested'),
      pending(null, 'running'),
    ]) {
      startPoll();
      expectBuilding(at50, 50);
      await respond(response);
      expectBuilding(at50, 50);
      expect(panel()).toBe(first);
    }

    startPoll();
    await respond(pending({ stage: 'bungie_history', games: 5129 }));
    expect(panel()).toBe(first);
    expect(text()).toContain('Checking Bungie for games newer than the archive');

    startPoll();
    expect(panel()).toBe(first);
    await respond(ready());
    expect(panel()).toBeUndefined();
    expect(text()).toContain('Final Partner');
    expect((fixture.componentInstance as any).pollTimer).toBeNull();
  });

  it('clears the panel when the final result has no partners', async () => {
    await respond(scanning(42));
    startPoll();
    expect(panel()).toBeDefined();
    await respond({
      fromApi: true,
      pendingBuild: false,
      coverage: { pgcrCached: 2, totalActivities: 2, percent: 100 },
      sortPartners: () => [],
    });
    expect(panel()).toBeUndefined();
    expect(text()).toContain('playedWith.noPartners');
  });

  it('shows the new account progress when the table was still visible during the old build', async () => {
    await respond({
      ...scanning(50),
      sortPartners: () => [{ membershipId: 'p1', displayName: 'Old Partner', activitiesTogether: 1, timeTogetherSeconds: 1 }],
    });
    expect(text()).toContain('Old Partner');
    expect(fixture.componentInstance.building).toBeTrue();
    expect(fixture.componentInstance.sortedPartners.length).toBeGreaterThan(0);

    fixture.componentInstance.selectAccount('2:1001');
    fixture.changeDetectorRef.detectChanges();
    expect(text()).not.toContain('Old Partner');
    await respond(scanning(2));
    expectBuilding('(2 of 66 archive batches)', 2);
    expect(text()).not.toContain('50 of 66');
    expect(text()).not.toContain('Old Partner');
  });

  it('drops the old panel on account change and ignores a late poll from that account', async () => {
    await respond(scanning(42));
    startPoll();
    const oldPoll = requests.length - 1;

    fixture.componentInstance.selectAccount('2:1001');
    fixture.changeDetectorRef.detectChanges();
    expect(panel()).toBeUndefined();
    expect(text()).toContain('playedWith.loading');

    await respond(scanning(60), oldPoll);
    expect(panel()).toBeUndefined();
    expect(text()).toContain('playedWith.loading');

    await respond(scanning(2));
    expectBuilding('(2 of 66 archive batches)', 2);
  });

  it('clears the panel when a poll returns a build error', async () => {
    await respond(scanning(42));
    startPoll();
    expect(panel()).toBeDefined();
    await respond({
      fromApi: true,
      pendingBuild: false,
      d1Error: true,
      coverage: null,
      sortPartners: () => [],
    });
    expect(panel()).toBeUndefined();
    expect(text()).toContain('playedWith.d1Error');
    expect(text()).not.toContain('playedWith.loading');
    expect((fixture.componentInstance as any).pollTimer).toBeNull();
  });

  it('keeps the panel when D1 polling goes past 20 minutes', async () => {
    await respond(scanning(42));
    const first = panel();
    startPoll();
    expect(panel()).toBeDefined();
    const later = Date.now() + PlayedWithComponent.MAX_BUILD_WAIT_MS + 1;
    spyOn(Date, 'now').and.returnValue(later);
    await respond(scanning(43));
    expect(panel()).toBe(first);
    expectBuilding('(43 of 66 archive batches)', 43);
    expect(text()).not.toContain('playedWith.buildTimeout');
    expect((fixture.componentInstance as any).pollTimer).not.toBeNull();
  });
});
