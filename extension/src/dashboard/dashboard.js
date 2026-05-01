import { countEvents, getEventsInRange, clearAll, getDefensesInRange } from '../shared/storage.js';
import { totalValue, formatCents, valuateEvent } from '../shared/valuation.js';
import { loadTrackerDb } from '../shared/trackers.js';
import { inferProfile, groupByCategory } from '../shared/profile.js';
import { getSettings } from '../shared/settings.js';

const RANGES = {
  '24h': () => Date.now() - 24 * 3600 * 1000,
  '7d':  () => Date.now() - 7 * 24 * 3600 * 1000,
  '30d': () => Date.now() - 30 * 24 * 3600 * 1000,
  'all': () => 0
};

let currentRange = '24h';

const CATEGORY_LABELS = {
  lifestage: 'Life stage',
  intent:    'Purchase intent',
  interest:  'Interests',
  health:    'Health-adjacent (sensitive)',
  political: 'Political (sensitive)'
};

// =====================================================================
// Hero & overview
// =====================================================================
async function renderHero() {
  const total = await countEvents();
  const events = await getEventsInRange(0, Date.now(), 200000);
  const value = totalValue(events);
  const owners = new Set(events.map(e => e.extractorOwner).filter(o => o && o !== 'Unknown'));

  document.getElementById('total-value').textContent = formatCents(value);
  document.getElementById('total-events').textContent = total.toLocaleString();
  document.getElementById('unique-trackers').textContent = owners.size.toLocaleString();
}

// =====================================================================
// Time-series chart (plain SVG, no dependencies)
// =====================================================================

/**
 * Bucket events by time. Returns [{bucketStart, valueCents, eventCount}, ...]
 * Number of buckets is fixed; bucket size derives from the range.
 */
function bucketEvents(events, startMs, endMs, bucketCount = 40) {
  const span = Math.max(1, endMs - startMs);
  const bucketSize = span / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
    bucketStart: startMs + i * bucketSize,
    bucketEnd: startMs + (i + 1) * bucketSize,
    valueCents: 0,
    eventCount: 0
  }));
  for (const ev of events) {
    if (ev.timestamp < startMs || ev.timestamp >= endMs) continue;
    const idx = Math.min(bucketCount - 1, Math.floor((ev.timestamp - startMs) / bucketSize));
    buckets[idx].valueCents += ev.value?.cents ?? valuateEvent(ev).cents;
    buckets[idx].eventCount++;
  }
  return buckets;
}

