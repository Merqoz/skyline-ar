// What the test browser's camera films. With no real camera, Chromium films
// a plain green test picture, so every camera-view screenshot from the tests
// looked as if the view had a green overlay. Given this file instead
// (--use-file-for-fake-video-capture), it films a made-up mountain view: a
// far range with snow on its tops, a nearer grey ridge, a dark slope of rock
// and heath in front, under a clear winter sky.
//
// Painted here, at the camera's size, and written as a one-frame Y4M video,
// which Chromium loops.
import { writeFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { rng } from '../fixtures/skyframes.mjs';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

// smooth value noise, 0–1
function valueNoise(seed) {
  const h = (x, y) => {
    let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

/** A ridge line: its row at each column, around `base`, rising `amp` at most. */
function ridge(seed, W, base, amp, peaks) {
  const r = rng(seed);
  const waves = [0, 1, 2, 3].map(k => ({ a: amp * (0.32 / (k + 1)), l: W * (0.05 + r() * 0.1) / (k * 0.6 + 0.5), ph: r() * 6.28 }));
  const tops = Array.from({ length: peaks }, () => ({ x: r() * W, h: amp * (0.45 + r() * 0.55), w: W * (0.03 + r() * 0.07) }));
  return (x) => {
    let y = base;
    for (const w of waves) y += w.a * Math.sin(x / w.l + w.ph);
    for (const t of tops) y -= t.h * Math.exp(-((x - t.x) ** 2) / (2 * t.w * t.w));
    return y;
  };
}

/** The view, W × H RGBA. */
export function paintView(W, H) {
  const data = new Uint8ClampedArray(W * H * 4);
  const n1 = valueNoise(3), n2 = valueNoise(8), n3 = valueNoise(21);
  const far = ridge(11, W, H * 0.45, H * 0.13, 5);
  const mid = ridge(23, W, H * 0.55, H * 0.06, 3);
  const near = ridge(37, W, H * 0.68, H * 0.05, 2);
  const SKY_TOP = [52, 98, 172], SKY_LOW = [184, 204, 230];
  const FAR = [118, 132, 158], MID = [82, 90, 104], NEAR = [64, 60, 56];
  const SNOW = [236, 240, 247], SNOW_SHADE = [196, 208, 228];
  for (let y = 0; y < H; y++) {
    const sky = mix(SKY_TOP, SKY_LOW, clamp(y / (H * 0.47), 0, 1) ** 1.3);
    for (let x = 0; x < W; x++) {
      let c = sky;
      // the far range, snow on its higher parts, the haze of distance
      const yf = far(x), cf = clamp(y + 1 - yf, 0, 1);
      if (cf > 0) {
        const t = n1(x / 9, y / 9) * 0.6 + n2(x / 3, y / 3) * 0.4;
        let g = mix(FAR, [92, 104, 128], t);
        const depth = clamp((H * 0.43 - yf) / (H * 0.1), 0, 1) * H * 0.08 * (0.55 + 0.9 * n3(x / 25, 1.7));
        if (y - yf < depth) g = mix(SNOW, SNOW_SHADE, clamp(n2(x / 7, y / 5) * 1.3 - 0.15 + (x / W - 0.5) * 0.4, 0, 1));
        g = mix(g, SKY_LOW, 0.32);
        c = mix(c, g, cf);
      }
      // a nearer ridge, grey with patches of snow
      const ym = mid(x), cm = clamp(y + 1 - ym, 0, 1);
      if (cm > 0) {
        const t = n1(x / 6 + 40, y / 6) * 0.65 + n2(x / 2 + 40, y / 2) * 0.35;
        let g = mix(MID, [66, 72, 84], t);
        if (n3(x / 14, y / 10) > 0.72 && y - ym < H * 0.05) g = mix(g, SNOW_SHADE, 0.7);
        c = mix(c, g, cm);
      }
      // the slope in front: rock and winter heath
      const yn = near(x), cn = clamp(y + 1 - yn, 0, 1);
      if (cn > 0) {
        const t = n1(x / 4 + 90, y / 4) * 0.55 + n2(x / 1.5 + 90, y / 1.5) * 0.45;
        const g = mix(NEAR, [88, 80, 70], t * t);
        c = mix(c, g, cn);
      }
      const i = (y * W + x) * 4;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  return data;
}

/**
 * The picture as one Y4M frame (4:2:0, full-range BT.601, as C420jpeg means).
 * W and H must be even.
 */
export function y4mFrame(rgba, W, H) {
  const ySize = W * H, cSize = (W / 2) * (H / 2);
  const yuv = Buffer.alloc(ySize + 2 * cSize);
  for (let i = 0; i < ySize; i++) {
    yuv[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  }
  for (let y = 0; y < H / 2; y++) {
    for (let x = 0; x < W / 2; x++) {
      let r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = ((2 * y + dy) * W + 2 * x + dx) * 4;
        r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2];
      }
      r /= 4; g /= 4; b /= 4;
      const k = y * (W / 2) + x;
      yuv[ySize + k] = clamp(Math.round(-0.168736 * r - 0.331264 * g + 0.5 * b + 128), 0, 255);
      yuv[ySize + cSize + k] = clamp(Math.round(0.5 * r - 0.418688 * g - 0.081312 * b + 128), 0, 255);
    }
  }
  return Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\nFRAME\n`, 'latin1'), yuv]);
}

/** Write the camera's picture to `file`, W × H (portrait, like a phone held up). */
export async function writeCameraPicture(file, { W = 720, H = 1280 } = {}) {
  await writeFile(file, y4mFrame(paintView(W, H), W, H));
  return file;
}
