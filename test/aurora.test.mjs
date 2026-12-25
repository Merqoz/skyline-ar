// Tests for the northern lights (js/aurora.js): reading NOAA's OVATION
// forecast (and the relay's crop of it), the geometry of a glow 100–400 km
// up seen from the ground, and the sky it makes — an oval to the north of
// Trondheim, over Bodø, turned with the Earth, behind a ridge.
import assert from 'node:assert/strict';
import { AURORA, auroraSky, darkFor, destination, elevationOf, forecastFade, ovationAt, parseOvation, shiftFor } from '../js/aurora.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const wrap = (a) => ((a + 540) % 360) - 180;

const R0 = 6371;                  // km
const BODO = { lat: 67.2804, lon: 14.4049 };
const TRONDHEIM = { lat: 63.4305, lon: 10.3951 };

/** An OVATION answer as NOAA gives it, the chance at each grid point from p(lon, lat). */
function noaa(p, { observed = '2026-12-25T20:00:00Z', forecast = '2026-12-25T20:35:00Z' } = {}) {
  const coordinates = [];
  for (let lon = 0; lon < 360; lon++) for (let lat = -90; lat <= 90; lat++) coordinates.push([lon, lat, p(lon, lat)]);
  return { 'Observation Time': observed, 'Forecast Time': forecast, 'Data Format': '[Longitude, Latitude, Aurora]', coordinates };
}
// an oval's band: 60 % between 69° and 72° north, all the way round
const band = (lon, lat) => (lat >= 69 && lat <= 72 ? 60 : lat >= 68 && lat <= 73 ? 20 : 0);

console.log('aurora.js — reading the forecast');
{
  const f = parseOvation(noaa(band));
  ok(f.forecast.toISOString() === '2026-12-25T20:35:00.000Z' && f.observed.toISOString() === '2026-12-25T20:00:00.000Z' && f.grid.length === 181 * 360,
    'NOAA’s answer: its two times, and the chance at every degree of the globe');
  ok(ovationAt(f.grid, 70, 14) === 60 && ovationAt(f.grid, 60, 14) === 0 && Math.abs(ovationAt(f.grid, 68.5, 14) - 40) < 1e-9,
    'the chance at a point, between grid points the nearest four weighed (68.5° N: halfway from 20 % to 60 %)');
  // a blob at 70° N, 20° E only: across the date line too, and turned with the Earth
  const g = parseOvation(noaa((lon, lat) => (lat === 70 && lon === 20 ? 80 : lat === 70 && lon === 359 ? 50 : 0))).grid;
  ok(Math.abs(ovationAt(g, 70, -0.5) - 25) < 1e-9 && Math.abs(ovationAt(g, 70, 359.5) - 25) < 1e-9, 'across the zero meridian, the grid wraps');
  ok(ovationAt(g, 70, 5, 15) === 80 && ovationAt(g, 70, 20, 15) === 0,
    'an hour after the forecast the pattern has turned 15° west with the Earth: what was at 20° E is at 5° E');
  const crop = { ovation: 1, observed: '2026-12-25T20:00:00Z', forecast: '2026-12-25T20:35:00Z', lat0: 60, lon0: -10, nLat: 2, nLon: 3, p: [1, 2, 3, 4, 5, 6] };
  const c = parseOvation(crop).grid;
  ok(ovationAt(c, 60, 350) === 1 && ovationAt(c, 60, -8) === 3 && ovationAt(c, 61, 351) === 5 && ovationAt(c, 62, 350) === 0 && ovationAt(c, 60, 0) === 0,
    'the relay’s crop of it reads the same (rows from 60° N, columns from 10° W), and nothing outside it');
  assert.throws(() => parseOvation({ hello: 1 }));
  assert.throws(() => parseOvation({ coordinates: [], 'Forecast Time': 'never' }));
  ok(true, 'anything else, or a forecast without a time, is refused');
}

console.log('aurora.js — a glow 100–400 km up, seen from the ground');
{
  ok(Math.abs(elevationOf(115, 0) - 90) < 1e-9, 'over you it is overhead');
  ok(Math.abs(elevationOf(100, 500) - 8.97) < 0.05, `500 km off, its foot (100 km up) stands ${elevationOf(100, 500).toFixed(2)}° up`);
  const horizonKm = Math.acos(R0 / (R0 + 100)) * R0;
  ok(Math.abs(elevationOf(100, horizonKm)) < 1e-6 && horizonKm > 1100 && horizonKm < 1150, `${horizonKm.toFixed(0)} km off it is on the horizon`);
  const q = destination(BODO.lat, BODO.lon, 0, 111.2);
  ok(Math.abs(q.lat - (BODO.lat + 1)) < 0.01 && Math.abs(q.lon - BODO.lon) < 1e-9, '111 km due north is a degree of latitude on');
  const e = destination(0, 179.5, 90, 111.2);
  ok(Math.abs(e.lon - -179.5) < 0.01, 'and eastwards over the date line it carries on at −179.5°');
}

