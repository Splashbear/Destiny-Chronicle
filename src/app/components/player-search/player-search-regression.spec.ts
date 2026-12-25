import { prepareAccuracySnapshot } from './player-search-regression';
import { ACCURACY_FIXTURE_ACCOUNTS, isValidPhaseTiming } from '../../utils/accuracy-snapshot';
import { canonicalAccountKey } from '../../utils/account-key';

describe('prepareAccuracySnapshot', () => {
  it('opens the breakdown tab before waiting for activityBreakdownRows (no 90s stall when loadActivityBreakdown alone leaves rows null)', async () => {
    const events: string[] = [];
    const selectedPlayers = ACCURACY_FIXTURE_ACCOUNTS.map((a) => ({
      game: a.game,
      membershipId: a.membershipId,
      membershipType: a.membershipType,
      displayName: a.key,
    }));
    const perPlatformStats = selectedPlayers.map((p) => ({
      accountKey: canonicalAccountKey(p),
      timeInActivitiesLoaded: true,
    }));
    const host: any = {
      activeTab: 'firsts',
      selectedPlayers,
      characters: Object.fromEntries(
        selectedPlayers.map((p) => [canonicalAccountKey(p), [{ characterId: `char-${p.game}` }]])
      ),
      perPlatformStats,
      getPlayerKey: (p: any) => canonicalAccountKey(p),
      filteredActivitiesForDate: [],
      accountStats: { totalActivityCount: 1, totalSeals: 1 },
      guardianFirstsMap: Object.fromEntries(
        selectedPlayers.map((p) => [canonicalAccountKey(p), [{ name: 'Vault of Glass', type: 'raid' }]])
      ),
      aggregatedTitles: [{ name: 'Fatebreaker' }],
      loadingActivityBreakdown: false,
      activityBreakdownRows: null,
      breakdownActiveTimeSeconds: 0,
      selectedDate: '',
      loadingActivities: {},
      dateActivityLoading: false,
      loading: {},
      profileLoadInProgress: false,
      tyraNotesContext: { tab: 'other' },
      validateAndSetDate(d: string) {
        host.selectedDate = d;
      },
      async onDateSearch() {
        /* no-op */
      },
      async loadActivityBreakdown() {
        events.push('loadActivityBreakdown');
        // Mirrors PlayerSearchUiMixin.loadActivityBreakdown: updates active time,
        // does NOT populate activityBreakdownRows (those come from onUnifiedYearView).
        host.breakdownActiveTimeSeconds = 3600;
        host.loadingActivityBreakdown = false;
      },
      async onTabChange(tab: string) {
        events.push(`onTabChange:${tab}`);
        host.activeTab = tab;
        if (tab === 'breakdown') {
          await host.loadActivityBreakdown();
          // Simulate <app-time-story-tab> emitting (yearView) -> onUnifiedYearView after mount.
          setTimeout(() => {
            host.activityBreakdownRows = [{ key: 'raid', name: 'Raid', runs: 10 }];
          }, 20);
        }
      },
      pgcrApiService: {
        async fetchPlayedWithStats() {
          return { partners: [{ displayName: 'Guardian', activitiesTogether: 5 }] };
        },
      },
      activityBreakdownService: {
        async getActivityCountsForScopes() {
          return [{ key: 'raid', runs: 10 }];
        },
      },
      activityDb: {
        async getActivitiesForMembershipAndGame() {
          return [];
        },
      },
      async calculateAccountStats() {
        /* no-op */
      },
    };

    const res = await prepareAccuracySnapshot(host);

    expect(events).toContain('onTabChange:breakdown');
    expect(events.filter((e) => e === 'onTabChange:breakdown').length).toBe(1);
    expect(events.indexOf('onTabChange:breakdown')).toBeLessThan(
      events.indexOf('loadActivityBreakdown')
    );
    expect(host.activityBreakdownRows?.length).toBe(1);
    expect(res.tabsNonEmpty.breakdown).toBe(true);
    expect(isValidPhaseTiming(res.phaseTimings.breakdownTabLoad)).toBe(true);
    expect(res.phaseTimings.tabs.perTab?.['breakdown']).toEqual(res.phaseTimings.breakdownTabLoad);
  }, 20_000);

  it('waits for character lists, then fails with the pending account key', async () => {
    const selectedPlayers = ACCURACY_FIXTURE_ACCOUNTS.map((a) => ({
      game: a.game,
      membershipId: a.membershipId,
      membershipType: a.membershipType,
      displayName: a.key,
    }));
    const host: any = {
      selectedPlayers,
      characters: {},
      accuracyCharacterTimeoutMs: 40,
      getPlayerKey: (p: any) => canonicalAccountKey(p),
      perPlatformStats: [],
      activityDb: {
        async getActivitiesForMembershipAndGame() {
          return [];
        },
      },
    };
    let message = '';
    try {
      await prepareAccuracySnapshot(host);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain(ACCURACY_FIXTURE_ACCOUNTS[0].key);
  }, 20_000);
});
