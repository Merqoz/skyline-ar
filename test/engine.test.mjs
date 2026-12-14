// SkylineAR engine tests — pure math, runs in Node (browser APIs shimmed).
// Run from the project root:  npm test
import assert from 'node:assert';

// --- shims for sensors.js ---
globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };
globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };

const geo = await import('../js/geo.js');
const { computeHorizon, apparentAngle, horizonAngleAt, sampleHorizon, planTiles, depthAt, pickPoint } = await import('../js/horizon.js');
const { OrientationTracker, VirtualOrientation } = await import('../js/sensors.js');
const { detectSkyline, skylineColumns, solveAlignment } = await import('../js/align.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${a.toFixed(4)}, want ${b}±${tol})`);

console.log('geo.js');
{
  const { px, py } = geo.lonLatToGlobalPx(0, 0, 0);
  near(px, 128, 0.01, 'mercator origin px');
  near(py, 128, 0.01, 'mercator origin py');
  near(geo.haversine(0, 0, 0, 1), 111195, 300, '1° lon at equator ~111.2 km');
  near(geo.bearing(60, 10, 61, 10), 0, 0.01, 'due-north bearing');
  const d = geo.destPoint(63.0, 10.0, 10000, 90);
  near(geo.haversine(63, 10, d.lat, d.lon), 10000, 30, 'destPoint round-trip 10 km east');
  near(geo.angDiff(350, 10), -20, 1e-9, 'angDiff wraps');
  ok(geo.cardinal(93) === 'E', 'cardinal 93° = E');
}

console.log('terrarium decode formula');
{
  const dec = (R, G, B) => (R * 256 + G + B / 256) - 32768;
  near(dec(128, 0, 0), 0, 1e-9, 'sea level');
  near(dec(131, 42, 64), 810.25, 1e-9, '810.25 m sample');
}

console.log('horizon.js — synthetic cone mountain, 1000 m summit 10 km due north');
{
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const elevAt = (lat, lon) => {
    const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
    return r < 3000 ? 1000 * (1 - r / 3000) : 0;
  };
  const fakeStore = {
    trySample: (lat, lon) => elevAt(lat, lon),
    ensure: async () => {},
    sample: async (lat, lon) => elevAt(lat, lon),
  };

  const h = await computeHorizon(fakeStore, OBS.lat, OBS.lon, 50000);
  const expect = apparentAngle(1000, 2, 10000);
  near(h.skyline[0], expect, 0.25, `north skyline ≈ summit angle ${expect.toFixed(2)}°`);
  near(h.skyDist[0], 10000, 600, 'north skyline distance ≈ 10 km');
  near(h.skyElev[0], 1000, 60, 'north skyline terrain elev ≈ 1000 m');

  const iS = Math.round(180 / h.azStep);
  ok(h.skyline[iS] < 0 && h.skyline[iS] > -1, `south = sea-horizon dip (${h.skyline[iS].toFixed(3)}°)`);
  near(horizonAngleAt(h, 359.75), expect, 0.5, 'interpolation wraps at 360°');
  // For 2 m eyes with refraction, theory says d = √(2·R′·h) ≈ 5.41 km.
  near(h.skyDist[iS], 5411, 450, 'flat-sea horizon at theoretical √(2R\'h)');

  // Every ray keeps the height at every step (the photo-like view draws them).
  ok(h.rayD[0] === 40 && h.rayD[h.nd - 1] <= 50000 && h.rayD.every((d, j) => j === 0 || d > h.rayD[j - 1]),
    `the rays are sampled at one schedule for all (${h.nd} steps, 40 m to ${(h.rayD[h.nd - 1] / 1000).toFixed(1)} km)`);
  ok(h.rayH.length === h.n * h.nd, 'one height per ray and step');
  let worst = 0;
  for (let i = 0; i < h.n; i++) {
    let m = -90;
    for (let j = 0; j < h.nd; j++) m = Math.max(m, apparentAngle(h.rayH[i * h.nd + j], h.obsElev, h.rayD[j]));
    worst = Math.max(worst, Math.abs(m - h.skyline[i]));
  }
  ok(worst < 1e-4, `the skyline is exactly the highest the kept heights reach, ray by ray (worst ${worst.toExponential(1)}°)`);
  const jTop = h.rayD.findIndex(d => d >= 10000);
  near(h.rayH[jTop], 1000, 60, 'and the north ray holds the summit at 10 km');
}

console.log('sensors.js — orientation basis');
{
  const t = new OrientationTracker();
  t.alphaOffset = 0;
  t.alpha = 0; t.beta = 90; t.gamma = 0;
  let hp = t.headingPitch();
  near(hp.heading, 0, 0.5, 'portrait facing north → heading 0');
  near(hp.pitch, 0, 0.5, 'portrait level → pitch 0');
  const b = t.getBasis();
  near(b.u.z, 1, 0.01, 'screen-up is world-up when upright');
  near(b.r.x, 1, 0.01, 'screen-right is east when facing north');

  const t2 = new OrientationTracker(); t2.alphaOffset = 0;
  t2.alpha = 270; t2.beta = 90; t2.gamma = 0;
  near(t2.headingPitch().heading, 90, 0.5, 'alpha 270 upright → heading east');

  const t3 = new OrientationTracker(); t3.alphaOffset = 0;
  t3.alpha = 0; t3.beta = 0; t3.gamma = 0;
  near(t3.headingPitch().pitch, -90, 0.5, 'flat on table → pitch −90');

  const t4 = new OrientationTracker(); t4.alphaOffset = 0;
  t4.alpha = 0; t4.beta = 90; t4.gamma = 0; t4.manualYaw = 10;
  near(t4.headingPitch().heading, 350, 0.6, 'manualYaw +10 → heading −10 (350)');

  const v = new VirtualOrientation();
  v.heading = 90; v.pitch = 0;
  const vb = v.getBasis();
  near(vb.f.x, 1, 1e-6, 'virtual: facing east');
  near(vb.u.z, 1, 1e-6, 'virtual: up is up');
}

console.log('sensors.js — iOS compass offset: snap then low-pass');
{
  // The phone tipped 30° forward from upright (camera 30° down): the
  // compass (its top edge's heading) is beyond doubt there. More about the
  // compass, upright and across the horizon: sensors.test.mjs.
  const t = new OrientationTracker();
  const ev = (compass) => ({ alpha: 100, beta: 60, gamma: 0, webkitCompassHeading: compass });
  // First compass fix must snap immediately (no slow easing from zero).
  t._onEvent(ev(30));
  near(geo.angDiff(t.alphaOffset, 0), -130, 0.001, 'first fix snaps the offset');      // top edge 260°, compass 30°
  // Small compass drift → low-pass, not a jump.
  t._onEvent(ev(32));
  near(geo.angDiff(t.alphaOffset, 0), -130 + (-2) * 0.04, 0.01, 'small drift is smoothed (4%)');
  // One wild reading is not followed …
  t._onEvent(ev(90));
  near(geo.angDiff(t.alphaOffset, 0), -130.08, 0.01, 'one wild reading is not followed');
  // … but a magnetometer recalibration (figure-8) that holds snaps the offset again.
  for (let k = 0; k < 8; k++) t._onEvent(ev(90));
  near(geo.angDiff(t.alphaOffset, 0), 170, 0.5, 'large jump that holds (recalibration) snaps again');
}

console.log('align.js — solver recovers a known yaw/pitch offset with outliers');
{
  const W = 360, ppd = 10;                    // 10 px per degree
  const f = (x) => 140 + 30 * Math.sin(x / 25) + 12 * Math.sin(x / 7);
  const yComp = new Float32Array(W);
  for (let x = 0; x < W; x++) yComp[x] = f(x);

  // Measured = computed shifted +7° (70 px) with +1.2° pitch error (12 px),
  // ±1.5 px noise and 15% wild outliers (clouds / trees).
  const yMeas = new Float32Array(W);
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let x = 0; x < W; x++) {
    yMeas[x] = f(x - 70) + 12 + (rnd() - 0.5) * 3;
    if (rnd() < 0.15) yMeas[x] += 80;
  }

  const sol = solveAlignment(yMeas, yComp, ppd);
  ok(sol.ok, `solver reports a confident match (cost ${sol.costDeg.toFixed(2)}°)`);
  near(sol.yawDeg, 7, 0.35, 'recovered yaw ≈ +7°');
  near(sol.pitchDeg, 1.2, 0.3, 'recovered pitch ≈ +1.2°');

  // Featureless ridge (straight line) must NOT produce a confident match.
  const flat = new Float32Array(W).fill(120);
  const flatMeas = new Float32Array(W);
  for (let x = 0; x < W; x++) flatMeas[x] = 120 + (rnd() - 0.5) * 2;
  const sol2 = solveAlignment(flatMeas, flat, ppd);
  ok(!sol2.ok, `flat horizon is rejected (${sol2.reason})`);
}

