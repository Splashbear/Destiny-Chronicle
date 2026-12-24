import { ActivityFirstCompletion } from '../models/guardian-firsts.model';
import { ActivityHistory } from '../models/activity-history.model';
import { guardianFirstsDedupKey, ownClearSoloFlags } from './guardian-firsts-dedupe';
import {
  collectFirstsTabMilestonesOnDate,
  raidDungeonFirstsShownOnCards,
} from './anniversary-helper';
import { AnniversaryFirst } from '../components/anniversary-celebration-banner/anniversary-celebration-banner.component';
import { isPlaceholderBungieIcon } from './bungie-icon-path';
import {
  anniversaryFirstDedupeKey,
  firstsDisplayNameWithDifficulty,
} from './firsts-display-name';
import { AnniversaryFirstScope } from './anniversary-first-label';
import { dedupeFirstCompletionsEarliest } from './guardian-firsts-dedupe';

export interface AnniversaryFirstEverInput {
  activity: ActivityHistory;
  name: string;
  game: 'D1' | 'D2';
  platform?: string;
  membershipId?: string;
}

export interface AnniversaryPlatformScope {
  platform: string;
  game: 'D1' | 'D2';
  firsts: ActivityFirstCompletion[];
  displayedRaidDungeonFirsts: ActivityFirstCompletion[];
  firstEvers: AnniversaryFirstEverInput[];
}

export interface AnniversaryBannerResolvers {
  getActivityName(activity: ActivityHistory | ActivityFirstCompletion, isD1: boolean): string;
  formatDate(dateString: string): string;
  resolveIconUrl(referenceId: string | number, isD1: boolean): string | null;
  resolveFirstCompletionImage(first: ActivityFirstCompletion): string | null;
  resolvePgcrImageUrl(referenceId: string | number, isD1: boolean): string | null;
  getFirstClearFireteam(first: ActivityFirstCompletion): string | null;
  resolvePlatform(args: {
    first: ActivityFirstCompletion | ActivityHistory;
    game: 'D1' | 'D2';
    firstEvers: AnniversaryFirstEverInput[];
  }): string | undefined;
}

/**
 * Build anniversary banner rows for the selected calendar date (CODE_CLEANUP_SPEC).
 * Pure aside from resolvers for names/images/platform.
 */
function mergeEarliestFirsts(lists: ActivityFirstCompletion[][]): ActivityFirstCompletion[] {
  const rawFirsts: ActivityFirstCompletion[] = [];
  for (const list of lists) {
    for (const first of list) {
      const key = guardianFirstsDedupKey(first);
      const existing = rawFirsts.find(f => guardianFirstsDedupKey(f) === key);
      if (!existing) {
        rawFirsts.push(first);
      } else if (new Date(first.completionDate) < new Date(existing.completionDate)) {
        rawFirsts[rawFirsts.indexOf(existing)] = first;
      }
    }
  }
  return rawFirsts;
}

function earliestFirstEverInputs(firstEvers: AnniversaryFirstEverInput[]): AnniversaryFirstEverInput[] {
  const byGame = new Map<string, AnniversaryFirstEverInput>();
  for (const candidate of firstEvers) {
    const key = candidate.game;
    const existing = byGame.get(key);
    if (!existing || new Date(candidate.activity.period) < new Date(existing.activity.period)) {
      byGame.set(key, candidate);
    }
  }
  return [...byGame.values()];
}

function instanceKey(row: AnniversaryFirst): string {
  return `${row.game}|${row.instanceId || ''}|${row.completionDate || ''}|${row.type}`;
}

export function buildAnniversaryBannerRows(input: {
  selectedDate: string;
  selectedPlayersLength: number;
  rawFirstsByPlayer: ActivityFirstCompletion[][];
  displayedRaidDungeonFirsts: ActivityFirstCompletion[];
  firstEvers: AnniversaryFirstEverInput[];
  platformScopes?: AnniversaryPlatformScope[];
  resolvers: AnniversaryBannerResolvers;
}): AnniversaryFirst[] {
  const { selectedDate, resolvers } = input;
  if (!selectedDate || !input.selectedPlayersLength) return [];

  const overall = buildScopedAnniversaryRows({
    selectedDate,
    rawFirsts: mergeEarliestFirsts(input.rawFirstsByPlayer),
    displayedRaidDungeonFirsts: dedupeFirstCompletionsEarliest(
      input.displayedRaidDungeonFirsts.map((first) => ({ ...first }))
    ),
    firstEvers: earliestFirstEverInputs(input.firstEvers),
    resolvers,
    firstScope: 'overall',
  });

  const seen = new Set(overall.map(instanceKey));
  const platformRows: AnniversaryFirst[] = [];
  for (const scope of input.platformScopes || []) {
    const rows = buildScopedAnniversaryRows({
      selectedDate,
      rawFirsts: mergeEarliestFirsts([scope.firsts]),
      displayedRaidDungeonFirsts: dedupeFirstCompletionsEarliest(
        scope.displayedRaidDungeonFirsts.map((first) => ({ ...first }))
      ),
      firstEvers: earliestFirstEverInputs(scope.firstEvers),
      resolvers,
      firstScope: 'platform',
      platform: scope.platform,
    });
    for (const row of rows) {
      const key = instanceKey(row);
      if (seen.has(key)) continue;
      // Same clear already celebrated as the overall first.
      if (row.instanceId && overall.some(o => o.instanceId && o.instanceId === row.instanceId && o.game === row.game)) {
        continue;
      }
      seen.add(key);
      platformRows.push(row);
    }
  }

  return [...overall, ...platformRows];
}

