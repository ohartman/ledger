import { formatCents } from '../shared/valuation.js';

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

async function refresh() {
  const tab = await getActiveTab();
  if (!tab) return;

  const summary = await chrome.runtime.sendMessage({
    type: 'ledger:get-tab-summary',
    tabId: tab.id
  });

  const originEl = document.getElementById('origin');
  const valueEl = document.getElementById('value');
  const eventCountEl = document.getElementById('event-count');
  const trackerCountEl = document.getElementById('tracker-count');

  if (!summary) {
    originEl.textContent = 'no data yet';
    valueEl.textContent = '—';
    eventCountEl.textContent = '0';
    trackerCountEl.textContent = '0';
    return;
  }

  try {
    originEl.textContent = new URL(summary.origin).hostname;
  } catch {
    originEl.textContent = summary.origin;
  }

  valueEl.textContent = formatCents(summary.valueCents);
  eventCountEl.textContent = summary.eventCount.toLocaleString();
  // tracker count = unique known trackers; we can wire that through the
  // service worker later. For v1 we just show event count twice with
  // different framing once we have it.
  trackerCountEl.textContent = '—';
}

document.getElementById('open-dashboard').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

refresh();
setInterval(refresh, 1000);
