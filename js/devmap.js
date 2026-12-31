// ---------------------------------------------------------------------------
// The big map — a full-screen terrain map for putting the viewpoint
// anywhere. Drag to move around, pinch / scroll / the buttons to zoom, tap
// to drop a marker; the app then shows the view from the marker. A tap on a
// summit, an aircraft, a ship or one of your points picks it instead
// (onPick), for its card.
//
// It is Web Mercator, north up, drawn from the same Terrarium elevation
// tiles as the skyline — hillshade over an elevation tint — so it needs no
// map service of its own. Zooming here only ever changes this map: the
// camera view's zoom and the viewing distance stay as they were.
//
// The maths (projection, zoom about a point, which tiles are on screen, the
// shading) are plain functions so they can be tested without a browser.
// ---------------------------------------------------------------------------

import { DEG, RAD, clamp, fmtDist } from './geo.js';
import { TILE_TIMEOUT_MS } from './config.js';
import { fetchWithTimeout } from './elevation.js';
import { drawTrafficGlyph, strokeTrail, trafficRGB } from './mapmarks.js';
import { zoomFor } from './places.js';

export const TILE = 256;
export const MIN_ZOOM = 3;          // all of Scandinavia on a phone
export const MAX_ZOOM = 16;         // a few metres per pixel (tiles are upscaled past 13)
const DATA_MIN_Z = 2;
const DATA_MAX_Z = 13;
const CACHE_TILES = 96;             // shaded tiles kept (≈ 25 MB of canvas)
const CONCURRENCY = 6;
const M_PER_PX_Z0 = 156543.03392;   // ground metres per pixel at zoom 0, on the equator

// ---- projection ------------------------------------------------------------------

/** Web Mercator: (lat, lon) → world pixels at zoom z (fractional z is fine). */
export function worldPx(lat, lon, z) {
  const size = TILE * 2 ** z;
  const la = clamp(lat, -85.05, 85.05) * DEG;
  return {
    x: ((lon + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * size,
  };
}

/** World pixels at zoom z → (lat, lon). Longitude wraps; latitude is clamped. */
export function fromWorldPx(x, y, z) {
  const size = TILE * 2 ** z;
  const lon = ((((x / size) * 360) % 360) + 360) % 360 - 180;
  const n = Math.PI * (1 - (2 * clamp(y, 0, size)) / size);
  return { lat: Math.atan(Math.sinh(n)) * RAD, lon };
}

/** Ground metres per screen pixel at a latitude and zoom. */
export const metresPerPx = (lat, z) => (M_PER_PX_Z0 * Math.cos(lat * DEG)) / 2 ** z;

/** Screen point of (lat, lon) in a view { center, zoom } of size w × h. */
export function toScreen(view, lat, lon, w, h) {
  const c = worldPx(view.center.lat, view.center.lon, view.zoom);
  const p = worldPx(lat, lon, view.zoom);
  const world = TILE * 2 ** view.zoom;
  let dx = p.x - c.x;
  if (dx > world / 2) dx -= world; else if (dx < -world / 2) dx += world;
  return { x: w / 2 + dx, y: h / 2 + (p.y - c.y) };
}

/** (lat, lon) under a screen point. */
export function fromScreen(view, x, y, w, h) {
  const c = worldPx(view.center.lat, view.center.lon, view.zoom);
  return fromWorldPx(c.x + (x - w / 2), c.y + (y - h / 2), view.zoom);
}

/** Move the view by a screen drag of (dx, dy): the ground follows the finger. */
export function panBy(view, dx, dy) {
  const c = worldPx(view.center.lat, view.center.lon, view.zoom);
  return { center: fromWorldPx(c.x - dx, c.y - dy, view.zoom), zoom: view.zoom };
}

/**
 * Zoom to `zoom`, keeping the ground under screen point (sx, sy) where it
 * is — so a pinch or a scroll zooms on what is under the fingers.
 */
export function zoomAbout(view, zoom, sx, sy, w, h) {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const anchor = fromScreen(view, sx, sy, w, h);
  const a = worldPx(anchor.lat, anchor.lon, z);
  return { center: fromWorldPx(a.x - (sx - w / 2), a.y - (sy - h / 2), z), zoom: z };
}

/** The zoom at which a circle of `radiusM` around (lat) fills `px` pixels across. */
export function zoomToFit(lat, radiusM, px) {
  return clamp(Math.log2((M_PER_PX_Z0 * Math.cos(lat * DEG) * px) / (2 * radiusM)), MIN_ZOOM, MAX_ZOOM);
}

/**
 * The view { center, zoom } that shows every one of `points` in the part of
 * a w × h map nothing covers — `pad` is how many px the search bar, the
 * buttons and the card hide at each side — no closer than `maxZoom`, and
 * `slack` zoom levels further out than a tight fit (room to move into).
 */
export function frameView(points, w, h, { pad = {}, maxZoom = 13, minZoom = MIN_ZOOM, slack = 0 } = {}) {
  const { top = 0, right = 0, bottom = 0, left = 0 } = pad;
  const first = worldPx(points[0].lat, points[0].lon, 0);
  const xs = [], ys = [];
  for (const p of points) {
    const q = worldPx(p.lat, p.lon, 0);
    let x = q.x;                                   // the short way round the dateline
    if (x - first.x > TILE / 2) x -= TILE; else if (first.x - x > TILE / 2) x += TILE;
    xs.push(x); ys.push(q.y);
  }
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const aw = Math.max(40, w - left - right), ah = Math.max(40, h - top - bottom);
  const fit = Math.log2(Math.min(aw / Math.max(1e-9, maxX - minX), ah / Math.max(1e-9, maxY - minY)));
  const zoom = clamp(fit - slack, minZoom, Math.min(maxZoom, MAX_ZOOM));
  const k = 2 ** zoom;
  // The middle of the points lands in the middle of the uncovered part.
  const cx = ((minX + maxX) / 2) * k - (left - right) / 2;
  const cy = ((minY + maxY) / 2) * k - (top - bottom) / 2;
  return { center: fromWorldPx(cx, cy, zoom), zoom };
}

/** Is screen point p outside the part of a w × h map that `pad` leaves uncovered? */
export function outsideBox(p, w, h, pad) {
  return p.x < pad.left || p.x > w - pad.right || p.y < pad.top || p.y > h - pad.bottom;
}

/**
 * The tiles covering a w × h view, at the data zoom nearest the view's.
 * Each comes with where to draw it on screen; x wraps round the world.
 */
export function visibleTiles(view, w, h) {
  const z = clamp(Math.round(view.zoom), DATA_MIN_Z, DATA_MAX_Z);
  const scale = 2 ** (view.zoom - z);              // screen px per tile px
  const c = worldPx(view.center.lat, view.center.lon, z);
  const left = c.x - w / 2 / scale, top = c.y - h / 2 / scale;
  const n = 2 ** z;
  const size = TILE * scale;
  const tiles = [];
  for (let ty = Math.max(0, Math.floor(top / TILE)); ty <= Math.min(n - 1, Math.floor((top + h / scale) / TILE)); ty++) {
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w / scale) / TILE); tx++) {
      tiles.push({
        z, x: ((tx % n) + n) % n, y: ty,
        sx: (tx * TILE - left) * scale, sy: (ty * TILE - top) * scale, size,
      });
    }
  }
  return { z, scale, tiles };
}

