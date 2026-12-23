import { buildDossierHeaderStats, scopedPlatformStats } from './dossier-header-stats';

const formatSeconds = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
};

const cards = [
  { accountKey: 'D2|3|steam', totalTime: 377 * 3600 + 17 * 60, totalActivities: 1097, totalSeals: 5 },
  { accountKey: 'D2|1|xbox', totalTime: 659 * 3600 + 8 * 60, totalActivities: 1749, totalSeals: 10 },
  { accountKey: 'D1|1|xbox', totalTime: 2218 * 3600 + 60, totalActivities: 5223, totalSeals: 0 },
  { accountKey: 'D2|2|psn', totalTime: 6980 * 3600 + 20 * 60, totalActivities: 17674, totalSeals: 40 },
];

describe('scopedPlatformStats', () => {
  it('returns all rows when selection is empty', () => {
    expect(scopedPlatformStats(cards, []).length).toBe(4);
  });

  it('filters by canonical account keys', () => {
    const scoped = scopedPlatformStats(cards, ['D2|3|steam', 'D1|1|xbox']);
    expect(scoped.map(r => r.accountKey)).toEqual(['D2|3|steam', 'D1|1|xbox']);
  });
});

describe('buildDossierHeaderStats', () => {
  it('(a) no selection: Activities sum all cards; Active+Orbit equals played', () => {
    const active = 5000 * 3600;
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: [],
      activeSeconds: active,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      classSeconds: { Hunter: 100, Titan: 50, Warlock: 25 },
      haveCharacters: true,
      formatSeconds,
    });
    const played = cards.reduce((s, c) => s + c.totalTime, 0);
    expect(stats.playedSeconds).toBe(played);
    expect(stats.activityCountLabel).toBe((1097 + 1749 + 5223 + 17674).toLocaleString());
    expect(stats.activeLabel).toBe(formatSeconds(active));
    expect(stats.socialLabel).toBe(formatSeconds(played - active));
    expect(stats.selectionNarrowed).toBe(false);
  });

  it('(b) Steam D2 only: Activities and seals follow that card', () => {
    const played = cards[0].totalTime;
    const active = 278 * 3600 + 42 * 60;
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: ['D2|3|steam'],
      activeSeconds: active,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      classSeconds: { Hunter: 200, Titan: 0, Warlock: 0 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activityCountLabel).toBe('1,097');
    expect(stats.sealCountLabel).toBe('5');
    const unique = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: ['D2|2|psn', 'D1|1|xbox'],
      activeSeconds: 1000,
      activeSettled: true,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      uniqueSealCount: 40,
      classSeconds: { Hunter: 1, Titan: 0, Warlock: 0 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(unique.sealCountLabel).toBe('40');
    expect(stats.playedSeconds).toBe(played);
    expect(stats.socialLabel).toBe(formatSeconds(played - active));
    expect(stats.selectionNarrowed).toBe(true);
    expect(stats.classTimesTitle).toContain('highlighted accounts');
  });

  it('(c) three-card selection sums card activity counts', () => {
    const keys = ['D2|3|steam', 'D2|1|xbox', 'D1|1|xbox'];
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: keys,
      activeSeconds: 1000,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      classSeconds: { Hunter: 1, Titan: 1, Warlock: 1 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activityCountLabel).toBe((1097 + 1749 + 5223).toLocaleString());
    expect(stats.playedSeconds).toBe(cards[0].totalTime + cards[1].totalTime + cards[2].totalTime);
  });

  it('(d) Orbit never goes negative', () => {
    const stats = buildDossierHeaderStats({
      platformStats: [cards[0]],
      selectedAccountKeys: ['D2|3|steam'],
      activeSeconds: cards[0].totalTime + 9999,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      classSeconds: { Hunter: 0, Titan: 0, Warlock: 0 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.socialLabel).toBe('0h 00m');
  });

  it('(e) history sync dashes Activities while seals and class times stay visible', () => {
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: [],
      activeSeconds: 999,
      activeDurationIncomplete: false,
      historySyncInProgress: true,
      accountStatsPending: false,
      classSeconds: { Hunter: 10, Titan: 10, Warlock: 10 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activityCountLabel).toBe('—');
    expect(stats.activeLabel).toBe(formatSeconds(999));
    expect(stats.sealCountLabel).not.toBe('—');
    expect(stats.classTimes[0].label).not.toBe('—');
  });

  it('(e1) account stats pending dashes Active and Orbit even when activeSettled is omitted', () => {
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: [],
      activeSeconds: 999,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: true,
      classSeconds: { Hunter: 10, Titan: 10, Warlock: 10 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activeLabel).toBe('—');
    expect(stats.socialLabel).toBe('—');
  });

  it('(e2) account stats pending never flashes Activities: 0 or seal totals', () => {
    const stats = buildDossierHeaderStats({
      platformStats: [],
      selectedAccountKeys: [],
      activeSeconds: 4418 * 3600,
      activeSettled: false,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: true,
      classSeconds: { Hunter: 0, Titan: 0, Warlock: 0 },
      haveCharacters: false,
      formatSeconds,
    });
    expect(stats.activityCountLabel).toBe('—');
    expect(stats.sealCountLabel).toBe('—');
    expect(stats.activeLabel).toBe('—');
  });

  it('(e3) sealsPending never flashes Seals: 0 while titles are still loading', () => {
    const stats = buildDossierHeaderStats({
      platformStats: [cards[3]],
      selectedAccountKeys: [],
      activeSeconds: 4418 * 3600,
      activeDurationIncomplete: false,
      historySyncInProgress: false,
      accountStatsPending: false,
      sealsPending: true,
      classSeconds: { Hunter: 1, Titan: 0, Warlock: 0 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activityCountLabel).not.toBe('—');
    expect(stats.activeLabel).not.toBe('—');
    expect(stats.sealCountLabel).toBe('—');
  });

  it('(e4) Active stays a dash until every account activity-time sum has settled', () => {
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: [],
      activeSeconds: 999,
      activeSettled: false,
      activeDurationIncomplete: false,
      historySyncInProgress: true,
      accountStatsPending: false,
      classSeconds: { Hunter: 10, Titan: 10, Warlock: 10 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activeLabel).toBe('—');
    expect(stats.socialLabel).toBe('—');
  });

  it('(e5) settled Active does not wait on history sync', () => {
    const active = 5000 * 3600;
    const stats = buildDossierHeaderStats({
      platformStats: cards,
      selectedAccountKeys: [],
      activeSeconds: active,
      activeSettled: true,
      activeDurationIncomplete: false,
      historySyncInProgress: true,
      accountStatsPending: false,
      classSeconds: { Hunter: 10, Titan: 10, Warlock: 10 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activeLabel).toBe(formatSeconds(active));
    expect(stats.activityCountLabel).toBe('—');
  });

  it('(f) incomplete D1 durations mark Active lower bound and Orbit upper bound', () => {
    const played = cards[2].totalTime;
    const active = 100 * 3600;
    const stats = buildDossierHeaderStats({
      platformStats: [cards[2]],
      selectedAccountKeys: ['D1|1|xbox'],
      activeSeconds: active,
      activeDurationIncomplete: true,
      historySyncInProgress: false,
      accountStatsPending: false,
      classSeconds: { Hunter: 1, Titan: 0, Warlock: 0 },
      haveCharacters: true,
      formatSeconds,
    });
    expect(stats.activeLabel).toBe(`≥ ${formatSeconds(active)}`);
    expect(stats.socialLabel).toBe(`≤ ${formatSeconds(played - active)}`);
    expect(stats.activeTitleExtra).toMatch(/lower bound/i);
    expect(stats.socialTitleExtra).toMatch(/Upper bound/i);
  });
});
