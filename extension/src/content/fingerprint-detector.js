/**
 * Fingerprint detector.
 *
 * Runs in the MAIN world (the page's own JS context) at document_start,
 * which means before any page script runs. We wrap the browser APIs that
 * fingerprinting libraries abuse, and emit a CustomEvent when they're called.
 *
 * The isolated-world bridge (event-bridge.js) listens for those events and
 * forwards them to the service worker.
 *
 * Why MAIN world? Because monkey-patching APIs only affects the world you're
 * in. If we patched in ISOLATED world, page scripts would still see the
 * pristine APIs and we'd see nothing. MV3 lets us request MAIN world via
 * manifest, which avoids the gross script-injection-via-textContent dance.
 *
 * APIs we watch (all known fingerprinting vectors):
 *   - HTMLCanvasElement.toDataURL / toBlob / getContext('2d').getImageData
 *   - WebGLRenderingContext.getParameter (UNMASKED_VENDOR/RENDERER)
 *   - AudioContext (audio fingerprinting)
 *   - document.fonts (font enumeration)
 *   - navigator.hardwareConcurrency, navigator.deviceMemory
 *   - screen.* (resolution, color depth)
 *   - Intl.DateTimeFormat().resolvedOptions().timeZone
 *   - navigator.plugins, navigator.mediaDevices.enumerateDevices
 *   - RTCPeerConnection (WebRTC IP leak)
 *   - navigator.getBattery
 *
 * NOTE: we do NOT block these calls. We only observe. Blocking breaks the web.
 * The dashboard's "data poisoning" mode (future) is the place for active defense.
 */

(function () {
  'use strict';

  // Avoid double-wrapping if we somehow get injected twice
  if (window.__ledgerFingerprintDetectorInstalled) return;
  window.__ledgerFingerprintDetectorInstalled = true;

  /**
   * Notify the isolated-world bridge that a fingerprinting technique was used.
   */
  function notify(technique) {
    try {
      // Capture the immediate caller's source URL — best-effort
      const stack = new Error().stack || '';
      const match = stack.match(/https?:\/\/[^\s)]+/);
      const scriptOrigin = match ? new URL(match[0]).origin : window.location.origin;

      // Trim stack to first few lines so we don't ship full traces around
      const callStack = stack.split('\n').slice(1, 4);

      window.dispatchEvent(new CustomEvent('ledger:fingerprint', {
        detail: { technique, scriptOrigin, callStack }
      }));
    } catch { /* never throw from a wrapper */ }
  }

  /**
   * Wrap a method on a prototype. Calls the original, returns its result,
   * but emits a notification first.
   */
  function wrapMethod(obj, name, technique) {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (...args) {
      notify(technique);
      return orig.apply(this, args);
    };
  }

  /**
   * Wrap a getter on a prototype.
   */
  function wrapGetter(proto, name, technique) {
    const desc = Object.getOwnPropertyDescriptor(proto, name);
    if (!desc || !desc.get) return;
    const origGetter = desc.get;
    Object.defineProperty(proto, name, {
      ...desc,
      get: function () {
        notify(technique);
        return origGetter.call(this);
      }
    });
  }

  // --- Canvas fingerprinting ---
  if (typeof HTMLCanvasElement !== 'undefined') {
    wrapMethod(HTMLCanvasElement.prototype, 'toDataURL', 'canvas');
    wrapMethod(HTMLCanvasElement.prototype, 'toBlob', 'canvas');
  }
  if (typeof CanvasRenderingContext2D !== 'undefined') {
    wrapMethod(CanvasRenderingContext2D.prototype, 'getImageData', 'canvas');
  }

  // --- WebGL fingerprinting ---
  if (typeof WebGLRenderingContext !== 'undefined') {
    const origGetParam = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function (pname) {
      // The two parameters that are the smoking gun for WebGL fingerprinting:
      // UNMASKED_VENDOR_WEBGL (0x9245) and UNMASKED_RENDERER_WEBGL (0x9246)
      if (pname === 0x9245 || pname === 0x9246) {
        notify('webgl');
      }
      return origGetParam.call(this, pname);
    };
  }
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const origGetParam2 = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (pname) {
      if (pname === 0x9245 || pname === 0x9246) notify('webgl');
      return origGetParam2.call(this, pname);
    };
  }

  // --- Audio fingerprinting ---
  if (typeof OfflineAudioContext !== 'undefined') {
    wrapMethod(OfflineAudioContext.prototype, 'startRendering', 'audio-context');
  }

  // --- Hardware/screen probing ---
  if (typeof Navigator !== 'undefined') {
    wrapGetter(Navigator.prototype, 'hardwareConcurrency', 'hardware-concurrency');
    wrapGetter(Navigator.prototype, 'deviceMemory', 'hardware-concurrency');
    wrapGetter(Navigator.prototype, 'languages', 'language-list');
    wrapGetter(Navigator.prototype, 'plugins', 'plugin-enumeration');
  }
  if (typeof Screen !== 'undefined') {
    // We bundle screen reads as one technique; reading any of these is a tell.
    ['width', 'height', 'availWidth', 'availHeight', 'colorDepth'].forEach(p => {
      wrapGetter(Screen.prototype, p, 'screen-properties');
    });
  }

  // --- Font enumeration ---
  if (document.fonts && typeof document.fonts.check === 'function') {
    const origCheck = document.fonts.check.bind(document.fonts);
    document.fonts.check = function (...args) {
      notify('font-enumeration');
      return origCheck(...args);
    };
  }

  // --- Timezone probing ---
  if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
    const origResolved = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function () {
      notify('timezone');
      return origResolved.call(this);
    };
  }

  // --- Media devices enumeration ---
  if (navigator.mediaDevices?.enumerateDevices) {
    const origEnum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    navigator.mediaDevices.enumerateDevices = function () {
      notify('media-devices');
      return origEnum();
    };
  }

  // --- Battery API (deprecated but still observed) ---
  if (typeof navigator.getBattery === 'function') {
    const origBattery = navigator.getBattery.bind(navigator);
    navigator.getBattery = function () {
      notify('battery-api');
      return origBattery();
    };
  }

  // --- WebRTC IP leak ---
  if (typeof RTCPeerConnection !== 'undefined') {
    wrapMethod(RTCPeerConnection.prototype, 'createDataChannel', 'webrtc-ip');
    wrapMethod(RTCPeerConnection.prototype, 'createOffer', 'webrtc-ip');
  }
})();
