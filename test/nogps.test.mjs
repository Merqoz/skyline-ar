// Track without GPS — the filter, the motion sensor, the terrain cloud,
// reading the skyline (the camera contour), and finding the position, on a
// synthetic fjord.
// Run from the project root:  node test/nogps.test.mjs
import assert from 'node:assert';

const geo = await import('../js/geo.js');
const { computeHorizon, horizonAngleAt } = await import('../js/horizon.js');
const { TrackFilter } = await import('../js/nogps/filter.js');
const { MotionWindow, MotionSource } = await import('../js/nogps/motion.js');
const { agreement, bandFromHorizon, CameraContour, drawContour, headingOf } = await import('../js/nogps/contour.js');
const { buildCloud, skylineFrom, cloudXY, cloudLatLon, groundAt, fillGaps } = await import('../js/nogps/terrain.js');
const { pixelDir, dirPixel, measureSkyline, registerDetector, detectors } = await import('../js/nogps/skyline.js');
const { matchSkyline, fitAt } = await import('../js/nogps/match.js');
const { NOGPS, KN, NM } = await import('../js/nogps/config.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${typeof a === 'number' ? a.toFixed(3) : a}, want ${b}±${tol})`);
const eq = (a, b, msg) => ok(a === b, `${msg} (got ${JSON.stringify(a)})`);

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function gauss(rand) { return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand()); }

// ---------------------------------------------------------------------------
console.log('filter — the motion sensor carries the speed');
{
  const f = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 15 });
  for (let t = 1; t <= 20; t++) f.predict(t, { e: 0.1, n: 0 });      // 0.1 m/s² east for 20 s
  const v = f.velocity();
  near(v.e, 2, 0.01, 'speeding up at 0.1 m/s² for 20 s makes 2 m/s east');
  near(f.position.x, 20, 0.01, 'and 20 m run');
  near(v.courseDeg, 90, 0.1, 'course east');
  ok(f.sensed, 'the filter knows the sensor is feeding it');
  const g = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 15 });
  for (let t = 1; t <= 20; t++) g.predict(t, null);
  eq(g.velocity().speed, 0, 'without readings or fixes it stays where it started: a steady speed is invisible to a sensor');
  ok(g.sigma() > 15 && g.velocity().sigma > NOGPS.startSpeedSigma * 0.99, `and grows less sure (±${g.sigma().toFixed(0)} m)`);
}

console.log('filter — fixes find the speed, and the sensor’s offset');
{
  // The truth: 5 kn on 070, steady. The sensor feels nothing but reads
  // about 0.03 m/s² towards the north-west, plus noise; fixes every 8 s are
  // good to ±20 m. Twenty voyages of two minutes each.
  const vt = { e: 5 * KN * Math.sin(70 * geo.DEG), n: 5 * KN * Math.cos(70 * geo.DEG) };
  const bias = { e: -0.02, n: 0.022 };
  const speedErr = [], posErr = [], biasOk = [], early = [], late = [];
  let refused = 0, f;
  for (let seed = 1; seed <= 20; seed++) {
    const rand = rng(seed);
    f = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 10 });
    let tx = 0, ty = 0, t = 0;
    for (let k = 1; k <= 16; k++) {
      for (let st = 0; st < 8; st++) {
        t += 1; tx += vt.e; ty += vt.n;
        f.predict(t, { e: bias.e + 0.04 * gauss(rand), n: bias.n + 0.04 * gauss(rand) });
      }
      const before = Math.hypot(f.position.x - tx, f.position.y - ty);
      if (k === 2) early.push(before);
      if (k === 16) late.push(before);
      const r = f.update(tx + 20 * gauss(rand), ty + 20 * gauss(rand), [[400, 0], [0, 400]]);
      if (!r.accepted) refused++;
    }
    const v = f.velocity();
    speedErr.push(Math.hypot(v.e - vt.e, v.n - vt.n) / KN);
    posErr.push(Math.hypot(f.position.x - tx, f.position.y - ty));
    const b = f.bias();
    biasOk.push(b.e < 0 && b.n > 0);
  }
  const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  ok(refused === 0, 'every honest fix is accepted');
  ok(med(speedErr) < 1.2, `after two minutes the speed and course are found to ${med(speedErr).toFixed(2)} kn (median of 20 runs; 5 kn true)`);
  ok(med(posErr) < 20, `the position to ${med(posErr).toFixed(0)} m`);
  ok(med(late) < med(early), `between fixes it drifts less as it learns: ${med(early).toFixed(0)} m → ${med(late).toFixed(0)} m before a fix`);
  ok(biasOk.filter(Boolean).length >= 15, `the sensor's offset is learned the right way round in ${biasOk.filter(Boolean).length} of 20`);
  ok(f.velocity().sigma / KN < 1.5, `and it says how sure it is of the speed (±${(f.velocity().sigma / KN).toFixed(1)} kn)`);
  const far = f.update(f.position.x + 3000, f.position.y, [[400, 0], [0, 400]]);
  ok(!far.accepted && far.sigmas > NOGPS.gateSigma, `a fix 3 km off is refused (${far.sigmas.toFixed(0)}σ)`);
  const ll = f.toLatLon(1000, 2000);
  const back = f.toXY(ll.lat, ll.lon);
  near(Math.hypot(back.x - 1000, back.y - 2000), 0, 1e-6, 'metres ↔ lat/lon round trip');
}

