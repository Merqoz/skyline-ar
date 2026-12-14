// ---------------------------------------------------------------------------
// SkylineAR — main orchestrator.
//
// Flow:  start screen → permissions → load terrain (progress) → live view.
// Two modes share the same terrain engine and renderer:
//   AR      — camera feed behind the canvas, device sensors drive the view
//   virtual — synthetic panorama, drag/pinch drives the view
// ---------------------------------------------------------------------------

import { EYE_HEIGHT_M, FALLBACK_TILE_HOST, PEAK_CACHE_AREAS, TILE_CACHE_NAME, settings, saveSettings, zoomForDistance } from './config.js';
import { DEG, RAD, bearing, cardinal, clamp, destPoint, fmtDist, fmtElev, haversine, wrap360 } from './geo.js';
import { TileStore } from './elevation.js';
import { computeHorizon, horizonAngleAt, planTiles, pickPoint } from './horizon.js';
import { annotatePeaks, PeakCache, dropOldPeakCaches } from './peaks.js';
import { OverpassClient } from './overpass.js';
import { fetchNames } from './names.js';
import { SummitPack } from './peakpack.js';
import { PlacePack } from './placepack.js';
import { annotatePlaces, PLACE_MARGIN_M } from './placenames.js';
import { PhotoView } from './photoview.js';
import { OrientationTracker, VirtualOrientation, LocationTracker } from './sensors.js';
import { Camera } from './camera.js';
import { Renderer, projectSkylinePoints } from './renderer.js';
import { captureFrame, detectSkyline, skylineColumns, solveAlignment } from './align.js';
import { declination, modelValidity } from './geomagnetic.js';
import { sunPosition, sunPath, sunlitIntervals, terrainSunEvents, startOfLocalDay } from './sun.js';
import { PoiStore, annotatePois } from './poi.js';
import { sampleProfile } from './profile.js';
import { TrafficFeed, placeTraffic } from './traffic.js';
import {
  peakSubject, placeSubject, poiSubject, ridgeSubject, situation, peekLine, peekFigures, relativeHeight, facts,
  sightCaption, fmtCoords, fmtHeight, otherNames, osmUrl, geonamesUrl, wikipediaUrl, shareLink, shareText, prominenceLine,
  lightAt, lightSummary, clockMinutes,
  trafficSubject, trafficDetail, trafficLinks, trafficSource, compassWords, fmtKm,
} from './details.js';
import { Minimap } from './minimap.js';
import { DevMap, outsideBox } from './devmap.js';
import { GlDevMap, hasWebGL, loadMapLibre } from './devmap-gl.js';
import { PlaceSearch, searchTrouble } from './places.js';
import { UI } from './ui.js';

const $ = (id) => document.getElementById(id);

const ui = new UI();
const canvas = $('view');
const renderer = new Renderer(canvas);
const minimap = new Minimap($('map'));
// The big map draws from the same elevation mirror the skyline chose.
const terrainMap = new DevMap($('devMapCanvas'), {
  tileUrl: (z, x, y) => (store.host ?? FALLBACK_TILE_HOST)(z, x, y),
});
let devMap = terrainMap;     // becomes the detailed map on first opening, where it can run
const pois = new PoiStore();
const store = new TileStore();

// Live aircraft and ships, through the user's own relay (traffic.js).
const traffic = new TrafficFeed();
traffic.onChange = () => { showTrafficStatus(); invalidate(); };
const TRAFFIC_FRAME_MS = 250;     // moving targets redraw at 4 fps when nothing else does

/** Terrain height for placing a ship on a lake or a plane on its airfield. */
const groundAt = (lat, lon, dist) => store.trySample(lat, lon, zoomForDistance(dist));
/** Where a target has been since the view opened: the line drawn behind it. */
const trailOf = (id) => traffic.trailOf(id);
const camera = new Camera($('cam'));
const location = new LocationTracker();

const app = {
  mode: null,            // 'ar' | 'virtual'
  running: false,
  tracker: null,         // OrientationTracker | VirtualOrientation
  dragLook: false,       // true when drags steer the view (virtual / no sensors)
  horizon: null,
  rawPeaks: null,
  pos: null,             // { lat, lon }
  gpsAccuracy: null,
  raf: 0,
  cardArmedAt: 0,         // no peeks until the view has settled after start
  lastResult: null,
  hintShown: false,
  starting: false,
  epoch: 0,              // bumped whenever a load is superseded or cancelled
  abort: null,           // AbortController for the in-flight terrain load
  wakeLock: null,
  peakArea: null,        // { lat, lon, radius, unnamed } the peak list covers
  peakInfo: null,        // where the names came from, for Settings
  namesAttempts: 0,      // requests the name servers turned away since names last came (or ⟳)
  namesNext: null,       // the area to ask about next (one waits; the newest wins)
  namesAsking: null,     // the area being asked about now
  namesTrouble: null,    // { error, kind, retryAt, saved, missing } when they did not answer
  packTrouble: null,     // { error, kind } when the summit pack could not be read
  placePackTrouble: null, // … and the place pack
  namesTold: false,      // a toast about it has been shown (once per round)
  namesRetryTimer: 0,
  rawPlaces: null,       // towns and water names for the circle in placeArea
  placeGen: 0,           // newest place re-test; older ones give way
  noGpsHold: false,      // tracking without GPS: GPS positions no longer move the view
  busy: false,           // a recompute is running
  moveKeys: new Set(),
  sunTime: null,         // null = follow the clock; otherwise a chosen moment
  sunTimer: 0,
  placing: false,
  peek: null,            // subject under the crosshair (details.js)
  peekTimer: 0,
  detail: null,          // subject of the open card
  detailAbort: null,
  lightCache: new Map(), // subject + day → sunlight worked out from there
  pendingLook: null,     // face this bearing when the next 3D view opens
  trafficAt: 0,          // when moving traffic was last redrawn
  peekAt: 0,             // when the peek's figures were last refreshed
  swingRaf: 0,
  devPos: false,         // camera view standing at a map marker instead of the GPS fix
  gpsFix: null,          // the last GPS position heard, for "Back to GPS"
};

// Track without GPS (js/nogps/): the loaded module, its map layers, and who
// wants GPS positions while it holds them back. Wired further down.
const noGps = { handle: null, loading: null, layers: null, gpsListeners: new Set() };

// ?debug exposes the internals to the console (and to automated tours).
if (new URLSearchParams(window.location.search).has('debug')) {
  window.__skylinear = { app, renderer, ui, settings, traffic, noGps };
  Object.defineProperty(window.__skylinear, 'devMap', { get: () => devMap });   // whichever map is in use
}

// Render-on-change: the loop only redraws when the view moved or something
// below called invalidate(). Cuts battery drain massively on a still phone.
let needsRedraw = true;
const invalidate = () => { needsRedraw = true; };

// Canvas text only picks up a web font once it has loaded; ask for the faces
// the renderer uses up front and redraw the moment they arrive.
if (document.fonts?.load) {
  Promise.all([
    document.fonts.load('700 13px Archivo'),
    document.fonts.load('600 12px Archivo'),
    document.fonts.load('500 11px "Martian Mono"'),
  ]).then(() => invalidate()).catch(() => {});
}

// ===========================================================================
// Start screen wiring
// ===========================================================================

initFromUrlAndSettings();

$('btnUseGPS').onclick = async () => {
  ui.setLocStatus('locating…');
  try {
    const p = await location.getOnce();
    $('inLat').value = p.coords.latitude.toFixed(5);
    $('inLon').value = p.coords.longitude.toFixed(5);
    app.gpsAccuracy = p.coords.accuracy;
    ui.setLocStatus(`±${Math.round(p.coords.accuracy)} m fix`, true);
  } catch (e) {
    ui.setLocStatus('no fix');
    ui.toast(e.message, { error: true });
  }
};

// A known-good viewpoint, so the app can be tried indoors before trusting
// it on a summit: Åndalsnes, ringed by the Romsdalen walls.
$('btnExample').onclick = () => {
  $('inLat').value = '62.56750';
  $('inLon').value = '7.68700';
  ui.setLocStatus('Åndalsnes, Romsdalen', true);
};

$('btnAR').onclick = () => startSession('ar');
$('btnVirtual').onclick = () => startSession('virtual');

// HUD buttons
$('btnSettings').onclick = () => ui.toggleSettings();
$('btnAlign').onclick = () => autoAlign();
$('btnExit').onclick = () => stopSession();
$('btnResetCal').onclick = () => resetAlignment();
$('btnRefresh').onclick = () => { if (app.pos) loadTerrain(app.pos.lat, app.pos.lon); };

ui.onCancelLoad = () => cancelLoading();
ui.onTrueNorthChanged = () => { applyDeclination(); invalidate(); };
ui.onSunToggled = () => updateSun({ full: true });
ui.onSunNow = () => { app.sunTime = null; updateSun(); };
ui.onTimeScrubbed = (minutes) => {
  const d = startOfLocalDay(sunMoment());
  d.setMinutes(minutes);
  app.sunTime = d;
  updateSun();
};
ui.onMapToggled = () => syncMapChrome();
ui.onEyeChanged = () => queueRecompute({ why: 'eye' }, 160);
ui.onViewDistChanged = () => {
  if (app.running && app.pos) {
    traffic.setArea(app.pos.lat, app.pos.lon, settings.maxDist / 1000);
    loadTerrain(app.pos.lat, app.pos.lon);
  }
};
ui.onSettingsChanged = (what) => {
  ui.syncFov();
  syncSideNotes();
  invalidate();
  if (what === 'peaks' && app.horizon && app.pos) {
    // Unnamed tops are only fetched when asked for.
    if (peaksCover(app.pos.lat, app.pos.lon)) reAnnotatePeaks();
    else loadNames(app.pos.lat, app.pos.lon, { settle: true });
  }
  if (what === 'places' && app.horizon && app.pos) {
    if (!placesWanted()) { renderer.setPlaces([]); invalidate(); }
    else if (placesCover(app.pos.lat, app.pos.lon)) reAnnotatePlaces().catch(() => {});
    else loadNames(app.pos.lat, app.pos.lon, { settle: true });
    showPeakStatus();
  }
};

function initFromUrlAndSettings() {
  const q = new URLSearchParams(window.location.search);
  const lat = q.get('lat') ?? settings.lastLat;
  const lon = q.get('lon') ?? settings.lastLon;
  if (lat != null) $('inLat').value = lat;
  if (lon != null) $('inLon').value = lon;
  if (lat != null && lon != null) ui.setLocStatus('saved position', true);
  // A shared link faces whatever the sender was looking at.
  const look = Number(q.get('look'));
  if (q.has('look') && Number.isFinite(look)) app.pendingLook = wrap360(look);
  if (q.get('virtual') === '1' && lat != null && lon != null) {
    startSession('virtual');
  }
}

function readManualCoords() {
  const lat = parseFloat($('inLat').value.replace(',', '.'));
  const lon = parseFloat($('inLon').value.replace(',', '.'));
  if (Number.isFinite(lat) && Number.isFinite(lon) &&
      Math.abs(lat) <= 85 && Math.abs(lon) <= 180) return { lat, lon };
  return null;
}

// ===========================================================================
// Session lifecycle
// ===========================================================================

async function startSession(mode) {
  if (app.starting || app.running) return;   // ignore a double tap
  app.starting = true;
  app.mode = mode;
  // Must be reset per session: a previous virtual run leaves this true, which
  // would send AR calibration drags to a tracker that has no heading field.
  app.dragLook = (mode === 'virtual');
  $('btnAlign').classList.toggle('hidden', mode !== 'ar');
  // In camera view the viewpoint is wherever you physically stand: a
  // left-over flying height from a virtual session would slide the whole
  // contour off the real ridges.
  if (mode === 'ar' && settings.eyeOffset !== 0) {
    settings.eyeOffset = 0;
    ui.syncEye();
    saveSettings();
  }
  ui.setExploreEnabled(mode === 'virtual');
  ui.showProgress(mode === 'ar' ? 'Waking sensors…' : 'Preparing panorama…');

  try {
    // --- orientation + camera (AR only; both need the user-gesture chain) ---
    if (mode === 'ar') {
      const tracker = new OrientationTracker();
      try {
        await tracker.requestPermission();
        tracker.start();
      } catch (e) {
        ui.toast(e.message ?? 'Motion sensors unavailable.', { error: true });
      }
      app.tracker = tracker;

      ui.progress('Starting camera…', 0.05, '');
      try {
        await camera.start();
        autoFov();
      } catch (e) {
        ui.toast(`${e.message} Continuing without camera.`, { error: true, ttl: 6000 });
      }
    } else {
      app.tracker = new VirtualOrientation();
    }

    // --- position ---
    ui.progress('Getting your position…', 0.08, '');
    let pos = readManualCoords();
    if (!pos) {
      try {
        const p = await location.getOnce();
        pos = { lat: p.coords.latitude, lon: p.coords.longitude };
        app.gpsAccuracy = p.coords.accuracy;
      } catch (e) {
        ui.toast(e.message, { error: true, ttl: 7000 });
        abandonStart();
        return;
      }
    }
    app.pos = pos;
    settings.lastLat = pos.lat.toFixed(5);
    settings.lastLon = pos.lon.toFixed(5);
    saveSettings();

    // --- terrain ---
    const horizon = await loadTerrain(pos.lat, pos.lon);
    if (!horizon) { abandonStart(); return; }   // cancelled or superseded

    // --- go live ---
    app.running = true;
    app.cardArmedAt = performance.now() + 2000;
    ui.showHUD();
    startLoop();
    startGestures();
    startMapGestures();
    syncMapChrome();
    startSunClock();
    updateSun({ full: true });
    refreshPois().catch(() => {});
    traffic.setArea(pos.lat, pos.lon, settings.maxDist / 1000);
    traffic.start();

    if (mode === 'ar') {
      location.watch(onPositionUpdate);
      keepAwake();
      setTimeout(checkSensorReality, 1600);
      if (!app.hintShown) {
        $('hint').textContent = 'Line the contour up with the real ridge — drag it, or tap the snap button · pinch to match zoom';
        ui.hint(true); app.hintShown = true; setTimeout(() => ui.hint(false), 9000);
      }
    }
  } catch (e) {
    console.error(e);
    ui.toast(`Could not start: ${e.message ?? e}`, { error: true, ttl: 8000 });
    abandonStart();
  } finally {
    app.starting = false;
  }
}

/** Back out of a half-started session without leaving the camera running. */
function abandonStart() {
  camera.stop();
  location.stop();
  releaseWake();
  if (app.tracker instanceof OrientationTracker) app.tracker.stop();
  app.tracker = null;
  ui.showStart();
}

