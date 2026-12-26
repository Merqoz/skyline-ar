// ---------------------------------------------------------------------------
// SkylineAR configuration
// ---------------------------------------------------------------------------

// Elevation raster: "Terrarium" PNG tiles from the AWS Open Data terrain set
// (Mapzen heritage; SRTM/NED/GMTED/ETOPO composites). No key, CORS enabled.
// elevation_m = (R * 256 + G + B / 256) - 32768
//
// The dataset is mirrored in eu-central-1. We probe both once at startup and
// keep whichever answers first, so European users get the near mirror while
// anyone it refuses (or whose network blocks it) silently falls back to the
// canonical us-east-1 bucket.
export const TILE_HOSTS = [
  (z, x, y) => `https://elevation-tiles-prod-eu.s3.eu-central-1.amazonaws.com/terrarium/${z}/${x}/${y}.png`,
  (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
];
export const FALLBACK_TILE_HOST = TILE_HOSTS[TILE_HOSTS.length - 1];

// Nothing may hang forever: every network call gets a deadline.
export const TILE_TIMEOUT_MS = 15000;
export const PROBE_TIMEOUT_MS = 6000;
export const TILE_CONCURRENCY = 10;   // parallel tile downloads

// Names (summits, towns, islands) that your own packs cannot give:
// OpenStreetMap via public Overpass servers whose published rules welcome
// apps, asked in this order through overpass.js (one question at a time,
// waits after "busy", a daily cap):
//
//   · ovp.dresel.systems — free, no key, up to 4 questions at a time per
//     address; asks apps to identify themselves, which a browser does by
//     sending the page's address. One database per continent, rebuilt
//     nightly: its European one is asked only for circles inside Europe.
//   · overpass.private.coffee — free for any project, with no rate limit
//     (once called overpass.kumi.systems).
//
// overpass-api.de, the main instance, is not asked. Its usage policy keeps
// it for the OpenStreetMap community's one-off queries and checking scripts
// and discourages apps; since August 2026 it has banned many quick-deploy
// platforms for AI-generated apps (netlify.app, lovable.app, …); and it
// often answers "at capacity". Its operators advise working from a
// downloaded extract instead, which is what your summit and place packs are. A server is a plain address, or
// { url, region } for one that holds a single continent (see REGIONS in
// overpass.js).
export const OVERPASS_ENDPOINTS = [
  { url: 'https://ovp.dresel.systems/api/interpreter', region: 'europe' },
  'https://overpass.private.coffee/api/interpreter',
];

// Your own summit pack (see summit-pack/README.md): every named summit in
// OpenStreetMap as static files, rebuilt monthly by a GitHub workflow from
// a downloaded extract — the way Overpass's operators ask apps to work. With
// a pack, summits come from it and the servers are asked only for what it
// cannot give (unnamed tops, if they are switched on); if it cannot be read,
// the servers are asked for everything, as without one.
//
//   ''     (the default) look beside the app: <the app's address>peaks/v1/.
//          A site with no pack there just answers "not found", and nothing
//          is said.
//   'https://<your-name>.github.io/skyline-ar-summits/peaks/v1/'
//          a pack published somewhere else (the summit-pack/ folder as a
//          repository of its own), for an app hosted elsewhere.
//   'off'  no pack.
export const PEAK_PACK_URL = '';

// Your own place pack, built by the same workflow from GeoNames: towns,
// villages, islands, fjords, bays, sounds and headlands. With it, the
// servers are not asked for places at all. '' (the default): beside the
// summit pack (the same address with places/v1/ for peaks/v1/); 'off': none.
export const PLACE_PACK_URL = '';

// The last few name answers are kept in the browser (Cache API): a place
// seen before is named at once and offline. Younger than this, an answer is
// used as it is; older, it is shown while a fresh one is fetched. Names on
// a map change slowly and the servers are stretched: two months.
// v2: answers carry small tops (natural=hill) as well; v1 answers lack them.
export const PEAK_CACHE_NAME = 'skylinear-peaks-v2';
export const PEAK_FRESH_MS = 60 * 24 * 3600 * 1000;
export const PEAK_CACHE_AREAS = 32;

// Cache API bucket for offline terrain tiles. Keep in sync with sw.js
// (the service worker is a classic script and can't import this module).
export const TILE_CACHE_NAME = 'skylinear-tiles-v1';

// Earth radius inflated for standard atmospheric refraction (k = 0.13):
// light bends slightly around the Earth, so distant peaks sit a bit higher
// than flat geometry predicts.
export const EFFECTIVE_EARTH_RADIUS = 6371000 / (1 - 0.13); // ≈ 7,323,000 m

export const EYE_HEIGHT_M = 2;          // observer eyes above the DEM surface
export const AZ_STEP_DEG = 0.3;         // horizon angular resolution (1200 rays)
export const MAX_TILES = 700;           // hard safety cap on downloads

// Zoom by distance: fine mesh close by, coarser far away (keeps tile count
// sane). Each band reaches out to `to` metres from wherever the march starts.
export const ZOOM_BANDS = [
  // Close by, a hill a few hundred metres off is drawn from its detail: at
  // zoom 13 (~8–10 m/px in Norway) the tiles carry Kartverket's 10 m terrain
  // model in full, where zoom 12 halves it — and a 10 m error is 2° at 300 m.
  { to: 2000, z: 13 },
  { to: 8000, z: 12 },       // ~30 m/px at mid latitudes (15–19 m in Norway)
  { to: 30000, z: 11 },
  { to: Infinity, z: 10 },   // ~70 m/px — plenty for a 40 km silhouette
];

// A coarse set for side questions that only need the broad shape of the land
// — "when does the sun reach that summit" — so asking one costs a handful of
// tiles rather than a second full download.
export const COARSE_BANDS = [
  { to: 3000, z: 11 },
  { to: 15000, z: 10 },
  { to: Infinity, z: 9 },
];

export function zoomForDistance(d, bands = ZOOM_BANDS) {
  for (const b of bands) if (d < b.to) return b.z;
  return bands[bands.length - 1].z;
}

// The app's version (= package.json), shown in Settings → Testing.
export const APP_VERSION = '1.48.0';

// ---------------------------------------------------------------------------
// User settings (persisted when the browser allows it)
// ---------------------------------------------------------------------------
export const DEFAULTS = {
  maxDist: 50000,      // metres
  vFovDeg: 67,         // vertical field of view at 1× zoom: the drawn lines' scale; first from the camera's lens, then measured
  fovCalibrated: false,// true once it is scaled by hand or measured from the skyline (the lens's guess no longer overrides it)
  autoScale: true,     // let the skyline set the lines' scale (Align's fits); a hand adjustment turns it off, the Auto button on
  fovFrom: null,       // where the scale came from: 'camera' | 'lens' (the phone's known lens) | 'hand' | 'skyline'
  showLabels: true,
  showRidges: true,
  showInstruments: true,   // compass ribbon + pitch ladder
  showMap: true,           // plan view at the bottom of the screen
  trueNorth: true,         // correct the compass from magnetic to true north
  compassLeads: true,      // follow the phone's compass all the time, as the iPhone's Compass app (no hold, no drift); Align fine-tunes round it
  showSun: true,           // sun track, disc and real sunset times
  showAurora: true,        // the northern lights in the 3D view, where NOAA's 30-minute forecast puts them (app/aurora.js)
  showPois: true,          // your own marks on the landscape
  showHiddenPois: false,   // also show ones behind terrain
  eyeOffset: 0,            // metres above the ground: fly up for an overview
  showAircraft: true,      // live traffic, once a relay is set (traffic.js)
  showVessels: true,
  showTrails: true,        // the line behind each aircraft and ship
  showTrafficEdges: false, // side notes: pointers at the screen's edge to traffic out of view
  hideTrafficOutOfSight: false, // leave aircraft and ships hidden behind the terrain (drawn dotted) out of the view
  autoAlign: true,         // in the camera view, match the camera's skyline and keep the names on their summits
  showAlignSeen: false,    // draw the line between sky and land Align found (Experimental)
  outlines: true,          // Align also matches the terrain's inner outlines, a nearer ridge in front of farther land (outlines.js)
  sunMoon: true,           // Align also takes the sun or the moon, seen where it should be, and the sun's glow (celestial.js)
  terrainOver: false,      // the 3D terrain drawn see-through over the camera (Experimental)
  aiSky: false,            // the sky model (js/ai/): the line between sky and land from a small neural network (Experimental)
  compassStyle: 'tape',    // the compass at the top: tape, glass, big (large figures) or arc (a dial)
  dayStyle: 'sky',         // the timeline at the bottom: sky, ridges (the sun against the ridges), light (blue and golden hours) or slim
  showNameEdges: false,    // side notes for names out of view: summits, islands, towns, your points
  showTag: false,          // the tag beside the crosshair, shown by itself when you look at something; off: a tap opens the card
  trafficRelay: '',        // address of your own relay (relay/worker.js)
  noGps: false,            // Track without GPS (js/nogps/): loaded only while on
  showHills: true,         // small tops (natural=hill), with the summit names
  everySmallTop: false,    // off: six or more small tops close together are named once (truepeaks.js)
  namesSource: 'kartverket',  // names in Norway: 'kartverket' first, or 'osm' first; the other stands in (nameflow.js)
  showPaths: false,        // hiking trails, on the big map and in the view (ways.js)
  showRoads: false,        // roads in the view
  showTowns: true,         // towns and villages (placenames.js)
  showIslands: true,       // islands and islets (placenames.js)
  allIslands: false,       // off: only the main islands, 2 km² and more (islands.js); on: every island and islet
  showFjords: true,        // fjords
  showSounds: true,        // sounds: narrow sea between islands
  showLakes: true,         // lakes
  showCoast: true,         // bays and headlands
  lastLat: null,
  lastLon: null,
};

// Settings → Testing → Start a clean test (app/testsetup.js): what a test of Align runs with — and the lines' scale
// back to the lens's own (a scale measured before, perhaps from a wrong match, no longer holds; Auto scale measures it again).
export const TEST_SETUP = { autoAlign: true, autoScale: true, aiSky: true, outlines: true, sunMoon: true, showAlignSeen: true, terrainOver: true, noGps: false,
  compassLeads: true, fovCalibrated: false, fovFrom: null };

const LS_KEY = 'skylinear.settings.v1';

export const settings = loadSettings();

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      return upgradeSettings({ ...DEFAULTS, ...saved }, saved);
    }
  } catch (_) { /* private mode etc. — run on defaults */ }
  return { ...DEFAULTS };
}

