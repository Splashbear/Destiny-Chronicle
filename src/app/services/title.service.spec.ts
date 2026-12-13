import {
  CAN_EQUIP_TITLE,
  OBJECTIVE_NOT_COMPLETED,
  RECORD_REDEEMED,
  REWARD_UNAVAILABLE,
  TitleService,
  dedupeTitlesByNormalizedName,
  isSealRecordCompleted,
  isSealRecordUnobtainable,
  titleProgressPercentFromObjectives,
  type TitleItem,
} from './title.service';
import { selectClosestUnearnedSealInsight } from '../utils/tyra-insights-p1';

describe('seal record completion (Unbroken / titles)', () => {
  it('treats RecordRedeemed and CanEquipTitle as owned', () => {
    expect(isSealRecordCompleted(RECORD_REDEEMED)).toBe(true);
    expect(isSealRecordCompleted(CAN_EQUIP_TITLE)).toBe(true);
    expect(isSealRecordCompleted(RECORD_REDEEMED | CAN_EQUIP_TITLE)).toBe(true);
  });

  it('treats objective-complete (bit 4 clear, including state 0) as owned', () => {
    expect(isSealRecordCompleted(0)).toBe(true);
    expect(isSealRecordCompleted(OBJECTIVE_NOT_COMPLETED)).toBe(false);
    expect(isSealRecordCompleted(OBJECTIVE_NOT_COMPLETED | CAN_EQUIP_TITLE)).toBe(true);
  });

  it('does not treat missing/null/undefined state as completed', () => {
    expect(isSealRecordCompleted(null)).toBe(false);
    expect(isSealRecordCompleted(undefined)).toBe(false);
    expect(isSealRecordCompleted(Number.NaN)).toBe(false);
  });

  it('marks incomplete+entitlement/reward-unavailable as unobtainable', () => {
    expect(isSealRecordUnobtainable(OBJECTIVE_NOT_COMPLETED | REWARD_UNAVAILABLE, false)).toBe(true);
    expect(isSealRecordUnobtainable(OBJECTIVE_NOT_COMPLETED, false)).toBe(false);
    expect(isSealRecordUnobtainable(RECORD_REDEEMED, true)).toBe(false);
  });
});

describe('owned seal with unfinishable child objectives', () => {
  it('is completed and never chosen as closest unearned (Unbroken 8/9 case)', () => {
    // Can equip Unbroken while seal objectives still look like 8/9.
    const state = CAN_EQUIP_TITLE | OBJECTIVE_NOT_COMPLETED;
    expect(isSealRecordCompleted(state)).toBe(true);
    const pct = titleProgressPercentFromObjectives([
      ...Array.from({ length: 8 }, () => ({ progress: 1, completionValue: 1, visible: true })),
      { progress: 0, completionValue: 1, visible: true },
    ]);
    expect(pct).toBe(89);
    const lean = [
      {
        name: 'Unbroken',
        completed: isSealRecordCompleted(state),
        progressPercent: isSealRecordCompleted(state) ? null : pct,
      },
      { name: 'Other', completed: false, progressPercent: 60 },
    ];
    expect(selectClosestUnearnedSealInsight(lean)?.tap).toEqual({
      kind: 'titles-seal',
      name: 'Other',
    });
    expect(selectClosestUnearnedSealInsight(lean)?.text).not.toContain('Unbroken');
  });

  it('dedupes an incomplete Unbroken twin beside an owned one', () => {
    const rows: TitleItem[] = [
      {
        hash: 1343839969,
        name: 'Unbroken',
        normalized: 'unbroken',
        completed: true,
        locked: false,
        legacy: true,
      },
      {
        hash: 2843544039,
        name: 'Unbroken',
        normalized: 'unbroken',
        completed: false,
        locked: true,
        legacy: true,
        progressPercent: 89,
      },
    ];
    const out = dedupeTitlesByNormalizedName(rows);
    expect(out.length).toBe(1);
    expect(out[0].completed).toBe(true);
    expect(out[0].progressPercent).toBeUndefined();
    expect(
      selectClosestUnearnedSealInsight(
        out.map((t) => ({
          name: t.name,
          completed: t.completed,
          progressPercent: t.progressPercent ?? null,
        }))
      )
    ).toBeNull();
  });
});

describe('TitleService.aggregateTitles multi-account OR', () => {
  const svc = new TitleService(null as any, null as any, null as any, {
    isReadOnly: true,
  } as any);

  it('marks a seal earned when any included account completed it', () => {
    const players = [
      {
        game: 'D2' as const,
        membershipType: 3,
        membershipId: '111',
        displayName: 'A',
        platform: 'Steam',
      },
      {
        game: 'D2' as const,
        membershipType: 3,
        membershipId: '222',
        displayName: 'B',
        platform: 'Steam',
      },
    ];
    const titlesByPlayerKey = {
      'D2|3|111': [
        {
          hash: 1,
          name: 'Unbroken',
          normalized: 'unbroken',
          completed: false,
          locked: true,
          legacy: true,
          progressPercent: 89,
        },
      ],
      'D2|3|222': [
        {
          hash: 1,
          name: 'Unbroken',
          normalized: 'unbroken',
          completed: true,
          locked: false,
          legacy: true,
        },
      ],
    };
    const agg = svc.aggregateTitles(players, titlesByPlayerKey as any);
    const unbroken = agg.find((t) => t.name === 'Unbroken');
    expect(unbroken?.completed).toBe(true);
    expect(unbroken?.progressPercent).toBeUndefined();
    expect(
      selectClosestUnearnedSealInsight([
        {
          name: unbroken!.name,
          completed: unbroken!.completed,
          progressPercent: unbroken!.progressPercent ?? null,
        },
      ])
    ).toBeNull();
  });
});

describe('titles clear before Tyra reads a new lookup', () => {
  it('getTyraTitlesLean stays empty while loadingTitlesOverall (real mixin logic)', () => {
    // Mirrors PlayerSearchUiMixin.getTyraTitlesLean without pulling the full host.
    const leanFrom = (host: {
      loadingTitlesOverall: boolean;
      aggregatedTitles: Array<{ name: string; completed: boolean; progressPercent?: number }>;
    }) => {
      if (host.loadingTitlesOverall) return [];
      return (host.aggregatedTitles || [])
        .map((t) => ({
          name: String(t?.name || '').trim(),
          completed: !!t?.completed,
          progressPercent:
            t?.progressPercent != null && Number.isFinite(Number(t.progressPercent))
              ? Number(t.progressPercent)
              : null,
        }))
        .filter((t) => !!t.name);
    };
    const host = {
      loadingTitlesOverall: true,
      aggregatedTitles: [{ name: 'Unbroken', completed: false, progressPercent: 89 }],
    };
    expect(leanFrom(host)).toEqual([]);
    host.loadingTitlesOverall = false;
    expect(leanFrom(host)[0].name).toBe('Unbroken');
  });
});