function stopSession() {
  app.running = false;
  closeDevMap();
  app.devPos = false;
  noGps.handle?.tracker.stop();
  traffic.stop();
  renderer.traffic = [];
  app.epoch++;
  app.abort?.abort(new Error('session ended'));
  app.abort = null;
  releaseWake();
  cancelAnimationFrame(app.raf);
  camera.stop();
  location.stop();
  if (app.tracker instanceof OrientationTracker) app.tracker.stop();
  app.tracker = null;
  app.horizon = null;
  app.rawPeaks = null;
  app.peakArea = null;
  // A question already sent is left to finish (its answer is saved for
  // next time): giving up on it would not stop the server, only waste it.
  app.namesNext = null;
  clearTimeout(app.namesRetryTimer);
  app.namesTrouble = null;
  app.namesTold = false;
  app.packTrouble = null;
  app.placePackTrouble = null;
  app.rawPlaces = null;
  app.placeArea = null;
  renderer.setPlaces([]);
  renderer.selectedPlaceId = null;
  app.namesAttempts = 0;
  renderer.setHorizon(null);
  renderer.setPeaks([]);
  renderer.setSun(null);
  renderer.setPois([]);
  renderer.selectedPoiId = null;
  setPlacing(false);
  ui.closePoiEditor();
  clearInterval(app.sunTimer);
  app.sun = null;
  app.sunTime = null;
  ui.setSunState({ visible: false });
  app.lastResult = null;
  ui.closeDetail();
  clearPeek();
  ui.toggleSettings(false);
  ui.setCancelVisible(false);
  syncMapChrome();
  ui.showStart();
}

/** Abort a terrain load from the progress screen and go back to the start. */
function cancelLoading() {
  app.epoch++;
  app.abort?.abort(new DOMException('cancelled', 'AbortError'));
  app.abort = null;
  if (app.running) { ui.setCancelVisible(false); ui.showHUD(); }
  else { ui.setCancelVisible(false); abandonStart(); }
}

// ---- screen wake lock: standing outdoors, the screen must not sleep -------
async function keepAwake() {
  try { app.wakeLock = await navigator.wakeLock?.request('screen') ?? null; }
  catch { /* unsupported or denied — not fatal */ }
}
function releaseWake() {
  try { app.wakeLock?.release(); } catch { /* ignore */ }
  app.wakeLock = null;
}

/**
 * Set the field of view from the camera's own frame geometry, unless the
 * user has already calibrated it by hand. Re-run on rotation, because the
 * cover-crop (and therefore the visible FOV) changes with screen shape.
 */
function autoFov() {
  if (settings.fovCalibrated || !camera.stream) return;
  const f = camera.estimateFov(canvas.clientWidth, canvas.clientHeight);
  if (f && f > 25 && f < 100) {
    settings.vFovDeg = Math.round(f * 10) / 10;
    ui.syncFov();
    saveSettings();
    invalidate();
  }
}

/**
 * Where a view that cannot know where you point opens: the direction asked
 * for (a shared link, "stand on top"), else the most dramatic part of the
 * skyline — level with the ridges, so their names are on screen.
 */
function faceOpeningView(tracker, horizon) {
  if (app.pendingLook != null) {
    const az = app.pendingLook;
    app.pendingLook = null;
    tracker.heading = az;
    tracker.pitch = clamp(horizonAngleAt(horizon, az) * 0.6, -6, 12);
    return;
  }
  let best = 0;
  for (let i = 0; i < horizon.n; i++) if (horizon.skyline[i] > horizon.skyline[best]) best = i;
  tracker.heading = best * horizon.azStep;
  tracker.pitch = clamp(horizon.skyline[best] * 0.5, 0, 12);
}

/** Desktop / sensor-less fallback: keep AR visuals, steer by dragging. */
function checkSensorReality() {
  const t = app.tracker;
  if (!(t instanceof OrientationTracker) || !app.running) return;
  if (!t.hasEvent) {
    const v = new VirtualOrientation();
    // No reading ever came, so the tracker's "aim" is only its resting
    // pose (straight down). Carrying that over opened laptops on the ground
    // with every name off the top of the screen; open on the skyline instead.
    if (app.horizon) faceOpeningView(v, app.horizon);
    else { v.heading = 0; v.pitch = 2; }
    app.tracker = v;
    app.dragLook = true;
    invalidate();
    ui.toast('No motion sensors detected — drag to look around.', { ttl: 6000 });
  } else if (!t.absolute) {
    ui.toast('Compass not available — drag sideways until the contour matches.', { ttl: 7000 });
  }
}

// ===========================================================================
// Terrain + peaks
// ===========================================================================

async function loadTerrain(lat, lon) {
  const myEpoch = ++app.epoch;
  app.abort?.abort(new Error('superseded'));
  const ac = new AbortController();
  app.abort = ac;
  const stale = () => myEpoch !== app.epoch;

  const wasRunning = app.running;
  ui.showProgress('Looking up the elevation service…');
  ui.setCancelVisible(true);

  store.clearFailed();                     // give bad tiles another chance on ⟳
  const failedBefore = store.failedCount;

  try {
    // Download every tile the ray-march will touch, in parallel, before it
    // starts. Fetching lazily mid-march serialises ~100 round trips.
    const plan = planTiles(lat, lon, settings.maxDist);
    await store.prefetch(plan, (done, total) => {
      const pct = total ? done / total : 1;
      ui.progress(done >= total && total ? 'Terrain ready…' : 'Downloading terrain…',
        0.04 + pct * 0.55,
        total ? `${done} / ${total} tiles` : 'already cached');
    }, ac.signal);
    if (stale()) return null;

    const horizon = await computeHorizon(store, lat, lon, settings.maxDist, {
      eyeHeight: EYE_HEIGHT_M + settings.eyeOffset,
      onProgress: (f) => ui.progress('Tracing the skyline…', 0.6 + f * 0.4, null),
      signal: ac.signal,
    });
    if (stale()) return null;

    app.horizon = horizon;
    app.pos = { lat, lon };
    ui.closeDetail();
    clearPeek();
    renderer.setHorizon(horizon);
    renderer.setPeaks([]);
    applyDeclination();
    updateSun({ full: true });
    refreshPois(myEpoch).catch(() => {});
    invalidate();

    const failedNow = store.failedCount - failedBefore;
    if (failedNow > 2) {
      ui.toast(
        `${failedNow} elevation tiles didn't load — parts of the contour may be flat or missing. Tap ⟳ to retry.`,
        { error: true, ttl: 8000 });
    }

    // Face the most dramatic direction first in virtual mode — or, after
    // "stand on top" or a shared link, the direction asked for.
    if (app.tracker instanceof VirtualOrientation) faceOpeningView(app.tracker, horizon);

    ui.setCancelVisible(false);
    if (wasRunning) ui.showHUD();

    // Names load in the background — the contour never waits for them.
    // A fresh start (or ⟳) also starts the count of tries again.
    loadNames(lat, lon, { user: true });
    // Names already in hand (⟳ where you stand) are tested from the new contour.
    if (app.rawPeaks) reAnnotatePeaks().catch(() => {});
    if (app.rawPlaces && placesWanted()) reAnnotatePlaces().catch(() => {});
    return horizon;
  } catch (e) {
    if (e?.name === 'AbortError' || stale()) return null;
    throw e;
  }
}

// ---- names: summits, small tops, towns and the names on the water --------------
//
// Saved answers come first (instant, and offline): one younger than two
// months is used as it is; an older one is shown while a fresh one is had.
// Then the summit pack, if one is set up (peakpack.js: static files, no
// rate limits). Then one question per area to the Overpass servers for
// whatever is still missing — places, unnamed tops, or everything when
// there is no pack — through overpass.js, which keeps it polite: one at a
// time, at least 30 s of quiet after a server says it is busy, waits that
// survive a reload, a daily cap.
//
// While you move, the list in hand is re-tested from where you are
// (recomputeView); a new question goes only when you leave the circle it
// covers — and then only after you have settled for a moment, so jumping
// about the map asks once, for where you stop.

const overpass = new OverpassClient();
const summitPack = new SummitPack();
const placePack = new PlacePack();
const peakCache = new PeakCache({ max: PEAK_CACHE_AREAS });           // up to 1.15: summits alone
const placeCache = new PeakCache({ kind: 'places', max: PEAK_CACHE_AREAS });
const namesCache = new PeakCache({ kind: 'names', max: PEAK_CACHE_AREAS });     // summits, asked without places
const namesPCache = new PeakCache({ kind: 'namesp', max: PEAK_CACHE_AREAS });   // summits and places, one answer
dropOldPeakCaches().catch(() => {});
const NAMES_SETTLE_MS = 1500;    // after a move, wait this long for the next one
const NAMES_ATTEMPTS = 6;        // requests turned away (about 3 per server, at their pace) before only a move or ⟳ asks

/** The circle the names are fetched for: a margin past the view, to walk in. */
const peakRadius = () => Math.min(100000, settings.maxDist + 10000);

/** Does the list in hand cover the view from (lat, lon)? */
function peaksCover(lat, lon) {
  return !!app.rawPeaks && circleCovers(app.peakArea, lat, lon);
}

function usePeakAnswer(ans, { saved }) {
  app.rawPeaks = ans.peaks;
  app.peakArea = { lat: ans.lat, lon: ans.lon, radius: ans.radius, unnamed: ans.unnamed };
  const named = ans.peaks.reduce((n, p) => n + (p.name ? 1 : 0), 0);
  app.peakInfo = { named, total: ans.peaks.length, source: ans.source, at: ans.at, saved, error: null };
  showPeakStatus();
}

/** Does an answer (or a question under way) for this circle cover the view from (lat, lon)? */
function circleCovers(c, lat, lon) {
  return !!c && (c.unnamed || !settings.includeUnnamed) &&
    haversine(c.lat, c.lon, lat, lon) + settings.maxDist <= c.radius + 250;
}

/** Everything wanted for the view from (lat, lon) is in hand. */
const namesCover = (lat, lon) => peaksCover(lat, lon) && (!placesWanted() || placesCover(lat, lon));

/** A question (asked or about to be) answers the view from (lat, lon). */
const askCovers = (w, lat, lon) => !!w && circleCovers(w, lat, lon) &&
  (!placesWanted() || (w.places && placeCircleCovers(w, lat, lon)));

/**
 * Ask for the names around (lat, lon) — unless what is in hand, or a
 * question already on its way, covers the view from there.
 *   settle  wait NAMES_SETTLE_MS first: a move may be followed by another
 *   user    a tap (⟳, a fresh start): the count of tries starts again
 */
function loadNames(lat, lon, { settle = false, user = false } = {}) {
  if (user) { app.namesAttempts = 0; app.namesTold = false; }
  if (namesCover(lat, lon)) return;
  if (askCovers(app.namesAsking, lat, lon) || askCovers(app.namesNext, lat, lon)) return;
  app.namesNext = {
    lat, lon, radius: peakRadius(), unnamed: !!settings.includeUnnamed, places: placesWanted(),
    notBefore: settle ? Date.now() + NAMES_SETTLE_MS : 0,
  };
  pumpNames();
}

/** One question at a time; while one is out, only the newest wish waits behind it. */
async function pumpNames() {
  if (app.namesPumping) return;
  app.namesPumping = true;
  try {
    while (app.namesNext) {
      const w = app.namesNext;
      const wait = w.notBefore - Date.now();
      if (wait > 0) {
        await new Promise(r => setTimeout(r, wait));
        if (app.namesNext !== w) continue;             // moved again meanwhile
      }
      app.namesNext = null;
      // (The view may still be starting: only a move away drops the question.)
      if (app.pos && !askCovers(w, app.pos.lat, app.pos.lon)) continue;
      app.namesAsking = w;
      try { await namesFor(w); } finally { app.namesAsking = null; }
    }
  } finally {
    app.namesPumping = false;
  }
}

/**
 * The saved answer for a question, if one covers it — from 1.16 on one per
 * area, before that two. When places are wanted, an answer with summits
 * alone (the pack's, kept while the places could not be had) still serves
 * the summits.
 */
async function savedNames(w) {
  const shift = { maxShift: PLACE_MARGIN_M - 250 };
  const tries = w.places ? [[namesPCache, shift], [namesCache, {}]] : [[namesCache, {}], [namesPCache, {}]];
  for (const [cache, extra] of tries) {
    const a = await cache.find({ ...w, ...extra }).catch(() => null);
    if (a) return { ...a, withPlaces: cache === namesPCache };
  }
  const pk = await peakCache.find(w).catch(() => null);
  if (!pk) return null;
  if (!w.places) return { ...pk, places: [], withPlaces: false };
  const pl = await placeCache.find({ ...w, unnamed: false, ...shift }).catch(() => null);
  if (!pl) return null;
  return { ...pk, places: pl.places, withPlaces: true, fresh: pk.fresh && pl.fresh,
    radius: Math.min(pk.radius, pl.radius), at: Math.min(pk.at, pl.at) };
}

/** Is an answer still of use where the view now is? */
const answerUseful = (ans) => app.running && app.pos && circleCovers(ans, app.pos.lat, app.pos.lon);

/** Put an answer up: its summits (unless `peaks` is false: none came) and, if it has them, its places. */
async function useNames(ans, { saved, peaks = true }) {
  if (peaks) usePeakAnswer(ans, { saved });
  if (ans.withPlaces) usePlaceAnswer(ans, { saved });
  await Promise.all([reAnnotatePeaks(), reAnnotatePlaces()]);
}

/** Read one of our own packs; null when there is none or it could not be read (Overpass is asked instead). */
async function fromPack(pack, read, troubleKey) {
  if (!pack.enabled) return null;
  try {
    const ans = await read();
    app[troubleKey] = null;
    return ans;
  } catch (e) {
    // Looked for beside the app and not there: the usual case, not trouble.
    if (pack.quietAbsence(e)) { app[troubleKey] = null; return null; }
    console.warn(`[SkylineAR] ${pack.what}:`, e?.message ?? e);
    app[troubleKey] = { error: e?.message ?? String(e), kind: e?.kind ?? 'failed' };
    return null;
  }
}
const packSummits = (w) => fromPack(summitPack, () => summitPack.summits(w), 'packTrouble');
const packPlaces = (w) => fromPack(placePack, () => placePack.places(w), 'placePackTrouble');

/** Summits and places from our packs and the rest from the servers, as one answer for the circle `w`. */
function joinNames(w, summits, places, rest) {
  if (!summits && !places) return rest;
  const parts = [summits, places, rest].filter(Boolean);
  const seen = new Set((summits?.peaks ?? []).map(p => p.id));
  const restPeaks = (rest?.peaks ?? []).filter(p => !seen.has(p.id));
  return {
    peaks: summits ? summits.peaks.concat(restPeaks) : restPeaks,
    places: places ? places.places : rest?.withPlaces ? rest.places : [],
    withPlaces: !!w.places && (!!places || !!rest?.withPlaces),
    source: summits?.source ?? rest?.source ?? '',
    placeSource: places?.source ?? rest?.source,
    lat: w.lat, lon: w.lon,
    radius: Math.min(...parts.map(a => a.radius)),
    unnamed: !!rest?.unnamed,
    at: Math.min(...parts.map(a => a.at ?? Date.now())),
  };
}

