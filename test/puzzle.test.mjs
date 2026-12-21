// Tests for Align's puzzle: the line between sky and land in a camera
// picture and the candidates under its first step (js/skyfinder.js
// skyLine), the terrain's skyline slid over it for every turn within ±45°
// like a puzzle piece (puzzleMatch) — with trees, clouds above the ridge,
// haze, a flat sea and a skyline that repeats — the precise fit after it
// (fitToLine), the angles each column of the picture looks at (align.js
// seenAngles, turnBasis), and the skyline as it shows when haze hides the
// far ridges (horizon.js skylineWithin).
// Run from the project root:  node test/puzzle.test.mjs
import assert from 'node:assert/strict';
import { makeFrame, drawnSkyline, rng } from './fixtures/skyframes.mjs';
import { fitToLine, pickLine, predicted, puzzleMatch, skyLine } from '../js/skyfinder.js';
import { seenAngles, turnBasis } from '../js/align.js';
import { apparentAngle, computeHorizon, sampleHorizon, skylineWithin } from '../js/horizon.js';
import { DEG, destPoint, dirFromAzEl, haversine, headingFromBasis, pitchFromBasis, angDiff } from '../js/geo.js';
import { projectDir } from '../js/renderer.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const W = 320, H = 600, PPD = 10.6;

/** Share of columns where the line (or any candidate) lies within tol rows of the real skyline. */
function onRidge(line, truth, { any = false, tol = 1.5 } = {}) {
  let n = 0;
  const K = line.cand?.k ?? 1;
  for (let x = 0; x < line.y.length; x++) {
    if (!any) { if (Math.abs(line.y[x] - truth(x)) <= tol) n++; continue; }
    for (let j = 0; j < K; j++) if (Math.abs(line.cand.y[x * K + j] - truth(x)) <= tol) { n++; break; }
  }
  return n / line.y.length;
}

console.log('skyfinder.js — the line between sky and land');
{
  let worst = 1, landAsTrees = 0, ms = 0, n = 0;
  for (const o of [{}, { snow: 0.55 }, { sky: 'sunset' }, { sky: 'haze', haze: 0.7 }, { sky: 'overcast', snow: 0.55 }]) {
    for (const seed of [1, 2, 3]) {
      const { img, truth } = makeFrame({ W, H, seed, ...o });
      const t0 = performance.now();
      const line = skyLine(img, { r0: 60, r1: 480 });
      ms += performance.now() - t0; n++;
      worst = Math.min(worst, onRidge(line, truth));
      let trees = 0;
      for (let x = 0; x < W; x++) trees += line.tree[x];
      landAsTrees = Math.max(landAsTrees, trees / W);
    }
  }
  ok(worst > 0.95, `clear, snow, sunset, haze, grey snow: the first step down from the sky is the ridge in ${(100 * worst).toFixed(0)}% of columns or more`);
  ok(landAsTrees < 0.05, `and a smooth or rugged ridge is not taken for trees (at most ${(100 * landAsTrees).toFixed(1)}% of columns)`);
  ok(ms / n < 40, `quick: ${(ms / n).toFixed(1)} ms for a ${W}×${H} picture`);
}
{
  // trees in front: their tops zigzag over the ridge, and say so
  let flagged = 0, tops = 0, ridgeTrees = 0, ridge = 0;
  for (const seed of [1, 2, 3]) {
    const { img, truth } = makeFrame({ W, H, seed, trees: 0.3 });
    const line = skyLine(img, { r0: 60, r1: 480 });
    for (let x = 0; x < W; x++) {
      const e = line.y[x] - truth(x);
      if (e < -3) { tops++; flagged += line.tree[x]; } else if (Math.abs(e) <= 1.5) { ridge++; ridgeTrees += line.tree[x]; }
    }
  }
  ok(flagged / tops > 0.95, `where the line runs over tree tops, it is marked as trees (${(100 * flagged / tops).toFixed(0)}% of ${tops} columns)`);
  ok(ridgeTrees / ridge < 0.25, `where it runs on the ridge between them, mostly as land (${(100 * ridgeTrees / ridge).toFixed(0)}% marked as trees, beside trees)`);
}
{
  // clouds: the first step can be a cloud's top or base — the ridge is then one of the candidates below it
  for (const [name, o, need] of [['clouds behind the ridge', { clouds: 7 }, 0.7], ['cloud bases floating above it', { bottoms: 5 }, 0.85],
    ['a storm', { sky: 'overcast', clouds: 6, bottoms: 3, snow: 0.4, trees: 0.08, noise: 7 }, 0.75]]) {
    let first = 1, any = 1;
    for (const seed of [1, 2, 3, 4]) {
      const { img, truth } = makeFrame({ W, H, seed, ...o });
      const line = skyLine(img, { r0: 60, r1: 480 });
      first = Math.min(first, onRidge(line, truth));
      any = Math.min(any, onRidge(line, truth, { any: true }));
    }
    ok(any > need && any > first, `${name}: the ridge is among the candidates in ${(100 * any).toFixed(0)}% of columns or more (the first step alone: ${(100 * first).toFixed(0)}%)`);
  }
}
{
  // a sky-detection model plugged in: its map decides, to a fraction of a row
  const { img, truth } = makeFrame({ W, H, seed: 5, clouds: 7 });
  const sky = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) sky[y * W + x] = Math.min(1, Math.max(0, truth(x) - y));
  const line = skyLine(img, { r0: 60, r1: 480, sky });
  let worst = 0;
  for (let x = 0; x < W; x++) worst = Math.max(worst, Math.abs(line.y[x] - truth(x)));
  ok(worst < 0.6, `with a sky model's map (clouds count as sky), the line is the ridge everywhere, to ${worst.toFixed(2)} rows`);
}

