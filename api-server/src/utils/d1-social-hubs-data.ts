/**
 * Canonical D1 social-hub hashes/names — keep in sync with shared/d1-social-hubs.json
 * (parity test fails when they diverge). Mode 0 alone is never social.
 */
export const D1_SOCIAL_EXACT_NAMES: readonly string[] = ['Tower', 'Vestian Outpost'];

/** All known D1 Tower / Vestian Outpost / Iron Temple / Lighthouse activity hashes. */
export const D1_SOCIAL_ACTIVITY_HASHES_LIST: readonly number[] = [
  504512661,
  892266083,
  1390160729,
  1522220810,
  2151413729,
  2198347919,
  2244550959,
  2330516073,
  2370413227,
  3492173922,
  3743955707,
  4060895971,
  // Iron Temple.
  2319702946,
  2500396686,
  3509128672,
  3945328236,
  4203094490,
  // The Lighthouse.
  860566204,
  1378194100,
  2316484115,
  3346215145,
];