// ---- shading ---------------------------------------------------------------------

const WATER = [22, 38, 60];
const NODATA = [26, 33, 46];
// Absolute heights, so neighbouring tiles agree: green valley floors, grey-
// brown slopes, pale summits — the toposcope's colours, pinned to metres.
const RAMP = [
  [0, [44, 62, 52]], [250, [60, 78, 60]], [600, [84, 96, 76]], [1000, [108, 110, 94]],
  [1400, [134, 132, 116]], [1800, [168, 168, 158]], [2300, [218, 220, 214]],
];

/** Colour for a height in metres (sea level and below is water). */
export function tintFor(m) {
  if (!(m > 0.5)) return WATER;
  for (let i = 1; i < RAMP.length; i++) {
    if (m <= RAMP[i][0]) {
      const [m0, c0] = RAMP[i - 1], [m1, c1] = RAMP[i];
      const u = (m - m0) / (m1 - m0);
      return [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

/** The latitude of a tile row's top edge (fractional rows are fine). */
const rowLat = (row, z) => Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))) * RAD;

/**
 * Hillshade one 256 × 256 tile of heights into RGBA. Lit from the north-west
 * like the toposcope. Zoomed out, a pixel spans kilometres and real slopes
 * look flat, so the relief is exaggerated more the further out the zoom.
 */
export function shadeTile(elev, z, ty, out = new Uint8ClampedArray(TILE * TILE * 4)) {
  const mpp = metresPerPx(rowLat(ty + 0.5, z), z);
  const ex = clamp(2 ** ((11 - z) * 0.55), 1, 14);
  const k = ex / mpp;
  const lx = -0.5, ly = 0.5, lz = Math.SQRT1_2;        // from the north-west, 45° up
  for (let y = 0; y < TILE; y++) {
    const yu = Math.max(0, y - 1), yd = Math.min(TILE - 1, y + 1);
    for (let x = 0; x < TILE; x++) {
      const i = y * TILE + x, o = i * 4;
      const e = elev[i];
      let c;
      if (!(e > 0.5)) {
        c = Number.isNaN(e) ? NODATA : WATER;
        out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
        continue;
      }
      // Central differences inside, one-sided at the tile's edge, so tiles
      // meet without a shaded seam.
      const xl = Math.max(0, x - 1), xr = Math.min(TILE - 1, x + 1);
      const gE = ((elev[y * TILE + xr] - elev[y * TILE + xl]) * k) / (xr - xl);
      const gN = ((elev[yu * TILE + x] - elev[yd * TILE + x]) * k) / (yd - yu);
      const lam = Math.max(0, (-gE * lx - gN * ly + lz) / Math.sqrt(gE * gE + gN * gN + 1));
      c = tintFor(e);
      const s = 0.36 + 0.72 * lam;
      out[o] = c[0] * s; out[o + 1] = c[1] * s; out[o + 2] = c[2] * s; out[o + 3] = 255;
    }
  }
  return out;
}

/** Terrarium RGBA → metres. Depths are lifted to the water's surface. */
export function decodeTerrarium(rgba, out = new Float32Array(TILE * TILE)) {
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    const m = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768;
    out[i] = m > 0 ? m : 0;
  }
  return out;
}

/** Round a distance down to 1–2–5 × a power of ten, for the scale bar. */
export function niceDistance(m) {
  const p = 10 ** Math.floor(Math.log10(Math.max(1, m)));
  const f = m / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
}

// ---- the map ---------------------------------------------------------------------

const TAP_SLOP_PX = 8;
const TAP_MS = 450;
const DOUBLE_TAP_MS = 320;

export class DevMap {
  /**
   * `tileUrl(z, x, y)` gives an elevation tile's address. `getScene()` gives
   * what to draw over the relief: { pos, heading, hfov, maxDist, peaks,
   * pois, traffic }. `onMarker(marker)` hears about every new marker.
   */
  constructor(canvas, { tileUrl, fetchImpl } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tileUrl = tileUrl;
    this.fetch = fetchImpl ?? fetchWithTimeout;
    this.view = null;               // { center: { lat, lon }, zoom }
    this.marker = null;             // { lat, lon }
    this.isOpen = false;
    this.getScene = () => ({});
    this.onMarker = null;
    this.onPick = null;             // (hit) a summit, aircraft, ship or point was tapped
    this.hits = [];                 // what the last frame drew that a tap can pick
    this.onView = null;
    this.onUserMove = null;         // the person dragged the map (stops following)
    this.coveredBelow = () => 0;    // px of the map's bottom hidden under the card
    this.tiles = new Map();         // "z/x/y" → { status, canvas, used }
    this.queue = [];
    this.loading = 0;
    this.clock = 0;
    this.dirty = true;
    this.raf = 0;
    this.lastDraw = 0;
    this.anim = 0;
    this._abort = null;
    this._session = 0;              // loads from an earlier opening are ignored
    this._scratch = null;
    this._bind();
  }

