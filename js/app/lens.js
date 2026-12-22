// ---------------------------------------------------------------------------
// The camera view's zoom and the drawn lines' scale.
//
// Pinch zooms, as in the phone's own camera app: the picture is enlarged
// about its middle and the drawn world with it (camera.js setZoom, loop.js
// focalPx), so the lines stay on the ridges at any zoom. The pill just above
// the timeline shows how far (a tap: 2×, and back to 1×) — out of the middle
// of the view, where the crosshair is. In the 3D view a pinch zooms its lens
// the same way, out to 0.5×.
//
// The lines' scale is how wide the camera sees at 1× (settings.vFovDeg).
// While Auto is on, the skyline sets it: Align's precise fits measure it,
// and a search finds it when it is far out (app/autoalign.js). Scaling by
// hand — ⤢ opens a slider, and a pinch while it is open scales instead of
// zooming; or the slider in Settings — turns Auto off, so the hand's choice
// stays. The Auto button turns it on again, and measures at once.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { DEG, clamp } from '../geo.js';
import { describe, fovFromFocal35 } from '../device.js';
import { $, app, camera, ui } from './state.js';
import { invalidate } from './loop.js';

export const ZOOM = { ar: [1, 4], virtual: [0.5, 4] };
export const FOV = { min: 30, max: 95 };
/** autoOn: what turning Auto on starts (autoalign.js: measure the scale now). */
export const lensHooks = { autoOn: null };

const BAR_IDLE_MS = 12000;
let barTimer = 0, handTold = false, bound = false;

const zoomRange = () => ZOOM[app.mode === 'ar' ? 'ar' : 'virtual'];

/** Zoom to z (clamped to the mode's range; within 3% of 1×, exactly 1×). */
export function setZoom(z) {
  const [lo, hi] = zoomRange();
  let v = clamp(Number.isFinite(z) ? z : 1, lo, hi);
  if (Math.abs(v - 1) < 0.03) v = 1;
  app.zoom = v;
  if (app.mode === 'ar') camera.setZoom(v);
  syncLens();
  invalidate();
}

/** The field of view at 1× that makes the lines `k` times bigger than at fov. */
export const fovTimes = (fov, k) => 2 * Math.atan(Math.tan((fov / 2) * DEG) / k) / DEG;

// The slider runs by the lines' size (1/tan of half the field of view), logarithmically: bigger to the right.
const sizeOf = (fov) => Math.log(1 / Math.tan((fov / 2) * DEG));
const S_LO = sizeOf(FOV.max), S_HI = sizeOf(FOV.min);
const sliderOf = (fov) => Math.round(1000 * (sizeOf(fov) - S_LO) / (S_HI - S_LO));
const fovOfSlider = (v) => 2 * Math.atan(Math.exp(-(S_LO + (v / 1000) * (S_HI - S_LO)))) / DEG;

/** Scale the lines by hand to field of view `fov` (degrees, at 1×): Auto goes off, so it stays. */
export function scaleByHand(fov) {
  settings.vFovDeg = Math.round(clamp(fov, FOV.min, FOV.max) * 10) / 10;
  settings.fovCalibrated = true;
  settings.fovFrom = 'hand';
  const wasAuto = settings.autoScale !== false;
  settings.autoScale = false;
  saveSettings();
  ui.syncFov();
  syncLens();
  invalidate();
  if (wasAuto && !handTold) {
    handTold = true;
    ui.toast('Scaled by hand — Auto scale is off. Tap Auto to let the skyline scale the lines again.', { ttl: 4500 });
  }
}

/** Auto scale on or off; turned on, it measures at once (measure: false, not). */
export function setAutoScale(on, { measure = true } = {}) {
  settings.autoScale = !!on;
  saveSettings();
  ui.syncFov();
  syncLens();
  if (on && measure) lensHooks.autoOn?.();
}

export const scaleBarOpen = () => !$('scaleBar').classList.contains('hidden');

/** The hand-scale slider, opened or closed (it closes by itself when left alone). */
export function openScaleBar(open = true) {
  $('scaleBar').classList.toggle('hidden', !open);
  $('btnScaleHand').setAttribute('aria-expanded', String(open));
  placedAt = '';
  placeLens();
  clearTimeout(barTimer);
  if (open) {
    ui.hint(false);
    barTimer = setTimeout(() => openScaleBar(false), BAR_IDLE_MS);
  }
}
const poke = () => { clearTimeout(barTimer); barTimer = setTimeout(() => openScaleBar(false), BAR_IDLE_MS); };

const zoomText = (z) => `${Math.round(z * 10) / 10}×`;

