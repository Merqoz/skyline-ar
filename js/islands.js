// ---------------------------------------------------------------------------
// Islands, from the terrain itself.
//
// An island's name is a point — where Kartverket's register or the open map
// writes it — and from the shore that point is often out of sight, behind
// the island's own mountain or another island, while the rest of the island
// stands in plain view. So each island is also found as land: in the heights
// the horizon engine read along every ray (horizon.js keeps them as rayH),
// ground above the sea that hangs together is one land mass. A mass wholly
// within the view's reach is an island, and the island names on it say
// which. Then, for each, how much of it is in sight and where — so its name
// can stand on the part you see, and the crosshair on any of its slopes can
// say whose they are.
//
// The grid is polar: rays 0.3° apart, steps of 26–260 m along them. Two
// islands closer than a step at their distance (a narrow sound, far out)
// run together; where one mass carries the names of two islands, each name
// takes the ground nearest its point. The mainland, and the land you stand
// on unless it is an island in reach, is never named: from the grid alone a
// long sound and the open sea look the same beyond the view's edge.
// ---------------------------------------------------------------------------

import { EFFECTIVE_EARTH_RADIUS } from './config.js';
import { DEG, bearing, haversine, wrap360 } from './geo.js';

/** Ground above this many metres is land; the terrain model's sea is 0 or below. */
export const SEA_M = 0.5;
/** The main islands: their own land in reach is at least this (km²). */
export const MAIN_ISLAND_KM2 = 2;
/**
 * A mass running out of reach is named only when it is no bigger than this
 * in reach (km²) and leaves reach along no more of the edge than this
 * (degrees): bigger, or wider, it is the mainland.
 */
const OPEN_MAX_KM2 = 2500, OPEN_MAX_EDGE_DEG = 90;
/** Seen: on at least this many rays, or this many visible samples. */
const SEEN_RAYS = 2, SEEN_CELLS = 4;
/** How far from a name point its land is looked for (the point at sea, or on a skerry finer than the grid). */
const SNAP_M = 250;

// What a name says the island is, best first: an island in the sea, a group
// of them, an islet. Islands in lakes are not found this way (a lake is land
// to the sea's eye) and are left out.
const CLASS = { island: 0, group: 1, islet: 2 };
const LAKE_TYPES = new Set(['øy', 'holme']);

/** The class of an island name, or -1 for one that is not found as land (a lake's). */
export function islandClass(p) {
  if (p.kind !== 'island' && p.kind !== 'islet') return -1;
  const t = p.tags?.ssrType;
  if (p.inland || LAKE_TYPES.has(t)) return -1;
  if (p.kind === 'islet') return CLASS.islet;
  return t === 'øygruppe i sjø' ? CLASS.group : CLASS.island;
}

