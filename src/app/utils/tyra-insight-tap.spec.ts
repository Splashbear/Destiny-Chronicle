import { planTyraInsightTap } from './tyra-insight-tap';
import type { TyraInsightTap } from './tyra-insights';

describe('planTyraInsightTap', () => {
  const cases: Array<{ tap: TyraInsightTap; tab: string; selectorPart: string }> = [
    {
      tap: { kind: 'today-year', year: 2018 },
      tab: 'activities',
      selectorPart: 'data-tyra-year="2018"',
    },
    {
      tap: { kind: 'firsts-activity', name: 'Last Wish', game: 'D2' },
      tab: 'firsts',
      selectorPart: 'data-tyra-firsts=',
    },
    {
      tap: { kind: 'time-story-year', year: 2020, game: 'D1' },
      tab: 'breakdown',
      selectorPart: 'data-tyra-time-year="2020"',
    },
    {
      tap: { kind: 'heatmap-season', name: 'Forsaken', game: 'D2' },
      tab: 'heatmap',
      selectorPart: 'data-tyra-season=',
    },
    {
      tap: { kind: 'titles-seal', name: 'Unbroken' },
      tab: 'titles',
      selectorPart: 'data-tyra-seal=',
    },
    {
      tap: { kind: 'played-with', names: ['Ally', 'Backup'] },
      tab: 'playedWith',
      selectorPart: 'data-tyra-partner=',
    },
    {
      tap: {
        kind: 'accomplishments-medal',
        mode: 'Crucible',
        subtype: 'Combat',
        medalName: 'We Ran Out of Medals',
      },
      tab: 'accomplishments',
      selectorPart: 'data-tyra-medal-subtype=',
    },
  ];

  for (const { tap, tab, selectorPart } of cases) {
    it(`routes ${tap.kind} to ${tab} with a focus selector`, () => {
      const plan = planTyraInsightTap(tap);
      expect(plan.tab).toBe(tab);
      expect(plan.focusSelector).toContain(selectorPart);
      if (tap.kind === 'time-story-year' || tap.kind === 'heatmap-season') {
        expect(plan.focusSelector).toContain(`data-tyra-game="${tap.game}"`);
      }
    });
  }
});
