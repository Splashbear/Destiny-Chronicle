// @ts-nocheck
/** Session wipe for replace-mode primary select (CODE_CLEANUP_SPEC). */

/** Wipe local activity caches after DB clear-all (CODE_CLEANUP_SPEC). */
export function resetAfterClearAllActivities(c: any): void {
  c.activities = {};
  c.clearCache();
  c.accountStats = {
    totalTime: 0,
    totalActivityTime: 0,
    bungieTotalTime: 0,
    totalActivityCount: 0,
    totalSeals: 0,
    perType: {},
  };
  c.perPlatformStats = [];
  c.syncActivityStore();
  c.cdr.detectChanges();
}

export function resetSessionForPrimarySelect(c: any): void {
  c.activities = {};
  c.characters = {};
  c.selectedCharacterIds = {};
  c.groupedActivitiesByAccount = [];
  c.processedActivities = [];
  c.filteredActivities$.next([]);
  c.filteredActivitiesForDate = [];
  c.timeStoryGroupFilter = null;
  c.timeStoryYearFilter = null;
  c.timeStoryDateBeforeFilter = null;
  c.loadingAccountStats = true;
  c.accountStats = {
    totalTime: 0,
    totalActivityTime: 0,
    bungieTotalTime: 0,
    totalActivityCount: 0,
    totalSeals: 0,
    perType: {},
  };
  c.perPlatformStats = [];
  c.activityBreakdownRows = null;
  c.tyraAllYearsBreakdownRows = null;
  c.activityBreakdownGroups = [];
  c.breakdownActiveTimeSeconds = 0;
  c.tyraInsightEras = null;
  c.tyraInsightYearBarsByGame = null;
  c.tyraSeasonColumns = null;
  c.tyraMedalsLean = null;
  c.tyraInsightDayRollup = null;
  c.tyraInsightPending = false;
  c.tyraStoryRecords = null;
  c.tyraStoryRosters = null;
  c.tyraStoryFetchKey = '';
  c.tyraStoryFetchInflight = null;
  c.tyraPanelWorkToken = (c.tyraPanelWorkToken || 0) + 1;
  c.tyraPeekInflight = null;
  c.tyraPgcrFillInflight = null;
  try {
    c.fireteamStats?.clearLastKnownPartners?.();
  } catch {
    /* ignore */
  }
  c.breakdownActiveDurationIncomplete = false;
  c.syncActivityStore();
  c.guardianFirsts = [];
  c.playerTitles = {};
  c.aggregatedTitles = [];
  // Wait for background D2 title loads; D1-only lookups have nothing to wait for.
  const hasD2 = (c.selectedPlayers || []).some(
    (p: { game?: string }) => (p.game || 'D2') !== 'D1'
  );
  c.loadingTitlesOverall = hasD2;
  c.loadingTitles = {};
  c.firstFullSyncDone = false;
  c.syncedPlayers.clear();
  c.accountLoadingStatus.clear();
  c.accountLoadingStatuses = [];
  c.selectedAccountKeysForActivities = new Set();
  c.selectedAccountKeysForAccomplishments = new Set();
  c.selectedAccountKeysForBreakdown = new Set();
  c.selectedAccountKeysForFirsts = new Set();
  c.siteAccountFilterKeysCacheKey = '';
  c.siteAccountFilterKeysCache = [];
}
