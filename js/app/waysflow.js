// ---------------------------------------------------------------------------
// Trails and roads (ways.js): fetched around the viewpoint when one of their
// switches is on, draped on the terrain whenever the view is worked out
// again, and handed to the big map. Both switches are off by default: each
// new area costs about a hundred small map tiles.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { haversine } from '../geo.js';
import { MOVE_M, WayTiles, drapeWays, wayLengths } from '../ways.js';
import { waysStatus } from '../status.js';
import { app, renderer, store, ui } from './state.js';
import { invalidate } from './loop.js';

const tiles = new WayTiles();

/** Is either switch on? */
export const waysWanted = () => !!(settings.showPaths || settings.showRoads);

/** Which kinds the switches ask for. */
export const wayKinds = () => ({ trail: !!settings.showPaths, track: !!settings.showPaths, road: !!settings.showRoads });

/**
 * Bring the trails and roads up to date with the view: fetched again when
 * the viewpoint has moved more than MOVE_M from where they were fetched,
 * draped again otherwise.
 */
export function refreshWays() {
  if (!waysWanted() || !app.pos) {
    cancelWays();
    renderer.setWays([]);
    showWaysStatus();
    invalidate();
    return;
  }
  const here = app.pos;
  const near = (a) => !!a && haversine(a.lat, a.lon, here.lat, here.lon) < MOVE_M;
  if (near(app.rawWays)) { drapeHere(); return; }
  if (near(app.waysAsking)) return;
  // Meanwhile the ways in hand stay up, re-tested from here.
  drapeHere();
  loadWays(here);
}

async function loadWays(at) {
  app.waysAbort?.abort();
  const ac = new AbortController();
  app.waysAbort = ac;
  app.waysAsking = { lat: at.lat, lon: at.lon };
  showWaysStatus();
  try {
    const got = await tiles.around(at.lat, at.lon, { signal: ac.signal });
    app.rawWays = got;
    app.waysTrouble = null;
  } catch (e) {
    if (e?.name === 'AbortError') return;
    console.warn('[SkylineAR] trails and roads:', e?.message ?? e);
    app.waysTrouble = { error: e?.message ?? String(e) };
    ui.toast(`Trails and roads could not be loaded (${app.waysTrouble.error}). A move, or switching them on again, asks again.`, { error: true, ttl: 5000 });
  } finally {
    if (app.waysAbort === ac) { app.waysAbort = null; app.waysAsking = null; }
  }
  drapeHere();
}

/** Drape the ways in hand on the terrain, as seen from the view as it is now. */
export function drapeHere() {
  const h = app.horizon, raw = app.rawWays;
  renderer.setWays(h && raw && waysWanted() ? drapeWays(raw.ways, store, h, { kinds: wayKinds() }) : []);
  showWaysStatus();
  invalidate();
}

/** The ways the big map draws itself (when its base map has none of its own). */
export function mapWays() {
  if (!waysWanted() || !app.rawWays) return null;
  const k = wayKinds();
  return app.rawWays.ways.filter(w => k[w.kind]);
}

/** One line in Settings on what is in hand, or why not. */
export function showWaysStatus() {
  ui.setWaysStatus?.(waysStatus({
    paths: !!settings.showPaths,
    roads: !!settings.showRoads,
    loading: !!app.waysAsking,
    km: app.rawWays ? wayLengths(app.rawWays.ways) : null,
    missing: app.rawWays?.missing ?? 0,
    trouble: app.waysTrouble,
  }));
}

/** Stop a fetch under way (a new one may start at once). */
function cancelWays() {
  app.waysAbort?.abort();
  app.waysAbort = null;
  app.waysAsking = null;
}

/** A session ends: what is under way stops; what is in hand is kept for the next. */
export function stopWays() {
  cancelWays();
  renderer.setWays([]);
}
