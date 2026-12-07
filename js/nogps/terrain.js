// ---------------------------------------------------------------------------
// The terrain around the estimate, read once per fix, and the skyline from
// any point near it.
//
// A fix tries a few hundred possible positions. Marching rays through the
// elevation tiles for each would take a phone half a minute, so instead the
// tiles are read once, along rays from the current estimate (the "cloud"),
// and each candidate's skyline is the upper edge of those same points seen
// from the candidate: for every direction, the highest elevation angle any
// point reaches. That is exact for what the cloud holds and takes a few
// milliseconds per candidate.
//
// The cloud lives on its own small flat sheet: x east, y north, metres from
// its centre, laid out by true bearing and distance — so bearings from the
// centre are exact and, for candidates a few km away, off by a few
// thousandths of a degree at most.
// ---------------------------------------------------------------------------

import { EFFECTIVE_EARTH_RADIUS, zoomForDistance } from '../config.js';
import { bearing, destPoint, haversine } from '../geo.js';
import { planTiles } from '../horizon.js';
import { NOGPS } from './config.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/**
 * atan2, to about 0.0006° — three times quicker than Math.atan2, which
 * matters at a few hundred thousand points per candidate.
 */
export function fastAtan2(y, x) {
  const ax = Math.abs(x), ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  const swap = ay > ax;
  const z = swap ? ax / ay : ay / ax;
  const z2 = z * z;
  let a = z * (0.9998660 + z2 * (-0.3302995 + z2 * (0.1801410 + z2 * (-0.0851330 + z2 * 0.0208351))));
  if (swap) a = Math.PI / 2 - a;
  if (x < 0) a = Math.PI - a;
  return y < 0 ? -a : a;
}

/** Distance between samples along a ray: dense close by, coarser far out. */
export const cloudStep = (d) => Math.min(240, Math.max(20, d * 0.016));

/**
 * Read the terrain within `radius` of (lat, lon).
 * Resolves to { lat, lon, radius, azStep, x, y, z, r (Float32Array: east,
 * north, height, distance from the centre), rayStart (Int32Array, n + 1),
 * n } — points grouped by ray, nearest first.
 */
export async function buildCloud(store, lat, lon, {
  radius = NOGPS.cloudRadiusM, azStep = NOGPS.cloudAzStepDeg, signal = null,
  breathe = () => new Promise((res) => setTimeout(res, 0)),
} = {}) {
  const now = () => (globalThis.performance?.now?.() ?? Date.now());
  let last = now();
  if (typeof store.prefetch === 'function') {
    await store.prefetch(planTiles(lat, lon, radius), null, signal);
  }
  const n = Math.round(360 / azStep);
  const dists = [];
  for (let d = 20; d <= radius; d += cloudStep(d)) dists.push(d);
  const per = dists.length;
  const x = new Float32Array(n * per), y = new Float32Array(n * per), z = new Float32Array(n * per);
  const r = new Float32Array(n * per);
  const rayStart = new Int32Array(n + 1);
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('cancelled', 'AbortError');
    if (breathe && now() - last > 14) { await breathe(); last = now(); }
    rayStart[i] = k;
    const az = i * azStep;
    const sx = Math.sin(az * DEG), sy = Math.cos(az * DEG);
    for (const d of dists) {
      const p = destPoint(lat, lon, d, az);
      const zoom = zoomForDistance(d);
      let h = store.trySample(p.lat, p.lon, zoom);
      if (h === undefined) {
        await store.ensure(p.lat, p.lon, zoom);
        h = store.trySample(p.lat, p.lon, zoom) ?? 0;
      }
      x[k] = d * sx; y[k] = d * sy; z[k] = h; r[k] = d;
      k++;
    }
  }
  rayStart[n] = k;
  return { lat, lon, radius, azStep, n, x, y, z, r, rayStart };
}

/**
 * A lighter copy for the first, coarse look over the whole search area:
 * every `rayEvery`-th ray and every `pointEvery`-th point along it.
 */
export function thinCloud(cloud, rayEvery = 3, pointEvery = 2) {
  const n = Math.floor(cloud.n / rayEvery);
  const idx = [];
  const rayStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    rayStart[i] = idx.length;
    const src = i * rayEvery;
    for (let k = cloud.rayStart[src]; k < cloud.rayStart[src + 1]; k += pointEvery) idx.push(k);
  }
  rayStart[n] = idx.length;
  const pick = (a) => Float32Array.from(idx, (k) => a[k]);
  return { ...cloud, n, azStep: cloud.azStep * rayEvery, x: pick(cloud.x), y: pick(cloud.y), z: pick(cloud.z), r: pick(cloud.r), rayStart };
}

/** A place, as metres on the cloud's sheet. */
export function cloudXY(cloud, lat, lon) {
  const d = haversine(cloud.lat, cloud.lon, lat, lon);
  const b = bearing(cloud.lat, cloud.lon, lat, lon) * DEG;
  return { x: d * Math.sin(b), y: d * Math.cos(b) };
}

/** A point on the cloud's sheet, as a place. */
export function cloudLatLon(cloud, x, y) {
  const d = Math.hypot(x, y);
  if (d < 1e-6) return { lat: cloud.lat, lon: cloud.lon };
  return destPoint(cloud.lat, cloud.lon, d, Math.atan2(x, y) * RAD);
}

