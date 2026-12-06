import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { AnniversaryCelebrationBannerComponent } from '../../components/anniversary-celebration-banner/anniversary-celebration-banner.component';
import { TyraLineComponent } from '../../components/tyra-line/tyra-line.component';
import { TextViewService } from '../../services/text-view.service';
import { TyraNarratorService } from '../../services/tyra-narrator.service';
import { ActivitiesFireteamService } from '../../services/activities-fireteam.service';
import { ActivitiesFireteamRosterService } from '../../services/activities-fireteam-roster.service';
import { textDaySections, textViewShouldBuild } from '../../utils/text-tab-rows';
import { ActivityStore } from '../../core/state/activity.store';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { d2PlayedWithMembershipIds } from '../../utils/played-with-accounts';
import { FireteamLineView } from '../../utils/activities-fireteam-line';
import { ACTIVITIES_HOST } from './activities-host.token';

interface TextDaySection {
  year: string;
  game: 'D1' | 'D2';
  rows: any[];
}

@Component({
  selector: 'app-activities-tab',
  standalone: true,
  imports: [
    CommonModule,
    EmptyStateComponent,
    AnniversaryCelebrationBannerComponent,
    TyraLineComponent,
  ],
  templateUrl: './activities-tab.component.html',
  styleUrls: ['../../components/player-search/player-search-tab-shared.scss'],
  changeDetection: ChangeDetectionStrategy.Default,
})
export class ActivitiesTabComponent {
  /** Host is PlayerSearchComponent today (CODE_CLEANUP_SPEC Step 4). */
  readonly ps = inject(ACTIVITIES_HOST);
  readonly text = inject(TextViewService);
  readonly tyra = inject(TyraNarratorService);
  readonly fireteam = inject(ActivitiesFireteamService);
  readonly fireteamRosters = inject(ActivitiesFireteamRosterService);
  /** Text Account Summary reads the same store as glass Summary (CODE_CLEANUP_SPEC Step 6). */
  readonly activityStore = inject(ActivityStore);
  private textDate = '';
  private textSig = '';
  private textCache: { sections: TextDaySection[]; total: number; shown: number } | null = null;

  /**
   * Same activities as the full On this Day panels, windowed so long lists stay small.
   * Cached, and skipped while a profile load is in progress, so naming every row
   * cannot block the other accounts from loading.
   */
  textDay(): { sections: TextDaySection[]; total: number; shown: number } {
    if (this.textDate !== this.ps.selectedDate) {
      this.textDate = this.ps.selectedDate;
      this.textSig = '';
      this.textCache = null;
    }
    const empty = { sections: [], total: 0, shown: 0 };
    if (!textViewShouldBuild(!!this.ps.loadingActivities[this.ps.selectedDate], this.ps.profileLoadInProgress)) {
      return this.textCache ?? empty;
    }
    const sig = `${this.ps.selectedDate}|${this.displayedRowSig()}`;
    if (this.textCache && sig === this.textSig) {
      return this.textCache;
    }
    const built: Array<{ title: string; rows: any[] }> = [];
    for (const game of ['D2', 'D1'] as const) {
      for (const group of this.ps.getDisplayedAccountGroupsForGame(game)) {
        for (const yearGroup of group.yearGroups ?? []) {
          const rows = this.ps.getChronologicalRowsForYear(yearGroup, game);
          if (rows.length) {
            built.push({
              title: `${yearGroup.year}|${game}`,
              rows,
            });
          }
        }
      }
    }
    const paged = textDaySections(built);
    const sections: TextDaySection[] = paged.sections.map((section: { title: string; rows: any[] }) => {
      const [year, game] = section.title.split('|');
      return { year, game: game as 'D1' | 'D2', rows: section.rows };
    });
    this.textSig = sig;
    this.textCache = { sections, total: paged.total, shown: paged.shown };
    return this.textCache;
  }

  onFireteamToggle(): void {
    this.fireteam.toggle();
    if (!this.fireteam.enabled()) {
      this.fireteamRosters.clear();
      return;
    }
    this.kickFireteamSync();
  }

  /**
   * Kick fireteam roster fill after results are on screen (60-second rule).
   * No-op when the switch is off — does not walk the host activity list.
   */
  kickFireteamSync(): string {
    if (!this.fireteam.enabled()) return '';
    void this.fireteamRosters.version();
    void this.fireteamRosters.loading();
    const loading =
      !!this.ps.loadingActivities[this.ps.selectedDate] || !!this.ps.profileLoadInProgress;
    const membershipIds = d2PlayedWithMembershipIds(this.ps.selectedPlayers || []);
    const all = this.fireteamRosters.collectActivitiesFromHost(this.ps);
    const expanded = this.fireteamRosters.collectActivitiesFromHost(this.ps, {
      expandedOnly: true,
    });
    this.fireteamRosters.sync({
      date: String(this.ps.selectedDate || ''),
      loading,
      membershipIds,
      activities: all,
      fillActivities: expanded,
      archiveMaxInstanceId: this.ps.archiveCoverage?.instanceId ?? null,
    });
    return '';
  }

  fireteamLine(activity: any): FireteamLineView | null {
    if (!this.fireteam.enabled()) return null;
    const id = activity?.activityDetails?.instanceId ?? activity?.instanceId;
    return this.fireteamRosters.lineFor(id);
  }

  /** Under-row Fireteam: / loading / unavailable (not Solo). */
  fireteamMetaLine(activity: any): FireteamLineView | null {
    const line = this.fireteamLine(activity);
    if (!line || line.kind === 'solo') return null;
    return line;
  }

  onFireteamNameTap(event: Event, activity: any, nameIndex: number): void {
    event.stopPropagation();
    event.preventDefault();
    const id = String(activity?.activityDetails?.instanceId ?? activity?.instanceId ?? '');
    const mid = this.fireteamRosters.membershipIdForName(id, nameIndex);
    if (!mid) return;
    this.fireteamRosters.openPlayedWithPartner(mid, tab => this.ps.onTabChange(tab));
  }

  /** Changes when any account's rows change, so a list built before the last account arrived cannot stick. */
  private displayedRowSig(): string {
    const parts: string[] = [];
    for (const game of ['D2', 'D1'] as const) {
      for (const group of this.ps.getDisplayedAccountGroupsForGame(game)) {
        for (const yearGroup of group.yearGroups ?? []) {
          for (const typeGroup of yearGroup.typeGroups ?? []) {
            for (const activity of typeGroup.activities ?? []) {
              parts.push(String(activity?.membershipId ?? ''));
            }
          }
        }
      }
    }
    return `${parts.length}|${parts.join(',')}`;
  }
}