  // ---- opening and closing ----

  /**
   * Open centred on `center`, at the last zoom used (or one that fits
   * `fitRadius`) — or, given `frame` { points, pad, maxZoom }, on the view
   * that shows all of those points.
   */
  open({ center, fitRadius, frame }) {
    const w = this.canvas.clientWidth || 390, h = this.canvas.clientHeight || 700;
    if (frame?.points?.length) {
      this.view = frameView(frame.points, w, h, { pad: frame.pad, maxZoom: frame.maxZoom, slack: frame.slack });
    } else {
      const zoom = this.view?.zoom ?? zoomToFit(center.lat, (fitRadius ?? 50000) * 1.15, Math.min(w, h));
      this.view = { center: { ...(this.marker ?? center) }, zoom };
    }
    this.isOpen = true;
    this._session++;
    this.loading = 0;
    this._abort = new AbortController();
    this.invalidate();
    this._loop();
  }

  close() {
    this.isOpen = false;
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.anim);
    this._abort?.abort(new DOMException('map closed', 'AbortError'));
    this._abort = null;
    this._session++;
    this.queue = [];
    for (const [k, t] of this.tiles) if (t.status === 'loading' || t.status === 'queued') this.tiles.delete(k);
    this.loading = 0;
  }

  invalidate() { this.dirty = true; }

  /** Where (lat, lon) is on screen now, in CSS px. */
  screenOf(lat, lon) {
    return toScreen(this.view, lat, lon, this.canvas.clientWidth, this.canvas.clientHeight);
  }

  size() { return { w: this.canvas.clientWidth, h: this.canvas.clientHeight }; }

  /** Show all of `points` (see frameView), as close as `maxZoom`. */
  frameTo(points, opts = {}) {
    this.setView(frameView(points, this.canvas.clientWidth, this.canvas.clientHeight, opts));
  }

  setView(v) {
    this.view = { center: { lat: clamp(v.center.lat, -85, 85), lon: v.center.lon }, zoom: clamp(v.zoom, MIN_ZOOM, MAX_ZOOM) };
    this.invalidate();
    this.onView?.(this.view);
  }

  /** Zoom by `dz` levels about a screen point (the middle by default), eased. */
  zoomBy(dz, sx, sy) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const from = this.view, to = clamp(from.zoom + dz, MIN_ZOOM, MAX_ZOOM);
    const ax = sx ?? w / 2, ay = sy ?? h / 2;
    cancelAnimationFrame(this.anim);
    const t0 = performance.now(), dur = 200;
    const step = (t) => {
      const u = Math.min(1, (t - t0) / dur), e = 1 - (1 - u) ** 3;
      this.setView(zoomAbout(from, from.zoom + (to - from.zoom) * e, ax, ay, w, h));
      if (u < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  /** Centre on a place without changing the zoom. */
  centreOn(lat, lon) {
    this.setView({ center: { lat, lon }, zoom: this.view.zoom });
  }

  /** Move the map (not the zoom) so that (lat, lon) lands at screen point (x, y). */
  bringTo(lat, lon, x, y) {
    const s = this.screenOf(lat, lon);
    this.setView(panBy(this.view, x - s.x, y - s.y));
  }

  placeMarker(m) {
    this.marker = m ? { lat: m.lat, lon: m.lon, ...(m.name ? { name: m.name } : {}) } : null;
    this.invalidate();
    this.onMarker?.(this.marker);
  }

  /** Go to a search result. */
  flyTo(r) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.setView({ center: { lat: r.lat, lon: r.lon }, zoom: zoomFor(r, Math.min(w, h)) });
  }

  // ---- gestures: drag pans, two fingers pinch, a tap drops the marker ----

  _bind() {
    const cv = this.canvas;
    const ptrs = new Map();
    let tap = null, lastTap = null, pinch = null;
    const local = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    cv.addEventListener('pointerdown', (e) => {
      if (!this.isOpen) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      cancelAnimationFrame(this.anim);
      const p = local(e);
      ptrs.set(e.pointerId, p);
      tap = ptrs.size === 1 ? { ...p, t: performance.now(), travel: 0 } : null;
      pinch = null;
      cv.classList.add('dragging');
    });

    cv.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId), p = local(e);
      ptrs.set(e.pointerId, p);
      const w = cv.clientWidth, h = cv.clientHeight;
      if (ptrs.size === 1) {
        if (tap) tap.travel += Math.hypot(p.x - prev.x, p.y - prev.y);
        if (!tap || tap.travel >= TAP_SLOP_PX) this.onUserMove?.();
        this.setView(panBy(this.view, p.x - prev.x, p.y - prev.y));
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        if (pinch) {
          let v = panBy(this.view, mid.x - pinch.mid.x, mid.y - pinch.mid.y);
          v = zoomAbout(v, v.zoom + Math.log2(d / pinch.d), mid.x, mid.y, w, h);
          this.setView(v);
        }
        pinch = { mid, d };
      }
    });

    const up = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (!ptrs.size) cv.classList.remove('dragging');
      if (e.type !== 'pointerup' || !tap || ptrs.size) { if (!ptrs.size) tap = null; return; }
      const p = local(e), now = performance.now();
      const isTap = tap.travel < TAP_SLOP_PX && now - tap.t < TAP_MS;
      tap = null;
      if (!isTap) return;
      const w = cv.clientWidth, h = cv.clientHeight;
      if (lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 24) {
        lastTap = null;
        this.zoomBy(1, p.x, p.y);                       // double tap: in, on that spot
        return;
      }
      lastTap = { ...p, t: now };
      const hit = pickAt(this.hits, p.x, p.y);
      if (hit && this.onPick) this.onPick(hit);
      else this.placeMarker(fromScreen(this.view, p.x, p.y, w, h));
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);

    // Scroll or a trackpad pinch: zoom on the pointer, and only this map.
    cv.addEventListener('wheel', (e) => {
      if (!this.isOpen) return;
      e.preventDefault();
      e.stopPropagation();
      const p = local(e);
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 1 : 0.0022;
      const dz = clamp(-e.deltaY * unit * (e.ctrlKey ? 2.5 : 1), -1, 1);
      cancelAnimationFrame(this.anim);
      this.setView(zoomAbout(this.view, this.view.zoom + dz, p.x, p.y, cv.clientWidth, cv.clientHeight));
    }, { passive: false });
  }

  /** Arrow keys pan, + and − zoom. Returns true when the key was the map's. */
  handleKey(e) {
    if (!this.isOpen) return false;
    const step = 90;
    const k = e.key;
    if (k === '+' || k === '=') this.zoomBy(1);
    else if (k === '-' || k === '_') this.zoomBy(-1);
    else if (k === 'ArrowUp') this.setView(panBy(this.view, 0, step));
    else if (k === 'ArrowDown') this.setView(panBy(this.view, 0, -step));
    else if (k === 'ArrowLeft') this.setView(panBy(this.view, step, 0));
    else if (k === 'ArrowRight') this.setView(panBy(this.view, -step, 0));
    else return false;
    if (k.startsWith('Arrow')) this.onUserMove?.();
    e.preventDefault();
    return true;
  }

  // ---- tiles ----

  _tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = { key, z, x, y, status: 'queued', canvas: null, used: 0 };
      this.tiles.set(key, t);
      this.queue.push(t);
    }
    t.used = ++this.clock;
    return t;
  }

  /** The nearest coarser tile that is ready, and which part of it covers (z, x, y). */
  _ancestor(z, x, y) {
    for (let dz = 1; dz <= 6 && z - dz >= DATA_MIN_Z; dz++) {
      const t = this.tiles.get(`${z - dz}/${x >> dz}/${y >> dz}`);
      if (t?.status === 'ok') {
        const sub = TILE >> dz;
        t.used = ++this.clock;
        return { t, sx: (x - ((x >> dz) << dz)) * sub, sy: (y - ((y >> dz) << dz)) * sub, sub };
      }
    }
    return null;
  }

  _pump(wanted) {
    // Nearest the middle first; tiles scrolled away before their turn are dropped.
    this.queue = this.queue.filter(t => t.status === 'queued' && wanted.has(t.key));
    this.queue.sort((a, b) => (wanted.get(a.key) ?? 1e9) - (wanted.get(b.key) ?? 1e9));
    for (const t of [...this.tiles.values()]) {
      if (t.status === 'queued' && !wanted.has(t.key)) this.tiles.delete(t.key);
    }
    while (this.loading < CONCURRENCY && this.queue.length) this._load(this.queue.shift());
  }

  async _load(t) {
    t.status = 'loading';
    this.loading++;
    const signal = this._abort?.signal;
    const session = this._session;
    try {
      const res = await this.fetch(this.tileUrl(t.z, t.x, t.y), TILE_TIMEOUT_MS, signal);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bmp = await createImageBitmap(await res.blob());
      if (session !== this._session) { bmp.close?.(); return; }   // closed meanwhile
      if (!this._scratch) {
        const c = document.createElement('canvas');
        c.width = c.height = TILE;
        this._scratch = c.getContext('2d', { willReadFrequently: true });
      }
      this._scratch.drawImage(bmp, 0, 0);
      bmp.close?.();
      const heights = decodeTerrarium(this._scratch.getImageData(0, 0, TILE, TILE).data);
      const cv = document.createElement('canvas');
      cv.width = cv.height = TILE;
      cv.getContext('2d').putImageData(new ImageData(shadeTile(heights, t.z, t.y), TILE, TILE), 0, 0);
      t.canvas = cv;
      t.status = 'ok';
    } catch (e) {
      if (e?.name === 'AbortError' || signal?.aborted) {
        if (this.tiles.get(t.key) === t) this.tiles.delete(t.key);
        return;
      }
      t.status = 'bad';
    } finally {
      if (session === this._session) {
        this.loading = Math.max(0, this.loading - 1);
        this._evict();
        this.invalidate();
      }
    }
  }

  _evict() {
    if (this.tiles.size <= CACHE_TILES) return;
    const done = [...this.tiles.values()].filter(t => t.status === 'ok' || t.status === 'bad')
      .sort((a, b) => a.used - b.used);
    for (const t of done.slice(0, this.tiles.size - CACHE_TILES)) this.tiles.delete(t.key);
  }

  // ---- drawing ----

  _loop() {
    const frame = (t) => {
      if (!this.isOpen) return;
      // Traffic moves on its own, so redraw a few times a second regardless.
      if (this.dirty || t - this.lastDraw > 400) {
        this.dirty = false;
        this.lastDraw = t;
        this.render();
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  render() {
    const cv = this.canvas, ctx = this.ctx;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h || !this.view) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, 0, w, h);

    // relief
    const { tiles } = visibleTiles(this.view, w, h);
    const wanted = new Map();
    ctx.imageSmoothingEnabled = true;
    for (const v of tiles) {
      const t = this._tile(v.z, v.x, v.y);
      wanted.set(t.key, Math.hypot(v.sx + v.size / 2 - w / 2, v.sy + v.size / 2 - h / 2));
      const s = v.size + 0.6;                          // overlap a hair: no hairline gaps
      if (t.status === 'ok') ctx.drawImage(t.canvas, v.sx, v.sy, s, s);
      else {
        const a = this._ancestor(v.z, v.x, v.y);
        if (a) ctx.drawImage(a.t.canvas, a.sx, a.sy, a.sub, a.sub, v.sx, v.sy, s, s);
        else if (t.status === 'bad') { ctx.fillStyle = `rgb(${WATER})`; ctx.fillRect(v.sx, v.sy, s, s); }
      }
    }
    this._pump(wanted);

    this._overlay(ctx, w, h, this.getScene() ?? {});
  }

  _overlay(ctx, w, h, scene) {
    const view = this.view;
    this.hits = drawOverlay(ctx, w, h, scene, {
      project: (lat, lon) => toScreen(view, lat, lon, w, h),
      metresPerPx: (lat) => metresPerPx(lat, view.zoom),
      marker: this.marker,
      names: namesAt(view.zoom),
    });
    drawScaleBar(ctx, w, h, metresPerPx(view.center.lat, view.zoom), false, this.coveredBelow());
    label(ctx, 'Terrain Tiles by Mapzen / AWS Open Data', w - 10, h - 8, 'rgba(244,241,234,0.55)',
      '500 9px "Martian Mono", ui-monospace, monospace', 'right');
  }
}