console.log('filter — a change of speed is felt at once');
{
  // Steady at 3 m/s east, well fixed; then she slows to 1 m/s in 10 s.
  const f = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 10 });
  f.s[2] = 3; f.P[2][2] = f.P[3][3] = 0.05;
  const g = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 10 });
  g.s[2] = 3; g.P[2][2] = g.P[3][3] = 0.05;
  for (let t = 1; t <= 10; t++) { f.predict(t, { e: -0.2, n: 0 }); g.predict(t, null); }
  near(f.velocity().e, 1, 0.01, 'with the sensor the filter knows at once she has slowed to 1 m/s');
  near(g.velocity().e, 3, 0.01, 'without it, it has to wait for the next fixes');
}

console.log('filter — no motion sensor: the fixes alone');
{
  const rand = rng(9);
  const f = new TrackFilter({ lat: 62.55, lon: 7.4, sigmaM: 10 });
  let tx = 0, t = 0;
  for (let k = 1; k <= 12; k++) {
    for (let s = 0; s < 8; s++) { t += 1; tx += 3; f.predict(t, null); }
    f.update(tx + 15 * gauss(rand), 15 * gauss(rand), [[225, 0], [0, 225]]);
  }
  near(f.velocity().e, 3, 0.35, 'a steady 3 m/s is found from fixes alone');
  ok(!f.sensed, 'and the filter knows it had no sensor');
}

console.log('motion sensor — readings into the world');
{
  const w = new MotionWindow();
  for (let k = 0; k < 50; k++) w.add({ e: 0.2 + (k % 2 ? 0.1 : -0.1), n: -0.1 });
  w.add({ e: 30, n: 0 });                                          // a knock
  const m = w.take();
  near(m.e, 0.2, 1e-9, 'a tick’s readings are averaged: the wobble cancels');
  ok(m.count === 50, 'a knock is not counted as motion');
  ok(w.take() === null, 'an empty tick says so');

  // A phone held upright facing east: its x axis points south, y up, z west.
  const toWorld = (v) => ({ x: -v.z, y: -v.x, z: v.y });
  const got = [];
  let clock = 100;
  const src = new MotionSource({ toWorld, onSample: (s) => got.push(s), target: null, now: () => clock });
  const g = 9.81;
  // The boat speeds up eastwards at 0.3 m/s²: in the phone's axes that is −z.
  const lin = { x: 0, y: 0, z: -0.3 };
  for (let k = 0; k < 30; k++) src.handle({ acceleration: lin, accelerationIncludingGravity: { x: 0, y: g, z: -0.3 } });
  near(got[got.length - 1].e, 0.3, 1e-9, 'speeding up eastwards reads as east');
  ok(!got[0].raw, 'from the phone’s own gravity-free reading');
  // The same, on a platform that reports everything the other way round.
  got.length = 0;
  const flip = new MotionSource({ toWorld, onSample: (s) => got.push(s), target: null, now: () => clock });
  for (let k = 0; k < 30; k++) flip.handle({ acceleration: { x: 0, y: 0, z: 0.3 }, accelerationIncludingGravity: { x: 0, y: -g, z: 0.3 } });
  near(got[got.length - 1].e, 0.3, 1e-9, 'a platform that reports the other way round is turned the right way by gravity');
  // Only the reading with gravity in it.
  got.length = 0;
  const raw = new MotionSource({ toWorld, onSample: (s) => got.push(s), target: null, now: () => clock });
  for (let k = 0; k < 5; k++) raw.handle({ acceleration: null, accelerationIncludingGravity: { x: 0, y: g, z: -0.3 } });
  ok(got.length === 5 && Math.abs(got[4].e - 0.3) < 1e-9 && got[4].raw, 'with gravity left in, it is taken out (and marked as rougher)');
  const none = new MotionSource({ toWorld: () => null, onSample: (s) => got.push(s), target: null });
  none.handle({ acceleration: lin, accelerationIncludingGravity: { x: 0, y: g, z: 0 } });
  ok(got.length === 5, 'no orientation yet: nothing is passed on');
  eq(raw.state, 'unavailable', 'no DeviceMotionEvent (as here, in Node): unavailable');
  raw.permission = 'granted';
  eq(raw.state, 'off', 'allowed but not listening: off');
  raw.listening = true;
  eq(raw.state, 'on', 'listening with fresh readings: on');
  clock += 10;
  eq(raw.state, 'waiting', 'readings stopped: waiting');
}