console.log('align.js — where each column looks');
{
  const base = (heading, pitch) => {
    const f = dirFromAzEl(heading, pitch), up = { x: 0, y: 0, z: 1 };
    const k = f.x * up.x + f.y * up.y + f.z * up.z;
    let u = { x: up.x - k * f.x, y: up.y - k * f.y, z: up.z - k * f.z };
    const l = Math.hypot(u.x, u.y, u.z);
    u = { x: u.x / l, y: u.y / l, z: u.z / l };
    return { f, u, r: { x: f.y * u.z - f.z * u.y, y: f.z * u.x - f.x * u.z, z: f.x * u.y - f.y * u.x } };
  };
  const b = base(123, 4);
  const t = turnBasis(b, 17.5, -2.25);
  ok(Math.abs(angDiff(headingFromBasis(t.f, t.u), 140.5)) < 1e-9 && Math.abs(pitchFromBasis(t.f) - 1.75) < 1e-9,
    'turnBasis: 17.5° further round and 2.25° lower, exactly');
  const dot = (a, c) => a.x * c.x + a.y * c.y + a.z * c.z;
  ok(Math.abs(dot(t.f, t.u)) < 1e-12 && Math.abs(dot(t.f, t.r)) < 1e-12 && Math.abs(dot(t.u, t.r)) < 1e-12 && Math.abs(dot(t.f, t.f) - 1) < 1e-12,
    'and still square and unit');
  // seenAngles is the renderer's projection run backwards (a phone 390 × 844, 67° tall, analysed 320 wide)
  const vw = 390, vh = 844, focal = (vh / 2) / Math.tan(33.5 * DEG), Wa = 320, k = Wa / vw;
  const r = rng(7), y = new Float32Array(Wa).fill(NaN);
  for (let x = 0; x < Wa; x += 3) y[x] = 100 + r() * 500;
  const cy = new Float32Array(Wa * 2).fill(NaN);
  for (let x = 0; x < Wa; x++) { cy[x * 2] = y[x]; cy[x * 2 + 1] = y[x] + 40; }
  const seen = seenAngles({ y, tree: new Uint8Array(Wa), cand: { k: 2, y: cy } }, Wa, b, focal, vw, vh);
  let worst = 0, candSame = true;
  for (let x = 0; x < Wa; x += 3) {
    const p = projectDir(dirFromAzEl(seen.az[x], seen.el[x]), b, focal, vw, vh);
    worst = Math.max(worst, Math.abs(p.x * k - 0.5 - x), Math.abs(p.y * k - y[x]));
    if (seen.cand.az[x * 2] !== seen.az[x] || seen.cand.el[x * 2] !== seen.el[x] || !(seen.cand.el[x * 2 + 1] < seen.el[x])) candSame = false;
  }
  ok(worst < 1e-3, `seenAngles: each column's bearing and elevation project back onto its pixel (to ${worst.toExponential(1)} px)`);
  ok(candSame, 'and its candidates too: the first is the line itself, the ones below lie lower');
}

