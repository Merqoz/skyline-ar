// ---------------------------------------------------------------------------
// A session, from the start screen to ✕: where to stand (GPS, typed or from the
// address), sensors and camera, the screen kept awake, and loading the terrain
// with its progress ring.
// ---------------------------------------------------------------------------

import { EYE_HEIGHT_M, saveSettings, settings } from '../config.js';
import { clamp, wrap360 } from '../geo.js';
import { computeHorizon, horizonAngleAt, planTiles } from '../horizon.js';
import { OrientationTracker, VirtualOrientation } from '../sensors.js';
import { $, app, camera, canvas, location, logFailure, noGps, renderer, store, traffic, ui } from './state.js';
import { invalidate, startLoop } from './loop.js';
import { loadNames, placesWanted, reAnnotatePeaks, reAnnotatePlaces } from './nameflow.js';
import { refreshWays, stopWays } from './waysflow.js';
import { applyDeclination, onPositionUpdate } from './viewpoint.js';
import { refreshPois, setPlacing } from './points.js';
import { startSunClock, updateSun } from './sunbar.js';
import { clearPeek } from './cards.js';
import { closeDevMap, syncMapChrome } from './bigmap.js';
import { startGestures, startMapGestures } from './controls.js';
import { knownLensFov, syncLens } from './lens.js';
import { phoneModel } from '../device.js';

export function initFromUrlAndSettings() {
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

export async function startSession(mode) {
  if (app.starting || app.running) return;   // ignore a double tap
  app.starting = true;
  app.mode = mode;
  app.zoom = 1;                              // each view starts unzoomed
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
      // as the iPhone's Compass app: the compass leads all the time (Settings → Camera and compass)
      tracker.followCompass = settings.compassLeads !== false;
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
        // the phone, now its cameras can be named: its lens sets the starting scale (until the skyline measures it)
        app.phone = await phoneModel(camera.info?.cameras).catch(() => app.phone ?? null);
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
    app.gpsFix = { ...pos };       // where GPS (or the coordinates given) put you: Align's viewpoint corrections are measured from it
    app.eyeNudge = 0;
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
    syncLens();
    startLoop();
    startGestures();
    startMapGestures();
    syncMapChrome();
    startSunClock();
    updateSun({ full: true });
    refreshPois().catch(logFailure('drawing your points'));
    traffic.setArea(pos.lat, pos.lon, settings.maxDist / 1000);
    traffic.start();

    if (mode === 'ar') {
      location.watch(onPositionUpdate);
      keepAwake();
      setTimeout(checkSensorReality, 1600);
      if (!app.hintShown) {
        $('hint').textContent = 'Line the contour up with the real ridge — drag it, or tap the snap button · pinch to zoom';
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

export function stopSession() {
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
  stopWays();
  app.lastPick = null;
  app.wholePath = null;
  app.wholePathAsk = null;
  app.islands = null;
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
  app.zoom = 1;
  syncLens();
  ui.showStart();
}

/** Abort a terrain load from the progress screen and go back to the start. */
export function cancelLoading() {
  app.epoch++;
  app.abort?.abort(new DOMException('cancelled', 'AbortError'));
  app.abort = null;
  if (app.running) { ui.setCancelVisible(false); ui.showHUD(); }
  else { ui.setCancelVisible(false); abandonStart(); }
}

// ---- screen wake lock: standing outdoors, the screen must not sleep -------
export async function keepAwake() {
  try { app.wakeLock = await navigator.wakeLock?.request('screen') ?? null; }
  catch { /* unsupported or denied — not fatal */ }
}
export function releaseWake() {
  try { app.wakeLock?.release(); } catch { /* ignore */ }
  app.wakeLock = null;
}

/**
 * Set the field of view from the camera's own frame geometry and, when the
 * phone is known, its lens (device.js: 24 mm on the Pro iPhones since the
 * 14 Pro, 26 mm on most others) — unless it has been scaled by hand or
 * measured from the skyline. Re-run on rotation, because the cover-crop (and
 * therefore the visible FOV) changes with screen shape.
 */
export function autoFov() {
  if (settings.fovCalibrated || !camera.stream) return;
  const lens = knownLensFov();
  const f = camera.estimateFov(canvas.clientWidth, canvas.clientHeight, lens ?? 67);
  if (f && f > 25 && f < 100) {
    settings.vFovDeg = Math.round(f * 10) / 10;
    settings.fovFrom = lens ? 'lens' : 'camera';
    ui.syncFov();
    syncLens();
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

export async function loadTerrain(lat, lon) {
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
    refreshPois(myEpoch).catch(logFailure('drawing your points'));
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
    if (app.rawPeaks) reAnnotatePeaks().catch(logFailure('marking the visible summits'));
    if (app.rawPlaces && placesWanted()) reAnnotatePlaces().catch(logFailure('marking the visible places'));
    // Trails and roads, when switched on: fetched for here, or draped again.
    refreshWays();
    return horizon;
  } catch (e) {
    if (e?.name === 'AbortError' || stale()) return null;
    throw e;
  }
}
