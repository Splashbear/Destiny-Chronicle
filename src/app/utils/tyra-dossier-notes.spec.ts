import {
  selectTodayGreetingId,
  selectTellMeSomething,
  selectTyraPanelStory,
  selectTyraInlineLine,
  selectTyraPanelNotes,
  TyraDossierNotesContext,
} from './tyra-dossier-notes';
import { loadTyraSeenFactIds } from './tyra-seen-facts';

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

const settledToday = {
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
  yearSlices: [
    { year: 2017, game: 'D2' as const, activityCount: 8, highlight: 'Red War', hasRaid: false },
    { year: 2018, game: 'D2' as const, activityCount: 26, highlight: 'Forsaken', hasRaid: false },
    { year: 2025, game: 'D2' as const, activityCount: 5, highlight: 'Last Wish', hasRaid: true },
  ],
};

describe('selectTodayGreetingId', () => {
  it('maps boundary hours to the correct greeting', () => {
    expect(selectTodayGreetingId(0)).toBe(5);
    expect(selectTodayGreetingId(11)).toBe(5);
    expect(selectTodayGreetingId(12)).toBe(36);
    expect(selectTodayGreetingId(16)).toBe(36);
    expect(selectTodayGreetingId(17)).toBe(6);
    expect(selectTodayGreetingId(23)).toBe(6);
  });
});

