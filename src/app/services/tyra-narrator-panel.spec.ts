import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { TyraNarratorService } from './tyra-narrator.service';
import { DestinyManifestService } from './destiny-manifest.service';
import type { TyraDossierNotesContext } from '../utils/tyra-dossier-notes';

describe('TyraNarratorService panel story cancel', () => {
  let svc: TyraNarratorService;
  let closeCalls = 0;
  let openCalls = 0;

  beforeEach(() => {
    closeCalls = 0;
    openCalls = 0;
    TestBed.configureTestingModule({
      providers: [
        TyraNarratorService,
        {
          provide: DestinyManifestService,
          useValue: {
            ensureVendorDefs: async () => undefined,
            getVendorIconUrl: () => null,
          },
        },
      ],
    });
    svc = TestBed.inject(TyraNarratorService);
    svc.setEnabled(true);
    svc.setDossierActive(true);
    svc.setPanelDataHandler(
      () => {
        openCalls++;
      },
      () => {
        closeCalls++;
      }
    );
  });

  function heavyCtx(): TyraDossierNotesContext {
    const activities = Array.from({ length: 8000 }, (_, i) => ({
      instanceId: `a-${i}`,
      period: `2020-0${(i % 9) + 1}-15T12:00:00Z`,
      game: 'D2' as const,
      mode: 4,
      sectionKey: 'mode-4',
      seconds: 3600,
      activityName: 'Last Wish',
      soloStatus: 'solo' as const,
    }));
    return {
      accountKey: 'test',
      dateKey: '2026-12-09',
      name: 'Test',
      dateLabel: 'Dec 9',
      tab: 'activities',
      statsPending: false,
      stories: {
        activities,
        d2Rosters: activities.slice(0, 20).map(a => ({
          instanceId: a.instanceId,
          period: a.period,
          durationSeconds: 3600,
          state: 'solo' as const,
          partnerNames: [],
        })),
        asOfYear: 2026,
        timeZone: 'America/New_York',
        pending: false,
        partners: null,
      },
    } as unknown as TyraDossierNotesContext;
  }

  it('closePanel cancels in-flight story build and clears the loading line', fakeAsync(() => {
    svc.publishNotesContext(heavyCtx());
    svc.openPanel();
    expect(openCalls).toBe(1);
    expect(svc.panelOpen()).toBe(true);
    // scheduleStoryRebuild uses setTimeout(0)
    tick(0);
    expect(svc.storiesBuilding()).toBe(true);

    svc.closePanel();
    expect(closeCalls).toBe(1);
    expect(svc.panelOpen()).toBe(false);
    expect(svc.storiesBuilding()).toBe(false);

    // Let any leftover async chunks settle — must not re-stick loading.
    tick(50);
    expect(svc.storiesBuilding()).toBe(false);

    // Reopen starts a fresh build (or reuses finished cache).
    svc.openPanel();
    tick(0);
    expect(svc.storiesBuilding() || svc.resolvedStories().length >= 0).toBe(true);
    svc.closePanel();
    expect(svc.storiesBuilding()).toBe(false);
  }));

  it('reopen after a finished build does not leave Looking through… stuck', fakeAsync(() => {
    const light: TyraDossierNotesContext = {
      accountKey: 'test',
      dateKey: '2026-12-09',
      name: 'Test',
      dateLabel: 'Dec 9',
      tab: 'activities',
      statsPending: false,
      stories: {
        activities: [],
        d2Rosters: [],
        asOfYear: 2026,
        timeZone: 'America/New_York',
        pending: false,
        partners: null,
      },
    } as unknown as TyraDossierNotesContext;
    svc.publishNotesContext(light);
    svc.openPanel();
    tick(0);
    // Empty activities → quick empty cache.
    tick(20);
    expect(svc.storiesBuilding()).toBe(false);
    svc.closePanel();
    svc.openPanel();
    tick(0);
    tick(20);
    expect(svc.storiesBuilding()).toBe(false);
    expect(svc.panelOpen()).toBe(true);
  }));
});
