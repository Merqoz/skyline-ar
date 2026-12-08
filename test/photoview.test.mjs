// SkylineAR photo-like view tests — the parts that run without a GPU: the
// snow line, the ray schedule's inverse, and the per-pixel lookup the
// shader performs, checked against the horizon it is drawn from.
// Run from the project root:  node test/photoview.test.mjs
// (The shader itself is checked in a browser: its skyline lies on the
// contour to a fraction of a pixel — see the README's Development notes.)
import assert from 'node:assert';

const geo = await import('../js/geo.js');
const { computeHorizon, apparentAngle, horizonAngleAt, raySchedule } = await import('../js/horizon.js');
const { snowLine, scheduleOf, stepIndex, rayHit } = await import('../js/photoview.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${a.toFixed(3)}, want ${b}±${tol})`);

console.log('snowLine — where the snow lies, by latitude and season');
{
  const summer = new Date('2026-07-29T12:00:00Z'), winter = new Date('2026-01-27T12:00:00Z');
  near(snowLine(62, summer).snow, 1300, 5, 'Norway in late summer: about 1300 m');
  near(snowLine(62, winter).snow, 700, 10, 'and some 600 m lower in late winter');
  near(snowLine(46, summer).snow, 2900, 5, 'the Alps: about 2900 m');
  near(snowLine(0, winter).snow, 4900, 1, 'the tropics: no seasons to speak of');
  near(snowLine(-62, winter).snow, 1300, 5, 'the south has its summer in January');
  ok(snowLine(62.5, new Date('2026-12-08T12:00:00Z')).snow < snowLine(62.5, new Date('2026-05-20T12:00:00Z')).snow, 'December snow lies lower than May’s');
  ok(snowLine(62, summer).green < snowLine(62, summer).snow, 'the grass ends below the snow');
  ok(snowLine(89, winter).snow >= 0, 'never below sea level');
}

console.log('the ray schedule, and turning a distance back into a step');
for (const maxDist of [30000, 50000, 100000]) {
  const ds = raySchedule(maxDist);
  const S = scheduleOf(ds);
  let worst = 0;
  for (let j = 0; j < ds.length; j++) worst = Math.max(worst, Math.abs(stepIndex(S, ds[j]) - j));
  ok(worst < 0.02, `${maxDist / 1000} km: every step's distance maps back to its index (worst ${worst.toFixed(4)})`);
  const mid = stepIndex(S, (ds[100] + ds[101]) / 2);
  ok(mid > 100 && mid < 101, `${maxDist / 1000} km: and between two steps lies between their indices`);
}

console.log('rayHit — the shader’s lookup, on a cone 10 km north');
{
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const elevAt = (lat, lon) => {
    const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
    return r < 3000 ? 1000 * (1 - r / 3000) : 0;
  };
  const store = { trySample: elevAt, ensure: async () => {}, sample: async (la, lo) => elevAt(la, lo) };
  const H = await computeHorizon(store, OBS.lat, OBS.lon, 50000);

  // The switch from terrain to sky is the skyline, ray by ray.
  let worst = 0;
  for (let i = 0; i < H.n; i += 7) {
    const az = i * H.azStep;
    const top = H.skyline[i];
    if (rayHit(H, az, top + 1e-4) !== null) worst = Infinity;
    const below = rayHit(H, az, top - 1e-4);
    if (!below) worst = Infinity;
  }
  ok(worst === 0, 'on every ray, just above the contour is sky and just below it is ground');
  ok(rayHit(H, 0, horizonAngleAt(H, 0) + 0.05) === null, 'above the cone: sky');

  const top = apparentAngle(1000, H.obsElev, 10000);
  const onCone = rayHit(H, 0, top - 1);
  ok(onCone && onCone.d > 7000 && onCone.d < 10000, `a degree below its top, the cone's near slope (${(onCone.d / 1000).toFixed(2)} km)`);
  // that point lies on the slope: its height is what the slope has there
  near(onCone.h, 1000 * (1 - (10000 - onCone.d) / 3000), 25, 'at the height the slope has there');
  near(apparentAngle(onCone.h, H.obsElev, onCone.d), top - 1, 0.05, 'and is seen exactly along that line of sight');

  // South, over the sea: the water at the angle looked at.
  const sea = rayHit(H, 180, -0.5);
  const expect = (() => { // where the sea sits 0.5° down for 2 m eyes: nearer than its horizon, where it rises
    let lo = 1, hi = 5000;
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (apparentAngle(0, H.obsElev, m) < -0.5) lo = m; else hi = m; }
    return lo;
  })();
  ok(sea && Math.abs(sea.d - expect) / expect < 0.08, `the sea 0.5° below the horizon is ${(sea.d).toFixed(0)} m off (want ≈ ${expect.toFixed(0)} m)`);
  ok(sea.h === 0, 'and it is water, at sea level');
  const feet = rayHit(H, 180, -40);
  ok(feet && feet.j === 0, 'looking steeply down: the ground at your feet');
  // between two rays the lookup blends them, as the shader does
  const a = rayHit(H, 0.15, top - 1), b0 = rayHit(H, 0, top - 1), b1 = rayHit(H, H.azStep, top - 1);
  ok(a && a.d >= Math.min(b0.d, b1.d) - 1 && a.d <= Math.max(b0.d, b1.d) + 1, 'between two rays, between their answers');
}

console.log(`\nPHOTO VIEW: ${pass} checks passed`);
