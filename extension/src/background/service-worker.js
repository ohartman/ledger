/**
 * Service worker: the observation layer.
 *
 * Responsibilities:
 *   1. Watch outgoing requests via webRequest, classify, record
 *   2. Receive fingerprinting reports from content scripts
 *   3. Buffer events and flush in batches to IndexedDB
 *   4. Respond to popup/dashboard queries about the current tab
 *
 * Performance: webRequest can fire dozens of times per pageload. We do NOT
 * write to IndexedDB on every event — we buffer in memory and flush on a
 * timer or when the buffer hits a threshold. This keeps browsing snappy.
 */

import { makeEvent, etldPlus1 } from '../shared/model.js';
import { appendEvents, appendDefense } from '../shared/storage.js';
import { classifyDomain, isThirdParty, loadTrackerDb } from '../shared/trackers.js';
import { valuateEvent } from '../shared/valuation.js';
import { selectClearableCookies, cookieUrl, makeRotationEvent, pickDecoyUrl, makeDecoyEvent } from '../shared/defenses.js';
import { getSettings, updateSettings } from '../shared/settings.js';

// Kick off DB load immediately at SW startup. Classification calls before this
// resolves will fall through to the hand-curated fallback, which is fine.
loadTrackerDb();

const FLUSH_INTERVAL_MS = 2000;
const FLUSH_BUFFER_SIZE = 100;

/** @type {ExtractionEvent[]} */
let buffer = [];

/** Per-tab state — what page is loaded, running counters for the popup. */
const tabState = new Map(); // tabId -> { url, origin, eventCount, valueCents }

/**
 * Tabs we opened ourselves for decoy browsing. Events fired by these tabs
 * are intentionally excluded from the extraction logs — they're traffic WE
 * generated, not extraction the user incurred. Including them would inflate
 * every dashboard number with our own noise.
 */
const decoyTabIds = new Set();

function bufferEvent(ev) {
  ev.value = valuateEvent(ev);
  buffer.push(ev);

  // Update per-tab counter for fast popup reads
  // (We don't know which tab from webRequest details alone in all cases —
  // caller passes tabId when known.)

  if (buffer.length >= FLUSH_BUFFER_SIZE) {
    flush();
  }
}

async function flush() {
  if (!buffer.length) return;
  const toWrite = buffer;
  buffer = [];
  try {
    await appendEvents(toWrite);
  } catch (err) {
    console.error('[Ledger] flush failed:', err);
    // Put them back. This is naive — in production we'd cap the buffer.
    buffer.unshift(...toWrite);
  }
}

setInterval(flush, FLUSH_INTERVAL_MS);

/**
 * Track tab navigations so we know the page origin for each request.
 */
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading') {
    const url = changeInfo.url || tab.url;
    if (!url) return;
    try {
      const u = new URL(url);
      tabState.set(tabId, {
        url,
        origin: `${u.protocol}//${u.host}`,
        eventCount: 0,
        valueCents: 0
      });
    } catch { /* about:blank etc */ }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabState.delete(tabId);
});

/**
 * Main observation hook: webRequest.onBeforeRequest.
 *
 * We watch every request, classify the destination, and if it looks like
 * extraction (third-party tracker, fingerprinting endpoint, etc.) we record it.
 */
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return; // requests not tied to a tab
    const tab = tabState.get(details.tabId);
    if (!tab) return;

    let requestHost;
    try {
      requestHost = new URL(details.url).hostname;
    } catch { return; }

    // Skip same-site requests for now (we'll add first-party detection later)
    if (!isThirdParty(tab.origin, requestHost)) return;

    const cls = classifyDomain(requestHost);

    // For the v1 we record all third-party requests, classified or not.
    // Classified ones are interesting; unclassified ones are flagged for review.
    const ev = makeEvent({
      sourceUrl: tab.url,
      sourceOrigin: tab.origin,
      extractor: etldPlus1(requestHost) || requestHost,
      extractorOwner: cls.owner,
      type: 'request',
      category: cls.category,
      details: {
        requestType: details.type,        // 'script', 'image', 'xmlhttprequest', etc.
        method: details.method,
        knownTracker: cls.isTracker
      }
    });

    bufferEvent(ev);

    tab.eventCount++;
    tab.valueCents += ev.value.cents;
  },
  { urls: ['<all_urls>'] }
);