/** The pill and the slider as things stand. */
export function syncLens() {
  const pill = $('lensBar');
  if (!pill) return;
  const show = app.running && app.mode === 'ar';
  pill.classList.toggle('hidden', !show);
  if (!show) { if (scaleBarOpen()) openScaleBar(false); return; }
  placeLens();
  const z = app.zoom || 1;
  $('zoomVal').textContent = zoomText(z);
  $('btnZoom').setAttribute('aria-label', `Zoom ${zoomText(z)}: tap for ${z > 1.01 ? '1×' : '2×'}, or pinch`);
  $('btnZoom').classList.toggle('on', z > 1.01);
  const auto = settings.autoScale !== false;
  const b = $('btnAutoScale');
  b.setAttribute('aria-pressed', String(auto));
  b.title = auto ? 'Auto scale is on: the skyline sets the lines’ scale. Tap to turn it off.'
    : `Scaled by hand (${settings.vFovDeg}°): tap to let the skyline scale the lines`;
  const r = $('rngScale');
  if (document.activeElement !== r) { r.value = String(sliderOf(settings.vFovDeg)); ui._fillRange?.(r); }
  $('scaleVal').textContent = `${Number(settings.vFovDeg).toFixed(1)}°`;
}

/**
 * The lens the phone is known to have, as the field of view across the
 * picture's long side (degrees), for the starting scale — or null.
 */
export function knownLensFov() {
  const lens = camera.info?.lens;
  if (lens && lens !== 'wide') return null;            // an ultra-wide, telephoto or switching camera: not the usual lens
  return app.phone?.focalMm ? fovFromFocal35(app.phone.focalMm) : null;
}

/** This phone and its camera, for Settings: [[label, text], …]. */
export function deviceRows() {
  const rows = describe(app.phone, camera.info);
  const z = camera.info?.zoom;
  rows.push(['Zoom', `1×–${ZOOM.ar[1]}× by pinching, the picture enlarged so the lines stay exact${z ? ` (the camera itself offers ${z.min}–${z.max}×)` : ''}`]);
  const how = { hand: 'set by hand', skyline: 'measured from the skyline', lens: `from the phone’s ${app.phone?.focalMm ?? ''} mm lens`,
    camera: 'the usual phone lens' }[settings.fovFrom] ?? (settings.fovCalibrated ? 'set before' : 'the usual phone lens');
  rows.push(['Lines’ scale', `${Number(settings.vFovDeg).toFixed(1)}° up and down at 1× (${how})`]);
  if (camera.info?.switchedFrom) rows.push(['Note', `“${camera.info.switchedFrom}” changes lens by itself; the plain one is used instead`]);
  return rows;
}

let placedAt = '';
/**
 * Put the pill just above the timeline (the sun bar), centred on it — or,
 * with the sun path off, in the bottom-right corner — and the hand-scale
 * slider just above the pill. Called as the view is drawn; writes only when
 * something moved.
 */
export function placeLens() {
  const pill = $('lensBar');
  if (!pill || pill.classList.contains('hidden')) return;
  const pr = pill.getBoundingClientRect();
  if (!pr.height) return;
  const sun = $('sunBar');
  const sr = sun && !sun.classList.contains('hidden') ? sun.getBoundingClientRect() : null;
  let left, top;
  if (sr && sr.width > 0) {
    left = Math.max(pr.width / 2 + 8, Math.min(window.innerWidth - pr.width / 2 - 8, sr.left + sr.width / 2));
    top = sr.top - pr.height - 8;
  } else {
    left = window.innerWidth - pr.width / 2 - 12;
    top = window.innerHeight - pr.height - 14 - (parseFloat(getComputedStyle(document.body).getPropertyValue('--safe-bottom')) || 0);
  }
  const bar = $('scaleBar');
  const barOpen = !bar.classList.contains('hidden');
  const br = barOpen ? bar.getBoundingClientRect() : null;
  const key = `${Math.round(left)},${Math.round(top)},${barOpen ? Math.round(br.height) : 0}`;
  if (key === placedAt) return;
  placedAt = key;
  Object.assign(pill.style, { left: `${left}px`, top: `${top}px`, bottom: 'auto' });
  if (barOpen) {
    // above the pill, and clear of the map's buttons beside it
    const map = $('mapWrap');
    const mr = map && !map.classList.contains('hidden') ? map.getBoundingClientRect() : null;
    const above = Math.min(top, mr && mr.height ? mr.top - 6 : top);
    Object.assign(bar.style, { top: `${Math.max(8, above - br.height - 8)}px`, bottom: 'auto' });
  }
}

/** Wire the pill and the slider (once). */
export function bindLens() {
  if (bound) return;
  bound = true;
  ui.onScaleByHand = (fov) => scaleByHand(fov);
  ui.onAutoScale = (on) => setAutoScale(on);
  $('btnZoom').addEventListener('click', () => setZoom((app.zoom || 1) > 1.01 ? 1 : 2));
  $('btnAutoScale').addEventListener('click', () => setAutoScale(settings.autoScale === false));
  $('btnScaleHand').addEventListener('click', () => openScaleBar(!scaleBarOpen()));
  $('rngScale').addEventListener('input', () => { scaleByHand(fovOfSlider(Number($('rngScale').value))); poke(); });
  $('btnScaleLess').addEventListener('click', () => { scaleByHand(fovTimes(settings.vFovDeg, 1 / 1.01)); poke(); });
  $('btnScaleMore').addEventListener('click', () => { scaleByHand(fovTimes(settings.vFovDeg, 1.01)); poke(); });
  window.addEventListener('resize', () => { placedAt = ''; placeLens(); });
}
