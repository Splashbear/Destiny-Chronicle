/**
 * D2-only real Gambit modes (shared with ActivityBreakdownService).
 * Do NOT include 0 — D2 history often stores unrelated activities as mode 0.
 * Do NOT include 47 (Scored Heroic Nightfall — PvE).
 */
export const GAMBIT_MODES: ReadonlySet<number> = new Set([33, 63, 75, 76]);
