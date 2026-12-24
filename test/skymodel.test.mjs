// Tests for the sky model (js/ai/skynet.js and its use): the network run in
// plain JavaScript against the numbers the training code (JAX) gives for the
// same picture, the size it reads a picture at, the line where sky meets
// land — and not where sky meets a window bar or a lamp — taken from its
// answer and set on the picture's own edge, an answer laid onto a picture
// taken a little later and turned, and the zip the collected frames go in.
// Run from the project root:  node test/skymodel.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inputSize, parseSkyNet, skyMaps, skyScores } from '../js/ai/skynet.js';
import { skyLine } from '../js/skyfinder.js';
import { layMask } from '../js/app/skymask.js';
import { crc32, zipStore } from '../js/zip.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const file = readFileSync(new URL('../models/sky-v2.bin', import.meta.url));
const net = parseSkyNet(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const ref = JSON.parse(readFileSync(new URL('./fixtures/sky-v2-ref.json', import.meta.url), 'utf8'));

/** The reference picture (also made by tools/skymodel/ref.py): sky, a ridge, a dark bar, a lamp. */
function refPicture(w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ridge = h * 0.45 + h * 0.08 * Math.sin(x / w * 7) + h * 0.05 * Math.abs(Math.sin(x / w * 23));
      let c = [120 + y * 0.3, 160 + y * 0.2, 230];                    // sky, lighter down
      if (y > ridge) c = [70 + (x % 7), 82 + (y % 5), 64];            // land
      if (Math.abs(x - w * 0.62) < w * 0.04) c = [30, 28, 26];        // a window bar
      if (Math.hypot(x - w * 0.3, y - h * 0.25) < w * 0.06) c = [40, 30, 20];   // a lamp
      const i = (y * w + x) * 4;
      rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
    }
  }
  return rgba;
}

console.log('skynet.js — the network in JavaScript');
{
  const weights = Object.values(net.t).reduce((a, t) => a + t.length, 0);
  ok(net.version === 1 && net.ops.length > 30 && weights > 30000 && weights < 60000,
    `the model file reads: ${net.ops.length} steps, ${weights.toLocaleString('en')} weights, classes ${net.classes.join(', ')}`);
  const { w, h } = ref;
  const y = skyScores(net, refPicture(w, h), w, h);
  ok(y.w === w / 2 && y.h === h / 2 && y.c === 3, `its answer for a ${w} × ${h} picture: ${y.w} × ${y.h}, three scores a pixel`);
  let worst = 0;
  for (const { i, v } of ref.samples) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(y.d[i * 3 + c] - v[c]));
  ok(worst < 2e-4, `the same scores as the training code gives, at ${ref.samples.length} pixels (largest difference ${worst.toExponential(1)})`);
}

console.log('skynet.js — reading a picture of any size');
{
  const a = inputSize(320, 692), b = inputSize(692, 320), c = inputSize(160, 352);
  ok(a.w === 160 && a.h === 352, `a portrait camera picture is read at ${a.w} × ${a.h}`);
  ok(b.w === 352 && b.h === 160, `a landscape one at ${b.w} × ${b.h}`);
  ok(c.w === 160 && c.h === 352, 'one of the network’s own size as it is');
  const w = 150, h = 330;
  const m = skyMaps(net, refPicture(w, h), w, h);
  let bad = 0;
  for (let i = 0; i < m.w * m.h; i++) { const s = m.sky[i] + m.land[i] + m.near[i]; if (Math.abs(s - 1) > 1e-4) bad++; }
  ok(m.w === Math.ceil(Math.round(w * m.scale * 2) / 2) && bad === 0, `a ${w} × ${h} picture: chances at ${m.w} × ${m.h} (padded, not stretched), sky + land + near = 1 everywhere`);
  // the model's view of the reference picture: sky up top, land low down, the bar near
  const at = (cls, fx, fy) => m[cls][Math.floor(fy * m.h) * m.w + Math.floor(fx * m.w)];
  ok(at('sky', 0.1, 0.1) > 0.5 && at('land', 0.1, 0.85) > 0.5, `it calls the top sky (${at('sky', 0.1, 0.1).toFixed(2)}) and the bottom land (${at('land', 0.1, 0.85).toFixed(2)})`);
  ok(at('near', 0.62, 0.2) > at('land', 0.62, 0.2) && at('near', 0.62, 0.2) > at('sky', 0.62, 0.2),
    `and the dark bar across the sky near (${at('near', 0.62, 0.2).toFixed(2)}), not land`);
}