async function namesFor(w) {
  clearTimeout(app.namesRetryTimer);
  const complete = (a) => a.withPlaces || !w.places;
  const saved = await savedNames(w);
  const savedOk = !!saved && answerUseful(saved);
  if (savedOk) {
    const done = saved.fresh && complete(saved);
    if (done) { app.namesAttempts = 0; app.namesTrouble = null; app.namesTold = false; }
    await useNames(saved, { saved: true });
    if (done) return;                        // nothing to ask: the servers are not troubled at all
  }
  // Our own packs first, for exactly this circle: the summits (OpenStreetMap)
  // and the places (GeoNames). (A saved answer is used only whole: its
  // circle is not this one.)
  const [summits, places] = await Promise.all([packSummits(w), w.places ? packPlaces(w) : null]);
  // The servers are asked only for what is still missing — often nothing.
  const ask = {
    ...w,
    summits: summits ? (w.unnamed ? 'unnamed' : 'none') : (w.unnamed ? 'all' : 'named'),
    places: !!w.places && !places,
  };
  let rest = null;
  if (ask.summits !== 'none' || ask.places) {
    try {
      rest = await fetchNames(overpass, ask);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      if (summits || places) {
        // What the packs gave goes up while the rest waits; the summits are
        // kept, so a walk back finds them.
        const part = joinNames(w, summits, places, null);
        if (summits) (part.withPlaces ? namesPCache : namesCache).put(part).catch(() => {});
        if (app.running && app.pos && circleCovers({ ...part, unnamed: true }, app.pos.lat, app.pos.lon)) {
          await useNames(part, { saved: false, peaks: !!summits });
        }
      }
      const missing = !summits ? (places || savedOk ? 'peaks' : 'names') : ask.places ? 'places' : 'unnamed';
      namesTrouble(e, { saved: savedOk && complete(saved), missing });
      return;
    }
  }
  const ans = joinNames(w, summits, places, rest);
  app.namesAttempts = 0;
  app.namesTrouble = null;
  app.namesTold = false;
  // Saved either way: a later visit, or a walk back, finds it at once.
  (ans.withPlaces ? namesPCache : namesCache).put(ans).catch(() => {});
  if (!answerUseful(ans)) return;
  await useNames(ans, { saved: false });
}

/** "14:05", or "01:00 tomorrow" — when the next question may go. */
const clock = (t) => {
  const d = new Date(t);
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${hm} tomorrow`;
};

/**
 * The servers would not answer, or asked for a pause: say so, and ask again
 * when they allow it — until NAMES_ATTEMPTS requests in a row were turned
 * away. A question held back here (a pause still running, or the day's
 * questions used up) cost the servers nothing and is not counted.
 */
const MISSING = {
  names: { what: 'Names', also: '' },
  peaks: { what: 'Peak names', also: ' — peak names are missing' },
  places: { what: 'Town and island names', also: ' — town and island names are missing' },
  unnamed: { what: 'Unnamed tops', also: ' — unnamed tops are missing' },
};

function namesTrouble(e, { saved, missing = 'names' }) {
  console.warn('[SkylineAR] names:', e?.message ?? e);
  const kind = e?.kind ?? 'failed';                 // 'failed' | 'resting' | 'cap'
  const retryAt = e?.retryAt ?? Date.now() + 60000;
  if (kind === 'failed') app.namesAttempts = (app.namesAttempts ?? 0) + Math.max(1, e?.asked ?? 1);
  const more = !saved && app.namesAttempts < NAMES_ATTEMPTS;
  app.namesTrouble = { error: e?.message ?? String(e), kind, retryAt: more ? retryAt : null, saved, missing };
  showPeakStatus();
  if (saved) return;                       // the saved names stay up; no hurry
  const tell = (msg, ttl) => { ui.toast(msg, { error: true, ttl }); app.namesTold = true; };
  // With some names up from our own packs, say only what is missing.
  const { what } = MISSING[missing] ?? MISSING.names;
  if (kind === 'cap') {
    if (!app.namesTold) tell(`Today’s questions to the name servers are used up — new places get ${missing === 'names' ? 'names' : what.toLowerCase()} from ${clock(retryAt)}. Places you have seen before keep theirs.`, 7000);
  } else if (!more) {
    tell(`${what} are still unavailable — the name servers are busy. Tap ⟳ later; places you have seen before keep their names.`, 7000);
    return;
  } else if (!app.namesTold) {
    tell(`${what} didn’t load — the name servers are busy. Asking again at ${clock(retryAt)}${missing === 'names' ? '; the contour works meanwhile' : ''}.`, 6000);
  }
  clearTimeout(app.namesRetryTimer);
  app.namesRetryTimer = setTimeout(() => {
    if (app.running && app.pos && !namesCover(app.pos.lat, app.pos.lon)) loadNames(app.pos.lat, app.pos.lon);
  }, Math.max(1000, retryAt - Date.now() + 500));
}

/** One line in Settings on where the names came from (or why they did not). */
function showPeakStatus() {
  const i = app.peakInfo;
  const T = app.namesTrouble;
  let text = '';
  if (i?.source) {
    const when = new Date(i.at);
    const today = new Date().toDateString() === when.toDateString();
    const stamp = today
      ? when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    text = `${i.named.toLocaleString('en-US').replace(/,/g, ' ')} named summits within ${Math.round((app.peakArea?.radius ?? 0) / 1000)} km, ` +
      `from OpenStreetMap via ${i.source}${i.saved ? `, saved ${stamp}` : ` at ${stamp}`}.`;
    if (T?.saved) text += ' A fresh copy could not be had just now.';
  }
  const pl = app.placeInfo;
  if (placesWanted() && pl?.count != null) {
    const from = /GeoNames/.test(pl.source ?? '') ? `, from ${pl.source}` : '';
    text += pl.count === 0 ? ` No towns, islands or fjords named around${from}.`
      : ` ${pl.count.toLocaleString('en-US').replace(/,/g, ' ')} ${pl.count === 1 ? 'name' : 'names'} of towns, islands and fjords around${from}.`;
  }
  if (T && !T.saved) {
    const missing = (MISSING[T.missing] ?? MISSING.names).also;
    text += T.kind === 'cap' ? ` Today’s questions to the name servers are used up${missing}.`
      : T.kind === 'resting' ? ` The name servers asked for a pause${missing}.`
      : ` The name servers did not answer (${T.error})${missing}.`;
    text += T.retryAt ? ` Asking again at ${clock(T.retryAt)}.` : ' Tap ⟳ to try again later.';
  }
  const P = app.packTrouble;
  if (P && summitPack.enabled) {
    text += ` The summit pack at ${summitPack.host()} could not be read (${P.error}), so the name servers were asked for the summits too.`;
  }
  const PP = app.placePackTrouble;
  if (PP && placePack.enabled && placesWanted()) {
    text += ` The place pack at ${placePack.host()} could not be read (${PP.error}), so the name servers were asked for the places too.`;
  }
  const st = overpass.state();
  text += ` ${st.count} of ${st.cap} questions to the name servers today (one per new area; answers are kept for two months).`;
  ui.setPeakStatus(text.trim());
}

// ---- town and water names --------------------------------------------------------
//
// Asked for with the summits, in the same question (names.js); fetched once
// for both switches, so turning one on is instant.

const placesWanted = () => settings.showTowns !== false || settings.showIslands !== false;

/**
 * Does a place answer (or a question under way) for this circle cover the
 * view from (lat, lon)? The small kinds — villages, islets — were asked for
 * only PLACE_MARGIN_M past where they are shown, so that is as far as the
 * centre may have moved.
 */
function placeCircleCovers(c, lat, lon) {
  if (!c) return false;
  const d = haversine(c.lat, c.lon, lat, lon);
  return d <= PLACE_MARGIN_M && d + settings.maxDist <= c.radius + 250;
}

function placesCover(lat, lon) {
  return !!app.rawPlaces && placeCircleCovers(app.placeArea, lat, lon);
}

function usePlaceAnswer(ans, { saved }) {
  app.rawPlaces = ans.places;
  app.placeArea = { lat: ans.lat, lon: ans.lon, radius: ans.radius };
  app.placeInfo = { count: ans.places.length, source: ans.placeSource ?? ans.source, at: ans.at, saved, error: null };
  showPeakStatus();
}

/** Test the place list in hand from the view as it now is. */
async function reAnnotatePlaces() {
  const horizon = app.horizon, raw = app.rawPlaces;
  if (!horizon) return;
  const gen = ++app.placeGen;
  if (!raw || !placesWanted()) { renderer.setPlaces([]); invalidate(); return; }
  const list = await annotatePlaces(raw, store, horizon, {
    towns: settings.showTowns !== false,
    sea: settings.showIslands !== false,
  });
  if (gen !== app.placeGen || horizon !== app.horizon || raw !== app.rawPlaces || !app.running) return;
  app.placeStats = { candidates: raw.length, visible: list.length };
  renderer.setPlaces(list);
  invalidate();
}

async function reAnnotatePeaks(epoch = app.epoch, { quiet = false } = {}) {
  const horizon = app.horizon, raw = app.rawPeaks;
  if (!horizon || !raw) return;
  const t0 = performance.now();
  const peaks = await annotatePeaks(raw, store, horizon, {
    includeUnnamed: settings.includeUnnamed,
    includeHills: settings.showHills !== false,
  });
  app.peakStats = { candidates: raw.length, visible: peaks.length, ms: Math.round(performance.now() - t0) };
  // Measured from a view (or with a list) that has since been replaced: the
  // newer run puts up its own result.
  if (horizon !== app.horizon || raw !== app.rawPeaks || !app.running) return;
  // A saved list refreshed from the network usually changes nothing: say
  // so only when the count does, or the view is new.
  const same = app.peakToast?.epoch === epoch && app.peakToast.count === peaks.length;
  renderer.setPeaks(peaks);
  invalidate();
  if (same || quiet) return;
  app.peakToast = { epoch, count: peaks.length };
  ui.toast(peaks.length
    ? `${peaks.length} visible peaks identified`
    : 'No named peaks in view from here', { ttl: 3000 });
}

function onPositionUpdate(p) {
  app.gpsAccuracy = p.coords.accuracy;
  app.gpsFix = { lat: p.coords.latitude, lon: p.coords.longitude };
  for (const cb of noGps.gpsListeners) {
    try { cb({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }); } catch { /* theirs */ }
  }
  // Standing at a map marker, or tracking without GPS: GPS must not pull the view back.
  if (!app.pos || app.devPos || app.noGpsHold || !app.running || app.mode !== 'ar') return;
  followGps(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
}

// The camera view follows you. Every GPS_FOLLOW_M (or twice the fix's own
// uncertainty, if that is worse) the contour, the names and the sun are
// worked out again from where you are — at most every GPS_FOLLOW_MIN_S, so
// a car on a motorway does not keep the phone busy.
const GPS_FOLLOW_M = 50;
const GPS_FOLLOW_MIN_S = 5;

function followGps(lat, lon, accuracy) {
  const moved = haversine(app.pos.lat, app.pos.lon, lat, lon);
  if (moved < Math.max(GPS_FOLLOW_M, 2 * (accuracy ?? 0))) return;
  const now = performance.now() / 1000;
  if (app.followAt && now - app.followAt < GPS_FOLLOW_MIN_S) return;
  app.followAt = now;
  recomputeView({ lat, lon, why: 'follow' });
}

// ===========================================================================
// Points of interest
// ===========================================================================

/** Re-test every saved point against the view from where we now stand. */
async function refreshPois(epoch = app.epoch) {
  ui.setPoiCount(pois.size);
  if (!app.horizon || !settings.showPois) { renderer.setPois([]); invalidate(); return; }
  const list = await annotatePois(pois.list(), store, app.horizon,
    { showHidden: settings.showHiddenPois });
  if (epoch !== app.epoch || !app.running) return;
  renderer.setPois(list);
  invalidate();
}

/** Arm or disarm the crosshair for dropping a new point. */
function setPlacing(on) {
  app.placing = on;
  renderer.placing = on;
  if (on) { ui.closeDetail(); clearPeek(); }
  $('btnAddPoi').classList.toggle('armed', on);
  ui.hint(on);
  if (on) {
    $('hint').textContent = app.mode === 'ar'
      ? 'Aim at the spot on the mountain and tap to mark it'
      : 'Tap the spot you want to mark — on the view or on the map';
  }
  invalidate();
}

/** Turn a point on screen into a place on the ground, and open the editor. */
function placeFromScreen(x, y) {
  if (!app.horizon || !app.lastResult) return false;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const focal = focalPx();
  const basis = app.tracker.getBasis();

  // Screen point → a direction in the world, through the same pinhole model
  // everything else is drawn with.
  const cx = (x - w / 2) / focal, cy = -(y - h / 2) / focal;
  const d = {
    x: basis.f.x + cx * basis.r.x + cy * basis.u.x,
    y: basis.f.y + cx * basis.r.y + cy * basis.u.y,
    z: basis.f.z + cx * basis.r.z + cy * basis.u.z,
  };
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const az = wrap360(Math.atan2(d.x / len, d.y / len) * RAD);
  const el = Math.asin(clamp(d.z / len, -1, 1)) * RAD;

  const hit = pickPoint(app.horizon, az, el);
  if (!hit) {
    ui.toast('That is sky — aim at the ground or a ridge.', { ttl: 3000 });
    return false;
  }
  openPoiDraft(hit);
  return true;
}

function openPoiDraft(hit, { title = '', kind = 'note' } = {}) {
  setPlacing(false);
  clearPeek();
  ui.openPoiEditor({
    lat: hit.lat, lon: hit.lon, elev: hit.elev, kind, title,
    where: `${fmtElev(hit.elev)} · ${fmtDist(hit.dist)} away · ${cardinal(hit.az)} ${Math.round(hit.az)}° · ${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)}`,
  });
}

function openPoiForEdit(p) {
  clearPeek();
  ui.openPoiEditor({
    id: p.id, lat: p.lat, lon: p.lon, elev: p.elev,
    title: p.title, note: p.note, kind: p.kind,
    where: `${p.elev != null ? fmtElev(p.elev) : '—'} · ${fmtDist(p.dist ?? 0)} away · ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`,
  }, { existing: true });
}

ui.onPoiSave = async (draft) => {
  const title = draft.title || 'Untitled';
  if (draft.id) pois.update(draft.id, { ...draft, title });
  else pois.add({ ...draft, title });
  if (pois.lastError) ui.toast(pois.lastError, { error: true, ttl: 7000 });
  ui.closePoiEditor();
  await refreshPois();
  ui.toast(draft.id ? 'Point updated' : `Marked “${title}”`, { ttl: 2500 });
};

ui.onPoiDelete = async (id) => {
  const p = pois.get(id);
  pois.remove(id);
  ui.closePoiEditor();
  renderer.selectedPoiId = null;
  await refreshPois();
  ui.toast(`Deleted “${p?.title ?? 'point'}”`, {
    actionLabel: 'Undo',
    action: async () => { if (p) { pois.add(p); await refreshPois(); } },
    ttl: 7000,
  });
};

ui.onPoisToggled = () => refreshPois();

ui.onPoiExport = () => {
  if (!pois.size) { ui.toast('Nothing to export yet.', { ttl: 2500 }); return; }
  const blob = new Blob([pois.exportJson()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `skylinear-points-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  ui.toast(`Exported ${pois.size} point${pois.size === 1 ? '' : 's'}.`, { ttl: 3000 });
};

