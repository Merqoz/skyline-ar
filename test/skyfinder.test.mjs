// Tests for finding the real skyline in a camera picture (js/skyfinder.js)
// and for Align by itself's filter (js/align.js), on made-up pictures with
// a skyline and a compass error we know: clear sky, clouds behind the ridge
// and floating just above it, low cloud in front, snow on blue and on grey
// skies, haze, trees, a sunset, dusk, a storm — and a flat sea horizon,
// which tells the tilt but never the turn. Each picture goes the way Align
// takes it: the line between sky and land (skyLine), then the precise fit
// with its own small puzzle over the compass error (fitToLine).
import assert from 'node:assert/strict';
import { makeFrame, drawnSkyline } from './fixtures/skyframes.mjs';
import { edgeMap, fitPose, fitToLine, predicted, skyLine } from '../js/skyfinder.js';
import { AlignFilter, drawnRows } from '../js/align.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const W = 320, H = 600, PPD = 10.6, S = Math.round(15 * PPD);

/** Align's way with one picture: the line between sky and land near the drawn skyline, then the fit over ±13°. */
function match(img, pred, ppd, w) {
  let lo = Infinity, hi = -Infinity;
  for (let x = 0; x < w; x++) { const y = pred.at(x); if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); } }
  const line = skyLine(img, { r0: Math.max(2, lo - 4 * ppd - 20), r1: Math.min(img.height - 3, hi + 4 * ppd + 20) });
  return fitToLine(line, pred, ppd, { maxShiftDeg: 13 });
}

function run(o, seed, yawDeg, pitchDeg, { w = W, h = H, ppd = PPD, post } = {}) {
  let { img, truth } = makeFrame({ W: w, H: h, seed, ...o });
  if (post) img = post(img);
  const ext = Math.round(15 * ppd) + 4;
  const d = drawnSkyline(truth, w, ext, yawDeg * ppd, pitchDeg * ppd, { seed: seed * 5 + yawDeg });
  const t0 = performance.now();
  const r = match(img, predicted(d.y, d.w, ext), ppd, w);
  return { r, ms: performance.now() - t0, truth, img };
}

console.log('skyfinder.js — the pieces');
{
  // a sharp step from sky to rock scores near 1; nothing else scores much
  const { img, truth } = makeFrame({ W: 120, H: 200, seed: 3, base: 100, noise: 2 });
  const map = edgeMap(img, 40, 160);
  let atEdge = 0, elsewhere = 0, n = 0;
  for (let x = 10; x < 110; x++) {
    const b = Math.round(truth(x)) - 1;
    let best = 0;
    for (let k = b - 1; k <= b + 1; k++) best = Math.max(best, map.E[(k - map.b0) * 120 + x]);
    atEdge += best;
    for (let k = map.b0; k <= map.b1; k += 7) if (Math.abs(k - b) > 6) { elsewhere += map.E[(k - map.b0) * 120 + x]; n++; }
  }
  ok(atEdge / 100 > 0.6 && elsewhere / n < 0.12, `the skyline scores high (${(atEdge / 100).toFixed(2)}), the rest of the picture low (${(elsewhere / n).toFixed(2)})`);

  // the line between sky and land lies on the real edge
  const line = skyLine(img, { r0: 40, r1: 160 });
  let worst = 0, found = 0;
  for (let x = 2; x < 118; x++) if (Number.isFinite(line.y[x])) { found++; worst = Math.max(worst, Math.abs(line.y[x] - truth(x))); }
  ok(found > 110 && worst < 1.6, `the line between sky and land found in ${found} of 116 columns, on the real skyline to within ${worst.toFixed(2)} rows`);

  // the fit recovers a known turn, tilt and roll exactly
  const yc = new Float32Array(400), wc = new Float32Array(400).fill(1);
  for (let i = 0; i < 400; i++) yc[i] = 150 + 30 * Math.sin((i - 40) / 23) + 9 * Math.sin((i - 40) / 7);
  const pred = predicted(yc, wc, 40);
  const ym = new Float32Array(320), conf = new Float32Array(320).fill(1);
  for (let x = 0; x < 320; x++) ym[x] = pred.at(x - 12.3) + 6.5 + 0.01 * (x - 159.5);
  const f = fitPose(ym, conf, pred, 10, 10, 5);
  ok(Math.abs(f.s - 12.3) < 0.05 && Math.abs(f.p - 6.5) < 0.05 && Math.abs(f.q - 0.01) < 0.001, `turn ${f.s.toFixed(2)}, tilt ${f.p.toFixed(2)}, roll ${f.q.toFixed(4)} recovered`);
}

