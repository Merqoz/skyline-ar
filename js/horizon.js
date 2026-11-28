// ---------------------------------------------------------------------------
// Horizon engine.
//
// From the observer we cast one ray per AZ_STEP_DEG of azimuth and walk it
// outward, sampling the DEM. The running maximum of the elevation *angle*
// (with Earth curvature + refraction folded in) is the visible skyline.
// Snapshots of that running maximum at a few distance thresholds give the
// intermediate ridge lines ("bands") — the contours of nearer terrain that
// stand in front of the far skyline.
// ---------------------------------------------------------------------------

import { AZ_STEP_DEG, BAND_FRACTIONS, EFFECTIVE_EARTH_RADIUS, EYE_HEIGHT_M, zoomForDistance } from './config.js';
import { DEG, clamp, destPoint, lonLatToGlobalPx, RAD, wrap360 } from './geo.js';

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
export function planTiles(lat, lon, maxDist) {
  // Radius breakpoints where zoomForDistance() changes level.
  const edges = [0, 8000, 30000, maxDist].filter((d, i, a) => i === 0 || d > a[i - 1]);
  const out = [];
  const seen = new Set();

  for (let k = 0; k < edges.length - 1; k++) {
    // Widen each annulus slightly so the zoom-change boundaries, where the
    // march switches level mid-step, are covered by both neighbours.
    const pad = 500 + edges[k + 1] * 0.02;
    const r0 = Math.max(0, edges[k] - pad);
    const r1 = Math.min(edges[k + 1] + pad, maxDist + pad);
    if (r1 <= r0) continue;
    const z = zoomForDistance((edges[k] + edges[k + 1]) / 2);
    const span = Math.pow(2, z);

    // Mercator metres-per-pixel varies with latitude: it shrinks toward the
    // poles, so a radius measured at the observer spans MORE pixels to the
    // north than to the south. Use the smallest mpp in range when converting
    // the outer edge and the largest when converting the inner edge, so the
    // annulus is never clipped on either side.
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

function stepAt(d) {
  // Growing step: dense nearby where detail matters, capped far out so thin
  // ridges at DEM resolution aren't stepped over.
  return Math.min(260, Math.max(26, d * 0.014));
}

/**
 * Compute the full 360° horizon.
 * Returns { n, azStep, skyline[], skyDist[], skyElev[], bands[][], obsElev }.
 * Angles in degrees; index i corresponds to azimuth i * azStep.
 */
export async function computeHorizon(store, lat, lon, maxDist, onProgress, signal) {
  const obsGround = await store.sample(lat, lon, 0);
  const obsElev = obsGround + EYE_HEIGHT_M;

  const n = Math.round(360 / AZ_STEP_DEG);
  const bandEdges = BAND_FRACTIONS.map(f => f * maxDist);
  const nb = bandEdges.length;

  const skyline = new Float32Array(n).fill(-90);
  const skyDist = new Float32Array(n);
  const skyElev = new Float32Array(n);
  const bands = Array.from({ length: nb }, () => new Float32Array(n).fill(-90));

  const CHUNK = 10; // rays per event-loop breath — keeps the UI alive

  for (let i0 = 0; i0 < n; i0 += CHUNK) {
    const iEnd = Math.min(n, i0 + CHUNK);

    for (let i = i0; i < iEnd; i++) {
      const az = i * AZ_STEP_DEG;
      let maxAng = -90, maxD = 0, maxH = obsGround;
      let band = 0;

      for (let d = 40; d <= maxDist; d += stepAt(d)) {
        while (band < nb - 1 && d > bandEdges[band]) {
          bands[band][i] = maxAng;
          band++;
        }

        const p = destPoint(lat, lon, d, az);
        const z = zoomForDistance(d);
        let h = store.trySample(p.lat, p.lon, z);
        if (h === undefined) {
          await store.ensure(p.lat, p.lon, z);
          h = store.trySample(p.lat, p.lon, z) ?? 0;
        }

        const ang = apparentAngle(h, obsElev, d);
        if (ang > maxAng) { maxAng = ang; maxD = d; maxH = h; }
      }

      for (; band < nb; band++) bands[band][i] = maxAng;
      skyline[i] = maxAng;
      skyDist[i] = maxD;
      skyElev[i] = maxH;
    }

    if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    onProgress?.(iEnd / n);
    await new Promise(r => setTimeout(r, 0)); // yield to render/net threads
  }

  return { n, azStep: AZ_STEP_DEG, skyline, skyDist, skyElev, bands, bandEdges, obsElev, lat, lon, maxDist };
}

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

/** Interpolated skyline at an arbitrary azimuth: angle + distance + terrain height. */
export function sampleHorizon(h, azDeg) {
  const a = wrap360(azDeg) / h.azStep;
  const i = idx(h.n, Math.round(a));
  return { angle: interpAngle(h.skyline, h.n, a), dist: h.skyDist[i], elev: h.skyElev[i] };
}

/** Interpolated angle of ridge band b at an azimuth. */
export function sampleBand(h, b, azDeg) {
  return interpAngle(h.bands[b], h.n, wrap360(azDeg) / h.azStep);
}

/** Skyline angle at an arbitrary azimuth. */
export const horizonAngleAt = (h, azDeg) => sampleHorizon(h, azDeg).angle;

/** Skyline metadata (angle + distance + terrain elevation) at an azimuth. */
export const horizonInfoAt = sampleHorizon;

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
