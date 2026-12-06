import { buildTyraNotesContext, TyraNotesContextHost } from './build-tyra-notes-context';

function host(partial: Partial<TyraNotesContextHost> = {}): TyraNotesContextHost {
  return {
    selectedPlayers: [
      { game: 'D2', membershipType: 2, membershipId: '4611686018465122437', displayName: 'Splashbear' },
    ],
    activeTab: 'activities',
    dossierHeaderTitle: 'Splashbear',
    selectedYear: 2024,
    selectedMonth: 4,
    selectedDay: 23,
    selectedDate: '2024-04-23',
    formatSelectedDateLabel: () => 'April 23',
    accountStatsPending: false,
    timeStorySyncInProgress: false,
    loadingActivities: {},
    localHour: 9,
    ...partial,
  };
}

describe('buildTyraNotesContext', () => {
  it('returns null with no players', () => {
    expect(buildTyraNotesContext(host({ selectedPlayers: [] }))).toBeNull();
  });

  it('does not blank Today when career/profile pending but today card is settled', () => {
    const ctx = buildTyraNotesContext(
      host({
        accountStatsPending: true,
        timeStorySyncInProgress: true,
        todayCardSummary: {
          activityCount: 35,
          yearCount: 5,
          durationLabel: '9h 24m',
        },
        todayFeaturedMoment: { name: "Crota's End", kind: 'Raid', year: 2023 },
        loadingActivities: { '2024-04-23': true },
      })
    );
    expect(ctx?.tab).toBe('activities');
    expect(ctx?.statsPending).toBe(false);
    expect(ctx?.today?.activityCount).toBe(35);
    expect(ctx?.today?.durationLabel).toBe('9h 24m');
    expect(ctx?.today?.emptyDay).toBe(false);
  });

  it('sets emptyDay when activityCount is 0 and browse is not loading', () => {
    const ctx = buildTyraNotesContext(
      host({
        todayCardSummary: { activityCount: 0, yearCount: 0, durationLabel: '—' },
      })
    );
    expect(ctx?.today?.emptyDay).toBe(true);
    expect(ctx?.today?.activityCount).toBe(0);
  });

  it('Breakdown hours come from breakdownActiveTimeSeconds without career games', () => {
    const ctx = buildTyraNotesContext(
      host({
        activeTab: 'breakdown',
        breakdownActiveTimeSeconds: 3600 * 120 + 5 * 60,
        activityBreakdownSummaryCards: [],
        accountStatsPending: true,
      })
    );
    expect(ctx?.breakdown?.hoursLabel).toMatch(/120h/);
    expect(ctx?.breakdown?.typesLabel).toBeNull();
    expect(ctx?.statsPending).toBe(false);
  });

  it('Firsts fills D2 from getActivityName / name / period fallbacks', () => {
    const ctx = buildTyraNotesContext(
      host({
        activeTab: 'firsts',
        getAggregateFirstEver: (game) =>
          game === 'D2'
            ? { name: 'Homecoming', period: '2017-09-06T12:00:00Z' }
            : undefined,
        getActivityName: () => 'Unknown activity (1)',
        loadingGuardianFirsts: false,
        accountStatsPending: true,
      })
    );
    expect(ctx?.firsts?.d2Activity).toBe('Homecoming');
    expect(ctx?.firsts?.d2Date).toBe('2017-09-06');
    expect(ctx?.firsts?.d1Activity).toBeNull();
    expect(ctx?.statsPending).toBe(false);
  });

  it('Firsts statsPending only when no first and still loading', () => {
    const loading = buildTyraNotesContext(
      host({
        activeTab: 'firsts',
        getAggregateFirstEver: () => undefined,
        loadingGuardianFirsts: true,
      })
    );
    expect(loading?.statsPending).toBe(true);

    const idleEmpty = buildTyraNotesContext(
      host({
        activeTab: 'firsts',
        getAggregateFirstEver: () => undefined,
        loadingGuardianFirsts: false,
        accountStatsPending: false,
        timeStorySyncInProgress: false,
      })
    );
    expect(idleEmpty?.statsPending).toBe(false);
  });

  it('Titles pending while loadingTitlesOverall or career pending with no seals', () => {
    const loading = buildTyraNotesContext(
      host({
        activeTab: 'titles',
        loadingTitlesOverall: true,
        aggregatedTitles: [],
      })
    );
    expect(loading?.statsPending).toBe(true);
    expect(loading?.titles?.owned).toBeNull();

    const settled = buildTyraNotesContext(
      host({
        activeTab: 'titles',
        loadingTitlesOverall: false,
        accountStatsPending: true,
        aggregatedTitles: [{ completed: true }, { completed: false }],
      })
    );
    expect(settled?.statsPending).toBe(false);
    expect(settled?.titles?.owned).toBe(1);
  });

  it('nulls titlesLean while loadingTitlesOverall even when aggregated rows exist', () => {
    const lean = [
      { name: 'Unbroken', completed: false, progressPercent: 89 },
      { name: 'Flawless', completed: false, progressPercent: 40 },
    ];
    const loading = buildTyraNotesContext(
      host({
        activeTab: 'titles',
        loadingTitlesOverall: true,
        getTyraTitlesLean: () => lean,
        aggregatedTitles: lean,
      })
    );
    expect(loading?.insights?.titlesLean).toBeNull();

    const ready = buildTyraNotesContext(
      host({
        activeTab: 'titles',
        loadingTitlesOverall: false,
        getTyraTitlesLean: () => lean,
        aggregatedTitles: lean,
      })
    );
    expect(ready?.insights?.titlesLean?.[0]?.name).toBe('Unbroken');
  });

  it('passes localHour through for greeting selection', () => {
    const ctx = buildTyraNotesContext(host({ localHour: 23, todayCardSummary: { activityCount: 1 } }));
    expect(ctx?.localHour).toBe(23);
  });
});