/**
 * Cookie observation. response headers tell us when a third party sets a cookie,
 * which is a stronger "they're identifying you" signal than just a request.
 */
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (decoyTabIds.has(details.tabId)) return;
    const tab = tabState.get(details.tabId);
    if (!tab) return;

    let requestHost;
    try {
      requestHost = new URL(details.url).hostname;
    } catch { return; }

    if (!isThirdParty(tab.origin, requestHost)) return;

    const setCookieHeaders = (details.responseHeaders || [])
      .filter(h => h.name.toLowerCase() === 'set-cookie');

    if (!setCookieHeaders.length) return;

    const cls = classifyDomain(requestHost);
    const ev = makeEvent({
      sourceUrl: tab.url,
      sourceOrigin: tab.origin,
      extractor: etldPlus1(requestHost) || requestHost,
      extractorOwner: cls.owner,
      type: 'cookie',
      category: cls.category,
      details: {
        cookieCount: setCookieHeaders.length,
        knownTracker: cls.isTracker
      }
    });
    bufferEvent(ev);
    tab.eventCount++;
    tab.valueCents += ev.value.cents;
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders', 'extraHeaders']
);

/**
 * Form-harvest detection.
 *
 * When a page POSTs form data to a third-party domain, that's almost always
 * data extraction — analytics beacons with email hashes, ad pixels with form
 * field copies, "send to my CRM" integrations, etc.
 *
 * We use webRequest.onBeforeRequest with the 'requestBody' opt-in to inspect
 * POST bodies. We log ONLY field names (and a redacted value shape — length,
 * looks-like-email, looks-like-phone). We NEVER log values. Even with this
 * tool, the user is the asset we protect; logging field values would make
 * Ledger itself a tracking risk.
 *
 * Detection heuristics for "PII-shaped" field names:
 *   email, e-mail, mail, username, login, phone, tel, mobile, address,
 *   first_name, last_name, fullname, dob, birthday, ssn, zip, postal,
 *   credit, card, cvv (we'd never see CVV in third-party POSTs in practice
 *   but flagging is honest)
 */
const PII_FIELD_PATTERNS = [
  /^(e[-_]?mail|email|mail)$/i,
  /^(user(name)?|login|account)$/i,
  /^(first|last|full)[_-]?name$|^name$/i,
  /^(phone|tel|mobile|cell)$/i,
  /^(address|street|city|state|country|zip|postal)/i,
  /^(dob|birth|birthday)/i,
  /^(ssn|sin|tax[_-]?id)/i,
  /^(card|credit|cvv|cvc|exp(iry)?)/i,
  /^(password|passwd|pwd)$/i  // shouldn't be POSTed cross-origin EVER, big red flag if seen
];

function classifyFieldName(name) {
  if (!name) return null;
  for (const re of PII_FIELD_PATTERNS) {
    if (re.test(name)) return name.toLowerCase();
  }
  return null;
}

