/**
 * User settings — persisted to chrome.storage.local.
 *
 * One key (`ledger:settings`) holds the whole tree so reads are atomic and
 * we don't have to manage a flat key namespace. Defaults are merged in on
 * read, so adding new fields in future versions doesn't require migration.
 */

const SETTINGS_KEY = 'ledger:settings';

export const DEFAULT_SETTINGS = {
  defenses: {
    cookieRotation: {
      enabled: false,
      intervalHours: 24,
      lastRunMs: null
    },
    decoyBrowsing: {
      enabled: false,
      intervalMinutes: 60,  // medium default — about 24 visits/day
      lastRunMs: null
    }
  }
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeDeep(DEFAULT_SETTINGS, stored[SETTINGS_KEY] || {});
}

export async function setSettings(settings) {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  return settings;
}

/**
 * Apply a mutating function to the current settings and persist.
 * Returns the new settings.
 */
export async function updateSettings(updater) {
  const next = updater(await getSettings());
  return setSettings(next);
}

function mergeDeep(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = mergeDeep(a[k] || {}, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
