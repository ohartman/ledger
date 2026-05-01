/**
 * Inferred profile reconstruction.
 *
 * Given a corpus of ExtractionEvents (i.e. the user's browsing history as
 * observed through the lens of trackers), produce a set of inferred
 * advertiser categories — the buckets the surveillance economy is likely
 * sorting you into.
 *
 * This is HEURISTIC and INTENTIONALLY OVERSTATED. The point isn't to claim
 * "Acxiom literally has you in this bucket" — we can't know that. The point
 * is to make visible the inferences a competent ad broker would draw from
 * the same browsing patterns. The dashboard surfaces these with a
 * confidence score and a "based on these signals" trail.
 *
 * SIGNAL TAXONOMY
 * ===============
 *
 * Each signal has:
 *   - id: stable identifier
 *   - label: human-readable bucket name ("In-market for: car")
 *   - patterns: regex tests against eTLD+1 sourceOrigin (or path keywords)
 *   - threshold: how many distinct sites needed before we report it
 *   - confidenceCurve: how confidence grows with evidence
 *   - category: 'demographic' | 'interest' | 'intent' | 'lifestage' | 'political'
 *
 * The taxonomy is loosely modeled on the IAB Audience Taxonomy 1.1 and
 * publicly documented Acxiom/Oracle Data Cloud segments. We use a small
 * curated set rather than the full ~1500 — the goal is "screenshot-worthy
 * surface" not "comprehensive ad-tech replica."
 */

const SIGNALS = [
  // ---- Lifestage / demographic ----
  {
    id: 'lifestage:parent',
    label: 'Parent of school-age children',
    category: 'lifestage',
    patterns: [/\b(parent|baby|toddler|kids|children|nursery|stroller|diaper|kindergarten|elementary)\b/i],
    threshold: 2
  },
  {
    id: 'lifestage:homeowner',
    label: 'Homeowner / homebuyer',
    category: 'lifestage',
    patterns: [/\b(zillow|redfin|trulia|realtor|mortgage|homedepot|lowes)\b/i],
    threshold: 1
  },
  {
    id: 'lifestage:newjob',
    label: 'Job seeker',
    category: 'lifestage',
    patterns: [/\b(linkedin|indeed|glassdoor|monster|ziprecruiter|workday|lever|greenhouse)\b/i],
    threshold: 2
  },

  // ---- Intent: high-value purchase signals ----
  {
    id: 'intent:auto',
    label: 'In-market for: car',
    category: 'intent',
    patterns: [/\b(carvana|cargurus|edmunds|kbb|kelley|truecar|autotrader|carfax|toyota|ford|honda|bmw|tesla)\b/i],
    threshold: 2
  },
  {
    id: 'intent:travel',
    label: 'Planning travel',
    category: 'intent',
    patterns: [/\b(expedia|booking|kayak|airbnb|tripadvisor|hotels\.com|skyscanner|hopper|vrbo|delta|united|jetblue)\b/i],
    threshold: 2
  },
  {
    id: 'intent:electronics',
    label: 'Shopping for electronics',
    category: 'intent',
    patterns: [/\b(bestbuy|newegg|microcenter|bhphoto|adorama|crutchfield|apple|samsung)\b/i],
    threshold: 2
  },
  {
    id: 'intent:fitness',
    label: 'In-market for: fitness gear',
    category: 'intent',
    patterns: [/\b(peloton|tonal|gymshark|lululemon|nike|adidas|underarmour|rei)\b/i],
    threshold: 2
  },

  // ---- Interest ----
  {
    id: 'interest:gaming',
    label: 'Gaming enthusiast',
    category: 'interest',
    patterns: [/\b(steam|epicgames|ign|kotaku|polygon|gamespot|twitch|nintendo|playstation|xbox)\b/i],
    threshold: 2
  },
  {
    id: 'interest:tech',
    label: 'Technology / software professional',
    category: 'interest',
    patterns: [/\b(github|stackoverflow|hackernews|ycombinator|arstechnica|theverge|wired|techcrunch|hashnode|dev\.to)\b/i],
    threshold: 3
  },
  {
    id: 'interest:finance_personal',
    label: 'Personal finance / investing',
    category: 'interest',
    patterns: [/\b(fidelity|vanguard|schwab|robinhood|etrade|coinbase|bogleheads|wallstreetbets|seekingalpha|nerdwallet)\b/i],
    threshold: 2
  },
  {
    id: 'interest:cooking',
    label: 'Cooking / food',
    category: 'interest',
    patterns: [/\b(allrecipes|seriouseats|foodnetwork|bonappetit|epicurious|nytimes\/cooking|kingarthur)\b/i],
    threshold: 2
  },
  {
    id: 'interest:sports',
    label: 'Sports fan',
    category: 'interest',
    patterns: [/\b(espn|cbssports|bleacherreport|theathletic|nba|nfl|mlb|nhl|fifa|premierleague)\b/i],
    threshold: 2
  },

  // ---- Health-adjacent (surfaces these but flags them as sensitive) ----
  {
    id: 'health:wellness',
    label: 'Health and wellness research',
    category: 'health',
    patterns: [/\b(webmd|mayoclinic|healthline|drugs\.com|goodrx|psychologytoday|nih)\b/i],
    threshold: 1,
    sensitive: true
  },

  // ---- Political signals (extra cautious, we report category not lean) ----
  {
    id: 'political:engaged',
    label: 'Politically engaged news consumer',
    category: 'political',
    patterns: [/\b(politico|axios|theatlantic|nationalreview|jacobin|reason|motherjones|federalist|huffpost|breitbart)\b/i],
    threshold: 2,
    sensitive: true
  },
  {
    id: 'political:local',
    label: 'Civically active locally',
    category: 'political',
    patterns: [/\b(\.gov|local\.gov|city\.|county\.|townof|legislature)\b/i],
    threshold: 2,
    sensitive: true
  }
];

