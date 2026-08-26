// ---------------------------------------------------------------------------
// SkylineAR configuration
// ---------------------------------------------------------------------------

// Elevation raster: "Terrarium" PNG tiles from the AWS Open Data terrain set
// (Mapzen heritage; SRTM/NED/GMTED/ETOPO composites). No key, CORS enabled.
// elevation_m = (R * 256 + G + B / 256) - 32768
export const TILE_URL = (z, x, y) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

// Peak database: OpenStreetMap via Overpass (first endpoint that answers wins)
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

// Cache API bucket for offline terrain tiles. Keep in sync with sw.js
// (the service worker is a classic script and can't import this module).
export const TILE_CACHE_NAME = 'skylinear-tiles-v1';

// Earth radius inflated for standard atmospheric refraction (k = 0.13):
// light bends slightly around the Earth, so distant peaks sit a bit higher
// than flat geometry predicts.
export const EFFECTIVE_EARTH_RADIUS = 6371000 / (1 - 0.13); // ≈ 7,323,000 m

export const EYE_HEIGHT_M = 2;          // observer eyes above the DEM surface
export const AZ_STEP_DEG = 0.5;         // horizon angular resolution (720 rays)
export const MAX_TILES = 450;           // hard safety cap on downloads
export const BAND_FRACTIONS = [0.1, 0.3, 0.6, 1.0]; // distance bands of maxDist

// Zoom by distance: fine mesh close by, coarser far away (keeps tile count sane)
export function zoomForDistance(d) {
  if (d < 8000) return 12;   // ~30 m/px at mid latitudes
  if (d < 30000) return 11;
  return 10;                 // ~70 m/px — plenty for a 40 km silhouette
}

// ---------------------------------------------------------------------------
// User settings (persisted when the browser allows it)
// ---------------------------------------------------------------------------
const DEFAULTS = {
  maxDist: 50000,      // metres
  vFovDeg: 62,         // vertical field of view; pinch to calibrate
  showLabels: true,
  showRidges: true,
  includeUnnamed: false,
  lastLat: null,
  lastLon: null,
};

const LS_KEY = 'skylinear.settings.v1';

export const settings = loadSettings();

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch (_) { /* private mode etc. — run on defaults */ }
  return { ...DEFAULTS };
}

export function saveSettings() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); }
  catch (_) { /* non-fatal */ }
}
