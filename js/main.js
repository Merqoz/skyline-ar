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
import { computeHorizon } from './horizon.js';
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

$('btnAR').onclick = () => startSession('ar');
$('btnVirtual').onclick = () => startSession('virtual');

// HUD buttons
$('btnSettings').onclick = () => ui.toggleSettings();
$('btnAlign').onclick = () => autoAlign();
$('btnExit').onclick = () => stopSession();
$('btnResetCal').onclick = () => resetAlignment();
$('btnRefresh').onclick = () => { if (app.pos) loadTerrain(app.pos.lat, app.pos.lon); };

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
  app.mode = mode;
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
      } catch (e) {
        ui.toast(`${e.message} Continuing without camera.`, { error: true, ttl: 6000 });
      }
    } else {
      app.tracker = new VirtualOrientation();
      app.dragLook = true;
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
        ui.showStart();
        return;
      }
    }
    app.pos = pos;
    settings.lastLat = pos.lat.toFixed(5);
    settings.lastLon = pos.lon.toFixed(5);
    saveSettings();

    // --- terrain ---
    await loadTerrain(pos.lat, pos.lon);

    // --- go live ---
    app.running = true;
    app.cardArmedAt = performance.now() + 2000;
    ui.showHUD();
    startLoop();
    startGestures();

    if (mode === 'ar') {
      location.watch(onPositionUpdate);
      setTimeout(checkSensorReality, 1600);
      if (!app.hintShown) { ui.hint(true); app.hintShown = true; setTimeout(() => ui.hint(false), 9000); }
    }
  } catch (e) {
    console.error(e);
    ui.toast(`Could not start: ${e.message ?? e}`, { error: true, ttl: 8000 });
    ui.showStart();
  }
}

function stopSession() {
  app.running = false;
  cancelAnimationFrame(app.raf);
  camera.stop();
  location.stop();
  if (app.tracker instanceof OrientationTracker) app.tracker.stop();
  app.tracker = null;
  app.horizon = null;
  app.rawPeaks = null;
  renderer.setHorizon(null);
  renderer.setPeaks([]);
  ui.toggleSettings(false);
  ui.showStart();
}

/** Desktop / sensor-less fallback: keep AR visuals, steer by dragging. */
function checkSensorReality() {
  const t = app.tracker;
  if (!(t instanceof OrientationTracker) || !app.running) return;
  if (!t.hasEvent) {
    const v = new VirtualOrientation();
    v.pitch = 2;
    app.tracker = v;
    app.dragLook = true;
    ui.toast('No motion sensors detected — drag to look around.', { ttl: 6000 });
  } else if (!t.absolute) {
    ui.toast('Compass not available — drag sideways until the contour matches.', { ttl: 7000 });
  }
}

// ===========================================================================
// Terrain + peaks
// ===========================================================================

async function loadTerrain(lat, lon) {
  const wasRunning = app.running;
  if (wasRunning) ui.showProgress('Reading the landscape…');
  else ui.progress('Reading the landscape…', 0.1, '');

  store.clearFailed();                     // give bad tiles another chance on ⟳
  const failedBefore = store.failedCount;
  store.onTile = (n) => ui.progress(null, null, `${n} elevation tiles`);

  const horizon = await computeHorizon(store, lat, lon, settings.maxDist, (f) => {
    ui.progress('Tracing the skyline…', 0.1 + f * 0.9, null);
  });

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

  if (wasRunning) ui.showHUD();

  // Peak names load in the background — the contour never waits for them.
  loadPeaks(lat, lon).catch(() => {});
  return horizon;
}

async function loadPeaks(lat, lon) {
  try {
    app.rawPeaks = await fetchPeaks(lat, lon, settings.maxDist);
  } catch (e) {
    ui.toast('Peak database unreachable — contour works, names will be missing.', { error: true, ttl: 6000 });
    return;
  }
  await reAnnotatePeaks();
}

async function reAnnotatePeaks() {
  if (!app.horizon || !app.rawPeaks) return;
  const peaks = await annotatePeaks(app.rawPeaks, store, app.horizon, {
    includeUnnamed: settings.includeUnnamed,
  });
  renderer.setPeaks(peaks);
  invalidate();
  if (peaks.length) ui.toast(`${peaks.length} visible peaks identified`, { ttl: 3000 });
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
      const hp = app.tracker.headingPitch();
      const bits = [];
      if (app.horizon) bits.push(`⛰ ${fmtElev(app.horizon.obsElev - EYE_HEIGHT_M)}`);
      bits.push(`${Math.round(wrap360(hp.heading))}°`);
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
  if (center && app.tracker) {
    const pitch = app.tracker.headingPitch().pitch;
    if (Math.abs(pitch - center.angle) < 1.6 && center.dist > 0) {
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
        ui.syncFov();
        saveSettings();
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

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* http / unsupported */ });
  });
}
