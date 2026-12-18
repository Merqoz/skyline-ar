// ---------------------------------------------------------------------------
// Points of interest — your own notes on the landscape.
//
// A point of interest is a position on the terrain with something you wrote
// attached to it: a summit you climbed, a hut, where the river is crossable,
// a line you want to try. They are placed by pointing at the ground and
// tapping, which works because the horizon engine can say exactly what piece
// of landscape lies in any direction (pickPoint in horizon.js).
//
// They then obey the same rule as everything else in this app: a note is
// drawn only when the ground it sits on is actually visible from where you
// are standing. Walk behind a ridge and it goes away, because so has the
// place it describes.
//
// Storage is the browser's, which is per-device and can be cleared by the
// browser itself, so the export and import below are not a nicety — they are
// how notes survive. The app says as much in the interface.
// ---------------------------------------------------------------------------

import { bearing, haversine } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';

const LS_KEY = 'skylinear.pois.v1';
const SCHEMA = 1;

// Each kind carries its icon as SVG path data on a 24px grid. The same data
// becomes an <svg><symbol> for the interface (ui.js) and a Path2D for the
// canvas (renderer.js), so a camp looks like a camp everywhere — and no glyph
// depends on whatever font a phone happens to have. `glyph` is a plain-text
// fallback for places that can only take a character.
export const POI_KINDS = [
  { id: 'note',   glyph: '✦', label: 'Note',
    paths: [{ d: 'M12 3.5 13.9 10.1 20.5 12l-6.6 1.9L12 20.5l-1.9-6.6L3.5 12l6.6-1.9Z', fill: true }] },
  { id: 'summit', glyph: '▲', label: 'Summit',
    paths: [{ d: 'M12 4.5 20.5 19.5H3.5Z', fill: true }] },
  { id: 'hut',    glyph: '⌂', label: 'Hut',
    paths: [{ d: 'M3.5 11.5 12 4l8.5 7.5' }, { d: 'M6 10v9.5h12V10' }, { d: 'M10.2 19.5v-5h3.6v5' }] },
  { id: 'water',  glyph: '≈', label: 'Water',
    paths: [{ d: 'M3 9.5c2.2-2 3.8-2 6 0s3.8 2 6 0 3.8-2 6 0' }, { d: 'M3 15.5c2.2-2 3.8-2 6 0s3.8 2 6 0 3.8-2 6 0' }] },
  { id: 'route',  glyph: '→', label: 'Route',
    paths: [{ d: 'M4 18c3.5 0 4.5-3 7-6s4.6-5.5 9-5.5' }, { d: 'M16.2 3.6 20 6.5l-3.4 3.3' }] },
  { id: 'camp',   glyph: '△', label: 'Camp',
    paths: [{ d: 'M12 4 3 19.5h18Z' }, { d: 'M9.2 19.5 12 14l2.8 5.5Z', fill: true }] },
  { id: 'hazard', glyph: '!', label: 'Hazard',
    paths: [{ d: 'M12 3.6 21 19.6H3Z' }, { d: 'M12 9.4v5' }, { d: 'M12 16.1a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 1 0 0-2.2Z', fill: true }] },
  { id: 'view',   glyph: '◎', label: 'Viewpoint',
    paths: [{ d: 'M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z' }, { d: 'M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 1 0 0-5.6Z' }] },
];

export const kindOf = (id) => POI_KINDS.find(k => k.id === id) ?? POI_KINDS[0];

const nowISO = () => new Date().toISOString();
const newId = () => 'poi_' + Date.now().toString(36) + '_' +
  Math.floor(Math.random() * 1e6).toString(36);

/** Keep a stored record to the shape the app expects, whatever it was. */
function sanitize(raw) {
  const lat = Number(raw?.lat), lon = Number(raw?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // A missing height must stay missing — Number(null) is 0, which would pin
  // an imported point to sea level. Unknown heights are read from the
  // terrain when the point is placed in view (annotatePois).
  const elev = raw.elev == null || raw.elev === '' ? NaN : Number(raw.elev);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    lat, lon,
    elev: Number.isFinite(elev) ? elev : null,
    title: String(raw.title ?? '').slice(0, 120) || 'Untitled',
    note: String(raw.note ?? '').slice(0, 2000),
    kind: POI_KINDS.some(k => k.id === raw.kind) ? raw.kind : 'note',
    created: typeof raw.created === 'string' ? raw.created : nowISO(),
    updated: typeof raw.updated === 'string' ? raw.updated : nowISO(),
  };
}

