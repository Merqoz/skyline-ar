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
import { destPoint, RAD, wrap360 } from './geo.js';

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
export async function computeHorizon(store, lat, lon, maxDist, onProgress) {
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

    onProgress?.(iEnd / n);
    await new Promise(r => setTimeout(r, 0)); // yield to render/net threads
  }

  return { n, azStep: AZ_STEP_DEG, skyline, skyDist, skyElev, bands, bandEdges, obsElev, lat, lon, maxDist };
}

/** Skyline angle at an arbitrary azimuth (linear interpolation, wrapping). */
export function horizonAngleAt(h, azDeg) {
  const a = wrap360(azDeg) / h.azStep;
  const i0 = Math.floor(a) % h.n;
  const i1 = (i0 + 1) % h.n;
  const t = a - Math.floor(a);
  return h.skyline[i0] * (1 - t) + h.skyline[i1] * t;
}

/** Interpolated skyline metadata (distance + terrain elevation) at azimuth. */
export function horizonInfoAt(h, azDeg) {
  const a = wrap360(azDeg) / h.azStep;
  const i = Math.round(a) % h.n;
  return { angle: h.skyline[i], dist: h.skyDist[i], elev: h.skyElev[i] };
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