console.log('align.js — edge detector finds a synthetic sky/terrain boundary');
{
  const W = 60, H = 100;
  const boundary = (x) => 40 + 8 * Math.sin(x / 6);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const sky = y < boundary(x);
      data[i] = sky ? 190 : 70;
      data[i + 1] = sky ? 205 : 80;
      data[i + 2] = sky ? 240 : 55;
      data[i + 3] = 255;
    }
  }
  const yd = detectSkyline({ data, width: W, height: H }, { top: 10, bottom: 90 });
  let maxErr = 0, misses = 0;
  for (let x = 0; x < W; x++) {
    if (yd[x] < 0) { misses++; continue; }
    maxErr = Math.max(maxErr, Math.abs(yd[x] - boundary(x)));
  }
  ok(misses === 0, 'edge found in every column');
  ok(maxErr <= 2.5, `edge within 2.5 px of truth (max err ${maxErr.toFixed(1)})`);
}

console.log('align.js — skylineColumns resamples a polyline per column');
{
  const pts = [{ x: 0, y: 10 }, { x: 100, y: 30 }, null, { x: 200, y: 50 }, { x: 300, y: 50 }];
  const cols = skylineColumns(pts, 300, 200, 150);   // half-scale analysis
  near(cols[0], 5, 0.6, 'left endpoint scaled');
  near(cols[25], 10, 0.8, 'interpolated midpoint');
  ok(!Number.isFinite(cols[60]), 'gap (behind camera) stays NaN');
  near(cols[140], 25, 0.6, 'right segment resampled');
}

