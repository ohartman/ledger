/**
 * Decoy URL pool — sites visited by the decoy-browsing defense to dilute
 * the profile ad networks build on the user.
 *
 * Selection criteria:
 *   - Diverse across IAB-like content categories so random selection
 *     produces a noisy, contradictory profile (auto + parenting + retirement
 *     + finance + cooking sends conflicting signals to data brokers)
 *   - Recognizable mainstream sites that actually run ads/analytics, so the
 *     decoy fires real tracker beacons rather than hitting a quiet server
 *   - English-language, non-controversial, non-adult — this is a portfolio
 *     piece and the visit history shows up in the dashboard log
 *   - No paywalls or login walls (the decoy never reads content, just lets
 *     scripts run)
 *
 * Add or remove URLs freely; downstream code only consumes pickDecoyUrl().
 * Categories aren't surfaced anywhere in the UI yet — they're just
 * documentation for the curation rationale.
 */

export const DECOY_URLS = [
  // Auto
  'https://www.caranddriver.com/',
  'https://www.motortrend.com/',
  'https://www.edmunds.com/',

  // Parenting
  'https://www.parents.com/',
  'https://www.babycenter.com/',
  'https://www.whattoexpect.com/',

  // Fitness & health
  'https://www.menshealth.com/',
  'https://www.womenshealth.com/',
  'https://www.self.com/',

  // Personal finance
  'https://www.nerdwallet.com/',
  'https://www.investopedia.com/',
  'https://www.bankrate.com/',

  // Travel
  'https://www.tripadvisor.com/',
  'https://www.lonelyplanet.com/',
  'https://www.travelandleisure.com/',

  // Cooking
  'https://www.allrecipes.com/',
  'https://www.foodnetwork.com/',
  'https://www.bonappetit.com/',
  'https://www.seriouseats.com/',

  // News
  'https://www.reuters.com/',
  'https://apnews.com/',
  'https://www.npr.org/',

  // Tech
  'https://www.theverge.com/',
  'https://arstechnica.com/',
  'https://www.engadget.com/',

  // Real estate
  'https://www.realtor.com/',
  'https://www.zillow.com/',

  // Retirement / older demographic
  'https://www.aarp.org/',

  // Sports
  'https://www.espn.com/',

  // Pets
  'https://www.petfinder.com/',
  'https://www.thesprucepets.com/'
];
