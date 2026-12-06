// ---------------------------------------------------------------------------
// The sun.
//
// Two things are computed here. First, where the sun is in the sky — the
// standard NOAA solar position algorithm, good to about a hundredth of a
// degree for any date this app will see. Second, and more useful: when the
// sun actually disappears, which in mountains is not what an almanac says.
//
// A printed sunset time assumes a flat sea horizon. Standing under a wall of
// rock the sun may go an hour and a half earlier; on a summit it may hang on
// long after the valley is dark. Since the horizon engine already knows the
// elevation angle of the terrain in every direction, the real answer is just
// the moment the sun's track crosses that line — which is what this returns.
// ---------------------------------------------------------------------------

import { horizonAngleAt } from './horizon.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const DAY_MS = 86400000;

/** Julian centuries since J2000.0. */
function julianCentury(date) {
  return (date.getTime() / DAY_MS + 2440587.5 - 2451545.0) / 36525;
}

/**
 * Geometric position of the sun, degrees.
 * `azimuth` is clockwise from true north, `elevation` is above the horizontal.
 * Refraction is reported separately so the geometric figure stays checkable
 * against reference implementations, which conventionally omit it.
 */
export function sunPosition(date, latDeg, lonDeg) {
  const T = julianCentury(date);

  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);

  const Mr = M * DEG;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T))
          + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T)
          + Math.sin(3 * Mr) * 0.000289;

  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG)) * DEG;

  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega * DEG)) * DEG;

  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));

  // Equation of time, in minutes.
  const y = Math.tan(eps / 2) ** 2;
  const L0r = L0 * DEG;
  const eqTime = 4 * RAD * (
    y * Math.sin(2 * L0r)
    - 2 * e * Math.sin(Mr)
    + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r)
    - 0.5 * y * y * Math.sin(4 * L0r)
    - 1.25 * e * e * Math.sin(2 * Mr));

  const minutesUTC = (date.getTime() % DAY_MS + DAY_MS) % DAY_MS / 60000;
  let trueSolar = minutesUTC + eqTime + 4 * lonDeg;
  let hourAngle = (trueSolar / 4) - 180;
  if (hourAngle < -180) hourAngle += 360;
  if (hourAngle > 180) hourAngle -= 360;

  const ha = hourAngle * DEG;
  const phi = latDeg * DEG;
  const sinEl = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  const elevation = Math.asin(Math.max(-1, Math.min(1, sinEl))) * RAD;

  // Azimuth measured clockwise from north.
  const azRad = Math.atan2(
    Math.sin(ha),
    Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi));
  const azimuth = (azRad * RAD + 180) % 360;

  return {
    azimuth: (azimuth + 360) % 360,
    elevation,
    declination: decl * RAD,
    equationOfTime: eqTime,
    refraction: refractionAt(elevation),
  };
}

/**
 * Atmospheric refraction in degrees, which lifts the sun visibly near the
 * horizon — the disc appears to set about two minutes after it geometrically
 * has. Bennett's formula, zeroed out well above the horizon.
 */
export function refractionAt(elevationDeg) {
  if (elevationDeg > 20) return 0.0167 / Math.tan(elevationDeg * DEG);
  // Bennett's formula. It stays meaningful a few degrees below the
  // horizontal, which matters when you are high on a summit looking down at
  // a horizon that dips below you.
  if (elevationDeg < -5) return 0;
  const h = Math.max(elevationDeg, -1.9);
  return (1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG)) / 60;
}

/** Apparent elevation: where the disc looks to be, refraction included. */
export const apparentElevation = (p) => p.elevation + p.refraction;

/** Local midnight (browser time zone) for the day containing `date`. */
export function startOfLocalDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * The sun's track across one local day, sampled every `stepMin` minutes.
 * Each sample carries the terrain's elevation angle in that direction, so a
 * renderer can draw the arc and show where it dips behind the ridges.
 */
export function sunPath(date, latDeg, lonDeg, horizon = null, stepMin = 10) {
  const t0 = startOfLocalDay(date).getTime();
  const out = [];
  for (let m = 0; m <= 24 * 60; m += stepMin) {
    const when = new Date(t0 + m * 60000);
    const p = sunPosition(when, latDeg, lonDeg);
    out.push({
      time: when,
      minutes: m,
      azimuth: p.azimuth,
      elevation: p.elevation,
      apparent: p.elevation + p.refraction,
      terrain: horizon ? horizonAngleAt(horizon, p.azimuth) : 0,
    });
  }
  return out;
}

/** Apparent sun elevation minus the terrain's elevation in that direction. */
function clearance(date, latDeg, lonDeg, horizon) {
  const p = sunPosition(date, latDeg, lonDeg);
  const terrain = horizon ? horizonAngleAt(horizon, p.azimuth) : 0;
  return p.elevation + p.refraction - terrain;
}