console.log('geo.js — heading stays stable when aiming near vertical');
{
  // Camera basis for a given aim with zero roll: screen-up is the vertical
  // plane's up direction, i.e. the same azimuth 90° higher.
  const basisFor = (az, el) => {
    const f = geo.dirFromAzEl(az, el);
    const u = geo.dirFromAzEl(az, el + 90);
    return { f, u, r: { x: 0, y: 0, z: 0 } };
  };

  let b = basisFor(137, 0);
  near(geo.headingFromBasis(b.f, b.u), 137, 1e-6, 'level aim → heading = azimuth');
  near(geo.pitchFromBasis(b.f), 0, 1e-6, 'level aim → pitch 0');

  b = basisFor(137, 60);
  near(geo.headingFromBasis(b.f, b.u), 137, 1e-6, 'aiming 60° up → heading unchanged');

  // The old atan2(f.x, f.y) was ill-conditioned here; the blend must not be.
  b = basisFor(137, 89.6);
  near(geo.headingFromBasis(b.f, b.u), 137, 0.5, 'aiming 89.6° up → heading still 137°');
  b = basisFor(137, 90);
  near(geo.headingFromBasis(b.f, b.u), 137, 0.5, 'straight up → heading defined, not spinning');
  b = basisFor(137, -89.5);
  near(geo.headingFromBasis(b.f, b.u), 137, 0.6, 'aiming steeply down → heading holds');

  // Stability: a small wobble near vertical must not swing the readout.
  const h1 = geo.headingFromBasis(...Object.values(basisFor(137, 89.2)).slice(0, 2));
  const h2 = geo.headingFromBasis(...Object.values(basisFor(137.4, 89.6)).slice(0, 2));
  ok(Math.abs(geo.angDiff(h1, h2)) < 1.5, 'wobble near vertical moves heading < 1.5°');
}

