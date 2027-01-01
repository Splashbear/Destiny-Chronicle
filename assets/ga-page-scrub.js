/**
 * Shared GA page-field scrubber (loaded from index.html before gtag config).
 * Keep route list in sync with src/app/utils/ga-page-location.ts.
 * Also rewrites outbound google-analytics collect dl/dp/dt so Enhanced
 * Measurement history page_views cannot leak raw URLs / IDs / names.
 */
(function (global) {
  'use strict';

  var TEMPLATES = [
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

  function pathnameOf(href) {
    try {
      var u = new URL(href, global.location.origin);
      var p = u.pathname || '/';
      if (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1);
      return p || '/';
    } catch (e) {
      return '/';
    }
  }

  function resolve(href) {
    var path = pathnameOf(href || global.location.href);
    var origin;
    try {
      origin = new URL(href || global.location.href, global.location.origin).origin;
    } catch (e) {
      origin = global.location.origin;
    }
    for (var i = 0; i < TEMPLATES.length; i++) {
      if (TEMPLATES[i].match.test(path)) {
        return {
          page_location: origin + TEMPLATES[i].page_path,
          page_path: TEMPLATES[i].page_path,
          page_title: TEMPLATES[i].page_title,
        };
      }
    }
    return {
      page_location: origin + '/other',
      page_path: '/other',
      page_title: 'Other',
    };
  }

  function scrubCollectUrl(url) {
    try {
      var u = new URL(url);
      if (!/google-analytics\.com\/g\/collect|analytics\.google\.com\/g\/collect/i.test(u.href)) {
        return url;
      }
      // Prefer scrubbing from the outbound dl (raw URL EM may have packed in).
      var source = u.searchParams.get('dl') || global.location.href;
      var fields = resolve(source);
      if (u.searchParams.has('dl') || u.searchParams.has('dp') || u.searchParams.has('dt')) {
        u.searchParams.set('dl', fields.page_location);
        u.searchParams.set('dp', fields.page_path);
        u.searchParams.set('dt', fields.page_title);
      }
      return u.toString();
    } catch (e) {
      return url;
    }
  }

  // Expose for Angular / tests.
  global.__dcGaResolvePageFields = resolve;
  global.__dcGaScrubCollectUrl = scrubCollectUrl;

  // Rewrite fetch
  if (typeof global.fetch === 'function') {
    var origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          input = scrubCollectUrl(input);
        } else if (input && typeof Request !== 'undefined' && input instanceof Request) {
          var scrubbed = scrubCollectUrl(input.url);
          if (scrubbed !== input.url) {
            input = new Request(scrubbed, input);
          }
        }
      } catch (e) {
        /* ignore */
      }
      return origFetch(input, init);
    };
  }

  // Rewrite XHR
  if (global.XMLHttpRequest && global.XMLHttpRequest.prototype) {
    var origOpen = global.XMLHttpRequest.prototype.open;
    global.XMLHttpRequest.prototype.open = function (method, url) {
      try {
        if (typeof url === 'string') url = scrubCollectUrl(url);
      } catch (e) {
        /* ignore */
      }
      return origOpen.apply(this, arguments.length > 2 ? [method, url].concat([].slice.call(arguments, 2)) : [method, url]);
    };
  }

  // Rewrite sendBeacon
  if (global.navigator && typeof global.navigator.sendBeacon === 'function') {
    var origBeacon = global.navigator.sendBeacon.bind(global.navigator);
    global.navigator.sendBeacon = function (url, data) {
      try {
        if (typeof url === 'string') url = scrubCollectUrl(url);
      } catch (e) {
        /* ignore */
      }
      return origBeacon(url, data);
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