console.log('skyfinder.js — the puzzle: the skyline slid over the line');

/**
 * A skyline, in degrees of elevation by bearing (for bearings 0–360°, not
 * joined up at north): long ridges, peaks, finer detail — no two stretches
 * alike, as hills are.
 */
function ridgeFn(seed, lift = 2) {
  const r = rng(seed);
  const waves = Array.from({ length: 7 }, (_, i) => ({ a: (0.35 + r() * 0.8) / (1 + 0.6 * i), f: (2 + r() * 4) * (i + 1), ph: r() * 6.28 }));
  const peaks = Array.from({ length: 14 }, () => ({ az: r() * 360, h: 0.5 + r() * 2.2, w: 1.2 + r() * 5 }));
  return (az) => {
    let e = lift;
    for (const w of waves) e += w.a * Math.sin(w.f * az * DEG + w.ph);
    for (const p of peaks) { const d = ((az - p.az + 540) % 360) - 180; e += p.h * Math.exp(-(d * d) / (2 * p.w * p.w)); }
    return e;
  };
}

/**
 * What a camera with the compass d° out and the tilt e° out says it sees of
 * a skyline: for each of W columns a bearing and elevation (its own, off by
 * d and e), with trees (their tops standing above the ridge, marked),
 * junk (a cloud taken for land, not marked) and clouds over the ridge (the
 * first candidates, the ridge below them as a later one when k allows).
 */
