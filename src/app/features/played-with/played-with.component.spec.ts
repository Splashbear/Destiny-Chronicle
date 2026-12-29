import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TextViewService } from '../../services/text-view.service';
import { BungieApiService } from '../../core/data/bungie-api.service';
import { ActivityDbService } from '../../services/activity-db.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { FireteamStatsService } from '../../services/fireteam-stats.service';
import { PlayedWithPrefetchService } from '../../services/played-with-prefetch.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { UiI18nService } from '../../services/ui-i18n.service';
import { PlayedWithComponent, membershipIdsKey, formatBuildProgress } from './played-with.component';

describe('PlayedWithComponent reload guard', () => {
  function makeComponent(
    createSession: jasmine.Spy,
    prefetchExtras: { prefetchForMemberships?: jasmine.Spy } = {}
  ) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: BungieApiService, useValue: {} },
        { provide: ActivityDbService, useValue: {} },
        { provide: PGCRModalService, useValue: { openPgcrLite: () => {} } }
      ]
    });
    const cdr = { markForCheck: () => {} } as any;
    const prefetch = {
      cancel: () => {},
      prefetchForMemberships: prefetchExtras.prefetchForMemberships || jasmine.createSpy('prefetchForMemberships'),
      progress$: { subscribe: () => ({ unsubscribe() {} }) },
    } as any;
    const analytics = { trackFeatureView: () => {} } as any;
    const i18n = { t: (k: string) => k } as any;
    const fireteamStats = {
      createSession,
      getPartnersEpoch: () => 0,
      peekPartnerFocus: () => null,
      consumePartnerFocus: () => null,
    };
    return TestBed.runInInjectionContext(
      () => new PlayedWithComponent(i18n, fireteamStats as any, prefetch, cdr, analytics)
    );
  }

  function readySession() {
    return {
      fromApi: true,
      pendingBuild: false,
      coverage: { pgcrCached: 1, totalActivities: 1, percent: 100 },
      sortPartners: () => [{ membershipId: 'p1', displayName: 'P', activitiesTogether: 1, timeTogetherSeconds: 1 }]
    };
  }

  /** Spy that invokes onChunk then resolves (matches FireteamStatsService.createSession). */
  function sessionSpy(factory: () => any) {
    return jasmine.createSpy('createSession').and.callFake((_ids: string[], onChunk?: (s: any) => void) => {
      const s = factory();
      onChunk?.(s);
      return Promise.resolve(s);
    });
  }

  it('keys ids independent of order and duplicates', () => {
    expect(membershipIdsKey(['b', 'a', 'a'])).toBe(membershipIdsKey(['a', 'b']));
    expect(membershipIdsKey(['a'])).not.toBe(membershipIdsKey(['a', 'b']));
  });

  it('does not restart loading when the parent passes a new array with the same ids', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    const ids = ['4611686018429785995', '4611686018465122437'];
    const choices = (list: string[]) => list.map(id => ({ id, label: id }));

    c.accounts = choices(ids);
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    for (let i = 0; i < 5; i++) {
      const prev = c.accounts;
      c.accounts = choices([...ids].reverse());
      c.ngOnChanges({ accounts: new SimpleChange(prev, c.accounts, false) });
    }
    await Promise.resolve();

    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.calls.mostRecent().args[0]).toEqual([ids[0]]);
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined,
      game: undefined,
    });
    expect(c.loading).toBeFalse();
    expect(c.sortedPartners.length).toBe(1);
    c.ngOnDestroy();
  });

  it('passes the selected D1 account platform and reloads when that platform changes', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [
      { id: '1001', label: 'Xbox', membershipType: 1 },
      { id: '1002', label: 'PlayStation', membershipType: 2 },
    ];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { '1001': 1 },
    });

    c.selectAccount('2:1002');
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { '1002': 2 },
    });

    const prev = c.accounts;
    c.accounts = [prev[0], { id: '1002', label: 'PlayStation', membershipType: 1 }];
    c.ngOnChanges({ accounts: new SimpleChange(prev, c.accounts, false) });
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { '1002': 1 },
    });
    c.ngOnDestroy();
  });

  it('passes partnerLookupKey into createSession', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.accounts = [{ id: 'xbox', label: 'X' }];
    c.partnerLookupKey = 'D2|1|xbox';
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: 'D2|1|xbox',
      game: undefined,
    });
    c.ngOnDestroy();
  });

  it('resolves D1 error without a stuck spinner and retry clears it', async () => {
    let n = 0;
    const createSession = sessionSpy(() => {
      n += 1;
      if (n === 1) {
        return {
          fromApi: true,
          pendingBuild: false,
          d1Error: true,
          coverage: null,
          sortPartners: () => [],
        };
      }
      return readySession();
    });
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [{ id: 'd1xbox', label: 'Guardian (Xbox)', membershipType: 1 }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(c.d1Error).toBeTrue();
    expect(c.loading).toBeFalse();
    c.retryD1Load();
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { d1xbox: 1 },
    });
    expect(c.d1Error).toBeFalse();
    expect(c.sortedPartners.length).toBe(1);
    c.ngOnDestroy();
  });

  it('resolves D1 not-available without a stuck spinner', async () => {
    const createSession = sessionSpy(() => ({
      fromApi: true,
      pendingBuild: false,
      d1Unavailable: true,
      d1CoverageCaveat: 'D1 coverage: no played-with roots configured.',
      coverage: null,
      sortPartners: () => [],
    }));
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [{ id: 'd1xbox', label: 'Guardian (Xbox)' }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(c.d1NotAvailable).toBeTrue();
    expect(c.loading).toBeFalse();
    expect(c.building).toBeFalse();
    expect(c.d1CoverageNote).toContain('D1 coverage');
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined,
      game: 'D1',
    });
    c.ngOnDestroy();
  });

  it('ignores a stale D1 response after selection change', async () => {
    let resolveFirst: (v: any) => void = () => {};
    const first = new Promise((r) => {
      resolveFirst = r;
    });
    let calls = 0;
    const createSession = jasmine.createSpy('createSession').and.callFake(
      async (_ids: string[], onChunk?: (s: any) => void) => {
        calls += 1;
        if (calls === 1) {
          const s = await first;
          onChunk?.(s);
          return s;
        }
        const s = {
          fromApi: true,
          pendingBuild: false,
          coverage: { pgcrCached: 1, totalActivities: 1, percent: 100 },
          sortPartners: () => [
            { membershipId: 'p2', displayName: 'New', activitiesTogether: 2, timeTogetherSeconds: 2 },
          ],
        };
        onChunk?.(s);
        return s;
      }
    );
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [
      { id: 'a', label: 'A (Xbox)' },
      { id: 'b', label: 'B (PSN)' },
    ];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    c.selectAccount('b');
    await Promise.resolve();
    expect(c.sortedPartners.map(p => p.membershipId)).toEqual(['p2']);
    resolveFirst({
      fromApi: true,
      pendingBuild: false,
      coverage: null,
      sortPartners: () => [
        { membershipId: 'stale', displayName: 'Stale', activitiesTogether: 9, timeTogetherSeconds: 9 },
      ],
    });
    await Promise.resolve();
    expect(c.sortedPartners.map(p => p.membershipId)).toEqual(['p2']);
    c.ngOnDestroy();
  });

  it('passes game=D1 into createSession for Destiny 1', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [{ id: 'd1a', label: 'A (Xbox)', membershipType: 1 }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { d1a: 1 },
    });
    c.ngOnDestroy();
  });

  it('stops polling and shows a timeout state when a build never finishes', async () => {
    const original = PlayedWithComponent.MAX_BUILD_WAIT_MS;
    PlayedWithComponent.MAX_BUILD_WAIT_MS = 0;
    const createSession = sessionSpy(() => ({
      fromApi: true, pendingBuild: true, pendingStatus: 'queued', coverage: null, sortPartners: () => []
    }));
    const c = makeComponent(createSession);
    c.accounts = [{ id: 'a', label: 'A' }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(c.buildTimedOut).toBeTrue();
    expect(c.building).toBeFalse();
    PlayedWithComponent.MAX_BUILD_WAIT_MS = original;
    c.ngOnDestroy();
  });

  it('times out unreachable stats sooner than a real server build', async () => {
    const original = PlayedWithComponent.MAX_UNREACHABLE_WAIT_MS;
    PlayedWithComponent.MAX_UNREACHABLE_WAIT_MS = 0;
    const createSession = jasmine.createSpy('createSession').and.callFake(async () => ({
      fromApi: true,
      pendingBuild: true,
      statsUnreachable: true,
      pendingStatus: 'pending',
      coverage: null,
      sortPartners: () => [],
    }));
    const c = makeComponent(createSession);
    c.accounts = [{ id: 'a', label: 'A' }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    expect(c.buildTimedOut).toBeTrue();
    expect(c.building).toBeFalse();
    PlayedWithComponent.MAX_UNREACHABLE_WAIT_MS = original;
    c.ngOnDestroy();
  });

  it('does not start local PGCR prefetch while a server build is pending', async () => {
    const createSession = jasmine.createSpy('createSession').and.callFake(async () => ({
      fromApi: true,
      pendingBuild: true,
      pendingStatus: 'running',
      coverage: { pgcrCached: 0, totalActivities: 26159, percent: 0 },
      sortPartners: () => [],
    }));
    const prefetchForMemberships = jasmine.createSpy('prefetchForMemberships');
    const c = makeComponent(createSession, { prefetchForMemberships });
    c.accounts = [{ id: 'a', label: 'A' }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    expect(c.building).toBeTrue();
    expect(prefetchForMemberships).not.toHaveBeenCalled();
    c.ngOnDestroy();
  });

  it('shows building progress text (not a silent spinner) while pending', async () => {
    const createSession = sessionSpy(() => ({
      fromApi: true,
      pendingBuild: true,
      pendingStatus: 'running',
      pendingPosition: null,
      pendingProgress: { stage: 'scanning', games: 1200, batchesDone: 3, batchesTotal: 10 },
      coverage: null,
      sortPartners: () => [],
    }));
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [{ id: 'a', label: 'A' }];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(c.building).toBeTrue();
    expect(c.buildingProgress).toMatch(/Scanning 1,200 games/i);
    c.ngOnDestroy();
  });

  it('D1 section exposes ≥44px tap targets and wrap-safe classes (~393px)', async () => {
    TestBed.resetTestingModule();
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
            createSession: sessionSpy(() => ({
              fromApi: true,
              pendingBuild: false,
              d1Error: true,
              coverage: null,
              sortPartners: () => [],
            })),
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
    const fixture = TestBed.createComponent(PlayedWithComponent);
    const c = fixture.componentInstance;
    c.game = 'D1';
    c.accounts = [{ id: 'd1xbox', label: 'Guardian (Xbox)' }];
    fixture.detectChanges();
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.played-with')?.className || '').toMatch(/overflow-x-hidden/);
    expect(el.querySelector('select')?.className || '').toMatch(/min-h-\[44px\]/);
    expect(el.querySelector('button')?.className || '').toMatch(/min-h-\[44px\]/);
    expect(el.textContent || '').toContain('playedWith.d1Error');
    c.ngOnDestroy();
  });

  it('keeps the same Destiny 1 membership id on two platforms as separate requests', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.game = 'D1';
    c.accounts = [
      { id: '1001', label: 'Player (Xbox)', membershipType: 1 },
      { id: '1001', label: 'Player (PlayStation)', membershipType: 2 },
    ];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { '1001': 1 },
    });
    c.selectAccount('2:1001');
    await Promise.resolve();
    expect(createSession.calls.mostRecent().args[0]).toEqual(['1001']);
    expect(createSession.calls.mostRecent().args[2]).toEqual({
      lookupKey: undefined, game: 'D1', membershipTypes: { '1001': 2 },
    });
    c.ngOnDestroy();
  });

  it('loads only the account chosen in the dropdown', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.accounts = [
      { id: 'xbox', label: 'Splashbear#1078 (Xbox)' },
      { id: 'psn', label: 'Splashbear#1078 (PSN)' }
    ];
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    c.selectAccount('psn');
    await Promise.resolve();
    expect(createSession.calls.allArgs().map(args => args[0])).toEqual([['xbox'], ['psn']]);
    c.ngOnDestroy();
  });

  it('mirrors the site-wide account-card filter into the dropdown selection', async () => {
    const createSession = sessionSpy(readySession);
    const c = makeComponent(createSession);
    c.accounts = [
      { id: '4611686018429785995', label: 'Splashbear#1078 (Xbox)' },
      { id: '4611686018465122437', label: 'Splashbear#1078 (PSN)' }
    ];
    c.accountKeys = [];
    c.ngOnChanges({
      accounts: new SimpleChange(undefined, c.accounts, true),
      accountKeys: new SimpleChange(undefined, c.accountKeys, true)
    });
    await Promise.resolve();
    expect(c.selectedId).toBe('4611686018429785995');

    const prevKeys = c.accountKeys;
    c.accountKeys = ['D2|2|4611686018465122437'];
    c.ngOnChanges({ accountKeys: new SimpleChange(prevKeys, c.accountKeys, false) });
    await Promise.resolve();
    expect(c.selectedId).toBe('4611686018465122437');
    expect(createSession.calls.mostRecent().args[0]).toEqual(['4611686018465122437']);
    c.ngOnDestroy();
  });
});

