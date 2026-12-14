// ---------------------------------------------------------------------------
// False peaks: a named summit hidden behind a top of its own mountain is
// named on the top you see.
//
// From below, a mountain's highest point is often out of sight behind its own
// shoulder: the top on the skyline is a false peak, and the summit that bears
// the name stands a few hundred metres behind it. Left alone, the mountain in
// plain view goes unnamed; named at the hidden spot, the label points at
// nothing. So for each named summit that cannot be seen:
//
//   · the contour lines on screen — the skyline, and the ridge lines in
//     front of it — are searched for the tops they show (a point higher on
//     screen than its line for TOP_M to either side) within REACH_M
//     (1 000 m) of it;
//   · a top counts only if the summit owns it: the top is lower, and high
//     ground joins the two without dipping more than DIP_M (30 m) below the
//     top. With a deeper dip between them the top stands on its own — 30 m
//     is what Norwegian lists of tops ask of one;
//   · the name goes on the nearest such top — unless a summit seen there is
//     drawn already, or a nearer summit takes that top. So a top carries one
//     name, and a summit is named once.
//
// The label keeps the summit's own height and distance; its card says the
// summit itself is just out of sight, and how far behind.
// ---------------------------------------------------------------------------

import { EFFECTIVE_EARTH_RADIUS, zoomForDistance } from './config.js';
import { DEG, RAD, destPoint, haversine, wrap360 } from './geo.js';

export const REACH_M = 1000;
export const DIP_M = 30;
export const TOP_M = 120;    // a top is the highest point of its line this far to either side
const SEEN_NEAR_M = 250;     // a summit drawn this close to the top already stands there
const SHARED_M = 150;        // two summits for one top: the nearer one's name
const THIN_M = 40;           // a flat top spans several rays: test it once
const TRIES = 4;             // tops tested per summit, nearest first
const MAX_TESTS = 400;       // per view, the nearest summits first
const WINDOW_MARGIN_M = 250; // around the two, for the high ground between them
const MAX_CELLS = 120;       // a side

const now = () => (globalThis.performance?.now?.() ?? Date.now());
const byRayCache = new WeakMap();

/** Rays (or line points) to either side that a top at `dist` must stand above. */
const spanAt = (dist, step) => Math.max(1, Math.round(Math.atan2(TOP_M, Math.max(1, dist)) * RAD / step));

/** Does point `i` of a line (its angle by index: `angleOf`) stand at least as high as every point within `k` of it? */
function standsAbove(angleOf, i, k) {
  for (let j = 1; j <= k; j++) if (angleOf(i - j) > angleOf(i) || angleOf(i + j) > angleOf(i)) return false;
  return true;
}

const rayOf = (h, az) => ((Math.round(wrap360(az) / h.azStep) % h.n) + h.n) % h.n;

/**
 * The tops shown by the contour lines on screen — the skyline, and the
 * ridge lines in front of it — by ray. A point is a top when nothing of its
 * line within TOP_M to either side stands higher on screen.
 */
export function contourTops(h) {
  let byRay = byRayCache.get(h);
  if (byRay) return byRay;
  byRay = Array.from({ length: h.n }, () => []);
  const sky = (i) => h.skyline[((i % h.n) + h.n) % h.n];
  for (let i = 0; i < h.n; i++) {
    if (h.skyDist[i] > 0 && standsAbove(sky, i, spanAt(h.skyDist[i], h.azStep))) {
      byRay[i].push({ az: i * h.azStep, angle: h.skyline[i], dist: h.skyDist[i], sky: true });
    }
  }
  for (const r of h.ridges ?? []) {
    const line = (m) => r.pts[m].angle;
    r.pts.forEach((p, m) => {
      const k = spanAt(p.dist, h.azStep);
      // The ends of a line are where it passes out of sight, not tops.
      if (m - k < 0 || m + k >= r.pts.length || !standsAbove(line, m, k)) return;
      byRay[rayOf(h, p.az)].push({ az: p.az, angle: p.angle, dist: p.dist, sky: false });
    });
  }
  byRayCache.set(h, byRay);
  return byRay;
}