console.log('horizon.js — spline sampling is smooth but never overshoots');
{
  const n = 720, azStep = 0.5;
  const skyline = new Float32Array(n);
  for (let i = 0; i < n; i++) skyline[i] = 2 + Math.sin(i / 9) * 3;
  skyline[100] = 22;                       // a sharp spike (summit)
  const fake = { n, azStep, skyline, skyDist: new Float32Array(n).fill(9000), skyElev: new Float32Array(n) };

  near(sampleHorizon(fake, 50).angle, skyline[100], 1e-6, 'exact sample returns the stored value');

  let maxOver = 0;
  for (let a = 0; a < n; a += 0.13) {
    const i0 = Math.floor(a), i1 = (i0 + 1) % n;
    const hi = Math.max(skyline[i0], skyline[i1]), lo = Math.min(skyline[i0], skyline[i1]);
    const v = sampleHorizon(fake, a * azStep).angle;
    maxOver = Math.max(maxOver, v - hi, lo - v);
  }
  ok(maxOver <= 1e-6, 'interpolation never invents a peak between DEM samples');

  // Smoothness: consecutive interpolated values change gradually.
  let maxJump = 0, prev = sampleHorizon(fake, 0).angle;
  for (let az = 0.05; az < 40; az += 0.05) {
    const v = sampleHorizon(fake, az).angle;
    maxJump = Math.max(maxJump, Math.abs(v - prev));
    prev = v;
  }
  ok(maxJump < 2.2, `contour advances smoothly (max step ${maxJump.toFixed(2)}°)`);
  near(sampleHorizon(fake, 359.99).angle, sampleHorizon(fake, -0.01).angle, 1e-6, 'sampling wraps at 360°');
}

console.log('horizon.js — the tile plan covers everything the march samples');
{
  // Run the real ray-march against a store that records which tiles it reads,
  // then assert that set is inside planTiles(). If the plan missed anything,
  // first load would silently stall on serial fetches or read sea level.
  const LAT = 62.5675, LON = 7.6870;
  for (const maxDist of [30000, 50000, 80000]) {
    const plan = planTiles(LAT, LON, maxDist);
    const planned = new Set(plan.map(t => `${t.z}/${t.x}/${t.y}`));
    ok(plan.length === planned.size, `${maxDist / 1000} km plan has no duplicate tiles`);

    const touched = new Set();
    const recording = {
      trySample: (lat, lon, z) => {
        const { px, py } = geo.lonLatToGlobalPx(lon, lat, z);
        touched.add(`${z}/${Math.floor(px / 256)}/${Math.floor(py / 256)}`);
        return 500;
      },
      ensure: async () => {},
      sample: async (lat, lon, d) => recording.trySample(lat, lon, d < 8000 ? 12 : d < 30000 ? 11 : 10),
    };
    await computeHorizon(recording, LAT, LON, maxDist, { fast: true });

    const missing = [...touched].filter(k => !planned.has(k));
    ok(missing.length === 0,
      `${maxDist / 1000} km: all ${touched.size} sampled tiles were prefetched` +
      (missing.length ? ` (missing ${missing.slice(0, 3).join(', ')})` : ''));
    // And the plan shouldn't be wildly bigger than what is actually read.
    ok(plan.length < touched.size * 2.2,
      `${maxDist / 1000} km: plan ${plan.length} tiles vs ${touched.size} used — little waste`);
  }
}