console.log('skyfinder.js — made-up pictures');
const SCEN = {
  clear: {}, clouds: { clouds: 7 }, 'cloud bases above the ridge': { bottoms: 5 },
  snow: { snow: 0.55 }, 'snow under grey sky': { sky: 'overcast', snow: 0.55 },
  haze: { sky: 'haze', haze: 0.7 }, trees: { trees: 0.15 }, sunset: { sky: 'sunset' },
  'low cloud in front': { fog: 0.25, sky: 'overcast' },
  storm: { sky: 'overcast', clouds: 6, bottoms: 3, snow: 0.4, trees: 0.08, noise: 7 },
};
let allGood = 0, allBad = 0, total = 0, time = 0;
for (const [name, o] of Object.entries(SCEN)) {
  let good = 0, bad = 0, n = 0;
  for (const seed of [1, 2]) for (const [yaw, pitch] of [[-9, -1.5], [11, 2]]) {
    const { r, ms } = run(o, seed, yaw, pitch);
    n++; time += ms;
    if (r.yawOk) { const e = Math.abs(r.yawDeg - yaw); if (e < 0.4) good++; else if (e > 1) bad++; }
  }
  total += n; allGood += good; allBad += bad;
  // in the storm the first step is a cloud in every column and the ridge one candidate among several: it may
  // well say it is not sure — but never be sure of a wrong turn
  const need = name === 'storm' ? 1 : 3;
  ok(good >= need && bad === 0, `${name}: the turn found to within 0.4° in ${good} of ${n}${good < n ? ', the rest refused' : ''}`);
}
ok(allBad === 0, `never sure of a wrong turn (right in ${allGood} of ${total})`);
ok(time / total < 80, `quick: ${(time / total).toFixed(1)} ms a picture`);

console.log('skyfinder.js — pictures it was not tuned on');
{
  const dark = (img) => { const d = new Uint8ClampedArray(img.data); for (let i = 0; i < d.length; i++) if (i % 4 !== 3) d[i] *= 0.5; return { ...img, data: d }; };
  let good = 0, bad = 0, n = 0;
  for (const seed of [6, 7]) {
    for (const [o, extra] of [
      [{ sky: 'sunset', haze: 0.4 }, { post: dark }],                       // dusk
      [{ base: 150, snow: 0.5, clouds: 6 }, { w: 480, h: 270, ppd: 7.2 }],  // a phone held sideways
      [{ sky: 'overcast', snow: 0.7, base: 300 }, { ppd: 6.5 }],            // grey snow, zoomed out
    ]) {
      const yaw = seed === 6 ? -12 : 7;
      const { r } = run(o, seed, yaw, 1.2, extra);
      n++;
      if (r.yawOk) { const e = Math.abs(r.yawDeg - yaw); if (e < 0.4) good++; else if (e > 1) bad++; }
    }
  }
  ok(good >= n - 1 && bad === 0, `dusk, sideways, grey snow zoomed out: ${good} of ${n} right, none wrong`);
}

console.log('skyfinder.js — a flat sea horizon tells the tilt, not the turn');
{
  let claimed = 0, tilt = 0;
  for (const seed of [1, 2, 3]) {
    const { r } = run({ flat: true }, seed, 6, -1.5);
    if (r.yawOk) claimed++;
    if (r.ok) tilt = Math.max(tilt, Math.abs(r.pitchDeg + 1.5));
  }
  ok(claimed === 0, 'it never claims a turn from a flat horizon');
  ok(tilt < 0.2, `but levels to it: tilt within ${tilt.toFixed(2)}°`);
}

console.log('skyfinder.js — no skyline to be seen');
{
  const fog = { data: new Uint8ClampedArray(W * H * 4).fill(200), width: W, height: H };
  const d = drawnSkyline(() => 280, W, S + 4, 0, 0);
  const r = match(fog, predicted(d.y, d.w, S + 4), PPD, W);
  ok(!r.ok && !r.yawOk && ['covered', 'no-skyline'].includes(r.reason), `thick fog: nothing claimed (${r.reason})`);
}