/**
 * Compute inferred profile from a list of events.
 *
 * @param {ExtractionEvent[]} events
 * @returns {InferredProfile}
 *
 * @typedef {Object} InferredProfile
 * @property {InferredSignal[]} signals - matched signals, sorted by confidence
 * @property {number} totalSites - distinct sites observed
 * @property {number} totalEvents - total event count
 *
 * @typedef {Object} InferredSignal
 * @property {string} id
 * @property {string} label
 * @property {string} category
 * @property {boolean} [sensitive]
 * @property {number} confidence - 0..1
 * @property {string[]} matchedSites - the sites that contributed to this signal
 */
export function inferProfile(events) {
  // De-duplicate to distinct sourceOrigins; we only care that you visited a
  // site, not how many trackers fired there.
  const sites = new Set();
  for (const ev of events) {
    if (ev.sourceOrigin) sites.add(ev.sourceOrigin);
  }
  const siteList = [...sites];

  const matched = [];

  for (const sig of SIGNALS) {
    const hits = siteList.filter(site =>
      sig.patterns.some(p => p.test(site))
    );
    if (hits.length >= sig.threshold) {
      // Logistic-ish confidence: 1 - exp(-k * (n - threshold + 1))
      // Saturates near 1 quickly after threshold is met.
      const n = hits.length;
      const k = 0.6;
      const confidence = Math.min(0.95, 1 - Math.exp(-k * (n - sig.threshold + 1)));

      matched.push({
        id: sig.id,
        label: sig.label,
        category: sig.category,
        sensitive: !!sig.sensitive,
        confidence: Number(confidence.toFixed(2)),
        matchedSites: hits.slice(0, 8).map(stripScheme)
      });
    }
  }

  matched.sort((a, b) => b.confidence - a.confidence);

  return {
    signals: matched,
    totalSites: siteList.length,
    totalEvents: events.length
  };
}

function stripScheme(url) {
  return url.replace(/^https?:\/\//, '');
}

/**
 * Group inferred signals by category for the dashboard.
 */
export function groupByCategory(profile) {
  const groups = new Map();
  for (const sig of profile.signals) {
    if (!groups.has(sig.category)) groups.set(sig.category, []);
    groups.get(sig.category).push(sig);
  }
  return groups;
}
