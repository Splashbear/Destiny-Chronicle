
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  effect,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Engram3dComponent, EngramUnzipTarget } from '../engram-3d/engram-3d.component';
import { TyraLineComponent } from '../tyra-line/tyra-line.component';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { selectTyraLoadingLine, selectTyraLoadingSubline } from '../../utils/tyra-select-line';

const BODY_LOCK_CLASS = 'dc-engram-gate-open';

/**
 * Bronze engram gate: sealed idle → open search panel → load progress on seams →
 * facet fly-out into hard-light dossier panels.
 */
@Component({
  selector: 'dc-decrypt-landing',
  standalone: true,
  imports: [FormsModule, Engram3dComponent, TyraLineComponent],
  template: `
    <div class="dc-engram-gate"
      [class.dc-engram-gate--open]="searchOpen"
      [class.dc-engram-gate--loading]="mode === 'loading'"
      [class.dc-engram-gate--unzip]="unzipping"
      [class.dc-engram-gate--pass]="mode === 'loading' && (unzipping || dossierReady)"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dc-engram-cap"
      (click)="onGateClick($event)">
      <div class="dc-engram-gate__stars" aria-hidden="true"></div>
    
      <div class="dc-engram-gate__stage" [class.dc-engram-gate__stage--unzip]="unzipping">
        <!-- One continuous engram: facets light per account, then dissolve in place -->
        <dc-engram-3d
          size="hero"
          [held]="holding || searchOpen"
          [progress]="displayProgress"
          [litAccounts]="litAccounts"
          [totalAccounts]="totalAccounts"
          [unzipping]="unzipping"
          [unzipTargets]="unzipTargets"
          [autoSpin]="!unzipping"
          [ariaLabel]="caption || 'Sealed engram'"
          (engramActivate)="onEngramActivate()"
          (unzipComplete)="onUnzipComplete()"
          (pointerdown)="onHoldStart($event)"
          (pointerup)="onHoldEnd()"
          (pointerleave)="onHoldEnd()"
          (pointercancel)="onHoldEnd()">
        </dc-engram-3d>
    
        @if (!unzipping) {
          <div id="dc-engram-cap" class="dc-engram-gate__cap">
            @if (tyraCaption; as tCap) {
              <dc-tyra-line
                [text]="tCap"
                [iconUrl]="tyra.iconUrl()"
              size="caption"></dc-tyra-line>
            } @else {
              {{ displayCaption }}
            }
          </div>
          <div class="dc-engram-gate__sub">
            @if (tyraSubline; as tSub) {
              <dc-tyra-line
                [text]="tSub"
              size="body"></dc-tyra-line>
            } @else {
              {{ displaySubline }}
            }
          </div>
          @if (mode === 'loading' && accountLines.length) {
            <ul class="dc-engram-gate__accounts">
              @for (line of accountLines; track line) {
                <li
                  [class.dc-engram-gate__accounts--on]="line.done"
                  [class.dc-engram-gate__accounts--err]="line.error">
                  <s></s>
                  <span class="dc-engram-gate__accounts-label">{{ line.label }}</span>
                  <b>{{ line.detail }}</b>
                </li>
              }
            </ul>
          }
          @if (mode === 'loading') {
            <div class="dc-engram-gate__ring" aria-hidden="true">
              <i [style.width.%]="displayProgress"></i>
            </div>
          }
        }
      </div>
    
      <!-- Idle: search slides out from the engram (same lookup as the site) -->
      @if (mode === 'idle') {
        <aside class="dc-engram-gate__panel"
          [class.dc-engram-gate__panel--open]="searchOpen"
          aria-label="Decrypt user data"
          (click)="$event.stopPropagation()">
          <div class="dc-engram-gate__panel-inner">
            <h4 class="dc-engram-gate__panel-title">Decrypt user data</h4>
            <input type="text"
              class="dc-engram-gate__input"
              [ngModel]="searchUsername"
              (ngModelChange)="searchUsernameChange.emit($event)"
              (keydown.enter)="onSearchEnter($event)"
              placeholder="Name#1234 · e.g. Splashbear#1078"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              name="dc-engram-search"
              aria-label="Destiny username" />
              @if (selectedNames.length) {
                <div class="dc-engram-gate__chips">
                  @for (n of selectedNames; track n; let i = $index) {
                    <span>
                      {{ n }}
                      <button type="button"
                        class="dc-engram-gate__chip-x"
                        (click)="removeName.emit(i)"
                      [attr.aria-label]="'Remove ' + n">×</button>
                    </span>
                  }
                </div>
              }
              <button type="button"
                class="dc-engram-gate__btn"
                [disabled]="!canDecrypt || searching"
                (click)="search.emit()">
                {{ searching ? 'Searching…' : decryptLabel }}
              </button>
              @if (errorMessage) {
                <p class="dc-engram-gate__error" role="alert">{{ errorMessage }}</p>
              }
              <button type="button" class="dc-engram-gate__link" (click)="favorites.emit()">
                ★ Favorites
              </button>
              <p class="dc-engram-gate__panel-help">
                Enter after each name, then Decrypt.
              </p>
            </div>
          </aside>
        }
    
        @if (mode === 'idle' && !searchOpen) {
          <p class="dc-engram-gate__tap-hint" aria-hidden="true">
            Tap the engram to begin
          </p>
        }
    
        @if (mode === 'loading' || unzipping) {
          <button type="button"
            class="dc-engram-gate__skip"
            (click)="onSkipClick($event)"
            >
            Skip ›
          </button>
        }
      </div>
    `,
  styles: [`
    /* Host never captures; only the gate (or Skip) opts into hits. */
    :host {
      pointer-events: none;
    }
    .dc-engram-gate {
      position: fixed;
      inset: 0;
      z-index: 90;
      box-sizing: border-box;
      width: 100%;
      height: 100vh;
      height: 100dvh;
      max-height: 100vh;
      max-height: 100dvh;
      padding:
        env(safe-area-inset-top, 0px)
        env(safe-area-inset-right, 0px)
        env(safe-area-inset-bottom, 0px)
        env(safe-area-inset-left, 0px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      background:
        radial-gradient(ellipse at 50% 45%, rgba(42, 36, 18, 0.4), transparent 45%),
        linear-gradient(#c9a2270a 1px, transparent 1px) 0 0 / 40px 40px,
        linear-gradient(90deg, #c9a2270a 1px, transparent 1px) 0 0 / 40px 40px,
        #08090a;
      color: #e8e2d0;
      overflow: hidden;
      overscroll-behavior: none;
      touch-action: manipulation;
      pointer-events: auto;
    }
    /* Pass clicks through during unzip or when the dossier is already ready; Skip stays tappable. */
    .dc-engram-gate--unzip,
    .dc-engram-gate--pass {
      background: #08090aee;
      pointer-events: none;
    }
    .dc-engram-gate--unzip .dc-engram-gate__skip,
    .dc-engram-gate--pass .dc-engram-gate__skip {
      pointer-events: auto;
    }
    .dc-engram-gate__stars {
      position: absolute;
      inset: 0;
      background:
        radial-gradient(ellipse at 50% 42%, rgba(40, 34, 14, 0.55) 0%, transparent 55%),
        radial-gradient(1px 1px at 12% 18%, #ffd56a88, transparent),
        radial-gradient(1px 1px at 28% 72%, #fff8, transparent),
        radial-gradient(1.5px 1.5px at 61% 24%, #ffd56aaa, transparent),
        radial-gradient(1px 1px at 78% 58%, #fffc, transparent),
        radial-gradient(1px 1px at 88% 12%, #ffd56a66, transparent),
        radial-gradient(1px 1px at 45% 88%, #fff6, transparent);
      pointer-events: none;
    }
    .dc-engram-gate__stage {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 1.5rem;
      max-width: 100%;
      min-height: 0;
      flex: 0 1 auto;
      transition: transform 0.45s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .dc-engram-gate__stage--unzip {
      position: fixed;
      inset: 0;
      padding: 0;
      pointer-events: none;
    }
    .dc-engram-gate--open .dc-engram-gate__stage {
      transform: translateX(-min(18vw, 9rem));
    }
    .dc-engram-gate__accounts {
      list-style: none;
      margin: 1rem 0 0;
      padding: 0;
      width: min(22rem, 88vw);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.72rem;
      letter-spacing: 0.06em;
      color: #a89b78;
    }
    .dc-engram-gate__accounts li {
      display: grid;
      grid-template-columns: 12px minmax(0, 1fr) auto;
      gap: 0.5rem;
      align-items: center;
      padding: 0.3rem 0;
      border-bottom: 1px solid #2a2618;
    }
    .dc-engram-gate__accounts-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dc-engram-gate__accounts s {
      width: 10px;
      height: 10px;
      border: 1px solid #c9a227;
      text-decoration: none;
      display: block;
      box-sizing: border-box;
    }
    .dc-engram-gate__accounts--on s {
      background: #c9a227;
      box-shadow: 0 0 6px #c9a227;
    }
    .dc-engram-gate__accounts--on {
      color: #fff3c4;
    }
    .dc-engram-gate__accounts--err {
      color: #f0a0a0;
    }
    .dc-engram-gate__accounts b {
      font-weight: normal;
      color: #6b5a48;
      font-size: 0.65rem;
      white-space: nowrap;
    }
    .dc-engram-gate__accounts--on b {
      color: #8fbf84;
    }
    .dc-engram-gate__cap {
      margin-top: 1.5rem;
      color: #c9a227;
      font-size: clamp(0.95rem, 2.4vw, 1.15rem);
      letter-spacing: 0.16em;
      text-transform: uppercase;
      font-weight: 600;
      text-align: center;
      text-shadow: 0 0 8px #c9a22766;
    }
    .dc-engram-gate__sub {
      margin-top: 0.45rem;
      color: #a89b78;
      font-size: 0.8125rem;
      text-align: center;
    }
    .dc-engram-gate__ring {
      width: min(18rem, 70vw);
      height: 4px;
      background: #2a2618;
      margin-top: 1.1rem;
      border-radius: 2px;
      overflow: hidden;
    }
    .dc-engram-gate__ring i {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, #c9a227, #ffd56a);
      border-radius: 2px;
      transition: width 0.2s ease;
    }
    .dc-engram-gate__panel {
      position: absolute;
      left: 50%;
      top: 50%;
      z-index: 2;
      width: 0;
      height: min(330px, 70vh);
      overflow: hidden;
      transform: translate(2.5rem, -50%);
      transition: width 0.55s cubic-bezier(0.2, 0.8, 0.2, 1);
      background:
        repeating-linear-gradient(0deg, #ffd56a0c 0 1px, transparent 1px 3px),
        linear-gradient(90deg, #2a2412, #0b0c0e);
      clip-path: polygon(0 0, calc(100% - 16px) 0, 100% 16px, 100% 100%, 16px 100%, 0 calc(100% - 16px));
      box-shadow: 0 0 0 1.5px #ffd56a inset;
    }
    .dc-engram-gate__panel--open {
      width: min(380px, 86vw);
    }
    .dc-engram-gate__panel-inner {
      width: min(380px, 86vw);
      padding: 1.1rem 1.35rem;
      box-sizing: border-box;
    }
    .dc-engram-gate__panel-title {
      margin: 0 0 0.65rem;
      font-size: 0.75rem;
      letter-spacing: 0.2em;
      text-transform: uppercase;
      color: #c9a227;
      text-shadow: 0 0 8px #c9a227;
    }
    .dc-engram-gate__input {
      width: 100%;
      box-sizing: border-box;
      background: #0008;
      border: 1px solid #c9a22788;
      color: #fff3c4;
      padding: 0.6rem 0.7rem;
      /* ≥16px so iOS does not zoom the page on focus (MOBILE_UX Phase 0). */
      font-size: 16px;
      outline: none;
    }
    .dc-engram-gate__input:focus {
      border-color: #ffd56a;
      box-shadow: 0 0 0 1px rgba(255, 213, 106, 0.35);
    }
    .dc-engram-gate__input::placeholder { color: #6b5a48; }
    .dc-engram-gate__chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
      margin: 0.55rem 0 0;
    }
    .dc-engram-gate__chips span {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      font-size: 0.75rem;
      padding: 0.25rem 0.5rem;
      border: 1px solid #c9a22788;
      color: #fff3c4;
      background: #c9a2271a;
    }
    .dc-engram-gate__chip-x {
      border: 0;
      background: transparent;
      color: #a89b78;
      cursor: pointer;
      padding: 0;
      font-size: 0.9rem;
      line-height: 1;
    }
    .dc-engram-gate__chip-x:hover { color: #fff3c4; }
    .dc-engram-gate__panel-help {
      margin: 0.55rem 0 0;
      font-size: 0.7rem;
      letter-spacing: 0.06em;
      color: #6b5a48;
      line-height: 1.35;
    }
    .dc-engram-gate__error {
      margin: 0.5rem 0 0;
      font-size: 0.75rem;
      color: #f0a0a0;
      line-height: 1.35;
    }
    .dc-engram-gate__btn {
      margin-top: 0.65rem;
      width: 100%;
      border: 0;
      background: linear-gradient(#c9a227, #8a7018);
      color: #14110a;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      font-size: 0.75rem;
      padding: 0.55rem 0.75rem;
      min-height: 44px;
      clip-path: polygon(8px 0, 100% 0, calc(100% - 8px) 100%, 0 100%);
      cursor: pointer;
    }
    .dc-engram-gate__btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .dc-engram-gate__link {
      display: block;
      width: 100%;
      margin-top: 0.5rem;
      background: none;
      border: none;
      color: #a89b78;
      font-size: 0.85rem;
      cursor: pointer;
      padding: 0.25rem;
      min-height: 44px;
      text-align: center;
    }
    .dc-engram-gate__link:hover { color: #ffd56a; }
    .dc-engram-gate__hint {
      display: none;
    }
    .dc-engram-gate__tap-hint {
      position: absolute;
      bottom: max(18%, calc(env(safe-area-inset-bottom, 0px) + 4.5rem));
      left: 0;
      right: 0;
      z-index: 1;
      text-align: center;
      color: #c9a227;
      letter-spacing: 0.2em;
      font-size: 0.875rem;
      text-transform: uppercase;
      pointer-events: none;
      transition: opacity 0.35s;
    }
    .dc-engram-gate--open .dc-engram-gate__tap-hint {
      opacity: 0;
    }
    .dc-engram-gate__skip {
      position: absolute;
      bottom: max(1.5rem, calc(env(safe-area-inset-bottom, 0px) + 8px));
      right: max(1.75rem, calc(env(safe-area-inset-right, 0px) + 8px));
      z-index: 3;
      color: #a89b78;
      font-size: 0.8125rem;
      border: 1px solid #2a2618;
      background: #08090acc;
      padding: 0.4rem 0.75rem;
      min-width: 44px;
      min-height: 44px;
      border-radius: 4px;
      cursor: pointer;
      pointer-events: auto;
    }
    .dc-engram-gate__skip:hover {
      color: #fff3c4;
      border-color: #c9a22788;
    }
    @media (prefers-reduced-motion: reduce) {
      .dc-engram-gate__stage,
      .dc-engram-gate__panel,
      .dc-engram-gate__tap-hint,
      .dc-engram-gate__ring i {
        transition: none;
      }
    }
    /* Phone / narrow: stack stage + panel so the open search does not cover the caption.
       767px matches engram-3d's 2D cutoff and isPhoneViewport(). */
    @media (max-width: 767px) {
      .dc-engram-gate {
        justify-content: flex-start;
        padding-top: max(0.75rem, env(safe-area-inset-top, 0px));
        padding-bottom: max(0.75rem, env(safe-area-inset-bottom, 0px));
      }
      .dc-engram-gate--open {
        justify-content: space-between;
      }
      .dc-engram-gate--open .dc-engram-gate__stage {
        transform: none;
        padding: 0.75rem 1rem 0.35rem;
        flex: 0 1 auto;
      }
      .dc-engram-gate__cap {
        margin-top: 0.75rem;
        letter-spacing: 0.1em;
        font-size: clamp(0.8rem, 3.6vw, 1rem);
      }
      .dc-engram-gate__sub {
        font-size: 0.75rem;
        padding: 0 0.5rem;
      }
      .dc-engram-gate__panel {
        position: relative;
        left: auto;
        top: auto;
        bottom: auto;
        transform: none;
        width: 0;
        height: 0;
        max-height: none;
        margin: 0 auto;
        flex: 0 0 auto;
        align-self: center;
      }
      .dc-engram-gate__panel--open {
        width: min(380px, calc(100vw - 1.5rem));
        height: auto;
        /* Gate already pads safe-area-inset-bottom — do not double-count. */
        margin-bottom: 0.5rem;
      }
      .dc-engram-gate__panel-inner {
        width: min(380px, calc(100vw - 1.5rem));
        padding: 0.85rem 1rem;
      }
      .dc-engram-gate__panel-help {
        display: none;
      }
      .dc-engram-gate__tap-hint {
        bottom: max(1.25rem, calc(env(safe-area-inset-bottom, 0px) + 0.75rem));
      }
    }
    @media (max-width: 767px) and (max-height: 700px) {
      .dc-engram-gate__accounts {
        margin-top: 0.5rem;
        font-size: 0.68rem;
        width: min(22rem, 94vw);
      }
      .dc-engram-gate__accounts li {
        padding: 0.2rem 0;
      }
      .dc-engram-gate__ring {
        margin-top: 0.65rem;
      }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecryptLandingComponent implements OnInit, OnDestroy, OnChanges {
  /** idle = sealed gate + search panel; loading = seams light with real progress */
  @Input() mode: 'idle' | 'loading' = 'idle';
  @Input() progress = 0;
  @Input() caption = '';
  @Input() subline = '';
  @Input() searchUsername = '';
  @Input() searching = false;
  @Input() guardianLabel = '';
  /** Pending search chips and/or loaded profile labels. */
  @Input() selectedNames: string[] = [];
  /** Search/API errors — shown on the gate (dossier panel is hidden while idle). */
  @Input() errorMessage = '';
  /** When true, run facet fly-out into dossier targets. */
  @Input() unzipping = false;
  /**
   * Dossier is ready to hand off (isDecryptDossierReady).
   * Tyra uses this for the “Opening the ledger” line — no added delay.
   */
  @Input() dossierReady = false;
  /** Accounts finished (complete or error) — lights that many facets. */
  @Input() litAccounts = 0;
  /** Total accounts in this decrypt batch. */
  @Input() totalAccounts = 0;
  /**
   * Per-account rows under the engram (from accountLoadingStatuses).
   * Prefer structured status from the parent — do not invent progress here.
   */
  @Input() accountStatuses: Array<{
    displayName: string;
    platform?: string;
    status: string;
    message?: string;
  }> = [];

  @Output() skip = new EventEmitter<void>();
  @Output() search = new EventEmitter<void>();
  @Output() favorites = new EventEmitter<void>();
  @Output() searchUsernameChange = new EventEmitter<string>();
  @Output() unzipComplete = new EventEmitter<void>();
  @Output() searchPanelOpen = new EventEmitter<void>();
  /** Enter on the input — parent saves a search chip (same as site). */
  @Output() queueName = new EventEmitter<void>();
  @Output() removeName = new EventEmitter<number>();

  holding = false;
  searchOpen = false;
  unzipTargets: EngramUnzipTarget[] = [];

  readonly tyra = inject(TyraNarratorService);
  private bodyLocked = false;

  constructor(private readonly cdr: ChangeDetectorRef) {
    // OnPush: re-render captions when the in-panel notes switch flips.
    effect(() => {
      this.tyra.enabled();
      this.cdr.markForCheck();
    });
  }

  ngOnInit(): void {
    this.lockBodyScroll();
  }

  ngOnDestroy(): void {
    this.unlockBodyScroll();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['mode'] && this.mode === 'loading') {
      this.searchOpen = false;
    }
    if (changes['unzipping'] && this.unzipping) {
      this.unzipTargets = this.collectTargets();
      this.cdr.markForCheck();
    }
  }

  get displayProgress(): number {
    if (this.mode === 'idle') return 0;
    if (this.totalAccounts > 0) {
      return Math.round(
        Math.max(0, Math.min(1, this.litAccounts / this.totalAccounts)) * 100
      );
    }
    return Math.max(0, Math.min(100, this.progress));
  }

  /** Tyra caption when toggle is on and a line fills; otherwise null → generic. */
  get tyraCaption(): string | null {
    if (!this.tyra.enabled()) return null;
    return selectTyraLoadingLine(this.tyraSnapshot)?.text ?? null;
  }

  get tyraSubline(): string | null {
    if (!this.tyra.enabled()) return null;
    return selectTyraLoadingSubline(this.tyraSnapshot)?.text ?? null;
  }

  private get tyraSnapshot() {
    const total = this.totalAccounts || this.accountStatuses.length;
    const ready = (this.accountStatuses || []).filter(
      s => s.status === 'complete' || s.status === 'error'
    ).length;
    const name = String(this.guardianLabel || '')
      .split('#')[0]
      .trim();
    const guardianCount = Math.max(
      this.selectedNames.length,
      this.accountStatuses.length,
      total
    );
    if (this.mode === 'idle') {
      return {
        name,
        lit: 0,
        total: 0,
        guardianCount: this.selectedNames.length,
        allTerminal: false,
        opening: false,
        idle: this.searchOpen ? ('search' as const) : ('sealed' as const),
      };
    }
    return {
      name,
      lit: this.litAccounts,
      total,
      guardianCount,
      allTerminal: total > 0 && ready >= total,
      opening: this.unzipping || this.dossierReady,
    };
  }

  get displayCaption(): string {
    if (this.mode === 'loading') {
      const total = this.totalAccounts || this.accountStatuses.length;
      const ready = (this.accountStatuses || []).filter(
        s => s.status === 'complete' || s.status === 'error'
      ).length;
      // Only "assembling" once every account is terminal — day may still be finishing.
      if (total > 0 && ready >= total) {
        return this.caption || 'Assembling dossier…';
      }
      if (total > 0) {
        return `Decrypting ${this.litAccounts} of ${total}`;
      }
      return this.caption || 'Decrypting…';
    }
    return this.searchOpen ? 'Sealed engram · search to decrypt' : 'Sealed engram · tap to open';
  }

  get displaySubline(): string {
    if (this.mode === 'loading' && this.subline) return this.subline;
    const who = this.guardianLabel?.trim();
    if (who) return who;
    if (this.searchOpen) {
      return 'Multiple names supported';
    }
    // Phones already use the 2D fallback — no drag-to-rotate (MOBILE_UX Phase 0).
    if (this.isPhoneViewport()) return 'Tap to open search';
    return 'Drag to rotate · tap to open search';
  }

  get accountLines(): Array<{ label: string; detail: string; done: boolean; error: boolean }> {
    return (this.accountStatuses || []).map(s => {
      const done = s.status === 'complete';
      const error = s.status === 'error';
      const found = !error && s.status !== 'fetching-profile';
      // Non-breaking spaces around · so the separator never wraps alone.
      const plat = s.platform ? `\u00a0·\u00a0${s.platform}` : '';
      let detail = 'looking up…';
      if (done) detail = 'ready';
      else if (error) detail = 'error';
      else if (s.message) detail = s.message;
      return {
        label: `${s.displayName}${plat}`,
        detail,
        done: done || found,
        error,
      };
    });
  }

  get canDecrypt(): boolean {
    return !!(this.searchUsername || '').trim() || this.selectedNames.length > 0;
  }

  get decryptLabel(): string {
    const n = this.selectedNames.length + ((this.searchUsername || '').trim() ? 1 : 0);
    if (n > 1) return `Decrypt ${n} names`;
    return 'Decrypt';
  }

  onSearchEnter(ev: Event): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.queueName.emit();
  }

  onEngramActivate(): void {
    if (this.mode !== 'idle') return;
    this.searchOpen = true;
    this.searchPanelOpen.emit();
    this.cdr.markForCheck();
  }

  onHoldStart(ev: PointerEvent): void {
    if (ev.button !== undefined && ev.button !== 0) return;
    this.holding = true;
  }

  onHoldEnd(): void {
    this.holding = false;
  }

  onUnzipComplete(): void {
    this.unzipComplete.emit();
  }

  /**
   * Loading only: tap the backdrop to dismiss.
   * During unzip, the gate is pointer-events:none so dossier clicks pass through —
   * do not call skip() (would set SESSION_SKIP_KEY). Escape / Skip button still work.
   */
  onGateClick(ev: MouseEvent): void {
    if (this.mode !== 'loading' || this.unzipping) return;
    const t = ev.target as HTMLElement | null;
    if (t?.closest?.('.dc-engram-gate__skip')) return;
    this.skip.emit();
  }

  onSkipClick(ev: MouseEvent): void {
    ev.stopPropagation();
    this.skip.emit();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.mode === 'loading' || this.unzipping) this.skip.emit();
  }

  private isPhoneViewport(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(max-width: 767px)').matches;
  }

  private lockBodyScroll(): void {
    if (typeof document === 'undefined' || this.bodyLocked) return;
    document.documentElement.classList.add(BODY_LOCK_CLASS);
    document.body.classList.add(BODY_LOCK_CLASS);
    this.bodyLocked = true;
  }

  private unlockBodyScroll(): void {
    if (typeof document === 'undefined' || !this.bodyLocked) return;
    document.documentElement.classList.remove(BODY_LOCK_CLASS);
    document.body.classList.remove(BODY_LOCK_CLASS);
    this.bodyLocked = false;
  }

  private collectTargets(): EngramUnzipTarget[] {
    if (typeof document === 'undefined') return [];
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-dc-engram-target]'));
    const rects = nodes
      .map(el => el.getBoundingClientRect())
      .filter(r => r.width > 8 && r.height > 8)
      .map(r => ({ x: r.left, y: r.top, w: r.width, h: r.height }));
    return rects.slice(0, 12);
  }
}
