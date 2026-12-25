// ---------------------------------------------------------------------------
// Hands on the app: dragging, pinching and tapping the view, the small map's
// gestures, the height buttons, the keyboard, and undoing a calibration drag.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { DEG, bearing, clamp, wrap360 } from '../geo.js';
import { OrientationTracker, VirtualOrientation } from '../sensors.js';
import { peakSubject, placeSubject, poiSubject, trafficSubject } from '../details.js';
import { $, app, canvas, minimap, store, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';
import { recomputeView, setEye, stepTo } from './viewpoint.js';
import { openPoiDraft, openPoiForEdit, placeFromScreen, setPlacing } from './points.js';
import { askPeek, dismissPeek, openDetail, summitFor } from './cards.js';
import { closeDevMap, devMap, devMapOpen, openDevMap, syncMapChrome } from './bigmap.js';
import { anchorView, approveSkyAt, forgetHere, forgetPlace, resetAutoAlign } from './autoalign.js';
import { fovTimes, scaleBarOpen, scaleByHand, setZoom } from './lens.js';

// Set up once: a second session (after ✕) reuses these. Without the guard,
// each new session added another copy, so one tap on ↑ climbed 50 m, then
// 75 m, and the M key toggled the map twice, back to where it was.
let mapGesturesBound = false;
export function startMapGestures() {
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
      // A card opened from the map closes first, then the map.
      if (e.key === 'Escape') {
        if (ui.poiEditorOpen) ui.closePoiEditor();
        else if (ui.detailOpen) ui.closeDetail();
        else closeDevMap({ back: true });
      } else if (!ui.detailOpen && !ui.poiEditorOpen) devMap.handleKey(e);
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
// Gestures: drag to align / look, pinch to zoom (with the hand-scale slider
// open: to scale the lines), tap peaks, double-tap reset
// ===========================================================================

let gesturesBound = false;

export function startGestures() {
  if (gesturesBound) return;
  gesturesBound = true;

  const pointers = new Map();
  let pinchStartDist = 0, pinchStartFov = settings.vFovDeg, pinchStartZoom = 1;
  let dragMoved = 0;
  let calDragged = false;          // this drag moved the alignment by hand
  let lastTap = 0, lastTapX = 0, lastTapY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    cancelAnimationFrame(app.swingRaf);      // a hand on the view beats an animation
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragMoved = 0;
    calDragged = false;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y);
      pinchStartFov = settings.vFovDeg;
      pinchStartZoom = app.zoom || 1;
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
      if (pinchStartDist > 0 && d > 0) {
        const k = d / pinchStartDist;
        // as in the camera app, a pinch zooms; with the hand-scale slider open it scales the lines instead
        if (app.mode === 'ar' && scaleBarOpen()) scaleByHand(fovTimes(pinchStartFov, k));
        else setZoom(pinchStartZoom * k);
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
      // Calibration drag: slide the drawn world onto the real one (Align by
      // itself waits a while, and starts again from here).
      app.alignTouchedAt = performance.now();
      calDragged = true;
      app.tracker.manualYaw += dx * degPerPx;
      app.tracker.manualPitch = clamp(app.tracker.manualPitch + dy * degPerPx, -10, 10);
      ui.setCalReadout(app.tracker.manualYaw);
      if (dragMoved > 30) ui.hint(false);
    }
  });

  canvas.addEventListener('wheel', (e) => {
    if (!app.running) return;
    e.preventDefault();
    const k = Math.exp(-Math.sign(e.deltaY) * 0.08);          // the wheel away: closer
    // the wheel zooms, as a pinch does; with Shift (or the hand-scale slider open) it scales the lines
    if (app.mode === 'ar' && (e.shiftKey || scaleBarOpen())) scaleByHand(fovTimes(settings.vFovDeg, k));
    else setZoom((app.zoom || 1) * k);
  }, { passive: false });

  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStartDist = 0;
    // The drag put the drawn world where it belongs: a known marker — the
    // view is held there, and turning follows the gyroscope, not the compass.
    // Following the compass (the default), nothing is held: the correction
    // rides on top of the compass, which keeps leading.
    if (calDragged && dragMoved >= 8 && pointers.size === 0 && app.tracker instanceof OrientationTracker) {
      calDragged = false;
      const first = !app.tracker.held;
      app.tracker.addMarker('hand', app.lastResult?.heading ?? null);
      anchorView('hand');          // Align by itself keeps it there: only small, clear corrections from now
      if (first && !handHoldTold) {
        handHoldTold = true;
        ui.toast(app.tracker.followCompass
          ? 'Kept where you put it, on top of the compass — the compass still leads. Double-tap to go back to the compass alone.'
          : 'Held where you put it: turning now follows the phone’s gyroscope, not the compass. Double-tap to let the compass lead again.', { ttl: 5000 });
      }
    }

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

  // A "possible moon" (or sun) Align offered: a tap on it aligns the view to it.
  if (app.mode === 'ar' && approveSkyAt(x, y)) return;

  // What the finger is on, if anything: a label elsewhere opens its card at
  // once, as it always has.
  const under = subjectAt(x, y);
  const aimed = ui.detailOpen ? null : app.aimed;
  if (under && (!aimed || under.key !== aimed.key)) { openDetail(under); return; }

  // Anywhere else — or on what the crosshair rests on — the tap is about
  // that. With the tag switched off, its card opens at once. With it on,
  // the tag stands there by itself: a tap on it (or on the thing) opens the
  // card, one on open landscape puts the tag away, and the next brings it back.
  if (aimed) {
    if (!settings.showTag) { openDetail(aimed); return; }
    if (app.peek?.key !== aimed.key) { askPeek(); return; }
    if (under) { openDetail(aimed); return; }
    dismissPeek();
    return;
  }

  // A tap on open landscape puts away whatever is open.
  if (ui.detailOpen) ui.closeDetail();
  ui.toggleSettings(false);
}