function buildScopedAnniversaryRows(input: {
  selectedDate: string;
  rawFirsts: ActivityFirstCompletion[];
  displayedRaidDungeonFirsts: ActivityFirstCompletion[];
  firstEvers: AnniversaryFirstEverInput[];
  resolvers: AnniversaryBannerResolvers;
  firstScope: AnniversaryFirstScope;
  platform?: string;
}): AnniversaryFirst[] {
  const { selectedDate, resolvers } = input;
  const [targetYear] = selectedDate.split('-').map(Number);
  const firsts = raidDungeonFirstsShownOnCards(input.rawFirsts, input.displayedRaidDungeonFirsts);

  const matches = collectFirstsTabMilestonesOnDate(
    firsts,
    selectedDate,
    input.firstEvers.map(({ activity, name, game }) => ({ activity, name, game }))
  );

  const anniversaries: AnniversaryFirst[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    const first = match.first as ActivityFirstCompletion & ActivityHistory;
    const isHistory = !('type' in first) || match.type === 'first-ever';
    const rawName =
      isHistory && !first.name
        ? resolvers.getActivityName(
            first as ActivityHistory,
            ((first as any).game || 'D2') === 'D1'
          )
        : first.name ||
          resolvers.getActivityName(first as ActivityHistory, first.game === 'D1');
    const completionDate = first.completionDate || first.period;
    const instanceId = first.instanceId || first.activityDetails?.instanceId;
    const game = (first.game ||
      input.firstEvers.find(fe => fe.activity === match.first)?.game ||
      'D2') as 'D1' | 'D2';
    const completionYear = new Date(completionDate).getFullYear();
    const yearsAgo = targetYear - completionYear;
    const platform = input.platform || resolvers.resolvePlatform({
      first,
      game,
      firstEvers: input.firstEvers,
    });

    const isD1 = game === 'D1';
    const referenceId =
      (first as ActivityFirstCompletion).referenceId ||
      (first as ActivityHistory).activityDetails?.referenceId;
    const activityName = firstsDisplayNameWithDifficulty({
      game,
      name: rawName,
      referenceId,
    });

    const key = anniversaryFirstDedupeKey({
      type: match.type,
      game,
      activityName,
      completionDate,
      referenceId,
    });
    if (seen.has(key)) continue;
    seen.add(key);
    let iconUrl: string | null = null;
    let pgcrImageUrl: string | null = null;
    if (referenceId != null) {
      iconUrl = resolvers.resolveIconUrl(referenceId, isD1);
      if (iconUrl && isPlaceholderBungieIcon(iconUrl)) {
        iconUrl = null;
      }
      if (match.type !== 'first-ever') {
        pgcrImageUrl = resolvers.resolveFirstCompletionImage(first as ActivityFirstCompletion);
      } else {
        pgcrImageUrl = resolvers.resolvePgcrImageUrl(referenceId, isD1);
      }
      // Many dungeon/raid variants ship missing_icon_d2; use PGCR art for thumbs/share.
      if (!iconUrl && pgcrImageUrl) {
        iconUrl = pgcrImageUrl;
      }
    }

    const ft = first as ActivityFirstCompletion;
    const fireteam = anniversaryFireteamFacts(ft, match.type, resolvers.getFirstClearFireteam);

    anniversaries.push({
      first: match.first,
      type: match.type,
      activityName,
      year: completionYear,
      yearsAgo,
      game,
      platform,
      completionDate,
      dateLabel: resolvers.formatDate(completionDate),
      instanceId,
      firstScope: input.firstScope,
      iconUrl,
      pgcrImageUrl,
      fireteamLabel: fireteam.label,
      fireteamNames: fireteam.names,
    });
  }

  return anniversaries;
}

/**
 * Names from the first-clear PGCR. Solo clears stay "alone" (no roster).
 * When names are missing, fall back to a size label — never invent guardians.
 */
export function anniversaryFireteamFacts(
  first: ActivityFirstCompletion,
  type: AnniversaryFirst['type'],
  getFirstClearFireteam: (first: ActivityFirstCompletion) => string | null
): { label: string | null; names: string[] } {
  const own = ownClearSoloFlags(first);
  if (type === 'solo' || type === 'solo-flawless' || own.solo || own.soloFlawless) {
    return { label: 'alone', names: [] };
  }
  const direct = (first.fireteamNames || []).map((n) => String(n).trim()).filter(Boolean);
  const fromLabel = direct.length
    ? direct
    : (getFirstClearFireteam(first) || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  if (fromLabel.length) {
    return { label: null, names: fromLabel };
  }
  if (typeof first.fireteamSize === 'number' && first.fireteamSize > 0) {
    return { label: `Fireteam of ${first.fireteamSize}`, names: [] };
  }
  return { label: null, names: [] };
}
