// ---------------------------------------------------------------------------
// The moon.
//
// Where it is in the sky from where you stand, how much of it is lit and
// which way the lit side faces, and when it clears the real skyline. The
// position is Meeus's (Astronomical Algorithms, ch. 47: the main terms of
// the ELP-2000/82 lunar theory), seen from your place on the earth's surface
// rather than its centre — the moon is near enough that this moves it by up
// to a degree, twice its own width — and lifted by refraction like the sun.
// Checked against an independent ephemeris to a few hundredths of a degree,
// which is what Align needs to take the moon for a compass (autoalign.js).
//
// In the far north in winter the moon is the light that matters: around
// full moon near the solstice it stays up the whole day and night.
// ---------------------------------------------------------------------------

import { horizonAngleAt } from './horizon.js';
import { refractionAt, startOfLocalDay } from './sun.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const DAY_MS = 86400000;
const DELTA_T_S = 69.2;        // terrestrial minus universal time, seconds (2025–2027; the moon moves 0.01° in it)

const norm360 = (a) => ((a % 360) + 360) % 360;
const sinD = (a) => Math.sin(a * DEG);
const cosD = (a) => Math.cos(a * DEG);

// Meeus table 47.A: multiples of D, M, M′, F; longitude (sine, 1e-6°) and distance (cosine, 1e-3 km).
const LR = [
  [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003], [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322], [2, -2, 0, 0, 2236, -9884], [0, 1, 2, 0, -2120, 5751],
  [0, 2, 0, 0, -2069, 0], [2, -2, -1, 0, 2048, -4950], [2, 0, 1, -2, -1773, 4130],
  [2, 0, 0, 2, -1595, 0], [4, -1, -1, 0, 1215, -3958], [0, 0, 2, 2, -1110, 0],
  [3, 0, -1, 0, -892, 3258], [2, 1, 1, 0, -810, 2616], [4, -1, -2, 0, 759, -1897],
  [0, 2, -1, 0, -713, -2117], [2, 2, -1, 0, -700, 2354], [2, 1, -2, 0, 691, 0],
  [2, -1, 0, -2, 596, 0], [4, 0, 1, 0, 549, -1423], [0, 0, 4, 0, 537, -1117],
  [4, -1, 0, 0, 520, -1571], [1, 0, -2, 0, -487, -1739], [2, 1, 0, -2, -399, 0],
  [0, 0, 2, -2, -381, -4421], [1, 1, 1, 0, 351, 0], [3, 0, -2, 0, -340, 0],
  [4, 0, -3, 0, 330, 0], [2, -1, 2, 0, 327, 0], [0, 2, 1, 0, -323, 1165],
  [1, 1, -1, 0, 299, 0], [2, 0, 3, 0, 294, 0], [2, 0, -1, -2, 0, 8752],
];

// Meeus table 47.B: multiples of D, M, M′, F; latitude (sine, 1e-6°).
const B = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870], [4, 0, -1, -1, 1828], [0, 1, 0, 1, -1794],
  [0, 0, 0, 3, -1749], [0, 1, -1, 1, -1565], [1, 0, 0, 1, -1491], [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410], [0, 1, 0, -1, -1344], [1, 0, 0, -1, -1335], [0, 0, 3, 1, 1107],
  [4, 0, 0, -1, 1021], [4, 0, -1, 1, 833], [0, 0, 1, -3, 777], [4, 0, -2, 1, 671],
  [2, 0, 0, -3, 607], [2, 0, 2, -1, 596], [2, -1, 1, -1, 491], [2, 0, -2, 1, -451],
  [0, 0, 3, -1, 439], [2, 0, 2, 1, 422], [2, 0, -3, -1, 421], [2, 1, -1, 1, -366],
  [2, 1, 0, 1, -351], [4, 0, 0, 1, 331], [2, -1, 1, 1, 315], [2, -2, 0, -1, 302],
  [0, 0, 1, 3, -283], [2, 1, 1, -1, -229], [1, 1, 0, -1, 223], [1, 1, 0, 1, 223],
  [0, 1, -2, -1, -220], [2, 1, -1, -1, -220], [1, 0, 1, 1, -185], [2, -1, -2, -1, 181],
  [0, 1, 2, 1, -177], [4, 0, -2, -1, 176], [4, -1, -1, -1, 166], [1, 0, 1, -1, -164],
  [4, 0, 1, -1, 132], [1, 0, -1, -1, -119], [4, -1, 0, -1, 115], [2, -2, 0, 1, 107],
];