function observe(prof, { d = 0, e = 0, camAz = 150, ppd = 8.6, noise = 0.03, seed = 1, trees = 0, junk = 0, clouds = 0, k = 1 } = {}) {
  const r = rng(seed * 31 + 7);
  const az = new Float32Array(W), el = new Float32Array(W), tree = new Uint8Array(W);
  const cand = { k, az: new Float32Array(W * k).fill(NaN), el: new Float32Array(W * k).fill(NaN) };
  // runs of columns: what stands in front of the ridge there
  const kind = new Array(W).fill('land');
  for (const [what, share] of [['tree', trees], ['junk', junk], ['cloud', clouds]]) {
    let covered = 0;
    while (covered < share * W) {
      const x0 = Math.floor(r() * W), len = 4 + Math.floor(r() * 20);
      for (let x = x0; x < Math.min(W, x0 + len); x++) if (kind[x] === 'land') { kind[x] = what; covered++; }
    }
  }
  for (let x = 0; x < W; x++) {
    az[x] = camAz + (x + 0.5 - W / 2) / ppd;
    const ridge = prof(az[x] + d) - e + (r() - 0.5) * 2 * noise;
    const steps = kind[x] === 'tree' ? [ridge + 0.4 + r() * 1.6]
      : kind[x] === 'junk' ? [ridge + 1.5 + r() * 3.5]
      : kind[x] === 'cloud' ? [ridge + 3 + r() * 3, ridge + 1 + r() * 1.5, ridge]
      : [ridge];
    tree[x] = kind[x] === 'tree' ? 1 : 0;
    el[x] = steps[0];
    for (let j = 0; j < Math.min(k, steps.length); j++) { cand.az[x * k + j] = az[x]; cand.el[x * k + j] = steps[j]; }
  }
  return { az, el, tree, cand: k > 1 ? cand : undefined };
}
const sure = (m) => m && m.score >= 0.35 && m.distinct <= 0.7;
{
  const prof = ridgeFn(2);
  let worstYaw = 0, worstTilt = 0, all = true, ms = 0, n = 0;
  for (const d of [-40, -25, -11, -3, 0, 6, 18, 33, 40]) for (const e of [-2.5, 0, 1.5]) {
    const t0 = performance.now();
    const m = puzzleMatch(observe(prof, { d, e, seed: d + 50 }), [{ id: 'all', at: prof }]);
    ms += performance.now() - t0; n++;
    if (!sure(m)) { all = false; continue; }
    worstYaw = Math.max(worstYaw, Math.abs(m.yawDeg - d));
    worstTilt = Math.max(worstTilt, Math.abs(m.pitchDeg - e));
  }
  ok(all && worstYaw < 0.15 && worstTilt < 0.1,
    `the compass 40° out either way and the tilt 2.5°: the turn found to ${worstYaw.toFixed(3)}°, the tilt to ${worstTilt.toFixed(3)}°, every time sure`);
  ok(ms / n < 15, `quick: ${(ms / n).toFixed(1)} ms over ±45°`);
}
{
  // trees: their tops hide the ridge, and never count against a skyline lower than them
  const prof = ridgeFn(4);
  let worst = 0, all = true;
  for (const d of [-30, -8, 12, 37]) {
    const m = puzzleMatch(observe(prof, { d, e: 1, trees: 0.35, junk: 0.1, seed: d + 9 }), [{ id: 'all', at: prof }]);
    if (!sure(m)) { all = false; continue; }
    worst = Math.max(worst, Math.abs(m.yawDeg - d));
  }
  ok(all && worst < 0.2, `a third of the line trees, a tenth clouds taken for land: still found, to ${worst.toFixed(3)}°`);
}
{
  // clouds over the ridge in half the picture: the first step is a cloud there; with candidates the ridge is found
  const prof = ridgeFn(5);
  let withC = 0, without = 0, wrong = 0, n = 0;
  for (const d of [-35, -12, 7, 29]) {
    n++;
    const m5 = puzzleMatch(observe(prof, { d, e: -1, clouds: 0.75, k: 5, seed: d + 3 }), [{ id: 'all', at: prof }]);
    const m1 = puzzleMatch(observe(prof, { d, e: -1, clouds: 0.75, k: 1, seed: d + 3 }), [{ id: 'all', at: prof }]);
    if (sure(m5)) { if (Math.abs(m5.yawDeg - d) < 0.2) withC++; else wrong++; }
    if (sure(m1)) { if (Math.abs(m1.yawDeg - d) < 0.2) without++; else wrong++; }
  }
  ok(withC === n && without < n && wrong === 0, `cloud over three quarters of the ridge: found every time by the candidates under it (the first step alone: ${without} of ${n}), never wrong`);
}
{
  // haze: the far ridge does not show; the nearer skyline does, and is chosen
  const far = ridgeFn(6, 2.6), near = ridgeFn(7, 0.7);
  const full = (az) => Math.max(far(az), near(az));
  const profiles = [{ id: 'all', at: full, bias: 0 }, { id: '6 km', at: near, bias: 0.03 }];
  const hazy = puzzleMatch(observe(near, { d: 21, e: 0.5 }), profiles);
  const clear = puzzleMatch(observe(full, { d: 21, e: 0.5 }), profiles);
  ok(sure(hazy) && hazy.profile === '6 km' && Math.abs(hazy.yawDeg - 21) < 0.15,
    `in haze the nearer skyline is the one seen: chosen (${hazy.profile}), the turn to ${Math.abs(hazy.yawDeg - 21).toFixed(3)}°`);
  ok(sure(clear) && clear.profile === 'all' && Math.abs(clear.yawDeg - 21) < 0.15, 'on a clear day the full one');
}
{
  // a flat sea horizon tells the tilt but not the turn; a skyline that repeats cannot be placed
  const flat = () => -0.05;
  const m = puzzleMatch(observe(flat, { d: 14, e: 1.2 }), [{ id: 'all', at: flat }]);
  ok(m && m.shape < 0.2 && Math.abs(m.pitchDeg - 1.2) < 0.1, `a flat sea: “no shape” (${m.shape.toFixed(3)}), so no turn is taken from it — but the tilt is right (${m.pitchDeg.toFixed(2)}°)`);
  const comb = (az) => 1 + 1.2 * Math.sin(30 * az * DEG);           // the same hill every 12°
  const c = puzzleMatch(observe(comb, { d: 9, e: 0 }), [{ id: 'all', at: comb }]);
  ok(c && c.distinct > 0.7, `the same hill every 12°: as good a fit one hill over (rival ${c.distinct.toFixed(2)} of the best), so not sure`);
}
{
  // part of the skyline not known (beyond what was computed): the rest decides
  const prof = ridgeFn(8);
  const holey = (az) => (az > 168 && az < 178 ? NaN : prof(az));
  const m = puzzleMatch(observe(prof, { d: 19, e: -0.7 }), [{ id: 'all', at: holey }]);
  ok(sure(m) && Math.abs(m.yawDeg - 19) < 0.15, `a quarter of the view over unknown skyline: found from the rest (${Math.abs(m.yawDeg - 19).toFixed(3)}°)`);
  const o = observe(prof, {});
  o.tree.fill(1);
  ok(puzzleMatch(o, [{ id: 'all', at: prof }]) === null, 'nothing but trees: no answer at all');
}

