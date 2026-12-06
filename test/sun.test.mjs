// Sun tests.
//
// Anchored on astronomy that can be checked independently of any library:
// the obliquity of the ecliptic, the geometry of solar noon, the equation of
// time, and the midnight sun and polar night at a real Arctic town. The
// terrain-aware parts are then checked against horizons built on purpose.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const { sunPosition, sunPath, terrainSunEvents, goldenWindows,
        refractionAt, apparentElevation } = await import('../js/sun.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a.toFixed(3)}, want ${b}±${tol})`);
/** Compare bearings, which wrap: 359.8° is 0.2° from north, not 359.8°. */
const nearAz = (a, b, tol, m) => {
  const d = Math.abs(((a - b + 540) % 360) - 180);
  ok(d <= tol, `${m} (got ${a.toFixed(1)}°, ${d.toFixed(1)}° from ${b}°)`);
};

/** Highest the sun gets on a given UTC day, by scanning. */
function maxElevation(dayISO, lat, lon) {
  let best = -90, bestT = null;
  const t0 = Date.parse(dayISO);
  for (let m = 0; m < 1440; m += 1) {
    const t = new Date(t0 + m * 60000);
    const e = sunPosition(t, lat, lon).elevation;
    if (e > best) { best = e; bestT = t; }
  }
  return { elevation: best, time: bestT };
}

console.log('sun.js — solar geometry against first principles');
{
  // At solar noon the elevation is 90° minus the angle between your latitude
  // and the sun's declination. The solstice declination is the Earth's
  // obliquity, 23.44°.
  const solstice = maxElevation('2026-06-21T00:00:00Z', 59.91, 10.75);
  near(solstice.elevation, 90 - 59.91 + 23.44, 0.15, 'Oslo midsummer noon ≈ 90 − lat + 23.44°');

  const winter = maxElevation('2026-12-21T00:00:00Z', 59.91, 10.75);
  near(winter.elevation, 90 - 59.91 - 23.44, 0.15, 'Oslo midwinter noon ≈ 90 − lat − 23.44°');

  const equator = maxElevation('2026-03-20T00:00:00Z', 0, 0);
  near(equator.elevation, 90, 0.5, 'equator at the equinox: sun overhead');

  // Declination swings between the two solstices and is ~0 at the equinoxes.
  near(sunPosition(new Date('2026-06-21T12:00:00Z'), 0, 0).declination, 23.44, 0.1, 'June solstice declination');
  near(sunPosition(new Date('2026-12-21T12:00:00Z'), 0, 0).declination, -23.44, 0.1, 'December solstice declination');
  near(sunPosition(new Date('2026-03-20T12:00:00Z'), 0, 0).declination, 0, 0.5, 'March equinox declination ≈ 0');

  // The sun is due south at local solar noon in the northern hemisphere.
  nearAz(sunPosition(solstice.time, 59.91, 10.75).azimuth, 180, 0.6, 'and due south at that moment');

  // Equation of time: roughly −14 min in mid-February, +16 min in early November.
  near(sunPosition(new Date('2026-02-11T12:00:00Z'), 0, 0).equationOfTime, -14.2, 0.6, 'equation of time in February');
  near(sunPosition(new Date('2026-11-03T12:00:00Z'), 0, 0).equationOfTime, 16.4, 0.6, 'equation of time in November');
}

console.log('sun.js — refraction');
{
  near(refractionAt(0), 0.48, 0.06, 'about half a degree of lift at the horizon');
  ok(refractionAt(45) < 0.02, 'negligible high in the sky');
  ok(refractionAt(-30) === 0, 'nothing far below the horizon');
  const p = sunPosition(new Date('2026-06-21T12:00:00Z'), 59.91, 10.75);
  ok(apparentElevation(p) > p.elevation, 'the apparent sun sits above the geometric one');
}

console.log('sun.js — the Arctic cases that must not break');
{
  const flat = null;
  // Tromsø, 69.65° N: midnight sun from roughly 20 May to 22 July, and
  // polar night from about 27 November to 15 January.
  const june = terrainSunEvents(new Date('2026-06-21T12:00:00Z'), 69.65, 18.96, flat);
  ok(june.alwaysUp && !june.alwaysDown, 'Tromsø midsummer: the sun never sets');
  ok(june.rise === null && june.set === null, 'and no rise or set time is invented');

  const december = terrainSunEvents(new Date('2026-12-21T12:00:00Z'), 69.65, 18.96, flat);
  ok(december.alwaysDown && !december.alwaysUp, 'Tromsø midwinter: polar night');

  const march = terrainSunEvents(new Date('2026-03-20T12:00:00Z'), 69.65, 18.96, flat);
  ok(march.rise && march.set, 'and at the equinox it does both');
  ok(march.set > march.rise, 'in the right order');
  const dayHours = (march.set - march.rise) / 3600000;
  near(dayHours, 12.4, 0.8, 'with roughly twelve hours of daylight');
}

console.log('sun.js — terrain changes the answer, which is the whole point');
{
  // A synthetic horizon: flat everywhere except a wall in the west.
  const n = 1200, azStep = 0.3;
  const mk = (fn) => {
    const skyline = new Float32Array(n);
    for (let i = 0; i < n; i++) skyline[i] = fn(i * azStep);
    return { n, azStep, skyline, skyDist: new Float32Array(n).fill(5000), skyElev: new Float32Array(n), maxDist: 50000 };
  };
  const LAT = 62.5675, LON = 7.687, DAY = new Date('2026-09-15T12:00:00Z');

  const flat = mk(() => 0);
  const wall = mk((az) => (az > 230 && az < 310) ? 18 : 0);   // 18° wall to the west

  const flatEv = terrainSunEvents(DAY, LAT, LON, flat);
  const wallEv = terrainSunEvents(DAY, LAT, LON, wall);
  ok(flatEv.set && wallEv.set, 'both horizons give a sunset');
  const lost = (flatEv.set - wallEv.set) / 60000;
  ok(lost > 45, `the wall takes ${Math.round(lost)} minutes of evening sun`);
  ok(wallEv.rise.getTime() === flatEv.rise.getTime(), 'and leaves the sunrise alone');

  // The sun sets in the west, so the set azimuth should be westerly.
  ok(flatEv.setAzimuth > 200 && flatEv.setAzimuth < 320, `sets to the west (${flatEv.setAzimuth.toFixed(0)}°)`);
  ok(flatEv.riseAzimuth > 40 && flatEv.riseAzimuth < 160, `rises to the east (${flatEv.riseAzimuth.toFixed(0)}°)`);

  // A deep bowl can remove the golden hour altogether.
  const bowl = mk(() => 42);
  const bowlEv = terrainSunEvents(DAY, LAT, LON, bowl);
  ok(bowlEv.alwaysDown, 'from the bottom of a 42° bowl in September the sun never clears the rim');
  ok(goldenWindows(DAY, LAT, LON, bowl).length === 0, 'and there is no golden hour at all');
  ok(goldenWindows(DAY, LAT, LON, flat).length > 0, 'while a flat horizon has one');
}

console.log('sun.js — the day path');
{
  const path = sunPath(new Date('2026-06-21T12:00:00Z'), 62.5675, 7.687, null, 10);
  ok(path.length === 145, `sampled every 10 minutes across the day (${path.length} points)`);
  ok(path.every(p => Number.isFinite(p.azimuth) && Number.isFinite(p.elevation)), 'every sample is finite');
  const highest = path.reduce((a, b) => (b.elevation > a.elevation ? b : a));
  nearAz(highest.azimuth, 180, 12, 'the high point of the arc is to the south');
  const lowest = path.reduce((a, b) => (b.elevation < a.elevation ? b : a));
  nearAz(lowest.azimuth, 0, 25, 'and the low point is to the north');
}

console.log(`\nSUN: ${pass} checks passed`);