// ---------------------------------------------------------------------------
// A synthetic fjord running east–west: water ~2 km wide, steep walls with
// uneven crests and a few gaps, bigger mountains beyond.
// ---------------------------------------------------------------------------
const O = { lat: 62.55, lon: 7.40 };
const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
const toXY = (lat, lon) => ({ x: (lon - O.lon) * kx, y: (lat - O.lat) * ky });
const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
const peaks = [];
{
  const rand = rng(11);
  while (peaks.length < 60) {
    const x = (rand() * 2 - 1) * 26000, y = (rand() * 2 - 1) * 26000;
    if (Math.abs(y) < 3500) continue;
    peaks.push({ x, y, h: 1000 + rand() * 900, r: 1200 + rand() * 1800 });
  }
}
function fjordXY(x, y) {
  const w = 1000 + 250 * Math.sin(x / 2600) + 120 * Math.sin(x / 830);
  const ay = Math.abs(y);
  if (ay < w) return 0;
  const side = y > 0 ? 1 : -1;
  let crest = 850 + 350 * Math.sin(x / 1900 + side) + 220 * Math.sin(x / 640 + 2 * side) + 120 * Math.sin(x / 270 + side);
  // gaps in the walls: side valleys
  const g1 = Math.exp(-(((x - 2600 * side) / 450) ** 2));
  const g2 = Math.exp(-(((x + 5200) / 380) ** 2));
  crest *= (1 - 0.85 * g1) * (1 - 0.7 * g2);
  let h = Math.min(crest, (ay - w) * 0.95);
  for (const p of peaks) {
    const r = Math.hypot(x - p.x, y - p.y);
    if (r < p.r) h = Math.max(h, p.h * (1 - r / p.r) + 300 * (r / p.r));
  }
  return Math.max(0, h);
}
const elev = (lat, lon) => { const p = toXY(lat, lon); return fjordXY(p.x, p.y); };
const store = { trySample: (la, lo) => elev(la, lo), ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };

// The boat, mid-fjord.
const T = toLL(900, -150);

console.log('terrain cloud — one read, every nearby skyline');
const cloud = await buildCloud(store, T.lat, T.lon, { radius: 30000 });
{
  ok(cloud.n === Math.round(360 / NOGPS.cloudAzStepDeg) && cloud.rayStart[cloud.n] === cloud.x.length, `${cloud.x.length.toLocaleString('en')} terrain points on ${cloud.n} rays`);
  const a = cloudXY(cloud, T.lat, T.lon);
  near(Math.hypot(a.x, a.y), 0, 0.5, 'the centre is (0, 0)');
  const q = cloudLatLon(cloud, 700, -300), qq = cloudXY(cloud, q.lat, q.lon);
  near(Math.hypot(qq.x - 700, qq.y + 300), 0, 0.5, 'sheet ↔ lat/lon round trip');
  near(groundAt(cloud, 0, 0), 0, 0.01, 'the boat floats at sea level');

  // Its skyline must match a full ray march from the same spots.
  for (const [label, ox, oy] of [['from the centre', 0, 0], ['from 800 m away', 650, 450]]) {
    const ll = cloudLatLon(cloud, ox, oy);
    const h = await computeHorizon(store, ll.lat, ll.lon, 30000, { fast: true, azStep: 0.1, eyeHeight: 2 });
    const az0 = 20, nB = 400, bd = 0.2;
    const sk = skylineFrom(cloud, ox, oy, groundAt(cloud, ox, oy) + 2, az0, nB, bd);
    let acc = 0, m = 0, worst = 0;
    for (let b = 0; b < nB; b++) {
      if (Number.isNaN(sk[b])) continue;
      const az = az0 + (b + 0.5) * bd;
      // the bin holds the highest point in its 0.2°: compare with the march's best in that span
      let ref = -Infinity;
      for (let t = 0; t <= 4; t++) ref = Math.max(ref, horizonAngleAt(h, az - bd / 2 + t * bd / 4));
      const e = Math.abs(sk[b] - ref);
      acc += e; m++; worst = Math.max(worst, e);
    }
    ok(m > nB * 0.95, `${label}: the window is covered (${m} of ${nB} steps)`);
    ok(acc / m < 0.12, `${label}: it agrees with a full ray march to ${(acc / m).toFixed(3)}° on average (worst ${worst.toFixed(2)}°)`);
  }
  const g = fillGaps(Float32Array.from([1, NaN, NaN, 4, NaN, NaN, NaN, NaN, NaN, 10]), 3);
  ok(g[1] === 2 && g[2] === 3 && Number.isNaN(g[5]), 'short holes are bridged, long ones left empty');
}