function fmtTimeShort(ms, range) {
  const d = new Date(ms);
  if (range === '24h') return d.toLocaleTimeString([], { hour: 'numeric', hour12: true });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

async function renderChart() {
  const startMs = RANGES[currentRange]();
  const endMs = Date.now();
  const events = await getEventsInRange(startMs, endMs, 200000);
  const buckets = bucketEvents(events, startMs || (events[events.length - 1]?.timestamp ?? endMs - 3600 * 1000), endMs);

  const svg = document.getElementById('value-chart');
  svg.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';

  const W = 800, H = 220;
  const padL = 36, padR = 8, padT = 8, padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const maxV = Math.max(0.01, ...buckets.map(b => b.valueCents));
  const barGap = 2;
  const barW = (innerW - barGap * (buckets.length - 1)) / buckets.length;

  // Y axis line
  const axis = document.createElementNS(ns, 'line');
  axis.setAttribute('class', 'chart-axis-line');
  axis.setAttribute('x1', padL); axis.setAttribute('x2', padL);
  axis.setAttribute('y1', padT); axis.setAttribute('y2', padT + innerH);
  svg.appendChild(axis);

  const xAxis = document.createElementNS(ns, 'line');
  xAxis.setAttribute('class', 'chart-axis-line');
  xAxis.setAttribute('x1', padL); xAxis.setAttribute('x2', padL + innerW);
  xAxis.setAttribute('y1', padT + innerH); xAxis.setAttribute('y2', padT + innerH);
  svg.appendChild(xAxis);

  // Y axis labels (max and midpoint)
  for (const frac of [1, 0.5]) {
    const y = padT + innerH - frac * innerH;
    const label = document.createElementNS(ns, 'text');
    label.setAttribute('class', 'chart-axis-label');
    label.setAttribute('x', padL - 6);
    label.setAttribute('y', y + 3);
    label.setAttribute('text-anchor', 'end');
    label.textContent = formatCents(maxV * frac);
    svg.appendChild(label);
  }

  // Bars
  buckets.forEach((b, i) => {
    const h = (b.valueCents / maxV) * innerH;
    const x = padL + i * (barW + barGap);
    const y = padT + innerH - h;
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('class', 'chart-bar');
    rect.setAttribute('x', x);
    rect.setAttribute('y', y);
    rect.setAttribute('width', Math.max(0.5, barW));
    rect.setAttribute('height', Math.max(0, h));
    rect.setAttribute('rx', 1);
    rect.dataset.value = b.valueCents.toFixed(2);
    rect.dataset.events = b.eventCount;
    rect.dataset.start = b.bucketStart;
    rect.dataset.end = b.bucketEnd;
    rect.addEventListener('mouseenter', onBarHover);
    rect.addEventListener('mouseleave', onBarLeave);
    svg.appendChild(rect);
  });

  // X axis labels (start, mid, end)
  for (const frac of [0, 0.5, 1]) {
    const idx = Math.min(buckets.length - 1, Math.round(frac * (buckets.length - 1)));
    const x = padL + idx * (barW + barGap) + barW / 2;
    const label = document.createElementNS(ns, 'text');
    label.setAttribute('class', 'chart-axis-label');
    label.setAttribute('x', x);
    label.setAttribute('y', H - 6);
    label.setAttribute('text-anchor', frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle');
    label.textContent = fmtTimeShort(buckets[idx].bucketStart, currentRange);
    svg.appendChild(label);
  }
}

function onBarHover(e) {
  const r = e.target;
  const tooltip = document.getElementById('tooltip');
  const start = new Date(+r.dataset.start);
  const end = new Date(+r.dataset.end);
  const fmt = currentRange === '24h'
    ? (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })
    : (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', hour12: true });
  tooltip.innerHTML = `
    <div><strong>${formatCents(+r.dataset.value)}</strong></div>
    <div>${(+r.dataset.events).toLocaleString()} events</div>
    <div style="color: var(--muted); margin-top: 2px;">${fmt(start)} – ${fmt(end)}</div>
  `;
  tooltip.hidden = false;
  positionTooltip(e);
  r.addEventListener('mousemove', positionTooltip);
}

function onBarLeave(e) {
  document.getElementById('tooltip').hidden = true;
  e.target.removeEventListener('mousemove', positionTooltip);
}

function positionTooltip(e) {
  const tt = document.getElementById('tooltip');
  tt.style.left = (e.clientX + 12) + 'px';
  tt.style.top = (e.clientY + 12) + 'px';
}

// =====================================================================
// Inferred profile
// =====================================================================
async function renderProfile() {
  const events = await getEventsInRange(0, Date.now(), 200000);
  const profile = inferProfile(events);
  const container = document.getElementById('profile-content');
  container.innerHTML = '';

  if (!profile.signals.length) {
    container.innerHTML = `<div class="profile-empty">
      Not enough browsing data yet to infer a profile. Browse normally for a while and come back.
    </div>`;
    return;
  }

  const groups = groupByCategory(profile);
  for (const [cat, signals] of groups) {
    const groupEl = document.createElement('div');
    groupEl.className = 'profile-group';
    groupEl.innerHTML = `<div class="profile-group-label">${CATEGORY_LABELS[cat] || cat}</div>`;

    const list = document.createElement('div');
    list.className = 'profile-signals';
    for (const sig of signals) {
      const el = document.createElement('div');
      el.className = 'signal' + (sig.sensitive ? ' sensitive' : '');
      el.title = `Matched on: ${sig.matchedSites.join(', ')}`;
      el.innerHTML = `
        <div>
          <div class="signal-label">${escapeHtml(sig.label)}</div>
          <span class="signal-sites">${escapeHtml(sig.matchedSites.slice(0, 3).join(' · '))}${sig.matchedSites.length > 3 ? ' …' : ''}</span>
        </div>
        <div class="signal-conf">${Math.round(sig.confidence * 100)}%</div>
      `;
      list.appendChild(el);
    }
    groupEl.appendChild(list);
    container.appendChild(groupEl);
  }

  const note = document.createElement('div');
  note.className = 'profile-disclaimer';
  note.innerHTML = `
    These inferences are produced by pattern-matching site domains against a curated taxonomy of
    advertiser segments (modeled on the IAB Audience Taxonomy and publicly documented data broker
    categories). They show what's <em>derivable</em> from your browsing — not what any specific
    company has on record. Sensitive categories (health, political) are flagged but otherwise treated
    the same as any other inference.
  `;
  container.appendChild(note);
}

// =====================================================================
// Top extractors table
//
// One pass over events groups them by owner, summing value and collecting
// the events themselves so each row can reveal the underlying events
// and per-event valuation reasoning on click.
// =====================================================================
const EVENTS_PER_OWNER_LIMIT = 50;

async function renderOwnerTable() {
  const events = await getEventsInRange(0, Date.now(), 200000);

  const byOwner = new Map();
  for (const ev of events) {
    const key = ev.extractorOwner || 'Unknown';
    let bucket = byOwner.get(key);
    if (!bucket) {
      bucket = { owner: key, events: [], sites: new Set(), categories: new Set(), totalCents: 0 };
      byOwner.set(key, bucket);
    }
    const value = ev.value ?? valuateEvent(ev);
    bucket.events.push({ event: ev, value });
    bucket.sites.add(ev.sourceOrigin);
    bucket.categories.add(ev.category);
    bucket.totalCents += value.cents;
  }

  const rows = [...byOwner.values()]
    .sort((a, b) => b.events.length - a.events.length)
    .slice(0, 25);

  const tbody = document.querySelector('#owner-table tbody');
  tbody.innerHTML = '';

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color: var(--muted); text-align: center; padding: 32px;">
      No data yet. Browse the web with Ledger installed and come back.
    </td></tr>`;
    return;
  }

  for (const r of rows) {
    const ownerTr = document.createElement('tr');
    ownerTr.className = 'owner-row';
    ownerTr.innerHTML = `
      <td><span class="row-chevron">▸</span><strong>${escapeHtml(r.owner)}</strong></td>
      <td class="num">${r.events.length.toLocaleString()}</td>
      <td class="num">${r.sites.size}</td>
      <td>${[...r.categories].map(c => `<span class="cat-pill">${escapeHtml(c)}</span>`).join('')}</td>
      <td class="num">${formatCents(r.totalCents)}</td>
    `;

    const expansionTr = document.createElement('tr');
    expansionTr.className = 'expansion-row';
    expansionTr.hidden = true;
    const expansionTd = document.createElement('td');
    expansionTd.colSpan = 5;
    expansionTd.appendChild(renderEventList(r.events));
    expansionTr.appendChild(expansionTd);

    ownerTr.addEventListener('click', () => {
      const willOpen = expansionTr.hidden;
      expansionTr.hidden = !willOpen;
      ownerTr.classList.toggle('expanded', willOpen);
    });

    tbody.appendChild(ownerTr);
    tbody.appendChild(expansionTr);
  }
}

function renderEventList(valued) {
  const sorted = [...valued].sort((a, b) => b.value.cents - a.value.cents);
  const shown = sorted.slice(0, EVENTS_PER_OWNER_LIMIT);

  const wrap = document.createElement('div');
  wrap.className = 'event-list';

  if (sorted.length > EVENTS_PER_OWNER_LIMIT) {
    const note = document.createElement('div');
    note.className = 'event-list-note';
    note.textContent = `Showing top ${EVENTS_PER_OWNER_LIMIT} by value of ${sorted.length.toLocaleString()} events.`;
    wrap.appendChild(note);
  }

  for (const { event, value } of shown) {
    wrap.appendChild(renderEventItem(event, value));
  }
  return wrap;
}

function renderEventItem(event, value) {
  const item = document.createElement('div');
  item.className = 'event-item';

  const time = new Date(event.timestamp).toLocaleString([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true
  });
  const source = stripProtocol(event.sourceUrl || event.sourceOrigin || '');

  const summary = document.createElement('div');
  summary.className = 'event-summary';
  summary.innerHTML = `
    <span class="event-chevron">▸</span>
    <span class="event-time">${escapeHtml(time)}</span>
    <span class="event-source" title="${escapeHtml(source)}">${escapeHtml(source)}</span>
    <span class="event-type">${escapeHtml(event.type)}</span>
    <span class="event-category">${escapeHtml(event.category)}</span>
    <span class="event-cents">${formatCents(value.cents)}</span>
  `;

  const detail = document.createElement('div');
  detail.className = 'event-detail';
  detail.hidden = true;
  const reasoning = Array.isArray(value.reasoning) ? value.reasoning : [];
  detail.innerHTML = `
    <ol class="reasoning">
      ${reasoning.map(r => `<li>${escapeHtml(r)}</li>`).join('')}
      <li class="reasoning-total">= ${formatCents(value.cents)}</li>
    </ol>
    <div class="event-detail-meta">
      <span>Confidence ${Math.round((value.confidence ?? 0) * 100)}%</span>
      <span>Model: ${escapeHtml(value.model || 'unknown')}</span>
      <span>Extractor: <code>${escapeHtml(event.extractor || '')}</code></span>
    </div>
  `;

  summary.addEventListener('click', (e) => {
    e.stopPropagation();
    detail.hidden = !detail.hidden;
    item.classList.toggle('open', !detail.hidden);
  });

  item.appendChild(summary);
  item.appendChild(detail);
  return item;
}

function stripProtocol(url) {
  return String(url).replace(/^https?:\/\//, '');
}

// =====================================================================
// CSV export
// =====================================================================
const CSV_HEADERS = [
  'timestamp_iso', 'timestamp_ms',
  'source_origin', 'source_url',
  'extractor', 'extractor_owner',
  'type', 'category',
  'cents', 'confidence', 'model', 'reasoning'
];

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function eventsToCsv(events) {
  const lines = [CSV_HEADERS.join(',')];
  for (const ev of events) {
    const v = ev.value ?? valuateEvent(ev);
    const reasoning = Array.isArray(v.reasoning) ? v.reasoning.join('; ') : '';
    lines.push([
      new Date(ev.timestamp).toISOString(),
      ev.timestamp,
      ev.sourceOrigin,
      ev.sourceUrl,
      ev.extractor,
      ev.extractorOwner,
      ev.type,
      ev.category,
      v.cents.toFixed(4),
      (v.confidence ?? 0).toFixed(2),
      v.model,
      reasoning
    ].map(csvEscape).join(','));
  }
  return lines.join('\r\n');
}

async function exportCsv() {
  const btn = document.getElementById('export-csv');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  try {
    const events = await getEventsInRange(0, Date.now(), Number.MAX_SAFE_INTEGER);
    const csv = eventsToCsv(events);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledger-export-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// =====================================================================
// Wire up
// =====================================================================
document.querySelectorAll('.time-range button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.time-range button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentRange = btn.dataset.range;
    renderChart();
  });
});

function syncActiveNav() {
  const hash = location.hash || '#overview';
  document.querySelectorAll('.topbar nav a').forEach(a => {
    a.classList.toggle('active', a.getAttribute('href') === hash);
  });
}

window.addEventListener('hashchange', syncActiveNav);
syncActiveNav();

document.getElementById('clear-data').addEventListener('click', async () => {
  if (!confirm('Permanently delete all recorded events? This cannot be undone.')) return;
  await clearAll();
  await renderAll();
});

document.getElementById('export-csv').addEventListener('click', exportCsv);

// =====================================================================
// Defenses panel
// =====================================================================
const ROTATION_INTERVAL_LABEL = { 6: 'every 6 hours', 24: 'daily', 168: 'weekly' };
const DECOY_INTERVAL_LABEL = { 240: 'about 6/day', 60: 'about 24/day', 30: 'about 48/day' };

async function renderDefenses() {
  const settings = await getSettings();
  const history = await getDefensesInRange(0, Date.now(), 100);
  const rotations = history.filter(d => d.type === 'cookie-rotation');
  const decoys = history.filter(d => d.type === 'decoy-visit');

  renderRotationStatus(settings.defenses.cookieRotation, rotations);
  renderDecoyStatus(settings.defenses.decoyBrowsing, decoys);
}

function renderRotationStatus(r, rotations) {
  document.getElementById('rotation-enabled').checked = r.enabled;
  document.getElementById('rotation-interval').value = String(r.intervalHours);

  const lifetime = rotations.reduce((sum, d) => sum + (d.cookiesCleared || 0), 0);
  const status = document.getElementById('rotation-status');
  const last = rotations[0];

  if (!last) {
    status.innerHTML = r.enabled
      ? `Enabled. Will run ${ROTATION_INTERVAL_LABEL[r.intervalHours] || 'on schedule'} — no rotations yet.`
      : `Disabled. Toggle on to start rotating tracker cookies on a schedule.`;
  } else {
    const when = formatTime(last.timestamp);
    status.innerHTML = `
      <strong>${lifetime.toLocaleString()}</strong> tracker cookies cleared in
      ${rotations.length} rotation${rotations.length === 1 ? '' : 's'}.
      Last run ${when} (${escapeHtml(last.trigger)}, cleared ${last.cookiesCleared}).
      ${r.enabled ? `Next runs ${ROTATION_INTERVAL_LABEL[r.intervalHours] || 'on schedule'}.` : 'Schedule paused.'}
    `;
  }

  const histEl = document.getElementById('rotation-history');
  histEl.innerHTML = '';
  if (!rotations.length) return;

  const heading = document.createElement('div');
  heading.className = 'defense-history-heading';
  heading.textContent = 'Recent rotations';
  histEl.appendChild(heading);

  for (const d of rotations.slice(0, 10)) {
    const owners = (d.owners || []).slice(0, 4)
      .map(o => `${escapeHtml(o.owner)} (${o.count})`)
      .join(' · ');
    const moreOwners = (d.owners?.length || 0) > 4 ? ` +${d.owners.length - 4}` : '';
    const row = document.createElement('div');
    row.className = 'defense-history-row';
    row.innerHTML = `
      <span class="defense-time">${escapeHtml(formatTime(d.timestamp))}</span>
      <span class="defense-trigger ${d.trigger}">${escapeHtml(d.trigger)}</span>
      <span class="defense-count">${(d.cookiesCleared || 0).toLocaleString()} cleared</span>
      <span class="defense-owners">${owners}${escapeHtml(moreOwners)}</span>
    `;
    histEl.appendChild(row);
  }
}

function renderDecoyStatus(d, decoys) {
  document.getElementById('decoy-enabled').checked = d.enabled;
  document.getElementById('decoy-interval').value = String(d.intervalMinutes);

  const successCount = decoys.filter(e => e.success).length;
  const status = document.getElementById('decoy-status');
  const last = decoys[0];

  if (!last) {
    status.innerHTML = d.enabled
      ? `Enabled. Will visit a decoy ${DECOY_INTERVAL_LABEL[d.intervalMinutes] || 'on schedule'} — no decoys sent yet.`
      : `Disabled. Toggle on to start visiting decoy pages in the background.`;
  } else {
    status.innerHTML = `
      <strong>${successCount.toLocaleString()}</strong> decoy visit${successCount === 1 ? '' : 's'} completed
      (${decoys.length - successCount} failed).
      Last ${last.success ? 'visit' : 'attempt'} ${formatTime(last.timestamp)} → ${escapeHtml(displayHost(last.url))}.
      ${d.enabled ? `Next runs ${DECOY_INTERVAL_LABEL[d.intervalMinutes] || 'on schedule'}.` : 'Schedule paused.'}
    `;
  }

  const histEl = document.getElementById('decoy-history');
  histEl.innerHTML = '';
  if (!decoys.length) return;

  const heading = document.createElement('div');
  heading.className = 'defense-history-heading';
  heading.textContent = 'Recent decoy visits';
  histEl.appendChild(heading);

  for (const e of decoys.slice(0, 10)) {
    const row = document.createElement('div');
    row.className = 'defense-history-row defense-history-row-decoy';
    const status = e.success
      ? '<span class="defense-count">visited</span>'
      : `<span class="defense-count defense-fail">failed${e.error ? ` — ${escapeHtml(truncate(e.error, 40))}` : ''}</span>`;
    row.innerHTML = `
      <span class="defense-time">${escapeHtml(formatTime(e.timestamp))}</span>
      <span class="defense-trigger ${e.trigger}">${escapeHtml(e.trigger)}</span>
      ${status}
      <span class="defense-owners">${escapeHtml(displayHost(e.url))}</span>
    `;
    histEl.appendChild(row);
  }
}

function formatTime(ms) {
  return new Date(ms).toLocaleString([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true
  });
}

function displayHost(url) {
  if (!url) return '';
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url; }
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function sendRotationUpdate(changes) {
  return chrome.runtime.sendMessage({ type: 'ledger:rotation-update', changes });
}

function sendDecoyUpdate(changes) {
  return chrome.runtime.sendMessage({ type: 'ledger:decoy-update', changes });
}

document.getElementById('rotation-enabled').addEventListener('change', async (e) => {
  await sendRotationUpdate({ enabled: e.target.checked });
  await renderDefenses();
});

document.getElementById('rotation-interval').addEventListener('change', async (e) => {
  await sendRotationUpdate({ intervalHours: Number(e.target.value) });
  await renderDefenses();
});

document.getElementById('rotation-run-now').addEventListener('click', async () => {
  const btn = document.getElementById('rotation-run-now');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Rotating…';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'ledger:rotation-run-now' });
    if (!res?.ok) throw new Error(res?.error || 'unknown error');
  } catch (err) {
    console.error('[Ledger] rotation failed:', err);
    alert('Rotation failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
    await renderDefenses();
  }
});

document.getElementById('decoy-enabled').addEventListener('change', async (e) => {
  await sendDecoyUpdate({ enabled: e.target.checked });
  await renderDefenses();
});

document.getElementById('decoy-interval').addEventListener('change', async (e) => {
  await sendDecoyUpdate({ intervalMinutes: Number(e.target.value) });
  await renderDefenses();
});

document.getElementById('decoy-run-now').addEventListener('click', async () => {
  const btn = document.getElementById('decoy-run-now');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Sending decoy…';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'ledger:decoy-run-now' });
    if (!res?.ok) throw new Error(res?.error || 'unknown error');
  } catch (err) {
    console.error('[Ledger] decoy failed:', err);
    alert('Decoy failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
    await renderDefenses();
  }
});

async function renderAll() {
  await Promise.all([
    renderHero(),
    renderChart(),
    renderProfile(),
    renderOwnerTable(),
    renderDefenses()
  ]);
}

(async () => {
  await loadTrackerDb();
  await renderAll();
})();