ui.onPoiImport = async (file) => {
  try {
    const res = pois.importJson(await file.text());
    if (!res.ok) { ui.toast(res.error, { error: true, ttl: 5000 }); return; }
    await refreshPois();
    ui.toast(`Imported ${res.added} point${res.added === 1 ? '' : 's'}` +
      (res.skipped ? `, skipped ${res.skipped} already here` : ''), { ttl: 4000 });
  } catch (_) {
    ui.toast('Could not read that file.', { error: true, ttl: 4000 });
  }
};

$('btnAddPoi').onclick = () => {
  if (!app.horizon) { ui.toast('Wait for the terrain to load first.', { ttl: 2500 }); return; }
  if (app.placing) { setPlacing(false); return; }
  setPlacing(true);
};

// ===========================================================================
// The sun
// ===========================================================================

/** The moment the sun layer is showing: the real clock, or a scrubbed time. */
function sunMoment() {
  return app.sunTime ?? new Date();
}

/**
 * Recompute the sun layer. The track and the terrain crossings only change
 * when the day or the viewpoint does; the disc moves with the clock, so the
 * two are refreshed on different schedules.
 */
function updateSun({ full = false } = {}) {
  if (!app.pos) {
    renderer.setSun(null);
    renderer.skySun = null;
    ui.setSunState({ visible: false });
    return;
  }
  const when = sunMoment();
  const { lat, lon } = app.pos;
  // The sky takes its colour from the sun whether or not the sun's track is
  // being drawn — switching the layer off should not turn dusk into noon.
  renderer.skySun = sunPosition(when, lat, lon);
  renderer.skyDate = when;
  if (!settings.showSun) {
    renderer.setSun(null);
    ui.setSunState({ visible: false });
    invalidate();
    return;
  }

  if (full || !app.sun || !sameDay(app.sun.day, when)) {
    const path = sunPath(when, lat, lon, app.horizon, 10);
    const events = terrainSunEvents(when, lat, lon, app.horizon);
    app.sun = { day: startOfLocalDay(when), path, events };
  }
  app.sun.position = sunPosition(when, lat, lon);
  renderer.setSun(app.sun);

  ui.setSunState({
    visible: true,
    minutes: when.getHours() * 60 + when.getMinutes(),
    following: app.sunTime === null,
    events: app.sun.events,
  });
  invalidate();
}

const sameDay = (a, b) => a && b && startOfLocalDay(a).getTime() === startOfLocalDay(b).getTime();

/** Keep the disc honest while the clock runs. */
function startSunClock() {
  clearInterval(app.sunTimer);
  app.sunTimer = setInterval(() => {
    if (app.running && app.sunTime === null) updateSun();
  }, 30000);
}

/**
 * Set the compass correction for wherever we now are.
 *
 * Phone compasses report magnetic north. The terrain is computed in true
 * bearings, so without this the whole contour sits rotated by the local
 * declination — about 4° in Åndalsnes, 11° in Tromsø.
 */
function applyDeclination() {
  if (!(app.tracker instanceof OrientationTracker)) return;
  if (!settings.trueNorth || !app.pos) {
    app.tracker.declination = 0;
    ui.setDeclination(null);
    return;
  }
  const { valid } = modelValidity(new Date());
  if (!valid) {
    // Past the model's validity window the extrapolation drifts; say so
    // rather than applying a correction we can no longer stand behind.
    app.tracker.declination = 0;
    ui.setDeclination(null, 'magnetic model out of date');
    if (!app._declWarned) {
      app._declWarned = true;
      ui.toast('The magnetic model has expired, so the compass is uncorrected. Align by hand or with ⌖.',
        { error: true, ttl: 7000 });
    }
    return;
  }
  const d = declination(app.pos.lat, app.pos.lon, app.horizon?.obsGround ?? 0, new Date());
  app.tracker.declination = d;
  ui.setDeclination(d);
}

// ===========================================================================
// Moving the viewpoint
//
// The whole engine is "what is visible from this point", so walking somewhere
// else or rising into the air is just the same computation from new inputs.
// A full recompute is ~0.1–0.4 s, so it runs on release rather than live, and
// any older one in flight is abandoned.
// ===========================================================================

let moveTimer = 0;

/** Recompute the view from a new position and/or eye height. */
async function recomputeView({ lat, lon, eye, why } = {}) {
  if (!app.running || !app.pos) return;
  const target = { lat: lat ?? app.pos.lat, lon: lon ?? app.pos.lon };
  const eyeH = EYE_HEIGHT_M + (eye ?? settings.eyeOffset);

  const myEpoch = ++app.epoch;
  app.abort?.abort(new Error('superseded'));
  const ac = new AbortController();
  app.abort = ac;
  app.busy = true;

  try {
    const plan = planTiles(target.lat, target.lon, settings.maxDist);
    const fetched = await store.prefetch(plan, null, ac.signal);
    if (myEpoch !== app.epoch) return;
    if (fetched > 0 && why !== 'eye') ui.pill('loading terrain…');

    const horizon = await computeHorizon(store, target.lat, target.lon, settings.maxDist,
      { eyeHeight: eyeH, fast: true, signal: ac.signal });
    if (myEpoch !== app.epoch) return;

    app.horizon = horizon;
    app.pos = target;
    traffic.setArea(target.lat, target.lon, settings.maxDist / 1000);
    // Every card was measured from the old viewpoint — except while the view
    // follows you (GPS, or tracking without it) every few dozen metres,
    // where an open card should not snap shut each time.
    if (why !== 'track' && why !== 'follow') {
      ui.closeDetail();
      clearPeek();
    }
    renderer.setHorizon(horizon);
    minimap.pin = null;
    applyDeclination();
    updateSun({ full: true });
    refreshPois(myEpoch).catch(() => {});
    invalidate();

    // Peaks are positioned relative to the observer, so they must be
    // re-tested from here. When the list in hand stops short of the new
    // view, it is still re-tested at once — names measured from the old spot
    // would point at the wrong mountains until the new list arrives (or for
    // good, if the peak service is down) — and the new area is fetched.
    // Towns and water names likewise: re-tested from here at once, and
    // asked for again when the list in hand stops short of the new view.
    if (placesWanted()) reAnnotatePlaces().catch(() => {});
    if (!namesCover(target.lat, target.lon)) loadNames(target.lat, target.lon, { settle: true });
    if (peaksCover(target.lat, target.lon)) await reAnnotatePeaks(myEpoch);
    else reAnnotatePeaks(myEpoch, { quiet: true }).catch(() => {});
  } catch (e) {
    if (e?.name !== 'AbortError' && myEpoch === app.epoch) {
      ui.toast(`Could not recompute from there: ${e.message ?? e}`, { error: true });
    }
  } finally {
    if (myEpoch === app.epoch) app.busy = false;
  }
}

/** Debounced recompute, for sliders and held keys. */
function queueRecompute(opts, delay = 140) {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => recomputeView(opts), delay);
}

/** Walk `metres` along `bearingDeg` from the current viewpoint. */
function stepTo(bearingDeg, metres) {
  if (!app.pos) return;
  const p = destPoint(app.pos.lat, app.pos.lon, metres, bearingDeg);
  recomputeView({ lat: p.lat, lon: p.lon, why: 'walk' });
}

function setEye(metres) {
  settings.eyeOffset = clamp(Math.round(metres), 0, 3000);
  ui.syncEye();
  saveSettings();
  queueRecompute({ why: 'eye' }, 90);
}

// ===========================================================================
// Render loop
// ===========================================================================

function focalPx() {
  return (canvas.clientHeight / 2) / Math.tan((settings.vFovDeg / 2) * DEG);
}

let lastPill = 0;

// The photo-like 3D view (photoview.js): made the first time the 3D view is
// drawn with the look on, if the GPU can draw it at all. Until then — and
// on a GPU that cannot — the drawn look stays.
let photoTried = false;
function ensurePhoto(mode) {
  if (photoTried || mode !== 'virtual' || settings.photoTerrain === false) return;
  photoTried = true;
  const el = document.getElementById('photo');
  if (!el) return;
  const pv = new PhotoView(el);
  pv.onRedraw = invalidate;
  if (pv.ready) renderer.photo = pv;
}

// The view counts as "moved" past ~0.03° of rotation — under that, sensor
// smoothing has converged and redrawing identical pixels just burns battery.
const COS_STILL = Math.cos(0.03 * DEG);

function startLoop() {
  let sig = null; // last-rendered view signature

  const frame = (t) => {
    if (!app.running) return;

    const basis = app.tracker.getBasis();
    const focal = focalPx();
    const mode = app.mode === 'ar' && camera.stream ? 'ar' : 'virtual';
    const w = canvas.clientWidth, h = canvas.clientHeight;

    const still = sig &&
      (basis.f.x * sig.f.x + basis.f.y * sig.f.y + basis.f.z * sig.f.z) > COS_STILL &&
      (basis.u.x * sig.u.x + basis.u.y * sig.u.y + basis.u.z * sig.u.z) > COS_STILL &&
      focal === sig.focal && w === sig.w && h === sig.h && mode === sig.mode;
    if (!still) needsRedraw = true;
    // Aircraft and ships keep moving when the view does not.
    const live = traffic.data.aircraft.length + traffic.data.vessels.length > 0;
    if (!needsRedraw && (live || renderer.traffic.length) && t - app.trafficAt > TRAFFIC_FRAME_MS) needsRedraw = true;

    if (needsRedraw) {
      needsRedraw = false;
      sig = { f: basis.f, u: basis.u, focal, w, h, mode };
      ensurePhoto(mode);
      renderer.insets.bottom = bottomInset();
      app.trafficAt = t;
      renderer.traffic = live
        ? placeTraffic(traffic.items(), app.horizon, Date.now(), groundAt, settings.showTrails ? trailOf : null)
        : [];
      app.lastResult = renderer.render({ basis, focal, mode, settings });
      updateAim();
      drawMap();
    }

    if (t - lastPill > 250) {
      lastPill = t;
      const r = app.lastResult;
      ui.readout({
        heading: r?.heading,
        pitch: r?.pitch,
        ground: app.horizon?.obsGround,
        altitude: app.mode === 'virtual' ? settings.eyeOffset : 0,
        gps: app.mode === 'ar' ? app.gpsAccuracy : null,
        busy: app.busy,
      });
    }
    app.raf = requestAnimationFrame(frame);
  };
  app.raf = requestAnimationFrame(frame);
}

/** How much of the screen bottom the map and sun bar currently cover. */
function bottomInset() {
  const h = canvas.clientHeight;
  let top = h;
  for (const id of ['sunBar', 'mapWrap']) {
    const el = $(id);
    if (!el || el.classList.contains('hidden')) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0) top = Math.min(top, r.top);
  }
  const inset = Math.max(0, Math.round(h - top));
  if (inset !== app._dockH) {
    app._dockH = inset;
    document.body.style.setProperty('--dock-h', `${inset}px`);
  }
  return inset;
}

// ===========================================================================
// Information cards
//
// The peek follows the crosshair: whatever it rests on — one of your points,
// a named summit, or bare skyline — gets a one-line card. Tapping the peek,
// or a label anywhere in the view, opens the full card: the line of sight as
// a cross-section, the figures for a map and compass, when the sun is on it,
// and what you can do with it. The words come from details.js.
// ===========================================================================

const AIM = {
  poi: 42, peak: 46,       // px from the crosshair that count as "on it"
  hold: 66,                // ...and how far the current subject may drift
  ridgeDeg: 1.6, ridgeHoldDeg: 2.4,
  grace: 1200,             // ms a peek outlives losing its subject (hand shake)
};

/** One of your points within a summit's footprint: its notes join the card. */
function pointAt(s) {
  if (s.kind !== 'peak') return null;
  return pois.list().find(p => haversine(p.lat, p.lon, s.lat, s.lon) < 80) ?? null;
}

const firstLine = (t) => String(t ?? '').split('\n').find(l => l.trim())?.trim() ?? '';

/**
 * A point you marked on a named summit belongs to that summit's card (its
 * notes are shown there, with a button to edit them), so aiming at or
 * tapping it opens the summit rather than hiding it behind your own mark.
 */
function summitFor(poi, peakHits) {
  const hit = (peakHits ?? []).find(h => haversine(h.peak.lat, h.peak.lon, poi.lat, poi.lon) < 80);
  return hit ? peakSubject(hit.peak) : null;
}

/**
 * What the crosshair is on. The subject already shown keeps a wider catch
 * and a head start, so a hand-held phone hovering between two summits does
 * not flick the card back and forth.
 */
function aimedSubject() {
  const r = app.lastResult;
  if (!r || !app.horizon) return null;
  const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
  const cur = app.peek?.key;
  const nearest = (hits, keyOf, radius) => {
    let best = null, bd = Infinity;
    for (const hit of hits) {
      const mine = keyOf(hit) === cur;
      const d = Math.hypot(hit.x - cx, hit.y - cy) - (mine ? 12 : 0);
      if (d < (mine ? AIM.hold : radius) && d < bd) { bd = d; best = hit; }
    }
    return best;
  };
  const poi = nearest(r.poiHits ?? [], h => `o${h.poi.id}`, AIM.poi);
  if (poi) return summitFor(poi.poi, r.peakHits) ?? poiSubject(poi.poi);
  // An aircraft passing a summit: whichever is nearer the crosshair.
  const craft = nearest(r.trafficHits ?? [], h => `t:${h.item.id}`, AIM.peak);
  const peak = nearest(r.peakHits ?? [], h => `p${h.peak.id}`, AIM.peak);
  const off = (hit) => (hit ? Math.hypot(hit.x - cx, hit.y - cy) : Infinity);
  if (craft && off(craft) <= off(peak)) return trafficSubject(craft.item);
  if (peak) return peakSubject(peak.peak);
  const place = nearest(r.placeHits ?? [], h => `l${h.place.id}`, AIM.poi);
  if (place) return placeSubject(place.place);
  const c = r.center;
  if (c && c.dist > 0) {
    const tol = cur?.startsWith('r') ? AIM.ridgeHoldDeg : AIM.ridgeDeg;
    if (Math.abs(r.pitch - c.angle) < tol) return ridgeSubject(c, app.horizon, renderer.peaks);
  }
  return null;
}