// ---------------------------------------------------------------------------
// The camera: a phone looking north-east from the boat, its compass 7° off,
// its picture 0.8° high and tilted 1.2°.
// ---------------------------------------------------------------------------
const truthH = await computeHorizon(store, T.lat, T.lon, 30000, { fast: true, azStep: 0.05, eyeHeight: 2 });
const CAM = { viewW: 390, viewH: 844, hfovDeg: 62 };
CAM.focal = (CAM.viewW / 2) / Math.tan(CAM.hfovDeg / 2 * geo.DEG);

/** A camera basis from heading, pitch and roll (degrees). */
function basisFor(heading, pitch, roll = 0) {
  const f = geo.dirFromAzEl(heading, pitch);
  const up = { x: 0, y: 0, z: 1 };
  const d = f.x * up.x + f.y * up.y + f.z * up.z;
  let u = { x: up.x - f.x * d, y: up.y - f.y * d, z: up.z - f.z * d };
  const n = Math.hypot(u.x, u.y, u.z); u = { x: u.x / n, y: u.y / n, z: u.z / n };
  let r = { x: f.y * u.z - f.z * u.y, y: f.z * u.x - f.x * u.z, z: f.x * u.y - f.y * u.x };
  const c = Math.cos(roll * geo.DEG), s = Math.sin(roll * geo.DEG);
  // roll: turn u and r about f
  const u2 = { x: u.x * c + r.x * s, y: u.y * c + r.y * s, z: u.z * c + r.z * s };
  const r2 = { x: r.x * c - u.x * s, y: r.y * c - u.y * s, z: r.z * c - u.z * s };
  return { f, u: u2, r: r2 };
}

