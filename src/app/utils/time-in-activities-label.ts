/**
 * Account Summary label for per-account (or aggregate) time-in-activities.
 * Never shows a final number for incomplete/error sync — "Incomplete — retry".
 */
export function timeInActivitiesDisplayLabel(input: {
  pending?: boolean;
  loaded?: boolean;
  incomplete?: boolean;
  seconds?: number;
  atLeast?: boolean;
  formatSeconds: (seconds: number, opts?: { atLeast?: boolean }) => string;
}): string {
  if (input.pending) return '—';
  if (input.incomplete) return 'Incomplete — retry';
  if (input.loaded) {
    return input.formatSeconds(input.seconds ?? 0, { atLeast: !!input.atLeast });
  }
  return 'not loaded';
}
