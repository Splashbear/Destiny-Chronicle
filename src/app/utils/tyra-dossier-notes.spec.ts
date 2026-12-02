import {
  selectTodayGreetingId,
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
    localHour: 9,
    ...partial,
  };
}

describe('selectTodayGreetingId', () => {
  // 0–11 morning (5); 12–16 afternoon (36); 17–23 evening (6).
  it('maps boundary hours to the correct greeting', () => {
    expect(selectTodayGreetingId(0)).toBe(5);
    expect(selectTodayGreetingId(11)).toBe(5);
    expect(selectTodayGreetingId(12)).toBe(36);
    expect(selectTodayGreetingId(16)).toBe(36);
    expect(selectTodayGreetingId(17)).toBe(6);
    expect(selectTodayGreetingId(23)).toBe(6);
  });
});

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

  it('assembles when statsPending and Today has no settled figures', () => {
    const notes = selectTyraPanelNotes(
      base({
        statsPending: true,
        today: {
          activityCount: null,
          yearCount: null,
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

  it('does not assembling-only when statsPending but Today figures are settled', () => {
    const notes = selectTyraPanelNotes(
      base({
        statsPending: true,
        today: {
          activityCount: 35,
          yearCount: 5,
          oldestYear: 2017,
          durationLabel: '9h 24m',
          featured: "Crota's End",
          emptyDay: false,
          firstActivity: null,
          firstYear: null,
          raidName: "Crota's End",
          raidYear: 2023,
        },
      })
    );
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every(n => n.id !== 32)).toBe(true);
    expect(notes.some(n => /35|9h|Crota|Splashbear/i.test(n.text))).toBe(true);
  });

  it('never includes more than one time-of-day greeting', () => {
    const today = {
      activityCount: 4,
      yearCount: 3,
      oldestYear: 2017,
      durationLabel: '2h 10m',
      featured: 'Last Wish',
      emptyDay: false,
      firstActivity: null,
      firstYear: null,
      raidName: null,
      raidYear: null,
    };
    for (const hour of [0, 11, 12, 16, 17, 23]) {
      const notes = selectTyraPanelNotes(base({ localHour: hour, today }));
      const greetIds = notes.filter(n => n.id === 5 || n.id === 36 || n.id === 6).map(n => n.id);
      expect(greetIds.length).toBeLessThanOrEqual(1);
      const text = notes.map(n => n.text).join('\n');
      const hits = [/Good morning/, /Good afternoon/, /Good evening/].filter(re => re.test(text));
      expect(hits.length).toBeLessThanOrEqual(1);
      if (hour <= 11) expect(notes.every(n => n.id !== 36 && n.id !== 6)).toBe(true);
      else if (hour <= 16) expect(notes.every(n => n.id !== 5 && n.id !== 6)).toBe(true);
      else expect(notes.every(n => n.id !== 5 && n.id !== 36)).toBe(true);
    }
  });

  it('inline Today line is the time-of-day greeting (short, clearance-safe)', () => {
    const today = {
      activityCount: 4,
      yearCount: 3,
      oldestYear: 2017,
      durationLabel: '2h 10m',
      featured: 'Last Wish',
      emptyDay: false,
      firstActivity: null,
      firstYear: null,
      raidName: null,
      raidYear: null,
    };
    expect(selectTyraInlineLine(base({ localHour: 9, today }))?.id).toBe(5);
    expect(selectTyraInlineLine(base({ localHour: 14, today }))?.id).toBe(36);
    expect(selectTyraInlineLine(base({ localHour: 20, today }))?.id).toBe(6);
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

  it('fills Firsts line 17 from D2 name+date even when statsPending', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'firsts',
        statsPending: true,
        firsts: {
          d2Activity: 'The Arms Dealer',
          d2Date: '2017-09-06',
          d1Activity: null,
          d1Date: null,
        },
      })
    );
    expect(notes[0].id).toBe(17);
    expect(notes[0].text).toContain('The Arms Dealer');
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

  it('speaks Breakdown hours when types are missing (no career games substitute)', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        statsPending: true,
        breakdown: { hoursLabel: '120h 5m', typesLabel: null },
      })
    );
    expect(notes[0].id).toBe(35);
    expect(notes[0].text).toContain('120h 5m');
    expect(notes[0].text).not.toMatch(/types/i);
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
