import express from 'express';
import type { AddressInfo } from 'net';
import { createPlayerActivitiesRouter } from '../routes/player-activities.routes';
import type { LeanActivity } from '../types/lean-activity.types';

const MID = '1000000000001';

function lean(partial: Partial<LeanActivity> & Pick<LeanActivity, 'instance_id'>): LeanActivity {
  return {
    period: '2015-01-01T12:00:00Z',
    activity_hash: 111,
    director_activity_hash: 0,
    mode: 4,
    membership_id: MID,
    membership_type: 2,
    display_name: '',
    character_id: '1',
    completed: true,
    deaths: 0,
    kills: 1,
    assists: 0,
    duration_seconds: 60,
    standing: 0,
    starting_phase_index: 0,
    fireteam_id: '',
    is_private: false,
    dump_id: '',
    game: 'D2',
    ...partial,
  };
}

async function getActivities(
  activities: LeanActivity[],
  query = ''
): Promise<{ status: number; body: { activities: Array<{ instanceId: string }>; coverage?: { notes?: string[] } } }> {
  const archive = {
    isAvailable: () => true,
    isGapLeanEnabled: () => false,
    getPlayerActivitiesMultiTier: async () => ({
      activities,
      knownPlayer: true,
      tier: { level: 'full', source: 'lite', notes: [] },
    }),
  };
  const watermark = {
    getWatermark: () => null,
    getCoverage: () => null,
    completeBelowIid: () => undefined,
  };
  const app = express();
  app.use('/players', createPlayerActivitiesRouter(archive as never, watermark as never));
  const srv = app.listen(0);
  const port = (srv.address() as AddressInfo).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/players/${MID}/activities${query}`);
    const body = (await response.json()) as {
      activities: Array<{ instanceId: string }>;
      coverage?: { notes?: string[] };
    };
    return { status: response.status, body };
  } finally {
    srv.close();
  }
}

describe('player activities social-hub game handling', () => {
  test('a row missing game is dropped and the lookup still succeeds', async () => {
    const missing = lean({ instance_id: '1', activity_hash: 111 });
    delete (missing as { game?: LeanActivity['game'] }).game;
    const kept = lean({ instance_id: '2', activity_hash: 222, game: 'D2' });
    const { status, body } = await getActivities([missing, kept]);
    expect(status).toBe(200);
    expect(body.activities.map((row) => row.instanceId)).toEqual(['2']);
    expect(body.coverage?.notes?.some((note) => note.includes('missing game'))).toBe(true);
  });

  test('a named request game drops rows whose game does not match', async () => {
    const d1 = lean({ instance_id: '1', activity_hash: 111, game: 'D1' });
    const d2 = lean({ instance_id: '2', activity_hash: 222, game: 'D2' });
    const { status, body } = await getActivities([d1, d2], '?game=D1');
    expect(status).toBe(200);
    expect(body.activities.map((row) => row.instanceId)).toEqual(['1']);
    expect(body.coverage?.notes?.some((note) => note.includes('did not match D1'))).toBe(true);
  });
});
