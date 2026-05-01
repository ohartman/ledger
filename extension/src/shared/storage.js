/**
 * IndexedDB storage for extraction events.
 *
 * Why IndexedDB and not chrome.storage.local?
 * - chrome.storage.local has a 10MB quota by default and gets slow at scale.
 * - We expect tens of thousands of events. Heavy users might hit hundreds of thousands.
 * - IndexedDB gives us indexes for time-range and origin queries, which is what
 *   the dashboard needs.
 *
 * Schema:
 *   events: { id (key), timestamp, sourceOrigin, extractor, extractorOwner, type, category, ... }
 *     indexes: by-timestamp, by-sourceOrigin, by-extractor, by-extractorOwner
 */

import { SCHEMA_VERSION } from './model.js';

const DB_NAME = 'ledger';
const STORE_EVENTS = 'events';
const STORE_DEFENSES = 'defenses';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, SCHEMA_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_EVENTS)) {
        const store = db.createObjectStore(STORE_EVENTS, { keyPath: 'id' });
        store.createIndex('by-timestamp', 'timestamp');
        store.createIndex('by-sourceOrigin', 'sourceOrigin');
        store.createIndex('by-extractor', 'extractor');
        store.createIndex('by-extractorOwner', 'extractorOwner');
      }
      if (!db.objectStoreNames.contains(STORE_DEFENSES)) {
        const store = db.createObjectStore(STORE_DEFENSES, { keyPath: 'id' });
        store.createIndex('by-timestamp', 'timestamp');
        store.createIndex('by-type', 'type');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/**
 * Append events. Batched insert for performance — webRequest can fire dozens
 * per pageload and we don't want a transaction per event.
 */
export async function appendEvents(events) {
  if (!events.length) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EVENTS, 'readwrite');
    const store = tx.objectStore(STORE_EVENTS);
    for (const ev of events) store.add(ev);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Query events in a time range. Returns most recent first.
 * Used by the dashboard for time-series views.
 */
export async function getEventsInRange(startMs, endMs, limit = 10000) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EVENTS, 'readonly');
    const idx = tx.objectStore(STORE_EVENTS).index('by-timestamp');
    const range = IDBKeyRange.bound(startMs, endMs);
    const out = [];
    const req = idx.openCursor(range, 'prev');
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor || out.length >= limit) return resolve(out);
      out.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Aggregate by extractor owner. Used by the "who's tracking you" view.
 * Done in JS for now; if it gets slow we'll move to maintained counters.
 */
export async function aggregateByOwner(startMs = 0, endMs = Date.now()) {
  const events = await getEventsInRange(startMs, endMs);
  const byOwner = new Map();
  for (const ev of events) {
    const key = ev.extractorOwner || 'Unknown';
    const cur = byOwner.get(key) || { owner: key, count: 0, sites: new Set(), categories: new Set() };
    cur.count++;
    cur.sites.add(ev.sourceOrigin);
    cur.categories.add(ev.category);
    byOwner.set(key, cur);
  }
  return [...byOwner.values()]
    .map(o => ({ ...o, sites: [...o.sites], categories: [...o.categories] }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Wipe everything. The user can do this from the dashboard.
 * No "are you sure" here — that's a UI concern.
 */
export async function clearAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_EVENTS, STORE_DEFENSES], 'readwrite');
    tx.objectStore(STORE_EVENTS).clear();
    tx.objectStore(STORE_DEFENSES).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Estimate of total stored events. Useful for the "your data footprint"
 * meta-view in the dashboard.
 */
export async function countEvents() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EVENTS, 'readonly');
    const req = tx.objectStore(STORE_EVENTS).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// =====================================================================
// Defense events (separate store — these are actions WE took, not actions
// taken against the user; mixing them with extraction events would muddle
// every aggregation in the dashboard).
// =====================================================================

export async function appendDefense(defenseEvent) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DEFENSES, 'readwrite');
    tx.objectStore(STORE_DEFENSES).add(defenseEvent);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getDefensesInRange(startMs = 0, endMs = Date.now(), limit = 1000) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DEFENSES, 'readonly');
    const idx = tx.objectStore(STORE_DEFENSES).index('by-timestamp');
    const range = IDBKeyRange.bound(startMs, endMs);
    const out = [];
    const req = idx.openCursor(range, 'prev');
    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor || out.length >= limit) return resolve(out);
      out.push(cursor.value);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function countDefenses() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DEFENSES, 'readonly');
    const req = tx.objectStore(STORE_DEFENSES).count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