describe('formatBuildProgress', () => {
  it('uses the server counts per stage', () => {
    expect(formatBuildProgress('running', null, { stage: 'loading_games', accountsLoaded: 2, accountsTotal: 4, games: 12345 }))
      .toBe('Loading game history: 2 of 4 accounts (12,345 games found)');
    expect(formatBuildProgress('running', null, { stage: 'scanning', accountsLoaded: 4, accountsTotal: 4, games: 27215, batchesDone: 10, batchesTotal: 40 }))
      .toBe('Scanning 27,215 games for fireteam members: 25% (10 of 40 archive batches)');
    expect(formatBuildProgress('running', null, { stage: 'cap_times', accountsLoaded: 1, accountsTotal: 1, games: 27215, batchesDone: 3, batchesTotal: 12 }))
      .toBe('Checking player times in crowded games: 3 of 12');
    expect(formatBuildProgress('running', null, { stage: 'ranking', accountsLoaded: 4, accountsTotal: 4, games: 27215 }))
      .toContain('27,215 games');
  });
  it('falls back to queue position, never invents numbers', () => {
    expect(formatBuildProgress('pending', 3, null)).toBe('Waiting in line: #3');
    expect(formatBuildProgress('requested', null, null)).toBe('');
  });
});

describe('formatBuildProgress Bungie step', () => {
  it('reports the Bungie fill with real counts', () => {
    expect(formatBuildProgress('running', null, { stage: 'bungie_pgcrs', accountsLoaded: 1, accountsTotal: 1, games: 9000, pgcrsDone: 40, pgcrsTotal: 1600 }))
      .toBe('Loading 1,600 newer games from Bungie: 40 of 1,600');
  });
});

