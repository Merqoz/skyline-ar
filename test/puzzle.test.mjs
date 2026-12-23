// Tests for Align's puzzle: the line between sky and land in a camera
// picture and the candidates under its first step (js/skyfinder.js
// skyLine), the terrain's skyline slid over it for every turn within ±45°
// like a puzzle piece (puzzleMatch) — with trees, clouds above the ridge,
// haze, a flat sea and a skyline that repeats — the precise fit after it
// (fitToLine), the angles each column of the picture looks at (align.js
// seenAngles, turnBasis), the skyline as it shows when haze hides the
// far ridges (horizon.js skylineWithin), and — when nothing fits near —
// the search all the way round and over the scale (pickScaled), on a
// made-up fjord (fixtures/fjord.mjs) — and, when two places fit about as
// well at a glance, each looked at closely (choosePuzzle) — and how much
// the camera's own line rises and falls (align.js lineRelief).
// Run from the project root:  node test/puzzle.test.mjs
import assert from 'node:assert/strict';
import { makeFrame, drawnSkyline, rng } from './fixtures/skyframes.mjs';
import { choosePuzzle, distWeight, fitPose, fitPoseFull, fitToLine, pickLine, pickScaled, predicted, puzzleMatch, skyLine } from '../js/skyfinder.js';
import { drawnRows, lineRelief, seenAngles, turnBasis } from '../js/align.js';
import { VIEW, basisFor as fjordBasis, focalOf, horizonAt, picture } from './fixtures/fjord.mjs';
import { apparentAngle, computeHorizon, sampleHorizon, skylineWithin } from '../js/horizon.js';
import { DEG, destPoint, dirFromAzEl, haversine, headingFromBasis, pitchFromBasis, angDiff } from '../js/geo.js';
import { projectDir, projectSkylinePoints } from '../js/renderer.js';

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
  // A near hill drawn 1.5° round and 0.8° low — what 5–8 m of GPS error does to a hill 300 m away —
  // across 60% of the view, the far ridge right beside it: weighed by distance, the far ridge decides.
  ok(distWeight(300) < 0.1 && Math.abs(distWeight(1000) - 0.5) < 1e-9 && distWeight(15000) > 0.99,
    `how much a skyline counts by its distance: ${distWeight(300).toFixed(2)} at 300 m, 0.5 at 1 km, ${distWeight(15000).toFixed(3)} at 15 km`);
  const far = ridgeFn(9, 2.0);
  let worstW = 0, worstP = Infinity, sureW = 0, sureWrongP = 0;
  for (const d of [-23, 6, 31]) {
    const lo = 150 - 18.6 + d, hi = lo + 0.6 * 37.2;
    const hill = (az) => 3.2 + 1.1 * Math.sin(((az - lo) / (hi - lo)) * Math.PI) + 0.4 * Math.sin((az - lo) * 0.9);
    const isNear = (az) => az > lo && az < hi;
    const drawn = (az) => (isNear(az) ? hill(az) : far(az));
    const seen = (az) => (isNear(az - 1.5) ? hill(az - 1.5) - 0.8 : isNear(az) ? hill(lo + 1e-6) - 0.8 : far(az));
    const obs = observe(seen, { d, e: 0.6, seed: d + 3 });
    const plain = puzzleMatch(obs, [{ id: 'all', at: drawn }]);
    const weighed = puzzleMatch(obs, [{ id: 'all', at: drawn, dist: (az) => (isNear(az) ? 300 : 15000) }]);
    worstW = Math.max(worstW, Math.abs(weighed.yawDeg - d));
    worstP = Math.min(worstP, Math.abs(plain.yawDeg - d));
    if (sure(weighed)) sureW++;
    if (sure(plain) && Math.abs(plain.yawDeg - d) > 1) sureWrongP++;
  }
  ok(worstW < 0.1 && sureW >= 2, `a near hill drawn 1.5° out over most of the view: the far ridge sets the turn, to ${worstW.toFixed(2)}° (sure in ${sureW} of 3)`);
  ok(worstP > 1 && sureWrongP >= 1, `counted like the far ridge, the near hill pulls it ${worstP.toFixed(1)}° off or more — once even sure of it`);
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