/** The step index whose distance is nearest `d` along the ray schedule. */
function stepIndex(rayD, d) {
  let lo = 0, hi = rayD.length - 1;
  if (d <= rayD[0]) return 0;
  if (d >= rayD[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (rayD[mid] <= d) lo = mid; else hi = mid;
  }
  return d - rayD[lo] < rayD[hi] - d ? lo : hi;
}

/**
 * The land masses of a view (cached on it): each sample's mass (`label`,
 * -1 for sea), whether it can be seen (`seen`), and per mass its area in
 * reach (m²), whether it runs out of reach (`open`, along `edgeDeg` degrees
 * of the edge) and whether you stand on it (`home`).
 */
export function landMasses(h) {
  if (h.land) return h.land;
  const { n, nd, rayH, rayD, azStep, obsElev } = h;
  const N = n * nd;
  const label = new Int32Array(N).fill(-1);
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const masses = [];
  const dA = azStep * DEG;
  const cellArea = new Float32Array(nd);
  for (let j = 0; j < nd; j++) {
    const lo = j > 0 ? (rayD[j] + rayD[j - 1]) / 2 : 0;
    const hi = j < nd - 1 ? (rayD[j] + rayD[j + 1]) / 2 : rayD[j];
    cellArea[j] = rayD[j] * dA * (hi - lo);
  }
  const last = (n - 1) * nd;
  for (let k0 = 0; k0 < N; k0++) {
    if (label[k0] >= 0 || !(rayH[k0] > SEA_M)) continue;
    const id = masses.length;
    let area = 0, cells = 0, edge = 0, home = false, top = 0;
    stack[top++] = k0;
    label[k0] = id;
    while (top) {
      const k = stack[--top];
      const i = (k / nd) | 0, j = k - i * nd;
      cells++;
      area += cellArea[j];
      if (j === nd - 1) edge++;
      if (j === 0) home = true;
      // along the ray both ways, and the same step on the rays either side (round past north)
      let q = k - 1;
      if (j > 0 && label[q] < 0 && rayH[q] > SEA_M) { label[q] = id; stack[top++] = q; }
      q = k + 1;
      if (j < nd - 1 && label[q] < 0 && rayH[q] > SEA_M) { label[q] = id; stack[top++] = q; }
      q = i < n - 1 ? k + nd : j;
      if (label[q] < 0 && rayH[q] > SEA_M) { label[q] = id; stack[top++] = q; }
      q = i > 0 ? k - nd : last + j;
      if (label[q] < 0 && rayH[q] > SEA_M) { label[q] = id; stack[top++] = q; }
    }
    masses.push({ id, area, cells, open: edge > 0, edgeDeg: edge * azStep, home });
  }
  // What can be seen: the same rule as the skyline — a sample is in sight
  // when nothing nearer along its ray rises as high.
  for (let i = 0; i < n; i++) {
    let max = -Infinity;
    for (let j = 0; j < nd; j++) {
      const k = i * nd + j, d = rayD[j];
      const t = (rayH[k] - obsElev - (d * d) / (2 * EFFECTIVE_EARTH_RADIUS)) / d;
      if (t > max) {
        max = t;
        if (label[k] >= 0) seen[k] = 1;
      }
    }
  }
  h.land = { label, seen, masses };
  return h.land;
}

/**
 * The islands of a view: `places` are the island and islet names in reach
 * (placenames.js shape, with az and dist from you). Returns
 *   at(az, dist)   the island name whose land that ground is, or null
 *   info(id)       per name: { area (m² of its own land), main, seen } —
 *                  seen: { rays, cells, az, angle, dist } where its name can
 *                  stand on the part in sight, or null
 */
export function islandsOf(h, places) {
  const land = landMasses(h);
  const { label, seen, masses } = land;
  const { n, nd, rayD, azStep } = h;
  const xy = (az, d) => [d * Math.sin(az * DEG), d * Math.cos(az * DEG)];

  // Each name on its land: the sample under its point, or the nearest land
  // within SNAP_M when the point is at sea or on a skerry finer than the grid.
  const names = [];
  for (const p of places) {
    const cls = islandClass(p);
    if (cls < 0 || !(p.dist > 0)) continue;
    const i0 = Math.round(wrap360(p.az) / azStep) % n, j0 = stepIndex(rayD, p.dist);
    let best = -1, bestD = Infinity;
    const [px, py] = xy(p.az, p.dist);
    for (let di = -3; di <= 3; di++) {
      const i = (i0 + di + n) % n;
      const sx = Math.sin(i * azStep * DEG), cy = Math.cos(i * azStep * DEG);
      for (let dj = -6; dj <= 6; dj++) {
        const j = j0 + dj;
        if (j < 0 || j >= nd || label[i * nd + j] < 0) continue;
        const dd = Math.hypot(rayD[j] * sx - px, rayD[j] * cy - py);
        if (dd < bestD) { bestD = dd; best = i * nd + j; }
      }
    }
    if (best < 0 || bestD > SNAP_M) continue;
    names.push({ place: p, cls, mass: label[best], x: px, y: py });
  }

  // Which names each mass carries: only the best class there (an islet's
  // name on a big island's shore is not the island's), and none at all on
  // the mainland or the land you stand on, unless that is an island in reach.
  const byMass = new Map();
  for (const nm of names) {
    const list = byMass.get(nm.mass) ?? [];
    list.push(nm);
    byMass.set(nm.mass, list);
  }
  const owners = [];                         // every name that names land, numbered
  const ownersOf = new Int32Array(masses.length).fill(-1);     // mass → its first owner's number
  const ownerCount = new Int32Array(masses.length);           // …and how many it has
  for (const [id, list] of byMass) {
    const m = masses[id];
    const cls = Math.min(...list.map(x => x.cls));
    const top = list.filter(x => x.cls === cls);
    if (m.home && m.open) continue;
    if (m.open && (top.length !== 1 || cls !== CLASS.island || m.area > OPEN_MAX_KM2 * 1e6 || m.edgeDeg > OPEN_MAX_EDGE_DEG)) continue;
    ownersOf[id] = owners.length;
    ownerCount[id] = top.length;
    owners.push(...top);
  }

  // Where one mass has several names, each takes the ground nearest its point.
  const ownerAt = (id, x, y) => {
    const first = ownersOf[id];
    if (first < 0) return -1;
    const count = ownerCount[id];
    if (count === 1) return first;
    let best = first, bd = Infinity;
    for (let o = first; o < first + count; o++) {
      const dd = (owners[o].x - x) ** 2 + (owners[o].y - y) ** 2;
      if (dd < bd) { bd = dd; best = o; }
    }
    return best;
  };

  // One pass over the grid: each name's own land, and what of it is in sight
  // ray by ray (the highest and lowest angle seen, and how far).
  const area = new Float64Array(owners.length), cells = new Int32Array(owners.length);
  const rays = owners.map(() => null);
  const dA = azStep * DEG;
  const R2 = 2 * EFFECTIVE_EARTH_RADIUS;
  const band = new Float64Array(nd);
  for (let j = 0; j < nd; j++) {
    const d = rayD[j];
    band[j] = d * dA * ((j < nd - 1 ? (d + rayD[j + 1]) / 2 : d) - (j > 0 ? (d + rayD[j - 1]) / 2 : 0));
  }
  for (let i = 0; i < n; i++) {
    const az = i * azStep;
    const sx = Math.sin(az * DEG), cy = Math.cos(az * DEG);
    // Along a ray the nearest name changes seldom: on land with several
    // names it is worked out afresh every fourth step (and at each new mass).
    let lastId = -1, lastO = -1;
    for (let j = 0; j < nd; j++) {
      const k = i * nd + j, id = label[k];
      if (id < 0 || ownersOf[id] < 0) continue;
      const d = rayD[j];
      let o;
      if (ownerCount[id] === 1) o = ownersOf[id];
      else if (id === lastId && (j & 3) !== 0) o = lastO;
      else o = ownerAt(id, d * sx, d * cy);
      lastId = id; lastO = o;
      area[o] += band[j];
      if (!seen[k]) continue;
      cells[o]++;
      const ang = Math.atan2(h.rayH[k] - h.obsElev - (d * d) / R2, d) / DEG;
      const byRay = (rays[o] ??= new Map());
      const r = byRay.get(i);
      if (!r) byRay.set(i, { top: ang, bottom: ang, dist: d });
      else {
        if (ang > r.top) { r.top = ang; r.dist = d; }
        if (ang < r.bottom) r.bottom = ang;
      }
    }
  }

  const infoOf = new Map();
  owners.forEach((o, k) => {
    infoOf.set(o.place.id, {
      area: area[k],
      main: o.cls === CLASS.island && area[k] >= MAIN_ISLAND_KM2 * 1e6,
      seen: seenPart(rays[k], cells[k], n, azStep),
    });
  });

  return {
    horizon: h,
    at(az, dist) {
      const i = Math.round(wrap360(az) / azStep) % n, j = stepIndex(rayD, dist);
      const id = label[i * nd + j];
      if (id < 0) return null;
      const o = ownerAt(id, dist * Math.sin(az * DEG), dist * Math.cos(az * DEG));
      return o < 0 ? null : { place: owners[o].place, ...infoOf.get(owners[o].place.id) };
    },
    info: (id) => infoOf.get(id) ?? null,
    names: () => [...infoOf.keys()],
  };
}

/**
 * Where a name can stand on the part of its island in sight: in the middle
 * of the widest stretch of rays it is seen on (a gap of one ray is no
 * break), halfway up what is seen there. Null when too little is in sight.
 */
function seenPart(byRay, cellCount, n, azStep) {
  if (!byRay || (byRay.size < SEEN_RAYS && cellCount < SEEN_CELLS)) return null;
  const idx = [...byRay.keys()].sort((a, b) => a - b);
  // Runs of rays, joined across a one-ray gap and across north.
  const runs = [];
  let run = [idx[0]];
  for (let k = 1; k < idx.length; k++) {
    if (idx[k] - idx[k - 1] <= 2) run.push(idx[k]);
    else { runs.push(run); run = [idx[k]]; }
  }
  runs.push(run);
  if (runs.length > 1 && idx[0] + n - idx[idx.length - 1] <= 2) {
    const last = runs.pop();
    runs[0] = last.concat(runs[0]);
  }
  runs.sort((a, b) => b.length - a.length);
  const best = runs[0];
  const mid = best[Math.floor(best.length / 2)];
  const r = byRay.get(mid);
  return {
    rays: byRay.size,
    cells: cellCount,
    width: best.length * azStep,
    az: mid * azStep,
    angle: (r.top + r.bottom) / 2,
    top: r.top,
    dist: r.dist,
  };
}

/** Bearing and distance of a place from the view's spot (for names given only lat/lon). */
export function placeFrom(h, p) {
  return { ...p, az: p.az ?? bearing(h.lat, h.lon, p.lat, p.lon), dist: p.dist ?? haversine(h.lat, h.lon, p.lat, p.lon) };
}
