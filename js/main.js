// ---------------------------------------------------------------------------
// SkylineAR — the start of the app.
//
// Flow:  start screen → permissions → load terrain (progress) → live view.
// Two modes share the same terrain engine and renderer:
//   AR      — camera feed behind the canvas, device sensors drive the view
//   virtual — synthetic panorama, drag/pinch drives the view
//
// This file wires the start screen and the buttons along the top, tracking
// without GPS, auto-align, and what happens when the page is hidden or turned.
// Everything else lives in js/app/, one file per part of the app; js/app/state.js
// holds what they share.
// ---------------------------------------------------------------------------

import { EYE_HEIGHT_M, TILE_CACHE_NAME, settings } from './config.js';
import { OrientationTracker, VirtualOrientation } from './sensors.js';
import { $, app, camera, canvas, location, logFailure, noGps, pois, renderer, store, traffic, ui } from './app/state.js';
import { focalPx, invalidate, startLoop } from './app/loop.js';
import { autoFov, cancelLoading, initFromUrlAndSettings, keepAwake, loadTerrain, releaseWake, startSession, stopSession } from './app/session.js';
import { kvCache, kvPCache, loadNames, namesCache, namesPCache, peakCache, peaksCover, placesCover, placesWanted, reAnnotatePeaks, reAnnotatePlaces, showPeakStatus } from './app/nameflow.js';
import { applyDeclination, queueRecompute, recomputeView } from './app/viewpoint.js';
import { configureTraffic, syncSideNotes } from './app/trafficui.js';
import { applyTag, syncOnScreen } from './app/onscreen.js';
import { backToGps, devMap, syncMapChrome, syncMapWays } from './app/bigmap.js';
import { refreshWays, showWaysStatus } from './app/waysflow.js';
import { resetAlignment } from './app/controls.js';
import { alignHooks, alignNow, compassLeadsChanged, saveAlignFrame, seesChanged, startAutoAlign } from './app/autoalign.js';
import { auroraHooks, updateAurora } from './app/aurora.js';
import { bindLens, deviceRows } from './app/lens.js';
import { aiSettingChanged, bindAiPanel } from './app/aipanel.js';
import { afterCleanTest, cleanTestNote } from './app/testsetup.js';
import { startCollecting } from './app/collect.js';
import { latestMask, maskState } from './app/skymask.js';
import { framesZip, state as collectState, step as collectStep } from './app/collect.js';
import { phoneModel } from './device.js';

// ?debug exposes the internals to the console (and to automated tours).
if (new URLSearchParams(window.location.search).has('debug')) {
  window.__skylinear = { app, renderer, ui, settings, traffic, noGps, pois, align: alignHooks, focalPx, resetAlignment,
    skyMask: { maskState, latestMask }, collect: { state: collectState, step: collectStep, framesZip },
    aurora: { hooks: auroraHooks, update: updateAurora } };
  Object.defineProperty(window.__skylinear, 'devMap', { get: () => devMap });   // whichever map is in use
}