describe('selectTyraPanelNotes — insights batch 1', () => {
  beforeEach(() => {
    try {
      localStorage.removeItem('dc-tyra-seen-facts');
    } catch {
      /* ignore */
    }
  });

  it('keeps greeting wording and may add a date-tied insight', () => {
    const notes = selectTyraPanelNotes(
      base({
        dateLabel: 'November 30',
        today: settledToday,
      })
    );
    expect(notes[0].id).toBe(5);
    expect(notes[0].text).toContain('Good morning');
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes.length).toBeLessThanOrEqual(3);
    // No retired restatements.
    const text = notes.map(n => n.text).join('\n');
    expect(text).not.toMatch(/The records show \d+ entries across/i);
    expect(text).not.toMatch(/Welcome back,/i);
    expect(text).not.toMatch(/On file for .* entries\. Time in activities/i);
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
    expect(notes).toEqual([{ id: 32, text: 'The ledger is still assembling.' }]);
  });

  it('does not assembling-only when statsPending but Today figures are settled', () => {
    const notes = selectTyraPanelNotes(
      base({
        statsPending: true,
        today: settledToday,
      })
    );
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every(n => n.id !== 32)).toBe(true);
  });

  it('never includes more than one time-of-day greeting', () => {
    for (const hour of [0, 11, 12, 16, 17, 23]) {
      const notes = selectTyraPanelNotes(base({ localHour: hour, today: settledToday }));
      const greetIds = notes.filter(n => n.id === 5 || n.id === 36 || n.id === 6).map(n => n.id);
      expect(greetIds.length).toBeLessThanOrEqual(1);
      if (hour <= 11) expect(notes.every(n => n.id !== 36 && n.id !== 6)).toBe(true);
      else if (hour <= 16) expect(notes.every(n => n.id !== 5 && n.id !== 6)).toBe(true);
      else expect(notes.every(n => n.id !== 5 && n.id !== 36)).toBe(true);
    }
  });

  it('inline Today line is the time-of-day greeting (short, clearance-safe)', () => {
    expect(selectTyraInlineLine(base({ localHour: 9, today: settledToday }))?.id).toBe(5);
    expect(selectTyraInlineLine(base({ localHour: 14, today: settledToday }))?.id).toBe(36);
    expect(selectTyraInlineLine(base({ localHour: 20, today: settledToday }))?.id).toBe(6);
    expect(selectTyraInlineLine(base({ localHour: 14, today: settledToday }))?.text).toBe(
      'Good afternoon, Splashbear. The ledger for April 23 is open.'
    );
    expect(selectTyraInlineLine(base({ localHour: 20, today: settledToday }))?.text).toBe(
      'Good evening, Splashbear. The records for April 23 are on the table.'
    );
  });

  it('Firsts stays quiet off-anniversary; Titles stay on line 33 without a seal percent', () => {
    expect(
      selectTyraPanelNotes(
        base({
          tab: 'firsts',
          dateKey: '2024-04-23',
          firsts: {
            d2Activity: 'The Arms Dealer',
            d2Date: '2017-09-06',
            d1Activity: null,
            d1Date: null,
          },
        })
      )[0].id
    ).toBe(33);

    expect(
      selectTyraPanelNotes(
        base({
          tab: 'firsts',
          dateKey: '2024-09-06',
          insights: { viewedDateKey: '2024-09-06' },
          firsts: {
            d2Activity: 'The Arms Dealer',
            d2Date: '2017-09-06',
            d1Activity: null,
            d1Date: null,
          },
        })
      )[0].id
    ).toBe(49);

    // No titlesLean → still quiet (earn dates remain unavailable; percent needs a snapshot).
    expect(
      selectTyraPanelNotes(
        base({
          tab: 'titles',
          titles: { owned: 12 },
        })
      )[0].id
    ).toBe(33);
  });

  it('Breakdown can speak class split without a Time Story snapshot', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '120h 5m', typesLabel: '14' },
        insights: {
          pending: false,
          classSeconds: {
            Hunter: (6156 * 3600) + (19 * 60),
            Titan: (1566 * 3600) + (2 * 60),
            Warlock: (579 * 3600) + (8 * 60),
          },
        },
      })
    );
    expect(notes[0].id).toBe(45);
    expect(notes[0].text).toContain('Hunter playtime');
    expect(notes[0].text).not.toMatch(/on record in activities/i);
  });

  it('Breakdown never restates hours; speaks an insight or stays quiet', () => {
    // Hours ready but no Time Story snapshot yet → assembling (not line 33).
    const waiting = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '120h 5m', typesLabel: '14' },
        insights: { pending: false },
      })
    );
    expect(waiting[0].id).toBe(32);
    expect(waiting[0].text).not.toMatch(/on record in activities/i);

    const withInsight = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '120h 5m', typesLabel: '14' },
        insights: {
          pending: false,
          eras: [
            {
              game: 'D2',
              eraName: 'Monument of Triumph',
              eraStart: { year: 2025, month: 1, day: 1, name: 'Monument of Triumph' },
              activityHash: '2',
              activityName: 'Equilibrium',
              seconds: 31 * 3600,
              games: 10,
              hoursLabel: '31h',
              label: 'Monument · Equilibrium',
            },
            {
              game: 'D2',
              eraName: 'The Final Shape',
              eraStart: { year: 2024, month: 6, day: 1, name: 'The Final Shape' },
              activityHash: '3',
              activityName: 'The Pale Heart',
              seconds: 20 * 3600,
              games: 8,
              hoursLabel: '20h',
              label: 'TFS · Pale Heart',
            },
            {
              game: 'D2',
              eraName: 'Red War',
              eraStart: { year: 2017, month: 9, day: 6, name: 'Red War' },
              activityHash: '1',
              activityName: 'European Dead Zone',
              seconds: 52 * 3600,
              games: 20,
              hoursLabel: '52h',
              label: 'Red War · EDZ',
            },
          ],
        },
      })
    );
    // Rare (largest / streak) outranks uncommon then-vs-now — either is fine.
    expect([37, 41, 42]).toContain(withInsight[0].id);
    expect(withInsight[0].text).not.toMatch(/Breakdown\./);
    expect(withInsight[0].text).not.toMatch(/on record in activities/i);
  });

  it('skips bare 0h flashes on Breakdown', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'breakdown',
        breakdown: { hoursLabel: '0h 0m', typesLabel: '0' },
      })
    );
    expect(notes[0].id).toBe(32);
  });

  it('returns the no-view line for Heatmap / Played With', () => {
    const notes = selectTyraPanelNotes(base({ tab: 'other' }));
    expect(notes[0].id).toBe(33);
  });

  it('Tell me something returns 33 when the pool is empty', () => {
    const line = selectTellMeSomething(
      base({
        tab: 'titles',
        titles: { owned: 3 },
        insights: { pending: false },
      })
    );
    expect(line.id).toBe(33);
  });

  it('Tell me something shows the next unshown story then stops (no loop)', () => {
    const { collectTyraStories } = require('./tyra-stories');
    const storiesCtx = base({
      tab: 'titles',
      titles: { owned: 3 },
      insights: { pending: false },
      stories: {
        pending: false,
        asOfYear: 2026,
        activities: [
          {
            instanceId: 'solo-1',
            period: '2020-01-01T12:00:00Z',
            game: 'D2',
            mode: 4,
            sectionKey: 'mode-4',
            seconds: 7200,
            activityName: 'Last Wish',
          },
        ],
        d2Rosters: [
          {
            instanceId: 'solo-1',
            durationSeconds: 7200,
            period: '2020-01-01T12:00:00Z',
            partnerNames: [],
            state: 'solo',
          },
        ],
      },
    });
    const stories = collectTyraStories(storiesCtx.stories);
    expect(stories[0]?.storyId).toBe('story-over-time');
    try {
      localStorage.setItem('dc-tyra-seen-facts', JSON.stringify(['x']));
    } catch {
      /* ignore */
    }
    // Story 1 already shown on the panel.
    const told = selectTellMeSomething(storiesCtx, {
      stories,
      shownStoryIds: new Set([stories[0].storyId]),
    });
    expect(told.kind).toBe('story');
    expect(told.story?.storyId).toBe('solo-raid');
    expect(told.id).not.toBe(26);
    const done = selectTellMeSomething(storiesCtx, {
      stories,
      shownStoryIds: new Set(stories.map((s: any) => s.storyId)),
    });
    expect(done.kind).toBe('none');
    expect(done.id).toBe(33);
    expect(done.text.length).toBeGreaterThan(0);
  });

  it('is deterministic for the same seed when seen-facts are cleared', () => {
    const run = () => {
      try {
        localStorage.removeItem('dc-tyra-seen-facts');
      } catch {
        /* ignore */
      }
      return selectTyraPanelNotes(base({ dateLabel: 'November 30', today: settledToday }));
    };
    const a = run();
    const b = run();
    expect(a.map(n => n.id)).toEqual(b.map(n => n.id));
  });
});

