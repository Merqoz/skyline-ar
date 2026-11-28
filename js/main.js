// ---------------------------------------------------------------------------
// SkylineAR — main orchestrator.
//
// Flow:  start screen → permissions → load terrain (progress) → live view.
// Two modes share the same terrain engine and renderer:
//   AR      — camera feed behind the canvas, device sensors drive the view
//   virtual — synthetic panorama, drag/pinch drives the view
// ---------------------------------------------------------------------------

import { EYE_HEIGHT_M, TILE_CACHE_NAME, settings, saveSettings } from './config.js';
import { DEG, clamp, fmtElev, wrap360 } from './geo.js';
import { TileStore } from './elevation.js';
import { computeHorizon, planTiles } from './horizon.js';
import { fetchPeaks, annotatePeaks } from './peaks.js';
import { OrientationTracker, VirtualOrientation, LocationTracker } from './sensors.js';
import { Camera } from './camera.js';
import { Renderer, projectSkylinePoints } from './renderer.js';
import { captureFrame, detectSkyline, skylineColumns, solveAlignment } from './align.js';
import { UI } from './ui.js';

const $ = (id) => document.getElementById(id);

const ui = new UI();
const canvas = $('view');
const renderer = new Renderer(canvas);
const store = new TileStore();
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
  lastCardKey: null,
  cardArmedAt: 0,
  lastResult: null,
  hintShown: false,
  starting: false,
  epoch: 0,              // bumped whenever a load is superseded or cancelled
  abort: null,           // AbortController for the in-flight terrain load
  wakeLock: null,
};

// Render-on-change: the loop only redraws when the view moved or something
// below called invalidate(). Cuts battery drain massively on a still phone.
let needsRedraw = true;
const invalidate = () => { needsRedraw = true; };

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
  ui.setLocStatus('example: Åndalsnes, Romsdalen', true);
  ui.toast('Example position set — try "Virtual panorama".', { ttl: 4000 });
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
ui.onViewDistChanged = () => { if (app.running && app.pos) loadTerrain(app.pos.lat, app.pos.lon); };
ui.onSettingsChanged = (what) => {
  ui.syncFov();
  invalidate();
  if (what === 'peaks' && app.horizon && app.rawPeaks) reAnnotatePeaks();
};

function initFromUrlAndSettings() {
  const q = new URLSearchParams(window.location.search);
  const lat = q.get('lat') ?? settings.lastLat;
  const lon = q.get('lon') ?? settings.lastLon;
  if (lat != null) $('inLat').value = lat;
  if (lon != null) $('inLon').value = lon;
  if (lat != null && lon != null) ui.setLocStatus('saved position', true);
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

    if (mode === 'ar') {
      location.watch(onPositionUpdate);
      keepAwake();
      setTimeout(checkSensorReality, 1600);
      if (!app.hintShown) { ui.hint(true); app.hintShown = true; setTimeout(() => ui.hint(false), 9000); }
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
  renderer.setHorizon(null);
  renderer.setPeaks([]);
  app.lastResult = null;
  ui.toggleSettings(false);
  ui.setCancelVisible(false);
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

/** Desktop / sensor-less fallback: keep AR visuals, steer by dragging. */
function checkSensorReality() {
  const t = app.tracker;
  if (!(t instanceof OrientationTracker) || !app.running) return;
  if (!t.hasEvent) {
    const v = new VirtualOrientation();
    // Carry the current aim over so the view doesn't snap to north.
    v.heading = app.lastResult?.heading ?? 0;
    v.pitch = clamp(app.lastResult?.pitch ?? 2, -40, 60);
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

    const horizon = await computeHorizon(store, lat, lon, settings.maxDist, (f) => {
      ui.progress('Tracing the skyline…', 0.6 + f * 0.4, null);
    }, ac.signal);
    if (stale()) return null;

    app.horizon = horizon;
    app.pos = { lat, lon };
    renderer.setHorizon(horizon);
    renderer.setPeaks([]);
    invalidate();

    const failedNow = store.failedCount - failedBefore;
    if (failedNow > 2) {
      ui.toast(
        `${failedNow} elevation tiles didn't load — parts of the contour may be flat or missing. Tap ⟳ to retry.`,
        { error: true, ttl: 8000 });
    }

    // Face the most dramatic direction first in virtual mode.
    if (app.tracker instanceof VirtualOrientation) {
      let best = 0;
      for (let i = 0; i < horizon.n; i++) if (horizon.skyline[i] > horizon.skyline[best]) best = i;
      app.tracker.heading = best * horizon.azStep;
      app.tracker.pitch = clamp(horizon.skyline[best] * 0.5, 0, 12);
    }

    ui.setCancelVisible(false);
    if (wasRunning) ui.showHUD();

    // Peak names load in the background — the contour never waits for them.
    loadPeaks(lat, lon, myEpoch).catch(() => {});
    return horizon;
  } catch (e) {
    if (e?.name === 'AbortError' || stale()) return null;
    throw e;
  }
}

async function loadPeaks(lat, lon, epoch) {
  try {
    const raw = await fetchPeaks(lat, lon, settings.maxDist, app.abort?.signal);
    if (epoch !== app.epoch) return;          // a newer load superseded us
    app.rawPeaks = raw;
  } catch (e) {
    if (e?.name === 'AbortError' || epoch !== app.epoch) return;
    ui.toast('Peak names unavailable right now — the contour still works. Tap ⟳ to retry.',
      { error: true, ttl: 6000 });
    return;
  }
  await reAnnotatePeaks(epoch);
}

async function reAnnotatePeaks(epoch = app.epoch) {
  if (!app.horizon || !app.rawPeaks) return;
  const peaks = await annotatePeaks(app.rawPeaks, store, app.horizon, {
    includeUnnamed: settings.includeUnnamed,
  });
  if (epoch !== app.epoch || !app.running) return;
  renderer.setPeaks(peaks);
  invalidate();
  ui.toast(peaks.length
    ? `${peaks.length} visible peaks identified`
    : 'No named peaks in view from here', { ttl: 3000 });
}

function onPositionUpdate(p) {
  app.gpsAccuracy = p.coords.accuracy;
  if (!app.pos) return;
  const moved = 111320 * Math.hypot(
    p.coords.latitude - app.pos.lat,
    (p.coords.longitude - app.pos.lon) * Math.cos(app.pos.lat * DEG));
  if (moved > 250 && !app._movePrompt) {
    app._movePrompt = true;
    ui.toast(`You've moved ${Math.round(moved)} m.`, {
      actionLabel: 'Update terrain',
      action: () => { app._movePrompt = false; loadTerrain(p.coords.latitude, p.coords.longitude); },
      ttl: 10000,
    });
    setTimeout(() => { app._movePrompt = false; }, 11000);
  }
}

// ===========================================================================
// Render loop
// ===========================================================================

function focalPx() {
  return (canvas.clientHeight / 2) / Math.tan((settings.vFovDeg / 2) * DEG);
}

let lastPill = 0;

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

    if (needsRedraw) {
      needsRedraw = false;
      sig = { f: basis.f, u: basis.u, focal, w, h, mode };
      app.lastResult = renderer.render({ basis, focal, mode, settings });
      updateCenterCard();
    }

    if (t - lastPill > 250) {
      lastPill = t;
      const r = app.lastResult;
      const bits = [];
      if (app.horizon) bits.push(`⛰ ${fmtElev(app.horizon.obsElev - EYE_HEIGHT_M)}`);
      if (r) bits.push(`${Math.round(r.heading)}° ${r.pitch >= 0 ? '+' : ''}${r.pitch.toFixed(0)}°`);
      if (app.gpsAccuracy != null && app.mode === 'ar') bits.push(`gps ±${Math.round(app.gpsAccuracy)} m`);
      ui.pill(bits.join(' · '));
    }
    app.raf = requestAnimationFrame(frame);
  };
  app.raf = requestAnimationFrame(frame);
}