function updateAim() {
  if (!app.lastResult || performance.now() < app.cardArmedAt) return;
  if (ui.detailOpen || app.placing || ui.poiEditorOpen) return;
  const s = aimedSubject();
  if (s) {
    clearTimeout(app.peekTimer);
    app.peekTimer = 0;
    if (s.key !== app.peek?.key) {
      app.peek = s;
      app.peekAt = performance.now();
      select(s);
      ui.showPeek(peekView(s));
    } else if (s.traffic && performance.now() - app.peekAt > 1000) {
      // Same aircraft or ship, new numbers: it has moved.
      app.peek = s;
      app.peekAt = performance.now();
      ui.showPeek(peekView(s), { refresh: true });
    }
    return;
  }
  // Lost it: wait a moment before letting go, in case the hand comes back.
  // A timer rather than the next frame, because a still view draws no frames.
  if (app.peek && !app.peekTimer) {
    app.peekTimer = setTimeout(() => {
      app.peekTimer = 0;
      if (!ui.detailOpen) clearPeek();
    }, AIM.grace);
  }
}

function clearPeek() {
  clearTimeout(app.peekTimer);
  app.peekTimer = 0;
  if (!app.peek) { ui.hidePeek(); return; }
  app.peek = null;
  ui.hidePeek();
  if (!app.detail) select(null);
}

/** Light up the subject in the view: its label, its point, or a ring. */
/** The crosshair's colour for a subject (renderer.js). */
const aimToneOf = (s) => (!s ? null : s.traffic ? s.kind : s.kind === 'ridge' ? (s.sea ? 'water' : 'ridge')
  : s.kind === 'place' ? (s.water ? 'water' : 'place') : s.kind);

function select(s) {
  renderer.aimTone = aimToneOf(s);
  renderer.selectedId = s?.kind === 'peak' ? s.id : null;
  renderer.selectedPoiId = s?.kind === 'poi' ? s.id : null;
  renderer.selectedPlaceId = s?.kind === 'place' ? s.id : null;
  renderer.selectedTrafficId = s?.traffic ? s.id : null;
  renderer.focus = s?.kind === 'ridge' && (app.detail?.key === s.key) ? { az: s.az, angle: s.angle, kind: 'ridge' } : null;
  invalidate();
}

/** Heights read off the terrain model wear a ≈; mapped ones and the sea do not. */
const isApprox = (s) => (s.kind === 'peak' ? !s.eleFromMap : s.kind === 'ridge' ? !s.sea : s.kind === 'place' ? !s.water : false);

const KIND_ICON = (s) => (s.kind === 'peak' ? 'k-summit' : s.kind === 'poi' ? `k-${s.poiKind}`
  : s.kind === 'place' ? (s.water ? 'k-water' : s.onWater ? 'i-island' : 'i-town')
  : s.sea ? 'k-water' : 'i-ridge');

/** The main figure for an aircraft (its height) or a ship (its speed). */
function trafficHero(s) {
  if (s.kind === 'aircraft') return { ele: s.ele, unit: 'm', approx: false };
  const kn = (s.speed ?? 0) / 0.514444;
  return { ele: kn < 10 ? kn.toFixed(1) : String(Math.round(kn)), unit: 'kn', approx: false };
}

const TRAFFIC_ICON = (s) => (s.kind === 'vessel' ? 'i-ship' : 'i-plane');

function peekView(s) {
  if (s.traffic) {
    const hero = trafficHero(s);
    return { kind: s.kind, icon: TRAFFIC_ICON(s), title: s.title, line: peekLine(s), figures: peekFigures(s, hero), note: '', ...hero };
  }
  const mine = pointAt(s);
  return {
    kind: s.kind,
    water: (s.kind === 'poi' && s.poiKind === 'water') || !!s.sea || !!s.onWater,
    icon: KIND_ICON(s),
    title: s.title,
    line: peekLine(s),
    figures: peekFigures(s, { approx: isApprox(s) }),
    note: s.kind === 'poi' ? firstLine(s.note) : mine ? firstLine(mine.note) || mine.title : '',
    ele: s.ele,
    approx: isApprox(s),
  };
}

/** Declination here and now, when the magnetic model can be trusted. */
function localDeclination() {
  if (!app.pos || !modelValidity(new Date()).valid) return null;
  return declination(app.pos.lat, app.pos.lon, app.horizon?.obsGround ?? 0, new Date());
}

const fmtDay = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

function sourceLine(s) {
  if (s.kind === 'peak') {
    return s.eleFromMap
      ? 'Name and height from OpenStreetMap; the ground from the AWS terrain tiles.'
      : 'Name from OpenStreetMap. No surveyed height is mapped, so the height is read from the terrain model.';
  }
  if (s.kind === 'poi') {
    const made = fmtDay(s.created), edited = fmtDay(s.updated);
    const when = made ? `Marked ${made}${edited && edited !== made ? `, edited ${edited}` : ''}. ` : '';
    return `${when}Kept in this browser — export your points to keep them safe.`;
  }
  if (s.kind === 'place') {
    const from = s.source === 'geonames' ? 'GeoNames (CC BY 4.0)' : 'OpenStreetMap';
    return s.water
      ? `Name from ${from}, at the spot ${s.source === 'geonames' ? 'it gives' : 'the map letters it'}.`
      : `Name from ${from}; the height of the ground there from the terrain model.`;
  }
  if (s.sea) return 'The sea’s surface, where your line of sight meets it; the horizon’s distance depends on how high you stand.';
  return 'Height read from the terrain model where your line of sight meets the skyline.';
}

function trafficView(s) {
  const links = trafficLinks(s);
  const air = s.kind === 'aircraft';
  return {
    kind: s.kind,
    traffic: true,
    icon: TRAFFIC_ICON(s),
    title: s.title,
    situation: situation(s),
    aka: [],
    note: null,
    ...trafficHero(s),
    rel: air ? (s.ground ? 'On the ground' : relativeHeight(s.ele, app.horizon?.obsElev)) : trafficDetail(s),
    prominence: air ? trafficDetail(s) : '',
    facts: facts(s),
    coords: fmtCoords(s.lat, s.lon),
    links,
    source: trafficSource(s),
    actions: {
      // Our own map first: you and it in one picture. The tracker's page
      // (its full history, its route) is one tap further.
      primary: { id: 'onmap', label: 'Show on map', icon: 'i-onmap' },
      go: links.length
        ? { id: 'tracker', label: s.kind === 'vessel' ? 'MarineTraffic' : 'Live tracker', icon: 'i-external' }
        : null,
    },
    lightTitle: '',
  };
}

function detailView(s) {
  if (s.traffic) return trafficView(s);
  const mine = pointAt(s);
  const wiki = s.kind === 'peak' || s.kind === 'place' ? wikipediaUrl(s.tags?.wikipedia) : null;
  return {
    kind: s.kind,
    water: (s.kind === 'poi' && s.poiKind === 'water') || !!s.sea || !!s.onWater,
    icon: KIND_ICON(s),
    title: s.title,
    situation: situation(s),
    aka: s.kind === 'peak' || s.kind === 'place' ? otherNames(s) : [],
    note: s.kind === 'poi'
      ? (s.note ? { head: '', text: s.note } : null)
      : mine ? { head: `Your point: ${mine.title}`, text: mine.note } : null,
    ele: s.ele,
    approx: isApprox(s),
    rel: relativeHeight(s.ele, app.horizon?.obsElev),
    prominence: prominenceLine(s),
    facts: facts(s, { decl: localDeclination() }),
    coords: fmtCoords(s.lat, s.lon),
    links: [
      geonamesUrl(s) && { label: 'GeoNames', href: geonamesUrl(s) },
      { label: 'OpenStreetMap', href: osmUrl(s) },
      wiki && { label: 'Wikipedia', href: wiki },
    ].filter(Boolean),
    source: sourceLine(s),
    actions: {
      primary: s.kind === 'poi' ? { id: 'edit', label: 'Edit', icon: 'i-edit' }
        : mine ? { id: 'editMine', label: 'Your point', icon: 'i-edit' }
        : { id: 'mark', label: s.kind === 'peak' ? 'Mark it' : 'Mark spot', icon: 'i-mark' },
      go: { id: 'go', label: s.kind === 'peak' ? 'Stand on top' : 'Stand there', icon: 'i-stand' },
    },
    lightTitle: s.kind === 'peak' ? 'Sun on the summit' : 'Sun on that spot',
  };
}

/** Open the full card for a subject (or switch the open card to it). */
function openDetail(s) {
  if (!s || !app.horizon) return;
  clearTimeout(app.peekTimer);
  app.peekTimer = 0;
  app.peek = null;
  app.detail = s;
  select(s);
  ui.openDetail(detailView(s));
  if (!s.traffic) loadDetailExtras(s);
  // Only the synthetic view may be turned for you; over the camera the
  // drawing must stay locked to the picture it was aligned with.
  if (app.mode === 'virtual' && app.tracker instanceof VirtualOrientation) keepInSight(s);
}

ui.onPeekOpen = () => { if (app.peek) openDetail(app.peek); };

// A card about an aircraft or a ship follows it: fresh numbers every second,
// taken from the position drawn this frame. If it vanishes from the feed
// (landed, out of range) the card keeps the last numbers it had.
setInterval(() => {
  const s = app.detail;
  if (!s?.traffic || !ui.detailOpen) return;
  const it = renderer.traffic.find(t => t.id === s.id);
  if (!it) return;
  app.detail = trafficSubject(it);
  ui.refreshDetail(detailView(app.detail));
}, 1000);

// ---- live traffic: settings and status ---------------------------------------

function configureTraffic() {
  traffic.configure({
    relay: settings.trafficRelay,
    aircraft: settings.showAircraft,
    vessels: settings.showVessels,
  });
  showTrafficStatus();
  syncSideNotes();
}

/** One sentence on what the traffic layer is doing, for the Settings sheet. */
function showTrafficStatus() {
  const a = traffic.state.aircraft, v = traffic.state.vessels;
  if (!settings.showAircraft && !settings.showVessels) { ui.setTrafficStatus('Both switched off.'); return; }
  if (!traffic.relay) {
    ui.setTrafficStatus(settings.trafficRelay
      ? 'That does not look like a web address — it should start with https://.'
      : 'Add your relay’s address to see aircraft and ships.', settings.trafficRelay ? 'warn' : '');
    return;
  }
  const have = [], problems = [];
  if (settings.showAircraft) {
    if (a.status === 'ok') have.push(`${a.count} aircraft`);
    else if (a.status === 'error') problems.push(`Aircraft: ${a.error}`);
  }
  if (settings.showVessels) {
    if (v.status === 'ok') have.push(`${v.count} ${v.count === 1 ? 'ship' : 'ships'}`);
    else if (v.status === 'unconfigured') problems.push('Ships need a BarentsWatch client on your relay — see the README.');
    // The same relay answering for aircraft but not at all for ships is, on
    // Cloudflare's free plan, almost always its CPU limit: the ship list is
    // the heavy job. Say so rather than "check the address".
    else if (v.status === 'error') {
      problems.push(v.unreachable && settings.showAircraft && a.status === 'ok'
        ? 'Ships: the relay works for aircraft but failed on the ship list — on Cloudflare’s free plan that is usually its CPU limit (see the README).'
        : `Ships: ${v.error}`);
    }
  }
  const from = [
    settings.showAircraft && a.status === 'ok' && a.source ? `aircraft from ${a.source}` : null,
    settings.showVessels && v.status === 'ok' ? 'ships from BarentsWatch' : null,
  ].filter(Boolean);
  let text;
  if (have.length) {
    text = `${have.join(' and ')} in range.${from.length ? ` ${from.join(', ').replace(/^./, c => c.toUpperCase())}.` : ''}`;
  } else if (!problems.length) {
    text = app.running ? 'Asking the relay…' : 'Ready. Traffic appears once a view is open.';
  } else {
    text = '';
  }
  text = [text, ...problems].filter(Boolean).join(' ');
  const total = (a.status === 'ok' ? a.count : 0) + (v.status === 'ok' ? v.count : 0);
  ui.setTrafficStatus(text, problems.length ? 'warn' : have.length ? 'ok' : '', have.length ? String(total) : '');
}

// ---- side notes: the pointers at the screen's edges to traffic out of view ----

/** The rail button shows only with live traffic on, and says which way it is set. */
function syncSideNotes() {
  const on = settings.showTrafficEdges !== false;
  const live = !!traffic.relay && (settings.showAircraft || settings.showVessels);
  const b = $('btnSideNotes');
  b.classList.toggle('hidden', !live);
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('off', !on);
  b.title = on ? 'Side notes on: planes and ships out of view are pointed out' : 'Side notes off';
  b.querySelector('use').setAttribute('href', on ? '#i-sidenotes' : '#i-sidenotes-off');
  $('chkTrafficEdges').checked = on;
}

$('btnSideNotes').onclick = () => {
  settings.showTrafficEdges = settings.showTrafficEdges === false;
  saveSettings();
  syncSideNotes();
  invalidate();
  ui.toast(settings.showTrafficEdges ? 'Side notes on' : 'Side notes off', { ttl: 1800 });
};

ui.onTrafficSettings = () => {
  configureTraffic();
  if (app.running && app.pos) traffic.setArea(app.pos.lat, app.pos.lon, settings.maxDist / 1000);
  invalidate();
};

ui.onRelayTest = async (address) => {
  ui.setTrafficStatus('Testing the relay…');
  const r = await traffic.test(address);
  if (!r.ok) { ui.setTrafficStatus(r.error, 'warn'); return; }
  traffic.retry();
  ui.setTrafficStatus(r.vessels
    ? 'The relay works: aircraft and ships are ready.'
    : 'The relay works for aircraft. Ships need a BarentsWatch client on it — see the README.', 'ok');
};

// ===========================================================================
// Track without GPS (js/nogps/) — its own folder, loaded only while it is
// switched on in Settings. Everything it needs from the app goes through
// noGpsApi(); js/nogps/index.js says what each piece is for.
// ===========================================================================

