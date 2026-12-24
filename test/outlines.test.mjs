// Tests for the terrain's inner outlines in Align's fit (js/outlines.js), on
// made-up pictures we know the answer of: far land behind a ridge 4 km off,
// and in front of that one 2.5 km off, each shading the land behind it — the
// way haze makes farther land paler. The skyline over them is nearly flat,
// so it pins the turn down loosely; the outlines' shapes should put it right,
// each at its own height. Trees, an outline that is not there, one far off,
// and one the sky model says is hidden must leave the skyline's fit alone.
import assert from 'node:assert/strict';
import { OUTLINE, edgeRow, fitWithOutlines, outlineCurves, poseRow } from '../js/outlines.js';
import { fitPose, predicted } from '../js/skyfinder.js';
import { dirFromAzEl } from '../js/geo.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const W = 320, H = 400, PPD = 8, EXT = 60, CX = (W - 1) / 2, KAP = PPD * 180 / Math.PI;

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A line drawn in the columns −EXT … W + EXT (as align.drawnRows lays the skyline), at distance d, bearings round 30°. */
function line(fn, d) {
  const n = W + 2 * EXT, y = new Float32Array(n), w = new Float32Array(n).fill(1);
  const geo = { d: new Float32Array(n).fill(d), az: new Float32Array(n), el: new Float32Array(n) };
  for (let i = 0; i < n; i++) { const u = i - EXT; y[i] = fn(u); geo.az[i] = 30 + (u - CX) / PPD; geo.el[i] = (200 - y[i]) / PPD; }
  return predicted(y, w, EXT, geo);
}

const sky = line(u => 120 + 1.2 * Math.sin(u / 40), 30000);                       // the skyline: far, low, nearly flat
const far = line(u => 165 + 8 * Math.sin((u + 30) / 30), 4000);                   // a ridge 4 km off
const near = line(u => 200 + 18 * Math.sin(u / 22) + 6 * Math.sin(u / 9), 2500);   // and one 2.5 km off, in front

/**
 * The picture at pose P (s, p, q, E, N, U, z about row cy): sky, then the far land, the 4 km ridge and the
 * 2.5 km one, each darker than the land behind it, edges shared out over the row they cross. `land(x, y)`
 * can paint the land instead (trees); `shift` moves the picture's outlines (not the skyline) by rows.
 */