/**
 * Settings saved by an earlier version (`saved`, as stored), in this one's
 * terms (`s`: those merged over the defaults).
 *   · 1.21–1.22 had a switch for Kartverket's names standing in when
 *     OpenStreetMap failed; whoever switched it off wanted OpenStreetMap's
 *     names, and keeps them first.
 *   · Up to 1.24 one switch, "Islands, fjords, lakes and sounds", held every
 *     name on the water; switched off, all of them stay off.
 *   · Up to 1.24 "Unnamed peaks too" added tops with no name; it is gone.
 *   · Up to 1.28 the side notes of aircraft and ships were on to begin
 *     with; now every side note starts off, and comes on with its button.
 */
export function upgradeSettings(s, saved = s) {
  if ('kartverketNames' in s) {
    if (s.kartverketNames === false) s.namesSource = 'osm';
    delete s.kartverketNames;
  }
  if (s.namesSource !== 'osm') s.namesSource = 'kartverket';
  if (saved.showIslands === false && !('showFjords' in saved)) {
    s.showFjords = s.showSounds = s.showLakes = s.showCoast = false;
  }
  delete s.includeUnnamed;
  if (!('showNameEdges' in saved)) s.showTrafficEdges = false;
  delete s.photoTerrain;            // the 3D view is always photo-like now
  return s;
}

export function saveSettings() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); }
  catch (_) { /* non-fatal */ }
}