console.log('skyfinder.js — the line from the model');
{
  // a picture with the ridge at row ridge(x), and the model's answer for it
  const W = 120, H = 200;
  const ridge = (x) => 90 + 12 * Math.sin(x / 11);
  const img = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, land = y >= Math.round(ridge(x));
    img.data[i] = land ? 60 : 150; img.data[i + 1] = land ? 75 : 185; img.data[i + 2] = land ? 55 : 235; img.data[i + 3] = 255;
  }
  const answer = ({ off = 0, bar = null, lamp = null, band = null, coast = 0 } = {}) => {
    const sky = new Float32Array(W * H), land = new Float32Array(W * H), near = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, r = ridge(x) + off;
      // soft over three rows, as a network's answer is
      const l = Math.min(1, Math.max(0, (y - r + 1.5) / 3));
      let n = 0;
      if (bar && x >= bar[0] && x < bar[1]) n = 1;                         // a mullion: top to bottom
      if (band && y >= band[0] && y < band[1]) n = 1;                      // a transom: across, in the sky
      if (lamp && Math.hypot(x - lamp[0], y - lamp[1]) < lamp[2]) n = 1;   // a lamp touching the ridge
      near[i] = n; land[i] = (1 - n) * l; sky[i] = (1 - n) * (1 - l);
      // the far land taken for something near: a band under the ridge, and the sea under it (sky-like, unsure)
      if (coast && y >= r) {
        if (y < r + coast) { sky[i] = 0.03; near[i] = 0.7; land[i] = 0.27; } else { sky[i] = 0.6; land[i] = 0.3; near[i] = 0.1; }
      }
    }
    return { sky, land, near };
  };
  const err = (line, xs) => Math.max(...xs.map(x => Math.abs(line.y[x] - ridge(x) + 0.5) > 1.01 ? Math.abs(line.y[x] - Math.round(ridge(x))) : 0));
  const xs = Array.from({ length: W - 8 }, (_, i) => i + 4);
  const plain = skyLine(img, { r0: 5, r1: H - 5, model: answer() });
  ok(xs.every(x => Math.abs(plain.y[x] - Math.round(ridge(x))) <= 0.5), `where the model says sky meets land, the line is on the ridge in every column (worst ${err(plain, xs).toFixed(1)} rows)`);
  ok(!plain.tree.some(Boolean), 'and none of it is taken for trees (trees are near to the model)');
  const off = skyLine(img, { r0: 5, r1: H - 5, model: answer({ off: -2 }) });
  ok(xs.every(x => Math.abs(off.y[x] - Math.round(ridge(x))) <= 0.5), 'the model, unsure over a few rows, 2 rows high: the line goes onto the picture’s own edge');
  const bar = skyLine(img, { r0: 5, r1: H - 5, model: answer({ bar: [40, 52] }) });
  ok([...Array(12)].every((_, k) => !Number.isFinite(bar.y[40 + k])) && Number.isFinite(bar.y[30]) && Number.isFinite(bar.y[60]),
    'behind a window bar from top to bottom: no line in those columns, and the line either side');
  const band = skyLine(img, { r0: 5, r1: H - 5, model: answer({ band: [30, 38] }) });
  ok(xs.every(x => Math.abs(band.y[x] - Math.round(ridge(x))) <= 0.5), 'a bar across the sky above the ridge: the line is read on below it, on the ridge');
  const lamp = skyLine(img, { r0: 5, r1: H - 5, model: answer({ lamp: [80, ridge(80), 9] }) });
  ok(!Number.isFinite(lamp.y[80]) && Number.isFinite(lamp.y[100]), 'a lamp hanging in front of the ridge: no line behind it');
  const none = answer();
  none.sky.fill(NaN);
  ok(!skyLine(img, { r0: 5, r1: H - 5, model: none }).y.some(Number.isFinite), 'where the model has no answer: no line');
  // a coast or hills far off, a thin dark band between the sky and the sea: the model takes it for something near
  const coast = skyLine(img, { r0: 5, r1: H - 5, model: answer({ coast: 5 }), ppd: 4 });
  ok(xs.every(x => Math.abs(coast.y[x] - ridge(x)) <= 1), 'a thin band the model calls near, the sea under it: the far land, the line on its top (within a row)');
  const high = skyLine(img, { r0: 5, r1: H - 5, model: answer({ coast: 5 }), ppd: 4, farFrom: 150 });
  ok(!xs.some(x => Number.isFinite(high.y[x])), 'the same band higher than any terrain within reach could stand (above farFrom): not land, no line');
  // mountains far off in haze over the land the model saw: a pale blue band 8 rows tall above the ridge (darker and
  // bluer than the sky over it), sky to the model
  const hazy = { width: W, height: H, data: new Uint8ClampedArray(img.data) };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.round(ridge(x));
    if (y >= r - 8 && y < r) { const i = (y * W + x) * 4; hazy.data[i] = 110; hazy.data[i + 1] = 150; hazy.data[i + 2] = 215; }
  }
  const far = skyLine(hazy, { r0: 5, r1: H - 5, model: answer(), ppd: 4 }), K = far.cand.k;
  const near8 = xs.filter(x => far.cand.y.slice(x * K + 1, x * K + K).some(v => Math.abs(v - (Math.round(ridge(x)) - 8)) <= 1)).length;
  ok(xs.every(x => Math.abs(far.y[x] - Math.round(ridge(x))) <= 0.5) && near8 >= 0.9 * xs.length,
    `pale mountains far off above the model's line: the line stays the model's, and their edge is a candidate in ${near8} of ${xs.length} columns (for the match to take where it fits)`);
  const clean = skyLine(img, { r0: 5, r1: H - 5, model: answer(), ppd: 4 });
  ok(!xs.some(x => clean.cand.y.slice(x * K + 1, x * K + K).some(Number.isFinite)), 'a plain sky over the ridge: no such candidate');
}

