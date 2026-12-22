// ---------------------------------------------------------------------------
// Moving the viewpoint: following GPS, walking and flying in the 3D view, and
// the compass correction for wherever you are.
// ---------------------------------------------------------------------------

import { EYE_HEIGHT_M, saveSettings, settings } from '../config.js';
import { clamp, destPoint, haversine } from '../geo.js';
import { computeHorizon, planTiles } from '../horizon.js';
import { OrientationTracker } from '../sensors.js';
import { declination, modelValidity } from '../geomagnetic.js';
import { app, logFailure, minimap, noGps, renderer, store, traffic, ui } from './state.js';
import { invalidate } from './loop.js';
import { loadNames, namesCover, peaksCover, placesWanted, reAnnotatePeaks, reAnnotatePlaces } from './nameflow.js';
import { refreshWays } from './waysflow.js';
import { refreshPois } from './points.js';
import { updateSun } from './sunbar.js';
import { clearPeek } from './cards.js';

export function onPositionUpdate(p) {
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

/**
 * Set the compass correction for wherever we now are.
 *
 * Phone compasses report magnetic north. The terrain is computed in true
 * bearings, so without this the whole contour sits rotated by the local
 * declination — about 4° in Åndalsnes, 11° in Tromsø.
 */
export function applyDeclination() {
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
export async function recomputeView({ lat, lon, eye, why } = {}) {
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
    // the eyes' height above the usual, as the precise fit found it (Align); any other move starts again from 0
    app.eyeNudge = why === 'nudge' ? (eye ?? 0) : 0;
    traffic.setArea(target.lat, target.lon, settings.maxDist / 1000);
    // Every card was measured from the old viewpoint — except while the view
    // follows you (GPS, or tracking without it) every few dozen metres, or
    // Align moves it the few metres the hills close by asked for, where an
    // open card should not snap shut each time.
    if (why !== 'track' && why !== 'follow' && why !== 'nudge') {
      ui.closeDetail();
      clearPeek();
    }
    renderer.setHorizon(horizon);
    minimap.pin = null;
    applyDeclination();
    updateSun({ full: true });
    refreshPois(myEpoch).catch(logFailure('drawing your points'));
    invalidate();

    // Peaks are positioned relative to the observer, so they must be
    // re-tested from here. When the list in hand stops short of the new
    // view, it is still re-tested at once — names measured from the old spot
    // would point at the wrong mountains until the new list arrives (or for
    // good, if the peak service is down) — and the new area is fetched.
    // Towns and water names likewise: re-tested from here at once, and
    // asked for again when the list in hand stops short of the new view.
    if (placesWanted()) reAnnotatePlaces().catch(logFailure('marking the visible places'));
    if (!namesCover(target.lat, target.lon)) loadNames(target.lat, target.lon, { settle: true });
    // Trails and roads, likewise: draped from here at once, fetched again
    // when the viewpoint has left the area they were fetched for.
    refreshWays();
    if (peaksCover(target.lat, target.lon)) await reAnnotatePeaks(myEpoch);
    else reAnnotatePeaks(myEpoch, { quiet: true }).catch(logFailure('marking the visible summits'));
  } catch (e) {
    if (e?.name !== 'AbortError' && myEpoch === app.epoch) {
      ui.toast(`Could not recompute from there: ${e.message ?? e}`, { error: true });
    }
  } finally {
    if (myEpoch === app.epoch) app.busy = false;
  }
}

/** Debounced recompute, for sliders and held keys. */
export function queueRecompute(opts, delay = 140) {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => recomputeView(opts), delay);
}

/** Walk `metres` along `bearingDeg` from the current viewpoint. */
export function stepTo(bearingDeg, metres) {
  if (!app.pos) return;
  const p = destPoint(app.pos.lat, app.pos.lon, metres, bearingDeg);
  recomputeView({ lat: p.lat, lon: p.lon, why: 'walk' });
}

export function setEye(metres) {
  settings.eyeOffset = clamp(Math.round(metres), 0, 3000);
  ui.syncEye();
  saveSettings();
  queueRecompute({ why: 'eye' }, 90);
}
