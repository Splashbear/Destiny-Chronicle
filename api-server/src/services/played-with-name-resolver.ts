import { logger } from '../utils/logger';

interface OverrideLike {
  exists(instanceId: string, game: 'D1' | 'D2'): boolean;
  get(instanceId: string, game: 'D1' | 'D2'): unknown;
}

interface ArchiveLike {
  getActivitiesByInstanceId(
    instanceId: string,
    game?: 'D1' | 'D2'
  ): Promise<Array<{ membership_id: unknown; display_name?: string | null }>>;
  getD1PartnerNames?(requests: Array<{ instanceId: string; membershipId: string }>): Promise<Array<string | null>>;
}

function overrideName(store: OverrideLike | undefined, instanceId: string, membershipId: string, game: 'D1' | 'D2'): string | null {
  if (!store || !store.exists(instanceId, game)) return null;
  try {
    const pgcr = store.get(instanceId, game) as {
      Response?: { entries?: Array<{ player?: { destinyUserInfo?: { membershipId?: unknown; displayName?: unknown } } }> };
    } | null;
    const entries = pgcr?.Response?.entries || [];
    const hit = entries.find((e) => String(e.player?.destinyUserInfo?.membershipId) === membershipId);
    const name = String(hit?.player?.destinyUserInfo?.displayName || '').trim();
    return name || null;
  } catch (error) {
    logger.warn('Failed to resolve name from override', { instanceId, membershipId, game, error });
    return null;
  }
}

/** Resolve partner names from reports of the same game: D1 and D2 instance ids overlap. */
export function createPlayedWithNameResolvers(archive: ArchiveLike, overrides?: OverrideLike) {
  const resolveName = async (instanceId: string, membershipId: string, game: 'D1' | 'D2' = 'D2'): Promise<string | null> => {
    const fromOverride = overrideName(overrides, instanceId, membershipId, game);
    if (fromOverride) return fromOverride;
    const rows = await archive.getActivitiesByInstanceId(instanceId, game);
    const hit = rows.find((r) => String(r.membership_id) === membershipId && r.display_name);
    return hit ? hit.display_name || null : null;
  };

  const resolveD1Names = async (
    requests: Array<{ instanceId: string; membershipId: string }>
  ): Promise<Array<string | null>> => {
    const out = requests.map((r) => overrideName(overrides, r.instanceId, r.membershipId, 'D1'));
    const pending = requests.map((r, i) => ({ r, i })).filter(({ i }) => !out[i]);
    if (!pending.length) return out;
    if (archive.getD1PartnerNames) {
      const names = await archive.getD1PartnerNames(pending.map(({ r }) => r));
      pending.forEach(({ i }, j) => { out[i] = names[j] || null; });
    } else {
      for (const { r, i } of pending) {
        try {
          out[i] = await resolveName(r.instanceId, r.membershipId, 'D1');
        } catch (e) {
          logger.debug('Played With name lookup failed', { error: String(e) });
        }
      }
    }
    return out;
  };

  return { resolveName, resolveD1Names };
}
