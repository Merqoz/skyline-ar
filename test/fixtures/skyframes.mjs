// Made-up camera pictures for testing the skyline finder (js/skyfinder.js):
// a mountain skyline we know exactly, under the weather and clutter that
// fool skyline finders — clouds behind and in front of the ridge, cloud
// bottoms floating just above it, snow caps, grey skies, haze, trees in the
// foreground, a sunset, noise — and the "drawn" skyline the app would have,
// slid and tilted by a compass error we also know.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// smooth value noise, 0–1
function noise2(seed) {
  const h = (x, y) => {
    let n = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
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

const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** A skyline: rows by column (continuous, any x), with peaks; flat for the sea. */
export function skylineFn(seed, { base = 270, flat = false } = {}) {
  if (flat) return () => base;
  const r = rng(seed * 7 + 1);
  const waves = [0, 1, 2, 3].map(k => ({ a: (10 + r() * 22) / (k + 1), l: 28 + r() * 70 / (k + 0.6), ph: r() * 6.28 }));
  const peaks = Array.from({ length: 5 }, () => ({ x: -200 + r() * 720, h: 18 + r() * 40, w: 14 + r() * 40 }));
  return (x) => {
    let y = base;
    for (const w of waves) y += w.a * Math.sin(x / w.l + w.ph);
    for (const p of peaks) y -= p.h * Math.exp(-((x - p.x) ** 2) / (2 * p.w * p.w));
    return y;
  };
}

const SKIES = {
  clear: { top: [62, 112, 196], low: [168, 196, 232] },
  overcast: { top: [146, 151, 158], low: [196, 198, 201] },
  sunset: { top: [58, 66, 132], low: [243, 152, 92] },
  haze: { top: [120, 156, 205], low: [205, 214, 226] },
};

/**
 * One picture, W × H. opts: sky (clear|overcast|sunset|haze), clouds (n
 * behind the ridge), bottoms (n clouds floating just above it), fog (share
 * of the ridge hidden by low cloud in front), snow (0–1), trees (share of
 * columns), haze (0–1, far ridge fading into the sky), noise (σ), seed;
 * skyline: the skyline's row by column to paint (else a made-up one).
 * Returns { img: { data, width, height }, truth: skyline fn }.
 */
export function makeFrame({ W = 320, H = 600, seed = 1, sky = 'clear', clouds = 0, bottoms = 0, fog = 0, snow = 0,
  trees = 0, haze = 0, noise = 4, flat = false, base = 270, skyline = null } = {}) {
  const r = rng(seed * 131 + 17);
  const n1 = noise2(seed), n2 = noise2(seed + 99), n3 = noise2(seed + 7);
  const truth = skyline ?? skylineFn(seed, { base, flat });
  const sk = SKIES[sky];
  const data = new Uint8ClampedArray(W * H * 4);

  // clouds: ellipses with soft edges
  const cl = [];
  for (let k = 0; k < clouds; k++) {
    const x = r() * W, ry = 10 + r() * 22;
    cl.push({ x, y: truth(x) - ry * (0.2 + r() * 1.6) - r() * 120, rx: 30 + r() * 70, ry, edge: 0.35 + r() * 0.4,
      c: r() < 0.7 ? [236, 238, 242] : [186, 190, 197], behind: true });
  }
  for (let k = 0; k < bottoms; k++) {
    const x = r() * W, ry = 12 + r() * 18;
    cl.push({ x, y: truth(x) - ry - 3 - r() * 8, rx: 40 + r() * 70, ry, edge: 0.25 + r() * 0.3,
      c: [238, 240, 244], behind: true, flatBottom: true });
  }
  if (fog > 0) {
    let covered = 0;
    while (covered < fog * W) {
      const x = r() * W, rx = 25 + r() * 45;
      cl.push({ x, y: truth(x) + (r() - 0.5) * 10, rx, ry: 14 + r() * 14, edge: 0.6, c: [208, 212, 218], behind: false, alpha: 0.92 });
      covered += rx * 1.4;
    }
  }
  const cloudAt = (x, y, behind) => {
    let a = 0, col = null;
    for (const c of cl) {
      if (c.behind !== behind) continue;
      let dy = (y - c.y) / c.ry;
      if (c.flatBottom && dy > 0) dy *= 2.4;                 // a flat base, like a cumulus
      const d = Math.hypot((x - c.x) / c.rx, dy) + 0.18 * (n3(x / 9, y / 9) - 0.5);
      const t = clamp((1 - d) / c.edge, 0, 1);
      const al = t * t * (3 - 2 * t) * (c.alpha ?? 1);
      if (al > a) { a = al; col = c.c; }
    }
    return { a, col };
  };

  // trees in the foreground: thin dark spikes over the skyline
  const treeCols = new Float32Array(W);
  if (trees > 0) {
    let x = Math.floor(r() * W * 0.3);
    let n = 0;
    while (n < trees * W && x < W) {
      const w = 2 + Math.floor(r() * 5), h = 6 + r() * 16;
      for (let k = 0; k < w && x + k < W; k++) treeCols[x + k] = Math.max(treeCols[x + k], h * (1 - Math.abs(k - (w - 1) / 2) / (w / 2 + 0.5)));
      x += w + Math.floor(r() * 6); n += w;
    }
  }
  const snowDepth = (x) => snow > 0 ? Math.max(0, (n1(x / 40, 3.3) - (1 - snow)) * 46) : 0;

  for (let y = 0; y < H; y++) {
    const ty = clamp(y / (base + 40), 0, 1);
    const skyC = [0, 1, 2].map(k => mix(sk.top[k], sk.low[k], ty ** 1.4));
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const ys = truth(x);
      const tree = treeCols[x];
      // how much of this pixel is land (the boundary falls inside it)
      const land = clamp(y + 1 - ys, 0, 1);
      // sky, with clouds behind the ridge
      let c = skyC.slice();
      const cb = cloudAt(x, y, true);
      if (cb.a > 0) c = c.map((v, k) => mix(v, cb.col[k], cb.a));
      // land: rock and forest, textured; snow under the crest; haze far away
      if (land > 0) {
        const t = n1(x / 6, y / 6) * 0.6 + n2(x / 2.2, y / 2.2) * 0.4;
        let g = [52 + 50 * t, 64 + 46 * t, 48 + 30 * t];
        const sd = snowDepth(x);
        if (y - ys < sd) {
          const s = 205 + 40 * n2(x / 3, y / 3);
          g = [s - 6, s - 2, s + 4];
        }
        const hz = haze * (1 - clamp((y - ys) / 60, 0, 1));
        g = g.map((v, k) => mix(v, skyC[k], hz * 0.75));
        c = c.map((v, k) => mix(v, g[k], land));
      }
      // foreground trees over everything behind them
      if (tree > 0 && y > ys - tree && y < ys + 4) {
        const t = n2(x / 1.5, y / 1.5);
        c = [24 + 20 * t, 40 + 22 * t, 26 + 14 * t];
      }
      // low cloud in front
      const cf = cloudAt(x, y, false);
      if (cf.a > 0) c = c.map((v, k) => mix(v, cf.col[k], cf.a));
      data[i] = c[0] + (r() - 0.5) * 2 * noise;
      data[i + 1] = c[1] + (r() - 0.5) * 2 * noise;
      data[i + 2] = c[2] + (r() - 0.5) * 2 * noise;
      data[i + 3] = 255;
    }
  }
  // a little blur, as a lens and downscaling give
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let k = 0; k < 3; k++) {
        let acc = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            const wgt = dx === 0 && dy === 0 ? 4 : (dx === 0 || dy === 0 ? 2 : 1);
            acc += data[(yy * W + xx) * 4 + k] * wgt; n += wgt;
          }
        }
        out[(y * W + x) * 4 + k] = acc / n;
      }
      out[(y * W + x) * 4 + 3] = 255;
    }
  }
  return { img: { data: out, width: W, height: H }, truth };
}

/**
 * The drawn skyline the app would hold, for a camera whose compass is off by
 * yawPx columns and whose tilt is off by pitchPx rows: the real skyline slid
 * and lifted, with the terrain model's own small errors (a coarse grid, a
 * near ridge drawn a little off). Over W + 2·ext columns; weights by distance.
 */
export function drawnSkyline(truth, W, ext, yawPx, pitchPx, { seed = 1, wobble = 0.8 } = {}) {
  const r = rng(seed * 977 + 3);
  const n = noise2(seed + 4242);
  const y = new Float32Array(W + 2 * ext), w = new Float32Array(W + 2 * ext);
  const nearFrom = r() * (W + 2 * ext), nearLen = 40 + r() * 60;
  for (let i = 0; i < y.length; i++) {
    const u = i - ext;                               // a column of the drawn picture
    const near = i > nearFrom && i < nearFrom + nearLen;
    y[i] = truth(u + yawPx) - pitchPx + (n(i / 18, 0.5) - 0.5) * 2 * wobble + (near ? 1.2 : 0);
    w[i] = near ? 0.35 : 1;
  }
  return { y, w };
}