export class PoiStore {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.items = [];
    this.lastError = null;
    this.load();
  }

  load() {
    this.items = [];
    try {
      const raw = this.storage?.getItem(LS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed?.pois;
      if (Array.isArray(list)) this.items = list.map(sanitize).filter(Boolean);
    } catch (_) {
      // Corrupt or unavailable storage: start empty rather than refusing to run.
      this.items = [];
    }
  }

  save() {
    this.lastError = null;
    try {
      this.storage?.setItem(LS_KEY, JSON.stringify({ schema: SCHEMA, pois: this.items }));
      return true;
    } catch (e) {
      this.lastError = (e && e.name === 'QuotaExceededError')
        ? 'No room left in this browser’s storage. Export your points and remove a few.'
        : 'This browser would not save the point. Export to keep it.';
      return false;
    }
  }

  list() { return this.items.slice(); }
  get(id) { return this.items.find(p => p.id === id) ?? null; }
  get size() { return this.items.length; }

  add(data) {
    const poi = sanitize({ ...data, id: newId(), created: nowISO(), updated: nowISO() });
    if (!poi) return null;
    this.items.push(poi);
    this.save();
    return poi;
  }

  update(id, patch) {
    const i = this.items.findIndex(p => p.id === id);
    if (i < 0) return null;
    const merged = sanitize({ ...this.items[i], ...patch, id, updated: nowISO() });
    if (!merged) return null;
    this.items[i] = merged;
    this.save();
    return merged;
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter(p => p.id !== id);
    if (this.items.length !== before) { this.save(); return true; }
    return false;
  }

  clear() { this.items = []; this.save(); }

  /** Put back points removed a moment ago (an undo), as they were. */
  restore(list) {
    const have = new Set(this.items.map(p => p.id));
    for (const p of list) if (!have.has(p.id)) this.items.push(p);
    this.save();
  }

  /** A portable file: the points plus enough context to know what they are. */
  exportJson() {
    return JSON.stringify({
      format: 'skylinear.pois',
      schema: SCHEMA,
      exported: nowISO(),
      pois: this.items,
    }, null, 2);
  }

  /**
   * Read an exported file back. Points already present (same id, or the same
   * title within 25 m) are skipped, so importing the same file twice does not
   * double everything up.
   */
  importJson(text, { replace = false } = {}) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch (_) { return { ok: false, error: 'That file is not readable JSON.' }; }

    const list = Array.isArray(parsed) ? parsed : parsed?.pois;
    if (!Array.isArray(list)) return { ok: false, error: 'No points of interest in that file.' };

    const incoming = list.map(sanitize).filter(Boolean);
    if (!incoming.length) return { ok: false, error: 'No usable points in that file.' };

    if (replace) {
      this.items = incoming;
      this.save();
      return { ok: true, added: incoming.length, skipped: 0, replaced: true };
    }

    let added = 0, skipped = 0;
    for (const p of incoming) {
      const dupe = this.items.some(q =>
        q.id === p.id ||
        (q.title === p.title && haversine(q.lat, q.lon, p.lat, p.lon) < 25));
      if (dupe) { skipped++; continue; }
      this.items.push(p);
      added++;
    }
    this.save();
    return { ok: true, added, skipped, replaced: false };
  }
}

/**
 * Work out where each point sits relative to the observer, and whether the
 * ground it marks can be seen from here. Mirrors how summits are handled, so
 * a note behind a ridge disappears exactly as the ridge's far side does.
 */
export async function annotatePois(pois, tileStore, horizon, { showHidden = false } = {}) {
  const { lat, lon, obsElev, maxDist } = horizon;
  const out = [];

  for (const p of pois) {
    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist > maxDist * 1.15) continue;          // out of the computed world

    const elev = p.elev ?? await tileStore.sample(p.lat, p.lon, dist);
    const az = bearing(lat, lon, p.lat, p.lon);
    const angle = apparentAngle(elev, obsElev, dist);

    let visible, onSkyline = false;
    if (dist < 60) {
      visible = true;                              // you are standing on it
    } else {
      const sky = horizonAngleAt(horizon, az);
      if (angle >= sky - 0.12) { visible = true; onSkyline = true; }
      else visible = await isPeakVisible(tileStore, lat, lon, obsElev, { az, dist, ele: elev });
    }

    if (!visible && !showHidden) continue;
    out.push({ ...p, elev, dist, az, angle, visible, onSkyline });
  }

  // Nearest last, so the closest notes are drawn on top of distant ones.
  out.sort((a, b) => b.dist - a.dist);
  return out;
}