/** Height above sea level of the ground seen at this angle and distance (apparentAngle turned round). */
const groundAt = (h, angle, dist) => h.obsElev + dist * Math.tan(angle * DEG) + (dist * dist) / (2 * EFFECTIVE_EARTH_RADIUS);

/**
 * The tops of the contour lines within `reach` metres of the summit `t`
 * ({ lat, lon, az, dist }), nearest first, each with its place, the height
 * of its ground, and `gap`, its distance from the summit.
 */
export function contourNear(h, t, reach = REACH_M) {
  const byRay = contourTops(h);
  const half = Math.atan2(reach, Math.max(1, t.dist)) * RAD + h.azStep;
  const i0 = Math.floor((t.az - half) / h.azStep), i1 = Math.ceil((t.az + half) / h.azStep);
  const out = [];
  for (let k = i0; k <= i1; k++) {
    for (const c of byRay[((k % h.n) + h.n) % h.n]) {
      if (Math.abs(c.dist - t.dist) > reach) continue;
      const g = destPoint(h.lat, h.lon, c.dist, c.az);
      const gap = haversine(g.lat, g.lon, t.lat, t.lon);
      if (gap > reach) continue;
      out.push({ ...c, lat: g.lat, lon: g.lon, ele: groundAt(h, c.angle, c.dist), gap });
    }
  }
  return out.sort((a, b) => a.gap - b.gap);
}

/**
 * The terrain model around the summit `t` and the point `f`, as a grid of
 * cells read on demand at zoom `z`, with every tile under it in memory (a
 * window is far smaller than a tile).
 */
async function terrainWindow(store, t, f, z) {
  const kx = 111320 * Math.cos(t.lat * DEG), ky = 111320;
  const fx = (f.lon - t.lon) * kx, fy = (f.lat - t.lat) * ky;
  const x0 = Math.min(0, fx) - WINDOW_MARGIN_M, x1 = Math.max(0, fx) + WINDOW_MARGIN_M;
  const y0 = Math.min(0, fy) - WINDOW_MARGIN_M, y1 = Math.max(0, fy) + WINDOW_MARGIN_M;
  const mpp = 156543.03392 * Math.cos(t.lat * DEG) / 2 ** z;
  const cell = Math.max(15, mpp, Math.max(x1 - x0, y1 - y0) / MAX_CELLS);
  const nx = Math.ceil((x1 - x0) / cell) + 1, ny = Math.ceil((y1 - y0) / cell) + 1;
  const latOf = (iy) => t.lat + (y0 + iy * cell) / ky, lonOf = (ix) => t.lon + (x0 + ix * cell) / kx;
  for (const [ix, iy] of [[0, 0], [nx - 1, 0], [0, ny - 1], [nx - 1, ny - 1]]) await store.ensure(latOf(iy), lonOf(ix), z);
  const elev = new Float32Array(nx * ny).fill(NaN);
  return {
    nx, ny, cell,
    /** Height of a cell; -Infinity off the grid or where no terrain is loaded. */
    at(ix, iy) {
      if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) return -Infinity;
      const k = iy * nx + ix;
      if (Number.isNaN(elev[k])) elev[k] = store.trySample(latOf(iy), lonOf(ix), z) ?? -Infinity;
      return elev[k];
    },
    cellOf: (x, y) => [Math.round((x - x0) / cell), Math.round((y - y0) / cell)],
    summit: [0, 0], point: [fx, fy],
  };
}

/** The highest cell within `r` cells of (cx, cy). */
function highestNear(g, [cx, cy], r) {
  let best = [cx, cy];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (g.at(cx + dx, cy + dy) > g.at(best[0], best[1])) best = [cx + dx, cy + dy];
    }
  }
  return best;
}