console.log('skymask.js — an answer laid onto a later picture');
{
  // an answer for a 160 × 346 picture of a 390 × 844 view, focal 1000 view px: sky above row 100 of 173
  const mw = 80, mh = 173, m = { w: mw, h: mh, scale: 0.5, iw: 160, ih: 346, vw: 390, vh: 844, focal: 1000,
    sky: new Float32Array(mw * mh), land: new Float32Array(mw * mh), near: new Float32Array(mw * mh) };
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
    const i = y * mw + x, l = x < 40 ? (y >= 100 ? 1 : 0) : (y >= 90 ? 1 : 0);
    m.land[i] = l; m.sky[i] = 1 - l;
  }
  const W = 320, H = 692, k = W / 390;
  const same = layMask(m, W, H, { focal: 1000, vw: 390, vh: 844 });
  const edgeRow = (lm, x) => { for (let y = 1; y < H; y++) if (lm.sky[y * W + x] < 0.5 && lm.sky[(y - 1) * W + x] >= 0.5) return y; return -1; };
  ok(Math.abs(edgeRow(same, 40) - 400) <= 2 && Math.abs(edgeRow(same, 280) - 360) <= 2,
    `laid on a picture of the same view, the sky ends where it did (rows ${edgeRow(same, 40)} and ${edgeRow(same, 280)} of ${H})`);
  const up = layMask(m, W, H, { focal: 1000, vw: 390, vh: 844, dp: 1 });
  const shift = edgeRow(up, 40) - edgeRow(same, 40), want = 1000 * Math.tan(Math.PI / 180) * k;
  ok(Math.abs(shift - want) <= 2, `the phone tilted up 1° since: the edge lies ${shift} rows lower (${want.toFixed(1)} expected)`);
  const zoomed = layMask(m, W, H, { focal: 2000, vw: 390, vh: 844 });
  ok(Math.abs((edgeRow(zoomed, 40) - H / 2) - 2 * (edgeRow(same, 40) - H / 2)) <= 3, 'zoomed in 2×: twice as far from the middle');
  const right = layMask(m, W, H, { focal: 1000, vw: 390, vh: 844, dh: 15 });          // (the view is 22° wide)
  ok(Number.isNaN(right.sky[300 * W + W - 1]) && Number.isFinite(right.sky[300 * W]), 'turned 15° right: no answer beyond the old picture’s edge, an answer still on the left');
}

console.log('zip.js — the collected frames as one file');
{
  ok(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'CRC-32 of “123456789” is cbf43926');
  const z = zipStore([{ name: 'manifest.json', data: '{"count":1}' }, { name: 'frames/0001.jpg', data: new Uint8Array([255, 216, 255, 217]) }]);
  const dv = new DataView(z.buffer);
  const endAt = z.length - 22;
  ok(dv.getUint32(0, true) === 0x04034b50 && dv.getUint32(endAt, true) === 0x06054b50 && dv.getUint16(endAt + 10, true) === 2,
    'a zip: a local header first, the directory’s end last, two entries');
  const cdAt = dv.getUint32(endAt + 16, true);
  const nameLen = dv.getUint16(cdAt + 28, true);
  const second = cdAt + 46 + nameLen;
  const off2 = dv.getUint32(second + 42, true);
  const n2 = dv.getUint16(off2 + 26, true);
  const name2 = new TextDecoder().decode(z.subarray(off2 + 30, off2 + 30 + n2));
  const data2 = z.subarray(off2 + 30 + n2, off2 + 30 + n2 + 4);
  ok(name2 === 'frames/0001.jpg' && data2[0] === 255 && data2[3] === 217 && dv.getUint32(off2 + 14, true) === crc32(data2),
    'the directory points at each file, stored as it is, with its CRC');
}

console.log(`\nSKYMODEL: ${pass} checks passed`);