/**
 * The subject under the finger at (x, y), or null: one of your points first
 * (they are what you put there), a pointer at the edge to something out of
 * view, then whichever aircraft, ship, summit or place is nearest the finger.
 */
function subjectAt(x, y) {
  const r = app.lastResult;
  let poi = null, pd = 40;
  for (const hit of r.poiHits ?? []) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    if (d < pd) { pd = d; poi = hit.poi; }
  }
  if (poi) return summitFor(poi, r.peakHits) ?? poiSubject(poi);

  // A pointer at the edge to something out of view: the whole chip is the target.
  const onChip = (b) => x >= b.x - 8 && x <= b.x + b.w + 8 && y >= b.y - 10 && y <= b.y + b.h + 10;
  for (const hit of r.trafficEdgeHits ?? []) if (onChip(hit.rect)) return trafficSubject(hit.item);
  for (const hit of r.nameEdgeHits ?? []) {
    if (!onChip(hit.rect)) continue;
    if (hit.kind === 'peak') return peakSubject(hit.item);
    if (hit.kind === 'place') return placeSubject(hit.item);
    return summitFor(hit.item, r.peakHits) ?? poiSubject(hit.item);
  }

  // Aircraft, ships and summits: whichever is nearest the finger.
  let nearest = null, nd = 44;
  for (const hit of r.trafficHits ?? []) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = trafficSubject(hit.item); }
  }
  // A name stacked high above its summit is tapped on the name itself.
  for (const hit of r.peakHits ?? []) {
    const d = inBox(hit.box, x, y) ? 0 : Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = peakSubject(hit.peak); }
  }
  for (const hit of r.placeHits ?? []) {
    const d = inBox(hit.box, x, y) ? 0 : Math.hypot(hit.x - x, hit.y - y);
    if (d < nd) { nd = d; nearest = placeSubject(hit.place); }
  }
  return nearest;
}

const inBox = (b, x, y) => !!b && x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4;

let handHoldTold = false;           // the hold after a drag explained once

export function resetAlignment() {
  if (app.tracker instanceof VirtualOrientation) {
    app.tracker.pitch = 0;
    invalidate();
    ui.toast('View levelled', { ttl: 1800 });
    return;
  }
  if (app.tracker instanceof OrientationTracker) {
    app.tracker.release('reset');     // the compass leads again
    app.tracker.manualYaw = 0;
    app.tracker.manualPitch = 0;
    resetAutoAlign();                 // Align by itself starts afresh too
    forgetHere();                     // and the correction kept for where you stand is forgotten
    forgetPlace({ back: true });      // and the view is drawn from the GPS fix again
    ui.setCalReadout(0);
    invalidate();
    ui.toast('Alignment reset', { ttl: 2000 });
  }
}
