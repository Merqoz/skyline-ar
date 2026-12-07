// ---------------------------------------------------------------------------
// Reading the skyline in a camera picture.
//
// Two steps, kept apart on purpose:
//   1. a detector finds, for each column of the picture, the row where the
//      sky ends (−1 where it cannot tell);
//   2. measureSkyline turns those rows into directions in the world —
//      azimuth and elevation angle — through the camera's pose and zoom.
//
// The detector is the part most worth improving, so it is a plug-in. Two
// hand-made ones come with it: "sky" (the default here) walks down from
// clear sky and stops where it ends — snow caps included — and "classic"
// is the edge finder behind the snap button (align.js). An AI one — a
// segmentation model that labels sky, mountain, water and trees — registers
// with the same shape and is chosen by name:
//
//   registerDetector('segformer', async (imageData, band) => ys);
//
// where ys is a Float32Array with one row per column, −1 for "no skyline".
// Nothing else changes. See README.md in this folder.
// ---------------------------------------------------------------------------

import { detectSkyline } from '../align.js';

const RAD = 180 / Math.PI;

export const detectors = {
  classic: (img, band) => refineEdges(img, detectSkyline(img, band)),
  sky: (img, band) => detectSkyEdge(img, band),
};

/**
 * The sky's lower edge, found by walking down each column from clear sky.
 *
 * The classic finder looks for "bright above, darker below" — and a snow
 * cap is brighter than the sky, so on a white summit it takes the snow's
 * lower edge, a degree or more under the real skyline. This one keeps a
 * running model of the sky's colour as it walks down (a clear sky changes
 * slowly from row to row) and stops at the first rows that leave it,
 * whatever they are: rock, forest, haze-blue far ridges, or snow. It wants
 * the top of the band to be sky, which it is when the band is drawn from
 * the computed contour (contour.js), and a clear day.
 *
 * Returns rows between pixels (r + 0.5 = between rows r and r + 1), −1
 * where no edge was found.
 */
export function detectSkyEdge(img, band, { tol = 30, seed = 5, run = 3 } = {}) {
  const { data, width: W, height: H } = img;
  const y0 = Math.max(1, Math.floor(band.top));
  const y1 = Math.min(H - 3, Math.ceil(band.bottom));
  const out = new Float32Array(W).fill(-1);
  if (y1 - y0 < seed + run + 2) return out;
  const change = (x, r) => {                          // how much row r+1 differs from row r
    const a = (r * W + x) * 4, b = ((r + 1) * W + x) * 4;
    const la = 0.299 * data[a] + 0.587 * data[a + 1] + 0.114 * data[a + 2];
    const lb = 0.299 * data[b] + 0.587 * data[b + 1] + 0.114 * data[b + 2];
    return Math.abs(la - lb) + 0.8 * Math.abs((data[a + 2] - data[a]) - (data[b + 2] - data[b]));
  };
  for (let x = 0; x < W; x++) {
    // the sky at the top of the band: its colour and how it changes per row
    let r = 0, g = 0, b = 0;
    for (let y = y0; y < y0 + seed; y++) { const i = (y * W + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; }
    r /= seed; g /= seed; b /= seed;
    const i0 = (y0 * W + x) * 4, i1 = ((y0 + seed - 1) * W + x) * 4;
    let dr = (data[i1] - data[i0]) / (seed - 1), dg = (data[i1 + 1] - data[i0 + 1]) / (seed - 1), db = (data[i1 + 2] - data[i0 + 2]) / (seed - 1);
    const lim = (v) => Math.max(-3, Math.min(3, v));
    dr = lim(dr); dg = lim(dg); db = lim(db);
    let pr = data[i1], pg = data[i1 + 1], pb = data[i1 + 2];
    let start = -1, n = 0;
    for (let y = y0 + seed; y <= y1; y++) {
      const i = (y * W + x) * 4;
      const er = pr + dr, eg = pg + dg, eb = pb + db;
      const dev = Math.abs(data[i] - er) + Math.abs(data[i + 1] - eg) + Math.abs(data[i + 2] - eb);
      if (dev > tol) {
        if (n === 0) start = y;
        if (++n >= run) break;
      } else {
        n = 0;
        // follow the sky's gradient
        dr = lim(0.7 * dr + 0.3 * (data[i] - pr)); dg = lim(0.7 * dg + 0.3 * (data[i + 1] - pg)); db = lim(0.7 * db + 0.3 * (data[i + 2] - pb));
        pr = data[i]; pg = data[i + 1]; pb = data[i + 2];
      }
    }
    if (n < run || start < 0) continue;
    // To a fraction of a row: the sharpest change just around where the sky ended.
    let best = -1, br = -1;
    for (let rr = Math.max(0, start - 2); rr <= Math.min(H - 2, start); rr++) {
      const v = change(x, rr);
      if (v > best) { best = v; br = rr; }
    }
    let off = 0;
    if (br > 0 && br < H - 2) {
      const a = change(x, br - 1), c = change(x, br + 1);
      const den = a - 2 * best + c;
      if (den < -1e-6) off = Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
    }
    out[x] = br + 0.5 + off;
  }
  return out;
}

/**
 * The edge finder reports the first row of the strip where its score is
 * highest — a row or two above the actual change from sky to rock. Here
 * each column's edge is moved to the steepest step in brightness nearby,
 * to a fraction of a row, and reported as a position *between* rows: a
 * sky row r over a rock row r + 1 gives r + 0.5.
 */
export function refineEdges(img, ys) {
  const { data, width: W, height: H } = img;
  const step = (x, r) => {
    const a = (r * W + x) * 4, b = ((r + 1) * W + x) * 4;
    const la = 0.299 * data[a] + 0.587 * data[a + 1] + 0.114 * data[a + 2];
    const lb = 0.299 * data[b] + 0.587 * data[b + 1] + 0.114 * data[b + 2];
    return (la - lb) + 0.6 * ((data[a + 2] - data[a]) - (data[b + 2] - data[b]));
  };
  const out = new Float32Array(ys.length);
  for (let x = 0; x < ys.length; x++) {
    const y = ys[x];
    if (!(y >= 0)) { out[x] = -1; continue; }
    let best = -Infinity, br = -1;
    for (let r = Math.max(0, Math.floor(y) - 3); r <= Math.min(H - 2, Math.floor(y) + 5); r++) {
      const v = step(x, r);
      if (v > best) { best = v; br = r; }
    }
    if (br < 0) { out[x] = y; continue; }
    // Sub-row: a parabola through the step strengths either side.
    let off = 0;
    if (br > 0 && br < H - 2) {
      const a = step(x, br - 1), c = step(x, br + 1);
      const den = a - 2 * best + c;
      if (den < -1e-6) off = Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den));
    }
    out[x] = br + 0.5 + off;
  }
  return out;
}

