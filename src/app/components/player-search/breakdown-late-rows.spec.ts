import { ActivityBreakdownService } from '../../services/activity-breakdown.service';
import { ActivityDbService } from '../../services/activity-db.service';
import { DestinyManifestService } from '../../core/data/manifest.service';
import { PGCRCacheService } from '../../services/pgcr-cache.service';
import { BreakdownView } from '../../utils/breakdown-view';
import {
  aggregateUnifiedCountRows,
  type UnifiedBreakdownSource,
} from '../../utils/unified-breakdown-year';
import { PlayerSearchComponent } from './player-search.component';

/**
 * Breakdown cards come from the time-story year view, not from
 * loadActivityBreakdown. This spec builds each year view by hand.
 * The mid-sync store path is covered by the time-story tab spec.
 * Until the first onUnifiedYearView, the Breakdown header must show "—".
 */
describe('Activity Breakdown late rows', () => {
  function source(instanceId: string, seconds: number): UnifiedBreakdownSource {
    return {
      instanceId,
      period: '2020-01-01T00:00:00Z',
      membershipId: 'm1',
      game: 'D2',
      sectionKey: 'raid',
      sectionLabel: 'Raid',
      referenceId: '111',
      baseName: 'Vault of Glass',
      variantName: '',
      mode: 4,
      seconds,
      completed: true,
    };
  }

  function breakdownService(): ActivityBreakdownService {
    const manifest = {
      getActivityName: () => 'Vault of Glass',
      getActivityFamilyName: () => 'Vault of Glass',
    };
    return new ActivityBreakdownService(
      {} as unknown as ActivityDbService,
      manifest as unknown as DestinyManifestService,
      { getBatch: async () => new Map() } as unknown as PGCRCacheService
    );
  }

  function host(breakdown: ActivityBreakdownService): PlayerSearchComponent {
    const ps = Object.create(PlayerSearchComponent.prototype) as PlayerSearchComponent;
    Object.assign(ps, {
      selectedPlayers: [{ membershipId: 'm1', displayName: 'Guardian', membershipType: 2, game: 'D2' }],
      activeTab: 'breakdown',
      selectedAccountKeysForBreakdown: new Set<string>(),
      activityBreakdownGroups: [],
      activityBreakdownRows: null,
      selectedBreakdownCardLabels: new Set<string>(),
      loadingActivityBreakdown: false,
      breakdownView: new BreakdownView(),
      breakdownRetainExpansion: false,
      breakdownChartCategory: 'all',
      breakdownChartGame: 'all',
      breakdownChartType: 'bar',
      breakdownLastPlayedSort: null,
      accountStats: { totalTime: 0, totalActivityTime: 0, bungieTotalTime: 0 },
      activityBreakdownService: breakdown,
      cdr: { markForCheck() {}, detectChanges() {} },
      publishTyraNotesContext() {},
    });
    return ps;
  }

  it('raises the total when a later year view arrives and keeps the selected card', async () => {
    const ps = host(breakdownService());
    const stored: UnifiedBreakdownSource[] = [source('1', 3600)];

    await ps.loadActivityBreakdown();
    expect(ps.loadingActivityBreakdown).toBe(false);
    // Cards are still empty, so the numeric total is 0. The header must keep
    // showing "—" until the first onUnifiedYearView, not "0h 0m".
    expect(ps.activityBreakdownTotalTimeSeconds).toBe(0);
    expect(ps.activityBreakdownRows).toBeNull();

    ps.onUnifiedYearView({
      year: 'all',
      rows: aggregateUnifiedCountRows(stored),
      seconds: 3600,
      games: 1,
      allYearsSeconds: 3600,
      allYearsGames: 1,
    });
    expect(ps.loadingActivityBreakdown).toBe(false);
    expect(ps.activityBreakdownRows).not.toBeNull();
    expect(ps.activityBreakdownTotalTimeSeconds).toBe(3600);

    const label = ps.activityBreakdownSummaryCards[0].label;
    ps.selectedBreakdownCardLabels = new Set([label]);

    stored.push(source('2', 7200));
    const laterRows = aggregateUnifiedCountRows(stored);
    ps.onUnifiedYearView({
      year: 'all',
      rows: laterRows,
      seconds: 10800,
      games: 2,
      allYearsSeconds: 10800,
      allYearsGames: 2,
    });

    expect(ps.loadingActivityBreakdown).toBe(false);
    expect(ps.activityBreakdownTotalTimeSeconds).toBe(10800);
    expect(ps.selectedBreakdownCardLabels.has(label)).toBe(true);
    expect(ps.activityBreakdownGroups[0].rows[0].runs).toBe(2);
  });
});
