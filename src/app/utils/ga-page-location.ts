/**
 * Sanitize URLs/titles before they reach Google Analytics.
 * page_location = origin + path only (no query, no hash);
 * membership / character ID path pieces become placeholders.
 */

/** Bungie destinyMembershipId (e.g. 4611686018429785995). */
const MEMBERSHIP_ID_RE = /4611686018\d+/g;
/** Bungie characterId (e.g. 2305843009217889830). */
const CHARACTER_ID_RE = /2305843009\d+/g;

const MEMBERSHIP_PLACEHOLDER = ':membershipId';
const CHARACTER_PLACEHOLDER = ':characterId';

/** Replace membership / character ID substrings in a path or title string. */
export function scrubGaIdTokens(raw: string): string {
  return String(raw || '')
    .replace(MEMBERSHIP_ID_RE, MEMBERSHIP_PLACEHOLDER)
    .replace(CHARACTER_ID_RE, CHARACTER_PLACEHOLDER);
}

/**
 * Sanitize a full URL (or path) for GA page_location / page_path.
 * - Drops query string and hash
 * - Replaces membership / character ID tokens with placeholders
 * - Returns origin + path for absolute URLs; path-only when no origin
 */
export function sanitizeGaPageLocation(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';

  try {
    const hasOrigin = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
    const base =
      typeof location !== 'undefined' && location?.origin
        ? location.origin
        : 'https://destinychronicle.com';
    const u = hasOrigin ? new URL(raw) : new URL(raw, base);
    const path = scrubGaIdTokens(u.pathname || '/');
    if (hasOrigin) {
      return `${u.origin}${path}`;
    }
    // Relative input → path only (callers that want origin should pass absolute).
    return path.startsWith('/') ? path : `/${path}`;
  } catch {
    // Best-effort: strip ?/# then scrub IDs.
    const noQueryHash = raw.split(/[?#]/, 1)[0] || '';
    return scrubGaIdTokens(noQueryHash);
  }
}

/** Path-only form of a URL (no origin, no query, no hash). */
export function sanitizeGaPagePath(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '/';
  try {
    const hasOrigin = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
    const base =
      typeof location !== 'undefined' && location?.origin
        ? location.origin
        : 'https://destinychronicle.com';
    const u = hasOrigin ? new URL(raw) : new URL(raw, base);
    const path = scrubGaIdTokens(u.pathname || '/');
    return path.startsWith('/') ? path : `/${path}`;
  } catch {
    const noQueryHash = raw.split(/[?#]/, 1)[0] || '/';
    const scrubbed = scrubGaIdTokens(noQueryHash);
    return scrubbed.startsWith('/') ? scrubbed : `/${scrubbed}`;
  }
}

/** Scrub IDs from a document title (names are a separate allowlist concern). */
export function sanitizeGaPageTitle(title: string): string {
  return scrubGaIdTokens(String(title || ''));
}

/**
 * Current browser location → sanitized GA page fields.
 * Safe when `window` / `document` are missing (returns empty strings).
 */
export function currentSanitizedGaPageFields(): {
  page_location: string;
  page_path: string;
  page_title: string;
} {
  if (typeof window === 'undefined' || !window.location) {
    return { page_location: '', page_path: '/', page_title: '' };
  }
  const href = window.location.href;
  const title =
    typeof document !== 'undefined' && document.title ? document.title : '';
  return {
    page_location: sanitizeGaPageLocation(href),
    page_path: sanitizeGaPagePath(href),
    page_title: sanitizeGaPageTitle(title),
  };
}
