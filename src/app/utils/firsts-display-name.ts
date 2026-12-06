/**
 * Display name for a first clear, with difficulty when non-Normal.
 * Keyed by game + referenceId — never by display name alone.
 */
import { d1RaidVariantName } from './d1-raid-variants';
import { activityVersionFromName } from './d2-activity-variants';
import { difficultyVariantFromName } from './firsts-variant-grouping';

export interface FirstsDisplayNameInput {
  game?: 'D1' | 'D2' | string | null;
  name?: string | null;
  referenceId?: string | number | null;
  /** Optional pre-resolved version label (Master / Prestige / Hard…). */
  version?: string | null;
}

const NORMAL_LABELS = new Set([
  'normal',
  'standard',
  'base',
  'legacy',
  '',
]);

function alreadyLabeled(name: string, label: string): boolean {
  const n = name.toLowerCase();
  const l = label.toLowerCase();
  if (!l) return false;
  return (
    n.includes(`(${l})`) ||
    n.includes(`: ${l}`) ||
    n.endsWith(` ${l}`) ||
    n.includes(` - ${l}`)
  );
}

function isNormalLabel(label: string): boolean {
  return NORMAL_LABELS.has(String(label || '').trim().toLowerCase());
}

/**
 * Append Hard / Master / Prestige / 390 Light when the definition knows it.
 * Leave Normal / standard bare. Never merge D1 and D2.
 */
export function firstsDisplayNameWithDifficulty(input: FirstsDisplayNameInput): string {
  const base = String(input.name || '').trim();
  if (!base) return '';
  const game = input.game === 'D1' ? 'D1' : input.game === 'D2' ? 'D2' : null;
  const ref =
    input.referenceId != null && String(input.referenceId).trim() !== ''
      ? String(input.referenceId).trim()
      : '';

  let label = '';
  if (input.version != null && String(input.version).trim()) {
    label = String(input.version).trim();
  } else if (game === 'D1' && ref) {
    label = d1RaidVariantName(ref, base);
  } else if (game === 'D2') {
    // Prefer labels already encoded in the activity name / variant maps.
    label =
      difficultyVariantFromName(base) ||
      activityVersionFromName(base) ||
      '';
  }

  if (!label || isNormalLabel(label)) {
    return base;
  }
  if (alreadyLabeled(base, label)) {
    return base;
  }
  // D2 Master / Prestige commonly use ": Label"; D1 Hard / Light use "(Label)".
  if (
    game === 'D2' ||
    label.toLowerCase() === 'prestige' ||
    label.toLowerCase() === 'master' ||
    label.toLowerCase() === 'legend' ||
    label.toLowerCase() === 'expert'
  ) {
    return `${base}: ${label}`;
  }
  return `${base} (${label})`;
}

/** Banner / share dedupe key — keeps difficulties distinct. */
export function anniversaryFirstDedupeKey(input: {
  type: string;
  game: 'D1' | 'D2';
  activityName: string;
  completionDate: string;
  referenceId?: string | number | null;
}): string {
  const ref =
    input.referenceId != null && String(input.referenceId).trim() !== ''
      ? String(input.referenceId).trim()
      : '';
  return `${input.type}|${input.game}|${ref || input.activityName}|${input.completionDate}`;
}