console.log('skyfinder.js — the precise fit after it');
{
  // cloud bases floating above the ridge, the drawn line a little off: the candidate that fits is taken, not the cloud
  let worst = 0, sureN = 0, n = 0, picked = 1;
  for (const [o, seeds] of [[{ bottoms: 5 }, [1, 2, 4]], [{ clouds: 7 }, [1, 3, 4]], [{}, [1, 2]], [{ trees: 0.15 }, [3]]]) {
    for (const seed of seeds) for (const [yaw, pitch] of [[1.2, 0.5], [-2.5, -0.8]]) {
      const { img, truth } = makeFrame({ W, H, seed, ...o });
      const ext = Math.round(6 * PPD) + 4;
      const d = drawnSkyline(truth, W, ext, yaw * PPD, pitch * PPD, { seed: seed * 5 + 1 });
      const f = fitToLine(skyLine(img, { r0: 60, r1: 480 }), predicted(d.y, d.w, ext), PPD, { maxShiftDeg: 4 });
      n++;
      if (!f.yawOk) continue;
      sureN++;
      worst = Math.max(worst, Math.abs(f.yawDeg - yaw));
      let on = 0, land = 0;
      for (let x = 0; x < W; x++) if (Number.isFinite(f.matched.y[x]) && !f.matched.tree[x]) { land++; if (Math.abs(f.matched.y[x] - truth(x)) <= 1.5) on++; }
      picked = Math.min(picked, on / land);
    }
  }
  ok(sureN >= n - 1 && worst < 0.4, `clouds above the ridge, trees, clear: sure in ${sureN} of ${n}, the turn to ${worst.toFixed(2)}° at worst`);
  ok(picked > 0.7, `the line as matched runs on the ridge in ${(100 * picked).toFixed(0)}% of its land columns or more`);
}
{
  // the fit alone: a ridge 3° round from where it is drawn, cloud bases above it
  const { img, truth } = makeFrame({ W, H, seed: 2, bottoms: 5 });
  const ext = Math.round(6 * PPD) + 4;
  const d = drawnSkyline(truth, W, ext, -3 * PPD, 0.6 * PPD, { seed: 3 });
  const line = skyLine(img, { r0: 60, r1: 480 });
  const f = fitToLine(line, predicted(d.y, d.w, ext), PPD, { maxShiftDeg: 4 });
  const firstOnly = fitToLine({ y: line.y, tree: line.tree, score: line.score }, predicted(d.y, d.w, ext), PPD, { maxShiftDeg: 4 });
  ok(f.yawOk && Math.abs(f.yawDeg + 3) < 0.25 && Math.abs(f.pitchDeg - 0.6) < 0.15,
    `drawn 3° round and 0.6° low, under cloud bases: put right (${f.yawDeg.toFixed(2)}°, ${f.pitchDeg.toFixed(2)}°; the first step alone ${firstOnly.yawOk ? `was sure of ${firstOnly.yawDeg.toFixed(2)}°` : `was not sure (${firstOnly.reason})`})`);
  const flat = fitToLine(line, predicted(d.y, d.w, ext), PPD, { maxShiftDeg: 4, featureless: true });
  ok(flat.ok && !flat.yawOk && flat.reason === 'featureless', 'told the skyline has no shape to speak of: the tilt, not the turn');
  const treesOnly = { y: line.y, tree: new Uint8Array(W).fill(1), score: line.score };
  ok(fitToLine(treesOnly, predicted(d.y, d.w, ext), PPD).reason === 'covered', 'all trees: “covered”');
  // pickLine on its own: the candidate nearest where the skyline is drawn, within reach
  const pk = pickLine(line, (x) => truth(x) + 0.5, 6);
  let on = 0, land = 0;
  for (let x = 0; x < W; x++) if (Number.isFinite(pk.y[x])) { land++; if (Math.abs(pk.y[x] - truth(x)) <= 1.5) on++; }
  ok(on / land > 0.85, `pickLine takes the candidate nearest the drawn skyline: on the ridge in ${(100 * on / land).toFixed(0)}% of columns (most of the rest have no ridge among their candidates)`);
}