function decodeFormBody(requestBody) {
  // requestBody comes in two shapes:
  //   - formData: { fieldName: [value, ...], ... } (parsed by Chrome for application/x-www-form-urlencoded and multipart/form-data)
  //   - raw: [{ bytes: ArrayBuffer }] for everything else (JSON, etc.)
  // We prefer formData when available; otherwise we make a best effort on JSON.
  if (!requestBody) return [];

  if (requestBody.formData) {
    return Object.keys(requestBody.formData);
  }

  if (requestBody.raw && requestBody.raw[0]?.bytes) {
    try {
      const text = new TextDecoder().decode(requestBody.raw[0].bytes);
      // JSON body — extract top-level field names only
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return Object.keys(parsed);
      }
    } catch { /* not JSON, give up — we don't try harder to avoid logging values */ }
  }
  return [];
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (details.method !== 'POST') return;
    const tab = tabState.get(details.tabId);
    if (!tab) return;

    let requestHost;
    try { requestHost = new URL(details.url).hostname; } catch { return; }

    if (!isThirdParty(tab.origin, requestHost)) return;

    const fieldNames = decodeFormBody(details.requestBody);
    if (!fieldNames.length) return;

    const piiFields = fieldNames
      .map(classifyFieldName)
      .filter(Boolean);

    if (!piiFields.length) return;  // no recognizable PII field names; skip

    const cls = classifyDomain(requestHost);
    const ev = makeEvent({
      sourceUrl: tab.url,
      sourceOrigin: tab.origin,
      extractor: etldPlus1(requestHost) || requestHost,
      extractorOwner: cls.owner,
      type: 'form-harvest',
      category: cls.category,
      details: {
        // We log field NAMES that matched PII patterns. Never values.
        piiFieldsDetected: piiFields,
        totalFieldCount: fieldNames.length,
        knownTracker: cls.isTracker
      }
    });
    bufferEvent(ev);
    tab.eventCount++;
    tab.valueCents += ev.value.cents;
  },
  { urls: ['<all_urls>'] },
  ['requestBody']
);