/**
 * Which summit names a map shows at a zoom (the 256-px scale): those seen
 * from the viewpoint from a regional zoom in, the rest once the map is
 * close enough for them to fit.
 */
export const namesAt = (zoom, { seenFrom = 8, hiddenFrom = 11 } = {}) => ({ seen: zoom >= seenFrom, hidden: zoom >= hiddenFrom });

const NAME_FONT = '600 11px Archivo, system-ui, sans-serif';
const HIDDEN_FONT = '500 10px Archivo, system-ui, sans-serif';
const HEIGHT_FONT = '500 9px "Martian Mono", ui-monospace, monospace';
const MAX_HIDDEN = 220;

/**
 * Everything the big map draws over its base map, whichever renderer
 * the base map has: the viewshed (how far the eye reaches from the
 * viewpoint, direction by direction), the slice in view, the viewing
 * distance, summits with their names, your points, traffic with trails,
 * you, and the marker. `project(lat, lon)` gives screen pixels;
 * `metresPerPx(lat)` the ground scale; `names` { seen, hidden } which summit
 * names to letter: those seen from the viewpoint (`peaks`), and the others
 * around (`hiddenPeaks`), drawn quieter. A name that would land on another
 * is left out; its summit's mark stays.
 *
 * Returns what can be tapped — [{ kind: 'peak' | 'traffic' | 'poi', item,
 * x, y, r, box? }] — for pickAt.
 */
