/**
 * GA page fields for Destiny Chronicle.
 *
 * page_path / page_location use the matched Angular route *template*
 * (never live membership/character IDs or query/hash). page_title is a
 * fixed per-route label — never document.title.
 */

export type GaPageFields = {
  page_location: string;
  page_path: string;
  page_title: string;
};

/** Known app routes → GA template path + fixed title (order: most specific first). */
export const GA_ROUTE_TEMPLATES: ReadonlyArray<{
  match: RegExp;
  page_path: string;
  page_title: string;
}> = [
  {
    match: /^\/date\/[^/]+\/players\/[^/]+\/?$/i,
    page_path: '/date/:date/players/:membershipId',
    page_title: 'Date players',
  },
  {
    match: /^\/date\/[^/]+\/?$/i,
    page_path: '/date/:date',
    page_title: 'Date',
  },
  {
    match: /^\/destiny-2-activity-history\/?$/i,
    page_path: '/destiny-2-activity-history',
    page_title: 'Destiny 2 activity history',
  },
  {
    match: /^\/share\/?$/i,
    page_path: '/share',
    page_title: 'Share',
  },
  {
    match: /^\/?$/i,
    page_path: '/',
    page_title: 'Home',
  },
];

const OTHER_PATH = '/other';
const OTHER_TITLE = 'Other';

function pathnameFromInput(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '/';
  try {
    const hasOrigin = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
    const base =
      typeof location !== 'undefined' && location?.origin
        ? location.origin
        : 'https://destinychronicle.com';
    const u = hasOrigin ? new URL(raw) : new URL(raw.startsWith('/') ? raw : `/${raw}`, base);
    let path = u.pathname || '/';
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    return path || '/';
  } catch {
    const noQueryHash = (raw.split(/[?#]/, 1)[0] || '/').trim() || '/';
    return noQueryHash.startsWith('/') ? noQueryHash : `/${noQueryHash}`;
  }
}

function originFromInput(input: string): string {
  const raw = String(input || '').trim();
  try {
    const hasOrigin = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw);
    if (hasOrigin) return new URL(raw).origin;
  } catch {
    /* fall through */
  }
  if (typeof location !== 'undefined' && location?.origin) return location.origin;
  return 'https://destinychronicle.com';
}

/** Match a URL or path to the Angular route template used for GA. */
export function resolveGaRouteTemplate(input: string): {
  page_path: string;
  page_title: string;
} {
  const pathname = pathnameFromInput(input);
  for (const row of GA_ROUTE_TEMPLATES) {
    if (row.match.test(pathname)) {
      return { page_path: row.page_path, page_title: row.page_title };
    }
  }
  return { page_path: OTHER_PATH, page_title: OTHER_TITLE };
}

/**
 * Full sanitized page fields for GA.
 * page_location = origin + route template path (no query/hash, no live IDs).
 */
export function resolveGaPageFields(input: string): GaPageFields {
  const { page_path, page_title } = resolveGaRouteTemplate(input);
  const origin = originFromInput(input);
  return {
    page_location: `${origin}${page_path}`,
    page_path,
    page_title,
  };
}

/** @deprecated Prefer resolveGaPageFields — kept as aliases for older call sites/tests. */
export function sanitizeGaPageLocation(input: string): string {
  return resolveGaPageFields(input).page_location;
}

export function sanitizeGaPagePath(input: string): string {
  return resolveGaPageFields(input).page_path;
}

/** Fixed route title only — ignores document.title / free-text input. */
export function sanitizeGaPageTitle(_title?: string, urlForRoute?: string): string {
  const href =
    urlForRoute ||
    (typeof window !== 'undefined' && window.location ? window.location.href : '/');
  return resolveGaPageFields(href).page_title;
}

export function currentSanitizedGaPageFields(): GaPageFields {
  if (typeof window === 'undefined' || !window.location) {
    return { page_location: '', page_path: OTHER_PATH, page_title: OTHER_TITLE };
  }
  return resolveGaPageFields(window.location.href);
}
