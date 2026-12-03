const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Formats calendar fields as "April 23, 2024". */
export function formatSelectedDateLabel(
  year: number,
  month: number,
  day: number
): string {
  const date = new Date(year, month - 1, day);
  return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/** Month + day only — "April 23" — for Tyra date-rank (line 39). Keeps greetings on the full label. */
export function formatSelectedDateMonthDay(
  year: number,
  month: number,
  day: number
): string {
  const date = new Date(year, month - 1, day);
  return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`;
}

/** Strip a trailing ", YYYY" from a full date label. Safe if already month+day. */
export function monthDayFromDateLabel(dateLabel: string | null | undefined): string {
  const s = String(dateLabel || '').trim();
  if (!s) return '';
  return s.replace(/,?\s+\d{4}\s*$/, '').trim();
}