// Trails and roads on the map, as maps draw them: trails red and dashed,
// tracks brown and dashed, roads by importance.
const MAP_WAY_STYLE = {
  trail: { rgb: '222,58,46', width: 2, dash: [5, 3.5], z: 5 },
  track: { rgb: '184,112,52', width: 1.6, dash: [3, 3], z: 4 },
  road0: { rgb: '255,205,64', width: 3.2, z: 3 },
  road1: { rgb: '246,228,170', width: 2.4, z: 2 },
  road2: { rgb: '236,232,222', lightRgb: '120,116,108', width: 1.5, z: 1 },
};

/** Ways (ways.js: lines of longitude and latitude) drawn onto a map. */
export function drawMapWays(ctx, w, h, ways, S, light = false) {
  const groups = new Map();
  for (const way of ways) {
    const key = way.kind === 'road' ? `road${way.grade}` : way.kind;
    if (!MAP_WAY_STYLE[key]) continue;
    const pts = way.pts, n = pts.length / 2;
    const xy = new Float32Array(n * 2);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = S(pts[2 * i + 1], pts[2 * i]);
      xy[2 * i] = s.x; xy[2 * i + 1] = s.y;
      if (s.x < minX) minX = s.x; if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y; if (s.y > maxY) maxY = s.y;
    }
    if (maxX < -10 || maxY < -10 || minX > w + 10 || minY > h + 10) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(xy);
  }
  const order = [...groups.keys()].sort((a, b) => MAP_WAY_STYLE[a].z - MAP_WAY_STYLE[b].z);
  const trace = (lines) => {
    ctx.beginPath();
    for (const xy of lines) {
      ctx.moveTo(xy[0], xy[1]);
      for (let i = 2; i < xy.length; i += 2) ctx.lineTo(xy[i], xy[i + 1]);
    }
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const key of order) {
    const st = MAP_WAY_STYLE[key];
    ctx.setLineDash([]);
    ctx.lineWidth = st.width + 2;
    ctx.strokeStyle = light ? 'rgba(255,255,255,0.8)' : 'rgba(10,12,14,0.55)';
    trace(groups.get(key));
    ctx.stroke();
    ctx.setLineDash(st.dash ?? []);
    ctx.lineWidth = st.width;
    ctx.strokeStyle = `rgba(${light && st.lightRgb ? st.lightRgb : st.rgb},0.95)`;
    trace(groups.get(key));
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * How a circle (centre cx, cy; radius r, in px) meets a w × h canvas: `far`, the distance to the canvas's farthest
 * corner (past it the circle is all round the canvas, and a fill of the circle may be cut down to it), and `arc`,
 * the angles [from, to] in radians within which its line can show — or null where none of it can. Zoomed in close,
 * the viewing distance is a circle hundreds of thousands of px round: dashed whole, it is more dashes than a frame
 * has time for, and the map stuttered at every step of a pinch; drawn only where it crosses the canvas, it is a few.
 */
export function circleOnCanvas(cx, cy, r, w, h, pad = 8) {
  const x0 = -pad, y0 = -pad, x1 = w + pad, y1 = h + pad;
  const near = Math.hypot(Math.max(x0 - cx, 0, cx - x1), Math.max(y0 - cy, 0, cy - y1));
  const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
  const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - cx, y - cy)));
  if (r < near || r > far) return { far, arc: null };             // all of it off the canvas, or all round it
  if (near === 0) return { far, arc: [0, Math.PI * 2] };          // the centre on the canvas: no bigger than it
  // the centre off the canvas: seen from there, the canvas lies within less than a half turn
  const mid = Math.atan2((y0 + y1) / 2 - cy, (x0 + x1) / 2 - cx);
  let from = Infinity, to = -Infinity;
  for (const [x, y] of corners) {
    let a = Math.atan2(y - cy, x - cx) - mid;
    a -= Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
    from = Math.min(from, mid + a); to = Math.max(to, mid + a);
  }
  return { far, arc: [from, to] };
}

