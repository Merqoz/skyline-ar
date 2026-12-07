// ---------------------------------------------------------------------------
// Track without GPS — the one door into this folder.
//
// main.js imports this file only when the feature is switched on in
// Settings, calls mount(api), and calls unmount() when it is switched off.
// Nothing else in the app refers to anything in this folder.
//
// What the app hands over (api):
//   store                     the elevation tile store (elevation.js)
//   now() → seconds           the clock
//   position() → {lat, lon}   where the view is now
//   heading() → degrees       where the camera points (true north)
//   eyeHeight() → metres      the eye above the ground or the water
//   horizon() → horizon       the computed skyline the view draws (horizon.js)
//   camera() → { video, basis, focal, viewW, viewH } | null
//                             the live camera and its pose; null outside the
//                             camera view
//   inCamera() → boolean      is the camera view open
//   toWorld(v) → v | null     a vector in the phone's own axes, turned into
//                             the world (x east, y north, z up) with the
//                             orientation the view is drawn with
//   moveView(lat, lon)        work the contour out again from there
//   holdGps(on)               while on, GPS no longer moves the view
//   onGps(cb) → unsubscribe   GPS positions as they arrive ({lat, lon, accuracy})
//   correctHeading(deg)       turn the view's heading by deg (compass error)
//   backToGps()               hand the position back to GPS
//   setLayers(layers | null)  { map(ctx, S, opts), compass(ctx, S, opts) } drawn
//                             on the big map and the compass map
//   setViewLayer(fn | null)   fn(ctx, P, w, h) drawn on the view, over the
//                             computed contour; P(dir) projects to the screen
//   toast(text, opts), invalidate(), host (element for the panel),
//   rail (the tool rail, for the green line's button),
//   startWords() → words for where "here" is (GPS fix, map marker, …)
// ---------------------------------------------------------------------------

import { dirFromAzEl } from '../geo.js';
import { drawContour } from './contour.js';
import { NoGpsTracker } from './track.js';
import { Panel } from './panel.js';
import { drawTracking } from './overlay.js';

export { registerDetector } from './skyline.js';

let css = null;

function loadCss() {
  if (css) return Promise.resolve();
  css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./nogps.css', import.meta.url).href;
  document.head.appendChild(css);
  return new Promise((res) => { css.onload = res; css.onerror = res; setTimeout(res, 1500); });
}

/** Switch the feature on: panel, map layers, the green line, tracker. Returns { tracker, unmount }. */
export async function mount(api) {
  await loadCss();
  const tracker = new NoGpsTracker(api);
  const panel = new Panel(api.host ?? document.body, tracker, api);
  api.setLayers?.({
    map: (ctx, S, opts) => drawTracking(ctx, S, tracker.overlay(), opts),
    compass: (ctx, S, opts) => drawTracking(ctx, S, tracker.overlay(), { ...opts, scale: 0.6 }),
  });
  // The camera contour, over the computed one, for as long as it is fresh.
  api.setViewLayer?.((ctx, P) => {
    const c = tracker.contour;
    if (c.visible && c.fresh()) drawContour(ctx, P, c.latest, dirFromAzEl);
  });
  return {
    tracker,
    panel,
    unmount() {
      tracker.dispose();
      panel.destroy();
      api.setLayers?.(null);
      api.setViewLayer?.(null);
      css?.remove();
      css = null;
    },
  };
}