console.log('camera.js — field of view derived from the frame geometry');
{
  const { estimateVerticalFov } = await import('../js/camera.js');
  // Portrait video filling a portrait screen: the whole long axis is visible.
  near(estimateVerticalFov(1080, 1920, 390, 780), 67, 0.5, 'portrait phone → full long-axis FOV');
  near(estimateVerticalFov(1080, 1440, 390, 780), 67, 0.5, '4:3 portrait → full long-axis FOV');
  // Landscape: the short axis is vertical, and cover-crop narrows it further.
  const land = estimateVerticalFov(1920, 1080, 844, 390);
  ok(land > 25 && land < 45, `landscape screen → narrower vertical FOV (${land.toFixed(1)}°)`);
  ok(estimateVerticalFov(0, 0, 390, 780) === null, 'no video dimensions → no guess');
}

console.log('horizon.js — hidden terrain is never recorded (the occlusion rule)');
{
  const OBS = { lat: 62.0, lon: 8.0 };
  const cone = (lat, lon, c, top, R) => {
    const r = geo.haversine(lat, lon, c.lat, c.lon);
    return r < R ? top * (1 - r / R) : 0;
  };
  const scene = (nearTop, farTop) => {
    const A = geo.destPoint(OBS.lat, OBS.lon, 5000, 0);
    const B = geo.destPoint(OBS.lat, OBS.lon, 20000, 0);
    const elev = (lat, lon) => Math.max(cone(lat, lon, A, nearTop, 2500), cone(lat, lon, B, farTop, 6000));
    return { trySample: (la, lo) => elev(la, lo), ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
  };
  const northProfile = (h) => {
    const out = [];
    for (let k = h.profStart[0]; k < h.profStart[1]; k++) out.push(h.profDist[k]);
    return out;
  };
  const ridgePtsNear = (h, maxAz) => h.ridges.flatMap(r => r.pts)
    .filter(p => Math.abs(geo.angDiff(p.az, 0)) < maxAz);

  // A big mountain BEHIND a nearer one: lower in the sky, so invisible.
  const hidden = await computeHorizon(scene(800, 1400), OBS.lat, OBS.lon, 50000, { fast: true });
  near(hidden.skyDist[0], 5000, 400, 'skyline due north is the NEAR mountain');
  ok(northProfile(hidden).every(d => d < 8000),
    'no sample from the hidden far mountain was recorded at all');
  ok(ridgePtsNear(hidden, 25).every(p => p.dist < 8000),
    'no contour is drawn for terrain hidden behind the near peak');

  // Reverse it: a low ridge in front of a high skyline must be found.
  const infront = await computeHorizon(scene(320, 2200), OBS.lat, OBS.lon, 50000, { fast: true });
  near(infront.skyDist[0], 20000, 1200, 'skyline due north is now the FAR mountain');
  const front = ridgePtsNear(infront, 20);
  ok(front.length > 10, `the low near ridge is traced as a foreground contour (${front.length} pts)`);
  ok(front.every(p => p.dist < 9000), 'and every one of its points is the near ridge');
  ok(infront.ridges.every(r => r.pts.every(p => p.angle < infront.skyline[Math.round(p.az / infront.azStep) % infront.n] + 1e-6)),
    'no contour ever rises above the skyline');

  // depthAt answers "how far is the terrain I am pointing at". At 5° the ray
  // meets the far cone's flank, which is nearer than its summit — so check
  // the answer against the cone's own geometry rather than a round number.
  const d5 = depthAt(infront, 0, 5);
  const coneHeight = (d) => 2200 * (1 - Math.abs(20000 - d) / 6000);
  near(apparentAngle(coneHeight(d5), infront.obsElev, d5), 5, 0.2,
    `depthAt(5°) lands on ground that really is at 5° (${(d5 / 1000).toFixed(1)} km out)`);
  ok(d5 < 20000, 'and nearer than the summit, as a point on the flank must be');
  ok(depthAt(infront, 0, 30) === 0, 'above the skyline is sky, not terrain');

  // pickPoint turns that into a place on the map — the basis of dropping a
  // note by aiming at the mountain.
  const hit = pickPoint(infront, 0, 5);
  near(hit.dist, d5, 1, 'pickPoint reports the same distance');
  near(hit.elev, coneHeight(d5), 25, 'and a height matching the real terrain there');
  near(geo.bearing(infront.lat, infront.lon, hit.lat, hit.lon), 0, 0.5, 'due north of the observer');
  near(geo.haversine(infront.lat, infront.lon, hit.lat, hit.lon), d5, 30, 'at the picked distance');
  ok(pickPoint(infront, 0, 30) === null, 'and aiming at sky picks nothing');
}

console.log('horizon.js — raising the viewpoint reveals more (flying up)');
{
  const OBS = { lat: 62.0, lon: 8.0 };
  const cone = (lat, lon, c, top, R) => {
    const r = geo.haversine(lat, lon, c.lat, c.lon);
    return r < R ? top * (1 - r / R) : 0;
  };
  const A = geo.destPoint(OBS.lat, OBS.lon, 5000, 0);
  const B = geo.destPoint(OBS.lat, OBS.lon, 20000, 0);
  const elev = (lat, lon) => Math.max(cone(lat, lon, A, 800, 2500), cone(lat, lon, B, 1400, 6000));
  const store = { trySample: (la, lo) => elev(la, lo), ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };

  const ground = await computeHorizon(store, OBS.lat, OBS.lon, 50000, { fast: true });
  const aloft = await computeHorizon(store, OBS.lat, OBS.lon, 50000, { eyeHeight: 2500, fast: true });
  near(aloft.obsElev - ground.obsElev, 2498, 1, 'eye height is applied to the observer');
  near(ground.skyDist[0], 5000, 400, 'standing: the near mountain is the horizon');
  // From high up nothing blocks the view, and the far edge of the terrain has
  // the highest apparent angle, so the horizon jumps far beyond the peaks.
  ok(aloft.skyDist[0] > 25000, `from 2.5 km up the horizon runs to ${(aloft.skyDist[0] / 1000).toFixed(0)} km`);
  ok(aloft.skyline[0] < 0, 'and from up there the whole landscape is below horizontal');
  const seesFar = (h) => {
    for (let k = h.profStart[0]; k < h.profStart[1]; k++) if (h.profDist[k] > 15000) return true;
    return false;
  };
  ok(!seesFar(ground), 'standing: terrain past 15 km due north is hidden');
  ok(seesFar(aloft), 'aloft: that same terrain becomes visible');
}

console.log('horizon.js — coarse options for side questions (a summit\u2019s own horizon)');
{
  const { COARSE_BANDS, ZOOM_BANDS, zoomForDistance } = await import('../js/config.js');
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const zooms = new Set();
  const store = {
    trySample: (lat, lon, z) => {
      zooms.add(z);
      const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
      return r < 3000 ? 1000 * (1 - r / 3000) : 0;
    },
    ensure: async () => {},
  };
  const h = await computeHorizon(store, OBS.lat, OBS.lon, 50000, { azStep: 1, bands: COARSE_BANDS, fast: true });
  ok(h.n === 360 && h.azStep === 1, 'one ray per degree when asked');
  near(h.skyline[0], apparentAngle(1000, 2, 10000), 0.35, 'and the summit still stands at its angle');
  ok([...zooms].every(z => z >= 9 && z <= 11), `sampled only at the coarse zooms (${[...zooms].sort().join(', ')})`);
  ok(zoomForDistance(5000) === 12 && zoomForDistance(5000, COARSE_BANDS) === 10, 'zoom bands are chosen per call');
  ok(zoomForDistance(1e9, ZOOM_BANDS) === 10, 'the last band reaches to any distance');

  const fine = planTiles(62.5, 7.9, 60000);
  const coarse = planTiles(62.5, 7.9, 60000, COARSE_BANDS);
  ok(coarse.length * 3 < fine.length, `the coarse plan is a fraction of the full one (${coarse.length} vs ${fine.length} tiles)`);
  ok(coarse.every(t => t.z >= 9 && t.z <= 11), 'and uses only coarse tiles');
}

console.log(`\nALL ${pass} CHECKS PASSED`);
