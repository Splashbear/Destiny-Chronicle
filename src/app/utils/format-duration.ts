/** Formats a duration in seconds as Hh Mm (e.g. 7098h 08m). */
export function formatSecondsToHoursMinutes(
  totalSeconds: number | undefined | null,
  opts?: { atLeast?: boolean }
): string {
  const seconds = totalSeconds ?? 0;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const pad = (n: number) => n.toString().padStart(2, '0');
  const body = `${hours}h ${pad(minutes)}m`;
  return opts?.atLeast ? `at least ${body}` : body;
}

/** Class-playtime label with grouped hours (e.g. 6,156h 19m). */
export function formatSecondsToHoursMinutesGrouped(
  totalSeconds: number | undefined | null
): string {
  const seconds = totalSeconds ?? 0;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${hours.toLocaleString('en-US')}h ${pad(minutes)}m`;
}

/**
 * Honest ratio wording for Tyra class-split lines.
 * 3.93× → "almost four times"; ~4.0× → "four times"; 2.0× → "twice".
 */
export function ratioTimesPhrase(ratio: number): string | null {
  if (!Number.isFinite(ratio) || ratio < 1.25) return null;
  const nearest = Math.round(ratio);
  // Exact wording only when within ~0.04 of an integer (3.93× → "almost four times").
  if (Math.abs(ratio - nearest) < 0.04) {
    return timesWord(nearest);
  }
  const almost = Math.ceil(ratio - 1e-9);
  if (almost >= 2) return `almost ${timesWord(almost)}`;
  return timesWord(2);
}

function timesWord(n: number): string {
  if (n === 2) return 'twice';
  const words: Record<number, string> = {
    3: 'three times',
    4: 'four times',
    5: 'five times',
    6: 'six times',
    7: 'seven times',
    8: 'eight times',
    9: 'nine times',
    10: 'ten times',
  };
  return words[n] || `${n} times`;
}
