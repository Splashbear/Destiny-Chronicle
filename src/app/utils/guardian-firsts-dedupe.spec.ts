import {
  aggregateGuardianFirstsFromLists,
  dedupeFirstCompletionsEarliest,
  guardianFirstsDedupKey,
  ownClearSoloFlags,
} from './guardian-firsts-dedupe';
import { ActivityFirstCompletion } from '../models/guardian-firsts.model';

function first(
  partial: Partial<ActivityFirstCompletion> & {
    name: string;
    completionDate: string;
    type?: ActivityFirstCompletion['type'];
  }
): ActivityFirstCompletion {
  return {
    game: 'D2',
    type: partial.type || 'raid',
    name: partial.name,
    referenceId: partial.referenceId || '1',
    completionDate: partial.completionDate,
    isSolo: partial.isSolo,
    isSoloFlawless: partial.isSoloFlawless,
    completed: partial.completed,
    storyReleaseId: partial.storyReleaseId,
  } as ActivityFirstCompletion;
}

describe('guardian-firsts-dedupe', () => {
  it('keys story by release id', () => {
    expect(
      guardianFirstsDedupKey(
        first({ name: 'S', type: 'story', storyReleaseId: 'red-war', completionDate: '2017-01-01' })
      )
    ).toBe('D2|story|red-war');
  });

  it('keeps earliest and merges solo flags', () => {
    const out = dedupeFirstCompletionsEarliest([
      first({ name: 'Last Wish', referenceId: '10', completionDate: '2020-01-02', isSolo: false }),
      first({ name: 'Last Wish', referenceId: '10', completionDate: '2020-01-01', isSolo: true }),
    ]);
    expect(out.length).toBe(1);
    expect(out[0].completionDate).toBe('2020-01-01');
    expect(out[0].isSolo).toBe(true);
  });

  it('aggregates across player lists', () => {
    const agg = aggregateGuardianFirstsFromLists([
      [first({ name: 'Prophecy', type: 'dungeon', referenceId: '2', completionDate: '2021-01-02' })],
      [
        first({
          name: 'Prophecy',
          type: 'dungeon',
          referenceId: '2',
          completionDate: '2021-01-01',
          isSoloFlawless: true,
        }),
      ],
    ]);
    expect(agg.length).toBe(1);
    expect(agg[0].completionDate).toBe('2021-01-01');
    expect(agg[0].isSoloFlawless).toBe(true);
  });

  it('keeps merged isSolo for the Firsts tab but records that the earliest clear was not solo', () => {
    const out = dedupeFirstCompletionsEarliest([
      first({ name: 'Grasp', type: 'dungeon', referenceId: '3', completionDate: '2021-12-10', isSolo: false }),
      first({ name: 'Grasp', type: 'dungeon', referenceId: '3', completionDate: '2024-05-01', isSolo: true }),
    ]);
    expect(out[0].completionDate).toBe('2021-12-10');
    expect(out[0].isSolo).toBe(true);
    expect(out[0].firstClearWasSolo).toBe(false);
    expect(ownClearSoloFlags(out[0])).toEqual({ solo: false, soloFlawless: false });
  });

  it('stamp survives a second aggregate pass', () => {
    const lists = dedupeFirstCompletionsEarliest([
      first({ name: 'Grasp', type: 'dungeon', referenceId: '3', completionDate: '2021-12-10', isSolo: false }),
      first({ name: 'Grasp', type: 'dungeon', referenceId: '3', completionDate: '2024-05-01', isSolo: true }),
    ]);
    const agg = aggregateGuardianFirstsFromLists([lists]);
    expect(agg[0].isSolo).toBe(true);
    expect(agg[0].firstClearWasSolo).toBe(false);
  });});