export function drawOverlay(ctx, w, h, scene, { project: S, metresPerPx: mpp, marker, names = { seen: false, hidden: false }, light = false }) {
  const { pos, heading, hfov, maxDist, peaks, hiddenPeaks, pois, traffic, viewshed, focus, layers, selectedId = null, ways } = scene;
  const hits = [];
  const placed = [];                     // label boxes, so names do not land on each other
  const pxPerM = pos ? 1 / mpp(pos.lat) : 0;
  // Lines that must stand out: pale with a dark edge on dark relief, the
  // other way round on a light map.
  const line = light ? '40,46,56' : '244,241,234';
  const edge = light ? '255,255,255' : '8,10,13';

  // Trails and roads first, under everything else (a map that has its own
  // gets none: the scene leaves them out).
  if (ways?.length) drawMapWays(ctx, w, h, ways, S, light);

  if (pos) {
    const me = S(pos.lat, pos.lon);
    const r = (maxDist ?? 0) * pxPerM;
    // (zoomed in close, the viewing distance runs far off the canvas: its line is drawn only where it can show,
    // and the fills inside it no bigger than the canvas needs — the same on screen, a frame's time saved)
    const reach = circleOnCanvas(me.x, me.y, r, w, h);
    const rFill = Math.min(r, reach.far + 2);
    // the viewshed: what can be seen from the viewpoint, out to the skyline.
    // On a light map the ground hidden from it is shaded instead, so the
    // map underneath stays readable where it matters.
    if (viewshed?.length > 2 && r > 6) {
      const ring = () => viewshed.forEach((q, i) => { const s = S(q.lat, q.lon); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
      if (light) {
        ctx.beginPath();
        ctx.arc(me.x, me.y, rFill, 0, Math.PI * 2);
        ring();
        ctx.closePath();
        ctx.fillStyle = 'rgba(26,32,44,0.24)';
        ctx.fill('evenodd');
      }
      ctx.beginPath();
      ring();
      ctx.closePath();
      if (!light) {
        ctx.fillStyle = 'rgba(244,241,234,0.16)';
        ctx.fill();
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = `rgba(${edge},${light ? 0.7 : 0.35})`;
      ctx.stroke();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = `rgba(${line},0.85)`;
      ctx.stroke();
    }
    // what the view reaches: the slice you face, inside the viewing distance
    if (heading != null && r > 4) {
      const half = (hfov ?? 60) / 2;
      ctx.beginPath();
      ctx.moveTo(me.x, me.y);
      ctx.arc(me.x, me.y, rFill, (heading - half - 90) * DEG, (heading + half - 90) * DEG);
      ctx.closePath();
      const g = ctx.createRadialGradient(me.x, me.y, 0, me.x, me.y, r);
      g.addColorStop(0, 'rgba(255,143,163,0.38)');
      g.addColorStop(1, 'rgba(255,143,163,0.04)');
      ctx.fillStyle = g;
      ctx.fill();
    }
    if (r > 4) {
      if (reach.arc) {
        ctx.setLineDash([4, 5]);
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = `rgba(${edge},${light ? 0.6 : 0.3})`;
        ctx.beginPath();
        ctx.arc(me.x, me.y, r, reach.arc[0], reach.arc[1]);
        ctx.stroke();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = `rgba(${line},0.75)`;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (r > 40) label(ctx, `${fmtDist(maxDist)} view`, me.x + r * Math.SQRT1_2 + 4, me.y + r * Math.SQRT1_2 + 12,
        `rgba(${line},0.95)`, '500 10px "Martian Mono", ui-monospace, monospace', 'left', `rgba(${edge},0.75)`);
    }
  }

  // summits: the one whose card is open, then those seen from the viewpoint
  // (they win a place for their names), then the others around, quieter
  const first = (p) => (p.id === selectedId ? 1 : 0);
  const seen = [...(peaks ?? [])].sort((a, b) => first(b) - first(a) || (b.score ?? 0) - (a.score ?? 0));
  for (const p of seen) {
    drawSummit(ctx, p, S(p.lat, p.lon), { w, h, light, named: names.seen || p.id === selectedId, placed, hits, hidden: false, selected: p.id === selectedId });
  }
  if (names.hidden && hiddenPeaks?.length) {
    const others = [...(hiddenPeaks ?? [])].sort((a, b) => first(b) - first(a) || (b.eleGeom ?? 0) - (a.eleGeom ?? 0)).slice(0, MAX_HIDDEN);
    for (const p of others) drawSummit(ctx, p, S(p.lat, p.lon), { w, h, light, named: names.hidden, placed, hits, hidden: true, selected: p.id === selectedId });
  }

  // your own points
  for (const q of pois ?? []) {
    const s = S(q.lat, q.lon);
    hits.push({ kind: 'poi', item: q, x: s.x, y: s.y, r: 14 });
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = 'rgba(205,220,106,1)';
    ctx.strokeStyle = 'rgba(8,10,13,0.85)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.rect(-3.6, -3.6, 7.2, 7.2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // aircraft and ships, with the line each has drawn since the view opened
  for (const t of traffic ?? []) {
    if (!t.trail?.length) continue;
    const pts = t.trail.map(q => S(q.lat, q.lon));
    pts.push(S(t.pos.lat, t.pos.lon));
    // darker lines on a light map: the glyphs keep their outline either way
    const rgb = !light || t.emergency ? trafficRGB(t) : t.kind === 'vessel' ? '20,100,155' : '52,62,82';
    strokeTrail(ctx, pts, { rgb, top: 0.95, width: t.whole ? 2.4 : 2, halo: !light, floor: t.whole ? 0.45 : 0.1 });
  }
  if (scene.wholePath) drawPathTimes(ctx, scene.wholePath, S, placed, light, w, h);
  for (const t of traffic ?? []) {
    const s = S(t.pos.lat, t.pos.lon);
    if (s.x < -20 || s.y < -20 || s.x > w + 20 || s.y > h + 20) continue;
    hits.push({ kind: 'traffic', item: t, x: s.x, y: s.y, r: 20 });
    if (t.id === focus?.id) continue;                        // drawn last, on top
    drawTrafficGlyph(ctx, t, s.x, s.y, 1.5);
  }
  const chosen = focus?.id ? (traffic ?? []).find(t => t.id === focus.id) : null;
  if (chosen) drawFocus(ctx, chosen, S, pos, focus, light, w);

  // you
  if (pos) {
    const me = S(pos.lat, pos.lon);
    ctx.fillStyle = 'rgba(8,10,13,0.35)';
    ctx.beginPath(); ctx.arc(me.x, me.y, 8.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f4f1ea';
    ctx.beginPath(); ctx.arc(me.x, me.y, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff8fa3';
    ctx.beginPath(); ctx.arc(me.x, me.y, 4.4, 0, Math.PI * 2); ctx.fill();
  }

  // Layers from feature folders (js/nogps/ draws the tracked position here).
  for (const layer of layers ?? []) {
    try { layer(ctx, S, { light, w, h }); } catch (e) { console.warn('[map layer]', e); }
  }

  // the marker, tied to you by a dashed line
  if (marker) {
    const m = S(marker.lat, marker.lon);
    if (pos) {
      const me = S(pos.lat, pos.lon);
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = 'rgba(255,143,163,0.9)';
      ctx.beginPath(); ctx.moveTo(me.x, me.y); ctx.lineTo(m.x, m.y); ctx.stroke();
      ctx.setLineDash([]);
    }
    drawPin(ctx, m.x, m.y);
  }
  return hits;
}

/**
 * One summit: its mark (solid when seen from the viewpoint, open when not)
 * and, when there is room, its name and height. Adds what a tap can pick.
 * The one you picked (`selected`) is ringed in rose and always named, its
 * name moved clear of the marker's pin.
 */
function drawSummit(ctx, p, s, { w, h, light, named, placed, hits, hidden, selected = false }) {
  if (s.x < -20 || s.y < -20 || s.x > w + 20 || s.y > h + 20) return;
  const ink = light ? '26,32,44' : '244,241,234', edge = light ? '255,255,255' : '8,10,13';
  if (selected) {
    ctx.lineWidth = 4.2;
    ctx.strokeStyle = `rgba(${edge},${light ? 0.85 : 0.6})`;
    ctx.beginPath(); ctx.arc(s.x, s.y, 10, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = 'rgba(255,143,163,0.98)';
    ctx.stroke();
  }
  ctx.lineWidth = hidden ? 1.4 : 1;
  ctx.beginPath();
  ctx.moveTo(s.x, s.y - 4.4); ctx.lineTo(s.x + 4, s.y + 3); ctx.lineTo(s.x - 4, s.y + 3);
  ctx.closePath();
  if (hidden) {
    ctx.fillStyle = `rgba(${edge},0.55)`;
    ctx.fill();
    ctx.strokeStyle = `rgba(${ink},0.8)`;
    ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(244,241,234,0.95)';
    ctx.strokeStyle = 'rgba(8,10,13,0.8)';
    ctx.fill(); ctx.stroke();
  }
  const hit = { kind: 'peak', item: p, x: s.x, y: s.y, r: 14, box: null };
  hits.push(hit);
  if (!named || !p.name) return;
  ctx.font = hidden ? HIDDEN_FONT : NAME_FONT;
  const wn = ctx.measureText(p.name).width;
  const height = Number.isFinite(p.ele) ? `${Math.round(p.ele)} m` : '';
  ctx.font = HEIGHT_FONT;
  const wh = height && !hidden ? ctx.measureText(height).width : 0;
  const dx = selected ? 13 : 6;
  const box = { x: s.x + dx, y: s.y - 8, w: Math.max(wn, wh) + 6, h: wh ? 23 : 13 };
  if (!selected && (box.x + box.w > w - 4 || placed.some(o => boxesMeet(o, box)))) return;
  placed.push(box);
  hit.box = box;
  const halo = `rgba(${edge},${light ? 0.9 : 0.75})`;
  label(ctx, p.name, s.x + dx + 1, s.y + 3, `rgba(${ink},${hidden ? 0.72 : 0.97})`, hidden ? HIDDEN_FONT : NAME_FONT, 'left', halo);
  if (wh) label(ctx, height, s.x + dx + 1, s.y + 14, `rgba(${ink},0.75)`, HEIGHT_FONT, 'left', halo);
}

const boxesMeet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 14:05, on this phone's clock. */
const hhmm = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// Between the marks on a whole path: about ten along it, on the clock's
// round numbers — every 5 minutes on a short flight, every 2 hours on a day at sea.
const PATH_STEPS_MIN = [5, 10, 15, 30, 60, 120, 180, 240, 360];

/**
 * The times along a whole path (scene.wholePath: { points, start }, points
 * oldest first with `at`): where it was at each round time, a dot and the
 * time, and where the path starts, its time in bold. A time that would land
 * on a name already lettered is left out; its dot stays.
 */
export function pathMarks(points) {
  if (!points?.length) return [];
  const t0 = points[0].at, t1 = points[points.length - 1].at;
  const span = Math.max(0, t1 - t0);
  const stepMin = PATH_STEPS_MIN.find(m => span / (m * 60000) <= 10) ?? PATH_STEPS_MIN[PATH_STEPS_MIN.length - 1];
  const step = stepMin * 60000;
  const off = -new Date(t0).getTimezoneOffset() * 60000;     // round numbers on the local clock
  const marks = [{ at: t0, start: true }];
  for (let t = Math.ceil((t0 + off) / step) * step - off; t < t1; t += step) {
    if (t - t0 > step * 0.3) marks.push({ at: t });
  }
  let i = 0;
  for (const m of marks) {
    while (i < points.length - 2 && points[i + 1].at < m.at) i++;
    const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
    const f = b.at > a.at ? clamp((m.at - a.at) / (b.at - a.at), 0, 1) : 0;
    m.lat = a.lat + (b.lat - a.lat) * f;
    m.lon = a.lon + (b.lon - a.lon) * f;
    m.label = hhmm(m.at);
  }
  return marks;
}

function drawPathTimes(ctx, path, S, placed, light, w, h) {
  const ink = light ? '30,36,46' : '244,241,234';
  for (const m of pathMarks(path.points)) {
    const s = S(m.lat, m.lon);
    if (s.x < -12 || s.y < -12 || s.x > w + 12 || s.y > h + 12) continue;
    ctx.beginPath();
    ctx.arc(s.x, s.y, m.start ? 4 : 2.8, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${ink},1)`;
    ctx.strokeStyle = light ? 'rgba(255,255,255,0.9)' : 'rgba(8,10,13,0.85)';
    ctx.lineWidth = 1.4;
    ctx.fill();
    ctx.stroke();
    const font = m.start ? '700 11px "Martian Mono", ui-monospace, monospace' : '500 10px "Martian Mono", ui-monospace, monospace';
    ctx.font = font;
    const tw = ctx.measureText(m.label).width;
    const box = { x: s.x + 6, y: s.y - 13, w: tw + 4, h: 15 };
    if (box.x + box.w > w - 4 || placed.some(o => boxesMeet(o, box))) continue;
    placed.push(box);
    label(ctx, m.label, s.x + 7, s.y - 2, `rgba(${ink},${m.start ? 1 : 0.92})`, font, 'left',
      light ? 'rgba(255,255,255,0.85)' : 'rgba(8,10,13,0.75)');
  }
}

const ON_MARK_PX = 9;     // a tap this close to a mark is on it, whatever name lies over it

/**
 * What a tap at (x, y) picks of the `hits` the overlay drew, or null.
 * Aircraft and ships come first — they are small and they move — then your
 * points, then summits. Within each: a mark tapped right on, then a name
 * tapped, then the nearest mark within reach (of marks a few pixels apart,
 * the one whose name is shown).
 */
export function pickAt(hits, x, y) {
  const order = { traffic: 0, poi: 1, peak: 2 };
  let best = null, bestKey = Infinity;
  for (const hit of hits ?? []) {
    const d = Math.hypot(hit.x - x, hit.y - y);
    const b = hit.box;
    const onName = !!b && x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4;
    if (d > hit.r && !onName) continue;
    const near = d <= ON_MARK_PX ? d + (b ? 0 : 3) : onName ? ON_MARK_PX + 4 : ON_MARK_PX + 4 + d + (b ? 0 : 4);
    const key = order[hit.kind] * 1000 + near;
    if (key < bestKey) { bestKey = key; best = hit; }
  }
  return best;
}

/**
 * The aircraft or ship opened from its card: a thin line of sight from the
 * viewpoint, a ring, its name and figures beside it, its glyph on top.
 * `focus` carries { id, title, sub } (the words come from the caller).
 */
function drawFocus(ctx, t, S, pos, focus, light, w) {
  const s = S(t.pos.lat, t.pos.lon);
  const pink = '255,143,163', ink = '8,10,13';
  const me = pos ? S(pos.lat, pos.lon) : null;
  if (me) {
    ctx.save();
    ctx.setLineDash([2, 5]);
    ctx.lineCap = 'round';
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = `rgba(${light ? '255,255,255' : ink},0.55)`;
    ctx.beginPath(); ctx.moveTo(me.x, me.y); ctx.lineTo(s.x, s.y); ctx.stroke();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = `rgba(${pink},0.95)`;
    ctx.stroke();
    ctx.restore();
  }
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = `rgba(${ink},0.55)`;
  ctx.beginPath(); ctx.arc(s.x, s.y, 16, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = `rgba(${pink},1)`;
  ctx.stroke();
  drawTrafficGlyph(ctx, t, s.x, s.y, 1.75);
  if (focus.title) {
    // The name goes where the line of sight does not: above (or below) the
    // ring when the line runs sideways, beside it when it runs up or down.
    const dx = me ? me.x - s.x : 0, dy = me ? me.y - s.y : 1;
    let x, y, align;
    if (Math.abs(dx) > Math.abs(dy)) {
      x = s.x; align = 'center';
      y = s.y - 40 > 70 ? s.y - 38 : s.y + 30;
    } else {
      const right = dx <= 0 ? s.x < w - 150 : s.x < 150;
      x = right ? s.x + 22 : s.x - 22; align = right ? 'left' : 'right';
      y = s.y - 1;
    }
    label(ctx, focus.title, x, y, 'rgba(255,255,255,1)', '700 12.5px Archivo, system-ui, sans-serif', align);
    if (focus.sub) label(ctx, focus.sub, x, y + 14, `rgba(${pink},1)`, '500 10px "Martian Mono", ui-monospace, monospace', align);
  }
}

/**
 * A scale bar on a round distance, bottom left — or just above whatever
 * covers the bottom of the map (`above`, px from the bottom edge), so it
 * never hides under the card or the map credits.
 */
export function drawScaleBar(ctx, w, h, mpp, light = false, above = 0) {
  const m = niceDistance(mpp * Math.min(120, w * 0.3));
  const px = m / mpp;
  const x = 14, y = above > 0 ? h - above - 12 : h - 22;
  const line = light ? 'rgba(40,46,56,0.95)' : 'rgba(244,241,234,0.95)';
  const edge = light ? 'rgba(255,255,255,0.8)' : 'rgba(8,10,13,0.6)';
  ctx.lineWidth = 3;
  ctx.strokeStyle = edge;
  ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + px, y); ctx.lineTo(x + px, y - 5); ctx.stroke();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = line;
  ctx.stroke();
  label(ctx, fmtDist(m), x + px + 7, y + 1, line, '600 10.5px "Martian Mono", ui-monospace, monospace', 'left', edge);
}

/** A pin standing on its point, in alpenglow. */
function drawPin(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-3, -7, -9, -11, -9, -18);
  ctx.arc(0, -18, 9, Math.PI, 0);
  ctx.bezierCurveTo(9, -11, 3, -7, 0, 0);
  ctx.closePath();
  ctx.fillStyle = '#ff8fa3';
  ctx.strokeStyle = 'rgba(8,10,13,0.85)';
  ctx.lineWidth = 1.4;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#2a0f16';
  ctx.beginPath(); ctx.arc(0, -18, 3.3, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Small text with a halo (dark unless told otherwise), readable on any relief. */
function label(ctx, text, x, y, fill, font, align, halo = 'rgba(8,10,13,0.75)') {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}