/** Paint what the phone would see: sky above the true skyline, rock and water below. */
function paintFrame(trueBasis, W = 360) {
  const H = Math.round(W * CAM.viewH / CAM.viewW);
  const data = new Uint8ClampedArray(W * H * 4);
  const cam = { ...CAM, basis: trueBasis };
  for (let c = 0; c < W; c++) {
    for (let r = 0; r < H; r++) {
      const d = pixelDir(cam, W, H, c, r);
      const az = ((Math.atan2(d.x, d.y) / geo.DEG) + 360) % 360;
      const el = Math.asin(d.z) / geo.DEG;
      const sky = el > horizonAngleAt(truthH, az);
      const i = (r * W + c) * 4;
      if (sky) { data[i] = 150; data[i + 1] = 190; data[i + 2] = 235; }
      else { data[i] = 70; data[i + 1] = 74; data[i + 2] = 72; }
      data[i + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

const TRUE_HEADING = 35, ERR_H = 7, ERR_P = 0.8, ERR_R = 1.2;
const trueBasis = basisFor(TRUE_HEADING, 6, 0);
const phoneBasis = basisFor(TRUE_HEADING + ERR_H, 6 - ERR_P, -ERR_R);   // what the phone believes

console.log('reading the skyline — pixels ↔ directions');
let meas;
{
  const cam = { ...CAM, basis: trueBasis };
  const d = pixelDir(cam, 360, 779, 200, 300);
  const back = dirPixel(cam, 360, 779, Math.atan2(d.x, d.y) / geo.DEG, Math.asin(d.z) / geo.DEG);
  near(Math.hypot(back.col - 200, back.row - 300), 0, 1e-6, 'pixel → direction → pixel round trip');
  const mid = pixelDir(cam, 360, 779, 179.5, 389);
  near(((Math.atan2(mid.x, mid.y) / geo.DEG) + 360) % 360, TRUE_HEADING, 0.1, 'the middle of the picture is where the phone points');

  const img = paintFrame(trueBasis);
  const camPhone = { ...CAM, basis: phoneBasis };
  meas = await measureSkyline(img, camPhone, { top: 6, bottom: img.height - 8 });
  ok(meas.frac > 0.95, `the skyline is found across the picture (${(meas.frac * 100).toFixed(0)}% of columns)`);
  // through the true pose, the measured skyline lies on the true one
  const measTrue = await measureSkyline(img, cam, { top: 6, bottom: img.height - 8 });
  let acc = 0;
  for (let i = 0; i < measTrue.n; i++) acc += Math.abs(measTrue.el[i] - horizonAngleAt(truthH, measTrue.az[i]));
  ok(acc / measTrue.n < 0.12, `read through the true pose it sits on the true skyline (${(acc / measTrue.n).toFixed(3)}° off on average)`);

  // Snow on the tops, brighter than the sky: the classic edge finder takes
  // the snow's lower edge; the sky-walker does not.
  const snowy = paintFrame(trueBasis);
  {
    const W = snowy.width, H = snowy.height;
    for (let c = 0; c < W; c++) for (let r = 0; r < H; r++) {
      const d = pixelDir(cam, W, H, c, r);
      const az = ((Math.atan2(d.x, d.y) / geo.DEG) + 360) % 360;
      const el = Math.asin(d.z) / geo.DEG, top = horizonAngleAt(truthH, az);
      if (el <= top && el > top - 1.4 && top > 8) snowy.data.set([242, 244, 248, 255], (r * W + c) * 4);
    }
  }
  const err = (m) => { let a = 0; for (let i = 0; i < m.n; i++) a += Math.abs(m.el[i] - horizonAngleAt(truthH, m.az[i])); return a / m.n; };
  const bySky = await measureSkyline(snowy, cam, { top: 6, bottom: snowy.height - 8 }, detectors.sky);
  const byClassic = await measureSkyline(snowy, cam, { top: 6, bottom: snowy.height - 8 }, detectors.classic);
  ok(err(bySky) < 0.12 && bySky.frac > 0.95, `snow on the tops: the sky-walker keeps to the skyline (${err(bySky).toFixed(3)}° off on average)`);
  ok(err(byClassic) > 2 * err(bySky), `where the classic finder slips down to the snow line (${err(byClassic).toFixed(3)}°)`);

  let called = 0;
  registerDetector('test', (im, band) => { called++; return detectors.classic(im, band); });
  await measureSkyline(img, camPhone, { top: 6, bottom: img.height - 8 }, detectors.test);
  ok(called === 1, 'a detector can be swapped in by name (where an AI one would go)');
}

console.log('the camera contour — the green line beside the computed one');
{
  const camTrue = { ...CAM, basis: trueBasis };
  const img = paintFrame(trueBasis);
  const band = bandFromHorizon(truthH, camTrue, img.width, img.height);
  // where the true skyline crosses the middle column
  const midRow = dirPixel(camTrue, img.width, img.height, TRUE_HEADING, horizonAngleAt(truthH, TRUE_HEADING)).row;
  ok(band.top < midRow && midRow < band.bottom, `the search band (rows ${band.top}–${band.bottom}) holds the skyline (row ${midRow.toFixed(0)})`);
  near(headingOf(trueBasis), TRUE_HEADING, 1e-6, 'the camera heading from its pose');

  const seen = await measureSkyline(img, camTrue, band);
  const same = agreement(seen, truthH);
  ok(same.shape < 0.1 && Math.abs(same.offset) < 0.1, `seen from where the contour was computed, the lines agree (shape ${same.shape.toFixed(2)}°, offset ${same.offset.toFixed(2)}°)`);

  // The phone's compass 7° off: the same shape, shifted.
  const tilted = await measureSkyline(img, { ...CAM, basis: basisFor(TRUE_HEADING + ERR_H, 6, 0) }, band);
  const turned = agreement(tilted, truthH);
  ok(turned.shape > same.shape, `a compass 7° off pulls the lines apart (${turned.shape.toFixed(2)}° in shape, ${turned.offset.toFixed(2)}° up or down)`);

  // The contour computed 600 m from where the picture was taken: the near
  // ridges and the far ones fall out of step.
  const off = toLL(900 - 450, -150 + 380);
  const hOff = await computeHorizon(store, off.lat, off.lon, 30000, { fast: true, azStep: 0.1, eyeHeight: 2 });
  const moved = agreement(seen, hOff);
  ok(moved.shape > 0.2 && moved.shape > 4 * same.shape, `computed 600 m away, the shapes differ (${moved.shape.toFixed(2)}° against ${same.shape.toFixed(2)}°)`);

  // The reader, as the app runs it.
  let clock = 0;
  const api = { now: () => clock, horizon: () => truthH, invalidate: () => {},
    camera: () => ({ image: img, basis: trueBasis, focal: CAM.focal, viewW: CAM.viewW, viewH: CAM.viewH }) };
  const cc = new CameraContour(api);
  const r = await cc.read();
  ok(r && r.frac > 0.9 && cc.fresh(), `one reading: the skyline across ${(r.frac * 100).toFixed(0)}% of the picture`);
  ok(r.agree && r.agree.shape < 0.1, 'and it knows the lines agree');
  const az0 = r.az[10];
  cc.turn(5);
  near(((r.az[10] - az0 + 540) % 360) - 180, 5, 1e-4, 'a compass correction turns the reading in hand with the view');
  clock = 10;
  ok(!cc.fresh(), 'an old reading is not drawn');
  cc.visible = false;
  ok(await cc.read() === null, 'switched off and not needed for a fix: no picture is taken');
  cc.wanted = true;
  ok(await cc.read() !== null, 'needed for a fix: read even when not shown');
  const blind = new CameraContour({ ...api, camera: () => null });
  ok(await blind.read() === null, 'no camera view: no reading');

  // Drawing: one unbroken line, with a dark edge under it; a gap breaks it.
  const calls = { stroke: 0, lineTo: 0 };
  const ctx = { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() { calls.lineTo++; }, stroke() { calls.stroke++; } };
  const P = (d) => ({ x: Math.atan2(d.x, d.y) * 300, y: -Math.asin(d.z) * 300 });
  ok(drawContour(ctx, P, r, geo.dirFromAzEl) === 1 && calls.stroke === 2, 'drawn as one line, over a dark edge');
  const keep = [...r.az.keys()].filter(i => i < 100 || i > 160);
  const gapped = { n: keep.length, az: Float32Array.from(keep, i => r.az[i]), el: Float32Array.from(keep, i => r.el[i]) };
  ok(drawContour(ctx, P, gapped, geo.dirFromAzEl) === 2, 'where no skyline was found, the line breaks');
}

console.log('finding the boat — 600 m off, compass 7° off, picture tilted');
{
  // Dead reckoning put us here: 450 m west, 380 m north of the truth.
  const prior = { x: -450, y: 380, cov: [[300 * 300, 0], [0, 300 * 300]] };
  const m = await matchSkyline({ cloud, meas, prior, eye: 2 });
  ok(m.ok, `a confident fix (${m.reason ?? 'ok'}; fit ${m.cost?.toFixed(3)}°, ${Math.round((m.inlierFrac ?? 0) * 100)}% of the skyline agrees, runner-up ${m.runnerUp?.toFixed(2)}× worse)`);
  const err = Math.hypot(m.x, m.y);
  // (the camera's skyline here comes from the full march, which reads the land close by every 10 m;
  // the cloud the fix is found in, every 20 m: the fix lands within its own 1σ or so of the boat)
  ok(err < 60, `within ${err.toFixed(0)} m of the boat (searched ${m.radius.toFixed(0)} m around the guess, ${m.evaluated} places, ${m.ms} ms)`);
  near(m.headingOffset, -ERR_H, 0.7, 'and it finds the compass error');
  near(m.pitchOffset, -ERR_P, 0.3, 'and the picture\'s pitch error');
  const sig = Math.sqrt(Math.max(m.cov[0][0], m.cov[1][1]));
  ok(sig >= NOGPS.fixSigmaMinM && sig < 120, `with an honest uncertainty (${sig.toFixed(0)} m, 1σ)`);

  // Clouds over a fifth of the ridge: the fit must shrug them off.
  const cloudy = { ...meas, el: Float32Array.from(meas.el, (e, i) => (i > meas.n * 0.55 && i < meas.n * 0.75 ? e + 3 : e)) };
  const mc = await matchSkyline({ cloud, meas: cloudy, prior, eye: 2 });
  ok(mc.ok && Math.hypot(mc.x, mc.y) < 60, `with cloud over part of the ridge it still fixes (within ${Math.hypot(mc.x, mc.y).toFixed(0)} m)`);

  // Fed to the filter, the fix pulls the estimate in.
  const f = new TrackFilter({ lat: T.lat, lon: T.lon, sigmaM: 10 });
  const p0 = f.toXY(cloudLatLon(cloud, prior.x, prior.y).lat, cloudLatLon(cloud, prior.x, prior.y).lon);
  f.s[0] = p0.x; f.s[1] = p0.y; f.P[0][0] = f.P[1][1] = 300 * 300;
  const fixLL = cloudLatLon(cloud, m.x, m.y), fx = f.toXY(fixLL.lat, fixLL.lon);
  const r = f.update(fx.x, fx.y, m.cov);
  ok(r.accepted && Math.hypot(f.position.x, f.position.y) < 45, `the tracked position moves to within ${Math.hypot(f.position.x, f.position.y).toFixed(0)} m of the boat`);
}

console.log('refusing to guess');
{
  // A featureless view: open sea and a flat, distant coast.
  const flat = { trySample: (la, lo) => { const p = toXY(la, lo); return p.y > 20000 ? 40 : 0; }, ensure: async () => {} };
  const fc = await buildCloud(flat, T.lat, T.lon, { radius: 30000 });
  const fh = await computeHorizon(flat, T.lat, T.lon, 30000, { fast: true, azStep: 0.1, eyeHeight: 2 });
  const az = [], el = [], s = [];
  for (let k = 0; k < 300; k++) { const a = 5 + k * 0.2; az.push(a); el.push(horizonAngleAt(fh, a)); s.push(a - 35); }
  const fm = { az: Float32Array.from(az), el: Float32Array.from(el), s: Float32Array.from(s), n: 300, frac: 1 };
  const m = await matchSkyline({ cloud: fc, meas: fm, prior: { x: 0, y: 0, cov: [[200 * 200, 0], [0, 200 * 200]] }, eye: 2 });
  ok(!m.ok || Math.sqrt(Math.max(m.cov[0][0], m.cov[1][1])) > 150,
    `a flat horizon gives no confident fix (${m.ok ? 'only a vague one' : m.reason})`);
  const none = await matchSkyline({ cloud, meas: { az: new Float32Array(0), el: new Float32Array(0), s: new Float32Array(0), n: 0, frac: 0 }, prior: { x: 0, y: 0, cov: [[1e4, 0], [0, 1e4]] } });
  ok(!none.ok && none.reason === 'no-skyline', 'no skyline in the picture: no fix');
  const fit = fitAt(new Float32Array(10).fill(NaN), 0, 0.2, meas, 0);
  ok(fit === null, 'no prediction to compare with: no score');
}

// ---------------------------------------------------------------------------
console.log('the tracker — under way at 5 kn, found by itself');
{
  const { NoGpsTracker, REASONS } = await import('../js/nogps/track.js');
  let clock = 5000;
  const moves = [], corrections = [];
  let held = null, gpsCb = null, cam = null;
  const S0 = toLL(-2200, 60);                       // the start, mid-fjord to the west
  const api = {
    store, now: () => clock, position: () => S0, heading: () => 90, eyeHeight: () => 2,
    camera: () => cam, horizon: () => null,
    moveView: (lat, lon) => moves.push({ lat, lon }),
    holdGps: (on) => { held = on; },
    onGps: (cb) => { gpsCb = cb; return () => { gpsCb = null; }; },
    correctHeading: (d) => corrections.push(d),
    invalidate: () => {}, toast: () => {},
  };
  const tr = new NoGpsTracker(api);
  tr.contour.stop();                                 // the readings are handed in below
  ok(!('setSpeed' in tr) && !('setCourse' in tr), 'there is no speed or course to enter');
  ok(tr.start(), 'starts from the known position');
  ok(held === true, 'and holds GPS back');
  const r0 = await tr.fix();
  ok(!r0.ok && r0.reason === 'camera' && REASONS.camera.length > 10, 'no camera: no fix, with a reason in words');

  // The truth: already under way at 5 kn on 085 (the tracker starts at
  // rest). The phone looks north-east, its compass 5° high; its motion
  // sensor feels nothing (she is steady) but reads a small offset, and noise.
  const vt = { e: 5 * KN * Math.sin(85 * geo.DEG), n: 5 * KN * Math.cos(85 * geo.DEG) };
  const p0 = toXY(S0.lat, S0.lon);
  const truthCloud = await buildCloud(store, S0.lat, S0.lon, { radius: 30000 });
  const COMPASS = 5;
  const reading = (x, y, at) => {
    const c = cloudXY(truthCloud, toLL(x, y).lat, toLL(x, y).lon);
    const sky = skylineFrom(truthCloud, c.x, c.y, 2, 10, 300, 0.2);
    const az = [], el = [], s = [];
    for (let b = 0; b < 300; b++) {
      if (Number.isNaN(sky[b])) continue;
      az.push(10 + (b + 0.5) * 0.2 + COMPASS); el.push(sky[b]); s.push((b - 150) * 0.2);
    }
    return { az: Float32Array.from(az), el: Float32Array.from(el), s: Float32Array.from(s), n: az.length, frac: az.length / 300, t: at };
  };
  cam = { basis: basisFor(40 + COMPASS, 6, 0), focal: CAM.focal, viewW: CAM.viewW, viewH: CAM.viewH };
  const rand = rng(21);
  const t0 = clock;
  let fixes = 0, firstFixAt = null;
  const DUR = 120;
  for (let t = 1; t <= DUR; t++) {
    clock = t0 + t;
    for (let k = 0; k < 50; k++) tr.window.add({ e: 0.015 + 0.05 * gauss(rand), n: -0.01 + 0.05 * gauss(rand) });
    if (t % 2 === 0) tr.contour.latest = reading(p0.x + vt.e * t, p0.y + vt.n * t, clock);
    tr.tick();
    if (tr.pending) {
      await tr.pending;
      tr.pending = null;
      if (tr.lastFix?.ok) { fixes++; firstFixAt ??= t; }
    }
  }
  const truth = toLL(p0.x + vt.e * DUR, p0.y + vt.n * DUR);
  const st = tr.status();
  const err = geo.haversine(st.here.lat, st.here.lon, truth.lat, truth.lon);
  const run = geo.haversine(S0.lat, S0.lon, truth.lat, truth.lon);
  ok(fixes >= 8 && firstFixAt <= 4, `it fixed itself ${fixes} times in ${DUR} s, the first after ${firstFixAt} s`);
  ok(err < 50, `after ${DUR} s under way (${run.toFixed(0)} m run) it is ${err.toFixed(0)} m from the boat — without fixes it would be ${run.toFixed(0)} m`);
  near(st.speedKn, 5, 1.2, 'it found the speed by itself');
  ok(Math.abs(((st.courseDeg - 85 + 540) % 360) - 180) < 15, `and the course (${st.courseDeg.toFixed(0)}°)`);
  ok(st.speedKnown && st.speedSigmaKn < 2.5, `and says how sure it is of the speed (±${st.speedSigmaKn.toFixed(1)} kn)`);
  near(corrections[0], -COMPASS, 0.6, 'the first fix measured the compass error');
  ok(moves.length >= 3, `the contour moved along with her (${moves.length} times)`);

  // GPS as an answer key.
  tr.setCompare(true);
  gpsCb?.({ lat: truth.lat, lon: truth.lon, accuracy: 5 });
  const ge = tr.gpsError();
  ok(ge != null && ge < 60, `compared with GPS it is ${ge?.toFixed(0)} m off`);
  const ov = tr.overlay();
  ok(ov.track.length > 5 && ov.fixes.length === fixes && ov.ellipse.a > 0 && ov.gps, 'the maps get the track, the fixes, the uncertainty and GPS');
  const log = JSON.parse(tr.exportLog());
  const kinds = new Set(log.rows.map(row => row.kind));
  ok(['start', 'track', 'fix'].every(k => kinds.has(k)), `the log holds every kind of event (${[...kinds].join(', ')})`);
  ok(log.rows.some(row => row.kind === 'track' && row.accel && Number.isFinite(row.speedKn)), 'with the motion readings and the speed');
  tr.stop();
  ok(held === false && !tr.running, 'stopping hands the position back to GPS');
  tr.dispose();
  ok(gpsCb === null, 'and switching off lets go of GPS entirely');
}

console.log('drawing on the maps');
{
  const { ellipsePoints } = await import('../js/nogps/overlay.js');
  const pts = ellipsePoints(62.5, 7.5, { a: 300, b: 100, angle: 90 }, 1, 4);
  const d0 = geo.haversine(62.5, 7.5, pts[0].lat, pts[0].lon), b0 = geo.bearing(62.5, 7.5, pts[0].lat, pts[0].lon);
  near(d0, 300, 1, 'the ellipse reaches a along its axis');
  near(b0, 90, 0.5, 'which points the way the filter says (east here)');
  near(geo.haversine(62.5, 7.5, pts[1].lat, pts[1].lon), 100, 1, 'and b across it');
  const two = ellipsePoints(62.5, 7.5, { a: 300, b: 100, angle: 90 }, 2, 4);
  near(geo.haversine(62.5, 7.5, two[0].lat, two[0].lon), 600, 2, 'the 2σ ellipse is twice the size');
}

console.log(`\nNOGPS: ${pass} checks passed`);