console.log('skyfinder.js — two places alike at a glance, each looked at closely');
{
  // choosePuzzle on its own: what each candidate's precise fit came to, made up
  const fits = new Map();
  const fitAt = (c) => fits.get(c.yawDeg);
  const pz = (peaks) => ({ yawDeg: 10, pitchDeg: 0.5, score: 0.6, profile: 'all', peaks });
  const fit = (o) => ({ ok: true, yawDeg: 0, rollDeg: 0.3, sharp: 0.5, ...o });
  fits.set(10, fit({ sharp: 0.40 })); fits.set(-33, fit({ sharp: 0.70, yawDeg: 0.2 }));
  let ch = choosePuzzle(pz([{ yawDeg: -33, pitchDeg: 0.4, score: 0.55, profile: 'all' }]), fitAt);
  ok(ch.cand.yawDeg === -33 && Math.abs(ch.distinct - (0.6 * 0.4) / (0.55 * 0.7)) < 1e-9 && ch.tried.length === 2 && ch.tried[1].yawDeg === -33.2,
    `the rival that fits to a pixel wins over the best at a glance (value ${ch.value.toFixed(3)}; the other ${ch.distinct.toFixed(2)} of it), and says where its fit put it (${ch.tried[1].yawDeg}°)`);
  fits.set(-33, fit({ sharp: 0.9, ok: false })); fits.set(25, fit({ sharp: 0.9, rollDeg: 4 }));
  ch = choosePuzzle(pz([{ yawDeg: -33, score: 0.55 }, { yawDeg: 25, score: 0.5 }]), fitAt);
  ok(ch.cand.yawDeg === 10 && ch.distinct === 0, 'fits that do not hold — not ok, or tipped 4° — are no rivals');
  fits.set(12.5, fit({ sharp: 0.38, yawDeg: 2.3 }));
  ch = choosePuzzle(pz([{ yawDeg: 12.5, score: 0.5 }]), fitAt);
  ok(ch.cand.yawDeg === 10 && ch.distinct === 0, 'a peak the precise fit brings to the same turn is the same answer, not a rival');
  fits.set(10, fit({ ok: false }));
  ch = choosePuzzle(pz([{ yawDeg: 12.5, score: 0.5 }]), (c) => (c.yawDeg === 10 ? fits.get(10) : fit({ ok: false })));
  ok(ch.cand.yawDeg === 10 && ch.distinct === 1 && ch.value === 0, 'nothing holds: the best at a glance, and no answer to trust (distinct 1)');
  let asked = 0;
  choosePuzzle(pz([{ yawDeg: 1, score: 0.5 }, { yawDeg: 2, score: 0.4 }, { yawDeg: 3, score: 0.35 }, { yawDeg: 4, score: 0.29 }]), (c) => { asked++; return fit({ yawDeg: c.yawDeg }); });
  ok(asked === 4, `the best and its peaks over half its score, three at most: ${asked} fits`);
}
{
  // Two ranges 43° apart, alike at a glance — the same broad hump — told apart only by their tops. The line
  // sees the right one, with a third of its columns strays (window bars' tops, a lamp's reflection).
  const Wl = 320, cyl = 300, ppd = 8.6, camAz = 80;
  const hump = (az, c, w, h) => { const t = (az - c) / w; return Math.abs(t) < 1 ? h * Math.cos(t * Math.PI / 2) ** 2 : 0; };
  const prof = (az) => -0.05 + hump(az, 100, 13, 2.2) + 0.45 * Math.sin((az - 100) * 1.9) * hump(az, 100, 13, 1)
    + hump(az, 57, 13, 2.2) + 0.45 * Math.sin((az - 57) * 1.3 + 2) * hump(az, 57, 13, 1);
  const r = rng(7), d = 20, e = 0.6;
  const az = new Float32Array(Wl), el = new Float32Array(Wl), tree = new Uint8Array(Wl), y = new Float32Array(Wl);
  for (let x = 0; x < Wl; x++) {
    az[x] = camAz + (x + 0.5 - Wl / 2) / ppd;
    el[x] = prof(az[x] + d) - e + (r() - 0.5) * 0.12 + (r() < 0.35 ? 0.6 + r() * 2.5 : 0);
    y[x] = cyl - el[x] * ppd;
  }
  const m = puzzleMatch({ az, el, tree }, [{ id: 'all', at: prof }]);
  const look = m.peaks.find(p => Math.abs(p.yawDeg + 23) < 1);
  ok(m.distinct > 0.7 && look && Math.abs(look.pitchDeg - e) < 0.3 && look.profile === 'all',
    `at a glance the look-alike 43° round fits about as well (${look?.score.toFixed(2)} against ${m.score.toFixed(2)}: “two places fit about as well”); the puzzle names it among its peaks, with its own tilt`);
  const line = { y, tree, score: new Float32Array(Wl).fill(1) };
  const fitAt = (c) => {
    const fine = 3, ext = Math.ceil((fine + 1) * ppd) + 4;
    const dy = new Float32Array(Wl + 2 * ext), dw = new Float32Array(Wl + 2 * ext).fill(1);
    for (let i = 0; i < dy.length; i++) dy[i] = cyl - (prof(camAz + (i - ext + 0.5 - Wl / 2) / ppd + c.yawDeg) - c.pitchDeg) * ppd;
    return fitToLine(line, predicted(dy, dw, ext), ppd, { maxShiftDeg: fine });
  };
  const right = fitAt({ yawDeg: d, pitchDeg: e }), alike = fitAt(look);
  ok(right.sharp > alike.sharp + 0.1 && right.coverage > 0.4 && alike.ok,
    `close up the right one fits to a pixel or so (sharp ${right.sharp.toFixed(2)}), the look-alike only loosely (${alike.sharp.toFixed(2)}), though both “fit”`);
  const ch = choosePuzzle(m, fitAt);
  ok(Math.abs(ch.cand.yawDeg - d) < 0.3 && ch.distinct <= 0.65,
    `each looked at closely, the right one stands out (${ch.cand.yawDeg.toFixed(2)}°, the look-alike ${ch.distinct.toFixed(2)} of it)`);
}

