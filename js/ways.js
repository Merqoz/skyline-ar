// ---------------------------------------------------------------------------
// Trails and roads: OpenStreetMap's paths, tracks and roads around the
// viewpoint, from the same open vector map the big map draws (OpenFreeMap,
// in the OpenMapTiles schema) — draped on the terrain and tested for sight,
// so the view can draw the stretches you can actually see.
//
// The vector tiles hold every path and track only at zoom 14 (about a
// kilometre to a tile here); at zoom 13 they keep the paths that have a
// name, a difficulty grade or a marked route — the hiking trails — and
// every road. So the ways come in two rings: everything within NEAR_M, the
// marked trails and roads out to FAR_M. That is about a hundred tiles,
// fetched once per area and kept (in memory, and in the browser's own
// cache).
//
// Tunnels are left out (a road inside the mountain has no place on its
// face), and so are driveways, parking aisles and paths indoors. Footways
// and cycleways count as trails only when they are unpaved: paved, they are
// a town's pavements and cycle lanes, not a walk in the hills.
// ---------------------------------------------------------------------------

import { apparentAngle } from './horizon.js';
import { zoomForDistance } from './config.js';
import { DEG, bearing, dirFromAzEl, haversine, wrap360 } from './geo.js';
import { GEOM, readLayer, tileBytes } from './mvt.js';

/** The vector map's description (TileJSON): where its tiles are, this week. */
export const WAY_TILEJSON = 'https://tiles.openfreemap.org/planet';
export const WAY_CREDIT = 'OpenStreetMap contributors, via OpenFreeMap (OpenMapTiles)';
export const NEAR_M = 3000;          // every path, track and road (zoom 14)
export const FAR_M = 8000;           // marked trails and roads (zoom 13)
export const MOVE_M = 1200;          // moved this far from where they were fetched: fetch again
const NEAR_Z = 14, FAR_Z = 13;
const TEMPLATE_KEY = 'skylinear.waytiles.v1';
const TEMPLATE_FRESH_MS = 12 * 3600 * 1000;
const TIMEOUT_MS = 15000;
const CONCURRENCY = 6;
const KEEP_TILES = 400;              // decoded tiles kept in memory

const ROAD_GRADE = {
  motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 1, minor: 2, service: 2, busway: 2,
};

/** Kinds of path that are trails only when unpaved (or, for steps, not paved). */
export const TOWN_PATHS = ['footway', 'cycleway'];

/**
 * What a feature of the transportation layer is to us: { kind: 'trail' |
 * 'track' | 'road', grade } — grade 0 main roads, 1 other through roads,
 * 2 small roads — or null when it is none of ours.
 */
export function wayKind(props = {}) {
  if (props.brunnel === 'tunnel' || props.indoor) return null;
  const c = props.class;
  if (c === 'path') {
    const sub = props.subclass;
    if (['corridor', 'platform', 'pedestrian'].includes(sub)) return null;
    if (TOWN_PATHS.includes(sub) && props.surface !== 'unpaved') return null;
    if (sub === 'steps' && props.surface === 'paved') return null;
    return { kind: 'trail', grade: 2 };
  }
  if (c === 'track') return { kind: 'track', grade: 2 };
  if (c in ROAD_GRADE) {
    if (c === 'service' && ['driveway', 'parking_aisle', 'drive-through'].includes(props.service)) return null;
    return { kind: 'road', grade: ROAD_GRADE[c] };
  }
  return null;                       // railways, ferries, raceways
}

// ---- tiles ---------------------------------------------------------------------

/** Tile x, y (fractional) of a point at zoom z. */
export function tileXY(lat, lon, z) {
  const n = 2 ** z;
  const s = Math.sin(lat * DEG);
  return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}

/** The point at tile coordinates (x, y) at zoom z. */
export function tileLonLat(x, y, z) {
  const n = 2 ** z;
  return { lon: (x / n) * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / DEG };
}