function noGpsApi() {
  return {
    store,
    now: () => Date.now() / 1000,
    position: () => app.pos,
    heading: () => app.lastResult?.heading,
    eyeHeight: () => EYE_HEIGHT_M + settings.eyeOffset,
    horizon: () => app.horizon,
    inCamera: () => app.running && app.mode === 'ar' && !!camera.stream,
    toWorld: (v) => (app.tracker instanceof OrientationTracker ? app.tracker.toWorld(v) : null),
    camera: () => {
      // The live camera and how it is held — from the motion sensors, or
      // dragged by hand on a device without them.
      if (!app.running || app.mode !== 'ar' || !camera.stream || !app.tracker) return null;
      return { video: camera.video, basis: app.tracker.getBasis(), focal: focalPx(),
        viewW: canvas.clientWidth, viewH: canvas.clientHeight };
    },
    moveView: (lat, lon) => { if (app.running) recomputeView({ lat, lon, why: 'track' }); },
    holdGps: (on) => { app.noGpsHold = !!on; },
    onGps: (cb) => { noGps.gpsListeners.add(cb); return () => noGps.gpsListeners.delete(cb); },
    correctHeading: (deg) => {
      // A fix measures the compass error as well: turn the view by it, the
      // way the snap button does (manualYaw runs opposite to the heading).
      if (!Number.isFinite(deg) || app.mode !== 'ar') return;
      if (app.tracker instanceof OrientationTracker) {
        app.tracker.manualYaw = clamp(app.tracker.manualYaw - deg, -45, 45);
        ui.setCalReadout(app.tracker.manualYaw);
      } else if (app.tracker instanceof VirtualOrientation) {
        app.tracker.heading = (app.tracker.heading + deg + 360) % 360;
      }
      invalidate();
    },
    backToGps: () => { app.noGpsHold = false; if (app.running) backToGps(); },
    setLayers: (layers) => { noGps.layers = layers; invalidate(); },
    setViewLayer: (fn) => { renderer.viewLayer = fn ?? null; invalidate(); },
    rail: document.querySelector('.rail.tools'),
    toast: (text, opts) => ui.toast(text, opts),
    invalidate,
    host: $('hud'),
    startWords: () => (app.mode !== 'ar' ? 'where the 3D view stands'
      : app.devPos ? 'the map marker you are viewing from' : 'your GPS position now'),
  };
}

async function setNoGps(on) {
  if (on && !noGps.handle) {
    try {
      noGps.loading ??= import('./nogps/index.js');
      const mod = await noGps.loading;
      if (!settings.noGps || noGps.handle) return;
      noGps.handle = await mod.mount(noGpsApi());
    } catch (e) {
      noGps.loading = null;
      console.warn('[SkylineAR] track without GPS:', e);
      ui.toast('Track without GPS could not be loaded here.', { error: true, ttl: 4000 });
    }
  } else if (!on && noGps.handle) {
    noGps.handle.unmount();
    noGps.handle = null;
    app.noGpsHold = false;
    invalidate();
  }
}

ui.onNoGpsChanged = (on) => setNoGps(on);
if (settings.noGps) setNoGps(true);

configureTraffic();

ui.onDetailClosed = () => {
  const s = app.detail;
  app.detail = null;
  app.detailAbort?.abort();
  app.detailAbort = null;
  select(null);
  // In 3D, settle the view back so the subject sits under the crosshair —
  // which brings its peek straight back, ready to reopen.
  if (s && app.mode === 'virtual' && app.tracker instanceof VirtualOrientation &&
      Math.abs(((app.tracker.heading - s.az + 540) % 360) - 180) < 3) {
    swingTo(s.az, clamp(s.angle, -55, 75), 380);
  }
};

/**
 * In the 3D view, turn to the subject and tilt so it sits in the strip of
 * view left above the card — the card should explain the place, not hide it.
 */
function keepInSight(s) {
  requestAnimationFrame(() => {
    if (app.detail?.key !== s.key) return;
    const h = canvas.clientHeight;
    const top = 84;                                       // below the readout
    const free = Math.max(top + 40, ui.detailTop());
    const y = clamp((top + free) / 2, 70, h / 2);
    const pitch = s.angle - Math.atan((h / 2 - y) / focalPx()) * RAD;
    swingTo(s.az, clamp(pitch, -55, 75), 460);
  });
}

function swingTo(heading, pitch, ms) {
  const t = app.tracker;
  if (!(t instanceof VirtualOrientation)) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ms = 0;
  const h0 = t.heading, p0 = t.pitch;
  const dh = ((heading - h0 + 540) % 360) - 180;
  const t0 = performance.now();
  cancelAnimationFrame(app.swingRaf);
  const step = (now) => {
    const k = ms > 0 ? Math.min(1, (now - t0) / ms) : 1;
    const e = 1 - Math.pow(1 - k, 3);
    t.heading = wrap360(h0 + dh * e);
    t.pitch = p0 + (pitch - p0) * e;
    invalidate();
    if (k < 1) app.swingRaf = requestAnimationFrame(step);
  };
  app.swingRaf = requestAnimationFrame(step);
}

/** The parts of a card that take a moment: the cross-section and the light. */
async function loadDetailExtras(s) {
  app.detailAbort?.abort();
  const ac = new AbortController();
  app.detailAbort = ac;
  const horizon = app.horizon, pos = app.pos;
  const live = () => !ac.signal.aborted && app.detail?.key === s.key && app.horizon === horizon;

  try {
    const prof = await sampleProfile(store, horizon,
      { dist: s.dist, az: s.az, elev: s.sightElev, visible: s.visible }, { signal: ac.signal });
    if (!live()) return;
    const caption = sightCaption(prof, s);
    ui.setDetailProfile(prof, {
      kind: s.kind === 'place' && s.onWater ? 'water' : s.kind,
      maxDist: settings.maxDist,
      caption,
      // A town is seen by its roofs, so the line of sight ends above the
      // ground: a height there would not be the town's.
      targetLabel: s.ele != null && s.kind !== 'place' ? fmtHeight(s.ele) : null,
      aria: `Cross-section of the ground from you to ${s.title}: ${caption}.`,
    });
  } catch (e) {
    if (e?.name === 'AbortError' || !live()) return;
    ui.setDetailProfile(null, { caption: 'Could not trace the line of sight' });
  }

  try {
    const when = sunMoment();
    const day = startOfLocalDay(when).getTime();
    const key = `${s.kind}:${s.lat.toFixed(4)},${s.lon.toFixed(4)}|${day}`;
    let there = app.lightCache.get(key);
    if (!there) {
      there = await lightAt(store, { lat: s.lat, lon: s.lon, elev: s.sightElev }, when, { signal: ac.signal });
      app.lightCache.set(key, there);
      if (app.lightCache.size > 24) app.lightCache.delete(app.lightCache.keys().next().value);
    }
    if (!live()) return;
    const here = {
      horizon,
      events: (app.sun && sameDay(app.sun.day, when)) ? app.sun.events : terrainSunEvents(when, pos.lat, pos.lon, horizon),
      intervals: sunlitIntervals(when, pos.lat, pos.lon, horizon),
    };
    const sum = lightSummary(s, there, here, when, s);
    ui.setDetailLight({
      title: sum.title,
      lines: sum.lines,
      nowMin: clockMinutes(when),
      rows: [
        { label: s.kind === 'peak' ? 'Summit' : 'There', intervals: there.intervals },
        { label: 'You', intervals: here.intervals, you: true },
      ],
    });
  } catch (e) {
    if (e?.name === 'AbortError' || !live()) return;
    ui.setDetailLight({ error: 'Could not work out the light there — the terrain did not load.' });
  }
}

ui.onDetailAction = (id) => {
  const s = app.detail;
  if (!s) return;
  if (id === 'mark') {
    ui.closeDetail();
    openPoiDraft({ lat: s.lat, lon: s.lon, elev: s.ele ?? s.sightElev, dist: s.dist, az: s.az },
      {
        title: (s.kind === 'peak' && s.named) || s.kind === 'place' ? s.title : '',
        kind: s.kind === 'peak' ? 'summit' : s.kind === 'place' && s.onWater ? 'water' : 'note',
      });
  } else if (id === 'edit' || id === 'editMine') {
    const raw = id === 'edit' ? pois.get(s.id) : pointAt(s);
    if (!raw) return;
    const shown = renderer.pois.find(p => p.id === raw.id);
    ui.closeDetail();
    openPoiForEdit(shown ?? { ...raw, dist: haversine(app.pos.lat, app.pos.lon, raw.lat, raw.lon) });
  } else if (id === 'go') {
    standAt(s);
  } else if (id === 'share') {
    shareSubject(s);
  } else if (id === 'onmap') {
    showOnMap(s);
  } else if (id === 'tracker') {
    const link = trafficLinks(s)[0];
    if (link) window.open(link.href, '_blank', 'noopener');
  } else if (id === 'copy') {
    copyText(`${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`, 'Coordinates copied');
  }
};

/**
 * See it from the other end. In 3D this walks you there (with a way back);
 * from the camera view it opens the 3D view standing on the spot, since the
 * camera can only ever show where you physically are.
 */
async function standAt(s) {
  ui.closeDetail();
  if (app.mode === 'ar') {
    app.pendingLook = s.az;
    stopSession();
    $('inLat').value = s.lat.toFixed(5);
    $('inLon').value = s.lon.toFixed(5);
    ui.setLocStatus(`on ${s.title}`, true);
    startSession('virtual');
    return;
  }
  const back = { lat: app.pos.lat, lon: app.pos.lon, eye: settings.eyeOffset };
  // A summit's mapped height can stand above the smoothed terrain model;
  // stand on the summit itself rather than in the model's rounded top.
  let lift = 0;
  if (s.kind === 'peak') {
    try { lift = Math.max(0, s.sightElev - await store.sample(s.lat, s.lon, 0)); } catch { /* stay at 0 */ }
  }
  settings.eyeOffset = 0;
  ui.syncEye();
  saveSettings();
  await recomputeView({ lat: s.lat, lon: s.lon, eye: lift, why: 'walk' });
  if (Math.abs(app.pos.lat - s.lat) > 1e-9 || Math.abs(app.pos.lon - s.lon) > 1e-9) return;
  ui.toast(s.kind === 'peak' ? `You’re standing on ${s.title}.` : `You’re standing at ${s.title}.`, {
    actionLabel: 'Go back',
    ttl: 9000,
    action: () => {
      settings.eyeOffset = back.eye;
      ui.syncEye();
      saveSettings();
      recomputeView({ lat: back.lat, lon: back.lon, why: 'walk' });
    },
  });
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(done, { ttl: 2200 });
  } catch {
    ui.toast('This browser would not copy — select the text instead.', { error: true, ttl: 3500 });
  }
}

/** Share what you are looking at: a sentence, and a link that opens this view. */
async function shareSubject(s) {
  const base = `${window.location.origin}${window.location.pathname}`;
  const url = shareLink(base, app.pos, s);
  const text = shareText(s);
  if (navigator.share) {
    try { await navigator.share({ title: s.title, text, url }); return; }
    catch (e) { if (e?.name === 'AbortError') return; }
  }
  copyText(`${text}\n${url}`, 'Copied — paste it anywhere');
}

// ===========================================================================
// The map
// ===========================================================================

function mapOpen() {
  return settings.showMap && app.running;
}

function drawMap() {
  if (!mapOpen()) return;
  const r = app.lastResult;
  minimap.render({
    store,
    horizon: app.horizon,
    peaks: renderer.peaks,
    pois: renderer.pois,
    heading: r?.heading,
    hfov: r?.hfov,
    pos: app.pos,
    eyeHeight: settings.eyeOffset,
    traffic: renderer.traffic,
    selectedTrafficId: renderer.selectedTrafficId,
    layers: noGps.layers?.compass ? [noGps.layers.compass] : [],
  });
}

function syncMapChrome() {
  const show = mapOpen();
  $('mapWrap').classList.toggle('hidden', !show);
  $('mapHint').textContent = app.mode === 'virtual' ? 'drag to move, tap for the map' : 'tap for the big map';
  document.body.classList.toggle('map-open', show);
  $('moveCtl').classList.toggle('hidden', !app.running || app.mode !== 'virtual');
  setTimeout(invalidate, 260);   // after the map's height transition
  invalidate();
}

// ===========================================================================
// The big map (expand on the compass map): search, look, put the viewpoint anywhere.
// Its zoom is its own — the camera view's zoom and the viewing distance are
// never touched by it.
// ===========================================================================

// Two renderers, one surface: the detailed MapLibre map when this browser
// can draw it, the terrain-only canvas map otherwise. `devMap` is whichever
// is in use; the first opening decides.
let glMap = null, glTried = false;

/** The viewshed as a ring of places, worked out once per viewpoint. */
let viewshedCache = { h: null, ring: null };
function viewshedRing() {
  const h = app.horizon;
  if (!h || !app.pos) return null;
  if (viewshedCache.h !== h) {
    const ring = [];
    const every = Math.max(1, Math.round(1 / h.azStep));        // about one point a degree
    for (let i = 0; i < h.n; i += every) {
      const d = Math.min(h.skyDist[i] || 0, settings.maxDist);
      ring.push(destPoint(app.pos.lat, app.pos.lon, Math.max(d, 1), i * h.azStep));
    }
    viewshedCache = { h, ring };
  }
  return viewshedCache.ring;
}

const devScene = () => {
  const it = focusItem();
  return {
    pos: app.pos,
    heading: app.lastResult?.heading,
    hfov: app.lastResult?.hfov,
    maxDist: settings.maxDist,
    peaks: renderer.peaks,
    pois: renderer.pois,
    traffic: renderer.traffic,
    viewshed: viewshedRing(),
    focus: it && app.pos ? { id: it.id, title: mapFocus.title || trafficSubject(it).title, sub: focusSub(it) } : null,
    layers: noGps.layers?.map ? [noGps.layers.map] : [],
  };
};
/** How much of the map's bottom the card covers, so the scale bar sits above it. */
const cardCover = () => {
  const card = document.querySelector('.dm-card');
  return card ? Math.max(0, window.innerHeight - card.getBoundingClientRect().top) : 0;
};
for (const m of [terrainMap]) {
  m.getScene = devScene;
  m.onMarker = (mk) => describeDevMarker(mk);
  m.coveredBelow = cardCover;
}

const devMapOpen = () => devMap.isOpen;

/** First opening: try the detailed map; keep the terrain map if it cannot run. */
async function chooseDevMap() {
  if (glTried) return;
  glTried = true;
  if (!hasWebGL()) return;
  $('dmPlace').textContent = 'Loading the map…';
  try {
    const maplibre = await loadMapLibre();
    glMap = new GlDevMap($('devMapGl'), $('devMapCanvas'), {
      demTiles: () => (store.host ?? FALLBACK_TILE_HOST)('{z}', '{x}', '{y}'),
      maplibre,
    });
    glMap.getScene = devScene;
    glMap.coveredBelow = cardCover;
    glMap.onMarker = (mk) => describeDevMarker(mk);
    glMap.onNotice = (text) => ui.toast(text, { ttl: 5000 });
    glMap.marker = devMap.marker;
    glMap.lastView = devMap.view;
    devMap = glMap;
  } catch (e) {
    console.warn('[SkylineAR] detailed map unavailable, using the terrain map:', e);
  }
}

let devOpening = false;

/**
 * Open the big map: on the viewpoint, or — given `focus`, an aircraft or
 * ship — on the view that holds both you and it, with it ringed, named and
 * followed as it moves.
 */
