// Tests for the moon (js/moon.js): Meeus's worked example, and places and
// moments against an independent ephemeris (astronomy-engine 2.1, MIT,
// figures copied here so the test needs nothing installed): where it stands
// in the sky from the earth's surface, how far, how much of it is lit — and
// its day over the terrain: when it clears the skyline and goes behind it.
import assert from 'node:assert/strict';
import { moonDay, moonEclipticT, moonPosition, phaseName } from '../js/moon.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const wrap = (a) => ((a + 540) % 360) - 180;

console.log('moon.js — the ephemeris');
{
  // Meeus, Astronomical Algorithms, example 47.a: 1992 April 12, 0h TD
  const m = moonEclipticT(-0.077221081451);
  ok(Math.abs(m.lambda - 133.167265) < 0.0002 && Math.abs(m.beta - -3.229126) < 0.00001 && Math.abs(m.dist - 368409.7) < 0.5,
    `Meeus's example 47.a: λ ${m.lambda.toFixed(6)}° (133.167265°), β ${m.beta.toFixed(6)}° (−3.229126°), ${m.dist.toFixed(1)} km (368409.7)`);
}
{
  // astronomy-engine, topocentric and without refraction: Bodø at Christmas 2026, Oslo, Svalbard, Cape Town,
  // Quito (2850 m), Tokyo and the browser checks' place
  const REF = [
    ['2026-12-25T09:30:00Z', 67.2804, 14.4049, 10, 320.2066, 5.9604, 357020, 0.9724],
    ['2026-12-24T23:00:00Z', 67.2804, 14.4049, 10, 160.135, 46.4811, 352359, 0.987],
    ['2027-03-14T19:20:00Z', 59.91, 10.75, 20, 240.5558, 45.6066, 369267, 0.4026],
    ['2025-07-04T02:10:00Z', 78.22, 15.65, 0, 304.3249, -20.6464, 406197, 0.6218],
    ['2028-01-10T12:00:00Z', -33.92, 18.42, 0, 90.3985, -54.1856, 371217, 0.96],
    ['2026-05-31T21:45:00Z', 0.18, -78.47, 2850, 120.4166, -25.0227, 408987, 0.9956],
    ['2030-10-02T05:00:00Z', 35.68, 139.69, 40, 152.5437, 26.2833, 364643, 0.2835],
    ['2024-02-24T17:30:00Z', 62.566, 7.95, 0, 79.1638, 6.5588, 405268, 0.9988],
  ];
  let wSky = 0, wKm = 0, wLit = 0;
  for (const [iso, lat, lon, h, az, el, km, lit] of REF) {
    const p = moonPosition(new Date(iso), lat, lon, h);
    wSky = Math.max(wSky, Math.abs(wrap(p.azimuth - az)) * Math.cos(el * Math.PI / 180), Math.abs(p.elevation - el));
    wKm = Math.max(wKm, Math.abs(p.distance - km));
    wLit = Math.max(wLit, Math.abs(p.fraction - lit));
  }
  ok(wSky < 0.01 && wKm < 30 && wLit < 0.001,
    `eight places and moments, 2024–2030, from the Arctic to the equator: within ${wSky.toFixed(4)}° on the sky, ${wKm.toFixed(0)} km, ${wLit.toFixed(4)} of its lit part`);
}
{
  const p = moonPosition(new Date('2026-12-24T23:00:00Z'), 67.2804, 14.4049, 10);
  ok(p.apparent > p.elevation && p.apparent - p.elevation < 0.03 && p.parallax > 0.9 && p.parallax < 1.03 && p.diameter > 0.5 && p.diameter < 0.6,
    `seen from the ground: lifted ${((p.apparent - p.elevation) * 60).toFixed(1)}′ by the air, its parallax ${p.parallax.toFixed(3)}°, ${p.diameter.toFixed(3)}° wide`);
  ok(phaseName(p) === 'full moon' || /^waning gibbous 9\d%$/.test(phaseName(p)), `Christmas night 2026: ${phaseName(p)}`);
  const q = moonPosition(new Date('2027-03-14T19:20:00Z'), 59.91, 10.75, 20);
  // waxing in the evening sky of the north: lit on its lower right, toward the sun under the western horizon
  ok(q.waxing && q.limbDeg > 180 && q.limbDeg < 300 && phaseName(q).startsWith('waxing crescent'),
    `an evening in March: ${phaseName(q)}, its lit side facing ${q.limbDeg.toFixed(0)}° round from up (toward the set sun)`);
  ok(phaseName({ fraction: 0.5, waxing: false }) === 'last quarter' && phaseName({ fraction: 0.005, waxing: true }) === 'new moon',
    'the quarters and the new moon by name');
}

console.log('moon.js — its day over the terrain');
{
  // Trondheim, 25 December 2026 (Oslo time), a flat horizon: set and rise as the independent ephemeris has them
  globalThis.process.env.TZ = 'Europe/Oslo';
  const d = moonDay(new Date('2026-12-25T12:00:00+01:00'), 63.4305, 10.3951, null, { stepMin: 10, heightM: 10 });
  const rise = new Date('2026-12-25T15:11:13.0Z'), set = new Date('2026-12-25T10:43:43.2Z');
  ok(d.rise && d.set && Math.abs(d.rise - rise) < 90000 && Math.abs(d.set - set) < 90000 && !d.alwaysUp && !d.alwaysDown,
    `Christmas Day in Trondheim: sets ${d.set?.toISOString().slice(11, 16)} UTC (${set.toISOString().slice(11, 16)}), rises ${d.rise?.toISOString().slice(11, 16)} (${rise.toISOString().slice(11, 16)}) in the north-east (${d.riseAzimuth?.toFixed(0)}°)`);
  ok(d.highest && Math.abs(d.highest.azimuth - 180) < 25 && d.highest.apparent > 40, `highest ${d.highest.apparent.toFixed(1)}° up in the south (${d.highest.azimuth.toFixed(0)}°), in the night`);
  // farther north, near full moon by the solstice, it never sets
  const bodo = moonDay(new Date('2026-12-25T12:00:00+01:00'), 67.2804, 14.4049, null, { stepMin: 10, heightM: 10 });
  ok(bodo.alwaysUp && !bodo.rise && !bodo.set, 'the same day in Bodø: up all day and night, as the independent ephemeris has it too');
  // a wall of terrain 10° high all round: it rises later, sets earlier, stands no higher
  const wall = { n: 360, azStep: 1, skyline: new Float32Array(360).fill(10), skyDist: new Float32Array(360).fill(3000), skyElev: new Float32Array(360).fill(500) };
  const dw = moonDay(new Date('2026-12-25T12:00:00+01:00'), 63.4305, 10.3951, wall, { stepMin: 10, heightM: 10 });
  ok(dw.rise > d.rise && dw.set < d.set && dw.path.every(s => s.terrain === 10), `behind a ridge 10° high all round: up at ${dw.rise?.toISOString().slice(11, 16)}, gone at ${dw.set?.toISOString().slice(11, 16)} UTC`);
}

console.log(`\nMOON: ${pass} checks passed`);
