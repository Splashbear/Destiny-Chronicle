import { Component, Input, Output, EventEmitter, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AssetUrlService } from '../../services/asset-url.service';
import { ActivityIconService } from '../../services/activity-icon.service';
import { ActivityStore } from '../../core/state/activity.store';

export interface AccountCardPlatformStats {
  accountKey: string;
  platform: string;
  totalTime: number;
  totalActivities: number;
  totalSeals: number;
  game: 'D1' | 'D2';
  emblemBackground?: string;
  emblemIcon?: string;
  displayName?: string;
  className?: string;
  lightLevel?: number;
}

@Component({
  selector: 'app-account-card-grid',
  standalone: true,
  imports: [CommonModule],
  styles: [
    `
      .account-card-grid {
        display: grid;
        /* auto-fit collapses empty tracks so N cards stretch across the row */
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
        width: 100%;
      }
    `,
  ],
  template: `
    <div *ngIf="displayStats.length > 0" class="platform-breakdown">
      <p *ngIf="hint" class="text-sm text-slate-300 mb-2">{{ hint }}</p>
      <div class="account-card-grid gap-4"
           (click)="onGridClick($event)"
           (keydown)="onGridKey($event)">
        <div *ngFor="let plat of displayStats; trackBy: trackAccount"
             class="emblem-card relative rounded-lg overflow-hidden shadow-lg h-28 cursor-pointer transition-all duration-200 hover:ring-2 hover:ring-yellow-400/80"
             [class.ring-2]="selectedAccountKeys?.has(plat.accountKey)"
             [class.ring-yellow-400]="selectedAccountKeys?.has(plat.accountKey)"
             [class.opacity-90]="selectedAccountKeys && selectedAccountKeys.size > 0 && !selectedAccountKeys.has(plat.accountKey)"
             role="button"
             tabindex="0"
             [attr.data-account-key]="plat.accountKey"
             [attr.aria-pressed]="selectedAccountKeys?.has(plat.accountKey)"
             [attr.aria-label]="'Filter by ' + (plat.displayName || plat.platform) + ' ' + plat.platform + ' ' + plat.game">
          <img *ngIf="plat.emblemBackground" [src]="resolveBungie(plat.emblemBackground)" class="absolute inset-0 w-full h-full object-cover" alt="emblem bg" />
          <div class="absolute inset-0 bg-black/60"></div>
          <div class="absolute bottom-0 left-0 right-0 p-3 flex flex-col gap-0.5 z-10">
            <div class="flex items-center justify-between">
              <span class="text-slate-100 font-bold truncate">{{ plat.displayName || plat.platform }}</span>
              <img *ngIf="plat.emblemIcon" [src]="resolveBungie(plat.emblemIcon)" class="w-6 h-6 rounded-full border border-slate-300" alt="emblem icon" />
            </div>
            <div class="flex items-center gap-2 text-slate-300 text-sm">
              <img [src]="getPlatformIconUrl(getPlatformId(plat.platform))" class="w-4 h-4" alt="platform icon" />
              <img [src]="getGameIconUrl(plat.game)" class="w-4 h-4 object-contain" alt="game" />
              <span>{{ plat.platform }}</span>
              <span *ngIf="plat.className">· {{ plat.className }}</span>
              <span>· {{ plat.lightLevel || '—' }}</span>
            </div>
            <div class="text-yellow-300 font-mono text-sm"
                 title="Bungie character playtime, including orbit, Tower, and social spaces">
              <span class="text-[10px] uppercase tracking-wide text-yellow-200/80 mr-1">Bungie playtime</span>{{ displayPending ? '—' : formatDuration(plat.totalTime) }}
            </div>
            <div class="text-xs text-slate-400">{{ displayPending ? '—' : plat.totalActivities }} activities<span *ngIf="plat.game === 'D2'"> · {{ (displayPending || sealsPending) ? '—' : plat.totalSeals }} seals</span></div>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class AccountCardGridComponent {
  private readonly activityStore = inject(ActivityStore);

  @Input() perPlatformStats: AccountCardPlatformStats[] = [];
  @Input() selectedAccountKeys: Set<string> | null = null;
  @Input() hint: string | null = null;
  /** While true, show placeholders instead of 0 for count/time. */
  @Input() statsPending = false;
  /** True while D2 title/seal totals are not ready — never flash 0 seals. */
  @Input() sealsPending = false;
  @Output() accountKeyToggle = new EventEmitter<string>();

  constructor(
    private assetUrl: AssetUrlService,
    private activityIcons: ActivityIconService,
  ) {}

  /** Prefer ActivityStore when accounts are selected (CODE_CLEANUP_SPEC Step 3). */
  get displayStats(): AccountCardPlatformStats[] {
    if (this.activityStore.selectedPlayerCount() > 0) {
      const fromStore = this.activityStore.perPlatformStats();
      if (fromStore.length > 0) {
        return fromStore as AccountCardPlatformStats[];
      }
    }
    return this.perPlatformStats || [];
  }

  get displayPending(): boolean {
    if (this.activityStore.selectedPlayerCount() > 0) {
      return this.activityStore.statsPending();
    }
    return this.statsPending;
  }

  getGameIconUrl(game: 'D1' | 'D2'): string {
    return this.activityIcons.getGameIconPath(game);
  }

  resolveBungie(path: string | undefined): string {
    return path ? this.assetUrl.resolve(path) : '';
  }

  trackAccount(_index: number, plat: AccountCardPlatformStats): string {
    return plat.accountKey;
  }

  onGridClick(event: Event): void {
    const key = (event.target as HTMLElement | null)?.closest?.('[data-account-key]')?.getAttribute('data-account-key');
    if (key) {
      this.accountKeyToggle.emit(key);
    }
  }

  onGridKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const key = (event.target as HTMLElement | null)?.closest?.('[data-account-key]')?.getAttribute('data-account-key');
    if (!key) {
      return;
    }
    event.preventDefault();
    this.accountKeyToggle.emit(key);
  }

  private pad(n: number): string {
    return n.toString().padStart(2, '0');
  }

  formatDuration(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${this.pad(m)}m`;
    if (m > 0) return `${m}m ${this.pad(s)}s`;
    return `${s}s`;
  }

  getPlatformId(platform: string): number {
    switch (platform.toLowerCase()) {
      case 'xbox': return 1;
      case 'playstation': return 2;
      case 'steam': return 3;
      case 'battle.net': return 4;
      case 'stadia': return 5;
      case 'epic': return 6;
      default: return 1;
    }
  }

  getPlatformIconUrl(membershipType: number): string {
    switch (membershipType) {
      case 1: return 'assets/icons/platforms/xbox.png';
      case 2: return 'assets/icons/platforms/ps.png';
      case 3: return 'assets/icons/platforms/steam.png';
      case 4: return 'assets/icons/platforms/blizzard.svg';
      case 5: return 'assets/icons/platforms/stadia.png';
      case 6: return 'assets/icons/platforms/egs.png';
      default: return 'assets/icons/platforms/xbox.png';
    }
  }
}