function picture(P, { cy = 0, seed = 1, land = null, shiftNear = 0, shiftFar = 0, slideNear = 0, outlines = true, top = sky } = {}) {
  const r = rng(seed), data = new Uint8ClampedArray(W * H * 4);
  const SKY = [150, 190, 235], FAR = [172, 180, 192], MID = [118, 128, 132], NEAR = [58, 72, 56];
  for (let x = 0; x < W; x++) {
    const ys = poseRow(top, x, P, CX, cy, KAP);
    const yf = outlines ? poseRow(far, x, P, CX, cy, KAP) + shiftFar : Infinity;
    const yn = outlines ? poseRow(near, x - slideNear, P, CX, cy, KAP) + shiftNear : Infinity;
    for (let y = 0; y < H; y++) {
      // how much of the row lies below each boundary
      const below = (b) => Math.min(1, Math.max(0, y + 1 - b));
      const a = below(ys), b = below(yf), c = below(yn);
      let col;
      if (land && a >= 1) col = land(x, y, r);
      else col = [0, 1, 2].map(k => SKY[k] * (1 - a) + (FAR[k] * (1 - b) + (MID[k] * (1 - c) + NEAR[k] * c) * b) * a);
      const i = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) data[i + k] = col[k] + (r() - 0.5) * 6;
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

/** The skyline's fit as fitToLine leaves it: the line it matched (the true one, a little noisy) and where it put it. */
function skylineFit(Ptrue, P0, { cy = null, seed = 2, top = sky } = {}) {
  const r = rng(seed), y = new Float32Array(W), conf = new Float32Array(W).fill(1);
  for (let x = 0; x < W; x++) y[x] = poseRow(top, x, Ptrue, CX, cy ?? 0, KAP) + (r() - 0.5) * 0.8;
  const [s, p, q, E, N, U, z] = P0;
  return { ok: true, yawOk: true, y, conf, pred: top, pose: { s, p, q, E, N, U, z, cy, full: cy != null } };
}

console.log('outlines.js — the pieces');
{
  // an outline 3 km off, laid into the columns where the renderer would draw it; one 800 m off is left out
  const h = 30 * Math.PI / 180, basis = { f: { x: Math.sin(h), y: Math.cos(h), z: 0 }, r: { x: Math.cos(h), y: -Math.sin(h), z: 0 }, u: { x: 0, y: 0, z: 1 } };
  const vw = 390, vh = 844, focal = 520, Wp = 320, k = Wp / vw;
  const pts = [], close = [];
  for (let az = 18; az <= 42; az += 0.25) { pts.push({ az, angle: 1 + 0.6 * Math.sin(az / 2), dist: 3000 }); close.push({ az, angle: -1, dist: 800 }); }
  const [c] = outlineCurves([{ pts }, { pts: close }], basis, focal, vw, vh, Wp, 40);
  const none = outlineCurves([{ pts: close }], basis, focal, vw, vh, Wp, 40);
  let worst = 0, n = 0;
  for (const q of pts) {
    const d = dirFromAzEl(q.az, q.angle), z = d.x * basis.f.x + d.y * basis.f.y;
    const X = (vw / 2 + focal * (d.x * basis.r.x + d.y * basis.r.y) / z) * k, Y = (vh / 2 - focal * d.z / z) * k;
    const yc = c.at(X);
    if (Number.isFinite(yc)) { worst = Math.max(worst, Math.abs(yc - Y)); n++; }
  }
  ok(n > 60 && worst < 0.05 && none.length === 0 && c.geo.d.some(v => v === 3000),
    `an outline lands in the columns where it is drawn (${n} points, within ${worst.toFixed(3)} rows); one nearer than ${OUTLINE.minDistM} m is left out`);

  // the picture's own edge: found to a fraction of a row, the stronger of two, none where there is none
  const img = picture([0, 0, 0, 0, 0, 0, 1]);
  let off = 0, m = 0;
  for (let x = 5; x < W - 5; x += 7) {
    const t = near.at(x), e = edgeRow(img, x, t + 2, 4, OUTLINE.minStep);
    if (Number.isFinite(e)) { off = Math.max(off, Math.abs(e - t)); m++; }
  }
  const flat = picture([0, 0, 0, 0, 0, 0, 1], { outlines: false });
  let found = 0;
  for (let x = 5; x < W - 5; x += 7) if (Number.isFinite(edgeRow(flat, x, near.at(x), 4, OUTLINE.minStep))) found++;
  ok(m >= 40 && off < 0.6 && found === 0, `the edge in the picture is found where the outline is (${m} columns, within ${off.toFixed(2)} rows), and none on plain land`);
}

console.log('outlines.js — the fit');
{
  // the skyline put the view 0.3° off in turn and 0.05° in tilt: the outlines bring the turn back, the skyline keeps the tilt
  const P = [0, 0, 0, 0, 0, 0, 1], img = picture(P);
  const fit = skylineFit(P, [2.4, 0.4, 0, 0, 0, 0, 1]);
  const r = fitWithOutlines(fit, [far, near], img, PPD);
  // the skyline by itself, fitted again from there, for comparison: too flat to say much about the turn
  const alone = fitPose(fit.y, fit.conf, sky, PPD, 2.4, 0.4, { iters: 10 });
  ok(r && Math.abs(r.s) < 0.25 && Math.abs(r.p) < 0.25 && r.on >= 100 && r.curves === 2 && Math.abs(r.s) < Math.abs(alone.s) / 2,
    `a turn 0.30° off comes back to ${r ? (r.s / PPD).toFixed(3) : '—'}°, tilt ${r ? (r.p / PPD).toFixed(3) : '—'}° (${r?.on} columns on ${r?.curves} outlines) — the skyline alone: ${(alone.s / PPD).toFixed(3)}°`);
  ok(r.points.length === r.on && r.points.every(q => Math.abs(q.y - [far, near][q.c].at(q.x - r.s)) < 0.5),
    `the edges it matched lie on the outlines (${r.points.length})`);

  // zoomed, rolled, and stood a few metres off as the skyline's fit found (the whole pose it makes, here held):
  // the outlines are drawn the same way
  const Pz = [0, 0, 0.004, 6, -4, 2, 1.015], cy = 200, imgZ = picture(Pz, { cy, seed: 3 });
  const rz = fitWithOutlines(skylineFit(Pz, [2.4, 0.3, 0.004, 6, -4, 2, 1.015], { cy }), [far, near], imgZ, PPD, { sigmaPosM: 0 });
  ok(rz && Math.abs(rz.s) < 0.25 && Math.abs(rz.q - 0.004) < 0.002,
    `zoomed 1.5 %, rolled and stood 7 m off as the skyline's fit found: the turn comes back to ${rz ? (rz.s / PPD).toFixed(3) : '—'}°`);

  // a ridge 2 rows lower than drawn (its height, or yours, a few metres off): its shape still tells the turn, and the tilt stays
  const imgLow = picture(P, { shiftNear: 2, shiftFar: -1.5, seed: 4 });
  const rl = fitWithOutlines(skylineFit(P, [2.4, 0, 0, 0, 0, 0, 1], { seed: 5 }), [far, near], imgLow, PPD);
  ok(rl && Math.abs(rl.s) < 0.3 && Math.abs(rl.p) < 0.2,
    `outlines drawn too high or low by 2 rows: turn ${rl ? (rl.s / PPD).toFixed(3) : '—'}°, tilt ${rl ? (rl.p / PPD).toFixed(3) : '—'}° — each at its own height`);

  // where you stand 8 m east of where the app thinks: the near outlines move sideways, the far skyline hardly. A
  // skyline with a shape of its own then keeps the turn, as far as you are not surely placed
  const shaped = line(u => 120 + 10 * Math.sin(u / 25), 30000), Poff = [0, 0, 0, 8, 0, 0, 1];
  const imgOff = picture(Poff, { top: shaped, seed: 10 }), fitOff = skylineFit(Poff, [0, 0, 0, 0, 0, 0, 1], { top: shaped, seed: 11 });
  const unsure = fitWithOutlines(fitOff, [far, near], imgOff, PPD, { sigmaPosM: 10 });
  const sure = fitWithOutlines(fitOff, [far, near], imgOff, PPD, { sigmaPosM: 0.5 });
  const turn = (r) => (r ? Math.abs(r.s / PPD) : 0);
  ok(turn(unsure) < 0.03 && turn(unsure) < turn(sure) / 2,
    `stood 8 m off, placed to 10 m: the outlines turn the view ${turn(unsure).toFixed(3)}° (placed to half a metre, they would turn it ${turn(sure).toFixed(3)}°)`);

  // and with the skyline too flat to say: two outlines at 2.5 and 4 km, moved by different amounts, tell where you
  // stand as far as GPS lets them; the rest of the turn they put right
  const imgFlat = picture(Poff, { seed: 12 }), fitFlat = skylineFit(Poff, [2.4, 0, 0, 0, 0, 0, 1], { seed: 13 });
  const rf = fitWithOutlines(fitFlat, [far, near], imgFlat, PPD, { sigmaPosM: 10 });
  const rHeld = fitWithOutlines(fitFlat, [far, near], imgFlat, PPD, { sigmaPosM: 0 });
  ok(rf && rHeld && Math.abs(rf.s / PPD) < 0.12 && Math.abs(rf.s) < Math.abs(rHeld.s) * 0.75 && rf.E > 2,
    `a flat skyline, the view 0.30° off and stood 8 m off (GPS to 10 m): the turn comes back to ${rf ? (rf.s / PPD).toFixed(3) : '—'}° with ${rf ? rf.E.toFixed(1) : '—'} m east found (${rHeld ? (rHeld.s / PPD).toFixed(3) : '—'}° with where you stand held)`);
}

console.log('outlines.js — when they must not count');
{
  const P = [0, 0, 0, 0, 0, 0, 1];
  const fit = skylineFit(P, [2.4, 0.4, 0, 0, 0, 0, 1]);
  // trees all over the land: edges everywhere, none in the outlines' shapes
  const trees = picture(P, { seed: 6, land: (x, y, r) => { const v = 40 + 120 * ((Math.sin(x * 12.9898 + Math.floor(y / 3) * 78.233) * 43758.5453) % 1 + 1) % 1; return [v * 0.8, v, v * 0.7]; } });
  ok(fitWithOutlines(fit, [far, near], trees, PPD) === null, 'trees all over the land: no outline counts');
  // plain land, no outlines to see
  ok(fitWithOutlines(fit, [far, near], picture(P, { outlines: false, seed: 7 }), PPD) === null, 'no outlines in the picture: none counts');
  // the near ridge 1.5° to the side of where it is drawn (the terrain or the match is wrong there): left out
  const slid = picture(P, { slideNear: 1.5 * PPD, outlines: true, seed: 8 });
  const rs = fitWithOutlines(fit, [near], slid, PPD);
  ok(rs === null, `an outline 1.5° to the side of where it is drawn: left out (${rs ? `moved ${rs.movedDeg.toFixed(2)}°` : 'null'})`);
  // the sky model says something near hides the land there (window bars, a roof)
  const img = picture(P, { seed: 9 }), nearMask = new Float32Array(W * H).fill(1), skyMask = new Float32Array(W * H);
  ok(fitWithOutlines(fit, [far, near], img, PPD, { model: { sky: skyMask, near: nearMask } }) === null, 'where the sky model sees something near in front: not looked for');
  // a fit that is not sure is left alone
  ok(fitWithOutlines({ ...fit, ok: false }, [far, near], img, PPD) === null, 'a skyline fit that is not sure: not refined');
}

console.log(`\nOUTLINES: ${pass} checks passed`);
