import { anniversaryFirstTypeLabel, anniversaryPlatformKindLabel } from './anniversary-first-label';

describe('anniversaryFirstTypeLabel', () => {
  it('keeps overall dungeon, raid, and First Ever wording', () => {
    expect(anniversaryFirstTypeLabel({ type: 'guardian-first', first: { type: 'dungeon' } })).toBe('Dungeon First');
    expect(anniversaryFirstTypeLabel({ type: 'guardian-first', first: { type: 'raid' }, firstScope: 'overall' })).toBe('Raid First');
    expect(anniversaryFirstTypeLabel({ type: 'first-ever', platform: 'Xbox' })).toBe('First Ever Activity');
  });

  it('names the platform when the clear is only first there, including First Ever', () => {
    expect(anniversaryFirstTypeLabel({
      type: 'guardian-first',
      first: { type: 'dungeon' },
      firstScope: 'platform',
      platform: 'Xbox',
    })).toBe('Dungeon First on Xbox');
    expect(anniversaryFirstTypeLabel({
      type: 'guardian-first',
      first: { type: 'raid' },
      firstScope: 'platform',
      platform: 'PlayStation',
    })).toBe('Raid First on PS');
    expect(anniversaryFirstTypeLabel({
      type: 'first-ever',
      firstScope: 'platform',
      platform: 'Steam',
    })).toBe('First Ever on Steam');
  });

  it('labels only the matching game when D1 and D2 share an instance ID', () => {
    const sharedId = '123456789';
    const firsts = [
      {
        game: 'D1',
        instanceId: sharedId,
        type: 'guardian-first',
        first: { type: 'raid' },
        firstScope: 'overall' as const,
        platform: 'PlayStation',
      },
      {
        game: 'D2',
        instanceId: sharedId,
        type: 'guardian-first',
        first: { type: 'dungeon' },
        firstScope: 'platform' as const,
        platform: 'Xbox',
      },
    ];
    expect(anniversaryPlatformKindLabel(firsts, sharedId, true)).toBeNull();
    expect(anniversaryPlatformKindLabel(firsts, sharedId, false)).toBe('DUNGEON FIRST ON XBOX');
    expect(anniversaryPlatformKindLabel(firsts, '', false)).toBeNull();
  });
});