/** Julian ephemeris centuries since J2000.0 (terrestrial time) for a Date (universal time). */
function centuriesTT(date) {
  return ((date.getTime() + DELTA_T_S * 1000) / DAY_MS + 2440587.5 - 2451545.0) / 36525;
}

/** Nutation in longitude and the true obliquity of the ecliptic, degrees (Meeus ch. 22, the main terms). */
function nutation(T) {
  const om = 125.04452 - 1934.136261 * T;
  const Ls = 280.4665 + 36000.7698 * T, Lm = 218.3165 + 481267.8813 * T;
  const dpsi = (-17.2 * sinD(om) - 1.32 * sinD(2 * Ls) - 0.23 * sinD(2 * Lm) + 0.21 * sinD(2 * om)) / 3600;
  const deps = (9.2 * cosD(om) + 0.57 * cosD(2 * Ls) + 0.1 * cosD(2 * Lm) - 0.09 * cosD(2 * om)) / 3600;
  const eps0 = 23 + 26 / 60 + (21.448 - 46.815 * T - 0.00059 * T * T + 0.001813 * T ** 3) / 3600;
  return { dpsi, eps: eps0 + deps };
}

/** The moon's geocentric apparent ecliptic place for a Date (universal time): see moonEclipticT. */
export const moonEcliptic = (date) => moonEclipticT(centuriesTT(date));

/**
 * The moon's geocentric apparent ecliptic place at T Julian ephemeris centuries from J2000.0: longitude λ and
 * latitude β in degrees, distance in km, and the obliquity of the ecliptic — Meeus ch. 47.
 */
export function moonEclipticT(T) {
  const Lp = norm360(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T + T ** 3 / 538841 - T ** 4 / 65194000);
  const D = norm360(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + T ** 3 / 545868 - T ** 4 / 113065000);
  const M = norm360(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T + T ** 3 / 24490000);
  const Mp = norm360(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + T ** 3 / 69699 - T ** 4 / 14712000);
  const F = norm360(93.272095 + 483202.0175233 * T - 0.0036539 * T * T - T ** 3 / 3526000 + T ** 4 / 863310000);
  const A1 = norm360(119.75 + 131.849 * T), A2 = norm360(53.09 + 479264.29 * T), A3 = norm360(313.45 + 481266.484 * T);
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  const e = (m) => (Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1);
  let sl = 0, sr = 0, sb = 0;
  for (const [d, m, mp, f, l, r] of LR) {
    const arg = d * D + m * M + mp * Mp + f * F, k = e(m);
    sl += l * k * sinD(arg);
    sr += r * k * cosD(arg);
  }
  for (const [d, m, mp, f, b] of B) sb += b * e(m) * sinD(d * D + m * M + mp * Mp + f * F);
  sl += 3958 * sinD(A1) + 1962 * sinD(Lp - F) + 318 * sinD(A2);
  sb += -2235 * sinD(Lp) + 382 * sinD(A3) + 175 * sinD(A1 - F) + 175 * sinD(A1 + F) + 127 * sinD(Lp - Mp) - 115 * sinD(Lp + Mp);
  const { dpsi, eps } = nutation(T);
  return { lambda: norm360(Lp + sl / 1e6 + dpsi), beta: sb / 1e6, dist: 385000.56 + sr / 1000, eps, T };
}

/** The sun's geocentric apparent longitude (degrees) and distance (km), Meeus ch. 25 — for the moon's phase. */
function sunEcliptic(T) {
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const e = 0.016708634 - 0.000042037 * T;
  const C = (1.914602 - 0.004817 * T) * sinD(M) + (0.019993 - 0.000101 * T) * sinD(2 * M) + 0.000289 * sinD(3 * M);
  const nu = M + C, R = (1.000001018 * (1 - e * e)) / (1 + e * cosD(nu));
  return { lambda: norm360(L0 + C - 0.00569 - 0.00478 * sinD(125.04 - 1934.136 * T)), dist: R * 149597870.7 };
}

