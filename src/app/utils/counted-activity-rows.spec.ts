import { countedActivityRows, isHollowD1ArchiveStub } from './counted-activity-rows';

function d1Row(opts: {
  instanceId: string;
  characterId?: string;
  referenceId?: string;
  mode?: number;
  seconds?: number | null;
  kills?: number | null;
}): any {
  return {
    game: 'D1',
    characterId: opts.characterId ?? 'char-live',
    instanceId: opts.instanceId,
    period: '2015-02-28T03:28:40Z',
    activityDetails: {
      instanceId: opts.instanceId,
      referenceId: opts.referenceId ?? '1427585666',
      mode: opts.mode ?? 2,
    },
    values: {
      completed: { basic: { value: opts.seconds == null ? 0 : 1 } },
      kills: { basic: { value: opts.kills === undefined ? (opts.seconds == null ? null : 4) : opts.kills } },
      deaths: { basic: { value: opts.seconds == null ? null : 1 } },
      assists: { basic: { value: opts.seconds == null ? null : 0 } },
      timePlayedSeconds: { basic: { value: opts.seconds === undefined ? 120 : opts.seconds } },
    },
  };
}

describe('countedActivityRows', () => {
  it('does not count a stored D1 Tower row', () => {
    const rows = countedActivityRows([
      d1Row({ instanceId: 'story', referenceId: '1427585666', seconds: 90 }),
      d1Row({ instanceId: 'tower', referenceId: '2244550959', mode: 0, seconds: 40 }),
    ]);
    expect(rows.map((r) => r.instanceId)).toEqual(['story']);
  });

  it('does not count a deleted-character row', () => {
    const rows = countedActivityRows(
      [
        d1Row({ instanceId: 'live', characterId: 'char-live', seconds: 80 }),
        d1Row({ instanceId: 'gone', characterId: 'char-gone', seconds: 80 }),
      ],
      ['char-live']
    );
    expect(rows.map((r) => r.instanceId)).toEqual(['live']);
  });

  it('does not count a hollow D1 archive stub', () => {
    const stub = d1Row({ instanceId: 'stub', referenceId: '3125074507', mode: 0, seconds: null, kills: null });
    expect(isHollowD1ArchiveStub(stub)).toBe(true);
    const rows = countedActivityRows([
      d1Row({ instanceId: 'played', seconds: 200 }),
      stub,
    ]);
    expect(rows.map((r) => r.instanceId)).toEqual(['played']);
  });

  it('does not treat a missing D1 mode as a hollow archive stub', () => {
    const missing = d1Row({ instanceId: 'no-mode', mode: 0, seconds: null, kills: null });
    missing.activityDetails.mode = null;
    const blank = d1Row({ instanceId: 'blank-mode', mode: 0, seconds: null, kills: null });
    blank.activityDetails.mode = '';
    expect(isHollowD1ArchiveStub(missing)).toBe(false);
    expect(isHollowD1ArchiveStub(blank)).toBe(false);
    expect(countedActivityRows([missing, blank]).map((r) => r.instanceId)).toEqual(['no-mode', 'blank-mode']);
  });

  it('counts a normal archive row with duration', () => {
    const archive = d1Row({
      instanceId: 'archive',
      referenceId: '1856964953',
      mode: 2,
      seconds: 55,
      kills: 0,
    });
    expect(isHollowD1ArchiveStub(archive)).toBe(false);
    expect(countedActivityRows([archive]).map((r) => r.instanceId)).toEqual(['archive']);
  });
});