describe('PlayedWithComponent D1 date-click isolation', () => {
  it('opens PGCR with isD1: true and never calls findD2ActivityByMembershipPeriod when game is D1', async () => {
    const openPgcrLite = jasmine.createSpy('openPgcrLite');
    const findD2ActivityByMembershipPeriod = jasmine.createSpy('findD2ActivityByMembershipPeriod');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: BungieApiService, useValue: {} },
        { provide: ActivityDbService, useValue: { findD2ActivityByMembershipPeriod } },
        { provide: PGCRModalService, useValue: { openPgcrLite } },
      ],
    });
    const comp = TestBed.runInInjectionContext(
      () =>
        new PlayedWithComponent(
          { t: (k: string) => k } as any,
          {
            createSession: jasmine.createSpy('createSession'),
            getPartnersEpoch: () => 0,
            peekPartnerFocus: () => null,
            consumePartnerFocus: () => null,
          } as any,
          { cancel: () => {}, progress$: { subscribe: () => ({ unsubscribe() {} }) } } as any,
          { markForCheck: () => {} } as any,
          { trackFeatureView: () => {} } as any
        )
    );
    comp.game = 'D1';
    comp.selectedId = '4611686018429785995';

    await comp.openPartnerGame(
      {
        membershipId: '2',
        displayName: 'Partner',
        activitiesTogether: 5,
        timeTogetherSeconds: 3600,
        firstPlayedTogether: '2015-09-18T20:00:00Z',
        firstInstanceId: '123456789',
        lastPlayedTogether: '2016-01-01T12:00:00Z',
        // lastInstanceId intentionally missing
      } as any,
      'first'
    );
    expect(openPgcrLite).toHaveBeenCalledWith(
      jasmine.objectContaining({ instanceId: '123456789', isD1: true })
    );
    expect(findD2ActivityByMembershipPeriod).not.toHaveBeenCalled();

    openPgcrLite.calls.reset();
    await comp.openPartnerGame(
      {
        membershipId: '2',
        displayName: 'Partner',
        activitiesTogether: 5,
        timeTogetherSeconds: 3600,
        lastPlayedTogether: '2016-01-01T12:00:00Z',
      } as any,
      'last'
    );
    expect(findD2ActivityByMembershipPeriod).not.toHaveBeenCalled();
    expect(openPgcrLite).not.toHaveBeenCalled();
    comp.ngOnDestroy();
  });
});

