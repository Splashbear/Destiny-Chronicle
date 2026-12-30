import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { exportCardElementToPng } from '../../utils/export-card-image';
import type { SharedChronicleCard } from '../../utils/shared-chronicle-card';

@Component({
  selector: 'app-shared-chronicle-card',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (card) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-sm overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label="Shared Chronicle Card"
        (click)="onBackdropClick($event)">
        <section
          #cardEl
          class="destiny-surface-panel rounded-xl p-4 sm:p-5 border border-slate-700/80 w-full max-w-lg overflow-x-hidden shadow-2xl my-auto">
          <div class="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div class="flex items-center gap-3 min-w-0 flex-1">
              <img
                src="assets/icons/destiny/destiny.svg"
                alt=""
                aria-hidden="true"
                class="w-7 h-7 shrink-0 opacity-90" />
                <div class="min-w-0">
                  <div class="text-[11px] uppercase tracking-wider text-slate-400">
                    Shared Chronicle · {{ card.gameLabel }}
                  </div>
                  <h3 class="text-base sm:text-lg font-semibold text-white break-words">
                    {{ card.playerLabel }} <span class="text-slate-400 font-normal">&amp;</span> {{ card.partnerName }}
                  </h3>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0" data-card-export-ignore>
                <button
                  type="button"
                  data-card-export-ignore
                  class="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-slate-100 transition-colors disabled:opacity-60"
                  [disabled]="exporting"
                  (click)="onCopyCard()">
                  {{ buttonLabel }}
                </button>
                <button
                  type="button"
                  data-card-export-ignore
                  aria-label="Close Shared Chronicle card"
                  class="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-600 text-slate-200 text-sm transition-colors"
                  (click)="close.emit()">
                  ✕
                </button>
              </div>
            </div>
            @if (card.rankLabel) {
              <div class="mb-3">
                <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/15 text-amber-200 border border-amber-400/30">
                  {{ card.rankLabel }}
                </span>
              </div>
            }
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Games together</div>
                <div class="text-lg font-semibold text-white mt-0.5 font-mono">
                  {{ card.activitiesTogether | number }}
                </div>
              </div>
              <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400">Time together</div>
                <div class="text-lg font-semibold text-white mt-0.5 font-mono">
                  {{ card.timeTogether }}
                </div>
              </div>
            </div>
            @if (card.firstPlayedTogether || card.lastPlayedTogether) {
              <div class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                @if (card.firstPlayedTogether; as first) {
                  <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                    <div class="text-[11px] uppercase tracking-wide text-slate-400">First played together</div>
                    <div class="text-sm font-semibold text-amber-200 mt-0.5">{{ first.label }}</div>
                    <button
                      type="button"
                      data-card-export-ignore
                      data-shared-game="first"
                      class="mt-1.5 inline-flex items-center min-h-[44px] px-2.5 -ml-2.5 rounded text-xs font-medium text-amber-300 hover:text-amber-200 hover:bg-slate-800/70 underline underline-offset-2 transition-colors"
                      (click)="openGame.emit('first')">
                      Open first game
                    </button>
                  </div>
                }
                @if (card.lastPlayedTogether; as last) {
                  <div class="destiny-modal-section rounded-lg p-3 min-w-0">
                    <div class="text-[11px] uppercase tracking-wide text-slate-400">Last played together</div>
                    <div class="text-sm font-semibold text-amber-200 mt-0.5">{{ last.label }}</div>
                    <button
                      type="button"
                      data-card-export-ignore
                      data-shared-game="last"
                      class="mt-1.5 inline-flex items-center min-h-[44px] px-2.5 -ml-2.5 rounded text-xs font-medium text-amber-300 hover:text-amber-200 hover:bg-slate-800/70 underline underline-offset-2 transition-colors"
                      (click)="openGame.emit('last')">
                      Open last game
                    </button>
                  </div>
                }
              </div>
            }
            @if (card.spanLabel) {
              <div class="mt-3 destiny-modal-section rounded-lg px-3 py-2 text-xs text-slate-300">
                <span class="text-slate-400 uppercase tracking-wide text-[11px] mr-1.5">Span</span>
                <span class="font-medium text-white">{{ card.spanLabel }}</span>
              </div>
            }
            @if (card.crossGameSummary; as cg) {
              <div class="mt-3 destiny-modal-section rounded-lg p-3 min-w-0 border border-amber-400/25">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <span class="text-[11px] uppercase tracking-wider font-semibold text-amber-200">
                    Combined D1 + D2
                  </span>
                  <span class="text-[10px] uppercase tracking-wide text-slate-400">
                    Verified link
                  </span>
                </div>
                @if (cg.combined.earliestDate && cg.combined.earliestGame) {
                  <p class="text-xs text-slate-200 mb-2">
                    First played together:
                    <span class="font-semibold text-amber-200">{{ cg.combined.earliestDate.label }}</span>
                    in {{ cg.combined.earliestGame }}
                  </p>
                }
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3 text-xs">
                  <div class="rounded bg-slate-900/60 px-2.5 py-1.5 min-w-0">
                    <div class="text-[10px] uppercase tracking-wide text-slate-400">Total games</div>
                    <div class="font-semibold text-white font-mono">{{ cg.combined.totalActivities | number }}</div>
                  </div>
                  <div class="rounded bg-slate-900/60 px-2.5 py-1.5 min-w-0">
                    <div class="text-[10px] uppercase tracking-wide text-slate-400">Total time</div>
                    <div class="font-semibold text-white font-mono">{{ cg.combined.totalTime }}</div>
                  </div>
                  @if (cg.combined.spanLabel) {
                    <div class="rounded bg-slate-900/60 px-2.5 py-1.5 min-w-0 col-span-2 sm:col-span-1">
                      <div class="text-[10px] uppercase tracking-wide text-slate-400">Full span</div>
                      <div class="font-semibold text-white truncate" [attr.title]="cg.combined.spanLabel">{{ cg.combined.spanLabel }}</div>
                    </div>
                  }
                </div>
                <ul class="space-y-1.5 text-xs border-t border-slate-700/60 pt-2">
                  @for (row of [cg.d1, cg.d2]; track row) {
                    <li class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 min-w-0">
                      <span class="text-slate-200 font-medium min-w-0">
                        {{ row.gameLabel }}
                        @if (altNamesLabel(row.matchedNames, card.partnerName); as alts) {
                          <span class="text-slate-400 font-normal">
                            ({{ alts }})
                          </span>
                        }
                      </span>
                      <span class="text-slate-300 font-mono shrink-0">
                        {{ row.activitiesTogether | number }} {{ row.activitiesTogether === 1 ? 'game' : 'games' }} · {{ row.timeTogether }}
                      </span>
                    </li>
                  }
                </ul>
              </div>
            }
            @if (card.perAccountRows.length > 0) {
              <div class="mt-3 destiny-modal-section rounded-lg p-3 min-w-0">
                <div class="text-[11px] uppercase tracking-wide text-slate-400 mb-2">By account</div>
                <ul class="space-y-1.5 text-xs">
                  @for (acct of card.perAccountRows; track acct) {
                    <li class="flex items-center justify-between gap-2 min-w-0">
                      <span class="text-slate-200 truncate" [attr.title]="acct.label">{{ acct.label }}</span>
                      <span class="text-slate-300 font-mono shrink-0">
                        {{ acct.activitiesTogether | number }} {{ acct.activitiesTogether === 1 ? 'game' : 'games' }} · {{ acct.timeTogether }}
                      </span>
                    </li>
                  }
                </ul>
              </div>
            }
            <div class="mt-3 text-[10px] text-slate-500 flex items-center justify-between gap-2">
              <span>destinychronicle.com · verified activity history</span>
            </div>
          </section>
        </div>
      }
    `,
})
export class SharedChronicleCardComponent implements OnDestroy {
  @Input() card: SharedChronicleCard | null = null;
  @Output() close = new EventEmitter<void>();
  @Output() openGame = new EventEmitter<'first' | 'last'>();
  @ViewChild('cardEl') private cardEl?: ElementRef<HTMLElement>;

  private readonly cdr = inject(ChangeDetectorRef);
  exporting = false;
  status: 'idle' | 'copied' | 'downloaded' | 'error' = 'idle';
  private resetTimer: ReturnType<typeof setTimeout> | null = null;

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.card) {
      this.close.emit();
    }
  }

  onBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      this.close.emit();
    }
  }

  get buttonLabel(): string {
    if (this.exporting) return 'Exporting…';
    if (this.status === 'copied') return 'Copied card';
    if (this.status === 'downloaded') return 'Downloaded PNG';
    if (this.status === 'error') return 'Export failed';
    return 'Copy card';
  }

  altNamesLabel(matchedNames: ReadonlyArray<string>, primaryName: string): string {
    const primary = String(primaryName || '').trim().toLowerCase();
    const alts = (matchedNames || [])
      .map(n => String(n || '').trim())
      .filter(n => n && n.toLowerCase() !== primary);
    return alts.join(', ');
  }

  async onCopyCard(): Promise<void> {
    const el = this.cardEl?.nativeElement;
    if (!el || this.exporting || !this.card) return;
    this.exporting = true;
    this.status = 'idle';
    this.cdr.markForCheck();
    try {
      const slug = (s: string) =>
        s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'guardian';
      const filename = `destiny-chronicle-shared-${this.card.game.toLowerCase()}-${slug(this.card.partnerName)}`;
      this.status = await exportCardElementToPng(el, filename);
    } catch (err) {
      console.error('[card-export] Shared Chronicle export failed', err);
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
