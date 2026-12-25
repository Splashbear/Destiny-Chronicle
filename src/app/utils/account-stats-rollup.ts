import { getCharacterMinutesPlayed } from './character-profile';
import { PlatformStats } from '../models/platform-stats.model';
import { PlayerSearchDisplay } from '../models/player-search-display.model';
import { ActivityHistory } from '../models/activity-history.model';
import { canonicalAccountKey } from './account-key';
import { activityDurationSeconds, isDurationCappedSeconds } from './activity-duration-seconds';
import { dedupeByInstanceId } from './activity-history-filters';
import { isStoredSocialActivity } from './sum-stored-activity-time';

const ALLOWED_PER_TYPES = [
  'raid',
  'dungeon',
  'strike',
  'nightfall',
  'crucible',
  'gambit',
  'sparrow-racing-league',
  'other',
] as const;

export type PerTypeStats = { [type: string]: { count: number; time: number } };

export interface PerTypeAggregateResult {
  perType: PerTypeStats;
  /** True if any row's duration hit the uint16 cap (32767s). */
  capped: boolean;
}

/**
 * Bucket stored activities into per-type count/time for Account Summary.
 * Deduplicates by instanceId per account key and excludes social spaces so
 * `sum(perType[t].time)` matches `sumStoredActivityTime` / "Time in activities".
 */
export function aggregatePerTypeFromActivities(
  activitiesByKey: { [key: string]: ActivityHistory[] | undefined },
  getActivityType: (referenceId: any, mode: any, accountKey?: string) => string,
  getDurationSeconds: (act: ActivityHistory) => number = activityDurationSeconds
): PerTypeAggregateResult {
  const perType: PerTypeStats = {};
  let capped = false;
  for (const key of Object.keys(activitiesByKey)) {
    const list = dedupeByInstanceId(activitiesByKey[key] || []);
    for (const act of list) {
      if (isStoredSocialActivity(act)) continue;
      const typeName = getActivityType(act.activityDetails?.referenceId, act.activityDetails?.mode, key);
      const safeType = (ALLOWED_PER_TYPES as readonly string[]).includes(typeName)
        ? typeName
        : 'other';
      if (!perType[safeType]) perType[safeType] = { count: 0, time: 0 };
      const seconds = getDurationSeconds(act);
      if (isDurationCappedSeconds(seconds)) capped = true;
      perType[safeType].count++;
      perType[safeType].time += seconds;
    }
  }
  return { perType, capped };
}

export function sumPlaytimeSecondsFromCharacters(
  players: PlayerSearchDisplay[],
  charactersByKey: { [key: string]: any[] | undefined },
  getPlayerKey: (p: PlayerSearchDisplay) => string
): number {
  let totalTime = 0;
  for (const pl of players) {
    const chars = charactersByKey[getPlayerKey(pl)];
    if (!chars || chars.length === 0) continue;
    const minutes = chars.reduce((sum, c) => {
      return sum + getCharacterMinutesPlayed(c, pl.game as 'D1' | 'D2');
    }, 0);
    totalTime += minutes * 60;
  }
  return totalTime;
}

export interface SealAccountIdentity {
  game?: string;
  membershipType?: number;
  membershipId?: string;
}

/** D1 has no seals. D2 holders match only game + membershipType + membershipId. */
export function holderMatchesAccount(holder: any, account: SealAccountIdentity): boolean {
  if (!holder || account.game !== 'D2') return false;
  if (holder.game && holder.game !== 'D2') return false;
  const holderId = String(holder.membershipId || '').trim();
  const accountId = String(account.membershipId || '').trim();
  if (!holderId || !accountId || holderId !== accountId) return false;
  const holderType = Number(holder.membershipType);
  const accountType = Number(account.membershipType);
  if (!Number.isFinite(holderType) || !Number.isFinite(accountType) || holderType !== accountType) {
    return false;
  }
  return true;
}

export function countSealsForAccount(
  aggregatedTitles: any[] | null | undefined,
  account: SealAccountIdentity
): number {
  if (account.game !== 'D2') return 0;
  if (!aggregatedTitles || aggregatedTitles.length === 0) return 0;
  let seals = 0;
  for (const t of aggregatedTitles) {
    if (t.locked) continue;
    if (Array.isArray(t.holders) && t.holders.some((h: any) => holderMatchesAccount(h, account))) {
      seals++;
    }
  }
  return seals;
}

/** Unique completed seals held by any of the given D2 accounts. Not a sum of card counts. */
export function countUniqueSealsForAccounts(
  aggregatedTitles: any[] | null | undefined,
  accounts: SealAccountIdentity[]
): number {
  if (!aggregatedTitles || aggregatedTitles.length === 0) return 0;
  const d2 = (accounts || []).filter((a) => a.game === 'D2');
  if (!d2.length) return 0;
  let seals = 0;
  for (const t of aggregatedTitles) {
    if (t.locked) continue;
    if (
      Array.isArray(t.holders) &&
      t.holders.some((h: any) => d2.some((account) => holderMatchesAccount(h, account)))
    ) {
      seals++;
    }
  }
  return seals;
}