/** Can ground at least `floor` high be walked from cell `a` to cell `b`? (Flood fill, eight ways.) */
function floodReaches(g, [ax, ay], [bx, by], floor) {
  const { nx, ny } = g;
  const goal = by * nx + bx;
  const seen = new Uint8Array(nx * ny);
  const queue = new Int32Array(nx * ny);
  let head = 0, tail = 0;
  queue[tail++] = ay * nx + ax;
  seen[ay * nx + ax] = 1;
  while (head < tail) {
    const k = queue[head++];
    if (k === goal) return true;
    const ix = k % nx, iy = (k - ix) / nx;
    for (const [dx, dy] of EIGHT) {
      const jx = ix + dx, jy = iy + dy, j = jy * nx + jx;
      if (jx < 0 || jy < 0 || jx >= nx || jy >= ny || seen[j]) continue;
      seen[j] = 1;
      if (g.at(jx, jy) >= floor) queue[tail++] = j;
    }
  }
  return false;
}
const EIGHT = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/**
 * Does the summit `t` own the point `f`? It does when `f` is lower, and
 * ground no more than `dip` metres below `f` joins the two: the terrain model
 * is flooded from the summit's top over ground at least that high, in a
 * window around both, until the flood reaches `f` (owned) or runs out (a top
 * of its own). The zoom is the one the view reads at the summit's distance.
 */
export async function owns(store, t, f, { dip = DIP_M, z = zoomForDistance(t.dist) } = {}) {
  const g = await terrainWindow(store, t, f, z);
  // The summit's own top: the highest ground within 60 m of its point.
  const top = highestNear(g, g.cellOf(...g.summit), Math.max(1, Math.round(60 / g.cell)));
  const goal = g.cellOf(...g.point);
  const fEle = g.at(...goal);
  const tEle = Math.max(g.at(...top), t.eleGeom ?? -Infinity);
  if (!Number.isFinite(fEle) || !(tEle > fEle)) return false;
  const floor = fEle - dip;
  return g.at(...top) >= floor && floodReaches(g, top, goal, floor);
}

/**
 * The nearest top of the contour lines that the hidden summit `t` owns, or
 * null. `seen`: summits drawn already, whose tops are taken; `test`: called
 * before each ownership test, to count them and let the view breathe.
 */
async function ownedTopNear(store, h, t, seen, test) {
  const looked = [];
  let tried = 0;
  for (const f of contourNear(h, t)) {
    if (tried >= TRIES) break;
    if (looked.some(q => haversine(q.lat, q.lon, f.lat, f.lon) < THIN_M)) continue;
    looked.push(f);
    if (f.ele >= t.eleGeom) continue;                 // not below the summit: not its false peak
    if (seen.some(s => haversine(s.lat, s.lon, f.lat, f.lon) < SEEN_NEAR_M)) continue;
    tried++;
    await test();
    if (await owns(store, t, f)) return f;
  }
  return null;
}

/**
 * Labels for the named summits that are out of sight behind a top of their
 * own mountain. `hidden`: summits found out of sight (annotatePeaks'
 * entries: lat, lon, az, dist, eleGeom); `seen`: the summits in sight.
 * Resolves to new entries to draw: each hidden summit as it is, but placed on
 * the top in front of it (az, angle, onSkyline) and with
 * `behind` = { m, lat, lon, ele } — how far behind that top the summit is.
 */
export async function falsePeaks(store, h, hidden, seen = [], { maxTests = MAX_TESTS, breathMs = 12 } = {}) {
  const found = [];
  let tests = 0;
  let since = now();
  const test = async () => {
    tests++;
    if (now() - since > breathMs) {                   // let the view keep drawing
      await new Promise(r => setTimeout(r, 0));
      since = now();
    }
  };
  for (const t of hidden.filter(q => q.name).sort((a, b) => a.dist - b.dist)) {
    if (tests >= maxTests) break;
    const f = await ownedTopNear(store, h, t, seen, test);
    if (f) found.push({ t, f });
  }
  found.sort((a, b) => a.f.gap - b.f.gap);
  const out = [];
  for (const { t, f } of found) {
    if (out.some(o => haversine(o.behind.lat, o.behind.lon, f.lat, f.lon) < SHARED_M)) continue;
    out.push({
      ...t,
      az: f.az,
      angle: f.angle,
      sightAz: t.az,          // the summit's own bearing, for its line of sight
      visible: true,
      onSkyline: f.sky,
      behind: { m: Math.round(f.gap), lat: f.lat, lon: f.lon, ele: Math.round(f.ele) },
    });
  }
  return out;
}
