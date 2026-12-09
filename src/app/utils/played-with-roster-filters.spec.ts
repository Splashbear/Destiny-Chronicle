import {
  classifyRaidRosterFromPgcr,
  KNOWN_CHECKPOINT_BOT_IDS,
  RAID_PLAYER_CAP,
} from './played-with-roster-filters';

describe('classifyRaidRosterFromPgcr', () => {
  const own = new Set(['self']);

  it('marks one-player raids as solo', () => {
    expect(
      classifyRaidRosterFromPgcr(
        { players: [{ id: 'self', name: 'Me' }], period: '2024-01-01' },
        own
      )
    ).toEqual({ state: 'solo' });
  });

  it('marks known checkpoint-bot games as unknown', () => {
    const bot = [...KNOWN_CHECKPOINT_BOT_IDS][0];
    expect(
      classifyRaidRosterFromPgcr(
        {
          players: [
            { id: 'self', name: 'Me' },
            { id: bot, name: 'Bot' },
          ],
          period: '2024-01-01',
        },
        own
      )
    ).toEqual({ state: 'unknown' });
  });

  it('marks oversized lobbies as unknown', () => {
    const players = [{ id: 'self', name: 'Me' }];
    for (let i = 0; i < RAID_PLAYER_CAP; i++) {
      players.push({ id: `p${i}`, name: `P${i}` });
    }
    expect(
      classifyRaidRosterFromPgcr({ players, period: '2024-01-01' }, own)
    ).toEqual({ state: 'unknown' });
  });

  it('returns with-names for a normal fireteam', () => {
    expect(
      classifyRaidRosterFromPgcr(
        {
          players: [
            { id: 'self', name: 'Me' },
            { id: 'other', name: 'Friend' },
          ],
          period: '2024-01-01',
        },
        own
      )
    ).toEqual({ state: 'with', names: ['Friend'] });
  });
});