async function openDevMap({ focus = null } = {}) {
  if (!app.running || !app.pos || devMap.isOpen || devOpening) return;
  if (focus) setMapFocus(focus); else clearMapFocus();
  ui.toggleSettings(false);
  ui.closeDetail();
  $('devMap').classList.remove('hidden');
  document.body.classList.add('devmap-open');
  devOpening = true;
  try { await chooseDevMap(); } finally { devOpening = false; }
  if (!app.running || $('devMap').classList.contains('hidden')) return;     // closed while loading
  const gl = devMap === glMap;
  $('devMap').classList.toggle('gl', gl);
  $('btnDmBase').classList.toggle('hidden', !gl);
  // The card says what it is first, so the frame allows for its real height.
  if (mapFocus.id) describeFocus();
  const frame = focusFrame() ?? trackFrame();
  try {
    devMap.open({ center: app.pos, fitRadius: settings.maxDist, frame });
  } catch (e) {
    // WebGL can still refuse at the last moment (lost context, blocked GPU).
    console.warn('[SkylineAR] detailed map failed, using the terrain map:', e);
    devMap = terrainMap;
    $('devMap').classList.remove('gl');
    $('btnDmBase').classList.add('hidden');
    devMap.open({ center: app.pos, fitRadius: settings.maxDist, frame });
  }
  devMap.onUserMove = () => { if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); } };
  $('btnDmGps').classList.toggle('hidden', !(app.mode === 'ar' && app.devPos));
  syncFollowButton();
  describeDevMarker(devMap.marker);
}

// ---- an aircraft or ship on the big map ------------------------------------------

const mapFocus = { id: null, kind: null, title: '', follow: false, back: null };

function setMapFocus(s) {
  Object.assign(mapFocus, { id: s.id, kind: s.kind, title: s.title, follow: true, back: s });
}

function clearMapFocus() {
  Object.assign(mapFocus, { id: null, kind: null, title: '', follow: false, back: null });
}

const focusItem = () => (mapFocus.id ? renderer.traffic.find(t => t.id === mapFocus.id) ?? null : null);

/** What the map keeps clear: the search bar, the buttons, the card — and room for the name. */
const mapPad = () => ({ top: 110, right: 96, bottom: cardCover() + 46, left: 46 });

/** While tracking without GPS: the track so far, and the area the boat may be in. */
function trackFrame() {
  const ov = noGps.handle?.tracker.overlay();
  if (!ov?.here) return null;
  const { here, ellipse } = ov;
  const r = 2 * (ellipse?.a ?? 0) + 60;
  const kx = 111320 * Math.cos(here.lat * DEG);
  const points = [ov.origin, here, ...ov.fixes,
    { lat: here.lat + r / 110540, lon: here.lon }, { lat: here.lat - r / 110540, lon: here.lon },
    { lat: here.lat, lon: here.lon + r / kx }, { lat: here.lat, lon: here.lon - r / kx }];
  return { points, pad: mapPad(), maxZoom: 15, slack: 0.2 };
}

/** You and it, in one frame. */
function focusFrame() {
  if (!mapFocus.id || !app.pos) return null;
  const it = focusItem();
  const at = it ? it.pos : mapFocus.back;
  return at ? { points: [app.pos, { lat: at.lat, lon: at.lon }], pad: mapPad(), maxZoom: 13, slack: 0.35 } : null;
}

/** "9 544 m · 31.2 km" or "12 kn · 4.2 km": the figures beside the ring. */
function focusSub(it) {
  const d = haversine(app.pos.lat, app.pos.lon, it.pos.lat, it.pos.lon);
  if (it.kind === 'aircraft') return `${it.ground ? 'on the ground' : fmtElev(it.pos.alt)} · ${fmtKm(d)}`;
  const kn = (it.speed ?? 0) / 0.514444;
  return `${kn < 10 ? kn.toFixed(1) : Math.round(kn)} kn · ${fmtKm(d)}`;
}

function syncFollowButton() {
  const b = $('btnDmFollow');
  b.classList.toggle('hidden', !mapFocus.id);
  if (!mapFocus.id) return;
  b.querySelector('use').setAttribute('href', mapFocus.kind === 'vessel' ? '#i-ship' : '#i-plane');
  b.setAttribute('aria-pressed', String(mapFocus.follow));
  const t = mapFocus.title || (mapFocus.kind === 'vessel' ? 'the ship' : 'the aircraft');
  b.title = mapFocus.follow ? `Following ${t}` : `Follow ${t}`;
  b.setAttribute('aria-label', b.title);
}

$('btnDmFollow').onclick = () => {
  const it = focusItem();
  if (!it || !app.pos) return;
  mapFocus.follow = true;
  devMap.frameTo([app.pos, { lat: it.pos.lat, lon: it.pos.lon }], { pad: mapPad(), maxZoom: 13, slack: 0.35 });
  syncFollowButton();
};

/** The card under the map, while it shows the aircraft or ship and no marker. */
function describeFocus() {
  const it = focusItem();
  $('btnDmGo').disabled = true;
  if (!it) {
    $('dmPlace').textContent = `${mapFocus.title} has dropped out of the feed — it may have landed or moved out of range.`;
    $('dmCoords').textContent = '';
    return;
  }
  const s = trafficSubject(it);
  $('dmPlace').textContent = `${s.title}: ${situation(s)}`;
  $('dmCoords').textContent = `${fmtCoords(s.lat, s.lon)}, ${focusSub(it)}`;
}

// Once a second while the map shows an aircraft or ship: keep its card
// current and, while following, when it reaches the edge of the clear part
// of the map, frame you and it together again — zooming out as it flies
// away, never in, so where it is stays plain relative to where you are.
setInterval(() => {
  if (!devMap.isOpen || !mapFocus.id) return;
  syncFollowButton();
  if (!devMap.marker) describeFocus();
  const it = focusItem();
  if (!it || !mapFocus.follow || !devMap.screenOf || !app.pos) return;
  const { w, h } = devMap.size();
  const pad = mapPad();
  if (!outsideBox(devMap.screenOf(it.pos.lat, it.pos.lon), w, h, pad) &&
      !outsideBox(devMap.screenOf(app.pos.lat, app.pos.lon), w, h, pad)) return;
  devMap.frameTo([app.pos, { lat: it.pos.lat, lon: it.pos.lon }], { pad, maxZoom: devMap.view.zoom, slack: 0.35 });
}, 1000);

/** The aircraft or ship of an open card, on the big map. */
function showOnMap(s) {
  openDevMap({ focus: s });
}

/**
 * Close the big map. `back`: it was opened from an aircraft's or ship's
 * card, so go back to that card (closing by hand, not by viewing from a
 * marker or ending the session).
 */
function closeDevMap({ back = false } = {}) {
  hideResults();
  showBases(false);
  document.body.classList.remove('devmap-open');
  const from = back && app.running ? mapFocus.back : null;
  clearMapFocus();
  if (!devMap.isOpen) { $('devMap').classList.add('hidden'); return; }
  devMap.close();
  $('devMap').classList.add('hidden');
  invalidate();
  if (from) {
    const it = renderer.traffic.find(t => t.id === from.id);
    if (it) openDetail(trafficSubject(it));
  }
}

let markerAsk = 0;

/** The card under the map: where the marker is, in words and figures. */
function describeDevMarker(m) {
  const go = $('btnDmGo');
  const ask = ++markerAsk;
  if (!m && mapFocus.id && app.pos) { describeFocus(); return; }
  if (!m || !app.pos) {
    $('dmPlace').textContent = 'Search, or tap the map to place a marker.';
    $('dmCoords').textContent = '';
    go.disabled = true;
    return;
  }
  go.disabled = false;
  const d = haversine(app.pos.lat, app.pos.lon, m.lat, m.lon);
  const where = d < 60 ? 'right where you are viewing from'
    : `${fmtKm(d)} ${compassWords(bearing(app.pos.lat, app.pos.lon, m.lat, m.lon))} of the viewpoint`;
  $('dmPlace').textContent = m.name ? `${m.name}, ${where}.` : `${where[0].toUpperCase()}${where.slice(1)}.`;
  const coords = fmtCoords(m.lat, m.lon);
  $('dmCoords').textContent = coords;
  // One fine tile tells how high the ground is there.
  store.sample(m.lat, m.lon, 0).then((elev) => {
    if (ask === markerAsk) $('dmCoords').textContent = `${coords}, ground ${fmtElev(elev)}`;
  }).catch(() => {});
}

/** Stand at the marker. In camera view it stands in for GPS until Back to GPS. */
function viewFromMarker() {
  const m = devMap.marker;
  if (!m || !app.running) return;
  closeDevMap();
  devMap.placeMarker(null);
  $('dmQuery').value = '';
  if (app.mode === 'ar') {
    app.devPos = true;
    ui.toast('Viewing from the marker. GPS is set aside until you choose Back to GPS on the map.', { ttl: 6000 });
  }
  recomputeView({ lat: m.lat, lon: m.lon, why: 'map' });
}

async function backToGps() {
  app.devPos = false;
  closeDevMap();
  let fix = app.gpsFix;
  if (!fix) {
    try {
      const p = await location.getOnce();
      fix = { lat: p.coords.latitude, lon: p.coords.longitude };
    } catch (e) {
      ui.toast(e.message, { error: true });
      return;
    }
  }
  recomputeView({ lat: fix.lat, lon: fix.lon, why: 'gps' });
}

// ---- search: places, summits, your points, coordinates ----------------------------

const placeSearch = new PlaceSearch();
const search = { results: [], active: -1, timer: 0, seq: 0 };

function hideResults() {
  clearTimeout(search.timer);
  search.results = [];
  search.active = -1;
  $('dmResults').classList.add('hidden');
  $('dmResults').replaceChildren();
  $('dmQuery').setAttribute('aria-expanded', 'false');
  $('dmQuery').removeAttribute('aria-activedescendant');
}

function showMessage(text) {
  const li = document.createElement('li');
  li.className = 'dm-msg';
  li.setAttribute('role', 'presentation');
  li.textContent = text;
  $('dmResults').replaceChildren(li);
  $('dmResults').classList.remove('hidden');
  $('dmQuery').setAttribute('aria-expanded', 'true');
}

