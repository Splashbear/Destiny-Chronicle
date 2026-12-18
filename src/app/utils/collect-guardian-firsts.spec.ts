import {
  collectPlayerFirstCompletions,
  collectPlayerFirstCompletionsDetailed,
  GuardianFirstsDb,
  selectGuardianFirstsForRefresh,
} from './collect-guardian-firsts';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';

function row(
  partial: Partial<ActivityFirstCompletion> & { name: string; completionDate: string }
): ActivityFirstCompletion {
  return {
    game: 'D2',
    type: 'raid',
    referenceId: '1',
    completed: 1,
    ...partial,
  } as ActivityFirstCompletion;
}

describe('collectPlayerFirstCompletions', () => {
  it('loads per character and dedupes earliest', async () => {
    const db: GuardianFirstsDb = {
      getFirstCompletions: async (_m, characterId) => ({
        firstCompletions: [
          row({
            name: 'Last Wish',
            referenceId: '10',
            completionDate: characterId === 'c1' ? '2020-01-02' : '2020-01-01',
          }),
        ],
      }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    };

    const out = await collectPlayerFirstCompletions(db, {
      membershipId: 'm1',
      characterIds: ['c1', 'c2'],
      game: 'D2',
    });
    expect(out.length).toBe(1);
    expect(out[0].completionDate).toBe('2020-01-01');
  });

  it('merges D1 membership story firsts when requested', async () => {
    const db: GuardianFirstsDb = {
      getFirstCompletions: async () => ({ firstCompletions: [] }),
      getStoryMilestoneFirstCompletionsForMembership: async () => [
        row({
          game: 'D1',
          type: 'story',
          name: 'Story',
          storyReleaseId: 'titan',
          completionDate: '2014-09-09',
        }),
      ],
    };

    const out = await collectPlayerFirstCompletions(db, {
      membershipId: 'm1',
      characterIds: ['c1'],
      game: 'D1',
      includeD1MembershipStoryFirsts: true,
    });
    expect(out.map(f => f.storyReleaseId)).toEqual(['titan']);
  });

  it('propagates incomplete/unverified counts from throttled character loads', async () => {
    const db: GuardianFirstsDb = {
      getFirstCompletions: async (_m, characterId) =>
        characterId === 'c1'
          ? {
              firstCompletions: [row({ name: 'Last Wish', completionDate: '2020-01-01', pgcrUnverified: true })],
              incomplete: true,
              unverifiedCount: 1,
            }
          : { firstCompletions: [row({ name: 'Prophecy', type: 'dungeon', completionDate: '2020-06-09' })] },
      getStoryMilestoneFirstCompletionsForMembership: async () => [],
    };

    const res = await collectPlayerFirstCompletionsDetailed(db, {
      membershipId: 'm1',
      characterIds: ['c1', 'c2'],
      game: 'D2',
    });
    expect(res.incomplete).toBe(true);
    expect(res.unverifiedCount).toBe(1);
    expect(res.firstCompletions.length).toBe(2);
  });

  it('selectGuardianFirstsForRefresh preserves prior verified list on incomplete empty/partial/unverified refresh', () => {
    const verified = [
      row({ name: 'Last Wish', completionDate: '2020-01-01' }),
      row({ name: 'Garden of Salvation', completionDate: '2020-02-01' }),
    ];
    expect(selectGuardianFirstsForRefresh(verified, [], true)).toEqual({
      firsts: verified,
      preserved: true,
      incomplete: true,
    });
    expect(selectGuardianFirstsForRefresh(verified, [verified[0]], true)).toEqual({
      firsts: verified,
      preserved: true,
      incomplete: true,
    });
    const unverified = [{ ...verified[0], pgcrUnverified: true }, verified[1]];
    expect(selectGuardianFirstsForRefresh(verified, unverified, true)).toEqual({
      firsts: verified,
      preserved: true,
      incomplete: true,
    });
    // Complete refresh replaces prior list normally; cold incomplete load with no prior keeps unverified list.
    expect(selectGuardianFirstsForRefresh(verified, [verified[0]], false)).toEqual({
      firsts: [verified[0]],
      preserved: false,
      incomplete: false,
    });
    expect(selectGuardianFirstsForRefresh(undefined, unverified, true)).toEqual({
      firsts: unverified,
      preserved: false,
      incomplete: true,
    });
  });
});
