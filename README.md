# Ledger

> See what every site extracts from you, and what it's worth.

Ledger is a Chrome extension that observes how websites collect data about you and translates that activity into an estimated economic value. Most privacy tools tell you *that* you're being tracked. Ledger tells you *what your data is worth on the market* — and what an ad broker could plausibly infer about you from your browsing.

## What it shows you

- **Per-page extraction value** — open the popup on any site to see how many tracking events fired and the estimated value of the data collected during your visit.
- **Cumulative profile value** — the dashboard aggregates across all your browsing, showing which companies have the largest profiles built on you and how much that data is worth.
- **Time-series chart** — extraction value over the last 24 hours, 7 days, 30 days, or all time, with hover details.
- **Inferred profile** — the spicy one. Pattern-matches your browsing against a curated taxonomy of advertiser segments to show what categories a competent ad broker could plausibly sort you into ("In-market for: car", "Parent of school-age children", "Politically engaged news consumer"). Sensitive categories are flagged.
- **Fingerprinting attempts** — detects canvas, WebGL, audio, font enumeration, hardware probing, timezone reads, media-device enumeration, and WebRTC IP leaks in real time.
- **Form-harvest detection** — when a page POSTs PII-shaped form fields (email, name, phone, address) to a third-party domain, we record it. Field *names* only, never values.
- **Cookie and identifier sets** — distinguishes between casual third-party requests and the moments where a tracker actually attaches an ID to you.

All data stays in your browser. Nothing is ever sent to a server. Wiping is one click.

## How the valuation works

Every extraction event gets a value estimate built from three layers:

1. **Base rate by extraction type** — derived from public ad-market CPMs and academic data-broker pricing research.
2. **Category multiplier** — advertising-network requests are worth more than a CDN ping; conversion pixels are worth more than analytics.
3. **Context multiplier** — extraction on a financial, health, or high-intent commerce site is worth substantially more than extraction on a news site.

`cents = base * categoryMultiplier * contextMultiplier`, with confidence scoring and full reasoning attached to each estimate. Sources and constants are documented in [`extension/src/shared/valuation.js`](extension/src/shared/valuation.js).

## How the inferred profile works

Each signal in the taxonomy (see [`extension/src/shared/profile.js`](extension/src/shared/profile.js)) defines patterns matched against the domains you've visited, a threshold of distinct sites needed before reporting it, and a confidence curve that grows logistically with evidence.

The taxonomy is loosely modeled on the IAB Audience Taxonomy 1.1 and publicly documented data broker segments. We use a small curated set rather than the full ~1500 — the goal is "screenshot-worthy surface" not "comprehensive ad-tech replica."

This is **heuristic and intentionally overstated**. We don't know what brokers actually have on you. But we know what they *could* infer from the same signals.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  MAIN world (page JS)                                       │
│  └─ fingerprint-detector.js — monkey-patches browser APIs   │
└────────────────────────┬────────────────────────────────────┘
                         │ CustomEvent
┌────────────────────────▼────────────────────────────────────┐
│  ISOLATED world (content script)                            │
│  └─ event-bridge.js — forwards to service worker            │
└────────────────────────┬────────────────────────────────────┘
                         │ chrome.runtime.sendMessage
┌────────────────────────▼────────────────────────────────────┐
│  Service worker (background)                                │
│  ├─ webRequest observation: requests, Set-Cookie, POST body │
│  ├─ classifies via Tracker Radar–derived domain database    │
│  ├─ values via valuation model                              │
│  ├─ buffers and batch-writes to IndexedDB                   │
│  └─ exposes per-tab summaries to popup                      │
└────────────────────────┬────────────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────────────┐
│  IndexedDB                                                  │
│  └─ events store, indexed by timestamp / origin / extractor │
└────────────────────────┬────────────────────────────────────┘
                         │
            ┌────────────┴────────────┐
            │                         │
       Popup UI               Dashboard (options page)
   per-tab live counters   ├─ time-series chart (SVG)
                           ├─ inferred profile
                           └─ top extractors table
```

### Why MV3 from the start

Manifest V3 is restrictive — `webRequest` is observation-only without `declarativeNetRequest`, the service worker idles aggressively, and content scripts can't hop into MAIN world without a manifest declaration. The architecture above accommodates all of this: we only **observe** network traffic, we use `world: "MAIN"` for fingerprint detection, and events are buffered in memory and batch-written so the service worker doesn't thrash IndexedDB on every webRequest fire.

## Install (development)

1. Clone this repo
2. *(Optional but recommended)* `npm run build:trackers` — fetches the latest DuckDuckGo Tracker Radar dataset (~5000 domains) and bundles it into `extension/src/data/tracker-db.json`. Without this step, the extension uses a hand-curated fallback database of ~30 common trackers.
3. Open `chrome://extensions`
4. Enable Developer mode
5. "Load unpacked" → select the `extension/` directory
6. Browse normally; click the toolbar icon to see live data, or right-click → Options for the dashboard

## Roadmap

- [x] Network request classification with Tracker Radar dataset (~5000 domains)
- [x] Cookie / Set-Cookie observation
- [x] Fingerprinting detection (canvas, WebGL, audio, screen, fonts, hardware, timezone, media devices, WebRTC, battery)
- [x] Form-harvest detection (PII-shaped field names, never values)
- [x] IndexedDB event store with time/origin/extractor indexes
- [x] Valuation model with cited sources and confidence scoring
- [x] Per-tab popup with live extraction value
- [x] Dashboard with time-series chart, top-extractors table, inferred profile
- [x] Build step for Tracker Radar bundle with attribution
- [ ] Per-event "why this number?" drill-down in dashboard
- [ ] CSV export
- [x] Data poisoning mode (cookie rotation, decoy browsing)
- [ ] Firefox port

## Attribution

Tracker classification uses a snapshot of [DuckDuckGo Tracker Radar](https://github.com/duckduckgo/tracker-radar), licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). See [`extension/src/data/NOTICE.txt`](extension/src/data/NOTICE.txt) after running the build.

## License

TBD (likely AGPL-3.0 — leaning that way because of the surveillance-economy context, and to keep derivatives in the open).

## Author

Built by [@ohartman](https://github.com/ohartman) as a portfolio project exploring the intersection of browser internals, ad-tech economics, and counter-manipulation tooling.
