/**
 * Tyra Karn narrator line library (TYRA_NARRATOR_SPEC).
 * Prewritten templates only — fill with dossier numbers/names. No AI.
 */

export type TyraSlot =
  | 'greeting'
  | 'loading'
  | 'today'
  | 'tab-firsts'
  | 'tab-breakdown'
  | 'tab-titles'
  | 'tab-played-with'
  | 'tab-accomplishments'
  | 'button'
  | 'misc';

export interface TyraLineDef {
  id: number;
  slot: TyraSlot;
  template: string;
}

/** About 30 lines from the spec. English first. */
export const TYRA_LINES: readonly TyraLineDef[] = [
  // Greeting / return (today card) — T1+
  {
    id: 1,
    slot: 'greeting',
    template:
      '{name}. The records show {count} entries for this date across {years} years. The oldest is from {oldestYear}. Shall I open them?',
  },
  {
    id: 2,
    slot: 'greeting',
    template: 'Welcome back, {name}. {count} records for {date}, spanning {years} years.',
  },
  {
    id: 3,
    slot: 'greeting',
    template: 'Guardian. On file for {date}: {count} entries. Time in activities: {duration}.',
  },
  {
    id: 4,
    slot: 'greeting',
    template: 'The archive is in order. {count} entries for this date. Your highlight: {featured}.',
  },
  {
    id: 5,
    slot: 'greeting',
    template: 'Good morning, {name}. The day’s ledger is ready.',
  },
  {
    id: 36,
    slot: 'greeting',
    template: 'Good afternoon, {name}. The ledger for {date} is open.',
  },
  {
    id: 6,
    slot: 'greeting',
    template: 'Good evening, {name}. The records for {date} are on the table.',
  },

  // Loading / decrypt (engram) — T0
  {
    id: 7,
    slot: 'loading',
    template: 'Searching the archive for {name}…',
  },
  {
    id: 8,
    slot: 'loading',
    template: 'Decrypting the records. {lit} of {total} Guardians on file.',
  },
  {
    id: 9,
    slot: 'loading',
    template: 'Records found. {guardianCount} Guardians.',
  },
  {
    id: 10,
    slot: 'loading',
    template: 'Assembling the dossier. Almost there.',
  },
  {
    id: 11,
    slot: 'loading',
    template: 'The records are in order. Opening the ledger.',
  },

  // Today: normal / first / raid / empty — T1+
  {
    id: 12,
    slot: 'today',
    template: 'The records show {count} entries across {years} years. Time in activities: {duration}.',
  },
  {
    id: 13,
    slot: 'today',
    template: 'A first is on file for this date: {firstActivity}, {firstYear}.',
  },
  {
    id: 14,
    slot: 'today',
    // Rare only: exactly one year has a raid across ≥3 years on this date.
    template:
      'A raid is uncommon on this date: {raidName} in {raidYear} is the only one on file across {years} years.',
  },
  {
    id: 15,
    slot: 'today',
    template: 'No records for this date, Guardian. Try the day before?',
  },
  {
    id: 16,
    slot: 'today',
    template: 'The archive is silent for {date}. I can turn the page back one day.',
  },

  // Tab intros — library kept; settled selectors no longer fire these restatements.
  {
    id: 17,
    slot: 'tab-firsts',
    template: 'Firsts. Your first Destiny 2 record: {activity}, {date}.',
  },
  {
    id: 18,
    slot: 'tab-firsts',
    template: 'Firsts. The earliest Destiny 1 record I have is {activity}, {date}.',
  },
  {
    id: 19,
    slot: 'tab-breakdown',
    template: 'Breakdown. {hours} on record in activities · {types} types.',
  },
  {
    id: 35,
    slot: 'tab-breakdown',
    template: 'Breakdown. {hours} on record in activities.',
  },
  {
    id: 20,
    slot: 'tab-titles',
    template: 'Titles. {owned} seals on file. Earn dates are not recorded.',
  },
  {
    id: 21,
    slot: 'tab-played-with',
    template: 'Played With. In Destiny 2, the records name the Guardians who stood with you.',
  },
  {
    id: 22,
    slot: 'tab-played-with',
    template: 'Played With. Across Destiny 1 and 2, these are the Guardians on file with you.',
  },

  // Insights batch 1 (ideas 1, 2, 3, 4, 7)
  {
    id: 37,
    slot: 'tab-breakdown',
    template:
      'In {earlyEra} you spent {earlyHours} in {earlyActivity}. In this era, {currentActivity} leads at {currentHours}.',
  },
  {
    id: 38,
    slot: 'tab-breakdown',
    template:
      'In {yearA}, {group} was {pctA} of your time in activities. In {yearB} it is {pctB}. ({game})',
  },
  {
    id: 39,
    slot: 'today',
    template: 'Your busiest {date} on file is {year}: {n} of this date’s {count} games.',
  },
  {
    id: 40,
    slot: 'today',
    template:
      'On this date in {oldestYear} the records show {oldHighlight}. In {newestYear} they show {newHighlight}.',
  },
  {
    id: 41,
    slot: 'tab-breakdown',
    // {activity} is the bare name — drop a leading "The " in the filler when present.
    template:
      'The {activity} led {streakCount} {streakWord} in a row. In {currentEra}, {newLeader} has taken the lead at {hours}.',
  },
  {
    id: 42,
    slot: 'tab-breakdown',
    template:
      'The largest single-era record on file is {activity} during {era}: {hours}. No later era has matched it.',
  },
  {
    id: 43,
    slot: 'tab-breakdown',
    template:
      'The longest stretch of daily play on file is {n} days, {start} to {end}. ({game})',
  },
  {
    id: 44,
    slot: 'tab-breakdown',
    template: 'Your busiest month on file is {month} {year}: {hours} in activities. ({game})',
  },

  // Insights batch 2 (ideas 5, 6, 8, 10, Firsts anniversary, YIR helpers)
  {
    id: 45,
    slot: 'tab-breakdown',
    template:
      'The records show {leadClass} playtime at {leadHours}, {ratioPhrase} that of {runnerClass}.',
  },
  {
    id: 46,
    slot: 'tab-breakdown',
    template: 'After {n} days away, the records resume on {returnDate}. ({game})',
  },
  {
    id: 47,
    slot: 'tab-breakdown',
    template:
      '{type} accounts for {pct} of your time in activities in Destiny {gameNum} — more than any other type on file.',
  },
  {
    id: 48,
    slot: 'tab-breakdown',
    template: '{raidName} is {pct} of your raid time in Destiny 2.',
  },
  {
    id: 49,
    slot: 'tab-firsts',
    template:
      'On this date in {year}, the records show your first Destiny {gameNum} activity: {name}.',
  },
  {
    id: 50,
    slot: 'tab-played-with',
    template:
      'In Destiny 2, {name} has joined you for {n} games — more than anyone else on file.',
  },
  {
    id: 51,
    slot: 'tab-played-with',
    template: 'In Destiny 2, the first game on file with {name} was {date}.',
  },

  // Year in Review (year-scoped; never the incomplete current calendar year)
  {
    id: 52,
    slot: 'tab-breakdown',
    template:
      'In {year}, {group} led your time in activities in Destiny {gameNum}. Now, {activity} leads the current era.',
  },
  {
    id: 53,
    slot: 'tab-breakdown',
    template:
      'In {year}, your longest stretch of daily play in Destiny {gameNum} was {n} days ({start} to {end}).',
  },
  {
    id: 54,
    slot: 'tab-breakdown',
    template:
      'In {year}, your busiest month in Destiny {gameNum} was {month}: {hours} in activities.',
  },

  // Insights P1 (all-A sample types)
  {
    id: 55,
    slot: 'tab-firsts',
    template:
      'Your first {laterKind} on file, {laterName}, came on {laterDate} — a year to the day after your first {earlierName} clear. ({game})',
  },
  {
    id: 551,
    slot: 'tab-firsts',
    template:
      'Your first {laterKind} on file, {laterName}, came on {laterDate}, {n} years to the day after your first {earlierName} clear. ({game})',
  },
  {
    id: 56,
    slot: 'tab-firsts',
    template:
      '{name}, now {rankOrdinal} on your Destiny 2 Played With list at {n} games, was already in the fireteam for your first {activity} clear on {date}.',
  },
  {
    id: 57,
    slot: 'tab-breakdown',
    template:
      '{year} is the tallest year on the Destiny {gameNum} chart: {hours} in activities, just ahead of {runnerYear} at {runnerHours}.',
  },
  {
    id: 571,
    slot: 'tab-breakdown',
    template: 'Your busiest Destiny {gameNum} year on file is {year}: {hours} in activities.',
  },
  {
    id: 58,
    slot: 'tab-breakdown',
    template:
      '{hoursSeason} is the heaviest {gameLabel} season on the heatmap: {hours} in {hourDays} days. {daysSeason} has more days on file — {dayDays} — but {dayHours}.',
  },
  {
    id: 59,
    slot: 'tab-titles',
    template: 'Your closest unearned seal is {name}, at {percent}%.',
  },
  {
    id: 60,
    slot: 'tab-played-with',
    template:
      'In Destiny 2, {gamesName} has the most games with you on file ({gamesN}), but {hoursName} holds the most time together: {hours}.',
  },
  {
    id: 61,
    slot: 'tab-played-with',
    template:
      'In Destiny 2, {count} Guardians on this list first appear on {date} — the same day as your first Destiny 2 record: {names}.',
  },
  {
    id: 611,
    slot: 'tab-played-with',
    template:
      'In Destiny 2, {name} first appears on {date}, the same day as your first Destiny 2 record.',
  },
  {
    id: 62,
    slot: 'tab-accomplishments',
    template:
      'The records show {earned} of {total} {mode} {subtype} medals. {medalName} is the one still missing.',
  },

  // Buttons & misc
  { id: 23, slot: 'button', template: 'Open {year}' },
  { id: 24, slot: 'button', template: 'Show my firsts' },
  { id: 25, slot: 'button', template: 'Surprise me' },
  { id: 26, slot: 'button', template: 'Tell me something' },
  { id: 27, slot: 'button', template: 'Try the day before' },
  {
    id: 28,
    slot: 'misc',
    template: 'I’ve told you what this session’s records support. Ask again another day.',
  },
  {
    id: 29,
    slot: 'loading',
    template: '{name}. Four Guardians are on this dossier.',
  },
  {
    id: 30,
    slot: 'misc',
    template: 'Shall I decrypt more?',
  },
  {
    id: 31,
    slot: 'loading',
    template: 'A sealed engram. Tap when you are ready to open the archive.',
  },
  {
    id: 32,
    slot: 'misc',
    template: 'The ledger is still assembling.',
  },
  {
    id: 33,
    slot: 'misc',
    template: 'Nothing further on file for this view.',
  },
  {
    id: 34,
    slot: 'misc',
    template: 'Notes are hidden. Flip the switch when you want me to speak.',
  },
] as const;

export function tyraLineById(id: number): TyraLineDef | undefined {
  return TYRA_LINES.find(l => l.id === id);
}

/** Fill `{placeholders}` from a vars map. Missing keys leave the token as-is. */
export function fillTyraTemplate(
  template: string,
  vars: Record<string, string | number | undefined | null>
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => {
    const v = vars[key];
    if (v == null || v === '') return `{${key}}`;
    return String(v);
  });
}
