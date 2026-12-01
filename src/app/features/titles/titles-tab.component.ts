import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DestinyLoaderComponent } from '../../components/destiny-loader/destiny-loader.component';
import { SealPosterStudioComponent } from '../../components/seal-poster-studio/seal-poster-studio.component';
import { TyraLineComponent } from '../../components/tyra-line/tyra-line.component';
import { TextViewService } from '../../services/text-view.service';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { pageSections, splitTitles } from '../../utils/text-tab-rows';
import { TITLES_HOST } from './titles-host.token';

@Component({
  selector: 'app-titles-tab',
  standalone: true,
  imports: [CommonModule, DestinyLoaderComponent, SealPosterStudioComponent, TyraLineComponent],
  templateUrl: './titles-tab.component.html',
  styleUrls: ['../../components/player-search/player-search-tab-shared.scss'],
  changeDetection: ChangeDetectionStrategy.Default,
})
export class TitlesTabComponent {
  /** Host is PlayerSearchComponent today; TitlesStore later (CODE_CLEANUP_SPEC Step 4). */
  readonly ps = inject(TITLES_HOST);
  readonly text = inject(TextViewService);
  readonly tyra = inject(TyraNarratorService);
  readonly pageSize = 40;
  textPages = 1;

  showMoreTextRows(): void {
    this.textPages += 1;
  }

  /** ≤1024px headline from aggregatedTitles (no earn dates). */
  mobileHeadline(): { owned: number; missing: number; total: number } | null {
    const titles = this.ps.aggregatedTitles || [];
    if (!titles.length || this.ps.loadingTitlesOverall) return null;
    const split = splitTitles(titles);
    const total = split.owned.length + split.missing.length;
    if (!total) return null;
    return { owned: split.owned.length, missing: split.missing.length, total };
  }

  textTitles(): { sections: Array<{ title: string; rows: { name: string; owned: boolean }[] }>; total: number; shown: number } {
    const split = splitTitles(this.ps.aggregatedTitles || []);
    const total = split.owned.length + split.missing.length;
    const sections: Array<{ title: string; rows: { name: string; owned: boolean }[] }> = [
      { title: `Owned (${split.owned.length} of ${total})`, rows: split.owned.map((title: any) => ({ name: title.name, owned: true })) },
      { title: `Missing (${split.missing.length} of ${total})`, rows: split.missing.map((title: any) => ({ name: title.name, owned: false })) },
    ];
    return pageSections(sections, this.pageSize, this.textPages);
  }
}
