// ---------------------------------------------------------------------------
// The render loop: one frame whenever something has changed (invalidate), the
// readout and the photo-like view, and how much of the screen's foot the
// bottom controls cover.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { DEG, RAD, headingFromBasis, pitchFromBasis } from '../geo.js';
import { PhotoView } from '../photoview.js';
import { placeTraffic } from '../traffic.js';
import { $, TRAFFIC_FRAME_MS, app, camera, canvas, groundAt, mapCovers, renderer, traffic, ui } from './state.js';
import { updateAim } from './cards.js';
import { drawMap } from './bigmap.js';
import { lineBehind } from './wholepath.js';
import { drawCompass } from './compassui.js';
import { easeAlign, viewLead } from './autoalign.js';
import { placeLens } from './lens.js';

// Render-on-change: the loop only redraws when the view moved or something
// below called invalidate(). Cuts battery drain massively on a still phone.
let needsRedraw = true;
export const invalidate = () => { needsRedraw = true; };

// ===========================================================================
// Render loop
// ===========================================================================

/** Pixels per unit of tangent: the field of view at 1× (the lines' scale), times the pinch zoom. */
export function focalPx() {
  return (canvas.clientHeight / 2) / Math.tan((settings.vFovDeg / 2) * DEG) * (app.zoom || 1);
}

let lastPill = 0;

// The photo-like 3D view (photoview.js): made the first time the 3D view is
// drawn, if the GPU can draw it at all.
let photoTried = false;
function ensurePhoto(mode) {
  if (photoTried || mode !== 'virtual') return;
  photoTried = true;
  const el = document.getElementById('photo');
  if (!el) return;
  const pv = new PhotoView(el);
  pv.onRedraw = invalidate;
  if (pv.ready) renderer.photo = pv;
}

// The same terrain over the camera (Settings → Experimental): made the first
// time the camera view is drawn with the switch on.
let overTried = false;
function ensureOverTerrain(mode) {
  if (overTried || mode !== 'ar' || !settings.terrainOver) return;
  overTried = true;
  const el = document.getElementById('terrainOver');
  if (!el) return;
  const pv = new PhotoView(el, { overlay: true });
  pv.onRedraw = invalidate;
  if (pv.ready) renderer.overTerrain = pv;
}

// The view counts as "moved" past ~0.03° of rotation — under that, sensor
// smoothing has converged and redrawing identical pixels just burns battery.
const COS_STILL = Math.cos(0.03 * DEG);

export function startLoop() {
  let sig = null; // last-rendered view signature
  let lastT = 0;

  const frame = (t) => {
    if (!app.running) return;
    // Align by itself eases its corrections in, a little each frame.
    easeAlign(lastT ? Math.min(0.25, (t - lastT) / 1000) : 0);
    lastT = t;

    const basis = app.tracker.getBasis();
    const focal = focalPx();
    const mode = app.mode === 'ar' && camera.stream ? 'ar' : 'virtual';
    const w = canvas.clientWidth, h = canvas.clientHeight;

    // The big map over the view: nothing of it is drawn (bigmap.js; closing it asks for a frame) — but the aircraft
    // and ships on the map go on moving, and its slice of view still turns with the phone.
    if (mapCovers()) {
      if (needsRedraw || t - app.trafficAt >= TRAFFIC_FRAME_MS) {
        needsRedraw = false;
        underMap(t, basis, focal, w);
      }
      app.raf = requestAnimationFrame(frame);
      return;
    }

    const still = sig &&
      (basis.f.x * sig.f.x + basis.f.y * sig.f.y + basis.f.z * sig.f.z) > COS_STILL &&
      (basis.u.x * sig.u.x + basis.u.y * sig.u.y + basis.u.z * sig.u.z) > COS_STILL &&
      focal === sig.focal && w === sig.w && h === sig.h && mode === sig.mode;
    if (!still) needsRedraw = true;
    // Aircraft and ships keep moving when the view does not.
    const live = traffic.data.aircraft.length + traffic.data.vessels.length > 0;
    if (!needsRedraw && (live || renderer.traffic.length) && t - app.trafficAt > TRAFFIC_FRAME_MS) needsRedraw = true;
    // A "possible moon" (or sun) offered to tap: it pulses, and stays on the moon in the picture if the view is
    // dragged; gone once no longer offered (8 s after Align last saw it), the view drawn once more without it
    const ask = renderer.skyAsk;
    if (ask && performance.now() - ask.at > 8000) { renderer.skyAsk = null; needsRedraw = true; }
    else if (ask) {
      ask.dYaw = (app.tracker.manualYaw ?? 0) - ask.yaw;
      ask.dPitch = (app.tracker.manualPitch ?? 0) - ask.pitch;
      if (t - (ask.drawnAt ?? 0) > 50) needsRedraw = true;
    }

    if (needsRedraw) {
      needsRedraw = false;
      sig = { f: basis.f, u: basis.u, focal, w, h, mode };
      ensurePhoto(mode);
      ensureOverTerrain(mode);
      renderer.insets.bottom = bottomInset();
      if (mode === 'ar') placeLens();              // the zoom pill rides just above the timeline
      app.trafficAt = t;
      renderer.traffic = live
        ? placeTraffic(traffic.items(), app.horizon, Date.now(), groundAt, lineBehind)
        : [];
      app.lastResult = renderer.render({ basis, focal, mode, settings });
      drawCompass(app.lastResult.heading);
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
        marks: app.mode === 'ar' && app.tracker?.held ? app.tracker.markers.length : 0,
        compassAcc: app.mode === 'ar' && app.tracker?.followCompass ? app.tracker.compassAccuracy : null,
        lead: app.mode === 'ar' && app.tracker?.followCompass ? viewLead() : null,
      });
    }
    app.raf = requestAnimationFrame(frame);
  };
  app.raf = requestAnimationFrame(frame);
}

/**
 * Under the big map, four times a second and whenever something changed: the aircraft and ships placed afresh (the
 * map draws them where they are now), and where the view faces and how wide it sees (the map's slice of view) —
 * without drawing anything.
 */
function underMap(t, basis, focal, w) {
  app.trafficAt = t;
  const live = traffic.data.aircraft.length + traffic.data.vessels.length > 0;
  renderer.traffic = live ? placeTraffic(traffic.items(), app.horizon, Date.now(), groundAt, lineBehind) : [];
  if (app.lastResult && w > 0) {
    app.lastResult = { ...app.lastResult, heading: headingFromBasis(basis.f, basis.u), pitch: pitchFromBasis(basis.f),
      hfov: 2 * Math.atan((w / 2) / focal) * RAD };
  }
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
