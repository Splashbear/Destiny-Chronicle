import { platformShortName } from './platform-display';

export type AnniversaryFirstScope = 'overall' | 'platform';

export interface AnniversaryFirstLabelInput {
  type?: string | null;
  first?: unknown;
  firstScope?: AnniversaryFirstScope;
  platform?: string | null;
}

function baseAnniversaryFirstLabel(anniversary: AnniversaryFirstLabelInput): string {
  switch (anniversary.type) {
    case 'first-ever':
      return 'First Ever Activity';
    case 'solo':
      return 'Solo';
    case 'solo-flawless':
      return 'Solo Flawless';
    default: {
      const kind = (anniversary.first as { type?: string } | null | undefined)?.type;
      if (kind === 'story') return 'Story First';
      if (kind === 'raid') return 'Raid First';
      if (kind === 'dungeon') return 'Dungeon First';
      return 'Guardian First';
    }
  }
}

export interface AnniversaryInstanceMatch {
  instanceId?: string;
  game?: string;
  firstScope?: AnniversaryFirstScope;
  type?: string | null;
  first?: unknown;
  platform?: string | null;
}

/** D1 and D2 instance IDs overlap, so a first matches only game + instance ID. */
export function anniversaryMatchesActivity(
  first: AnniversaryInstanceMatch | null | undefined,
  instanceId: string | undefined,
  isD1: boolean
): boolean {
  const id = String(instanceId || '');
  if (!id || !first) return false;
  if (String(first.instanceId || '') !== id) return false;
  return (first.game === 'D1') === isD1;
}

/**
 * Featured On This Day label for a platform-only first.
 * Empty instance IDs never match.
 */
export function anniversaryPlatformKindLabel(
  anniversaryFirsts: readonly AnniversaryInstanceMatch[] | null | undefined,
  instanceId: string | undefined,
  isD1: boolean
): string | null {
  const match = (anniversaryFirsts || []).find((first) =>
    anniversaryMatchesActivity(first, instanceId, isD1)
  );
  if (match?.firstScope !== 'platform') return null;
  return anniversaryFirstTypeLabel(match).toUpperCase();
}

/**
 * On This Day chip / share label.
 * Overall firsts keep the Firsts-tab wording. A first that is only first on
 * one platform names that platform, including First Ever.
 */
export function anniversaryFirstTypeLabel(anniversary: AnniversaryFirstLabelInput): string {
  const base = baseAnniversaryFirstLabel(anniversary);
  if (anniversary.firstScope !== 'platform') return base;
  const platform = platformShortName(String(anniversary.platform || '')) || String(anniversary.platform || '').trim();
  if (!platform) return base;
  if (anniversary.type === 'first-ever') return `First Ever on ${platform}`;
  return `${base} on ${platform}`;
}