/** Ecliptic (λ, β) → equatorial right ascension and declination, degrees. */
function toEquatorial(lambda, beta, eps) {
  const ra = Math.atan2(sinD(lambda) * cosD(eps) - Math.tan(beta * DEG) * sinD(eps), cosD(lambda)) * RAD;
  const dec = Math.asin(sinD(beta) * cosD(eps) + cosD(beta) * sinD(eps) * sinD(lambda)) * RAD;
  return { ra: norm360(ra), dec };
}

/** Greenwich apparent sidereal time, degrees (Meeus ch. 12, with the equation of the equinoxes). */
function siderealDeg(date, dpsi, eps) {
  const jd = date.getTime() / DAY_MS + 2440587.5, d = jd - 2451545.0, T = d / 36525;
  return norm360(280.46061837 + 360.98564736629 * d + 0.000387933 * T * T - T ** 3 / 38710000 + dpsi * cosD(eps));
}

/**
 * Where the moon is from a place on the earth's surface (latitude, longitude in degrees, height in metres):
 * { azimuth (clockwise from true north), elevation (geometric, topocentric), refraction, apparent (elevation +
 * refraction: where the disc is seen), distance (km, from you), parallax (its horizontal parallax, degrees),
 * diameter (its apparent width, degrees), fraction (lit, 0–1), waxing, phase (0 new, 0.5 full, 1 new again),
 * limbDeg (which way its lit side faces: from straight up in your sky, counter-clockwise as you look at it,
 * like a position angle — 90° its left side, 270° its right) }.
 */
export function moonPosition(date, latDeg, lonDeg, heightM = 0) {
  const m = moonEcliptic(date);
  const { ra, dec } = toEquatorial(m.lambda, m.beta, m.eps);
  const { dpsi } = nutation(m.T);
  const H = norm360(siderealDeg(date, dpsi, m.eps) + lonDeg - ra);       // local hour angle, westward
  // seen from your place rather than the earth's centre (Meeus ch. 40, as vectors): x toward your meridian on
  // the equator, y a quarter turn west of it, z the pole; you at (ρ cos φ′, 0, ρ sin φ′) earth radii
  const f = 1 / 298.257, u = Math.atan((1 - f) * Math.tan(latDeg * DEG)), Re = 6378.14;
  const rs = (1 - f) * Math.sin(u) + (heightM / 6378140) * sinD(latDeg);
  const rc = Math.cos(u) + (heightM / 6378140) * cosD(latDeg);
  const tx = m.dist * cosD(dec) * cosD(H) - Re * rc, ty = m.dist * cosD(dec) * sinD(H), tz = m.dist * sinD(dec) - Re * rs;
  const distance = Math.hypot(tx, ty, tz);
  const Ht = Math.atan2(ty, tx), decT = Math.atan2(tz, Math.hypot(tx, ty)), phi = latDeg * DEG;
  const sinEl = Math.sin(phi) * Math.sin(decT) + Math.cos(phi) * Math.cos(decT) * Math.cos(Ht);
  const elevation = Math.asin(Math.max(-1, Math.min(1, sinEl))) * RAD;
  const azimuth = norm360(Math.atan2(Math.sin(Ht), Math.cos(Ht) * Math.sin(phi) - Math.tan(decT) * Math.cos(phi)) * RAD + 180);
  const sinPi = Re / m.dist;
  // the phase: the sun's place, the elongation, the phase angle (Meeus ch. 48)
  const s = sunEcliptic(m.T), se = toEquatorial(s.lambda, 0, m.eps);
  const cosPsi = sinD(se.dec) * sinD(dec) + cosD(se.dec) * cosD(dec) * cosD(se.ra - ra);
  const psi = Math.acos(Math.max(-1, Math.min(1, cosPsi)));
  const i = Math.atan2(s.dist * Math.sin(psi), m.dist - s.dist * Math.cos(psi));
  const fraction = (1 + Math.cos(i)) / 2;
  const elong = norm360(m.lambda - s.lambda);
  const waxing = elong < 180;
  // where the lit side faces: its position angle on the sky, less the angle the sky turns by where you stand
  const chi = Math.atan2(cosD(se.dec) * sinD(se.ra - ra), sinD(se.dec) * cosD(dec) - cosD(se.dec) * sinD(dec) * cosD(se.ra - ra)) * RAD;
  const q = Math.atan2(Math.sin(Ht), Math.tan(phi) * Math.cos(decT) - Math.sin(decT) * Math.cos(Ht)) * RAD;
  return {
    azimuth, elevation, refraction: refractionAt(elevation), apparent: elevation + refractionAt(elevation),
    distance, parallax: Math.asin(sinPi) * RAD, diameter: 2 * Math.atan(1737.4 / distance) * RAD,
    fraction, waxing, phase: elong / 360, limbDeg: norm360(chi - q), ra, dec,
  };
}

