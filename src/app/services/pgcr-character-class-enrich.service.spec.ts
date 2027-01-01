import {
  PgcrCharacterClassEnrichHost,
  PgcrCharacterClassEnrichService,
} from './pgcr-character-class-enrich.service';
import { ActivityHistory } from '../models/activity-history.model';

describe('PgcrCharacterClassEnrichService', () => {
  it('skips when every activity already has characterClass', async () => {
    let batches = 0;
    const host: PgcrCharacterClassEnrichHost = {
      getSelectedPlayers: () => [
        {
          displayName: 'P',
          membershipId: '1',
          membershipType: 2,
          game: 'D2',
          platform: 'PS',
        } as any,
      ],
      getPlayerKey: (p) => `D2|${p.membershipId}`,
      getSelectedCharacterId: () => 'c1',
      getPlatformName: () => 'PS',
      getPgcrBatchSize: () => 30,
      updateLoadingProgress: () => undefined,
      validatePgcrBatch: async () => {
        batches++;
        return [];
      },
      getFilteredActivitiesForDate: () => [],
    };
    const acts = [
      {
        characterClass: 'Hunter',
        membershipId: '1',
        game: 'D2',
        activityDetails: { instanceId: '9' },
      } as any,
    ] as ActivityHistory[];
    await new PgcrCharacterClassEnrichService().enrichActivitiesWithCharacterClass(host, acts);
    expect(batches).toBe(0);
  });

  it('merges class onto matching instance ids', async () => {
    const host: PgcrCharacterClassEnrichHost = {
      getSelectedPlayers: () => [
        {
          displayName: 'P',
          membershipId: '1',
          membershipType: 2,
          game: 'D2',
          platform: 'PS',
        } as any,
      ],
      getPlayerKey: (p) => `D2|${p.membershipId}`,
      getSelectedCharacterId: () => 'c1',
      getPlatformName: () => 'PS',
      getPgcrBatchSize: () => 30,
      updateLoadingProgress: () => undefined,
      validatePgcrBatch: async (acts) =>
        acts.map(a => ({
          ...a,
          characterClass: 'Warlock',
        })),
      getFilteredActivitiesForDate: () => [],
    };
    const acts = [
      {
        membershipId: '1',
        game: 'D2',
        activityDetails: { instanceId: '42' },
      } as any,
    ] as ActivityHistory[];
    await new PgcrCharacterClassEnrichService().enrichActivitiesWithCharacterClass(host, acts);
    expect((acts[0] as any).characterClass).toBe('Warlock');
  });

  it('uses loaded characters and skips PGCR lookups when every class resolves', async () => {
    let batches = 0;
    const host: PgcrCharacterClassEnrichHost = {
      getSelectedPlayers: () => [
        { displayName: 'P', membershipId: '1', membershipType: 2, game: 'D2', platform: 'PS' } as any,
      ],
      getPlayerKey: (p) => 'D2|' + p.membershipType + '|' + p.membershipId,
      getSelectedCharacterId: () => 'c1',
      getPlatformName: () => 'PS',
      getPgcrBatchSize: () => 30,
      updateLoadingProgress: () => undefined,
      validatePgcrBatch: async () => {
        batches++;
        return [];
      },
      getFilteredActivitiesForDate: () => [],
      getCharactersByAccount: () => ({ 'D2|2|1': [{ characterId: 'c1', classType: 1 }] }),
    };
    const acts = [
      { membershipId: '1', membershipType: 2, game: 'D2', characterId: 'c1', activityDetails: { instanceId: '42' } } as any,
    ] as ActivityHistory[];
    await new PgcrCharacterClassEnrichService().enrichActivitiesWithCharacterClass(host, acts);
    expect((acts[0] as any).characterClass).toBe('Hunter');
    expect(batches).toBe(0);
  });

  it('falls back to the PGCR lookup only for characters missing from the loaded list', async () => {
    const seen: string[] = [];
    const host: PgcrCharacterClassEnrichHost = {
      getSelectedPlayers: () => [
        { displayName: 'P', membershipId: '1', membershipType: 2, game: 'D2', platform: 'PS' } as any,
      ],
      getPlayerKey: (p) => 'D2|' + p.membershipType + '|' + p.membershipId,
      getSelectedCharacterId: () => 'c1',
      getPlatformName: () => 'PS',
      getPgcrBatchSize: () => 30,
      updateLoadingProgress: () => undefined,
      validatePgcrBatch: async (acts) => {
        for (const a of acts) seen.push(String((a as any).activityDetails.instanceId));
        return acts.map(a => ({ ...a, characterClass: 'Warlock' }));
      },
      getFilteredActivitiesForDate: () => [],
      getCharactersByAccount: () => ({ 'D2|2|1': [{ characterId: 'c1', classType: 0 }] }),
    };
    const acts = [
      { membershipId: '1', membershipType: 2, game: 'D2', characterId: 'c1', activityDetails: { instanceId: '1' } } as any,
      { membershipId: '1', membershipType: 2, game: 'D2', characterId: 'gone', activityDetails: { instanceId: '2' } } as any,
    ] as ActivityHistory[];
    await new PgcrCharacterClassEnrichService().enrichActivitiesWithCharacterClass(host, acts);
    expect((acts[0] as any).characterClass).toBe('Titan');
    expect((acts[1] as any).characterClass).toBe('Warlock');
    expect(seen).toEqual(['2']);
  });
});
