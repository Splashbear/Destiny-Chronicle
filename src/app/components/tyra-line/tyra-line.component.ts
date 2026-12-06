import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';

/**
 * One Tyra narrator line (+ optional official Bungie vendor icon).
 * No typewriter / blocking fade — respects prefers-reduced-motion by doing nothing fancy.
 * When `tappable`, the line is a control that jumps to the proving UI.
 */
@Component({
  selector: 'dc-tyra-line',
  standalone: true,
  imports: [CommonModule],
  template: `
    <button *ngIf="tappable; else plain"
            type="button"
            class="dc-tyra-line dc-tyra-line--tap"
            [class.dc-tyra-line--caption]="size === 'caption'"
            (click)="activated.emit()">
      <ng-container *ngTemplateOutlet="inner"></ng-container>
    </button>
    <ng-template #plain>
      <div class="dc-tyra-line" [class.dc-tyra-line--caption]="size === 'caption'">
        <ng-container *ngTemplateOutlet="inner"></ng-container>
      </div>
    </ng-template>
    <ng-template #inner>
      <img *ngIf="iconUrl"
           class="dc-tyra-line__icon"
           [src]="iconUrl"
           alt=""
           width="28"
           height="28"
           decoding="async" />
      <span class="dc-tyra-line__text">{{ text }}</span>
    </ng-template>
  `,
  styles: [`
    .dc-tyra-line {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 0.55rem;
      max-width: 100%;
      text-align: center;
    }
    .dc-tyra-line--tap {
      appearance: none;
      background: transparent;
      border: 0;
      padding: 0.35rem 0.25rem;
      min-height: 44px;
      margin: 0;
      font: inherit;
      color: inherit;
      cursor: pointer;
      border-radius: 4px;
    }
    .dc-tyra-line--tap:focus-visible {
      outline: 2px solid #c9a227;
      outline-offset: 2px;
    }
    .dc-tyra-line__icon {
      width: 28px;
      height: 28px;
      flex-shrink: 0;
      border-radius: 2px;
      object-fit: cover;
      box-shadow: 0 0 0 1px #c9a22766;
    }
    .dc-tyra-line__text {
      min-width: 0;
      max-width: 100%;
      line-height: 1.35;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
      font-size: inherit;
    }
    .dc-tyra-line--caption .dc-tyra-line__text {
      letter-spacing: 0.08em;
      text-transform: none;
      font-weight: 600;
    }
    @media (prefers-reduced-motion: reduce) {
      .dc-tyra-line { transition: none; }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TyraLineComponent {
  @Input({ required: true }) text = '';
  /** Official Bungie content-path icon only; omit for text-only. */
  @Input() iconUrl: string | null = null;
  @Input() size: 'caption' | 'body' = 'body';
  /** When true, render as a button that emits `activated`. */
  @Input() tappable = false;
  @Output() activated = new EventEmitter<void>();
}
