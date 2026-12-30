
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  OnDestroy,
  Output,
  ViewChild,
  effect,
  inject,
} from '@angular/core';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { TyraLineComponent } from '../tyra-line/tyra-line.component';

/**
 * Tyra’s Notes panel (T1): bottom sheet ≤1024, popover ≥1025.
 * Switch inside is the only `dc-tyra-narrator` persistence path.
 */
@Component({
  selector: 'dc-tyra-notes-panel',
  standalone: true,
  imports: [TyraLineComponent],
  template: `
    @if (tyra.panelOpen()) {
      <div class="dc-tyra-notes"
        id="dc-tyra-notes-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-tyra-notes-title"
        (keydown)="onDialogKey($event)">
        <button type="button"
          class="dc-tyra-notes__backdrop"
          aria-label="Close Tyra’s notes"
        (click)="close()"></button>
        <div class="dc-tyra-notes__sheet"
          #sheet
          tabindex="-1">
          <div class="dc-tyra-notes__grab" aria-hidden="true"></div>
          <div class="dc-tyra-notes__head">
            <h2 id="dc-tyra-notes-title" class="dc-tyra-notes__title">Tyra’s notes</h2>
            <button type="button"
              class="dc-tyra-notes__close"
              aria-label="Close"
              (click)="close()">
              ×
            </button>
          </div>
          <label class="dc-tyra-notes__switch">
            <span class="dc-tyra-notes__switch-hit">
              <input type="checkbox"
                [checked]="tyra.enabled()"
                (change)="onSwitch($event)" />
              </span>
              <span>Show Tyra’s notes</span>
            </label>
            @if (statusText) {
              <p class="dc-tyra-notes__status" aria-live="polite">{{ statusText }}</p>
            }
            <ul class="dc-tyra-notes__list">
              @for (note of tyra.panelNotes(); track note) {
                <li>
                  <dc-tyra-line [text]="note.text"
                    [iconUrl]="tyra.iconUrl()"
                    [tappable]="!!note.tap"
                    (activated)="tyra.activateInsightTap(note.tap)"
                  size="body"></dc-tyra-line>
                </li>
              }
              @if (tyra.panelTellMeLine(); as told) {
                <li class="dc-tyra-notes__tell-line">
                  <dc-tyra-line [text]="told.text"
                    [iconUrl]="tyra.iconUrl()"
                    [tappable]="!!told.tap"
                    (activated)="tyra.activateInsightTap(told.tap)"
                  size="body"></dc-tyra-line>
                </li>
              }
              @if (tyra.panelStoryLoadingText(); as loading) {
                <li class="dc-tyra-notes__story">
                  <dc-tyra-line [text]="loading"
                    [iconUrl]="tyra.iconUrl()"
                  size="body"></dc-tyra-line>
                </li>
              }
              @if (tyra.panelStory(); as story) {
                <li class="dc-tyra-notes__story">
                  <dc-tyra-line [text]="story.text"
                    [iconUrl]="tyra.iconUrl()"
                    [tappable]="!!story.taps?.length"
                    (activated)="tyra.activateStoryTap(story)"
                  size="body"></dc-tyra-line>
                </li>
              }
            </ul>
            @if (tyra.enabled()) {
              <button type="button"
                class="dc-tyra-notes__tell"
                (click)="onTellMeSomething()">
                {{ tyra.tellMeSomethingLabel() }}
              </button>
            }
            @if (tyra.yearInReviewTeaser(); as yir) {
              <button type="button"
                class="dc-tyra-notes__yir-teaser"
                (click)="openYearInReview(yir.year)"
                [attr.aria-label]="yir.text">
                {{ yir.text }}
              </button>
            }
          </div>
        </div>
      }
    `,
  styles: [`
    .dc-tyra-notes {
      position: fixed;
      inset: 0;
      z-index: 60;
      pointer-events: none;
    }
    .dc-tyra-notes__backdrop {
      pointer-events: auto;
      position: absolute;
      left: 0;
      right: 0;
      top: 0;
      /* Keep bottom tab bar tappable; dim dossier only. */
      bottom: calc(56px + env(safe-area-inset-bottom, 0px));
      border: 0;
      padding: 0;
      background: rgba(6, 10, 18, 0.55);
      cursor: pointer;
    }
    .dc-tyra-notes__sheet {
      pointer-events: auto;
      position: absolute;
      left: 0;
      right: 0;
      bottom: calc(56px + env(safe-area-inset-bottom, 0px));
      max-height: min(52vh, 420px);
      overflow: auto;
      overscroll-behavior: contain;
      background: #0f1724;
      color: #e8eef6;
      border: 1px solid rgba(201, 162, 39, 0.45);
      border-bottom: 0;
      border-radius: 12px 12px 0 0;
      padding: 0.75rem 1rem 1rem;
      box-shadow: 0 -8px 28px rgba(0, 0, 0, 0.45);
    }
    .dc-tyra-notes__grab {
      width: 40px;
      height: 4px;
      border-radius: 999px;
      background: rgba(232, 238, 246, 0.25);
      margin: 0 auto 0.65rem;
    }
    .dc-tyra-notes__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-bottom: 0.65rem;
    }
    .dc-tyra-notes__title {
      margin: 0;
      font: 600 1.05rem/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #e4c04a;
    }
    .dc-tyra-notes__close {
      min-width: 44px;
      min-height: 44px;
      border: 1px solid rgba(201, 162, 39, 0.45);
      background: transparent;
      color: #e8eef6;
      font-size: 1.35rem;
      line-height: 1;
      cursor: pointer;
    }
    .dc-tyra-notes__switch {
      display: flex;
      align-items: center;
      gap: 0.65rem;
      min-height: 44px;
      margin: 0 0 0.5rem;
      font: 14px/1.3 system-ui, sans-serif;
      cursor: pointer;
    }
    /* Invisible 44×44 hit slop; visible check stays ~22px gold (desktop look unchanged). */
    .dc-tyra-notes__switch-hit {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 44px;
      min-height: 44px;
      flex-shrink: 0;
    }
    .dc-tyra-notes__switch input {
      width: 22px;
      height: 22px;
      margin: 0;
      accent-color: #e4c04a;
    }
    .dc-tyra-notes__status {
      margin: 0 0 0.65rem;
      font: 13px/1.35 system-ui, sans-serif;
      color: #b7c4d4;
    }
    .dc-tyra-notes__list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    .dc-tyra-notes__list li {
      margin: 0;
    }
    .dc-tyra-notes__story {
      margin-top: 0.25rem;
    }
    .dc-tyra-notes__story .dc-tyra-line__text,
    .dc-tyra-notes__list .dc-tyra-line__text {
      font-size: 16px;
      text-align: left;
    }
    .dc-tyra-notes__tell {
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.85rem;
      padding: 0.65rem 0.75rem;
      min-height: 44px;
      width: 100%;
      border: 1px solid rgba(201, 162, 39, 0.45);
      border-radius: 8px;
      background: transparent;
      color: #e4c04a;
      font: 600 0.92rem/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      cursor: pointer;
    }
    .dc-tyra-notes__tell:hover {
      border-color: rgba(201, 162, 39, 0.7);
      background: rgba(201, 162, 39, 0.08);
    }
    .dc-tyra-notes__yir-teaser {
      display: flex;
      align-items: center;
      margin-top: 0.85rem;
      padding: 0.65rem 0.75rem;
      min-height: 44px;
      width: 100%;
      border: 1px solid rgba(201, 162, 39, 0.35);
      border-radius: 8px;
      background: rgba(201, 162, 39, 0.08);
      color: #e4c04a;
      font: 600 0.92rem/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      text-align: left;
      cursor: pointer;
    }
    .dc-tyra-notes__yir-teaser:hover {
      border-color: rgba(201, 162, 39, 0.55);
      background: rgba(201, 162, 39, 0.14);
    }
    @media (min-width: 1025px) {
      .dc-tyra-notes__backdrop {
        inset: 0;
        bottom: 0;
        background: transparent;
      }
      .dc-tyra-notes__sheet {
        left: auto;
        right: max(1rem, env(safe-area-inset-right, 0px));
        top: 5.5rem;
        bottom: auto;
        width: min(360px, calc(100vw - 2rem));
        max-height: min(70vh, 480px);
        border-radius: 10px;
        border: 1px solid rgba(201, 162, 39, 0.45);
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
      }
      .dc-tyra-notes__grab { display: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      .dc-tyra-notes__sheet { transition: none; }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TyraNotesPanelComponent implements AfterViewInit, OnDestroy {
  readonly tyra = inject(TyraNarratorService);
  @Output() openYearInReviewYear = new EventEmitter<number>();
  @ViewChild('sheet') sheet?: ElementRef<HTMLElement>;
  statusText = '';
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private previouslyFocused: HTMLElement | null = null;

  constructor() {
    effect(() => {
      if (this.tyra.panelOpen()) {
        queueMicrotask(() => this.focusSheet());
      }
    });
  }

  ngAfterViewInit(): void {
    if (this.tyra.panelOpen()) this.focusSheet();
  }

  ngOnDestroy(): void {
    if (this.statusTimer) clearTimeout(this.statusTimer);
  }

  @HostListener('document:keydown', ['$event'])
  onDocKey(ev: KeyboardEvent): void {
    if (!this.tyra.panelOpen()) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.close();
    }
  }

  onDialogKey(ev: KeyboardEvent): void {
    if (ev.key !== 'Tab' || !this.sheet?.nativeElement) return;
    const root = this.sheet.nativeElement;
    const focusable = root.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (ev.shiftKey && active === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && active === last) {
      ev.preventDefault();
      first.focus();
    }
  }

  onSwitch(ev: Event): void {
    const checked = !!(ev.target as HTMLInputElement)?.checked;
    this.tyra.setEnabled(checked);
    this.statusText = checked ? 'Notes shown' : 'Notes hidden';
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.statusText = '';
    }, 1600);
  }

  onTellMeSomething(): void {
    // Picked insight/story is shown in the panel via tellMeLine / panelStory.
    this.tyra.tellMeSomething();
    this.statusText = '';
  }

  openYearInReview(year: number): void {
    this.openYearInReviewYear.emit(year);
    this.close();
  }

  close(): void {
    this.tyra.closePanel();
    const btn = document.getElementById('dc-tyra-notes-toggle') as HTMLElement | null;
    (this.previouslyFocused || btn)?.focus?.();
    this.previouslyFocused = null;
  }

  private focusSheet(): void {
    this.previouslyFocused = document.activeElement as HTMLElement | null;
    this.sheet?.nativeElement?.focus?.();
  }
}
