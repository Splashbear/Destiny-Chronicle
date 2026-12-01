/** Stable non-cryptographic hash for deterministic Tyra line picks. */
export function tyraStableHash(input: string): number {
  let h = 2166136261;
  const s = String(input || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Pick index in [0, length) from a seed string. */
export function tyraPickIndex(seed: string, length: number): number {
  if (length <= 0) return 0;
  return tyraStableHash(seed) % length;
}
