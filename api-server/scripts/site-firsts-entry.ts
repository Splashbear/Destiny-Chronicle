// Site-path Guardian Firsts runner (bundled for Node by compare-firsts-site.mjs).
// Runs the site's own ActivityDbService Firsts code against an in-memory IndexedDB.
import '@angular/compiler';
import 'fake-indexeddb/auto';
import { of } from 'rxjs';
import { ActivityDbService } from '../../src/app/services/activity-db.service';
import { DestinyManifestService } from '../../src/app/core/data/manifest.service';
import { Destiny1ManifestService } from '../../src/app/services/destiny1-manifest.service';
import { collectPlayerFirstCompletionsDetailed } from '../../src/app/utils/collect-guardian-firsts';
import { convertLightActivityToHistory } from '../../src/app/utils/activity-history-normalize';

export interface SiteRunInput {
  game: 'D1' | 'D2';
  membershipType: number;
  membershipId: string;
  activeCharacterIds: string[];
  activities: any[];
  pgcrs: Record<string, any>;
  d1Defs: any;
  d2Defs: any;
}

export async function runSiteFirsts(input: SiteRunInput) {
  const d1Http = { get: () => of(input.d1Defs) } as any;
  const d1Manifest = new Destiny1ManifestService(d1Http, { getD1Manifest: () => of(null) } as any, { resolve: (x: string) => x } as any);
  await d1Manifest.loadManifest();
  const manifest = Object.create(DestinyManifestService.prototype) as any;
  manifest.d1Manifest = d1Manifest;
  manifest.activityDefs = input.d2Defs;
  manifest.manifestLoaded = { value: true };

  const pgcrs = new Map(Object.entries(input.pgcrs));
  const pgcrMisses: string[] = [];
  const pgcrCache = {
    getBatch: async (ids: string[]) => {
      const m = new Map<string, any>();
      for (const id of ids) if (pgcrs.has(String(id))) m.set(String(id), pgcrs.get(String(id)));
      return m;
    },
    getMissingPGCRs: async (ids: string[]) => ids.filter((id) => !pgcrs.has(String(id))).map(String),
    getD2PGCR: async (id: string) => pgcrs.get(String(id)),
    getD1PGCR: async (id: string) => pgcrs.get(String(id)),
    cacheD2PGCR: async () => {},
    cacheD1PGCR: async () => {},
    setBatch: async () => {},
  };
  const bungie = {
    getPGCR: (id: string) => {
      const p = pgcrs.get(String(id));
      if (!p) pgcrMisses.push(String(id));
      return of(p);
    },
  };

  const db = new ActivityDbService(manifest, bungie as any, pgcrCache as any, {} as any);
  const active = new Set(input.activeCharacterIds.map(String));
  const stored: any[] = [];
  for (const light of input.activities) {
    const ch = String(light.characterId ?? '');
    if (!active.has(ch)) continue;
    const mt = Number(light.membershipType ?? 0);
    // D2 Battle.net (4) rows belong to the same PC account now on Steam (3).
    // Keep every row Bungie returns for this membershipId and game. Cross-save characters
    // include rows recorded under other platforms, and D2 Battle.net rows are membershipType 4.
    const converted: any = convertLightActivityToHistory({ ...light, game: input.game });
    stored.push({
      ...converted,
      // The site stores the account's membershipType on every history row (storeActivities),
      // not the platform the activity was played on, so cross-save rows stay on this account.
      membershipType: input.membershipType,
      membershipId: input.membershipId,
      characterId: ch,
      instanceId: converted.activityDetails?.instanceId,
      mode: converted.activityDetails?.mode,
      game: input.game,
    });
  }
  if (stored.length) await db.addActivities(stored);

  const collected = await collectPlayerFirstCompletionsDetailed(db as any, {
    membershipId: input.membershipId,
    characterIds: input.activeCharacterIds.map(String),
    game: input.game,
    includeD1MembershipStoryFirsts: false,
  });
  const dungeonSoloFirsts = input.game === 'D2' ? await db.getDungeonSoloFirsts(input.membershipId) : [];
  const flawlessRaidClears = input.game === 'D2' ? await db.getFlawlessRaidClears(input.membershipId, input.membershipType) : [];
  try { db.close(); } catch { /* ignore */ }
  return {
    storedRows: stored.length,
    firstCompletions: collected.firstCompletions,
    incomplete: collected.incomplete,
    unverifiedCount: collected.unverifiedCount,
    dungeonSoloFirsts,
    flawlessRaidClears,
    pgcrMisses: [...new Set(pgcrMisses)],
  };
}
