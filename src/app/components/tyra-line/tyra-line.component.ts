import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

/**
 * One Tyra narrator line (+ optional official Bungie vendor icon).
 * No typewriter / blocking fade — respects prefers-reduced-motion by doing nothing fancy.
 */
@Component({
  selector: 'dc-tyra-line',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="dc-tyra-line" [class.dc-tyra-line--caption]="size === 'caption'">
      <img *ngIf="iconUrl"
           class="dc-tyra-line__icon"
           [src]="iconUrl"
           alt=""
           width="28"
           height="28"
           decoding="async" />
      <span class="dc-tyra-line__text">{{ text }}</span>
    </div>
  `,
  styles: [`
    .dc-tyra-line {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.55rem;
      max-width: 100%;
      text-align: center;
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
      line-height: 1.35;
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
}
