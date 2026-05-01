/**
 * Tracker classification.
 *
 * In production this loads from a bundled snapshot of DuckDuckGo's Tracker Radar
 * (https://github.com/duckduckgo/tracker-radar), built into the extension at
 * release time via `npm run build:trackers`. Tracker Radar covers ~5000 domains
 * with parent company, category, prevalence, and fingerprinting scores.
 *
 * Tracker Radar data is licensed CC BY-NC-SA 4.0 — see src/data/NOTICE.txt.
 *
 * Fallback: if the bundled DB is missing (e.g. dev mode before first build),
 * we use a small hand-curated database of the most common trackers so the
 * extension is still useful out of the box.
 *
 * Classification flow:
 *   1. Exact domain match (Tracker Radar or fallback)
 *   2. eTLD+1 match
 *   3. Heuristic fallback: any third-party request gets 'Unknown'/Unknown
 */

import { etldPlus1 } from './model.js';

// Hand-curated fallback. Used when the bundled Tracker Radar DB isn't
// available (e.g. you cloned the repo and haven't run `npm run build` yet).
const FALLBACK_DB = {
  'google-analytics.com':       { owner: 'Google', category: 'Analytics' },
  'googletagmanager.com':       { owner: 'Google', category: 'Analytics' },
  'doubleclick.net':            { owner: 'Google', category: 'Advertising' },
  'googlesyndication.com':      { owner: 'Google', category: 'Advertising' },
  'googleadservices.com':       { owner: 'Google', category: 'Advertising' },
  'google.com':                 { owner: 'Google', category: 'Embedded Content' },
  'gstatic.com':                { owner: 'Google', category: 'CDN' },
  'youtube.com':                { owner: 'Google', category: 'Audio/Video Player' },
  'facebook.com':               { owner: 'Meta', category: 'Social Network' },
  'facebook.net':               { owner: 'Meta', category: 'Action Pixels' },
  'fbcdn.net':                  { owner: 'Meta', category: 'CDN' },
  'instagram.com':              { owner: 'Meta', category: 'Social Network' },
  'amazon-adsystem.com':        { owner: 'Amazon', category: 'Advertising' },
  'bing.com':                   { owner: 'Microsoft', category: 'Advertising' },
  'clarity.ms':                 { owner: 'Microsoft', category: 'Analytics' },
  'criteo.com':                 { owner: 'Criteo', category: 'Advertising' },
  'taboola.com':                { owner: 'Taboola', category: 'Advertising' },
  'outbrain.com':               { owner: 'Outbrain', category: 'Advertising' },
  'adnxs.com':                  { owner: 'Xandr', category: 'Advertising' },
  'pubmatic.com':               { owner: 'PubMatic', category: 'Advertising' },
  'rubiconproject.com':         { owner: 'Magnite', category: 'Advertising' },
  'demdex.net':                 { owner: 'Adobe', category: 'Advertising' },
  'hotjar.com':                 { owner: 'Hotjar', category: 'Analytics' },
  'segment.io':                 { owner: 'Twilio Segment', category: 'Analytics' },
  'mixpanel.com':               { owner: 'Mixpanel', category: 'Analytics' },
  'amplitude.com':              { owner: 'Amplitude', category: 'Analytics' },
  'fullstory.com':              { owner: 'FullStory', category: 'Analytics' },
  'twitter.com':                { owner: 'X Corp', category: 'Social Network' },
  'x.com':                      { owner: 'X Corp', category: 'Social Network' },
  'linkedin.com':               { owner: 'LinkedIn', category: 'Social Network' },
  'tiktok.com':                 { owner: 'ByteDance', category: 'Social Network' },
  'scorecardresearch.com':      { owner: 'Comscore', category: 'Analytics' },
  'quantserve.com':             { owner: 'Quantcast', category: 'Analytics' }
};

let trackerDb = null;       // Lazily-loaded bundled Tracker Radar snapshot
let trackerDbLoading = null; // Promise during load

/**
 * Load the bundled Tracker Radar database. Resolves to the domains map or
 * null if unavailable. Memoized.
 *
 * The snapshot is built by scripts/build-tracker-db.js into
 * extension/src/data/tracker-db.json. We fetch it via chrome.runtime.getURL
 * because module imports of JSON aren't universally supported in MV3 yet.
 */
export function loadTrackerDb() {
  if (trackerDb) return Promise.resolve(trackerDb);
  if (trackerDbLoading) return trackerDbLoading;

  const url = chrome.runtime.getURL('src/data/tracker-db.json');
  trackerDbLoading = fetch(url)
    .then(r => r.ok ? r.json() : null)
    .then(json => {
      if (!json?.domains) {
        console.info('[Ledger] Tracker DB not bundled; using fallback. Run `npm run build:trackers`.');
        trackerDb = { domains: {} };
      } else {
        console.info(`[Ledger] Tracker DB loaded: ${json.domainCount} domains, built ${json.builtAt}`);
        trackerDb = json;
      }
      return trackerDb;
    })
    .catch(err => {
      console.warn('[Ledger] Tracker DB load failed:', err);
      trackerDb = { domains: {} };
      return trackerDb;
    });
  return trackerDbLoading;
}

/**
 * Synchronous classifier. Uses whatever's loaded; falls through to the
 * hand-curated DB for misses. Caller is responsible for ensuring loadTrackerDb()
 * has been awaited at startup.
 *
 * @returns {{owner: string, category: string, isTracker: boolean, matchedDomain: string|null, fingerprintingScore: number}}
 */
export function classifyDomain(hostname) {
  if (!hostname) {
    return { owner: 'Unknown', category: 'Unknown', isTracker: false, matchedDomain: null, fingerprintingScore: 0 };
  }
  const lower = hostname.toLowerCase();

  // 1. Try bundled DB exact match
  const bundled = trackerDb?.domains;
  if (bundled?.[lower]) {
    const entry = bundled[lower];
    return {
      owner: entry.owner,
      category: entry.category,
      isTracker: true,
      matchedDomain: lower,
      fingerprintingScore: entry.fingerprinting ?? 0
    };
  }

  // 2. Try bundled DB eTLD+1
  const root = etldPlus1(lower);
  if (bundled?.[root]) {
    const entry = bundled[root];
    return {
      owner: entry.owner,
      category: entry.category,
      isTracker: true,
      matchedDomain: root,
      fingerprintingScore: entry.fingerprinting ?? 0
    };
  }

  // 3. Fallback to hand-curated
  if (FALLBACK_DB[lower]) {
    const entry = FALLBACK_DB[lower];
    return { ...entry, isTracker: true, matchedDomain: lower, fingerprintingScore: 0 };
  }
  if (FALLBACK_DB[root]) {
    const entry = FALLBACK_DB[root];
    return { ...entry, isTracker: true, matchedDomain: root, fingerprintingScore: 0 };
  }

  return { owner: 'Unknown', category: 'Unknown', isTracker: false, matchedDomain: null, fingerprintingScore: 0 };
}

/**
 * Whether a request crossing from `pageOrigin` to `requestHost` is third-party.
 */
export function isThirdParty(pageOrigin, requestHost) {
  if (!pageOrigin || !requestHost) return false;
  try {
    const pageHost = new URL(pageOrigin).hostname;
    return etldPlus1(pageHost) !== etldPlus1(requestHost);
  } catch {
    return false;
  }
}