console.log('aurora.js — the sky it makes');
{
  const f = parseOvation(noaa(band));
  const t0 = performance.now();
  const s = auroraSky(f.grid, TRONDHEIM.lat, TRONDHEIM.lon);
  const ms = performance.now() - t0;
  const p = s.summary.peak;
  ok(s.tex.length === 360 * 91 * 4 && s.w === 360 && s.h === 91, 'a picture of the sky: 360° of azimuth by 91 rows of elevation');
  // the band 620–960 km north of Trondheim: low over the northern horizon, its middle ~5° up
  ok(p && Math.abs(wrap(p.az)) <= 1 && p.el >= 2 && p.el <= 9 && p.p === 60 && p.dKm > 650 && p.dKm < 950,
    `from Trondheim the band 6–9° of latitude north stands low over the northern horizon: named due north (${p?.az}°), ${p?.el}° up, ${p?.dKm} km off, 60 % (${Math.round(ms)} ms)`);
  const at = (az, el) => s.tex[(el * 360 + az) * 4] / 255;
  ok(at(0, 5) > 4 * at(180, 5) + 0.3 && at(180, 20) < 0.02 && at(0, 75) < at(0, 10),
    `bright to the north (${at(0, 5).toFixed(2)} at 5° up), next to nothing to the south (${at(180, 5).toFixed(2)}) or overhead`);
  ok(Math.round(s.summary.overhead) === 0 && s.summary.maxP === 60 && s.summary.shown, 'nothing overhead there; the forecast’s best within reach 60 %');
  // over Bodø the band is 190–520 km north: higher up the sky
  const b = auroraSky(f.grid, BODO.lat, BODO.lon).summary.peak;
  ok(b && Math.abs(wrap(b.az)) <= 1 && b.el > p.el + 8 && b.dKm >= 250 && b.dKm <= 450,
    `from Bodø, 4° of latitude nearer, higher up: ${b?.el}° (the middle of the band ${b?.dKm} km north)`);
  // right under it: overhead, the brightest along the long slant paths low down, but all round
  const under = auroraSky(f.grid, 70.5, BODO.lon);
  const u = (az, el) => under.tex[(el * 360 + az) * 4] / 255;
  ok(Math.round(under.summary.overhead) === 60 && u(0, 90) > 0.4 && u(90, 30) > 0.4 && u(270, 30) > 0.4,
    `right under the band: 60 % overhead, and the glow all over the sky (overhead ${u(0, 90).toFixed(2)})`);
  // red only in a strong display: the same band over Bodø at 95 % and at 50 %
  const over = (pc) => auroraSky(parseOvation(noaa((lon, lat) => (lat >= 66 && lat <= 70 ? pc : 0))).grid, BODO.lat, BODO.lon).tex;
  const red = (tex) => Math.max(...Array.from({ length: 91 }, (_, r) => tex[(r * 360) * 4 + 1]));
  const green = (tex) => Math.max(...Array.from({ length: 91 }, (_, r) => tex[(r * 360) * 4]));
  const strong = over(95), mild = over(50);
  ok(red(strong) > 2.5 * red(mild) && red(strong) > 60 && green(mild) > 2 * red(mild),
    `red, high up, shows in a strong display (${red(strong)} of 255), hardly in a moderate one (${red(mild)}, under its green ${green(mild)})`);
  // behind a ridge 15° high to the north, the brightest place in the sky is above it
  const hid = auroraSky(f.grid, TRONDHEIM.lat, TRONDHEIM.lon, { horizonAt: (az) => (Math.abs(wrap(az)) < 40 ? 15 : 0) }).summary.peak;
  ok(hid && Math.abs(wrap(hid.az)) >= 40 && Math.abs(wrap(hid.az)) <= 50,
    `a ridge 15° high across the north hides the low band there: it is named where it shows past the ridge (${hid ? `${hid.az}°, ${hid.el}° up` : 'none'})`);
  // nothing in the forecast: nothing shown
  const none = auroraSky(parseOvation(noaa(() => 2)).grid, BODO.lat, BODO.lon);
  ok(!none.summary.shown && none.summary.peak === null && none.tex.every((v, i) => i % 4 === 3 || v === 0),
    'a forecast of 2 % everywhere is nothing: no glow, nothing named');
}

console.log('aurora.js — when and how dark');
{
  const fc = new Date('2026-12-25T20:35:00Z');
  ok(forecastFade(fc, new Date('2026-12-25T21:30:00Z')) === 1 && Math.abs(forecastFade(fc, new Date('2026-12-25T22:05:00Z')) - 0.5) < 1e-9 &&
     forecastFade(fc, new Date('2026-12-25T23:00:00Z')) === 0 && forecastFade(fc, new Date('2026-12-25T18:00:00Z')) === 0,
    'shown in full within the hour of the forecast, half at 1½ hours, gone at two, before it too');
  ok(Math.abs(shiftFor(fc, new Date('2026-12-25T21:35:00Z')) - 15) < 1e-9, 'an hour on, its pattern is turned 15°');
  ok(darkFor(10) === 0 && darkFor(-2) === 0 && darkFor(-6) === 0.5 && darkFor(-12) === 1,
    'not seen in daylight; half as well with the sun 6° down; fully once it is 10° down');
  ok(AURORA.floor > 0 && AURORA.texW === 360, 'settings in one place');
}

console.log(`\nAURORA: ${pass} checks passed`);