/** A few words for how much of the moon is lit: "full moon", "waxing gibbous 82%"… */
export function phaseName({ fraction, waxing }) {
  const pct = Math.round(fraction * 100);
  if (pct >= 99) return 'full moon';
  if (pct <= 1) return 'new moon';
  const way = waxing ? 'waxing' : 'waning';
  if (Math.abs(pct - 50) <= 3) return `${waxing ? 'first' : 'last'} quarter`;
  return `${way} ${pct < 50 ? 'crescent' : 'gibbous'} ${pct}%`;
}

/** Apparent moon elevation minus the terrain's elevation in that direction. */
function clearance(date, latDeg, lonDeg, horizon, heightM) {
  const p = moonPosition(date, latDeg, lonDeg, heightM);
  return p.apparent - (horizon ? horizonAngleAt(horizon, p.azimuth) : 0);
}

function refine(tLow, tHigh, latDeg, lonDeg, horizon, heightM) {
  let lo = tLow, hi = tHigh;
  const cLo0 = clearance(new Date(lo), latDeg, lonDeg, horizon, heightM) < 0;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if ((clearance(new Date(mid), latDeg, lonDeg, horizon, heightM) < 0) === cLo0) lo = mid; else hi = mid;
  }
  return new Date((lo + hi) / 2);
}

/**
 * The moon through one local day: its track (every `stepMin` minutes, with the terrain's angle in its direction)
 * and when it clears the real skyline and goes behind it — { path, rise, set, riseAzimuth, setAzimuth,
 * alwaysUp, alwaysDown, highest }.
 */
export function moonDay(date, latDeg, lonDeg, horizon = null, { stepMin = 10, heightM = 0 } = {}) {
  const t0 = startOfLocalDay(date).getTime();
  const path = [];
  for (let mnt = 0; mnt <= 24 * 60; mnt += stepMin) {
    const when = new Date(t0 + mnt * 60000), p = moonPosition(when, latDeg, lonDeg, heightM);
    path.push({ time: when, minutes: mnt, azimuth: p.azimuth, elevation: p.elevation, apparent: p.apparent,
      terrain: horizon ? horizonAngleAt(horizon, p.azimuth) : 0 });
  }
  let rise = null, set = null, riseAz = null, setAz = null, everUp = false, everDown = false, highest = null;
  for (let k = 0; k < path.length; k++) {
    const s = path[k], up = s.apparent > s.terrain;
    if (up) everUp = true; else everDown = true;
    if (up && (!highest || s.apparent > highest.apparent)) highest = s;
    if (k === 0) continue;
    const a = path[k - 1], wasUp = a.apparent > a.terrain;
    if (wasUp !== up) {
      const when = refine(a.time.getTime(), s.time.getTime(), latDeg, lonDeg, horizon, heightM);
      const az = moonPosition(when, latDeg, lonDeg, heightM).azimuth;
      if (up && !rise) { rise = when; riseAz = az; } else if (!up) { set = when; setAz = az; }
    }
  }
  return { path, rise, set, riseAzimuth: riseAz, setAzimuth: setAz, alwaysUp: everUp && !everDown, alwaysDown: everDown && !everUp, highest };
}
