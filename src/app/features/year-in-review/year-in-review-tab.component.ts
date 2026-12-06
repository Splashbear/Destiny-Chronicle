import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DestinyLoaderComponent } from '../../components/destiny-loader/destiny-loader.component';
import { TyraLineComponent } from '../../components/tyra-line/tyra-line.component';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import {
  assembleYearInReviewCard,
  defaultYearInReviewYear,
  listEligibleYearInReviewYears,
  yearInReviewGamesForYear,
  yearReviewGameOfLine,
} from '../../utils/tyra-year-review';
import { YEAR_IN_REVIEW_HOST } from './year-in-review-host.token';

@Component({
  selector: 'app-year-in-review-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, DestinyLoaderComponent, TyraLineComponent],
  templateUrl: './year-in-review-tab.component.html',
  styleUrls: [
    '../../components/player-search/player-search-tab-shared.scss',
    './year-in-review-tab.component.scss',
  ],
  changeDetection: ChangeDetectionStrategy.Default,
})
export class YearInReviewTabComponent {
  readonly ps = inject(YEAR_IN_REVIEW_HOST);
  readonly tyra = inject(TyraNarratorService);

  private asOf(): Date {
    return new Date();
  }

  private notesInsights() {
    return this.ps.tyra?.notesContext?.()?.insights || null;
  }

  eligibleYears(): number[] {
    return listEligibleYearInReviewYears(this.notesInsights(), this.asOf());
  }

  selectedYear(): number | null {
    const years = this.eligibleYears();
    if (!years.length) return null;
    const picked = this.ps.yearInReviewSelectedYear;
    if (picked != null && years.includes(picked)) return picked;
    return defaultYearInReviewYear(this.notesInsights(), this.asOf());
  }

  onYearChange(raw: string | number): void {
    const year = Number(raw);
    if (!Number.isFinite(year)) return;
    this.ps.yearInReviewSelectedYear = year;
    this.ps.publishTyraNotesContext?.();
  }

  pending(): boolean {
    const insights = this.notesInsights();
    return !!insights?.pending || !!this.ps.tyraInsightPending;
  }

  card() {
    const year = this.selectedYear();
    if (year == null) return null;
    return assembleYearInReviewCard(this.notesInsights(), year, this.asOf(), 8);
  }

  gamesForSelected(): Array<'D1' | 'D2'> {
    const year = this.selectedYear();
    if (year == null) return [];
    return yearInReviewGamesForYear(this.notesInsights(), year, this.asOf());
  }

  linesForGame(game: 'D1' | 'D2') {
    const card = this.card();
    if (!card) return [];
    return card.lines.filter(l => yearReviewGameOfLine(l) === game);
  }

  unscopedLines() {
    const card = this.card();
    if (!card) return [];
    return card.lines.filter(l => yearReviewGameOfLine(l) == null);
  }
}