console.log('skyfinder.js — the fuller fit: the zoom, and where you stand');
{
  // A made-up world: near hills 150–750 m off on the left, a far ridge 3–15 km off on the right. One
  // camera draws it from where the app thinks you are; the true one stands 6 m east, 4 m south and
  // 3 m higher, sees 5% narrower, and is turned 1.2° and tilted 0.5°.
  const R2D = 180 / Math.PI, D2R = Math.PI / 180;
  const Wf = 320, Hf = 600, ppd = 10, f = ppd * R2D, cxf = (Wf - 1) / 2, cyf = Hf / 2, ext = 80, hd = 40;
  const world = (a) => {
    const t = a - hd, isNear = t < 2 && t > -26;
    const d = isNear ? 450 + 300 * Math.sin((t + 26) * 0.21) : 9000 + 6000 * Math.sin(t * 0.13);
    const el = isNear ? 2.6 + 0.9 * Math.sin(t * 0.7) + 0.5 * Math.sin(t * 1.9) : 1.8 + 0.8 * Math.sin(t * 0.45) + 0.35 * Math.sin(t * 1.3 + 1);
    return { d, z: d * Math.tan(el * D2R) };
  };
  const look = ({ E = 0, N = 0, U = 0, yaw = 0, pitch = 0, zf = 1, ext: e = 0 }) => {
    const n = Wf + 2 * e, y = new Float32Array(n).fill(NaN);
    const geo = { d: new Float32Array(n).fill(NaN), az: new Float32Array(n).fill(NaN), el: new Float32Array(n).fill(NaN) };
    const pts = [];
    for (let a = hd - 40; a <= hd + 40; a += 0.02) {
      const w = world(a), X = w.d * Math.sin(a * D2R) - E, Y = w.d * Math.cos(a * D2R) - N, Z = w.z - U;
      const a2 = Math.atan2(X, Y) * R2D, dd = Math.hypot(X, Y), e2 = Math.atan2(Z, dd) * R2D, da = (a2 - (hd + yaw)) * D2R;
      if (Math.abs(da) > 1.2) continue;
      pts.push({ x: cxf + zf * f * Math.tan(da), y: cyf - zf * f * (Math.tan(e2 * D2R) / Math.cos(da)) + zf * f * Math.tan(pitch * D2R), d: dd, az: a2, el: e2 });
    }
    pts.sort((p, q) => p.x - q.x);
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      for (let c = Math.ceil(p.x + e); c <= Math.floor(q.x + e); c++) {
        if (c < 0 || c >= n) continue;
        const v = p.y + (q.y - p.y) * ((c - e - p.x) / (q.x - p.x || 1));
        if (!(v >= y[c])) { y[c] = v; geo.d[c] = p.d; geo.az[c] = p.az; geo.el[c] = p.el; }
      }
    }
    return { y, geo };
  };
  const drawn = look({ ext });
  const pred = predicted(drawn.y, Float32Array.from(drawn.geo.d, d => (Number.isFinite(d) ? distWeight(d) : 0)), ext, drawn.geo);
  const conf = new Float32Array(Wf).fill(1), opts = { cy: cyf, sigmaPosM: 10, sigmaUpM: 6, sigmaZoom: 0.08 };
  const all = fitPoseFull(look({ E: 6, N: -4, U: 3, yaw: 1.2, pitch: 0.5, zf: 1.05 }).y, conf, pred, ppd, 0, 0, opts);
  const plain = fitPose(look({ E: 6, N: -4, U: 3, yaw: 1.2, pitch: 0.5, zf: 1.05 }).y, conf, pred, ppd, 0, 0, { iters: 10 });
  ok(Math.abs(-all.s / ppd - 1.2) < 0.06 && Math.abs(all.p / ppd - 0.5) < 0.03 && Math.abs(all.z - 1.05) < 0.006,
    `all at once: the turn to ${Math.abs(-all.s / ppd - 1.2).toFixed(3)}°, the tilt to ${Math.abs(all.p / ppd - 0.5).toFixed(3)}°, the zoom ${all.z.toFixed(4)} (truly 1.05)`);
  ok(Math.hypot(all.E - 6, all.N + 4) < 2 && Math.abs(all.U - 3) < 0.5 && all.nearCols > 60,
    `and where you stand: ${all.E.toFixed(1)} m east, ${(-all.N).toFixed(1)} m south, ${all.U.toFixed(1)} m up (truly 6, 4, 3), told by ${all.nearCols} columns of near hills`);
  ok(all.rmsDeg < 0.6 * plain.rmsDeg && Math.abs(-plain.s / ppd - 1.2) > 0.2,
    `the fit left over ${all.rmsDeg.toFixed(3)}°, against ${plain.rmsDeg.toFixed(3)}° turning, tilting and rolling alone — which also got the turn ${Math.abs(-plain.s / ppd - 1.2).toFixed(2)}° wrong`);
  let worst = 0;
  for (const t of [{ zf: 1.05 }, { U: 3 }, { E: 6 }, { N: -4 }]) {
    const r = fitPoseFull(look(t).y, conf, pred, ppd, 0, 0, opts);
    worst = Math.max(worst, Math.abs(r.z - (t.zf ?? 1)) * 100, Math.abs(r.U - (t.U ?? 0)), Math.hypot(r.E - (t.E ?? 0), r.N - (t.N ?? 0)) / 2);
  }
  ok(worst < 1, 'each alone is found, and does not leak into the others (zoom to 1%, height to 1 m, place to 2 m)');
  // nothing beyond 1.5 km: no zoom to be had, but still a fit; nothing near: where you stand stays as GPS says
  const nearOnly = predicted(drawn.y, pred.w, ext, { ...drawn.geo, d: drawn.geo.d.map(d => Math.min(d, 1200)) });
  const rn = fitPoseFull(look({ yaw: 0.3 }).y, conf, nearOnly, ppd, 0, 0, opts);
  ok(rn && Math.abs(-rn.s / ppd - 0.3) < 0.05 && rn.z === 1 && rn.sigmaZoom === Infinity, 'only hills close by: no zoom is measured, the turn still is');
  const farOnly = predicted(drawn.y, pred.w.map(() => 1), ext, { ...drawn.geo, d: drawn.geo.d.map(d => Math.max(d, 8000)) });
  const rf = fitPoseFull(look({ yaw: 0.3, zf: 1.03 }).y, conf, farOnly, ppd, 0, 0, opts);
  ok(Math.abs(rf.z - 1.03) < 0.004 && rf.nearCols === 0 && Math.hypot(rf.E, rf.N) < 3,
    `only far ridges: the zoom (${rf.z.toFixed(4)}), and no near hill to tell where you stand — it stays near what GPS says (${Math.hypot(rf.E, rf.N).toFixed(1)} m)`);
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