describe('selectTyraPanelNotes — P1 wired path via insightSourcesFor', () => {
  beforeEach(() => {
    try {
      localStorage.removeItem('dc-tyra-seen-facts');
    } catch {
      /* ignore */
    }
  });

  it('Firsts speaks a firsts-gap line when firstsLean qualifies', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'firsts',
        firsts: {
          d2Activity: 'Leviathan',
          d2Date: '2017-11-10',
          d1Activity: null,
          d1Date: null,
        },
        insights: {
          pending: false,
          firstsLean: [
            { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-11-10' },
            { name: 'The Shattered Throne', kind: 'dungeon', game: 'D2', date: '2018-11-10' },
          ],
        },
      })
    );
    expect([55, 551, 56, 49]).toContain(notes[0].id);
    // With a qualifying gap and empty seen set, firsts-gap should win over quieter lines.
    expect(notes[0].id).toBe(55);
    expect(notes[0].text).toContain('The Shattered Throne');
    expect(notes[0].text).toContain('first dungeon on file');
  });

  it('Datto Firsts no longer claims Crota as first raid on file', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'firsts',
        dateKey: '2026-12-09',
        firsts: {
          d2Activity: 'Leviathan',
          d2Date: '2017-09-13',
          d1Activity: null,
          d1Date: null,
        },
        insights: {
          pending: false,
          firstsLean: [
            { name: 'Leviathan', kind: 'raid', game: 'D2', date: '2017-09-13' },
            { name: 'Eater of Worlds', kind: 'raid', game: 'D2', date: '2017-12-08' },
            { name: 'Last Wish', kind: 'raid', game: 'D2', date: '2018-09-14' },
            { name: 'The Shattered Throne', kind: 'dungeon', game: 'D2', date: '2018-09-25' },
            { name: 'Scourge of the Past', kind: 'raid', game: 'D2', date: '2018-12-07' },
            { name: 'Crown of Sorrow', kind: 'raid', game: 'D2', date: '2019-06-04' },
            { name: 'Garden of Salvation', kind: 'raid', game: 'D2', date: '2019-10-05' },
            { name: 'Deep Stone Crypt', kind: 'raid', game: 'D2', date: '2020-11-21' },
            { name: 'Vault of Glass', kind: 'raid', game: 'D2', date: '2021-05-22' },
            { name: 'Vow of the Disciple', kind: 'raid', game: 'D2', date: '2022-03-05' },
            { name: "King's Fall", kind: 'raid', game: 'D2', date: '2022-08-26' },
            { name: "Crota's End", kind: 'raid', game: 'D2', date: '2023-09-25' },
          ],
        },
      })
    );
    const text = (notes || []).map(n => n.text).join('\n');
    expect(text).not.toContain("Crota's End");
    expect(text).not.toMatch(/first raid on file/i);
    // No other Firsts insight qualifies on this fixture → quiet fallback.
    expect(notes[0].id).toBe(33);
  });

  it('Titles speaks closest-seal (59) when titlesLean qualifies', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'titles',
        titles: { owned: 4 },
        insights: {
          pending: false,
          titlesLean: [
            { name: 'Unbroken', completed: false, progressPercent: 89 },
            { name: 'Flawless', completed: false, progressPercent: 40 },
          ],
        },
      })
    );
    expect(notes[0].id).toBe(59);
    expect(notes[0].text).toContain('Unbroken');
  });

  it('Titles 59 survives a second CD pass without writing seen-facts', () => {
    const ctx = base({
      tab: 'titles',
      titles: { owned: 4 },
      insights: {
        pending: false,
        titlesLean: [
          { name: 'Unbroken', completed: false, progressPercent: 89 },
          { name: 'Flawless', completed: false, progressPercent: 40 },
        ],
      },
    });
    const first = selectTyraInlineLine(ctx);
    const second = selectTyraInlineLine(ctx);
    expect(first?.id).toBe(59);
    expect(second?.id).toBe(59);
    expect(loadTyraSeenFactIds().has(first?.factId || '')).toBe(false);
  });

  it('Titles speaks 59 while Time Story pending when titlesLean is ready', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'titles',
        titles: { owned: 4 },
        insights: {
          pending: true,
          titlesLean: [
            { name: 'Unbroken', completed: false, progressPercent: 89 },
            { name: 'Flawless', completed: false, progressPercent: 40 },
          ],
        },
      })
    );
    expect(notes[0].id).toBe(59);
  });

  it('Tell-me remembering a seal does not blank the Titles caption the same day', () => {
    if (typeof localStorage === 'undefined') {
      const store = new Map<string, string>();
      (globalThis as any).localStorage = {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      };
    }
    try {
      localStorage.removeItem('dc-tyra-seen-facts');
    } catch {
      /* ignore */
    }
    const ctx = base({
      tab: 'titles',
      titles: { owned: 4 },
      insights: {
        pending: false,
        titlesLean: [
          { name: 'Unbroken', completed: false, progressPercent: 95 },
          { name: 'Flawless', completed: false, progressPercent: 40 },
        ],
      },
    });
    const told = selectTellMeSomething(ctx);
    expect(told.id).toBe(59);
    expect(told.kind).toBe('insight');
    // Seen only after the caller shows the line (narrator remembers pendingSeenFactIds).
    expect(!!told.factId && loadTyraSeenFactIds().has(told.factId)).toBe(false);
    const { rememberTyraSeenFactIds } = require('./tyra-seen-facts');
    rememberTyraSeenFactIds(told.pendingSeenFactIds || []);
    expect(!!told.factId && loadTyraSeenFactIds().has(told.factId)).toBe(true);
    expect(selectTyraInlineLine(ctx)?.id).toBe(59);
  });

  it('Heatmap speaks season-split (58) when seasonColumns qualify', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'heatmap',
        insights: {
          pending: false,
          seasonColumns: [
            { name: 'Season A', game: 'D2', totalTime: 100 * 3600, daysPlayed: 10, totalActivities: 5 },
            { name: 'Season B', game: 'D2', totalTime: 50 * 3600, daysPlayed: 40, totalActivities: 5 },
            { name: 'Season C', game: 'D2', totalTime: 40 * 3600, daysPlayed: 12, totalActivities: 5 },
          ],
        },
      })
    );
    expect(notes[0].id).toBe(58);
    expect(notes[0].text).toContain('Season A');
  });

  it('Accomplishments speaks missing-medal (62) when medalsLean qualifies', () => {
    const notes = selectTyraPanelNotes(
      base({
        tab: 'accomplishments',
        insights: {
          pending: false,
          medalsLean: [
            { name: 'M1', count: 1, modeGroup: 'Crucible', subtype: 'Combat' },
            { name: 'M2', count: 2, modeGroup: 'Crucible', subtype: 'Combat' },
            { name: 'M3', count: 3, modeGroup: 'Crucible', subtype: 'Combat' },
            { name: 'M4', count: 4, modeGroup: 'Crucible', subtype: 'Combat' },
            { name: 'Missing', count: 0, modeGroup: 'Crucible', subtype: 'Combat' },
          ],
        },
      })
    );
    expect(notes[0].id).toBe(62);
    expect(notes[0].text).toContain('Missing');
  });
});

describe('selectTyraInlineLine', () => {
  it('returns the first panel note on non-Today tabs', () => {
    const ctx = base({
      tab: 'titles',
      titles: { owned: 3 },
    });
    expect(selectTyraInlineLine(ctx)?.id).toBe(selectTyraPanelNotes(ctx)[0].id);
  });
});

describe('Today Tyra caption template', () => {
  it('binds tappable/activated when tip.tap is set', () => {
    const { readFileSync } = require('fs') as { readFileSync: (path: string, enc: string) => string };
    const { resolve } = require('path') as { resolve: (...parts: string[]) => string };
    const html = readFileSync(
      resolve('src/app/features/activities/activities-tab.component.html'),
      'utf8'
    );
    expect(html).toContain('[tappable]="!!tip.tap"');
    expect(html).toContain('(activated)="tyra.activateInsightTap(tip.tap)"');
  });
});

