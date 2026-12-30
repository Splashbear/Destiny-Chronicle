import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  inject,
} from '@angular/core';
import type { FireteamPartnerRow } from '../../services/fireteam-stats.service';
import { UiI18nService } from '../../services/ui-i18n.service';
import type { PlayedWithAccountChoice } from '../../utils/played-with-accounts';
import { PlayedWithComponent } from './played-with.component';

export type PlayedWithViewMode = 'D2' | 'D1' | 'both';

@Component({
  selector: 'app-played-with-tab',
  standalone: true,
  imports: [CommonModule, PlayedWithComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="space-y-4 max-w-full overflow-x-hidden">
      @if (hasD2 && hasD1) {
        <div
          class="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-900/80 border border-slate-700/80"
          role="group"
          aria-label="Played With game view">
          <button
            type="button"
            data-pw-mode="D2"
            class="inline-flex items-center justify-center min-h-[44px] px-4 rounded-md text-xs sm:text-sm font-medium transition-colors"
          [ngClass]="viewMode === 'D2'
            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
            : 'text-slate-300 hover:text-white hover:bg-slate-800/80 border border-transparent'"
            [attr.aria-pressed]="viewMode === 'D2'"
            (click)="setViewMode('D2')">
            Destiny 2
          </button>
          <button
            type="button"
            data-pw-mode="D1"
            class="inline-flex items-center justify-center min-h-[44px] px-4 rounded-md text-xs sm:text-sm font-medium transition-colors"
          [ngClass]="viewMode === 'D1'
            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
            : 'text-slate-300 hover:text-white hover:bg-slate-800/80 border border-transparent'"
            [attr.aria-pressed]="viewMode === 'D1'"
            (click)="setViewMode('D1')">
            Destiny 1
          </button>
          <button
            type="button"
            data-pw-mode="both"
            class="hidden lg:inline-flex items-center justify-center min-h-[44px] px-4 rounded-md text-xs sm:text-sm font-medium transition-colors"
          [ngClass]="viewMode === 'both'
            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
            : 'text-slate-300 hover:text-white hover:bg-slate-800/80 border border-transparent'"
            [attr.aria-pressed]="viewMode === 'both'"
            (click)="setViewMode('both')">
            Side-by-Side
          </button>
        </div>
      }
    
      @if (!hasD2 && !hasD1) {
        <p class="text-sm text-slate-400">
          {{ uiI18n.t('playedWith.d2Only') }}
        </p>
      }
    
      @if (hasD2 || hasD1) {
        <div
          [ngClass]="isSideBySide ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 min-w-0' : 'min-w-0'">
          @if (hasD2 && d2Mounted) {
            <div
              class="min-w-0"
              data-pw-panel="D2"
              [class.hidden]="!showD2">
              @if (isSideBySide) {
                <h3 class="text-sm font-semibold text-slate-200 mb-3 min-h-[44px] flex items-center">
                  Destiny 2
                </h3>
              }
              <app-played-with
                [accounts]="d2Accounts"
                [accountKeys]="accountKeys"
                [partnerLookupKey]="partnerLookupKey"
                [otherGamePartners]="d1Partners"
                game="D2"
                (partnersReady)="d2PartnersReady.emit()"
              (partnersLoaded)="onD2PartnersLoaded($event)"></app-played-with>
            </div>
          }
          @if (hasD1 && d1Mounted) {
            <div
              class="min-w-0"
              data-pw-panel="D1"
              [class.hidden]="!showD1">
              @if (isSideBySide) {
                <h3 class="text-sm font-semibold text-slate-200 mb-3 min-h-[44px] flex items-center">
                  {{ uiI18n.t('playedWith.d1Heading') }}
                </h3>
              }
              <app-played-with
                [accounts]="d1Accounts"
                [accountKeys]="accountKeys"
                [otherGamePartners]="d2Partners"
                game="D1"
              (partnersLoaded)="onD1PartnersLoaded($event)"></app-played-with>
            </div>
          }
        </div>
      }
    </div>
    `,
})
export class PlayedWithTabComponent implements OnChanges {
  readonly uiI18n = inject(UiI18nService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() d2Accounts: PlayedWithAccountChoice[] = [];
  @Input() d1Accounts: PlayedWithAccountChoice[] = [];
  @Input() accountKeys: string[] = [];
  @Input() partnerLookupKey = '';
  @Output() d2PartnersReady = new EventEmitter<void>();

  viewMode: PlayedWithViewMode = 'D2';
  d2Mounted = false;
  d1Mounted = false;
  d2Partners: FireteamPartnerRow[] = [];
  d1Partners: FireteamPartnerRow[] = [];

  get hasD2(): boolean {
    return (this.d2Accounts?.length || 0) > 0;
  }

  get hasD1(): boolean {
    return (this.d1Accounts?.length || 0) > 0;
  }

  get isSideBySide(): boolean {
    return this.hasD2 && this.hasD1 && this.viewMode === 'both';
  }

  get showD2(): boolean {
    return this.hasD2 && (!this.hasD1 || this.viewMode === 'D2' || this.viewMode === 'both');
  }

  get showD1(): boolean {
    return this.hasD1 && (!this.hasD2 || this.viewMode === 'D1' || this.viewMode === 'both');
  }

  ngOnChanges(): void {
    if (!this.hasD2) {
      this.d2Mounted = false;
      this.d2Partners = [];
    }
    if (!this.hasD1) {
      this.d1Mounted = false;
      this.d1Partners = [];
    }

    if (this.hasD2 && !this.hasD1) {
      this.viewMode = 'D2';
    } else if (!this.hasD2 && this.hasD1) {
      this.viewMode = 'D1';
    }

    if (this.showD2) this.d2Mounted = true;
    if (this.showD1) this.d1Mounted = true;
  }

  setViewMode(mode: PlayedWithViewMode): void {
    if (mode === 'both' && (!this.hasD2 || !this.hasD1)) return;
    if (mode === 'D2' && !this.hasD2) return;
    if (mode === 'D1' && !this.hasD1) return;
    this.viewMode = mode;
    if (this.showD2) this.d2Mounted = true;
    if (this.showD1) this.d1Mounted = true;
    this.cdr.markForCheck();
  }

  onD2PartnersLoaded(rows: FireteamPartnerRow[]): void {
    this.d2Partners = rows || [];
    this.cdr.markForCheck();
  }

  onD1PartnersLoaded(rows: FireteamPartnerRow[]): void {
    this.d1Partners = rows || [];
    this.cdr.markForCheck();
  }
}