/** Add (or replace) a detector: (imageData, band) → Float32Array of rows, −1 for none. May be async. */
export function registerDetector(name, fn) {
  detectors[name] = fn;
}

/**
 * The world direction (unit E, N, U) through column `col`, row `row` of a
 * W × H analysis picture that shows exactly the view (as captureFrame
 * crops it). cam: { basis {f, u, r}, focal (px, view scale), viewW, viewH }.
 */
export function pixelDir(cam, W, H, col, row) {
  const xv = (col + 0.5) * cam.viewW / W;
  const yv = (row + 0.5) * cam.viewH / H;
  const cx = (xv - cam.viewW / 2) / cam.focal;
  const cy = -(yv - cam.viewH / 2) / cam.focal;
  const { f, u, r } = cam.basis;
  const dx = r.x * cx + u.x * cy + f.x;
  const dy = r.y * cx + u.y * cy + f.y;
  const dz = r.z * cx + u.z * cy + f.z;
  const n = Math.hypot(dx, dy, dz);
  return { x: dx / n, y: dy / n, z: dz / n };
}

/** Where the direction (az, el) lands in the analysis picture, or null behind the camera. */
export function dirPixel(cam, W, H, azDeg, elDeg) {
  const a = azDeg / RAD, e = elDeg / RAD;
  const d = { x: Math.sin(a) * Math.cos(e), y: Math.cos(a) * Math.cos(e), z: Math.sin(e) };
  const { f, u, r } = cam.basis;
  const cz = d.x * f.x + d.y * f.y + d.z * f.z;
  if (cz <= 0.05) return null;
  const cx = d.x * r.x + d.y * r.y + d.z * r.z;
  const cy = d.x * u.x + d.y * u.y + d.z * u.z;
  const xv = cam.viewW / 2 + (cx / cz) * cam.focal;
  const yv = cam.viewH / 2 - (cy / cz) * cam.focal;
  return { col: xv * W / cam.viewW - 0.5, row: yv * H / cam.viewH - 0.5 };
}

/**
 * Find the skyline in `img` within `band` ({ top, bottom } rows) and turn it
 * into directions. Returns { az, el, s (Float32Array, degrees: azimuth,
 * elevation angle, and the column's angle from the middle of the picture),
 * n, frac (share of columns with a skyline) }.
 */
export async function measureSkyline(img, cam, band, detector = detectors.sky) {
  const rows = await detector(img, band);
  const W = img.width, H = img.height;
  const az = [], el = [], s = [];
  for (let c = 0; c < W; c++) {
    const y = rows[c];
    if (!(y >= 0)) continue;
    const d = pixelDir(cam, W, H, c, y);
    az.push(((Math.atan2(d.x, d.y) * RAD) + 360) % 360);
    el.push(Math.asin(Math.max(-1, Math.min(1, d.z))) * RAD);
    const xv = (c + 0.5) * cam.viewW / W;
    s.push(Math.atan((xv - cam.viewW / 2) / cam.focal) * RAD);
  }
  return {
    az: Float32Array.from(az), el: Float32Array.from(el), s: Float32Array.from(s),
    n: az.length, frac: az.length / W,
  };
}
