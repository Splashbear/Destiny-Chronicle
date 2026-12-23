import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { FireteamStatsService } from '../../services/fireteam-stats.service';
import { TextViewService } from '../../services/text-view.service';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { FIRSTS_HOST } from './firsts-host.token';
import { FirstsTabComponent } from './firsts-tab.component';

describe('FirstsTabComponent.anniversaryCard', () => {
  function makeComponent(host: Record<string, any>): FirstsTabComponent {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: FIRSTS_HOST, useValue: host },
        { provide: TextViewService, useValue: { enabled: () => false } },
        { provide: TyraNarratorService, useValue: { enabled: () => false, inlineLine: () => null } },
        { provide: FireteamStatsService, useValue: { getLastKnownPartners: () => [] } },
      ],
    });
    return TestBed.runInInjectionContext(() => new FirstsTabComponent());
  }

  it('reads totalActivityCount and hides timeInActivitiesSeconds until totalActivityTimeLoaded is true', () => {
    const host: Record<string, any> = {
      selectedPlayers: [{ displayName: 'Guardian#1', game: 'D2', membershipId: '1' }],
      accountStats: {
        totalActivityCount: 28835,
        totalActivityTime: 0,
        totalActivityTimeLoaded: false,
        totalActivityTimeAtLeast: false,
      },
      perPlatformStats: [],
      guardianFirsts: [],
      careerActiveSecondsOrNull: null,
      careerActiveAtLeast: false,
    };
    const comp = makeComponent(host);

    const loadingCard = comp.anniversaryCard()!;
    expect(loadingCard.totalActivities).toBe(28835);
    expect(loadingCard.timeInActivitiesSeconds).toBeNull();
    expect(loadingCard.timeInActivitiesLabel).toBeNull();

    // Once loaded, memoization key updates and exposes timeInActivitiesSeconds + atLeast
    host['accountStats'] = {
      totalActivityCount: 28835,
      totalActivityTime: 30485194,
      totalActivityTimeLoaded: true,
      totalActivityTimeAtLeast: true,
    };
    host['careerActiveSecondsOrNull'] = 30485194;
    host['careerActiveAtLeast'] = true;
    const loadedCard = comp.anniversaryCard()!;
    expect(loadedCard.totalActivities).toBe(28835);
    expect(loadedCard.timeInActivitiesSeconds).toBe(30485194);
    expect(loadedCard.timeInActivitiesAtLeast).toBeTrue();
    expect(loadedCard.timeInActivitiesLabel).toContain('at least ');
  });
});
