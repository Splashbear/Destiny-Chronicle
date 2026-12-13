import {
  CAN_EQUIP_TITLE,
  OBJECTIVE_NOT_COMPLETED,
  isSealRecordCompleted,
  titleProgressPercentFromObjectives,
} from '../services/title.service';
import { selectClosestUnearnedSealInsight } from './tyra-insights-p1';

describe('title progressPercent for titlesLean / line 59', () => {
  it('computes poster objective percent ≥ 50 and can speak 59', () => {
    const pct = titleProgressPercentFromObjectives([
      { progress: 5, completionValue: 10 },
      { progress: 5, completionValue: 10 },
    ]);
    expect(pct).toBe(50);
    const line = selectClosestUnearnedSealInsight([
      { name: 'Unbroken', completed: false, progressPercent: pct },
      { name: 'Other', completed: false, progressPercent: 40 },
    ]);
    expect(line?.lineId).toBe(59);
  });

  it('stays silent at 49% and when completed', () => {
    expect(
      selectClosestUnearnedSealInsight([
        { name: 'Almost', completed: false, progressPercent: 49 },
      ])
    ).toBeNull();
    expect(
      selectClosestUnearnedSealInsight([
        { name: 'Done', completed: true, progressPercent: 100 },
      ])
    ).toBeNull();
  });

  it('stays silent with no poster-available percent', () => {
    expect(titleProgressPercentFromObjectives([])).toBeUndefined();
    expect(
      selectClosestUnearnedSealInsight([
        { name: 'NoPct', completed: false, progressPercent: null },
      ])
    ).toBeNull();
  });

  it('skips unobtainable incomplete seals', () => {
    expect(
      selectClosestUnearnedSealInsight([
        { name: 'Retired', completed: false, progressPercent: 90, unobtainable: true },
        { name: 'Active', completed: false, progressPercent: 55 },
      ])?.tap
    ).toEqual({ kind: 'titles-seal', name: 'Active' });
  });

  it('ignores 8/9 objective % when CanEquipTitle means the seal is owned', () => {
    const state = CAN_EQUIP_TITLE | OBJECTIVE_NOT_COMPLETED;
    expect(isSealRecordCompleted(state)).toBe(true);
    expect(
      selectClosestUnearnedSealInsight([
        {
          name: 'Unbroken',
          completed: true,
          progressPercent: 89,
        },
      ])
    ).toBeNull();
  });
});
