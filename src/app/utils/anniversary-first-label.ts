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
