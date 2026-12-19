import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { BungieApiService } from '../../core/data/bungie-api.service';
import { ActivityDbService } from '../../services/activity-db.service';
import { FireteamPartnerRow, FireteamStatsService } from '../../services/fireteam-stats.service';
import { PGCRModalService } from '../../services/pgcr-modal.service';
import { PlayedWithPrefetchService } from '../../services/played-with-prefetch.service';
import { SiteAnalyticsService } from '../../services/site-analytics.service';
import { TextViewService } from '../../services/text-view.service';
import { UiI18nService } from '../../services/ui-i18n.service';
import { PlayedWithTabComponent } from './played-with-tab.component';
import { PlayedWithComponent } from './played-with.component';

function row(id: string, name: string, games: number, extra: Partial<FireteamPartnerRow> = {}): FireteamPartnerRow {
  return {
    membershipId: id,
    displayName: name,
    activitiesTogether: games,
    timeTogetherSeconds: games * 600,
    firstPlayedTogether: '2020-01-01T12:00:00Z',
    lastPlayedTogether: '2024-01-01T12:00:00Z',
    ...extra,
  };
}

describe('PlayedWithTabComponent and cross-game Shared Chronicle enrichment', () => {
  beforeEach(() => {
    PlayedWithComponent.clearLinkedIdsCache();
  });

  function setup(opts: {
    d2Partners?: FireteamPartnerRow[];
    d1Partners?: FireteamPartnerRow[];
    getLinkedProfiles?: jasmine.Spy;
  }) {
    const createSession = jasmine.createSpy('createSession').and.callFake(
      async (_ids: string[], _cb: unknown, cfg?: { game?: 'D1' | 'D2' }) => {
        const list = cfg?.game === 'D1' ? (opts.d1Partners || []) : (opts.d2Partners || []);
        return {
          fromApi: true,
          pendingBuild: false,
          coverage: { pgcrCached: list.length, totalActivities: list.length, percent: 100 },
          getPartners: () => list,
          sortPartners: () => list,
        };
      }
    );
    const getLinkedProfiles =
      opts.getLinkedProfiles || jasmine.createSpy('getLinkedProfiles').and.returnValue(of({}));

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [PlayedWithTabComponent],
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: ActivityDbService, useValue: {} },
        { provide: PGCRModalService, useValue: { openPgcrLite: () => {} } },
        { provide: BungieApiService, useValue: { getLinkedProfiles } },
        {
          provide: FireteamStatsService,
          useValue: {
            createSession,
            peekPartnerFocus: () => null,
            consumePartnerFocus: () => null,
            getPartnersEpoch: () => 1,
          },
        },
        {
          provide: PlayedWithPrefetchService,
          useValue: { cancel: () => {}, progress$: { subscribe: () => ({ unsubscribe() {} }) } },
        },
        { provide: SiteAnalyticsService, useValue: { trackFeatureView: () => {} } },
        { provide: UiI18nService, useValue: { t: (k: string) => k } },
      ],
    });
    const fixture = TestBed.createComponent(PlayedWithTabComponent);
    return { fixture, tab: fixture.componentInstance, createSession, getLinkedProfiles };
  }

  it('hides toggle when only one game has accounts, shows toggle when both exist, preserves mounted instances across flips, and renders D1 + D2 badge on exact ID matches only', async () => {
    const d2List = [
      row('100', 'SharedFriend', 50),
      row('200', 'SameNameStranger', 30),
    ];
    const d1List = [
      row('100', 'SharedFriend', 40, { firstPlayedTogether: '2015-09-15T12:00:00Z' }),
      row('999', 'SameNameStranger', 20), // different membershipId — must NOT get badge
    ];
    const { fixture, tab, createSession } = setup({ d2Partners: d2List, d1Partners: d1List });

    // D2 only: no toggle rendered
    fixture.componentRef.setInput('d2Accounts', [{ id: 'd2-1', label: 'Guardian (PSN)' }]);
    fixture.componentRef.setInput('d1Accounts', []);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('button[data-pw-mode="D2"]')).toBeNull();
    expect(createSession.calls.count()).toBe(1);

    // Add D1 accounts: toggle appears with Side-by-Side desktop-only class
    fixture.componentRef.setInput('d1Accounts', [{ id: 'd1-1', label: 'Guardian (Xbox)' }]);
    fixture.detectChanges();
    const d2Btn = el.querySelector('button[data-pw-mode="D2"]') as HTMLButtonElement;
    const d1Btn = el.querySelector('button[data-pw-mode="D1"]') as HTMLButtonElement;
    const bothBtn = el.querySelector('button[data-pw-mode="both"]') as HTMLButtonElement;
    expect(d2Btn).not.toBeNull();
    expect(d1Btn).not.toBeNull();
    expect(bothBtn.className).toContain('hidden');
    expect(bothBtn.className).toContain('lg:inline-flex');
    expect(d2Btn.className).toContain('min-h-[44px]');
    expect(d1Btn.className).toContain('min-h-[44px]');
    // Default is D2; D1 is not mounted yet (zero extra cold-load fetch)
    expect(el.querySelector('[data-pw-panel="D1"]')).toBeNull();
    expect(createSession.calls.count()).toBe(1);

    // Switch to D1 -> mounts D1 once, hides D2 without destroying it
    d1Btn.click();
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(createSession.calls.count()).toBe(2);
    expect(el.querySelector('[data-pw-panel="D2"]')?.classList.contains('hidden')).toBeTrue();
    expect(el.querySelector('[data-pw-panel="D1"]')?.classList.contains('hidden')).toBeFalse();

    // Flip back to D2 -> zero new createSession calls, and D1 + D2 badge appears only on exact-ID row ('100')
    d2Btn.click();
    fixture.detectChanges();
    expect(createSession.calls.count()).toBe(2);
    expect(el.querySelector('[data-pw-panel="D2"]')?.classList.contains('hidden')).toBeFalse();
    expect(el.querySelector('[data-pw-panel="D1"]')?.classList.contains('hidden')).toBeTrue();

    const d2Panel = el.querySelector('[data-pw-panel="D2"]') as HTMLElement;
    const desktopRows = Array.from(d2Panel.querySelectorAll('tbody tr'));
    expect(desktopRows[0].querySelector('[data-d1-d2-badge]')).not.toBeNull();
    expect(desktopRows[1].querySelector('[data-d1-d2-badge]')).toBeNull();

    // Side-by-Side -> both panels visible, still 2 total createSession calls
    bothBtn.click();
    fixture.detectChanges();
    expect(createSession.calls.count()).toBe(2);
    expect(el.querySelector('[data-pw-panel="D2"]')?.classList.contains('hidden')).toBeFalse();
    expect(el.querySelector('[data-pw-panel="D1"]')?.classList.contains('hidden')).toBeFalse();
  });

  it('defaults to D1 when only D1 accounts exist', () => {
    const { fixture, tab } = setup({});
    fixture.componentRef.setInput('d2Accounts', []);
    fixture.componentRef.setInput('d1Accounts', [{ id: 'd1-1', label: 'Guardian (Xbox)' }]);
    fixture.detectChanges();
    expect(tab.viewMode).toBe('D1');
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-pw-panel="D1"]')).not.toBeNull();
  });

  it('enriches Shared Chronicle on click via GetLinkedProfiles, caches per session, and ignores stale responses on close', async () => {
    const linkedSubject = new Subject<any>();
    const getLinkedProfiles = jasmine.createSpy('getLinkedProfiles').and.returnValue(linkedSubject.asObservable());
    const d2Friend = row('d2-id', 'CrossSaveFriend', 100, {
      firstPlayedTogether: '2018-01-01T12:00:00Z',
      lastPlayedTogether: '2026-01-01T12:00:00Z',
    });
    const d1Alt = row('d1-alt-id', 'OldXboxTag', 80, {
      firstPlayedTogether: '2015-09-15T12:00:00Z',
      lastPlayedTogether: '2017-05-01T12:00:00Z',
    });

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [PlayedWithComponent],
      providers: [
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: ActivityDbService, useValue: {} },
        { provide: PGCRModalService, useValue: { openPgcrLite: () => {} } },
        { provide: BungieApiService, useValue: { getLinkedProfiles } },
        {
          provide: FireteamStatsService,
          useValue: {
            createSession: jasmine.createSpy('createSession'),
            peekPartnerFocus: () => null,
            consumePartnerFocus: () => null,
            getPartnersEpoch: () => 0,
          },
        },
        {
          provide: PlayedWithPrefetchService,
          useValue: { cancel: () => {}, progress$: { subscribe: () => ({ unsubscribe() {} }) } },
        },
        { provide: SiteAnalyticsService, useValue: { trackFeatureView: () => {} } },
        { provide: UiI18nService, useValue: { t: (k: string) => k } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(PlayedWithComponent);
    const comp = fixture.componentInstance;
    comp.game = 'D2';
    comp.accounts = [{ id: 'me', label: 'Splashbear' }];
    comp.selectedId = 'me';
    comp.sortedPartners = [d2Friend];
    comp.otherGamePartners = [d1Alt];
    comp.ngOnChanges({ otherGamePartners: new SimpleChange(undefined, comp.otherGamePartners, true) });

    // Open -> immediate card without crossGameSummary, 1 GetLinkedProfiles call
    comp.openSharedChronicle(d2Friend);
    expect(comp.selectedPartnerCard).not.toBeNull();
    expect(comp.selectedPartnerCard?.crossGameSummary).toBeUndefined();
    expect(getLinkedProfiles).toHaveBeenCalledTimes(1);

    // Close before response resolves -> stale response must be ignored
    comp.closeSharedChronicle();
    linkedSubject.next({
      Response: {
        profiles: [{ membershipId: 'd2-id' }, { membershipId: 'd1-alt-id' }],
      },
    });
    linkedSubject.complete();
    await Promise.resolve();
    expect(comp.selectedPartnerCard).toBeNull();

    // Re-open with a fresh response -> resolves and populates crossGameSummary + caches
    getLinkedProfiles.and.returnValue(
      of({
        Response: {
          profiles: [{ membershipId: 'd2-id' }],
          profilesWithErrors: [{ infoCard: { membershipId: 'd1-alt-id' } }],
        },
      })
    );
    comp.openSharedChronicle(d2Friend);
    await Promise.resolve();
    await Promise.resolve();
    expect(comp.selectedPartnerCard?.crossGameSummary?.combined.totalActivities).toBe(180);
    expect(comp.selectedPartnerCard?.crossGameSummary?.d1.matchedNames).toEqual(['OldXboxTag']);

    // Close and re-open -> served from session cache, no additional Bungie API call
    const callsBefore = getLinkedProfiles.calls.count();
    comp.closeSharedChronicle();
    comp.openSharedChronicle(d2Friend);
    expect(getLinkedProfiles.calls.count()).toBe(callsBefore);
    expect(comp.selectedPartnerCard?.crossGameSummary?.combined.totalActivities).toBe(180);
    comp.ngOnDestroy();
  });
});