/** The tiles at zoom z whose square comes within `radius` of (lat, lon), nearest first. */
export function tilesFor(lat, lon, radius, z) {
  const c = tileXY(lat, lon, z);
  const mPerTile = (40075016.686 * Math.cos(lat * DEG)) / 2 ** z;
  const r = radius / mPerTile + 0.02;
  const out = [];
  for (let ty = Math.floor(c.y - r); ty <= Math.floor(c.y + r); ty++) {
    for (let tx = Math.floor(c.x - r); tx <= Math.floor(c.x + r); tx++) {
      const dx = Math.max(tx - c.x, 0, c.x - (tx + 1)), dy = Math.max(ty - c.y, 0, c.y - (ty + 1));
      const d = Math.hypot(dx, dy);
      if (d <= r) out.push({ z, x: tx, y: ty, d });
    }
  }
  return out.sort((a, b) => a.d - b.d).map(({ z: tz, x, y }) => ({ z: tz, x, y }));
}

/**
 * The ways of one tile's transportation layer, as lines of longitude and
 * latitude: [{ kind, grade, name, pts: Float64Array [lon, lat, lon, lat …] }].
 */
export function tileWays(layer, { z, x, y }) {
  const out = [];
  if (!layer) return out;
  const ext = layer.extent || 4096;
  for (const f of layer.features) {
    const k = wayKind(f.props);
    if (!k || f.type !== GEOM.line) continue;
    for (const part of f.parts) {
      if (part.length < 2) continue;
      const pts = new Float64Array(part.length * 2);
      for (let i = 0; i < part.length; i++) {
        const p = tileLonLat(x + part[i][0] / ext, y + part[i][1] / ext, z);
        pts[2 * i] = p.lon;
        pts[2 * i + 1] = p.lat;
      }
      out.push({ ...k, name: typeof f.props.name === 'string' ? f.props.name : '', pts });
    }
  }
  return out;
}

const keepFeature = (type, props) => type === GEOM.line && !!wayKind(props);

/**
 * The stretches of `ways` between `inner` and `outer` metres from (lat, lon).
 * A line that crosses either edge keeps the segment that crosses it, so two
 * rings cut this way overlap a little rather than leave a gap.
 */
export function ringCut(ways, lat, lon, inner, outer) {
  const out = [];
  const kx = 111320 * Math.cos(lat * DEG), ky = 110540;
  for (const w of ways) {
    const n = w.pts.length / 2;
    const inside = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const d = Math.hypot((w.pts[2 * i] - lon) * kx, (w.pts[2 * i + 1] - lat) * ky);
      inside[i] = d >= inner && d <= outer ? 1 : 0;
    }
    let i = 0;
    while (i < n) {
      if (!inside[i]) { i++; continue; }
      let j = i;
      while (j + 1 < n && inside[j + 1]) j++;
      const a = Math.max(0, i - 1), b = Math.min(n - 1, j + 1);
      if (b > a) out.push({ ...w, pts: w.pts.slice(2 * a, 2 * b + 2) });
      i = j + 1;
    }
  }
  return out;
}

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};

export class WayError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WayError';
  }
}

