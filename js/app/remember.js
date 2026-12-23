// ---------------------------------------------------------------------------
// The compass correction, remembered where you stand. A phone's compass can
// be far out in one place — indoors by a window, near steel — and much the
// same each time you come back there. So the correction your hand, the Align
// button or Align by itself found last time within NEAR_M (for KEEP_DAYS)
// is where the view starts the next time; Align then fine-tunes it from
// there instead of searching all the way round. Reset forgets it here.
// Kept on the phone only (localStorage), up to MAX places.
// ---------------------------------------------------------------------------

import { haversine } from '../geo.js';

export const KEY = 'skylinear.corrections';
export const NEAR_M = 50;           // the same place: within this (plus the fix's own uncertainty, up to 100 m in all)
const KEEP_DAYS = 30;
const MAX = 12;
const DAY_MS = 864e5;

const store = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

function load(storage) {
  try { const v = JSON.parse(storage?.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

function save(storage, list) {
  try { storage?.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* full or private: not remembered */ }
}

const reach = (accuracy) => Math.min(100, NEAR_M + Math.max(0, accuracy ?? 0));

/** Remember the correction `yaw` (degrees, added to the compass) at lat/lon; replaces one kept within reach. */
export function rememberCorrection({ lat, lon, yaw, src = 'align', accuracy = 0 }, { storage = store(), now = Date.now() } = {}) {
  if (![lat, lon, yaw].every(Number.isFinite) || accuracy > 100) return false;
  const list = load(storage).filter((e) => now - e.at < KEEP_DAYS * DAY_MS && haversine(e.lat, e.lon, lat, lon) > reach(accuracy));
  list.unshift({ lat: +lat.toFixed(6), lon: +lon.toFixed(6), yaw: +yaw.toFixed(2), at: now, src });
  save(storage, list);
  return true;
}

/** The correction kept nearest lat/lon, within reach and not too old: { lat, lon, yaw, at, src, d (m) }, or null. */
export function recallCorrection(lat, lon, { accuracy = 0, storage = store(), now = Date.now() } = {}) {
  if (![lat, lon].every(Number.isFinite)) return null;
  let best = null;
  for (const e of load(storage)) {
    if (!(now - e.at < KEEP_DAYS * DAY_MS) || !Number.isFinite(e.yaw)) continue;
    const d = haversine(e.lat, e.lon, lat, lon);
    if (d <= reach(accuracy) && (!best || d < best.d)) best = { ...e, d };
  }
  return best;
}

/** Forget what is kept within reach of lat/lon. */
export function forgetCorrection(lat, lon, { accuracy = 0, storage = store() } = {}) {
  if (![lat, lon].every(Number.isFinite)) return;
  save(storage, load(storage).filter((e) => haversine(e.lat, e.lon, lat, lon) > reach(accuracy)));
}

/** Forget every kept correction (Settings → Testing → Start a clean test). */
export function forgetAllCorrections({ storage = store() } = {}) {
  try { storage?.removeItem(KEY); } catch { /* not kept anyway */ }
}
