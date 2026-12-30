import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Input, OnDestroy, ViewChild, inject } from '@angular/core';
import { exportCardElementToPng } from '../../utils/export-card-image';
import type { GuardianAnniversaryCard } from '../../utils/guardian-anniversary-card';

@Component({
  selector: 'app-guardian-anniversary-card',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (card) {
      <section
        #cardEl
        class="destiny-surface-panel rounded-xl p-4 sm:p-5 border border-slate-700/80 mb-5 overflow-x-hidden"
        aria-label="Guardian Anniversary Card">
        <div class="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div class="flex items-center gap-3 min-w-0">
            <img
              src="assets/icons/destiny/destiny.svg"
              alt=""
              aria-hidden="true"
              class="w-7 h-7 shrink-0 opacity-90" />
              <div class="min-w-0">
                <div class="text-[11px] uppercase tracking-wider text-slate-400">Guardian Anniversary</div>
                <h3 class="text-base sm:text-lg font-semibold text-white truncate">{{ card.title }}</h3>
              </div>
            </div>
            <button
              type="button"
              data-card-export-ignore
              class="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-slate-100 transition-colors disabled:opacity-60"
              [disabled]="exporting"
              (click)="onCopyCard()">
              {{ buttonLabel }}
            </button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            @for (fd of card.firstDays; track fd) {
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">
                  First day in Destiny {{ fd.game === 'D1' ? '1' : '2' }}
                </div>
                <div class="text-sm font-semibold text-amber-200 mt-0.5">{{ fd.dateLabel }}</div>
                <div class="text-xs text-slate-300 truncate mt-0.5" [attr.title]="fd.activityName">{{ fd.activityName }}</div>
              </div>
            }
            @if (card.totalActivities !== null) {
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Total Activities</div>
                <div class="text-sm font-semibold text-white mt-0.5">{{ card.totalActivities | number }}</div>
                <div class="text-xs text-slate-400 mt-0.5">{{ card.games.join(' · ') }}</div>
              </div>
            }
            @if (card.timeInActivitiesLabel) {
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Time in activities</div>
                <div class="text-sm font-semibold text-white mt-0.5" [attr.data-career-active-seconds]="card.timeInActivitiesSeconds">{{ card.timeInActivitiesLabel }}</div>
                <div class="text-xs text-slate-400 mt-0.5">Activity reports only</div>
              </div>
            }
            @if (card.guardianFirstsCount > 0 || card.earliestRaidDungeonFirst) {
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Guardian Firsts</div>
                <div class="text-sm font-semibold text-white mt-0.5">{{ card.guardianFirstsCount | number }}</div>
                @if (card.earliestRaidDungeonFirst; as ef) {
                  <div
                    class="text-xs text-slate-300 truncate mt-0.5"
                    [attr.title]="ef.name + ' · ' + ef.dateLabel">
                    Earliest {{ ef.type }}: {{ ef.name }} ({{ ef.dateLabel }})
                  </div>
                }
              </div>
            }
            @if (card.biggestDay; as bd) {
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Biggest single day</div>
                <div class="text-sm font-semibold text-white mt-0.5">{{ bd.dateLabel }}</div>
                <div class="text-xs text-slate-300 mt-0.5">
                  {{ bd.durationLabel }}@if (bd.game !== 'both') {
                  <span> · {{ bd.game }}</span>
                }
              </div>
            </div>
          }
          @if (card.topEra; as era) {
            <div class="destiny-modal-section rounded-lg p-3 min-w-0">
              <div class="text-[11px] uppercase tracking-wide text-slate-400">Top era ({{ era.game }})</div>
              <div class="text-sm font-semibold text-white truncate mt-0.5" [attr.title]="era.eraName">{{ era.eraName }}</div>
              <div class="text-xs text-slate-300 truncate mt-0.5" [attr.title]="era.label">
                {{ era.activityName }} · {{ era.hoursLabel }}
              </div>
            </div>
          }
          @if (card.topPartner; as partner) {
            <div class="destiny-modal-section rounded-lg p-3 min-w-0">
              <div class="text-[11px] uppercase tracking-wide text-slate-400">Top Played With</div>
              <div class="text-sm font-semibold text-white truncate mt-0.5" [attr.title]="partner.displayName">
                {{ partner.displayName }}
              </div>
              <div class="text-xs text-slate-300 mt-0.5">
                {{ partner.activitiesTogether | number }} {{ partner.activitiesTogether === 1 ? 'game' : 'games' }}@if (partner.timeTogetherLabel) {
                <span> · {{ partner.timeTogetherLabel }}</span>
              }
            </div>
          </div>
        }
      </div>
      <div class="mt-3 text-[10px] text-slate-500 flex items-center justify-between gap-2">
        <span>destinychronicle.com · verified activity history</span>
        @if (card.timeInActivitiesAtLeast) {
          <span>Some runs hit the 32,767 s API cap</span>
        }
      </div>
    </section>
    }
    `,
})
export class GuardianAnniversaryCardComponent implements OnDestroy {
  @Input() card: GuardianAnniversaryCard | null = null;
  @ViewChild('cardEl') private cardEl?: ElementRef<HTMLElement>;

  private readonly cdr = inject(ChangeDetectorRef);
  exporting = false;
  status: 'idle' | 'copied' | 'downloaded' | 'error' = 'idle';
  private resetTimer: ReturnType<typeof setTimeout> | null = null;

  get buttonLabel(): string {
    if (this.exporting) return 'Exporting…';
    if (this.status === 'copied') return 'Copied card';
    if (this.status === 'downloaded') return 'Downloaded PNG';
    if (this.status === 'error') return 'Export failed';
    return 'Copy card';
  }

  async onCopyCard(): Promise<void> {
    const el = this.cardEl?.nativeElement;
    if (!el || this.exporting || !this.card) return;
    this.exporting = true;
    this.status = 'idle';
    this.cdr.markForCheck();
    try {
      const safeTitle = this.card.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'guardian';
      this.status = await exportCardElementToPng(el, `destiny-chronicle-anniversary-${safeTitle}`);
    } catch (err) {
      console.error('[card-export] Guardian Anniversary export failed', err);
      this.status = 'error';
    } finally {
      this.exporting = false;
      this.cdr.markForCheck();
      if (this.resetTimer) clearTimeout(this.resetTimer);
      this.resetTimer = setTimeout(() => {
        this.status = 'idle';
        this.cdr.markForCheck();
      }, 2500);
    }
  }

  ngOnDestroy(): void {
    if (this.resetTimer) clearTimeout(this.resetTimer);
  }
}
