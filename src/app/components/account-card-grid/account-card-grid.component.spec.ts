import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AccountCardGridComponent, AccountCardPlatformStats } from './account-card-grid.component';
import { ActivityStore } from '../../core/state/activity.store';
import { AssetUrlService } from '../../services/asset-url.service';
import { ActivityIconService } from '../../services/activity-icon.service';

describe('AccountCardGridComponent playtime placeholder', () => {
  let fixture: ComponentFixture<AccountCardGridComponent>;

  function card(partial: Partial<AccountCardPlatformStats>): AccountCardPlatformStats {
    return {
      accountKey: 'D2|test',
      platform: 'Steam',
      totalTime: 0,
      totalActivities: 0,
      totalSeals: 0,
      game: 'D2',
      displayName: 'Guardian',
      ...partial,
    };
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AccountCardGridComponent],
      providers: [
        {
          provide: ActivityStore,
          useValue: {
            selectedPlayerCount: () => 0,
            perPlatformStats: () => [],
            statsPending: () => false,
          },
        },
        { provide: AssetUrlService, useValue: { resolve: (path: string) => path } },
        {
          provide: ActivityIconService,
          useValue: {
            getGameIconPath: () => 'assets/icons/game.png',
            getPlatformIconPath: () => 'assets/icons/platform.png',
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AccountCardGridComponent);
  });

  function playtimeText(): string {
    return fixture.nativeElement.querySelector('.text-yellow-300')?.textContent ?? '';
  }

  it('shows a dash for Bungie playtime when the character list failed to load', () => {
    fixture.componentInstance.statsPending = false;
    fixture.componentInstance.perPlatformStats = [
      card({ totalTime: 0, totalActivities: 0, activityCountLoaded: false }),
    ];
    fixture.detectChanges();

    expect(playtimeText()).toContain('—');
    expect(playtimeText()).not.toContain('0s');
    expect(fixture.nativeElement.textContent).toContain('— activities');
  });

  it('shows Bungie playtime once the character list and activity count are loaded', () => {
    fixture.componentInstance.statsPending = false;
    fixture.componentInstance.perPlatformStats = [
      card({ totalTime: 3661, totalActivities: 4, activityCountLoaded: true }),
    ];
    fixture.detectChanges();

    expect(playtimeText()).toContain('1h 01m');
    expect(playtimeText()).not.toContain('—');
  });
});
