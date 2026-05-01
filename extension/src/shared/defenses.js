/**
 * Defense logic — pure functions for picking which cookies to clear and
 * shaping the resulting DefenseEvent record.
 *
 * The actual chrome.cookies / chrome.alarms calls live in the service worker;
 * this module is import-safe everywhere (no side effects, no chrome.* refs).
 *
 * ===========================================================================
 * SAFETY MODEL
 * ===========================================================================
 *
 * Cookie rotation is destructive of user state, so the selection is a strict
 * allowlist: only cookies on domains classified by Tracker Radar as one of
 * CLEARABLE_CATEGORIES. Anything else — login providers, payment processors,
 * unclassified domains, even CDNs — is left alone.
 *
 * The expected outcomes:
 *   - cleared: the persistent IDs ad/analytics/social trackers attach to you
 *   - preserved: every cookie that could log you out, break a payment flow,
 *     drop you from a session, or reset settings on a site you actually use
 *
 * If you're tempted to add more categories: don't. The credibility of this
 * feature is "it never breaks your logins." A single regression there is
 * worse than a dozen extra cleared cookies.
 */

import { classifyDomain } from './trackers.js';
import { DECOY_URLS } from './decoy-urls.js';

export const CLEARABLE_CATEGORIES = new Set([
  'Advertising',
  'Action Pixels',
  'Analytics',
  'Social Network'
]);

/**
 * Filter a list of cookies down to the ones safe to rotate.
 *
 * @param {chrome.cookies.Cookie[]} cookies
 * @returns {Array<{cookie: chrome.cookies.Cookie, owner: string, category: string}>}
 */
export function selectClearableCookies(cookies) {
  const selected = [];
  for (const cookie of cookies) {
    const host = (cookie.domain || '').replace(/^\./, '');
    if (!host) continue;
    const cls = classifyDomain(host);
    if (!cls.isTracker) continue;
    if (!CLEARABLE_CATEGORIES.has(cls.category)) continue;
    selected.push({ cookie, owner: cls.owner, category: cls.category });
  }
  return selected;
}

/**
 * Build the URL chrome.cookies.remove needs. Must match the cookie's scope:
 * scheme follows the secure flag, host strips the leading dot some cookies
 * have (the dot is a domain-cookie marker, not part of the host).
 */
export function cookieUrl(cookie) {
  const protocol = cookie.secure ? 'https' : 'http';
  const host = (cookie.domain || '').replace(/^\./, '');
  return `${protocol}://${host}${cookie.path || '/'}`;
}

/**
 * Construct the DefenseEvent that records a rotation run.
 *
 * @param {Object} args
 * @param {'manual'|'scheduled'} args.trigger
 * @param {Array<{cookie, owner, category}>} args.cleared
 * @param {number} args.errors
 * @param {number} args.durationMs
 * @returns {DefenseEvent}
 */
export function makeRotationEvent({ trigger, cleared, errors, durationMs }) {
  const ownerCounts = new Map();
  const domainSet = new Set();
  for (const item of cleared) {
    ownerCounts.set(item.owner, (ownerCounts.get(item.owner) || 0) + 1);
    domainSet.add((item.cookie.domain || '').replace(/^\./, ''));
  }
  return {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    type: 'cookie-rotation',
    trigger,
    cookiesCleared: cleared.length,
    errors,
    durationMs,
    owners: [...ownerCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([owner, count]) => ({ owner, count })),
    domains: [...domainSet]
  };
}

/**
 * Pick a random decoy URL from the bundled list.
 *
 * Random selection is intentionally simple for v1. A v2 could pick URLs
 * whose categories the user is *underrepresented* in (per profile.js), to
 * deliberately contradict whatever the broker's already inferred. That's
 * a follow-up.
 */
export function pickDecoyUrl() {
  return DECOY_URLS[Math.floor(Math.random() * DECOY_URLS.length)];
}

/**
 * Construct the DefenseEvent that records a decoy visit.
 *
 * @param {Object} args
 * @param {'manual'|'scheduled'} args.trigger
 * @param {string} args.url
 * @param {boolean} args.success
 * @param {number} args.durationMs
 * @param {string} [args.error]
 * @returns {DefenseEvent}
 */
export function makeDecoyEvent({ trigger, url, success, durationMs, error }) {
  return {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    type: 'decoy-visit',
    trigger,
    durationMs,
    url,
    success,
    ...(error ? { error } : {})
  };
}