console.log('skyfinder.js — when nothing fits near: all the way round, and over the scale');
{
  // pickScaled on its own: answers at five scales, as the puzzle gives them
  const ans = (yawDeg, score, rival = 0.3, rivalYawDeg = 90) => ({ yawDeg, pitchDeg: 0.4, score, rival, rivalYawDeg });
  const five = (f) => [1, 0.92, 1.08, 0.85, 1.17].map(s => ({ s, m: f(s) }));
  // the true turn 120°, scored best at the right scale (0.92 here); off scale the best turn moves a little
  const clean = pickScaled(five((s) => ans(120 + 12 * Math.log(s / 0.95), 0.95 - 30 * Math.log(s / 0.95) ** 2)), { spanDeg: 17 });
  ok(clean.ok && Math.abs(clean.yawDeg - (120 + 12 * Math.log(0.92 / 0.95))) < 1e-9,
    `the best of five scales wins, and the same place at the other scales (its turn moved by the scale) is no rival (distinct ${clean.distinct.toFixed(2)})`);
  ok(clean.s > 0.92 && clean.s < 1 && Math.abs(clean.s - 0.95) < 0.01, `the scale is found between the steps tried (${clean.s.toFixed(3)}, truly 0.95)`);
  const two = pickScaled(five((s) => (s === 1.08 ? ans(-60, 0.9) : ans(120, s === 1 ? 0.93 : 0.8))), { spanDeg: 17 });
  ok(!two.ok && two.reason === 'ambiguous' && Math.round(two.rivalYawDeg) === -60,
    `another place nearly as good at another scale is a rival: refused (${two.reason}; the rival at ${two.rivalYawDeg}°)`);
  const weak = pickScaled(five(() => ans(10, 0.4, 0.1)));
  ok(!weak.ok && weak.reason === 'weak', 'all round, a best that fits less than two thirds of the land is not enough');
  ok(pickScaled(five(() => null)).reason === 'covered', 'no land to go on at any scale: nothing to say');
  const tie = pickScaled([{ s: 1, m: ans(30, 0.9) }, { s: 1.08, m: ans(30.5, 0.902) }]);
  ok(tie.ok && tie.at === 1, 'a tie goes to the lines as they are (scale 1)');

  // A skyline that repeats every 90°: round the circle, four places fit as well — refused.
  const ridge = (az) => 2 + 1.2 * Math.sin((az * 4) * DEG) + 0.6 * Math.sin((az * 12) * DEG + 1);
  const obs = { az: new Float32Array(200), el: new Float32Array(200), tree: new Uint8Array(200) };
  for (let i = 0; i < 200; i++) { obs.az[i] = 40 + i * 0.15; obs.el[i] = ridge(40 + i * 0.15 - 70); }
  const periodic = pickScaled([{ s: 1, m: puzzleMatch(obs, [{ id: 'all', at: ridge }], { yawRange: 180, pitchRange: 4, columns: 120 }) }]);
  ok(!periodic.ok && periodic.reason === 'ambiguous', `a skyline that repeats every 90°: four turns fit as well, so it is refused (distinct ${periodic.distinct.toFixed(2)})`);

  // The fjord: a phone held upright, its compass 137° out and its camera 10% narrower than the lines are drawn.
  const h = await horizonAt(-15000, -3000);
  const prof = { id: 'all', at: (az) => sampleHorizon(h, az).angle, dist: (az) => sampleHorizon(h, az).dist };
  const fA = focalOf(67), k = VIEW.W / VIEW.vw, halfFov = Math.atan((VIEW.vw / 2) / fA) / DEG;
  let elHi = -90, elLo = 90;
  for (let a = 0; a < 360; a += 0.5) { const e = sampleHorizon(h, a).angle; elHi = Math.max(elHi, e); elLo = Math.min(elLo, e); }
  /** Align's search: the line once, the puzzle at each scale round ±yawRange, the best picked; then the fine fit there. */
  const search = (img, seen, pitch, yawRange = 180) => {
    const rowOf = (el) => (VIEW.vh / 2 - fA * Math.tan((el - pitch) * DEG)) * k;
    const line = skyLine(img, { r0: Math.max(VIEW.H * 0.03, rowOf(pitch + 1.2 * (elHi - pitch) + 9)), r1: Math.min(VIEW.H * 0.97, rowOf(pitch + 1.2 * (elLo - pitch) - 7)) });
    const res = [1, 0.92, 1.08, 0.85, 1.17].map(sc => ({ s: sc, m: puzzleMatch(seenAngles(line, VIEW.W, seen, fA / sc, VIEW.vw, VIEW.vh), [prof], { yawRange, pitchRange: 4, columns: 120 }) }));
    const pick = pickScaled(res, { spanDeg: halfFov, minScore: yawRange >= 180 ? 0.65 : 0.5 });
    if (!pick.ok) return { pick };
    const focal = fA / pick.s, ppd = focal * DEG * k, ext = Math.ceil(5 * ppd) + 4;
    const rows = drawnRows(projectSkylinePoints(h, turnBasis(seen, pick.yawDeg, 0), focal, VIEW.vw, VIEW.vh, 5), VIEW.vw, VIEW.W, ext);
    const fit = fitToLine(line, predicted(rows.y, rows.w, ext, rows.geo), ppd, { maxShiftDeg: 4, full: { cy: VIEW.H / 2, sigmaZoom: 0.06, sigmaPosM: 0.01, sigmaUpM: 0.01 } });
    const fov0 = 2 * Math.atan(Math.tan(33.5 * DEG) * pick.s) / DEG;
    return { pick, fit, turn: angDiff(pick.yawDeg - fit.yawDeg, 0), fov: 2 * Math.atan(Math.tan((fov0 / 2) * DEG) / fit.z) / DEG };
  };
  const fovTrue = 67 * 0.9, sTrue = Math.tan((fovTrue / 2) * DEG) / Math.tan(33.5 * DEG);
  for (const [wname, weather] of [['clear', {}], ['under clouds', { clouds: 6, bottoms: 3 }]]) {
    const img = picture(h, fjordBasis(310, 2), fovTrue, weather, 3);
    const t0 = performance.now();
    const r = search(img, turnBasis(fjordBasis(310, 2.3), 137, 0), 2);
    const ms = performance.now() - t0;
    ok(r.pick.ok && Math.abs(angDiff(r.pick.yawDeg, -137)) < 1 && Math.abs(r.pick.s / sTrue - 1) < 0.05,
      `${wname}: turned all the way round at five scales, it finds the skyline 137° from where the compass says (${(-r.pick.yawDeg).toFixed(2)}°) and the scale near enough (${r.pick.s.toFixed(3)}, truly ${sTrue.toFixed(3)}; score ${r.pick.score.toFixed(2)}, rival ${r.pick.distinct.toFixed(2)}; ${ms.toFixed(0)} ms in all)`);
    ok(r.fit.yawOk && Math.abs(angDiff(r.turn, -137)) < 0.15 && Math.abs(r.fov / fovTrue - 1) < 0.01 && r.fit.zoomVif < 100,
      `the usual fine fit there pins the turn (${(-r.turn).toFixed(3)}°) and, the zoom told apart from a turn and a tilt (inflation ${r.fit.zoomVif.toFixed(1)}), the field of view (${r.fov.toFixed(2)}°, truly ${fovTrue.toFixed(2)}°)`);
  }
  // Auto scale switched on: the compass right, the camera 15% narrower — the search over ±45° and the scale finds it
  {
    const fv = 67 * 0.85, img = picture(h, fjordBasis(310, 2), fv, {}, 5);
    const r = search(img, fjordBasis(310, 2), 2, 45);
    ok(r.pick.ok && Math.abs(r.pick.yawDeg) < 0.5 && Math.abs(r.fov / fv - 1) < 0.01,
      `the lines 15% too wide, the compass right: the search over the scale finds it (${r.fov.toFixed(2)}°, truly ${fv.toFixed(2)}°)`);
  }
  // Along a smooth wall the zoom cannot be told from a turn and a tilt: a clean picture gives a small sigmaZoom
  // all the same, and the inflation says not to trust it (Align then leaves the scale alone).
  {
    const img = picture(h, fjordBasis(250, 2), fovTrue, {}, 3);
    const line = skyLine(img, { r0: 20, r1: VIEW.H * 0.97 });
    const focal = fA / 0.92, ppd = focal * DEG * k, ext = Math.ceil(5 * ppd) + 4;
    const rows = drawnRows(projectSkylinePoints(h, fjordBasis(250, 2), focal, VIEW.vw, VIEW.vh, 5), VIEW.vw, VIEW.W, ext);
    const fit = fitToLine(line, predicted(rows.y, rows.w, ext, rows.geo), ppd, { maxShiftDeg: 4, full: { cy: VIEW.H / 2, sigmaZoom: 0.06, sigmaPosM: 0.01, sigmaUpM: 0.01 } });
    ok(fit.zoomVif > 1000 && Math.abs(fit.z - 0.92 / sTrue) > 0.02,
      `a smooth wall 3 km off: the zoom found (${fit.z.toFixed(3)}, truly ${(0.92 / sTrue).toFixed(3)}) is not to be trusted, and the fit says so (inflation ${Math.round(fit.zoomVif)}, though σ ${fit.sigmaZoom.toFixed(4)})`);
  }
}