/**
 * Receive fingerprinting reports from content scripts.
 * The content script is injected into MAIN world to monkey-patch APIs;
 * an isolated-world bridge forwards events here.
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'ledger:fingerprint') {
    const tabId = sender.tab?.id;
    if (tabId != null && decoyTabIds.has(tabId)) return;
    const tab = tabId != null ? tabState.get(tabId) : null;
    if (!tab) return;

    // Fingerprinting is attributed to the script's origin, not the page.
    const scriptOrigin = msg.scriptOrigin || tab.origin;
    let scriptHost;
    try { scriptHost = new URL(scriptOrigin).hostname; } catch { scriptHost = ''; }

    const cls = classifyDomain(scriptHost);
    const ev = makeEvent({
      sourceUrl: tab.url,
      sourceOrigin: tab.origin,
      extractor: etldPlus1(scriptHost) || scriptHost || 'first-party',
      extractorOwner: cls.owner,
      type: 'fingerprint',
      category: cls.category,
      details: {
        technique: msg.technique,
        callStack: msg.callStack?.slice(0, 3)  // top frames only, no full stack
      }
    });
    bufferEvent(ev);
    tab.eventCount++;
    tab.valueCents += ev.value.cents;
    return;
  }

  if (msg?.type === 'ledger:get-tab-summary') {
    const t = tabState.get(msg.tabId);
    sendResponse(t ? { eventCount: t.eventCount, valueCents: t.valueCents, origin: t.origin } : null);
    return true;
  }

  if (msg?.type === 'ledger:rotation-run-now') {
    runCookieRotation('manual')
      .then(event => sendResponse({ ok: true, event }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'ledger:rotation-update') {
    updateSettings(s => {
      Object.assign(s.defenses.cookieRotation, msg.changes || {});
      return s;
    })
      .then(() => syncRotationAlarm())
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'ledger:decoy-run-now') {
    runDecoyVisit('manual')
      .then(event => sendResponse({ ok: true, event }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'ledger:decoy-update') {
    updateSettings(s => {
      Object.assign(s.defenses.decoyBrowsing, msg.changes || {});
      return s;
    })
      .then(() => syncDecoyAlarm())
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});

// Flush on suspend so we don't lose buffered events when the worker idles.
chrome.runtime.onSuspend?.addListener(() => { flush(); });

// =====================================================================
// Cookie rotation defense
//
// Runs on a chrome.alarms schedule when enabled, or on demand from the
// dashboard. Selection is delegated to defenses.js (a strict allowlist of
// tracker categories). Every run is recorded as a DefenseEvent so it's
// visible and auditable.
// =====================================================================
const ALARM_ROTATION = 'ledger:cookie-rotation';

async function syncRotationAlarm() {
  const { defenses } = await getSettings();
  const r = defenses.cookieRotation;
  await chrome.alarms.clear(ALARM_ROTATION);
  if (r.enabled) {
    const periodInMinutes = Math.max(15, r.intervalHours * 60);
    chrome.alarms.create(ALARM_ROTATION, { periodInMinutes, delayInMinutes: periodInMinutes });
  }
}

async function runCookieRotation(trigger) {
  const start = Date.now();
  await loadTrackerDb();
  const allCookies = await chrome.cookies.getAll({});
  const selected = selectClearableCookies(allCookies);

  const cleared = [];
  let errors = 0;
  for (const item of selected) {
    try {
      const args = { url: cookieUrl(item.cookie), name: item.cookie.name };
      if (item.cookie.storeId) args.storeId = item.cookie.storeId;
      if (item.cookie.partitionKey) args.partitionKey = item.cookie.partitionKey;
      const result = await chrome.cookies.remove(args);
      if (result) cleared.push(item);
      else errors++;
    } catch {
      errors++;
    }
  }

  const event = makeRotationEvent({ trigger, cleared, errors, durationMs: Date.now() - start });
  await appendDefense(event);
  await updateSettings(s => {
    s.defenses.cookieRotation.lastRunMs = event.timestamp;
    return s;
  });
  return event;
}

// =====================================================================
// Decoy browsing defense
//
// Loads a random page from a curated list in a background tab, gives it
// long enough to fire its tracker scripts, then closes the tab. The visit
// muddies whatever profile ad networks have built on the user — most
// effective when intensity is high and decoy categories are diverse.
//
// We use a background tab (active: false) rather than chrome.offscreen +
// iframe because most major sites set X-Frame-Options or CSP frame-ancestors
// that would silently block the iframe. The brief tab is also more honest:
// the user can see Ledger acting on their behalf.
// =====================================================================
const ALARM_DECOY = 'ledger:decoy-visit';
const DECOY_DWELL_MS = 8000;

async function syncDecoyAlarm() {
  const { defenses } = await getSettings();
  const d = defenses.decoyBrowsing;
  await chrome.alarms.clear(ALARM_DECOY);
  if (d.enabled) {
    const periodInMinutes = Math.max(1, d.intervalMinutes);
    chrome.alarms.create(ALARM_DECOY, { periodInMinutes, delayInMinutes: periodInMinutes });
  }
}

async function runDecoyVisit(trigger) {
  const start = Date.now();
  const url = pickDecoyUrl();
  let tabId = null;
  let success = false;
  let error = null;

  try {
    // Open as about:blank first so we can mark the tab as ours BEFORE the
    // decoy URL starts firing webRequest events. about:blank itself
    // doesn't trigger network requests, so the marking is race-free.
    const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    tabId = tab.id;
    decoyTabIds.add(tabId);
    await chrome.tabs.update(tabId, { url });
    await new Promise(resolve => setTimeout(resolve, DECOY_DWELL_MS));
    await chrome.tabs.remove(tabId);
    success = true;
  } catch (e) {
    error = String(e);
    if (tabId != null) {
      try { await chrome.tabs.remove(tabId); } catch { /* tab already gone */ }
    }
  } finally {
    if (tabId != null) decoyTabIds.delete(tabId);
  }

  const event = makeDecoyEvent({ trigger, url, success, durationMs: Date.now() - start, error });
  await appendDefense(event);
  await updateSettings(s => {
    s.defenses.decoyBrowsing.lastRunMs = event.timestamp;
    return s;
  });
  return event;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_ROTATION) {
    runCookieRotation('scheduled').catch(err => console.error('[Ledger] rotation failed:', err));
  } else if (alarm.name === ALARM_DECOY) {
    runDecoyVisit('scheduled').catch(err => console.error('[Ledger] decoy failed:', err));
  }
});

// Re-sync alarms at startup so toggle state survives SW recycles.
syncRotationAlarm().catch(err => console.error('[Ledger] rotation alarm sync failed:', err));
syncDecoyAlarm().catch(err => console.error('[Ledger] decoy alarm sync failed:', err));
