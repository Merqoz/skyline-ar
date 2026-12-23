// ---------------------------------------------------------------------------
// The sky model in the app (Settings → Experimental → Sky model): now and then
// the whole camera picture goes to the model's worker (js/ai/sky-worker.js),
// which says for each pixel whether it is sky, land or something near — a
// window bar, a lamp, a tree. The latest answer is kept with the way the
// phone pointed when the picture was taken; Align asks for it (maskFor) and
// gets it laid onto the picture it is reading — turned by however much the
// phone has turned since (up to 2°; more, or older than 2.5 s, and Align
// reads the picture the old way), and scaled to the zoom it reads at.
// ---------------------------------------------------------------------------

import { DEG, clamp, headingFromBasis, pitchFromBasis } from '../geo.js';

const EVERY_MS = 700;           // a new picture for the model at most this often
const FRESH_MS = 2500;          // an answer older than this is not used
const MAX_TURN_DEG = 2;         // nor one taken pointing further away than this
export const MASK_W = 160;      // the picture sent is this wide (the network reads about 160 × 352)

let worker = null, failed = null, ready = false, busy = false, lastAsk = -1e9, seq = 0;
let latest = null;              // { id, at, basis, focal, vw, vh, iw, ih, w, h, scale, sky, land, near, ms }
let info = null;                // { weights, version, trained }
let pending = null;             // { id, at, basis, focal, vw, vh, iw, ih }
const listeners = new Set();

const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

/** The model's state, for Settings: off, loading, ready (with its speed) or failed. */
export function maskState() {
  return { on: !!worker, ready, failed, ms: latest?.ms ?? null, at: latest?.at ?? null, info };
}

/** Called with each new answer (the renderer's tint, tests). */
export function onMask(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function startMask(url = new URL('../../models/sky-v2.bin', import.meta.url).href) {
  if (worker || failed) return;
  try {
    worker = new Worker(new URL('../ai/sky-worker.js', import.meta.url), { type: 'module' });
  } catch (err) {
    failed = String(err?.message ?? err);
    return;
  }
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { ready = true; info = { weights: m.weights, version: m.version, trained: m.trained }; }
    else if (m.type === 'error') { busy = false; if (!ready) failed = m.message; else console.warn('sky model:', m.message); }
    else if (m.type === 'mask') {
      busy = false;
      if (!pending || pending.id !== m.id) return;
      latest = { ...pending, w: m.w, h: m.h, scale: m.scale, sky: m.sky, land: m.land, near: m.near, ms: m.ms, done: performance.now() };
      pending = null;
      for (const fn of listeners) { try { fn(latest); } catch (err) { console.warn(err); } }
    }
  };
  worker.onerror = (e) => { failed = e.message || 'the sky model could not start'; busy = false; };
  worker.postMessage({ type: 'load', url });
}

export function stopMask() {
  worker?.terminate();
  worker = null; ready = false; busy = false; latest = null; pending = null; failed = null;
}

/** Whether it is time to send a new picture. */
export const wantsPicture = (now = performance.now()) => !!worker && ready && !busy && now - lastAsk >= EVERY_MS;

/**
 * Send a picture: `img` (ImageData of the whole camera picture), the camera's
 * basis then, its focal length in view pixels for a view vw × vh, and the
 * tilt Align had put on the view (pitchCorr: the basis less it is the phone's
 * own sense of level).
 */
export function askMask(img, { basis, focal, vw, vh, pitchCorr = 0 }) {
  if (!worker || !ready || busy) return false;
  busy = true;
  lastAsk = performance.now();
  pending = { id: ++seq, at: lastAsk, basis, focal, vw, vh, pitchCorr, iw: img.width, ih: img.height };
  const data = img.data.buffer.slice(0);
  worker.postMessage({ type: 'mask', id: pending.id, w: img.width, h: img.height, data }, [data]);
  return true;
}

/** The latest answer, or null. */
export const latestMask = () => latest;

let scratch = null;             // the maps maskFor hands out, reused (Align reads them at once and keeps none)

/**
 * The latest answer laid onto a picture Align reads: `img` (its size is all
 * that is used), the camera's basis then, its focal length in view pixels, the
 * view's size, and the rows Align reads (r0…r1; the rest are left NaN).
 * Returns { sky, land, near } (Float32Arrays, one value a pixel) — NaN where
 * the answer does not reach — or null when there is no answer fresh enough,
 * or the phone has turned too far since.
 */