{
  // How much the camera's own line rises and falls (lineRelief): a wide look that fits only loosely within reach
  // counts as a miss — and three of them a search all the way round — when the camera sees a skyline with shape
  const Wl = 320, ppd = 10.6, wob = (x) => (((x * 7919) % 5) - 2) * 0.25;
  const lineOf = (fy, tree = () => 0) => ({ y: Float32Array.from({ length: Wl }, (_, x) => fy(x)), tree: Uint8Array.from({ length: Wl }, (_, x) => tree(x)) });
  const sea = lineOf((x) => 200 + 0.06 * x + wob(x));
  ok(lineRelief(sea, ppd) < 0.2, `a sea horizon, the phone rolled 3.4°, small wobbles: no shape (${lineRelief(sea, ppd).toFixed(2)}°) — the roll is taken off`);
  const hills = lineOf((x) => 200 + 0.06 * x - ppd * (1.5 * Math.sin(x / 40) + 0.8 * Math.sin(x / 13)) + wob(x));
  ok(lineRelief(hills, ppd) >= 2.5, `mountains rising and falling 1.5° and 0.8°: ${lineRelief(hills, ppd).toFixed(2)}° of shape`);
  const trees = lineOf((x) => 200 + wob(x) - (x % 40 < 12 ? 30 : 0), (x) => (x % 40 < 12 ? 1 : 0));
  ok(lineRelief(trees, ppd) < 0.2, `a flat coast under trees 3° tall: the trees are left out (${lineRelief(trees, ppd).toFixed(2)}°)`);
  const few = lineOf((x) => (x < 8 ? 100 + 20 * x : NaN));
  ok(lineRelief(few, ppd) === 0 && lineRelief(null, ppd) === 0, 'eight points of line, or none: no shape to speak of');
  const hz = await horizonAt(-15000, -3000), fA = focalOf(67), pp = fA * DEG * (VIEW.W / VIEW.vw);
  const at = (hd) => lineRelief(skyLine(picture(hz, fjordBasis(hd, 2), 67, {}, 5), { r0: 20, r1: VIEW.H * 0.97 }), pp);
  ok(at(0) >= 1.5 && at(250) < 0.3, `on the made-up fjord, up the fjord: ${at(0).toFixed(1)}° of shape; at the smooth wall 3 km off: ${at(250).toFixed(2)}°`);
}

console.log(`\nPUZZLE: ${pass} checks passed`);
