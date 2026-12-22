// ---------------------------------------------------------------------------
// Horizon engine — what is visible from one point on the Earth.
//
// From the observer we cast one ray per AZ_STEP_DEG of azimuth and walk it
// outward, sampling the DEM. A sample is VISIBLE only if its apparent
// elevation angle exceeds the running maximum of everything nearer along the
// same ray: that is the definition of "not hidden behind closer terrain",
// with Earth curvature and atmospheric refraction folded in.
//
// One march yields three products, all occlusion-correct by construction:
//
//   skyline   the outermost visible edge (the final running maximum)
//   crests    points where visibility flips from visible to hidden — i.e. the
//             top edge of a landform that something behind it disappears over.
//             Linked across azimuths these become the contour of each mountain
//             standing in front of you, and nothing else.
//   profiles  the full upper envelope of visible terrain per ray, simplified.
//             Because only visible samples are kept, projecting a profile
//             draws exactly the terrain surface you can see — which is what
//             makes the 3D view below both correct and cheap (no DEM sampling
//             at render time).
//
// Terrain that is hidden is never recorded, so it can never be drawn.
// ---------------------------------------------------------------------------

import { AZ_STEP_DEG, EFFECTIVE_EARTH_RADIUS, EYE_HEIGHT_M, ZOOM_BANDS, zoomForDistance } from './config.js';
import { DEG, clamp, destPoint, lonLatToGlobalPx, RAD, wrap360 } from './geo.js';

// Profile decimation: keep a visible sample when it changes the silhouette
// enough to matter on screen, or steps meaningfully further away.
const PROF_MIN_ANG = 0.10;   // degrees
const PROF_MIN_RATIO = 1.22; // distance ratio
const PROF_MAX = 32;         // hard cap per ray

// Crest linking tolerances (how much a ridge may wander between rays).
const LINK_ANG = 1.3;        // degrees of elevation
const LINK_RATIO = 0.34;     // |ln(d2/d1)|
const RIDGE_MIN_PTS = 7;
const RIDGE_MAX = 24;
// A crest only counts when the next visible ground is meaningfully further
// away. Without this, a smooth slope produces dozens of near-identical lines.
const CREST_DEPTH_RATIO = 1.3;

/**
 * Every tile the ray-march will touch, so they can be fetched in parallel
 * before it starts.
 *
 * zoomForDistance() uses a coarser zoom further out, so each zoom level
 * covers an annulus around the observer. For each one we take the bounding
 * box of the outer radius in tile coordinates and keep the tiles whose
 * rectangle actually intersects that annulus — exact, with no gaps and no
 * downloads of terrain we will never sample.
 */