console.log('horizon.js — the skyline haze leaves');
{
  // a hill 5 km north (300 m) in front of a mountain 15 km north (2500 m), the observer at 20 m
  const OBS = { lat: 62.0, lon: 7.0 };
  const hill = destPoint(OBS.lat, OBS.lon, 5000, 0), mtn = destPoint(OBS.lat, OBS.lon, 15000, 0);
  const elevAt = (lat, lon) => {
    const a = haversine(lat, lon, hill.lat, hill.lon), b = haversine(lat, lon, mtn.lat, mtn.lon);
    return Math.max(20, a < 900 ? 300 * (1 - a / 900) : 0, b < 4000 ? 2500 * (1 - b / 4000) : 0);
  };
  const store = { trySample: elevAt, ensure: async () => {}, sample: async (la, lo) => elevAt(la, lo) };
  const h = await computeHorizon(store, OBS.lat, OBS.lon, 30000, { fast: true });
  const near = skylineWithin(h, 10000);
  const all = skylineWithin(h, 1e9);
  const north = sampleHorizon(h, 0).angle, northNear = sampleHorizon(near, 0).angle;
  const hillAngle = apparentAngle(300, h.obsElev, 5000);
  ok(north > northNear + 1, `looking north: the mountain behind (${north.toFixed(2)}°), and within 10 km only the hill (${northNear.toFixed(2)}°)`);
  ok(Math.abs(northNear - hillAngle) < 0.3, `which stands where it should (${hillAngle.toFixed(2)}°)`);
  let same = 0;
  for (let i = 0; i < h.n; i++) same = Math.max(same, Math.abs(all.skyline[i] - h.skyline[i]));
  ok(same < 1e-6 && near.maxDist === 10000, `with everything within reach it is the full skyline (to ${same.toExponential(1)}°); its reach says 10 km`);
}

console.log(`\nPUZZLE: ${pass} checks passed`);