/** The ground under a point of the sheet, from the cloud's own samples (nearest ray, nearest step). */
export function groundAt(cloud, px, py) {
  const d = Math.hypot(px, py);
  if (d < 10) return Math.max(0, cloud.z[0]);
  const az = ((Math.atan2(px, py) * RAD) + 360) % 360;
  const i = Math.round(az / cloud.azStep) % cloud.n;
  const a = cloud.rayStart[i], b = cloud.rayStart[i + 1];
  let best = a, bestErr = Infinity;
  for (let k = a; k < b; k++) {
    const e = Math.abs(Math.hypot(cloud.x[k], cloud.y[k]) - d);
    if (e < bestErr) { bestErr = e; best = k; }
    else if (e > bestErr) break;
  }
  return Math.max(0, cloud.z[best]);
}

/**
 * The skyline seen from (px, py) on the cloud's sheet with the eye at hObs
 * metres, in `nBins` steps of `binDeg` starting at azimuth az0: the highest
 * apparent elevation angle (degrees, curvature and refraction included) in
 * each step, NaN where the cloud has nothing.
 *
 * The points stand for a surface, not for themselves. Seen from a candidate
 * away from the centre, the rays no longer fan out from the eye: looking
 * along them, a whole ray lands in one narrow sliver of directions and the
 * next ray a quarter of a degree over, with nothing between; looking across
 * them, successive points of one ray land degrees apart. So each point is
 * spread over the width of the strip between its ray and the next, and each
 * pair of successive points on a ray is joined by a straight line — the
 * terrain between them — before taking the highest value in each step.
 *
 * Only rays that can reach the window are read: from a candidate `o` metres
 * off the centre, a point at distance d along a ray of bearing a is seen
 * within asin(o / (d − o)) of a, so far points of rays well outside the
 * window are skipped without being looked at.
 */
export function skylineFrom(cloud, px, py, hObs, az0, nBins, binDeg, out = new Float32Array(nBins)) {
  out.fill(-Infinity);
  const { x, y, z, r, rayStart, n, azStep } = cloud;
  const off = Math.hypot(px, py);
  const span = nBins * binDeg;
  const mid = az0 + span / 2;
  const R2 = 2 * EFFECTIVE_EARTH_RADIUS;
  const halfRay = 0.5 * azStep * DEG;          // half the angle between neighbouring rays, radians
  const toStep = RAD / binDeg;
  const half = span / 2;
  for (let i = 0; i < n; i++) {
    const a = i * azStep;
    // How far (degrees) this ray's bearing lies outside the window.
    const dev = Math.abs(((a - mid + 540) % 360) - 180) - span / 2;
    let dMax = Infinity;
    if (dev > 0) {
      if (off < 1) continue;
      dMax = dev >= 90 ? off * 1.05 + 50 : off / Math.sin(dev * DEG) + off + 50;
    }
    let pu = NaN, pe = 0;
    for (let k = rayStart[i], end = rayStart[i + 1]; k < end; k++) {
      if (r[k] > dMax) break;
      const dx = x[k] - px, dy = y[k] - py;
      const d2 = dx * dx + dy * dy;
      if (d2 < 400) { pu = NaN; continue; }       // the patch underfoot
      const d = Math.sqrt(d2);
      const el = fastAtan2(z[k] - hObs - d2 / R2, d) * RAD;
      // Position in steps across the window (may lie outside it).
      let rel = fastAtan2(dx, dy) * RAD - mid;
      if (rel > 180) rel -= 360; else if (rel < -180) rel += 360;
      if (rel > 180) rel -= 360; else if (rel < -180) rel += 360;
      const u = (rel + half) / binDeg;
      // The strip between this ray and the next, as seen from here.
      const hw = (r[k] * halfRay / d) * toStep;
      let b0 = Math.floor(u - hw), b1 = Math.floor(u + hw);
      if (b1 >= 0 && b0 < nBins) {
        if (b0 < 0) b0 = 0;
        if (b1 >= nBins) b1 = nBins - 1;
        for (let b = b0; b <= b1; b++) if (el > out[b]) out[b] = el;
      }
      // The terrain between this point and the previous one on the ray.
      if (pu === pu) {                             // not NaN
        const du = u - pu;
        if ((du > 1 || du < -1) && du < nBins && du > -nBins) {
          let lo = Math.ceil((du > 0 ? pu : u) - 0.5), hi = Math.floor((du > 0 ? u : pu) - 0.5);
          if (lo < 0) lo = 0;
          if (hi > nBins - 1) hi = nBins - 1;
          for (let b = lo; b <= hi; b++) {
            const v = pe + (el - pe) * ((b + 0.5 - pu) / du);
            if (v > out[b]) out[b] = v;
          }
        }
      }
      pu = u; pe = el;
    }
  }
  for (let b = 0; b < nBins; b++) if (out[b] === -Infinity) out[b] = NaN;
  return fillGaps(out, 3);
}

/** Bridge runs of up to `maxGap` empty steps by straight lines; longer holes stay empty. */
export function fillGaps(a, maxGap = 3) {
  let last = -1;
  for (let i = 0; i < a.length; i++) {
    if (Number.isNaN(a[i])) continue;
    if (last >= 0 && i - last > 1 && i - last - 1 <= maxGap) {
      for (let j = last + 1; j < i; j++) a[j] = a[last] + (a[i] - a[last]) * (j - last) / (i - last);
    }
    last = i;
  }
  return a;
}