export function planTiles(lat, lon, maxDist, bands = ZOOM_BANDS) {
  const edges = [0, ...bands.map(b => b.to).filter(t => t < maxDist), maxDist]
    .filter((d, i, a) => i === 0 || d > a[i - 1]);
  const out = [];
  const seen = new Set();

  for (let k = 0; k < edges.length - 1; k++) {
    // Widen each annulus slightly so the zoom-change boundaries, where the
    // march switches level mid-step, are covered by both neighbours.
    const pad = 500 + edges[k + 1] * 0.02;
    const r0 = Math.max(0, edges[k] - pad);
    const r1 = Math.min(edges[k + 1] + pad, maxDist + pad);
    if (r1 <= r0) continue;
    const z = zoomForDistance((edges[k] + edges[k + 1]) / 2, bands);
    const span = Math.pow(2, z);

    // Mercator metres-per-pixel varies with latitude: it shrinks toward the
    // poles, so a radius measured at the observer spans MORE pixels to the
    // north than to the south. Use the smallest mpp in range for the outer
    // edge and the largest for the inner one, so the annulus is never
    // clipped on either side.
    const dLat = r1 / 111320 + 0.5;
    const mppAt = (la) => 156543.03392 * Math.cos(clamp(la, -85, 85) * DEG) / span;
    const mppMin = mppAt(Math.min(85, Math.abs(lat) + dLat));
    const mppMax = mppAt(Math.max(0, Math.abs(lat) - dLat));

    const { px, py } = lonLatToGlobalPx(lon, lat, z);
    const rpx = r1 / mppMin + 1;

    for (let tx = Math.floor((px - rpx) / 256); tx <= Math.floor((px + rpx) / 256); tx++) {
      for (let ty = Math.floor((py - rpx) / 256); ty <= Math.floor((py + rpx) / 256); ty++) {
        if (ty < 0 || ty >= span) continue;              // above/below the map
        const x0 = tx * 256, y0 = ty * 256;
        const dx = Math.max(x0 - px, 0, px - (x0 + 256));
        const dy = Math.max(y0 - py, 0, py - (y0 + 256));
        const nearPx = Math.hypot(dx, dy);
        const farPx = Math.hypot(Math.max(Math.abs(px - x0), Math.abs(px - x0 - 256)),
                                 Math.max(Math.abs(py - y0), Math.abs(py - y0 - 256)));
        if (nearPx * mppMin > r1 || farPx * mppMax < r0) continue;
        const wx = ((tx % span) + span) % span;          // wrap at the date line
        const key = `${z}/${wx}/${ty}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ z, x: wx, y: ty });
      }
    }
  }
  return out;
}

/** Apparent elevation angle (deg) of a point `h` metres a.s.l. at distance `d`. */
export function apparentAngle(h, obsElev, d) {
  const drop = (d * d) / (2 * EFFECTIVE_EARTH_RADIUS); // curvature − refraction
  return Math.atan2(h - obsElev - drop, d) * RAD;
}

// The march's distance schedule: 10 m steps (the terrain model's own grid,
// close by), growing 1.4% a step from 700 m, then 260 m steps beyond 19 km.
// Exported so the photo-like view (photoview.js) can turn a distance back
// into a step index in closed form.
export const RAY = { start: 40, minStep: 10, growth: 0.014, maxStep: 260 };

function stepAt(d) {
  // Growing step: dense nearby where detail matters, capped far out so thin
  // ridges at DEM resolution aren't stepped over.
  return Math.min(RAY.maxStep, Math.max(RAY.minStep, d * RAY.growth));
}

/** The distances every ray is sampled at, out to maxDist. */
export function raySchedule(maxDist) {
  const ds = [];
  for (let d = RAY.start; d <= maxDist; d += stepAt(d)) ds.push(d);
  return new Float32Array(ds);
}

/**
 * Compute everything visible from (lat, lon).
 *
 * opts: { eyeHeight, onProgress, signal, fast, azStep, bands }
 *   eyeHeight — metres above the ground at that point (fly up by raising it)
 *   fast      — skip event-loop yields; for a quick preview while moving
 *   azStep    — degrees between rays (coarser = cheaper)
 *   bands     — zoom per distance (see ZOOM_BANDS / COARSE_BANDS in config.js)
 */
export async function computeHorizon(store, lat, lon, maxDist, opts = {}) {
  const { eyeHeight = EYE_HEIGHT_M, onProgress, signal, fast = false,
          azStep = AZ_STEP_DEG, bands = ZOOM_BANDS } = opts;

  // The ground underfoot, read at the same zoom the march starts with.
  const z0 = zoomForDistance(0, bands);
  let obsGround = store.trySample(lat, lon, z0);
  if (obsGround === undefined) {
    await store.ensure(lat, lon, z0);
    obsGround = store.trySample(lat, lon, z0) ?? 0;
  }
  const obsElev = obsGround + eyeHeight;
  const n = Math.round(360 / azStep);
  // Every ray is walked at the same distances; the height found at each
  // step is kept (rayH), so a view drawn from them (photoview.js) shows the
  // very terrain the contour was worked out from.
  const rayD = raySchedule(maxDist);
  const nd = rayD.length;
  const rayH = new Float32Array(n * nd);

  const skyline = new Float32Array(n).fill(-90);
  const skyDist = new Float32Array(n);
  const skyElev = new Float32Array(n);

  // Visible profiles, packed flat with per-ray offsets.
  const profStart = new Int32Array(n + 1);
  const pAng = [], pDist = [];
  const rAng = [], rDist = [];          // scratch for the ray being walked
  const crestsPerRay = new Array(n);

  const CHUNK = fast ? n : 12;   // rays per event-loop breath

  for (let i0 = 0; i0 < n; i0 += CHUNK) {
    const iEnd = Math.min(n, i0 + CHUNK);

    for (let i = i0; i < iEnd; i++) {
      const az = i * azStep;
      profStart[i] = pAng.length;

      let maxAng = -91, maxD = 0, maxH = obsGround;
      let keptAng = -999, keptD = 0;
      rAng.length = 0; rDist.length = 0;
      let minAng = PROF_MIN_ANG, minRatio = PROF_MIN_RATIO;
      let visible = false, lastAng = -91, lastD = 0;
      const crests = [];        // triples: angle, distance, distance-behind
      let pending = -1;

      for (let j = 0; j < nd; j++) {
        const d = rayD[j];
        const p = destPoint(lat, lon, d, az);
        const z = zoomForDistance(d, bands);
        let h = store.trySample(p.lat, p.lon, z);
        if (h === undefined) {
          await store.ensure(p.lat, p.lon, z);
          h = store.trySample(p.lat, p.lon, z) ?? 0;
        }
        rayH[i * nd + j] = h;
        const ang = apparentAngle(h, obsElev, d);

        if (ang > maxAng) {
          // Visible: nothing nearer along this ray rises this high.
          // Resuming visibility tells the previous crest how far behind it
          // the next visible ground lies — that depth step is what makes an
          // edge read as a ridge rather than a wrinkle on a slope.
          if (pending >= 0) { crests[pending + 2] = d; pending = -1; }
          maxAng = ang; maxD = d; maxH = h;
          if (ang - keptAng > minAng || d > keptD * minRatio) {
            rAng.push(ang); rDist.push(d);
            keptAng = ang; keptD = d;
            // At the cap, thin by half and coarsen the thresholds rather
            // than stopping. Truncating here would leave the steep close
            // walls — exactly the ones with the most angular detail —
            // described by nothing above their lower slopes.
            if (rAng.length >= PROF_MAX) {
              let w = 1;
              for (let k = 2; k < rAng.length; k += 2) { rAng[w] = rAng[k]; rDist[w] = rDist[k]; w++; }
              rAng.length = w; rDist.length = w;
              minAng *= 2; minRatio = 1 + (minRatio - 1) * 2;
              keptAng = rAng[w - 1]; keptD = rDist[w - 1];
            }
          }
          lastAng = ang; lastD = d;
          visible = true;
        } else if (visible) {
          // Just passed behind nearer terrain: the last visible sample was
          // the top edge of whatever is in front — a crest.
          crests.push(lastAng, lastD, Infinity);
          pending = crests.length - 3;
          visible = false;
        }
      }

      // The summit of the ray always belongs to the profile.
      if (rDist[rDist.length - 1] !== maxD) { rAng.push(maxAng); rDist.push(maxD); }
      for (let k = 0; k < rAng.length; k++) { pAng.push(rAng[k]); pDist.push(rDist[k]); }
      profStart[i + 1] = pAng.length;

      skyline[i] = maxAng;
      skyDist[i] = maxD;
      skyElev[i] = maxH;
      crestsPerRay[i] = crests;
    }

    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    onProgress?.(iEnd / n);
    if (!fast) await new Promise(r => setTimeout(r, 0));
  }

  const horizon = {
    n, azStep, skyline, skyDist, skyElev,
    profAng: new Float32Array(pAng), profDist: new Float32Array(pDist), profStart,
    rayD, rayH, nd,
    obsElev, obsGround, eyeHeight, lat, lon, maxDist,
  };
  horizon.ridges = linkCrests(crestsPerRay, skyline, n, azStep);
  return horizon;
}

/**
 * Join crests across neighbouring azimuths into continuous contours.
 *
 * A crest on one ray and a crest on the next belong to the same mountain if
 * they sit at a similar elevation angle and a similar distance. Walking the
 * azimuths once and greedily matching gives one polyline per visible
 * landform edge — the outline of the peak in front of you, then the outline
 * of whatever shows above it, and so on.
 */
function linkCrests(crestsPerRay, skyline, n, azStep) {
  const open = [];
  const done = [];

  const closeOut = (o) => { if (o.pts.length >= RIDGE_MIN_PTS) done.push(o); };

  for (let i = 0; i < n; i++) {
    const az = i * azStep;
    const flat = crestsPerRay[i] ?? [];
    for (const o of open) o.touched = false;

    for (let k = 0; k < flat.length; k += 3) {
      const ang = flat[k], dist = flat[k + 1], behind = flat[k + 2];
      // The outermost crest IS the skyline, already drawn as such.
      if (ang >= skyline[i] - 0.08) continue;
      if (dist <= 0) continue;
      if (!(behind > dist * CREST_DEPTH_RATIO)) continue;   // a wrinkle, not a ridge

      let best = null, bestCost = Infinity;
      for (const o of open) {
        if (o.touched) continue;
        const dAng = Math.abs(ang - o.lastAng);
        const dRel = Math.abs(Math.log(dist / o.lastDist));
        if (dAng > LINK_ANG || dRel > LINK_RATIO) continue;
        const cost = dAng / LINK_ANG + dRel / LINK_RATIO;
        if (cost < bestCost) { bestCost = cost; best = o; }
      }

      const depth = Math.log(Math.min(behind, dist * 40) / dist);
      if (best) {
        best.pts.push({ az, angle: ang, dist });
        best.depth += depth;
        best.lastAng = ang; best.lastDist = dist; best.touched = true;
      } else {
        open.push({ pts: [{ az, angle: ang, dist }], depth, lastAng: ang, lastDist: dist, touched: true });
      }
    }

    for (let j = open.length - 1; j >= 0; j--) {
      if (!open[j].touched) { closeOut(open[j]); open.splice(j, 1); }
    }
  }
  for (const o of open) closeOut(o);

  // Rank by how much landscape each edge actually hides, not just length:
  // a short but deeply overlapping ridge matters more than a long wrinkle.
  for (const r of done) r.score = r.pts.length * (1 + r.depth / r.pts.length);
  done.sort((a, b) => b.score - a.score);
  const kept = done.slice(0, RIDGE_MAX);
  for (const r of kept) {
    r.meanDist = r.pts.reduce((s, p) => s + p.dist, 0) / r.pts.length;
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Sampling the result
// ---------------------------------------------------------------------------

const idx = (n, k) => ((k % n) + n) % n;

/**
 * Catmull-Rom interpolation clamped to the bracketing samples.
 *
 * Plain cubic interpolation overshoots near sharp summits and invents peaks
 * that aren't in the terrain; clamping keeps the curve inside the two central
 * samples, so the contour is smooth but never taller than the DEM says.
 */
function interpAngle(arr, n, a) {
  const i = Math.floor(a), t = a - i;
  const p0 = arr[idx(n, i - 1)], p1 = arr[idx(n, i)];
  const p2 = arr[idx(n, i + 1)], p3 = arr[idx(n, i + 2)];
  const v = 0.5 * ((2 * p1) + (p2 - p0) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
    (p3 - p0 + 3 * (p1 - p2)) * t * t * t);
  return Math.min(Math.max(p1, p2), Math.max(Math.min(p1, p2), v));
}

/** Interpolated skyline at an azimuth: angle + distance + terrain height. */
export function sampleHorizon(h, azDeg) {
  const a = wrap360(azDeg) / h.azStep;
  const i = idx(h.n, Math.round(a));
  return { angle: interpAngle(h.skyline, h.n, a), dist: h.skyDist[i], elev: h.skyElev[i] };
}

/** Skyline angle at an arbitrary azimuth. */
export const horizonAngleAt = (h, azDeg) => sampleHorizon(h, azDeg).angle;

/** Skyline metadata (angle + distance + terrain elevation) at an azimuth. */
export const horizonInfoAt = sampleHorizon;

/**
 * The skyline as it shows when haze hides everything beyond maxDist: per
 * ray, the highest apparent angle of the terrain out to that distance (from
 * the heights kept along every ray). A horizon-like object with its own
 * skyline, skyDist and skyElev, for sampleHorizon() and the drawing helpers.
 */
export function skylineWithin(h, maxDist) {
  const { n, nd, rayD, rayH, obsElev } = h;
  let jMax = nd;
  for (let j = 0; j < nd; j++) if (rayD[j] > maxDist) { jMax = j; break; }
  const skyline = new Float32Array(n).fill(-90), skyDist = new Float32Array(n), skyElev = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let best = -91, bd = 0, bh = obsElev;
    for (let j = 0; j < jMax; j++) {
      const a = apparentAngle(rayH[i * nd + j], obsElev, rayD[j]);
      if (a > best) { best = a; bd = rayD[j]; bh = rayH[i * nd + j]; }
    }
    skyline[i] = best; skyDist[i] = bd; skyElev[i] = bh;
  }
  return { ...h, skyline, skyDist, skyElev, maxDist: Math.min(h.maxDist ?? Infinity, maxDist), ridges: [] };
}

/** Visible profile of ray i as {ang, dist} arrays — view with profileOf(). */
export function profileOf(h, i) {
  const a = idx(h.n, i);
  return { start: h.profStart[a], end: h.profStart[a + 1] };
}

/**
 * Distance to the visible terrain at a given azimuth and elevation angle, or
 * 0 when that direction is sky. Used for depth shading and for answering
 * "what am I pointing at" below the skyline.
 */
export function depthAt(h, azDeg, elDeg) {
  const i = idx(h.n, Math.round(wrap360(azDeg) / h.azStep));
  const s = h.profStart[i], e = h.profStart[i + 1];
  if (e <= s || elDeg > h.skyline[i]) return 0;
  // Profiles are sorted by increasing angle; find the first sample at or
  // above the requested angle.
  let lo = s, hi = e - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (h.profAng[mid] < elDeg) lo = mid + 1; else hi = mid;
  }
  if (lo === s) return h.profDist[lo];

  // Between two visible samples there are two very different cases. On a
  // smooth slope the distance changes gently and interpolating is right. At
  // an occlusion step — looking just over a crest at ground far behind it —
  // the distance jumps, and everything in that angular gap is the FAR
  // surface, because the near one ended at the crest. Interpolating there
  // would invent a distance that no terrain occupies.
  const aLo = h.profAng[lo - 1], dLo = h.profDist[lo - 1];
  const aHi = h.profAng[lo], dHi = h.profDist[lo];
  if (dHi < dLo * 1.25 && aHi > aLo) {
    const t = Math.min(1, Math.max(0, (elDeg - aLo) / (aHi - aLo)));
    return dLo + (dHi - dLo) * t;
  }
  return dHi;
}

/**
 * What point of the landscape lies in a given direction — the pick behind
 * "tap the mountain to put a note on it".
 *
 * Returns the position and height of the visible ground at that azimuth and
 * elevation angle, or null when the direction is sky. The height comes back
 * out of the viewing geometry rather than a fresh DEM lookup, so it agrees
 * exactly with the surface that was drawn.
 */
export function pickPoint(h, azDeg, elDeg) {
  const dist = depthAt(h, azDeg, elDeg);
  if (!dist) return null;
  const az = wrap360(azDeg);
  const p = destPoint(h.lat, h.lon, dist, az);
  const drop = (dist * dist) / (2 * EFFECTIVE_EARTH_RADIUS);
  const elev = h.obsElev + dist * Math.tan(elDeg * DEG) + drop;
  return { lat: p.lat, lon: p.lon, elev, dist, az };
}

/**
 * Line-of-sight check to a specific summit: march toward it and see whether
 * intervening terrain rises above the summit's own apparent angle.
 */
export async function isPeakVisible(store, lat, lon, obsElev, peak) {
  const target = apparentAngle(peak.ele, obsElev, peak.dist);
  const stop = Math.max(200, peak.dist - 400); // don't collide with the peak itself

  for (let d = 60; d < stop; d += Math.min(300, Math.max(40, d * 0.022))) {
    const p = destPoint(lat, lon, d, peak.az);
    const z = zoomForDistance(d);
    let h = store.trySample(p.lat, p.lon, z);
    if (h === undefined) {
      await store.ensure(p.lat, p.lon, z);
      h = store.trySample(p.lat, p.lon, z) ?? 0;
    }
    if (apparentAngle(h, obsElev, d) > target + 0.06) return false;
  }
  return true;
}