function updateCenterCard() {
  if (!app.lastResult || performance.now() < app.cardArmedAt) return;
  const { center, peakHits } = app.lastResult;
  const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;

  let nearest = null, nd = 46;
  for (const hit of peakHits) {
    const d = Math.hypot(hit.x - cx, hit.y - cy);
    if (d < nd) { nd = d; nearest = hit.peak; }
  }

  if (nearest) {
    const key = `p${nearest.id}`;
    if (key !== app.lastCardKey) {
      app.lastCardKey = key;
      renderer.selectedId = nearest.id;
      invalidate();
      ui.showPeakCard(nearest);
    }
    return;
  }

  if (renderer.selectedId !== null) { renderer.selectedId = null; invalidate(); }
  if (center) {
    if (Math.abs(app.lastResult.pitch - center.angle) < 1.6 && center.dist > 0) {
      const key = `r${Math.round(center.az / 4)}`;
      if (key !== app.lastCardKey) {
        app.lastCardKey = key;
        ui.showRidgeCard(center);
      }
      return;
    }
  }
  app.lastCardKey = null;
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
    canvas.setPointerCapture(e.pointerId);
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

      if (isDouble) { resetAlignment(); return; }
      handleTap(e.clientX, e.clientY);
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

function handleTap(x, y) {
  if (!app.lastResult) return;
  let nearest = null, nd = 44;
  for (const hit of app.lastResult.peakHits) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = hit.peak; }
  }
  if (nearest) {
    renderer.selectedId = nearest.id;
    app.lastCardKey = `p${nearest.id}`;
    invalidate();
    ui.showPeakCard(nearest);
  } else {
    ui.toggleSettings(false);
  }
}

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

ui.onSettingsOpened = async () => {
  try {
    const c = await caches.open(TILE_CACHE_NAME);
    ui.setCacheInfo(`${(await c.keys()).length} tiles`);
  } catch { ui.setCacheInfo('unavailable'); }
};

ui.onClearCache = async () => {
  try {
    await caches.delete(TILE_CACHE_NAME);
    ui.setCacheInfo('0 tiles');
    ui.toast('Offline terrain cache cleared.', { ttl: 2500 });
  } catch {
    ui.toast('Could not clear the cache in this browser.', { error: true, ttl: 3500 });
  }
};

// Stop drawing while the app is in the background, and pick the wake lock
// back up on return (the browser drops it whenever the page is hidden).
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelAnimationFrame(app.raf);
    app.raf = 0;
    releaseWake();
  } else if (app.running) {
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