/** The ways around a point, from the vector map's tiles. */
export class WayTiles {
  constructor({
    fetchImpl = (u, o) => fetch(u, o),
    storage = (() => { try { return globalThis.localStorage ?? memoryStorage(); } catch { return memoryStorage(); } })(),
    now = () => Date.now(),
    timeoutMs = TIMEOUT_MS,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.storage = storage;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.tiles = new Map();          // 'z/x/y' → ways, oldest first
    this.template = null;
    this.calls = 0;
  }

  async _get(url, signal, as = 'json') {
    if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, this.timeoutMs);
    const onAbort = () => ac.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    this.calls++;
    try {
      let res;
      try {
        res = await this.fetchImpl(url, { signal: ac.signal });
      } catch (e) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
        throw new WayError(timedOut ? `no answer in ${Math.round(this.timeoutMs / 1000)} s` : (e?.message || 'no connection'));
      }
      if (res.status === 204 || res.status === 404) return null;     // a tile with nothing in it
      if (!res.ok) throw new WayError(`HTTP ${res.status}`);
      try { return as === 'json' ? await res.json() : await res.arrayBuffer(); } catch { throw new WayError('an unreadable answer'); }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** The tile address template: asked for twice a day (the map is rebuilt weekly); an older one serves when it cannot be had. */
  async tileUrl(signal) {
    let kept = this.template;
    if (!kept) {
      try { kept = JSON.parse(this.storage.getItem(TEMPLATE_KEY) ?? 'null'); } catch { kept = null; }
    }
    if (kept?.url && this.now() - kept.at < TEMPLATE_FRESH_MS) { this.template = kept; return kept.url; }
    try {
      const tj = await this._get(WAY_TILEJSON, signal);
      const url = tj?.tiles?.[0];
      if (typeof url !== 'string' || !/^https:\/\/.+\{z\}.+\{x\}.+\{y\}/.test(url)) throw new WayError('the map’s description has no tile address');
      this.template = { url, at: this.now() };
      try { this.storage.setItem(TEMPLATE_KEY, JSON.stringify(this.template)); } catch { /* kept in memory */ }
      return url;
    } catch (e) {
      if (kept?.url && e?.name !== 'AbortError') { this.template = kept; return kept.url; }
      throw e;
    }
  }

  async _tile(t, url, signal) {
    const key = `${t.z}/${t.x}/${t.y}`;
    const hit = this.tiles.get(key);
    if (hit) {
      this.tiles.delete(key);
      this.tiles.set(key, hit);       // used again: newest
      return hit;
    }
    const buf = await this._get(url.replace('{z}', t.z).replace('{x}', t.x).replace('{y}', t.y), signal, 'bytes');
    const ways = buf ? tileWays(readLayer(await tileBytes(buf), 'transportation', keepFeature), t) : [];
    this.tiles.set(key, ways);
    while (this.tiles.size > KEEP_TILES) this.tiles.delete(this.tiles.keys().next().value);
    return ways;
  }

  /**
   * Every way within FAR_M of (lat, lon): all of them within NEAR_M, the
   * marked trails and the roads beyond. Resolves to { ways, lat, lon,
   * tiles, missing, at } — `missing`: tiles that could not be had (the
   * rest are used). Throws a WayError when none could be had at all.
   */
  async around(lat, lon, { signal, onTile } = {}) {
    const url = await this.tileUrl(signal);
    const plan = [...tilesFor(lat, lon, NEAR_M, NEAR_Z), ...tilesFor(lat, lon, FAR_M, FAR_Z)];
    const got = new Map();
    let missing = 0, lastError = null, next = 0;
    const worker = async () => {
      while (next < plan.length) {
        const t = plan[next++];
        try {
          got.set(t, await this._tile(t, url, signal));
          onTile?.(got.size, plan.length);
        } catch (e) {
          if (e?.name === 'AbortError') throw e;
          missing++;
          lastError = e;
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    if (missing === plan.length) throw lastError ?? new WayError('no tiles');
    const near = [], far = [];
    for (const [t, ways] of got) (t.z === NEAR_Z ? near : far).push(...ways);
    const ways = [...ringCut(near, lat, lon, 0, NEAR_M), ...ringCut(far, lat, lon, NEAR_M, FAR_M)];
    return { ways, lat, lon, tiles: plan.length, missing, at: this.now() };
  }
}

// ---- on the terrain, and in sight -------------------------------------------------

/** How far apart the points of a way are put, at a distance: closer near by. */
const spacingAt = (d) => Math.min(40, Math.max(8, d * 0.008));
/** Ways are drawn this far above the ground, so the ground itself does not hide them. */
export const WAY_LIFT_M = 2;
const cumCache = new WeakMap();

/**
 * For each ray of the horizon, the highest angle seen so far at each step
 * of the march, out to `upTo` metres: what hides a point behind it.
 */
function cumulative(h, upTo) {
  const had = cumCache.get(h);
  if (had && had.upTo >= upTo) return had;
  let jMax = h.nd;
  for (let j = 0; j < h.nd; j++) if (h.rayD[j] > upTo) { jMax = j + 1; break; }
  const arr = new Float32Array(h.n * jMax);
  for (let i = 0; i < h.n; i++) {
    let m = -90;
    for (let j = 0; j < jMax; j++) {
      const a = apparentAngle(h.rayH[i * h.nd + j], h.obsElev, h.rayD[j]);
      if (a > m) m = a;
      arr[i * jMax + j] = m;
    }
  }
  const c = { arr, jMax, upTo };
  cumCache.set(h, c);
  return c;
}

/** Index of the last step of the march nearer than `d` (−1 when none). */
function stepBefore(rayD, d, jMax) {
  let lo = 0, hi = Math.min(rayD.length, jMax) - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rayD[mid] < d) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/**
 * Can a point at (az, dist) seen at `angle` be seen? Only if nothing nearer
 * on the rays either side of it rises as high — the march's own test, read
 * from its samples. Nearer by a margin, for the terrain model's own wobble.
 */
export function wayPointVisible(h, c, az, dist, angle) {
  const j = stepBefore(h.rayD, dist - Math.max(30, dist * 0.02), c.jMax);
  if (j < 0) return true;
  const a = wrap360(az) / h.azStep;
  const i0 = Math.floor(a) % h.n, i1 = (i0 + 1) % h.n, t = a - Math.floor(a);
  const m = c.arr[i0 * c.jMax + j] * (1 - t) + c.arr[i1 * c.jMax + j] * t;
  return angle >= m - 0.03;
}

/**
 * The ways on the terrain, as seen from the horizon's viewpoint: each a run
 * of points every few metres (closer near by), with its direction from you
 * (x, y, z per point, for drawing), its distance, and whether it can be
 * seen. Points the terrain model has nothing for are left out.
 *   kinds   which kinds to keep: { trail, track, road }
 */
export function drapeWays(ways, store, h, { kinds = { trail: true, track: true, road: true }, maxDist = FAR_M } = {}) {
  if (!h || !ways?.length) return [];
  const reach = Math.min(maxDist, h.maxDist ?? maxDist);
  const c = cumulative(h, reach);
  const out = [];
  const kx = 111320 * Math.cos(h.lat * DEG), ky = 110540;
  for (const w of ways) {
    if (!kinds[w.kind]) continue;
    const dir = [], dist = [], vis = [];
    const n = w.pts.length / 2;
    const push = (lon, lat) => {
      const d = haversine(h.lat, h.lon, lat, lon);
      if (d < 15 || d > reach) { dir.push(NaN, NaN, NaN); dist.push(d); vis.push(0); return; }
      const g = store.sampleBest(lat, lon, zoomForDistance(d));
      if (g === undefined) { dir.push(NaN, NaN, NaN); dist.push(d); vis.push(0); return; }
      const az = bearing(h.lat, h.lon, lat, lon);
      const angle = apparentAngle(g + WAY_LIFT_M, h.obsElev, d);
      const v = dirFromAzEl(az, angle);
      dir.push(v.x, v.y, v.z);
      dist.push(d);
      vis.push(wayPointVisible(h, c, az, d, angle) ? 1 : 0);
    };
    for (let i = 0; i < n - 1; i++) {
      const lon0 = w.pts[2 * i], lat0 = w.pts[2 * i + 1], lon1 = w.pts[2 * i + 2], lat1 = w.pts[2 * i + 3];
      const len = Math.hypot((lon1 - lon0) * kx, (lat1 - lat0) * ky);
      const mid = haversine(h.lat, h.lon, (lat0 + lat1) / 2, (lon0 + lon1) / 2);
      const steps = Math.max(1, Math.min(200, Math.ceil(len / spacingAt(mid))));
      for (let s = 0; s < steps; s++) push(lon0 + ((lon1 - lon0) * s) / steps, lat0 + ((lat1 - lat0) * s) / steps);
    }
    push(w.pts[2 * n - 2], w.pts[2 * n - 1]);
    if (!vis.some(Boolean)) continue;
    out.push({ kind: w.kind, grade: w.grade, name: w.name, dir: new Float32Array(dir), dist: new Float32Array(dist), vis: new Uint8Array(vis) });
  }
  return out;
}

/** How much of each kind is in hand, in kilometres: { trail, track, road }. */
export function wayLengths(ways) {
  const km = { trail: 0, track: 0, road: 0 };
  for (const w of ways ?? []) {
    let m = 0;
    const kx = 111320 * Math.cos((w.pts[1] ?? 60) * DEG), ky = 110540;
    for (let i = 2; i < w.pts.length; i += 2) {
      m += Math.hypot((w.pts[i] - w.pts[i - 2]) * kx, (w.pts[i + 1] - w.pts[i - 1]) * ky);
    }
    if (w.kind in km) km[w.kind] += m / 1000;
  }
  return km;
}
