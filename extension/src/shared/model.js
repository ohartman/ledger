/**
 * Core data model for Ledger.
 *
 * Everything we observe is normalized into an ExtractionEvent.
 * One shape, many sources. This is the spine of the project —
 * if you change this, change everything that consumes it.
 */

/**
 * @typedef {Object} ExtractionEvent
 * @property {string} id - UUID for this event
 * @property {number} timestamp - Unix ms
 * @property {string} sourceUrl - The page the user was on (origin only, never full URL with query)
 * @property {string} sourceOrigin - eTLD+1 of sourceUrl
 * @property {string} extractor - Who did the extracting (eTLD+1 of the third party, or 'first-party')
 * @property {string} extractorOwner - Parent company per Tracker Radar (e.g. 'Google LLC')
 * @property {ExtractionType} type
 * @property {ExtractionCategory} category - Per Tracker Radar taxonomy
 * @property {Object} details - Type-specific payload (kept minimal for privacy)
 * @property {ValueEstimate} [value] - Computed lazily, attached when available
 */

/**
 * @typedef {'request'|'cookie'|'fingerprint'|'storage'|'form-harvest'|'identifier-set'} ExtractionType
 */

/**
 * @typedef {'Advertising'|'Analytics'|'Social Network'|'Content Delivery'|'Customer Interaction'|'Audio/Video Player'|'Embedded Content'|'Action Pixels'|'Online Payment'|'Federated Login'|'SSO'|'CDN'|'Hosting'|'Unknown'} ExtractionCategory
 */

/**
 * @typedef {Object} ValueEstimate
 * @property {number} cents - Estimated economic value in USD cents
 * @property {number} confidence - 0..1
 * @property {string} model - Which valuation model produced this
 * @property {string[]} reasoning - Human-readable factors
 */

/**
 * Fingerprinting techniques we detect. Names match the academic literature
 * so we can cite sources in the dashboard.
 *
 * @typedef {'canvas'|'webgl'|'audio-context'|'font-enumeration'|'hardware-concurrency'|'screen-properties'|'timezone'|'language-list'|'plugin-enumeration'|'webrtc-ip'|'battery-api'|'media-devices'} FingerprintTechnique
 */

/**
 * @typedef {Object} DefenseEvent
 * @property {string} id - UUID
 * @property {number} timestamp - Unix ms
 * @property {DefenseType} type
 * @property {'manual'|'scheduled'} trigger
 * @property {number} durationMs
 *
 * Cookie-rotation specific:
 * @property {number} [cookiesCleared]
 * @property {number} [errors]
 * @property {Array<{owner: string, count: number}>} [owners]
 * @property {string[]} [domains]
 *
 * Decoy-visit specific:
 * @property {string} [url] - Decoy URL visited
 * @property {boolean} [success] - Did the tab open and close cleanly
 * @property {string} [error] - If success is false
 */

/**
 * @typedef {'cookie-rotation'|'decoy-visit'} DefenseType
 */

// v2: added 'defenses' object store (DefenseEvent records).
// Existing 'events' store schema unchanged.
export const SCHEMA_VERSION = 2;

/**
 * Generate an ExtractionEvent. Validates required fields in dev.
 */
export function makeEvent({
  timestamp = Date.now(),
  sourceUrl,
  sourceOrigin,
  extractor,
  extractorOwner = 'Unknown',
  type,
  category = 'Unknown',
  details = {}
}) {
  if (!sourceOrigin || !extractor || !type) {
    throw new Error('ExtractionEvent missing required fields');
  }
  return {
    id: crypto.randomUUID(),
    timestamp,
    sourceUrl: sourceUrl ? stripUrl(sourceUrl) : sourceOrigin,
    sourceOrigin,
    extractor,
    extractorOwner,
    type,
    category,
    details
  };
}

/**
 * Strip query strings and fragments from URLs before storage.
 * We never want to record what someone searched, only that they were on a domain.
 */
export function stripUrl(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}

/**
 * Extract eTLD+1 from a hostname. Naive version — we'll swap in a real
 * public-suffix-list lookup later. Good enough for prototype.
 */
export function etldPlus1(hostname) {
  if (!hostname) return '';
  const parts = hostname.split('.');
  if (parts.length <= 2) return hostname;
  // Handle .co.uk, .com.au etc. crudely; replace with PSL when productionizing.
  const twoPartTlds = new Set(['co.uk', 'com.au', 'co.jp', 'co.nz', 'com.br']);
  const lastTwo = parts.slice(-2).join('.');
  if (twoPartTlds.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}