/**
 * Bungie character power for the account card.
 * D2 light 10 is the unequipped start value. A max-level character reporting 10
 * is not a current power level — return undefined so the card shows an em dash.
 */
export function currentCharacterPower(
  character: { light?: number; lightLevel?: number; baseCharacterLevel?: number; level?: number } | null | undefined,
  game: 'D1' | 'D2'
): number | undefined {
  if (!character) return undefined;
  const light = Number(character.light ?? character.lightLevel);
  if (!Number.isFinite(light) || light <= 0) return undefined;
  if (game === 'D2') {
    const base = Number(character.baseCharacterLevel ?? character.level);
    if (light <= 10 && (!Number.isFinite(base) || base >= 50)) return undefined;
  }
  return light;
}

function pickMostRecentlyPlayedCharacter(chars: any[]): any | undefined {
  if (!chars?.length) return undefined;
  return [...chars].sort((a, b) => {
    const aDate = new Date(
      a.dateLastPlayed || a.dateLastPlayedTime || a.lastPlayed || 0
    ).getTime();
    const bDate = new Date(
      b.dateLastPlayed || b.dateLastPlayedTime || b.lastPlayed || 0
    ).getTime();
    return bDate - aDate;
  })[0];
}

export interface PlatformRollupInput {
  players: PlayerSearchDisplay[];
  charactersByKey: { [key: string]: any[] | undefined };
  aggregatedTitles: any[] | null | undefined;
  activityCountByKey: Map<string, number>; // canonical account key → count
  /** IndexedDB activity-time sum per canonical account key (optional). */
  activityTimeByKey?: Map<
    string,
    { seconds: number; atLeast: boolean; loaded: boolean; incomplete?: boolean }
  >;
  getPlayerKey: (p: PlayerSearchDisplay) => string;
  getClassName: (classType: number) => string;
}

/** Build per-account PlatformStats rows (emblem from most recently played character). */
export function rollupPlatformStats(input: PlatformRollupInput): PlatformStats[] {
  const platformStatsMap: { [key: string]: PlatformStats } = {};

  for (const pl of input.players) {
    const platformName = pl.platform;
    // Must match buildAccountKey / card selection filters (D2|3|mid), not legacy
    // game-platform-membershipId — that mismatch blanked Activities/Firsts/Breakdown.
    const key = canonicalAccountKey(pl);
    const chars = input.charactersByKey[input.getPlayerKey(pl)];
    let time = 0;
    if (chars && chars.length > 0) {
      const minutes = chars.reduce((sum, c) => {
        return sum + getCharacterMinutesPlayed(c, pl.game as 'D1' | 'D2');
      }, 0);
      time = minutes * 60;
    }

    const sealsForPlatform = countSealsForAccount(input.aggregatedTitles, {
      game: pl.game,
      membershipType: pl.membershipType,
      membershipId: pl.membershipId,
    });
    const counted = input.activityCountByKey.get(key);
    const activityCountLoaded = counted != null;
    const acts = activityCountLoaded ? counted : 0;

    if (!platformStatsMap[key]) {
      const actTime = input.activityTimeByKey?.get(key);
      const incomplete = !!actTime?.incomplete;
      const loaded = !incomplete && !!actTime?.loaded;
      platformStatsMap[key] = {
        accountKey: key,
        platform: platformName,
        game: pl.game as 'D1' | 'D2',
        totalTime: 0,
        timeInActivitiesSeconds: loaded ? (actTime?.seconds ?? 0) : 0,
        timeInActivitiesAtLeast: loaded ? !!actTime?.atLeast : false,
        timeInActivitiesLoaded: loaded,
        timeInActivitiesIncomplete: incomplete,
        totalActivities: 0,
        activityCountLoaded: false,
        totalSeals: 0,
      };
    }

    const s = platformStatsMap[key];
    s.totalTime += time;
    if (activityCountLoaded) {
      s.totalActivities += acts;
      s.activityCountLoaded = true;
    }
    s.totalSeals += sealsForPlatform;

    if (!s.emblemBackground && chars && chars.length > 0) {
      const top = pickMostRecentlyPlayedCharacter(chars);
      if (top) {
        // D2 banners are emblemBackgroundPath; D1 banners are backgroundPath.
        // Both are 474x96 strips. emblemPath is the square icon, not the banner.
        s.emblemBackground = top.emblemBackgroundPath || top.backgroundPath || undefined;
        s.emblemIcon = top.emblemPath || undefined;
        s.displayName = pl.displayName;
        if (top.classType !== undefined) {
          s.className = input.getClassName(top.classType);
        }
        s.lightLevel = currentCharacterPower(top, pl.game as 'D1' | 'D2');
      }
    }
  }

  return Object.values(platformStatsMap).filter(
    s =>
      (s.totalTime || 0) > 0 ||
      (s.totalActivities || 0) > 0 ||
      s.activityCountLoaded === false ||
      !!s.timeInActivitiesIncomplete
  );
}
