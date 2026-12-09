/**
 * Client-side Played With roster filters (mirrors archive SQL caps / bot list).
 * Used when filling Tyra story solo status from the browser PGCR cache.
 */

/** Known checkpoint/carry bot accounts — games containing them are skipped. */
export const KNOWN_CHECKPOINT_BOT_IDS: ReadonlySet<string> = new Set([
  '4611686018518440725',
  '4611686018518935262', // LuckBot9#961
  '4611686018537190973', // luckbot9#8561
  '4611686018540181977',
  '4611686018540204958', // destinycheckpoints#499
  '4611686018557682779', // DestinyCheckpoints#2859
  '4611686018536692735',
  '4611686018537888002', // TravelersChosenTeam#8992
  '4611686018555366187',
  '4611686018555366367', // D2Catalysts#662
]);

export const RAID_MODE = 4;
/** Distinct players (pruned PGCR) — archive uses character-row caps (×3). */
export const RAID_PLAYER_CAP = 6;
export const GLITCH_RAID_PLAYER_CAP = 12;
export const GLITCH_FROM = '2021-02-26';
export const GLITCH_TO_EXCL = '2021-03-17';

export type PgcrRosterClass =
  | { state: 'solo' }
  | { state: 'with'; names: string[] }
  | { state: 'unknown' };

function uniqueIds(ids: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const s = id != null ? String(id).trim() : '';
    if (s) out.add(s);
  }
  return [...out];
}

function periodDay(period: string | null | undefined): string {
  return String(period || '').slice(0, 10);
}

function inGlitchWindow(period: string | null | undefined): boolean {
  const d = periodDay(period);
  return !!d && d >= GLITCH_FROM && d < GLITCH_TO_EXCL;
}

/**
 * Classify a raid PGCR for story solo/with use.
 * Oversized lobbies and known checkpoint bots → unknown (do not count as solo).
 */
export function classifyRaidRosterFromPgcr(
  pgcr: {
    entries?: any[];
    players?: Array<{ id?: string; name?: string }>;
    period?: string;
    mode?: number;
  } | null | undefined,
  ownIds: ReadonlySet<string>,
  periodHint?: string | null
): PgcrRosterClass {
  if (!pgcr) return { state: 'unknown' };

  const period = periodHint || pgcr.period || '';
  let ids: string[] = [];
  let nameById = new Map<string, string>();

  if (Array.isArray(pgcr.entries) && pgcr.entries.length > 0) {
    ids = uniqueIds(
      pgcr.entries.map((e: any) => e?.player?.destinyUserInfo?.membershipId)
    );
    for (const e of pgcr.entries) {
      const id = String(e?.player?.destinyUserInfo?.membershipId || '').trim();
      if (!id) continue;
      const name = String(
        e?.player?.destinyUserInfo?.bungieGlobalDisplayName ||
          e?.player?.destinyUserInfo?.displayName ||
          ''
      ).trim();
      if (name && !nameById.has(id)) nameById.set(id, name);
    }
  }
  if (!ids.length && Array.isArray(pgcr.players) && pgcr.players.length > 0) {
    ids = uniqueIds(pgcr.players.map(p => p?.id));
    for (const p of pgcr.players) {
      const id = String(p?.id || '').trim();
      if (!id) continue;
      const name = String(p?.name || '').trim();
      if (name && !nameById.has(id)) nameById.set(id, name);
    }
  }
  if (!ids.length) return { state: 'unknown' };

  if (ids.some(id => KNOWN_CHECKPOINT_BOT_IDS.has(id))) {
    return { state: 'unknown' };
  }

  const cap = inGlitchWindow(period) ? GLITCH_RAID_PLAYER_CAP : RAID_PLAYER_CAP;
  if (ids.length > cap) return { state: 'unknown' };

  const others = ids.filter(id => !ownIds.has(id));
  if (!others.length) return { state: 'solo' };
  const names = others
    .map(id => nameById.get(id) || '')
    .map(n => n.trim())
    .filter(Boolean);
  return { state: 'with', names };
}
