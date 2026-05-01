# Architecture Decisions

This document records the load-bearing decisions made early in the project so the reasoning isn't lost.

## ADR-001: Manifest V3, observation only

**Decision**: Use Manifest V3, with `webRequest` for observation only. No blocking via `declarativeNetRequest`.

**Why**: Blocking trackers is a crowded space (uBlock Origin, Privacy Badger, Brave). Ledger's value proposition isn't blocking — it's *making the cost legible*. Observation-only sidesteps the MV3 blocking limitations entirely and keeps the feature surface focused.

**Tradeoff**: We can't actively defend the user. The future "data poisoning" mode will offer active defenses, but those are user-driven actions (rotate cookies, inject decoy browsing) rather than per-request blocking.

## ADR-002: IndexedDB over chrome.storage.local

**Decision**: Use IndexedDB for the event store.

**Why**: `chrome.storage.local` has a default 10MB quota and slows down at scale. We expect heavy users to generate hundreds of thousands of events. IndexedDB also gives us indexes for time-range and origin queries, which the dashboard needs.

**Tradeoff**: More code to maintain than `chrome.storage.local`, and harder to migrate schemas. We version the schema explicitly (`SCHEMA_VERSION` in `model.js`).

## ADR-003: MAIN-world fingerprint detection via manifest declaration

**Decision**: Inject the fingerprint detector into MAIN world using the `world: "MAIN"` content script declaration introduced in MV3.

**Why**: Monkey-patching `HTMLCanvasElement.prototype.toDataURL` (and friends) only affects the world the patch is applied in. ISOLATED world can't see page-script API calls. We need MAIN world.

The pre-MV3 alternative — injecting a `<script>` tag with `textContent` — still works but is gross, has timing issues, and trips CSP on stricter sites. The manifest declaration is cleaner.

**Tradeoff**: MAIN world has no `chrome.runtime` access, so we need a bridge script in ISOLATED world to forward events. Two scripts instead of one.

## ADR-004: Buffered batch writes to IndexedDB

**Decision**: Buffer extraction events in memory in the service worker; flush in batches every 2 seconds or when the buffer hits 100 events.

**Why**: `webRequest.onBeforeRequest` can fire dozens of times per page load. A transaction per event would make browsing perceptibly slower and waste a lot of CPU on transaction setup.

**Tradeoff**: Up to 2 seconds of events can be lost if the service worker is killed unexpectedly. We mitigate by flushing on `runtime.onSuspend`, but Chrome can kill the worker without running that handler. For a privacy/awareness tool this is acceptable — losing 2 seconds of events doesn't change any user-facing number meaningfully.

## ADR-005: Local-only, no telemetry, ever

**Decision**: All data stays in the user's browser. Ledger never makes outbound network requests except via the user's own browsing.

**Why**: A tool that surfaces surveillance has no business participating in surveillance. This is also what makes the project credible — the moment we ship telemetry, we're hypocrites.

**Tradeoff**: We can't aggregate data across users to improve the tracker database or valuation model from real-world usage. We accept this. The tracker database is updatable from public datasets (DuckDuckGo Tracker Radar) at build time.

## ADR-006: Honest valuation model with documented sources

**Decision**: The valuation model is built from publicly cited sources, with confidence scores, and the reasoning is exposed to the user for any individual estimate.

**Why**: The "your data is worth $X" framing is the project's hook. If the numbers are bullshit, the project is bullshit. We avoid this by:
1. Citing every base rate
2. Showing confidence scores
3. Letting the user see the per-event reasoning
4. Being explicit that these are estimates, not measurements

**Tradeoff**: We can't make the dramatic claim that "this site stole $4.27 from you." We can only claim that "this site triggered events whose data trades for an estimated $4.27 on the open market under the assumptions in our model." The hedging is what makes the project defensible.