function showResults(results) {
  search.results = results;
  search.active = -1;
  const list = $('dmResults');
  list.replaceChildren(...results.map((r, i) => {
    const li = document.createElement('li');
    li.id = `dmRes${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    const name = document.createElement('span');
    name.className = 'r-name';
    name.textContent = r.name;
    const dist = document.createElement('span');
    dist.className = 'r-dist';
    if (app.pos) dist.textContent = fmtKm(haversine(app.pos.lat, app.pos.lon, r.lat, r.lon));
    const what = document.createElement('span');
    what.className = 'r-what';
    const kind = document.createElement('b');
    kind.textContent = r.kind;
    what.append(kind, r.detail ? `  ${r.detail}` : '');
    li.append(name, dist, what);
    li.addEventListener('pointerdown', (e) => e.preventDefault());   // keep the field's focus
    li.addEventListener('click', () => chooseResult(i));
    return li;
  }));
  list.classList.toggle('hidden', !results.length);
  $('dmQuery').setAttribute('aria-expanded', String(!!results.length));
}

function setActive(i) {
  const n = search.results.length;
  if (!n) return;
  search.active = (i + n) % n;
  [...$('dmResults').children].forEach((li, k) => li.setAttribute('aria-selected', String(k === search.active)));
  $('dmQuery').setAttribute('aria-activedescendant', `dmRes${search.active}`);
  $(`dmRes${search.active}`)?.scrollIntoView({ block: 'nearest' });
}

async function runSearch({ submit = false } = {}) {
  const q = $('dmQuery').value.trim();
  const seq = ++search.seq;
  if (!q) { hideResults(); return; }
  if (submit && search.results.length && !search.stale) { chooseResult(Math.max(0, search.active)); return; }
  if (q.length >= 3 || submit) showMessage('Searching…');
  try {
    const { results, error } = await placeSearch.search(q, {
      near: devMap.view?.center ?? app.pos,
      local: { peaks: renderer.peaks, pois: renderer.pois },
      submit,
    });
    if (seq !== search.seq) return;
    search.stale = false;
    if (results.length) {
      showResults(results);
      if (submit) chooseResult(0);
    } else if (error) showMessage(searchTrouble(error));
    else if (q.length >= 3 || submit) showMessage(`Nothing found for “${q}”.`);
    else hideResults();
  } catch {
    /* a newer search took over */
  }
}

function chooseResult(i) {
  const r = search.results[i];
  if (!r) return;
  hideResults();
  $('dmQuery').value = r.name;
  $('dmQuery').blur();
  if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); }
  devMap.flyTo(r);
  devMap.placeMarker({ lat: r.lat, lon: r.lon, name: r.source === 'coords' ? null : r.name });
}

$('dmQuery').addEventListener('input', () => {
  search.stale = true;
  clearTimeout(search.timer);
  search.timer = setTimeout(() => runSearch(), 320);
});
$('dmQuery').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(search.active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(search.active - 1); }
  else if (e.key === 'Escape') {
    e.preventDefault();
    if (!$('dmResults').classList.contains('hidden')) hideResults();
    else if ($('dmQuery').value) $('dmQuery').value = '';
    else $('dmQuery').blur();
  }
});
$('dmSearch').addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(search.timer);
  if (search.active >= 0 && !search.stale) chooseResult(search.active);
  else runSearch({ submit: true });
});
$('dmQuery').addEventListener('focus', () => showBases(false));

// ---- base map ---------------------------------------------------------------------

function showBases(show) {
  $('dmBases').classList.toggle('hidden', !show);
  $('btnDmBase').setAttribute('aria-expanded', String(show));
  if (show) {
    const current = glMap?.base ?? 'map';
    for (const b of $('dmBases').querySelectorAll('[data-base]')) b.setAttribute('aria-checked', String(b.dataset.base === current));
  }
}
$('btnDmBase').onclick = () => showBases($('dmBases').classList.contains('hidden'));
for (const b of $('dmBases').querySelectorAll('[data-base]')) {
  b.onclick = () => { glMap?.setBase(b.dataset.base); showBases(false); };
}

$('btnDmClose').onclick = () => closeDevMap({ back: true });
$('btnDmIn').onclick = () => devMap.zoomBy(1);
$('btnDmOut').onclick = () => devMap.zoomBy(-1);
$('btnDmHome').onclick = () => {
  if (!app.pos) return;
  if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); }
  devMap.centreOn(app.pos.lat, app.pos.lon);
};
$('btnDmGo').onclick = () => viewFromMarker();
$('btnDmGps').onclick = () => backToGps();
$('btnMapExpand').onclick = () => openDevMap();

// Set up once: a second session (after ✕) reuses these. Without the guard,
// each new session added another copy, so one tap on ↑ climbed 50 m, then
// 75 m, and the M key toggled the map twice, back to where it was.
let mapGesturesBound = false;
function startMapGestures() {
  if (mapGesturesBound) return;
  mapGesturesBound = true;
  const map = $('map');
  let dragging = false, downAt = null;

  const toPin = (e) => {
    const rect = map.getBoundingClientRect();
    return minimap.unproject(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
  };

  map.addEventListener('pointerdown', (e) => {
    if (!app.horizon) return;
    if (app.placing) {
      // While armed, the map is a place-picker rather than a way to walk.
      const rect = map.getBoundingClientRect();
      const at = minimap.unproject(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
      const dist = minimap.planDist(app.pos, at, rect.width);
      store.sample(at.lat, at.lon, dist).then((elev) => {
        openPoiDraft({ lat: at.lat, lon: at.lon, elev, dist, az: bearing(app.pos.lat, app.pos.lon, at.lat, at.lon) });
      });
      return;
    }
    try { map.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    dragging = true;
    downAt = { x: e.clientX, y: e.clientY };
    if (app.mode === 'virtual') minimap.pin = toPin(e);
    $('mapHint').classList.add('gone');
    invalidate();
  });

  map.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (app.mode === 'virtual') minimap.pin = toPin(e);
    invalidate();
  });

  const finish = (e) => {
    if (!dragging) return;
    dragging = false;
    const pin = minimap.pin;
    minimap.pin = null;
    invalidate();
    // A tap opens the big map; a drag (in the virtual panorama) still walks.
    const travel = downAt ? Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) : Infinity;
    if (travel < 8) { openDevMap(); return; }
    if (!pin) return;
    const rect = map.getBoundingClientRect();
    const d = minimap.planDist(app.pos, pin, rect.width);
    if (d < 40) return;                    // a tap, not a move
    recomputeView({ lat: pin.lat, lon: pin.lon, why: 'map' });
  };
  map.addEventListener('pointerup', finish);
  map.addEventListener('pointercancel', () => { dragging = false; minimap.pin = null; invalidate(); });

  $('btnMapToggle').onclick = () => {
    const wrap = $('mapWrap');
    const small = wrap.classList.toggle('collapsed');
    document.body.classList.toggle('map-small', small);
    invalidate();
  };

  // Fly controls
  const held = (btn, fn) => {
    let timer = 0, iv = 0;
    const start = (e) => {
      e.preventDefault();
      fn();
      timer = setTimeout(() => { iv = setInterval(fn, 110); }, 380);
    };
    const stop = () => { clearTimeout(timer); clearInterval(iv); };
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointercancel', stop);
    btn.addEventListener('pointerleave', stop);
  };
  const stepEye = (dir) => {
    const v = settings.eyeOffset;
    // Geometric steps: 25 m matters near the ground, 250 m at altitude.
    const inc = Math.max(25, Math.round(v * 0.22 / 25) * 25);
    setEye(dir > 0 ? v + inc : v - inc);
  };
  held($('btnUp'), () => stepEye(1));
  held($('btnDown'), () => stepEye(-1));
  $('btnGround').onclick = () => setEye(0);

  // Keyboard: walk with WASD / arrows, fly with Q and E.
  window.addEventListener('keydown', (e) => {
    if (!app.running || e.metaKey || e.ctrlKey) return;
    // The big map takes the keys while it is open: arrows pan it,
    // + and − zoom it, Escape closes it. Nothing reaches the view behind.
    if (devMapOpen()) {
      if (e.target.closest?.('input, textarea, select')) return;           // typing a search
      if (e.key === 'Escape') closeDevMap({ back: true });
      else devMap.handleKey(e);
      return;
    }
    const k = e.key.toLowerCase();
    // In camera view you are where you stand: no walking or flying by key
    // (W A S D, the arrows, Q and E), only in the 3D view.
    if (app.mode !== 'virtual' && /^(?:[wasdqe]|arrow(?:up|down|left|right))$/.test(k)) return;
    const far = e.shiftKey ? 4 : 1;
    const stride = Math.max(250, settings.maxDist * 0.02) * far;
    const head = app.lastResult?.heading ?? 0;
    if (e.key === 'Escape') {
      if (ui.poiEditorOpen) ui.closePoiEditor();
      else if (ui.detailOpen) ui.closeDetail();
      else if (app.placing) setPlacing(false);
      else ui.toggleSettings(false);
      return;
    }
    // Typing in a field, or reading a card, must not walk the viewpoint.
    if (e.target?.closest?.('input, textarea, select, [contenteditable]') || ui.detailOpen) return;
    if (k === 'w' || k === 'arrowup') { e.preventDefault(); stepTo(head, stride); }
    else if (k === 's' || k === 'arrowdown') { e.preventDefault(); stepTo(head + 180, stride); }
    else if (k === 'a' || k === 'arrowleft') { e.preventDefault(); stepTo(head - 90, stride); }
    else if (k === 'd' || k === 'arrowright') { e.preventDefault(); stepTo(head + 90, stride); }
    else if (k === 'q') stepEye(-1);
    else if (k === 'e') stepEye(1);
    else if (k === 'm') { settings.showMap = !settings.showMap; saveSettings(); syncMapChrome(); }
  });
}

// ===========================================================================
// Gestures: drag to align / look, pinch to set FOV, tap peaks, double-tap reset
// ===========================================================================

let gesturesBound = false;

function startGestures() {
  if (gesturesBound) return;
  gesturesBound = true;

  const pointers = new Map();
  let pinchStartDist = 0, pinchStartFov = settings.vFovDeg;
  let dragMoved = 0;
  let lastTap = 0, lastTapX = 0, lastTapY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    cancelAnimationFrame(app.swingRaf);      // a hand on the view beats an animation
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragMoved = 0;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y);
      pinchStartFov = settings.vFovDeg;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !app.running) return;
    const prev = pointers.get(e.pointerId);
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchStartDist > 0) {
        settings.vFovDeg = clamp(pinchStartFov * (pinchStartDist / d), 30, 95);
        if (app.mode === 'ar') settings.fovCalibrated = true;
        ui.syncFov();
        saveSettings();
        invalidate();
      }
      return;
    }

    dragMoved += Math.abs(dx) + Math.abs(dy);
    const degPerPx = 1 / (focalPx() * DEG);

    if (app.dragLook) {
      const t = app.tracker;
      t.heading = wrap360(t.heading - dx * degPerPx);
      t.pitch = clamp(t.pitch + dy * degPerPx, -55, 75);
    } else if (app.tracker instanceof OrientationTracker) {
      // Calibration drag: slide the drawn world onto the real one.
      app.tracker.manualYaw += dx * degPerPx;
      app.tracker.manualPitch = clamp(app.tracker.manualPitch + dy * degPerPx, -10, 10);
      ui.setCalReadout(app.tracker.manualYaw);
      if (dragMoved > 30) ui.hint(false);
    }
  });

  canvas.addEventListener('wheel', (e) => {
    if (!app.running) return;
    e.preventDefault();
    const k = Math.exp(Math.sign(e.deltaY) * 0.08);
    settings.vFovDeg = clamp(settings.vFovDeg * k, 30, 95);
    if (app.mode === 'ar') settings.fovCalibrated = true;
    ui.syncFov();
    saveSettings();
    invalidate();
  }, { passive: false });

  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStartDist = 0;

    // tap / double-tap
    if (dragMoved < 8 && e.type === 'pointerup') {
      const now = performance.now();
      const isDouble = now - lastTap < 320 &&
        Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 40;
      lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;

      if (isDouble) {
        if (ui.poiEditorOpen) return;
        // The first tap of the pair has usually opened a card already (and in
        // 3D turned the view to it); the second must not undo that. On one of
        // your points it still means "edit", as it always has.
        if (ui.detailOpen) {
          if (app.detail?.kind === 'poi') ui.onDetailAction('edit');
          return;
        }
        let poi = null, pd = 44;
        for (const hit of app.lastResult?.poiHits ?? []) {
          const d = Math.hypot(hit.x - e.clientX, hit.y - e.clientY);
          if (d < pd) { pd = d; poi = hit.poi; }
        }
        if (poi) { openPoiForEdit(poi); return; }
        resetAlignment();
        return;
      }
      handleTap(e.clientX, e.clientY);
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

function handleTap(x, y) {
  if (!app.lastResult) return;
  // The point editor is open: a stray tap on the view must not throw away
  // what is being typed.
  if (ui.poiEditorOpen) return;

  // Placing a new point takes priority over everything else.
  if (app.placing) { placeFromScreen(x, y); return; }

  // Your own marks are checked first: they are what you put there.
  let poi = null, pd = 40;
  for (const hit of app.lastResult.poiHits ?? []) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    if (d < pd) { pd = d; poi = hit.poi; }
  }
  if (poi) { openDetail(summitFor(poi, app.lastResult.peakHits) ?? poiSubject(poi)); return; }

  // A pointer at the edge to something out of view: the whole chip is the target.
  for (const hit of app.lastResult.trafficEdgeHits ?? []) {
    const r = hit.rect;
    if (x >= r.x - 8 && x <= r.x + r.w + 8 && y >= r.y - 10 && y <= r.y + r.h + 10) {
      openDetail(trafficSubject(hit.item));
      return;
    }
  }

  // Aircraft, ships and summits: whichever is nearest the finger.
  let nearest = null, nd = 44;
  for (const hit of app.lastResult.trafficHits ?? []) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = trafficSubject(hit.item); }
  }
  // A name stacked high above its summit is tapped on the name itself.
  for (const hit of app.lastResult.peakHits) {
    const d = inBox(hit.box, x, y) ? 0 : Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = peakSubject(hit.peak); }
  }
  for (const hit of app.lastResult.placeHits ?? []) {
    const d = inBox(hit.box, x, y) ? 0 : Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = placeSubject(hit.place); }
  }
  if (nearest) { openDetail(nearest); return; }

  // A tap on open landscape puts away whatever is open.
  if (ui.detailOpen) ui.closeDetail();
  ui.toggleSettings(false);
}

const inBox = (b, x, y) => !!b && x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4;

function resetAlignment() {
  if (app.tracker instanceof VirtualOrientation) {
    app.tracker.pitch = 0;
    invalidate();
    ui.toast('View levelled', { ttl: 1800 });
    return;
  }
  if (app.tracker instanceof OrientationTracker) {
    app.tracker.manualYaw = 0;
    app.tracker.manualPitch = 0;
    ui.setCalReadout(0);
    invalidate();
    ui.toast('Alignment reset', { ttl: 2000 });
  }
}

// ===========================================================================
// Auto-align: match the computed contour against the camera image (align.js)
// ===========================================================================

function autoAlign() {
  if (app.mode !== 'ar' || !camera.stream || !app.horizon ||
      !(app.tracker instanceof OrientationTracker)) {
    ui.toast('Auto-align needs the live camera view.', { ttl: 3500 });
    return;
  }

  const vw = canvas.clientWidth, vh = canvas.clientHeight;
  const img = captureFrame(camera.video, vw, vh);
  if (!img) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }

  const focal = focalPx();
  const basis = app.tracker.getBasis();
  const yComp = skylineColumns(projectSkylinePoints(app.horizon, basis, focal, vw, vh), vw, vh, img.width);

  let top = Infinity, bot = -Infinity;
  for (const y of yComp) if (Number.isFinite(y)) { top = Math.min(top, y); bot = Math.max(bot, y); }
  if (!Number.isFinite(top)) {
    ui.toast('No computed skyline in view — point at the mountains first.', { ttl: 4000 });
    return;
  }

  const ppd = focal * DEG * (img.width / vw);   // px per degree at analysis scale
  const pad = 6 * ppd + 30;                     // search band: pitch error + terrain spread
  const yMeas = detectSkyline(img, { top: top - pad, bottom: bot + pad });

  let found = 0;
  for (const y of yMeas) if (y >= 0) found++;
  if (found < yMeas.length * 0.35) {
    ui.toast('Not enough sky/terrain contrast to match — drag to align by hand.', { error: true, ttl: 5000 });
    return;
  }

  const sol = solveAlignment(yMeas, yComp, ppd);
  if (!sol.ok) {
    ui.toast(sol.reason === 'featureless'
      ? 'Ridge too featureless to lock onto — drag to align by hand.'
      : 'No confident match (clouds or foreground clutter?) — drag to align by hand.',
      { error: true, ttl: 5000 });
    return;
  }

  app.tracker.manualYaw = clamp(app.tracker.manualYaw + sol.yawDeg, -45, 45);
  app.tracker.manualPitch = clamp(app.tracker.manualPitch + sol.pitchDeg, -10, 10);
  ui.setCalReadout(app.tracker.manualYaw);
  ui.hint(false);
  invalidate();
  ui.toast(`Aligned to the ridge — matched ${Math.round(sol.inlierFrac * 100)}% of the skyline.`, { ttl: 3500 });
}

// ===========================================================================
// Offline terrain cache (backed by the service worker — see sw.js)
// ===========================================================================

const savedAreas = (n) => `${n} ${n === 1 ? 'area' : 'areas'} of names`;

ui.onSettingsOpened = async () => {
  showPeakStatus();
  try {
    const c = await caches.open(TILE_CACHE_NAME);
    const tiles = (await c.keys()).length;
    const counts = await Promise.all([namesCache, namesPCache, peakCache].map(c => c.count().catch(() => 0)));
    const areas = counts.reduce((a, b) => a + b, 0);
    ui.setCacheInfo(`${tiles} tiles, ${savedAreas(areas)}`);
  } catch { ui.setCacheInfo('unavailable'); }
};

ui.onClearCache = async () => {
  try {
    await caches.delete(TILE_CACHE_NAME);
    await peakCache.clear();      // one store holds every kind of name answer
    ui.setCacheInfo(`0 tiles, ${savedAreas(0)}`);
    ui.toast('Saved terrain and peak names cleared.', { ttl: 2500 });
  } catch {
    ui.toast('Could not clear the saved data in this browser.', { error: true, ttl: 3500 });
  }
};

// Stop drawing while the app is in the background, and pick the wake lock
// back up on return (the browser drops it whenever the page is hidden).
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAnimationFrame(app.raf);
    app.raf = 0;
    releaseWake();
    traffic.pause();
  } else if (app.running) {
    traffic.resume();
    invalidate();
    cancelAnimationFrame(app.raf);
    startLoop();
    if (app.mode === 'ar') keepAwake();
  }
});

// Rotating the phone changes the camera's cover-crop, so the visible field
// of view changes with it.
const onGeometryChange = () => {
  invalidate();
  if (app.running && app.mode === 'ar') setTimeout(autoFov, 250);
};
window.addEventListener('resize', onGeometryChange);
window.addEventListener('orientationchange', onGeometryChange);
screen.orientation?.addEventListener?.('change', onGeometryChange);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* http / unsupported */ });
  });
}
