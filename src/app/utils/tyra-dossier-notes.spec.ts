import {
  selectTyraInlineLine,
  selectTyraPanelNotes,
  TyraDossierNotesContext,
} from './tyra-dossier-notes';

function base(partial: Partial<TyraDossierNotesContext> = {}): TyraDossierNotesContext {
  return {
    tab: 'activities',
    name: 'Splashbear',
    accountKey: 'D2|3|123',
    dateKey: '2024-04-23',
    dateLabel: 'April 23',
    statsPending: false,
    ...partial,
  };
}

describe('selectTyraPanelNotes', () => {
  it('fills settled Today lines from the snapshot', () => {
    const notes = selectTyraPanelNotes(
      base({
        today: {
          activityCount: 4,
          yearCount: 3,
          oldestYear: 2017,
          durationLabel: '2h 10m',
          featured: 'Last Wish',
          emptyDay: false,
          firstActivity: 'Vault of Glass',
          firstYear: 2015,
          raidName: 'Last Wish',
          raidYear: 2018,
        },
      })
    );
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.length).toBeLessThanOrEqual(3);
    expect(notes.every(n => n.text && !/\{/.test(n.text))).toBe(true);
  });

  it('uses empty-day templates when the day has no activities', () => {
    const notes = selectTyraPanelNotes(
      base({
        today: {
          activityCount: 0,
          yearCount: 0,
          oldestYear: null,
          durationLabel: null,
          featured: null,
          emptyDay: true,
          firstActivity: null,
          firstYear: null,
          raidName: null,
          raidYear: null,
        },
      })
    );
    expect(notes.length).toBe(1);
    expect([15, 16]).toContain(notes[0].id);
  });

  it('omits numeric claims while statsPending', () => {
    const notes = selectTyraPanelNotes(
      base({
        statsPending: true,
        today: {
          activityCount: 0,
          yearCount: 0,
          oldestYear: null,
          durationLabel: null,
          featured: null,
          emptyDay: false,
          firstActivity: null,
          firstYear: null,
          raidName: null,
          raidYear: null,
        },
      })
    );
    expect(notes).toEqual([
      { id: 32, text: 'The ledger is still assembling.' },
    ]);
  });

  it('fills Firsts / Breakdown / Titles from settled data', () => {
    expect(
      selectTyraPanelNotes(
        base({
          tab: 'firsts',
          firsts: {
            d2Activity: 'The Arms Dealer',
            d2Date: '2017-09-06',
            d1Activity: null,
            d1Date: null,
          },
        })
      )[0].id
    ).toBe(17);

    expect(
      selectTyraPanelNotes(
        base({
          tab: 'breakdown',
          breakdown: { hoursLabel: '120h 5m', typesLabel: '14' },
        })
      )[0].id
    ).toBe(19);

    expect(
      selectTyraPanelNotes(
        base({
          tab: 'titles',
          titles: { owned: 12 },
        })
      )[0].id
    ).toBe(20);
  });

  it('skips bare 0 types / 0h flashes on Breakdown', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '0h 0m', typesLabel: '0' },
      })
    );
    expect(notes[0].id).toBe(32);
  });

  it('omits Breakdown when types are missing (no career games substitute)', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '120h 5m', typesLabel: null },
      })
    );
    expect(notes[0].id).toBe(32);
  });

  it('returns the no-view line for Heatmap / Played With', () => {
    const notes = selectTyraPanelNotes(base({ tab: 'other' }));
    expect(notes[0].id).toBe(33);
  });

  it('is deterministic for the same seed and may differ by date', () => {
    const a = selectTyraPanelNotes(
      base({
        today: {
          activityCount: 4,
          yearCount: 3,
          oldestYear: 2017,
          durationLabel: '2h 10m',
          featured: 'Last Wish',
          emptyDay: false,
          firstActivity: 'Vault of Glass',
          firstYear: 2015,
          raidName: 'Last Wish',
          raidYear: 2018,
        },
      })
    );
    const b = selectTyraPanelNotes(
      base({
        today: {
          activityCount: 4,
          yearCount: 3,
          oldestYear: 2017,
          durationLabel: '2h 10m',
          featured: 'Last Wish',
          emptyDay: false,
          firstActivity: 'Vault of Glass',
          firstYear: 2015,
          raidName: 'Last Wish',
          raidYear: 2018,
        },
      })
    );
    expect(a.map(n => n.id)).toEqual(b.map(n => n.id));

    const otherDate = selectTyraPanelNotes(
      base({
        dateKey: '2024-04-24',
        today: {
          activityCount: 4,
          yearCount: 3,
          oldestYear: 2017,
          durationLabel: '2h 10m',
          featured: 'Last Wish',
          emptyDay: false,
          firstActivity: 'Vault of Glass',
          firstYear: 2015,
          raidName: 'Last Wish',
          raidYear: 2018,
        },
      })
    );
    // Same or different is fine; at least the seed path is exercised.
    expect(otherDate.length).toBeGreaterThan(0);
  });
});

describe('selectTyraInlineLine', () => {
  it('returns the first panel note', () => {
    const ctx = base({
      tab: 'titles',
      titles: { owned: 3 },
    });
    expect(selectTyraInlineLine(ctx)?.id).toBe(selectTyraPanelNotes(ctx)[0].id);
  });
});
