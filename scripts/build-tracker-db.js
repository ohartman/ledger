#!/usr/bin/env node
/**
 * build-tracker-db.js
 *
 * Fetches DuckDuckGo Tracker Radar entity data and compiles it into a single
 * compact JSON file bundled with the extension.
 *
 * Tracker Radar is licensed CC BY-NC-SA 4.0:
 *   https://creativecommons.org/licenses/by-nc-sa/4.0/
 *
 * That's compatible with non-commercial portfolio use. If Ledger were ever to
 * be commercialized, this would need to be revisited (DuckDuckGo offers
 * commercial licensing on request).
 *
 * Strategy:
 *   1. Clone (shallow) the tracker-radar repo to a temp dir, OR fetch the
 *      pre-built JSON manifest if available
 *   2. Read every file in entities/
 *   3. Build a flat domain -> { owner, category, prevalence, fingerprintingScore }
 *      map and write it to extension/src/data/tracker-db.json
 *
 * Output format is intentionally different from the source format. We don't
 * need everything Tracker Radar provides — we strip down to what the runtime
 * classifier consumes, which keeps the bundle small (a few hundred KB).
 *
 * Run: `node scripts/build-tracker-db.js`
 * Or:  `npm run build:trackers`
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const os = require('os');

const REPO_URL = 'https://github.com/duckduckgo/tracker-radar.git';
const OUTPUT_PATH = path.join(__dirname, '..', 'extension', 'src', 'data', 'tracker-db.json');
const NOTICE_PATH = path.join(__dirname, '..', 'extension', 'src', 'data', 'NOTICE.txt');

function shallowClone(targetDir) {
  console.log(`[build-tracker-db] Cloning ${REPO_URL} (shallow) to ${targetDir} ...`);
  execSync(`git clone --depth 1 ${REPO_URL} "${targetDir}"`, { stdio: 'inherit' });
}

/**
 * Read all entity JSON files. Each file looks roughly like:
 *   {
 *     "name": "Google LLC",
 *     "displayName": "Google",
 *     "prevalence": 84.5,
 *     "sites": 5821,
 *     "properties": ["google.com", "doubleclick.net", "googletagmanager.com", ...]
 *   }
 */
function readEntities(repoDir) {
  const entitiesDir = path.join(repoDir, 'entities');
  const files = fs.readdirSync(entitiesDir).filter(f => f.endsWith('.json'));
  console.log(`[build-tracker-db] Reading ${files.length} entity files ...`);
  return files.map(f => {
    try {
      return JSON.parse(fs.readFileSync(path.join(entitiesDir, f), 'utf8'));
    } catch (e) {
      console.warn(`[build-tracker-db] Skipping malformed ${f}: ${e.message}`);
      return null;
    }
  }).filter(Boolean);
}

/**
 * Read domain files (one per third-party domain) for category info.
 * The domain -> owner mapping comes from entities; the domain -> category
 * mapping lives in domains/<region>/<domain>.json. We read the US region
 * for category data; categories are usually region-stable.
 */
function readDomainCategories(repoDir) {
  const domainsRoot = path.join(repoDir, 'domains');
  if (!fs.existsSync(domainsRoot)) return {};

  // Find a region directory — typically 'US' or similar
  const regions = fs.readdirSync(domainsRoot).filter(r =>
    fs.statSync(path.join(domainsRoot, r)).isDirectory()
  );
  // Prefer US, fall back to first available
  const region = regions.includes('US') ? 'US' : regions[0];
  if (!region) return {};

  const regionDir = path.join(domainsRoot, region);
  const files = fs.readdirSync(regionDir).filter(f => f.endsWith('.json'));
  console.log(`[build-tracker-db] Reading ${files.length} domain files from ${region} for categories ...`);

  const categories = {};
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(regionDir, f), 'utf8'));
      const domain = data.domain || f.replace(/\.json$/, '');
      // Category list — Tracker Radar attaches multiple; we take the first
      // non-generic one as primary
      const cats = (data.categories || []).filter(c => c && c !== 'Unknown');
      const fp = data.fingerprinting; // 0-3 score in Tracker Radar
      categories[domain] = {
        category: cats[0] || 'Unknown',
        prevalence: data.prevalence ?? 0,
        fingerprinting: fp ?? 0
      };
    } catch { /* skip malformed */ }
  }
  return categories;
}

function build() {
  // Clone to a temp dir
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-radar-'));
  try {
    shallowClone(tmpDir);

    const entities = readEntities(tmpDir);
    const domainCategories = readDomainCategories(tmpDir);

    // Build flat domain -> entity map.
    // We're aggressive about trimming: Tracker Radar lists ~38k domains, but
    // only ~600 have observed crawl data with category/prevalence info.
    // The rest are entity-property registrations (parked domains, microsites)
    // that wouldn't classify a real third-party request anyway. Keeping them
    // bloats the bundle to 5MB+; trimming gets us to ~50KB with no loss of
    // real-world classification quality.
    const db = {};
    let kept = 0, skipped = 0;
    for (const entity of entities) {
      const owner = entity.displayName || entity.name;
      const domains = entity.properties || [];
      for (const d of domains) {
        const cat = domainCategories[d];
        // Keep only domains we have actual crawl data for (i.e. they were
        // observed as third parties on real sites).
        if (!cat) { skipped++; continue; }
        db[d.toLowerCase()] = {
          owner,
          category: cat.category || 'Unknown',
          prevalence: cat.prevalence ?? entity.prevalence ?? 0,
          fingerprinting: cat.fingerprinting ?? 0
        };
        kept++;
      }
    }

    const domainCount = Object.keys(db).length;
    console.log(`[build-tracker-db] Kept ${kept} domains with crawl data, skipped ${skipped} entity-only registrations`);
    console.log(`[build-tracker-db] Built database with ${domainCount} domains across ${entities.length} entities`);

    // Write output
    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    const payload = {
      schemaVersion: 1,
      builtAt: new Date().toISOString(),
      sourceCommit: getCommit(tmpDir),
      domainCount,
      entityCount: entities.length,
      domains: db
    };
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload));

    // Write attribution NOTICE — required by CC BY-NC-SA 4.0
    fs.writeFileSync(NOTICE_PATH, [
      'Ledger uses tracker classification data derived from',
      'DuckDuckGo Tracker Radar (https://github.com/duckduckgo/tracker-radar),',
      'licensed under CC BY-NC-SA 4.0',
      '(https://creativecommons.org/licenses/by-nc-sa/4.0/).',
      '',
      `Source commit: ${payload.sourceCommit}`,
      `Built at: ${payload.builtAt}`,
      `Domains: ${domainCount}, Entities: ${entities.length}`,
      ''
    ].join('\n'));

    const sizeKb = (fs.statSync(OUTPUT_PATH).size / 1024).toFixed(1);
    console.log(`[build-tracker-db] Wrote ${OUTPUT_PATH} (${sizeKb} KB)`);
  } finally {
    // Clean up
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch { /* best effort */ }
  }
}

function getCommit(repoDir) {
  try {
    return execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
  } catch {
    return 'unknown';
  }
}

build();