/** Binary search for the instant the clearance crosses zero. */
function refine(tLow, tHigh, latDeg, lonDeg, horizon) {
  let lo = tLow, hi = tHigh;
  for (let i = 0; i < 22; i++) {               // ~0.02 s resolution over a day
    const mid = (lo + hi) / 2;
    const cLo = clearance(new Date(lo), latDeg, lonDeg, horizon);
    const cMid = clearance(new Date(mid), latDeg, lonDeg, horizon);
    if ((cLo < 0) === (cMid < 0)) lo = mid; else hi = mid;
  }
  return new Date((lo + hi) / 2);
}

/**
 * When the sun clears the real skyline and when it goes behind it, for the
 * local day containing `date`.
 *
 * Returns { rise, set, riseAzimuth, setAzimuth, alwaysUp, alwaysDown }.
 * In the far north both "always" flags matter: midnight sun and polar night
 * are ordinary weather there, and a ridge line can produce the same effect
 * weeks either side.
 */
export function terrainSunEvents(date, latDeg, lonDeg, horizon) {
  const t0 = startOfLocalDay(date).getTime();
  const STEP = 2 * 60000;                       // 2 min scan, refined after
  let prevT = t0, prevC = clearance(new Date(t0), latDeg, lonDeg, horizon);
  let rise = null, set = null, riseAz = null, setAz = null;
  let everUp = prevC > 0, everDown = prevC <= 0;

  for (let t = t0 + STEP; t <= t0 + DAY_MS; t += STEP) {
    const c = clearance(new Date(t), latDeg, lonDeg, horizon);
    if (c > 0) everUp = true; else everDown = true;
    if ((prevC < 0) !== (c < 0)) {
      const when = refine(prevT, t, latDeg, lonDeg, horizon);
      const p = sunPosition(when, latDeg, lonDeg);
      if (c > 0 && !rise) { rise = when; riseAz = p.azimuth; }
      else if (c <= 0) { set = when; setAz = p.azimuth; }
    }
    prevT = t; prevC = c;
  }

  return {
    rise, set,
    riseAzimuth: riseAz,
    setAzimuth: setAz,
    alwaysUp: everUp && !everDown,
    alwaysDown: everDown && !everUp,
  };
}

/**
 * Every stretch of the local day when the sun is clear of the terrain.
 *
 * A single rise and set is not the whole story in the mountains: the sun can
 * vanish behind a peak at noon and come back. Each interval carries its ends
 * as Dates and as minutes on the local clock (0–1440), which is what a 24-hour
 * strip needs — and stays right on the days the clocks change.
 */
export function sunlitIntervals(date, latDeg, lonDeg, horizon, stepMin = 4) {
  const t0 = startOfLocalDay(date).getTime();
  const end = startOfLocalDay(new Date(t0 + 26 * 3600000)).getTime();  // next midnight
  const clock = (t) => {
    if (t >= end) return 1440;
    const d = new Date(t);
    return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  };
  const out = [];
  let from = null, prevT = t0, prevLit = clearance(new Date(t0), latDeg, lonDeg, horizon) > 0;
  if (prevLit) from = t0;
  for (let t = t0 + stepMin * 60000; ; t += stepMin * 60000) {
    const tt = Math.min(t, end);
    const lit = clearance(new Date(tt), latDeg, lonDeg, horizon) > 0;
    if (lit !== prevLit) {
      const edge = refine(prevT, tt, latDeg, lonDeg, horizon).getTime();
      if (lit) from = edge;
      else { out.push({ from: new Date(from), to: new Date(edge), fromMin: clock(from), toMin: clock(edge) }); from = null; }
    }
    prevT = tt; prevLit = lit;
    if (tt >= end) break;
  }
  if (from !== null) out.push({ from: new Date(from), to: new Date(end), fromMin: clock(from), toMin: 1440 });
  return out;
}

/** Is the sun clear of the terrain at this moment? */
export function sunClear(date, latDeg, lonDeg, horizon) {
  return clearance(date, latDeg, lonDeg, horizon) > 0;
}

/**
 * Golden hour: the window while the sun sits between the horizon and 6° above
 * it. Measured against the real terrain, so in a deep valley it can be
 * missing entirely — which is itself worth knowing before a walk.
 */
export function goldenWindows(date, latDeg, lonDeg, horizon) {
  const path = sunPath(date, latDeg, lonDeg, horizon, 5);
  const windows = [];
  let start = null;
  for (const s of path) {
    const above = s.apparent - s.terrain;
    const inWindow = above > 0 && above < 6;
    if (inWindow && !start) start = s.time;
    else if (!inWindow && start) { windows.push({ from: start, to: s.time }); start = null; }
  }
  if (start) windows.push({ from: start, to: path[path.length - 1].time });
  return windows;
}
