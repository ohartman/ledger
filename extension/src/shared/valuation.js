/**
 * Valuation model: estimate the economic value extracted by a tracking event.
 *
 * IMPORTANT: every number here is a defensible estimate, not a measurement.
 * The dashboard exposes the reasoning so users can decide whether to trust it.
 *
 * ===========================================================================
 * SOURCES
 * ===========================================================================
 *
 * Display ad CPMs (cost per mille — per 1000 impressions):
 *   - Industry averages 2023-2025 from public IAB reports and ad-tech earnings.
 *   - Google Display Network avg ~$3.12 CPM (WordStream 2024 benchmarks)
 *   - Meta avg ~$8.50 CPM (Statista 2024)
 *   - Programmatic open-exchange median ~$1.50 CPM
 *
 * Data broker pricing (per profile or per record):
 *   - Acxiom-style demographic profile: ~$0.005 - $0.05 (FTC 2014 data broker
 *     report, adjusted for inflation; underlying market hasn't changed shape)
 *   - High-intent purchase signal (e.g. "in-market for car"): $0.10 - $1.00
 *     per profile (industry trades, eMarketer)
 *   - Health-adjacent inferences: $1 - $20 per profile (FTC enforcement actions
 *     have surfaced these numbers in settlements)
 *
 * Identifier resolution events:
 *   - LiveRamp / cookie-syncing infrastructure transactions are fractions of a
 *     cent each but high volume. We use $0.0002 as a placeholder.
 *
 * ===========================================================================
 * MODEL
 * ===========================================================================
 *
 * v(event) = base(type) * categoryMultiplier(category) * contextMultiplier(sourceOrigin)
 *
 * - base() returns cents per event by extraction type
 * - categoryMultiplier reflects that ad-network requests are worth more than
 *   embedded YouTube players
 * - contextMultiplier bumps high-value contexts (financial sites, health sites,
 *   high-intent commerce) — these are the categories where data brokers can
 *   resell at a premium
 *
 * The v1 model is intentionally simple. v2 will incorporate cumulative profile
 * value (the network-effects bit — your profile is worth more than the sum of
 * its impressions because brokers can join data across sites).
 */

// Cents per event, base rate
const BASE_VALUE_CENTS = {
  'request':        0.02,   // a tracker network request — fractional cent
  'cookie':         0.05,   // cookie set with identifier
  'fingerprint':    0.30,   // fingerprinting attempt — these are durable IDs
  'storage':        0.05,   // localStorage/IndexedDB write of identifier
  'form-harvest':   2.00,   // captured form data — much more valuable
  'identifier-set': 0.10    // first-party identifier sync
};

const CATEGORY_MULTIPLIER = {
  'Advertising':           1.5,
  'Action Pixels':         1.8,  // conversion tracking is high-value
  'Analytics':             1.0,
  'Social Network':        1.3,  // social trackers feed cross-site graphs
  'Customer Interaction':  0.7,
  'Audio/Video Player':    0.5,
  'Embedded Content':      0.4,
  'CDN':                   0.2,
  'Hosting':               0.1,
  'Federated Login':       0.6,
  'SSO':                   0.6,
  'Online Payment':        0.3,
  'Unknown':               0.5
};

// Context multipliers based on the page where extraction happened.
// Patterns matched against eTLD+1 or path keywords.
// These aren't comprehensive — they're examples that demonstrate the model.
const CONTEXT_PATTERNS = [
  { pattern: /\b(bank|chase|wellsfargo|bofa|fidelity|vanguard|schwab)\b/i, multiplier: 3.0, label: 'financial services' },
  { pattern: /\b(health|webmd|mayoclinic|drugs|medical|symptom)\b/i,        multiplier: 4.0, label: 'health-adjacent' },
  { pattern: /\b(amazon|ebay|walmart|target|bestbuy|shop|cart|checkout)\b/i, multiplier: 2.0, label: 'high-intent commerce' },
  { pattern: /\b(realtor|zillow|redfin|trulia)\b/i,                          multiplier: 2.5, label: 'real estate intent' },
  { pattern: /\b(news|nytimes|washingtonpost|cnn|fox|reuters)\b/i,           multiplier: 1.2, label: 'news (political signals)' }
];

/**
 * Compute the value of a single extraction event in cents.
 *
 * @param {ExtractionEvent} event
 * @returns {ValueEstimate}
 */
export function valuateEvent(event) {
  const base = BASE_VALUE_CENTS[event.type] ?? 0.01;
  const catMult = CATEGORY_MULTIPLIER[event.category] ?? 0.5;

  let ctxMult = 1.0;
  let ctxLabel = null;
  const haystack = event.sourceOrigin || '';
  for (const { pattern, multiplier, label } of CONTEXT_PATTERNS) {
    if (pattern.test(haystack)) {
      ctxMult = multiplier;
      ctxLabel = label;
      break;
    }
  }

  const cents = base * catMult * ctxMult;

  const reasoning = [
    `Base value for ${event.type}: ${base.toFixed(3)}¢`,
    `Category (${event.category}) multiplier: ${catMult}x`,
    ctxLabel
      ? `Context (${ctxLabel}) multiplier: ${ctxMult}x`
      : `No high-value context match — default multiplier 1.0x`,
  ];

  // Confidence drops the further we get from observable, well-understood signals.
  let confidence = 0.6;
  const confNotes = ['baseline 0.6'];
  if (event.category === 'Unknown') {
    confidence -= 0.2;
    confNotes.push('-0.2 unknown category');
  }
  if (event.type === 'fingerprint') {
    confidence += 0.15;
    confNotes.push('+0.15 fingerprinting is well-studied');
  }
  const clamped = Math.max(0.1, Math.min(0.9, confidence));
  if (clamped !== confidence) confNotes.push('clamped to [0.1, 0.9]');
  confidence = clamped;
  reasoning.push(`Confidence ${confidence.toFixed(2)}: ${confNotes.join(', ')}`);

  return {
    cents: Number(cents.toFixed(4)),
    confidence,
    model: 'ledger-v1',
    reasoning
  };
}

/**
 * Sum value across many events. Cents in, cents out.
 * Doesn't yet account for diminishing returns on identical events from the
 * same tracker on the same site — that's a v2 improvement.
 */
export function totalValue(events) {
  return events.reduce((sum, ev) => sum + (ev.value?.cents ?? valuateEvent(ev).cents), 0);
}

/**
 * Format cents as a human-readable string.
 * Honest about precision: nobody believes "$0.000341" but everyone reads "<1¢".
 */
export function formatCents(cents) {
  if (cents < 0.1) return '<0.1¢';
  if (cents < 1)   return `${cents.toFixed(2)}¢`;
  if (cents < 100) return `${cents.toFixed(1)}¢`;
  return `$${(cents / 100).toFixed(2)}`;
}
