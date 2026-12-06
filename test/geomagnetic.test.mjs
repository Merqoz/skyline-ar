// Declination tests.
//
// The anchor is the official WMM2025 test-value set published by NOAA/NGA
// alongside the model: 100 points spread over the globe, the full validity
// window and a range of altitudes, with every field component given. Matching
// those to the published tolerance (0.01° on angles, 5 nT on components) is
// the same bar the reference implementations are held to.
import assert from 'node:assert';
import fs from 'node:fs';

const { magneticField, declination, decimalYear, modelValidity } =
  await import('../js/geomagnetic.js');
const { WMM_EPOCH, WMM_VALID_TO } = await import('../js/wmm2025.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a.toFixed(4)}, want ${b}±${tol})`);

/** Decimal year → a UTC Date, matching how the test file specifies epochs. */
function dateOfDecimalYear(dy) {
  const y = Math.floor(dy);
  const start = Date.UTC(y, 0, 1), next = Date.UTC(y + 1, 0, 1);
  return new Date(start + (dy - y) * (next - start));
}

console.log('geomagnetic.js — decimal year round-trips');
{
  near(decimalYear(new Date(Date.UTC(2026, 0, 1))), 2026, 1e-9, 'Jan 1 is the whole year');
  near(decimalYear(new Date(Date.UTC(2026, 6, 2, 12))), 2026.5, 2e-3, 'start of July ≈ .5');
  const dy = 2027.3184;
  near(decimalYear(dateOfDecimalYear(dy)), dy, 1e-9, 'round-trips through a Date');
}

console.log('geomagnetic.js — official NOAA/NGA WMM2025 test values (100 points)');
{
  const rows = JSON.parse(fs.readFileSync(new URL('./wmm-official-values.json', import.meta.url)));
  ok(rows.length === 100, `loaded ${rows.length} official test points`);

  let worst = { decl: 0, incl: 0, x: 0, y: 0, z: 0, h: 0, f: 0 };
  let worstRow = null;
  for (const r of rows) {
    const got = magneticField(r.lat, r.lon, r.altKm * 1000, dateOfDecimalYear(r.year));
    // Declination wraps, so compare the smallest signed difference.
    let dDecl = Math.abs(((got.decl - r.decl + 540) % 360) - 180);
    const errs = {
      decl: dDecl, incl: Math.abs(got.incl - r.incl),
      x: Math.abs(got.x - r.x), y: Math.abs(got.y - r.y), z: Math.abs(got.z - r.z),
      h: Math.abs(got.h - r.h), f: Math.abs(got.f - r.f),
    };
    for (const k of Object.keys(worst)) {
      if (errs[k] > worst[k]) { worst[k] = errs[k]; if (k === 'decl') worstRow = r; }
    }
  }
  ok(worst.decl <= 0.01, `declination within 0.01° everywhere (worst ${worst.decl.toFixed(5)}°)`);
  ok(worst.incl <= 0.01, `inclination within 0.01° everywhere (worst ${worst.incl.toFixed(5)}°)`);
  ok(worst.x <= 5 && worst.y <= 5 && worst.z <= 5,
    `X/Y/Z within 5 nT (worst ${Math.max(worst.x, worst.y, worst.z).toFixed(2)} nT)`);
  ok(worst.h <= 5 && worst.f <= 5,
    `H/F within 5 nT (worst ${Math.max(worst.h, worst.f).toFixed(2)} nT)`);
  if (worstRow) console.log(`    worst declination point: lat ${worstRow.lat} lon ${worstRow.lon} year ${worstRow.year}`);
}

console.log('geomagnetic.js — the places this app will actually be used');
{
  const d = new Date('2026-06-15T12:00:00Z');
  // Norway runs from about 4° of easterly declination in the south-west to
  // over 11° in the far north — the whole reason this correction exists.
  near(declination(62.5675, 7.6870, 0, d), 3.912, 0.01, 'Åndalsnes ≈ +3.9° E');
  near(declination(59.91, 10.75, 0, d), 5.004, 0.01, 'Oslo ≈ +5.0° E');
  near(declination(69.65, 18.96, 0, d), 11.182, 0.01, 'Tromsø ≈ +11.2° E');
  ok(declination(69.65, 18.96, 0, d) - declination(62.5675, 7.6870, 0, d) > 7,
    'the correction varies by more than 7° across Norway alone');

  // Altitude barely matters; a summit and sea level agree closely.
  near(declination(62.5675, 7.687, 2500, d), declination(62.5675, 7.687, 0, d), 0.05,
    'standing 2.5 km higher changes it by under 0.05°');

  // It drifts year to year, which is what the secular terms are for.
  const now = declination(62.5675, 7.687, 0, new Date('2026-01-01T00:00:00Z'));
  const later = declination(62.5675, 7.687, 0, new Date('2029-01-01T00:00:00Z'));
  ok(Math.abs(later - now) > 0.05 && Math.abs(later - now) < 3,
    `drifts ${(later - now).toFixed(2)}° over three years`);
}

console.log('geomagnetic.js — guards');
{
  const d = new Date('2026-06-15T12:00:00Z');
  for (const lat of [90, -90, 89.999, 0]) {
    const v = declination(lat, 25, 0, d);
    ok(Number.isFinite(v), `latitude ${lat} gives a finite declination (${v.toFixed(2)}°)`);
  }
  ok(modelValidity(new Date('2026-06-15')).valid, 'WMM2025 is valid today');
  ok(!modelValidity(new Date('2031-01-01')).valid,
    `and reports itself expired after ${WMM_VALID_TO}`);
  ok(WMM_EPOCH === 2025, 'epoch is 2025');
}

console.log(`\nGEOMAGNETIC: ${pass} checks passed`);
