import { Component, Input, Output, EventEmitter, inject, ChangeDetectionStrategy } from '@angular/core';

import { AssetUrlService } from '../../services/asset-url.service';
import { ActivityIconService } from '../../services/activity-icon.service';
import { ActivityStore } from '../../core/state/activity.store';

export interface AccountCardPlatformStats {
  accountKey: string;
  platform: string;
  totalTime: number;
  totalActivities: number;
  activityCountLoaded?: boolean;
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
  imports: [],
  styles: [
    `
      .account-card-grid {
        display: grid;
        /* auto-fit collapses empty tracks so N cards stretch across the row */
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
        width: 100%;
      }
      /* Bungie emblem banners are 474x96. Keep that strip even if the image fails. */
      .emblem-banner {
        position: relative;
        width: 100%;
        aspect-ratio: 474 / 96;
        background: #1e293b;
        overflow: hidden;
      }
      .emblem-banner__image {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: fill;
        object-position: left top;
      }
      .emblem-banner__icon {
        position: absolute;
        left: 0;
        top: 0;
        height: 100%;
        width: auto;
        aspect-ratio: 1 / 1;
        object-fit: cover;
      }
      .emblem-banner__shade {
        position: absolute;
        inset: 0;
        background: linear-gradient(to top, rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.08));
        pointer-events: none;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (displayStats.length > 0) {
      <div class="platform-breakdown">
        @if (hint) {
          <p class="text-sm text-slate-300 mb-2">{{ hint }}</p>
        }
        <div class="account-card-grid gap-4"
          (click)="onGridClick($event)"
          (keydown)="onGridKey($event)">
          @for (plat of displayStats; track trackAccount($index, plat)) {
            <div
              class="emblem-card relative rounded-lg overflow-hidden shadow-lg cursor-pointer transition-all duration-200 hover:ring-2 hover:ring-yellow-400/80 bg-slate-950"
              [class.ring-2]="selectedAccountKeys?.has(plat.accountKey)"
              [class.ring-yellow-400]="selectedAccountKeys?.has(plat.accountKey)"
              [class.opacity-90]="selectedAccountKeys && selectedAccountKeys.size > 0 && !selectedAccountKeys.has(plat.accountKey)"
              role="button"
              tabindex="0"
              [attr.data-account-key]="plat.accountKey"
              [attr.aria-pressed]="selectedAccountKeys?.has(plat.accountKey)"
              [attr.aria-label]="'Filter by ' + (plat.displayName || plat.platform) + ' ' + plat.platform + ' ' + plat.game">
              <div class="emblem-banner">
                @if (plat.emblemBackground) {
                  <img
                    [src]="resolveBungie(plat.emblemBackground)"
                    class="emblem-banner__image"
                    alt="emblem bg"
                    (error)="hideBrokenImage($event)"
                    (load)="showLoadedImage($event)" />
                }
                <div class="emblem-banner__shade"></div>
                @if (plat.emblemIcon) {
                  <img
                    [src]="resolveBungie(plat.emblemIcon)"
                    class="emblem-banner__icon"
                    alt="emblem icon"
                    (error)="hideBrokenImage($event)"
                    (load)="showLoadedImage($event)" />
                }
              </div>
              <div class="p-3 flex flex-col gap-0.5">
                <div class="flex items-center justify-between">
                  <span class="text-slate-100 font-bold truncate">{{ plat.displayName || plat.platform }}</span>
                </div>
                <div class="flex items-center gap-2 text-slate-300 text-sm">
                  <img [src]="getPlatformIconUrl(getPlatformId(plat.platform))" class="w-4 h-4" alt="platform icon" />
                  <img [src]="getGameIconUrl(plat.game)" class="w-4 h-4 object-contain" alt="game" />
                  <span>{{ plat.platform }}</span>
                  @if (plat.className) {
                    <span>· {{ plat.className }}</span>
                  }
                  <span>· {{ plat.lightLevel || '—' }}</span>
                </div>
                <div class="text-yellow-300 font-mono text-sm"
                  title="Bungie character playtime, including orbit, Tower, and social spaces">
                  <span class="text-[10px] uppercase tracking-wide text-yellow-200/80 mr-1">Bungie playtime</span>{{ displayPending || plat.activityCountLoaded === false ? '—' : formatDuration(plat.totalTime) }}
                </div>
                <div class="text-xs text-slate-400">{{ displayPending || plat.activityCountLoaded === false ? '—' : plat.totalActivities }} activities@if (plat.game === 'D2') {
                  <span> · {{ (displayPending || sealsPending) ? '—' : plat.totalSeals }} seals</span>
                }</div>
              </div>
            </div>
          }
        </div>
      </div>
    }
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

  /** Keep the reserved banner box when a Bungie image 404s. */
  hideBrokenImage(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img) {
      img.style.display = 'none';
    }
  }

  /** The same card node is reused, so a later successful load must show the image again. */
  showLoadedImage(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img) {
      img.style.display = '';
    }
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
