/**
 * Per-instance fireteam rosters for the Activities / On This Day toggle.
 * PvE: AccountSummary.g. PvP/Gambit: archive instance rows filtered by fireteam_id.
 */
import { ArchiveService } from './archive.service';
import { AccountSummary, readAccountSummary } from './played-with-account';
import { PRIVATE_GUARDIAN } from './played-with.service';
import { isPartialArchiveRoster } from '../utils/pgcr-archive-roster';
import { SummaryStore } from './played-with-summary.store';

export const ROSTERS_INSTANCE_CAP = 120;

export type RosterState = 'with' | 'solo' | 'unknown';

export interface RosterName {
  displayName: string;
  membershipId: string;
}

export interface InstanceRoster {
  state: RosterState;
  names?: RosterName[];
}

export interface RostersResponse {
  pending: boolean;
  partial: boolean;
  rosters: Record<string, InstanceRoster>;
}

function shortName(raw: string | null | undefined): string {
  const s = String(raw || '').trim();
  if (!s) return PRIVATE_GUARDIAN;
  const hash = s.indexOf('#');
  return hash > 0 ? s.slice(0, hash) : s;
}

function truncateIds(ids: string[]): string[] {
  return [...new Set(ids.map(String).filter((s) => /^\d{1,20}$/.test(s)))].slice(
    0,
    ROSTERS_INSTANCE_CAP
  );
}

/** Merge PvE rosters from already-built v2 summaries (own accounts excluded). */
export function rostersFromSummaries(
  sums: AccountSummary[],
  ownIds: string[],
  instanceIds: string[]
): { rosters: Record<string, InstanceRoster>; pending: boolean; partial: boolean } {
  const want = new Set(truncateIds(instanceIds));
  const own = new Set([...ownIds, ...sums.map((s) => s.id)]);
  const byIid = new Map<string, Map<string, { name: string; per: string }>>();

  for (const s of sums) {
    for (const [iid, , period, partnerIndexes] of s.g || []) {
      if (!want.has(String(iid))) continue;
      let m = byIid.get(String(iid));
      if (!m) {
        m = new Map();
        byIid.set(String(iid), m);
      }
      for (const i of partnerIndexes || []) {
        const mid = s.pids[i];
        if (!mid || own.has(mid)) continue;
        const nm = s.pnames[i] || '';
        const cur = m.get(mid);
        if (!cur || (period && period > cur.per)) {
          m.set(mid, { name: nm, per: period || '' });
        }
      }
    }
  }

  const rosters: Record<string, InstanceRoster> = {};
  for (const iid of want) {
    if (!byIid.has(iid)) {
      // Missing from every ready summary → unknown (not solo).
      rosters[iid] = { state: 'unknown' };
      continue;
    }
    const partners = [...byIid.get(iid)!.entries()];
    if (!partners.length) {
      rosters[iid] = { state: 'solo', names: [] };
      continue;
    }
    rosters[iid] = {
      state: 'with',
      names: partners.map(([membershipId, v]) => ({
        membershipId,
        displayName: shortName(v.name) || PRIVATE_GUARDIAN,
      })),
    };
  }

  return {
    rosters,
    pending: sums.length === 0 && ownIds.length > 0,
    partial: sums.length > 0 && sums.length < ownIds.length,
  };
}

/** PvP/Gambit: archive instance roster filtered to the looked-up account's fireteam_id. */
export async function rosterFromArchiveFireteam(
  archive: ArchiveService,
  instanceId: string,
  ownIds: string[]
): Promise<InstanceRoster> {
  const own = new Set(ownIds.map(String));
  let rows;
  try {
    rows = await archive.getActivitiesByInstanceId(String(instanceId), 'D2');
  } catch {
    return { state: 'unknown' };
  }
  if (!rows?.length || isPartialArchiveRoster(rows)) {
    return { state: 'unknown' };
  }
  const mine = rows.find((r) => own.has(String(r.membership_id)));
  const ft = String(mine?.fireteam_id ?? '').trim();
  if (!mine || !ft) {
    return { state: 'unknown' };
  }
  const seen = new Map<string, string>();
  for (const r of rows) {
    if (String(r.fireteam_id ?? '').trim() !== ft) continue;
    const mid = String(r.membership_id || '');
    if (!mid || own.has(mid)) continue;
    if (seen.has(mid)) continue;
    seen.set(mid, shortName(r.display_name) || PRIVATE_GUARDIAN);
  }
  if (!seen.size) {
    return { state: 'solo', names: [] };
  }
  return {
    state: 'with',
    names: [...seen.entries()].map(([membershipId, displayName]) => ({
      membershipId,
      displayName,
    })),
  };
}

export async function buildPlayedWithRosters(opts: {
  store: SummaryStore | null | undefined;
  archive: ArchiveService;
  membershipIds: string[];
  instanceIds: string[];
  fireteamInstanceIds: string[];
}): Promise<RostersResponse> {
  const membershipIds = [
    ...new Set(
      opts.membershipIds.map(String).filter((s) => /^\d{1,20}$/.test(s))
    ),
  ]
    .sort()
    .slice(0, 10);
  const pveRaw = Array.isArray(opts.instanceIds) ? opts.instanceIds.map(String) : [];
  const pvpRaw = Array.isArray(opts.fireteamInstanceIds)
    ? opts.fireteamInstanceIds.map(String)
    : [];
  // Combined cap 120 — prefer request order: PvE then PvP.
  const combined = truncateIds([...pveRaw, ...pvpRaw]);
  const pveSet = new Set(pveRaw);
  const instanceIds = combined.filter((id) => pveSet.has(id));
  const fireteamInstanceIds = combined.filter((id) => !pveSet.has(id));

  const rosters: Record<string, InstanceRoster> = {};
  let pending = false;
  let partial = false;

  if (instanceIds.length && opts.store) {
    const sums: AccountSummary[] = [];
    for (const id of membershipIds) {
      const s = readAccountSummary(opts.store.dir, id);
      if (s) sums.push(s);
    }
    const fromSum = rostersFromSummaries(sums, membershipIds, instanceIds);
    Object.assign(rosters, fromSum.rosters);
    pending = fromSum.pending;
    partial = fromSum.partial || partial;
  } else if (instanceIds.length) {
    for (const id of instanceIds) rosters[id] = { state: 'unknown' };
    pending = true;
  }

  for (const iid of fireteamInstanceIds) {
    const r = await rosterFromArchiveFireteam(opts.archive, iid, membershipIds);
    rosters[iid] = r;
    if (r.state === 'unknown') partial = true;
  }

  return { pending, partial, rosters };
}
