/**
 * Event bridge: MAIN world ➜ ISOLATED world ➜ service worker.
 *
 * The fingerprint detector runs in MAIN world and dispatches CustomEvents
 * on the window. This script runs in ISOLATED world (where chrome.runtime is
 * available) and forwards them to the service worker.
 *
 * They share a window but not a JS context, which is exactly what we want:
 * the page can't intercept these messages, only see the events being dispatched.
 */

window.addEventListener('ledger:fingerprint', (e) => {
  const { technique, scriptOrigin, callStack } = e.detail || {};
  if (!technique) return;
  try {
    chrome.runtime.sendMessage({
      type: 'ledger:fingerprint',
      technique,
      scriptOrigin,
      callStack
    });
  } catch {
    // Service worker might be asleep; sendMessage returns a rejection in that
    // case but Chrome wakes it up. Nothing to do here.
  }
});