// Canvas text only picks up a web font once it has loaded; ask for the faces
// the renderer uses up front and redraw the moment they arrive.
if (document.fonts?.load) {
  Promise.all([
    document.fonts.load('700 13px Archivo'),
    document.fonts.load('600 12px Archivo'),
    document.fonts.load('500 11px "Martian Mono"'),
  ]).then(() => invalidate()).catch(() => { /* offline: the fallback fonts stand in */ });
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
$('btnAlign').onclick = () => alignNow();
$('btnSaveFrame').onclick = () => saveAlignFrame();
bindAiPanel();
// just loaded by Settings → Testing → Start a clean test: say what runs, and collect frames in the camera view
{
  const was = afterCleanTest();
  if (was) { startCollecting(); setTimeout(() => ui.toast(cleanTestNote(was), { ttl: 9000 }), 600); }
}
$('btnExit').onclick = () => stopSession();
$('btnResetCal').onclick = () => resetAlignment();
$('btnRefresh').onclick = () => { if (app.pos) loadTerrain(app.pos.lat, app.pos.lon); };

ui.onCancelLoad = () => cancelLoading();
ui.onTrueNorthChanged = () => { applyDeclination(); invalidate(); };
ui.onMapToggled = () => syncMapChrome();
ui.onEyeChanged = () => queueRecompute({ why: 'eye' }, 160);
ui.onViewDistChanged = () => {
  if (app.running && app.pos) {
    traffic.setArea(app.pos.lat, app.pos.lon, settings.maxDist / 1000);
    loadTerrain(app.pos.lat, app.pos.lon);
  }
};
ui.onSettingsChanged = (what) => {
  if (what === 'aiSky') aiSettingChanged();
  if (what === 'showAlignSeen' && !settings.showAlignSeen) renderer.alignMask = null;
  if (what === 'outlines' && !settings.outlines) renderer.alignOutlines = null;
  if (what === 'sunMoon' && !settings.sunMoon) renderer.alignSky = null;
  if (what === 'showAlignSeen' || what === 'aiSky' || what === 'autoAlign') seesChanged();
  if (what === 'compassLeads') compassLeadsChanged();
  if (what === 'showAurora') updateAurora({ force: settings.showAurora !== false });
  ui.syncFov();
  syncSideNotes();
  syncOnScreen();
  if (what === 'tag') applyTag();
  invalidate();
  if (what === 'peaks' && app.horizon && app.pos) {
    // Small tops, and crowds of them: the list in hand, named again.
    if (peaksCover(app.pos.lat, app.pos.lon)) reAnnotatePeaks();
    else loadNames(app.pos.lat, app.pos.lon, { settle: true });
  }
  if (what === 'namesSource') {
    // The names on screen came from the other source first: ask afresh (a
    // saved answer of the chosen source's serves at once).
    if (app.horizon && app.pos) loadNames(app.pos.lat, app.pos.lon, { user: true, renew: true });
    showPeakStatus();
  }
  if (what === 'ways') {
    refreshWays();
    syncMapWays();
  }
  if (what === 'places' && app.horizon && app.pos) {
    if (!placesWanted()) { renderer.setPlaces([]); invalidate(); }
    else if (placesCover(app.pos.lat, app.pos.lon)) reAnnotatePlaces().catch(logFailure('marking the visible places'));
    else loadNames(app.pos.lat, app.pos.lon, { settle: true });
    showPeakStatus();
  }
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
        viewW: canvas.clientWidth, viewH: canvas.clientHeight, zoom: app.zoom || 1 };
    },
    moveView: (lat, lon) => { if (app.running) recomputeView({ lat, lon, why: 'track' }); },
    holdGps: (on) => { app.noGpsHold = !!on; },
    onGps: (cb) => { noGps.gpsListeners.add(cb); return () => noGps.gpsListeners.delete(cb); },
    correctHeading: (deg) => {
      // A fix measures the compass error as well: turn the view by it, the
      // way the snap button does (manualYaw runs opposite to the heading).
      if (!Number.isFinite(deg) || app.mode !== 'ar') return;
      if (app.tracker instanceof OrientationTracker) {
        app.tracker.manualYaw = ((((app.tracker.manualYaw - deg + 180) % 360) + 360) % 360) - 180;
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
syncOnScreen();
startAutoAlign();            // Align by itself (app/autoalign.js): it waits for the camera view
bindLens();                  // the zoom and the lines' scale (app/lens.js)
phoneModel().then((p) => { app.phone ??= p; }).catch(() => {});   // the phone, as far as a page can tell (its cameras once allowed)

// ===========================================================================
// Offline terrain cache (backed by the service worker — see sw.js)
// ===========================================================================

const savedAreas = (n) => `${n} ${n === 1 ? 'area' : 'areas'} of names`;

ui.onSettingsOpened = async () => {
  showPeakStatus();
  showWaysStatus();
  ui.setDeviceInfo(deviceRows());
  try {
    const c = await caches.open(TILE_CACHE_NAME);
    const tiles = (await c.keys()).length;
    const counts = await Promise.all([namesCache, namesPCache, peakCache, kvCache, kvPCache].map(c => c.count().catch(() => 0)));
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
