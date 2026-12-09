/**
 * Build lean Tyra story inputs from already-loaded Time Story / Played With data.
 * No Bungie calls. No archive gap-fill. No game-report rescan beyond using cached rows.
 */

import type { UnifiedBreakdownSource } from './unified-breakdown-year';
import type { PlayedWithInstanceRoster } from '../core/data/archive-api.service';
import {
  isRaidActivity,
  type TyraStoryActivity,
  type TyraStoryGameRoster,
  type TyraStoryPartner,
  type TyraStorySources,
} from './tyra-stories';

/** D1 and D2 instance ids both start at 1 — always key by game + instance. */
export function tyraStoryInstanceKey(
  game: 'D1' | 'D2' | string,
  instanceId: string | number
): string {
  return `${game === 'D1' ? 'D1' : 'D2'}|${String(instanceId)}`;
}

/** Map Time Story unified records to story activities (unique per game + instance). */
export function tyraStoryActivitiesFromRecords(
  records: UnifiedBreakdownSource[] | null | undefined
): TyraStoryActivity[] {
  const out: TyraStoryActivity[] = [];
  const seen = new Set<string>();
  for (const row of records || []) {
    const instanceId = row.instanceId != null ? String(row.instanceId) : '';
    if (!instanceId) continue;
    if (!row.period || (row.game !== 'D1' && row.game !== 'D2')) continue;
    const key = tyraStoryInstanceKey(row.game, instanceId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      instanceId,
      period: row.period,
      game: row.game,
      mode: row.mode,
      referenceId: row.referenceId,
      sectionKey: row.sectionKey,
      seconds: Number(row.seconds) || 0,
      activityName: row.baseName || row.variantName || null,
    });
  }
  return out;
}

/** D2 raid instance ids from story activities (Shattered Throne excluded by isRaidActivity). */
export function tyraStoryRaidInstanceIds(activities: TyraStoryActivity[]): string[] {
  return activities.filter(a => a.game === 'D2' && isRaidActivity(a)).map(a => a.instanceId);
}

/** Map /played-with/rosters payload into story roster rows. */
export function tyraStoryRostersFromApi(
  rosters: Record<string, PlayedWithInstanceRoster> | null | undefined
): TyraStoryGameRoster[] {
  const out: TyraStoryGameRoster[] = [];
  for (const [instanceId, row] of Object.entries(rosters || {})) {
    if (!row || row.state === 'unknown') continue;
    out.push({
      instanceId: String(instanceId),
      durationSeconds: 0, // roster API has no duration; story uses activity seconds
      period: '',
      state: row.state === 'solo' ? 'solo' : 'with',
      partnerNames:
        row.state === 'solo'
          ? []
          : (row.names || []).map(n => String(n.displayName || '').trim()).filter(Boolean),
    });
  }
  return out;
}

export function buildTyraStorySources(input: {
  pending?: boolean;
  timeZone?: string | null;
  asOfYear?: number;
  records?: UnifiedBreakdownSource[] | null;
  partners?: TyraStoryPartner[] | null;
  d2Rosters?: TyraStoryGameRoster[] | null;
}): TyraStorySources {
  const activities = tyraStoryActivitiesFromRecords(input.records);
  // Fill roster periods/durations from matching activities when the roster API omits them.
  const byKey = new Map(
    activities.map(a => [tyraStoryInstanceKey(a.game, a.instanceId), a])
  );
  const d2Rosters = (input.d2Rosters || []).map(r => {
    const a = byKey.get(tyraStoryInstanceKey('D2', r.instanceId));
    return {
      ...r,
      period: r.period || a?.period || '',
      durationSeconds:
        r.durationSeconds > 0 ? r.durationSeconds : a?.seconds || 0,
    };
  });
  // Stamp soloStatus from known roster state (empty names on "with" is not solo).
  const rosterByKey = new Map(
    d2Rosters.map(r => [tyraStoryInstanceKey('D2', r.instanceId), r])
  );
  for (const a of activities) {
    if (a.game !== 'D2') continue;
    const r = rosterByKey.get(tyraStoryInstanceKey('D2', a.instanceId));
    if (!r) continue;
    if (r.state === 'solo') a.soloStatus = 'solo';
    else if (r.state === 'with') a.soloStatus = 'with';
    else if (r.state === 'unknown') a.soloStatus = 'unknown';
    // Missing state + empty names → unknown (never solo). Names present → with.
    else a.soloStatus = r.partnerNames.length === 0 ? 'unknown' : 'with';
  }
  return {
    pending: !!input.pending,
    timeZone: input.timeZone || null,
    asOfYear: input.asOfYear,
    activities,
    partners: input.partners || null,
    d2Rosters,
  };
}
