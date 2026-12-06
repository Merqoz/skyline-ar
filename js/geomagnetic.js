// ---------------------------------------------------------------------------
// Magnetic declination — turning a compass heading into a true bearing.
//
// A phone's compass points at MAGNETIC north, not true north, and the two
// differ by the local declination: about 4° in Åndalsnes, 5° in Oslo, 11° in
// Tromsø. Drawing a terrain contour from a magnetic heading therefore rotates
// the whole landscape by that angle, which is exactly the error that makes a
// skyline overlay look "nearly right but turned a bit".
//
// This evaluates the World Magnetic Model (WMM2025) directly: a spherical
// harmonic expansion of the Earth's field to degree 12, with the published
// secular-variation terms carrying the coefficients forward from the 2025
// epoch to the date asked for. No network, no API key, ~3 KB of coefficients.
//
// Verified against the official NOAA/NGA WMM test values — see
// test/geomagnetic.test.mjs.
// ---------------------------------------------------------------------------

import { WMM_EPOCH, WMM_G, WMM_H, WMM_GDOT, WMM_HDOT, WMM_NMAX,
         WMM_VALID_FROM, WMM_VALID_TO } from './wmm2025.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

// WGS84 ellipsoid, and the geomagnetic reference radius the model is defined on.
const A_WGS84 = 6378.137;                 // km, semi-major axis
const F_WGS84 = 1 / 298.257223563;
const E2 = F_WGS84 * (2 - F_WGS84);
const R_GEOMAG = 6371.2;                  // km

const IDX = (n, m) => (n * (n + 1)) / 2 + m;

/** Fractional year, the form WMM's secular variation is expressed in. */
export function decimalYear(date) {
  const y = date.getUTCFullYear();
  const start = Date.UTC(y, 0, 1);
  const next = Date.UTC(y + 1, 0, 1);
  return y + (date.getTime() - start) / (next - start);
}

/**
 * Full field at a point. Returns components in nT plus the derived angles:
 *   decl  declination, degrees east of true north (what a compass is off by)
 *   incl  inclination (dip), degrees below horizontal
 *   h, f  horizontal and total intensity
 */
export function magneticField(latDeg, lonDeg, altM = 0, date = new Date()) {
  const dt = decimalYear(date) - WMM_EPOCH;

  // The Y component divides by cos(geocentric latitude), which vanishes at
  // the poles. Nobody stands on the geographic pole with this app, and the
  // model's own polar handling is a separate routine, so step just off it.
  const lat = Math.max(-89.99, Math.min(89.99, latDeg));
  const phi = lat * DEG;
  const lambda = lonDeg * DEG;
  const altKm = altM / 1000;

  // Geodetic → geocentric spherical.
  const sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
  const Rc = A_WGS84 / Math.sqrt(1 - E2 * sinPhi * sinPhi);
  const p = (Rc + altKm) * cosPhi;
  const zc = (Rc * (1 - E2) + altKm) * sinPhi;
  const r = Math.sqrt(p * p + zc * zc);
  const sinPsi = zc / r, cosPsi = p / r;        // geocentric latitude

  // Schmidt semi-normalised associated Legendre functions and their
  // derivatives with respect to geocentric latitude.
  const N = WMM_NMAX;
  const P = new Float64Array(IDX(N, N) + 1);
  const dP = new Float64Array(IDX(N, N) + 1);
  P[IDX(0, 0)] = 1; dP[IDX(0, 0)] = 0;

  for (let n = 1; n <= N; n++) {
    for (let m = 0; m <= n; m++) {
      if (m === n) {
        if (n === 1) {
          P[IDX(1, 1)] = cosPsi;
          dP[IDX(1, 1)] = -sinPsi;
        } else {
          const k = Math.sqrt((2 * n - 1) / (2 * n));
          P[IDX(n, n)] = k * cosPsi * P[IDX(n - 1, n - 1)];
          dP[IDX(n, n)] = k * (cosPsi * dP[IDX(n - 1, n - 1)] - sinPsi * P[IDX(n - 1, n - 1)]);
        }
      } else {
        const d = Math.sqrt(n * n - m * m);
        const k1 = (2 * n - 1) / d;
        const k2 = n - 1 >= m ? Math.sqrt((n - 1) * (n - 1) - m * m) / d : 0;
        const pPrev = P[IDX(n - 1, m)], dPrev = dP[IDX(n - 1, m)];
        const pPrev2 = n >= 2 ? P[IDX(n - 2, m)] : 0;
        const dPrev2 = n >= 2 ? dP[IDX(n - 2, m)] : 0;
        P[IDX(n, m)] = k1 * sinPsi * pPrev - k2 * pPrev2;
        dP[IDX(n, m)] = k1 * (cosPsi * pPrev + sinPsi * dPrev) - k2 * dPrev2;
      }
    }
  }

  // Sum the series in the geocentric frame.
  let X = 0, Y = 0, Z = 0;
  const ratio0 = R_GEOMAG / r;
  const cosML = new Float64Array(N + 1), sinML = new Float64Array(N + 1);
  for (let m = 0; m <= N; m++) { cosML[m] = Math.cos(m * lambda); sinML[m] = Math.sin(m * lambda); }

  for (let n = 1; n <= N; n++) {
    const ratio = Math.pow(ratio0, n + 2);
    for (let m = 0; m <= n; m++) {
      const i = IDX(n, m);
      const g = WMM_G[i] + dt * WMM_GDOT[i];
      const h = WMM_H[i] + dt * WMM_HDOT[i];
      const gc = g * cosML[m] + h * sinML[m];
      const gs = g * sinML[m] - h * cosML[m];
      // dP here is taken with respect to latitude; the model's X term is
      // defined against colatitude, hence the sign.
      X -= ratio * gc * dP[i];
      Y += ratio * m * gs * P[i] / cosPsi;
      Z -= ratio * (n + 1) * gc * P[i];
    }
  }

  // Geocentric → geodetic: rotate by the difference between the two latitudes.
  const dPsi = Math.asin(Math.max(-1, Math.min(1, sinPsi))) - phi;
  const Xg = X * Math.cos(dPsi) - Z * Math.sin(dPsi);
  const Zg = X * Math.sin(dPsi) + Z * Math.cos(dPsi);

  const hIntensity = Math.hypot(Xg, Y);
  return {
    x: Xg, y: Y, z: Zg,
    h: hIntensity,
    f: Math.hypot(hIntensity, Zg),
    decl: Math.atan2(Y, Xg) * RAD,
    incl: Math.atan2(Zg, hIntensity) * RAD,
  };
}

/** Declination in degrees east of true north. */
export function declination(latDeg, lonDeg, altM = 0, date = new Date()) {
  return magneticField(latDeg, lonDeg, altM, date).decl;
}

/**
 * Is the model still inside its published validity window? Past the end date
 * the secular-variation extrapolation drifts, so the app says so rather than
 * quietly applying a stale correction.
 */
export function modelValidity(date = new Date()) {
  const from = new Date(WMM_VALID_FROM + 'T00:00:00Z');
  const to = new Date(WMM_VALID_TO + 'T00:00:00Z');
  return { valid: date >= from && date <= to, from, to };
}