describe('PlayedWithComponent Shared Chronicle card', () => {
  it('routes First/Last game clicks from the card through openPartnerGame with isD1 preserved and clears on switch/destroy', async () => {
    const openPgcrLite = jasmine.createSpy('openPgcrLite');
    const findD2ActivityByMembershipPeriod = jasmine.createSpy('findD2ActivityByMembershipPeriod');
    const partnerA = {
      membershipId: '10',
      displayName: 'TopPartner',
      activitiesTogether: 30,
      timeTogetherSeconds: 1000,
      firstPlayedTogether: '2015-01-10T18:00:00Z',
      lastPlayedTogether: '2016-02-20T18:00:00Z',
      firstInstanceId: 'd1-first-1',
    };
    const partnerB = {
      membershipId: '20',
      displayName: 'SecondPartner',
      activitiesTogether: 12,
      timeTogetherSeconds: 9000,
      firstPlayedTogether: '2015-05-01T18:00:00Z',
      lastPlayedTogether: '2016-06-01T18:00:00Z',
      firstInstanceId: 'd1-first-2',
      lastInstanceId: 'd1-last-2',
    };
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [PlayedWithComponent],
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: BungieApiService, useValue: {} },
        { provide: ActivityDbService, useValue: { findD2ActivityByMembershipPeriod } },
        { provide: PGCRModalService, useValue: { openPgcrLite } },
        {
          provide: FireteamStatsService,
          useValue: {
            createSession: jasmine.createSpy('createSession').and.resolveTo({
              fromApi: true,
              pendingBuild: false,
              coverage: { pgcrCached: 100, totalActivities: 100, percent: 100 },
              getPartners: () => [partnerA, partnerB],
              // Intentionally return reversed order (e.g. sorted by time) to verify overall rank is preserved
              sortPartners: () => [partnerB, partnerA],
            }),
            peekPartnerFocus: () => null,
            consumePartnerFocus: () => null,
            getPartnersEpoch: () => 1,
          },
        },
        { provide: PlayedWithPrefetchService, useValue: { cancel: () => {}, progress$: { subscribe: () => ({ unsubscribe() {} }) } } },
        { provide: SiteAnalyticsService, useValue: { trackFeatureView: () => {} } },
        { provide: UiI18nService, useValue: { t: (k: string) => k } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(PlayedWithComponent);
    const c = fixture.componentInstance;
    c.game = 'D1';
    c.accounts = [
      { id: 'd1-xbox', label: 'Guardian (Xbox)' },
      { id: 'd1-psn', label: 'Guardian (PSN)' },
    ];
    fixture.detectChanges();
    c.ngOnChanges({ accounts: new SimpleChange(undefined, c.accounts, true) });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    // Open card for partnerA (2nd in time-sorted list, #1 overall by activitiesTogether)
    c.openSharedChronicle(partnerA as any);
    fixture.detectChanges();
    expect(c.selectedPartnerCard?.game).toBe('D1');
    expect(c.selectedPartnerCard?.rankLabel).toBe('#1 partner');

    const el = fixture.nativeElement as HTMLElement;
    const firstBtn = el.querySelector('button[data-shared-game="first"]') as HTMLButtonElement | null;
    const lastBtn = el.querySelector('button[data-shared-game="last"]') as HTMLButtonElement | null;
    expect(firstBtn).not.toBeNull();
    expect(lastBtn).not.toBeNull();

    firstBtn!.click();
    await Promise.resolve();
    expect(openPgcrLite).toHaveBeenCalledWith(
      jasmine.objectContaining({ instanceId: 'd1-first-1', isD1: true })
    );
    expect(findD2ActivityByMembershipPeriod).not.toHaveBeenCalled();

    // Missing lastInstanceId on D1 must never invoke D2 period lookup
    openPgcrLite.calls.reset();
    lastBtn!.click();
    await Promise.resolve();
    expect(findD2ActivityByMembershipPeriod).not.toHaveBeenCalled();
    expect(openPgcrLite).not.toHaveBeenCalled();

    // Clears on game switch
    c.ngOnChanges({ game: new SimpleChange('D1', 'D2', false) });
    expect(c.selectedPartner).toBeNull();
    expect(c.selectedPartnerCard).toBeNull();

    // Re-open on D2 and verify isD1: false
    c.game = 'D2';
    c.openSharedChronicle(partnerB as any);
    fixture.detectChanges();
    (el.querySelector('button[data-shared-game="last"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(openPgcrLite).toHaveBeenCalledWith(
      jasmine.objectContaining({ instanceId: 'd1-last-2', isD1: false })
    );

    // Clears on account switch
    c.selectAccount('d1-psn');
    expect(c.selectedPartnerCard).toBeNull();

    // Clears on destroy
    c.openSharedChronicle(partnerB as any);
    expect(c.selectedPartnerCard).not.toBeNull();
    c.ngOnDestroy();
    expect(c.selectedPartnerCard).toBeNull();
  });
});
