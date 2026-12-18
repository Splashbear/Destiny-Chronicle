import { ACTIVITY_DURATION_CAP_SECONDS } from './activity-duration-seconds';
import { anyBreakdownCardAtLeast } from './breakdown-chart-data';
import { sumBreakdownGroupTotals } from './breakdown-group-totals';
import { breakdownCards, breakdownTextBars } from './breakdown-view';
import { aggregateUnifiedCountRows, type UnifiedBreakdownSource } from './unified-breakdown-year';

describe('Breakdown duration-cap at-least propagation', () => {
  const source = (overrides: Partial<UnifiedBreakdownSource>): UnifiedBreakdownSource => ({
    instanceId: '1',
    period: '2024-03-31T18:54:45Z',
    game: 'D2',
    sectionKey: 'dungeon',
    sectionLabel: 'Dungeon',
    referenceId: '313828469',
    baseName: 'Ghosts of the Deep',
    variantName: 'Standard',
    mode: 82,
    seconds: 3600,
    completed: true,
    ...overrides,
  });

  it('propagates atLeast from capped rows to totals, cards, text bars, and selected total', () => {
    const rows = aggregateUnifiedCountRows([
      source({ instanceId: '1', seconds: 3600 }),
      source({ instanceId: '2', seconds: ACTIVITY_DURATION_CAP_SECONDS }),
      source({
        instanceId: '3',
        referenceId: '999',
        baseName: 'Vault of Glass',
        mode: 4,
        sectionKey: 'raid',
        sectionLabel: 'Raid',
        seconds: 5400,
      }),
    ]);

    const dungeonRow = rows.find(r => r.baseName === 'Ghosts of the Deep')!;
    const raidRow = rows.find(r => r.baseName === 'Vault of Glass')!;
    expect(dungeonRow.atLeast).toBeTrue();
    expect(dungeonRow.timeSeconds).toBe(3600 + ACTIVITY_DURATION_CAP_SECONDS);
    expect(raidRow.atLeast).toBeUndefined();

    expect(sumBreakdownGroupTotals([dungeonRow]).atLeast).toBeTrue();
    expect(sumBreakdownGroupTotals([raidRow]).atLeast).toBeUndefined();

    const cards = breakdownCards([
      { type: 'dungeon', label: 'Dungeon', rows: [dungeonRow] },
      { type: 'raid', label: 'Raid', rows: [raidRow] },
    ]);
    expect(cards.find(c => c.label === 'Dungeon')?.atLeast).toBeTrue();
    expect(cards.find(c => c.label === 'Raid')?.atLeast).toBeUndefined();

    const bars = breakdownTextBars(cards);
    expect(bars.find(b => b.label === 'Dungeon')?.atLeast).toBeTrue();
    expect(bars.find(b => b.label === 'Raid')?.atLeast).toBeUndefined();

    expect(anyBreakdownCardAtLeast(cards, new Set())).toBeTrue();
    expect(anyBreakdownCardAtLeast(cards, new Set(['Dungeon']))).toBeTrue();
    expect(anyBreakdownCardAtLeast(cards, new Set(['Raid']))).toBeFalse();
  });
});