console.log('align.js — Align by itself’s filter');
{
  const f = new AlignFilter({ q: 0.02, agree: 0.8 });
  ok(f.update(4.1, 0.04) === 'wait' && !f.locked, 'one measurement alone does not move it');
  ok(f.update(4.4, 0.04) === 'init' && f.locked && Math.abs(f.x - 4.25) < 1e-9, 'two that agree lock it');
  ok(f.update(12, 0.04) === 'reject' && Math.abs(f.x - 4.25) < 1e-9, 'a wild one is set aside');
  f.predict(1);
  ok(f.update(4.3, 0.04) === 'accept' && f.x > 4.25 && f.x < 4.3, 'an agreeing one nudges it');
  f.update(9.0, 0.04); f.update(9.2, 0.04);
  ok(f.update(9.1, 0.04) === 'reset' && Math.abs(f.x - 9.1) < 0.11, 'three wild ones that agree: the compass changed — start again from them');
  const g = new AlignFilter();
  g.update(1, 0.04); g.update(3, 0.04);
  ok(!g.locked, 'two that disagree do not lock it');
  g.reset(2, 0.3);
  ok(g.locked && g.x === 2, 'a drag or a snap sets it directly');
  // Align by itself's own: a first lock wants three in a row that agree
  const h3 = new AlignFilter({ initCount: 3 });
  ok(h3.update(5, 0.04) === 'wait' && h3.update(5.2, 0.04) === 'wait' && h3.update(5.1, 0.04) === 'init' && Math.abs(h3.x - 5.1) < 1e-9,
    'with a first lock of three, two agreeing are not yet enough; the third locks it');
  // put right by hand: wild ones that agree with each other never take it over
  const a = new AlignFilter();
  a.reset(1, 0.04); a.allowReset = false;
  for (let i = 0; i < 6; i++) a.update(4, 0.04);
  ok(a.locked && Math.abs(a.x - 1) < 1e-9, 'anchored, six wild ones that agree are set aside, not started again from');
  // following the phone's compass: nothing outside the band round it is taken — not to lock, not to start again from
  const b = new AlignFilter({ initCount: 3 });
  b.limit = { center: 0, half: 10 };
  const outs = [27, 27.2, 27.1].map(z => b.update(z, 0.04));
  ok(outs.every(v => v === 'outside') && !b.locked, `three agreeing fits 27° from the compass, beyond the band's ±10°: none taken (${outs.join(', ')})`);
  ok(b.update(6, 0.04) === 'wait' && b.update(6.2, 0.04) === 'wait' && b.update(6.1, 0.04) === 'init' && Math.abs(b.x - 6.1) < 1e-9,
    'three within the band lock it as before');
  for (const z of [-25, -25.1, -24.9]) b.update(z, 0.04);
  ok(b.locked && Math.abs(b.x - 6.1) < 1e-9 && !b.inGate(-25, 0.04), 'locked, three agreeing ones outside the band do not start it again from there');
  b.limit = { center: 175, half: 10 };
  ok(b.within(-178) && !b.within(150), 'the band is measured the short way round (175° ± 10° holds −178°, not 150°)');
}

console.log('align.js — the drawn skyline per column, wider than the picture');
{
  // a straight skyline over a 390-px view, read at 320 columns plus 20 either side
  const pts = [];
  for (let x = -60; x <= 450; x += 15) pts.push({ x, y: 300 + x * 0.1, dist: x < 100 ? 400 : 9000 });
  const { y, w } = drawnRows(pts, 390, 320, 20);
  const k = 320 / 390;
  ok(y.length === 360 && Math.abs(y[20] - 300 * k) < 0.01 && Math.abs(y[20 + 160] - (300 + 160 / k * 0.1) * k) < 0.02,
    'rows by column, scaled to the analysis picture');
  ok(Number.isFinite(y[0]) && Number.isFinite(y[359]), 'and beyond its edges, for sliding');
  ok(w[20] < 0.2 && w[300] > 0.95, `a near ridge weighs less than a far one (400 m: ${w[20].toFixed(2)}, 9 km: ${w[300].toFixed(2)})`);
  // each column also knows its ridge's distance, bearing and elevation — the bearing the short way across north
  const across = [{ x: 0, y: 100, dist: 900, az: 359.5, el: 2 }, { x: 390, y: 100, dist: 1100, az: 0.5, el: 4 }];
  const g = drawnRows(across, 390, 320, 0).geo;
  const azMod = ((g.az[160] % 360) + 360) % 360, offNorth = Math.min(azMod, 360 - azMod);
  ok(Math.abs(g.d[160] - 1000) < 5 && Math.abs(g.el[160] - 3) < 0.02 && offNorth < 0.02,
    `and its ridge's distance, elevation and bearing, across north the short way (${g.d[160].toFixed(0)} m, ${g.el[160].toFixed(2)}°, ${g.az[160].toFixed(2)}°)`);
}

console.log(`\nSKYFINDER: ${pass} checks passed`);