export function maskFor(img, { basis, focal, vw, vh, r0 = 0, r1 = img.height - 1 }, now = performance.now()) {
  const m = latest;
  if (!m || now - m.at > FRESH_MS) return null;
  const dh = wrap180(headingFromBasis(basis.f, basis.u) - headingFromBasis(m.basis.f, m.basis.u));
  const dp = pitchFromBasis(basis.f) - pitchFromBasis(m.basis.f);
  if (Math.abs(dh) > MAX_TURN_DEG || Math.abs(dp) > MAX_TURN_DEG) return null;
  const n = img.width * img.height;
  if (!scratch || scratch.sky.length !== n) scratch = { sky: new Float32Array(n), land: new Float32Array(n), near: new Float32Array(n) };
  return layMask(m, img.width, img.height, { focal, vw, vh, dh, dp, rows: [Math.floor(r0) - 12, Math.ceil(r1) + 12], out: scratch });
}

/**
 * Lay an answer onto a W × H picture of a view vw × vh at focal length
 * `focal` (view px), turned dh° right and dp° up from where the answer's
 * picture was taken: each picture column and row looked up in the answer
 * (bilinear), at the angle it sees. Only `rows` [from, to] if given (the
 * rest NaN); into `out` if given (maps of W·H).
 */
export function layMask(m, W, H, { focal, vw, vh, dh = 0, dp = 0, rows = null, out: into = null }) {
  const k = W / vw;                                        // picture px per view px
  const toMap = (m.iw / m.vw) * m.scale;                   // answer map px per answer view px
  const mx = new Float32Array(W), my = new Float32Array(H);
  for (let x = 0; x < W; x++) {
    const a = Math.atan(((x + 0.5) / k - vw / 2) / focal) + dh * DEG;
    mx[x] = (m.vw / 2 + m.focal * Math.tan(clamp(a, -1.4, 1.4))) * toMap - 0.5;
  }
  for (let y = 0; y < H; y++) {
    const a = Math.atan(((y + 0.5) / k - vh / 2) / focal) - dp * DEG;
    my[y] = (m.vh / 2 + m.focal * Math.tan(clamp(a, -1.4, 1.4))) * toMap - 0.5;
  }
  const n = W * H;
  const sky = into?.sky ?? new Float32Array(n), land = into?.land ?? new Float32Array(n), near = into?.near ?? new Float32Array(n);
  const ya = rows ? clamp(rows[0], 0, H - 1) : 0, yb = rows ? clamp(rows[1], 0, H - 1) : H - 1;
  if (rows) {
    sky.fill(NaN, 0, ya * W); land.fill(NaN, 0, ya * W); near.fill(NaN, 0, ya * W);
    sky.fill(NaN, (yb + 1) * W); land.fill(NaN, (yb + 1) * W); near.fill(NaN, (yb + 1) * W);
  }
  for (let y = ya; y <= yb; y++) {
    const fy = my[y];
    const out = fy < -0.5 || fy > m.h - 0.5;
    const y0 = clamp(Math.floor(fy), 0, m.h - 1), y1 = Math.min(m.h - 1, y0 + 1), ty = clamp(fy - y0, 0, 1);
    for (let x = 0; x < W; x++) {
      const o = y * W + x, fx = mx[x];
      if (out || fx < -0.5 || fx > m.w - 0.5) { sky[o] = land[o] = near[o] = NaN; continue; }
      const x0 = clamp(Math.floor(fx), 0, m.w - 1), x1 = Math.min(m.w - 1, x0 + 1), tx = clamp(fx - x0, 0, 1);
      const i00 = y0 * m.w + x0, i01 = y0 * m.w + x1, i10 = y1 * m.w + x0, i11 = y1 * m.w + x1;
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      sky[o] = m.sky[i00] * w00 + m.sky[i01] * w01 + m.sky[i10] * w10 + m.sky[i11] * w11;
      land[o] = m.land[i00] * w00 + m.land[i01] * w01 + m.land[i10] * w10 + m.land[i11] * w11;
      near[o] = m.near[i00] * w00 + m.near[i01] * w01 + m.near[i10] * w10 + m.near[i11] * w11;
    }
  }
  return { sky, land, near };
}
