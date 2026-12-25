/**
 * Copy for Tyra's weeks-a-year rhythm note.
 * Week counts themselves are unchanged. A calendar year can touch 53 weeks,
 * so a displayed number is capped at 52 and high ranges are rephrased.
 */

export const WEEKS_A_YEAR_EVERY = 52;
export const WEEKS_A_YEAR_NEARLY = 48;
export const WEEKS_A_YEAR_DISPLAY_CAP = 52;

/** Phrase that replaces the raw "N to M weeks a year" clause. */
export function weeksAYearPhrase(weekCounts: readonly number[]): string {
  if (!weekCounts.length) return '';
  if (weekCounts.every((weeks) => weeks >= WEEKS_A_YEAR_EVERY)) {
    return 'you played every week of the year';
  }
  if (weekCounts.every((weeks) => weeks >= WEEKS_A_YEAR_NEARLY)) {
    return 'you played nearly every week';
  }
  const low = Math.min(WEEKS_A_YEAR_DISPLAY_CAP, Math.min(...weekCounts));
  const high = Math.min(WEEKS_A_YEAR_DISPLAY_CAP, Math.max(...weekCounts));
  return `you played ${low} to ${high} weeks a year`;
}
