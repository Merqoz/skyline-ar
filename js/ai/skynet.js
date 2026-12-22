// ---------------------------------------------------------------------------
// The sky model, run in plain JavaScript: a small convolutional network (about
// 40 000 weights, trained by tools/skymodel) that says for each pixel of a
// camera picture whether it is sky, land (terrain the elevation model knows:
// mountains, islands, the sea) or something near (a window bar, a lamp, a
// tree, a house). Align's line is where sky meets land; where sky meets
// something near there is nothing to fit.
//
// The weights file holds the network as a list of plain steps (conv, dw, pw,
// add, up2, cat, gap, addb — see tools/skymodel/model.py) and the numbers
// they use; this runs those steps in order, on channels-last Float32Arrays.
// No libraries; in the app it runs in a worker (sky-worker.js), in tests in
// Node.
// ---------------------------------------------------------------------------

const MAGIC = 'SKY1';

/**
 * Read a weights file: 'SKY1', the header's length (uint32, little-endian),
 * the header (JSON: { version, ops, tensors: { name: { shape, offset } }, … }),
 * padding to 4 bytes, then float32 data (little-endian; offsets in floats).
 */
export function parseSkyNet(buf) {
  const bytes = new Uint8Array(buf);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== MAGIC) throw new Error('not a sky model file');
  const len = new DataView(buf).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len)));
  const start = Math.ceil((8 + len) / 4) * 4;
  const data = new Float32Array(buf.slice(start));
  const t = {};
  for (const [name, { shape, offset }] of Object.entries(head.tensors)) {
    const n = shape.reduce((a, b) => a * b, 1);
    t[name] = data.subarray(offset, offset + n);
  }
  return { ...head, t };
}

export async function loadSkyNet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`sky model: ${res.status}`);
  return parseSkyNet(await res.arrayBuffer());
}

/** A feature map: h × w pixels of c channels, channels last. */
const fmap = (h, w, c) => ({ h, w, c, d: new Float32Array(h * w * c) });

function conv3(x, wt, b, cout, s, relu) {
  const oh = Math.ceil(x.h / s), ow = Math.ceil(x.w / s), o = fmap(oh, ow, cout), cin = x.c;
  const acc = new Float32Array(cout);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      acc.set(b);
      for (let ky = 0; ky < 3; ky++) {
        const iy = oy * s - 1 + ky;
        if (iy < 0 || iy >= x.h) continue;
        for (let kx = 0; kx < 3; kx++) {
          const ix = ox * s - 1 + kx;
          if (ix < 0 || ix >= x.w) continue;
          const xi = (iy * x.w + ix) * cin, wi = (ky * 3 + kx) * cin * cout;
          for (let ci = 0; ci < cin; ci++) {
            const v = x.d[xi + ci];
            if (v === 0) continue;
            const wr = wi + ci * cout;
            for (let co = 0; co < cout; co++) acc[co] += v * wt[wr + co];
          }
        }
      }
      const oi = (oy * ow + ox) * cout;
      for (let co = 0; co < cout; co++) o.d[oi + co] = relu && acc[co] < 0 ? 0 : acc[co];
    }
  }
  return o;
}

function dw3(x, wt, b, s, dil, relu) {
  const C = x.c, oh = Math.ceil(x.h / s), ow = Math.ceil(x.w / s), o = fmap(oh, ow, C);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      const oi = (oy * ow + ox) * C;
      for (let c = 0; c < C; c++) o.d[oi + c] = b[c];
      for (let ky = 0; ky < 3; ky++) {
        const iy = oy * s + (ky - 1) * dil;
        if (iy < 0 || iy >= x.h) continue;
        for (let kx = 0; kx < 3; kx++) {
          const ix = ox * s + (kx - 1) * dil;
          if (ix < 0 || ix >= x.w) continue;
          const xi = (iy * x.w + ix) * C, wi = (ky * 3 + kx) * C;
          for (let c = 0; c < C; c++) o.d[oi + c] += x.d[xi + c] * wt[wi + c];
        }
      }
      if (relu) for (let c = 0; c < C; c++) if (o.d[oi + c] < 0) o.d[oi + c] = 0;
    }
  }
  return o;
}

function pw(x, wt, b, cout, relu) {
  const n = x.h * x.w, cin = x.c, o = fmap(x.h, x.w, cout);
  const acc = new Float32Array(cout);
  for (let p = 0; p < n; p++) {
    acc.set(b);
    const xi = p * cin;
    for (let ci = 0; ci < cin; ci++) {
      const v = x.d[xi + ci];
      if (v === 0) continue;
      const wr = ci * cout;
      for (let co = 0; co < cout; co++) acc[co] += v * wt[wr + co];
    }
    const oi = p * cout;
    for (let co = 0; co < cout; co++) o.d[oi + co] = relu && acc[co] < 0 ? 0 : acc[co];
  }
  return o;
}

/** Twice the size: out[2k] = ¼·in[k−1] + ¾·in[k], out[2k+1] = ¾·in[k] + ¼·in[k+1], edges held (both ways). */
function up2(x) {
  const { h, w, c } = x, o = fmap(2 * h, 2 * w, c);
  const tmp = new Float32Array(h * 2 * w * c);           // rows doubled in width first
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < w; k++) {
      const a = (y * w + Math.max(0, k - 1)) * c, m = (y * w + k) * c, z = (y * w + Math.min(w - 1, k + 1)) * c;
      const e = (y * 2 * w + 2 * k) * c, f = e + c;
      for (let q = 0; q < c; q++) {
        tmp[e + q] = 0.25 * x.d[a + q] + 0.75 * x.d[m + q];
        tmp[f + q] = 0.75 * x.d[m + q] + 0.25 * x.d[z + q];
      }
    }
  }
  const W2 = 2 * w;
  for (let k = 0; k < h; k++) {
    const a = Math.max(0, k - 1) * W2 * c, m = k * W2 * c, z = Math.min(h - 1, k + 1) * W2 * c;
    const e = 2 * k * W2 * c, f = e + W2 * c;
    for (let q = 0; q < W2 * c; q++) {
      o.d[e + q] = 0.25 * tmp[a + q] + 0.75 * tmp[m + q];
      o.d[f + q] = 0.75 * tmp[m + q] + 0.25 * tmp[z + q];
    }
  }
  return o;
}

function cat(a, b) {
  const n = a.h * a.w, o = fmap(a.h, a.w, a.c + b.c);
  for (let p = 0; p < n; p++) {
    o.d.set(a.d.subarray(p * a.c, (p + 1) * a.c), p * o.c);
    o.d.set(b.d.subarray(p * b.c, (p + 1) * b.c), p * o.c + a.c);
  }
  return o;
}

function gap(x) {
  const o = fmap(1, 1, x.c), n = x.h * x.w;
  for (let p = 0; p < n; p++) for (let q = 0; q < x.c; q++) o.d[q] += x.d[p * x.c + q];
  for (let q = 0; q < x.c; q++) o.d[q] /= n;
  return o;
}

function add(a, b) {
  const o = fmap(a.h, a.w, a.c);
  if (b.h === 1 && b.w === 1) {
    for (let p = 0; p < a.h * a.w; p++) for (let q = 0; q < a.c; q++) o.d[p * a.c + q] = a.d[p * a.c + q] + b.d[q];
  } else {
    for (let i = 0; i < o.d.length; i++) o.d[i] = a.d[i] + b.d[i];
  }
  return o;
}

/**
 * The network's raw scores for a picture (RGBA bytes, w × h, both divisible
 * by 16): a feature map of h/2 × w/2 × 3 (sky, land, near), before softmax.
 */
export function skyScores(net, rgba, w, h) {
  if (w % 16 || h % 16) throw new Error('sky model: the picture must be a multiple of 16 each way');
  const x = fmap(h, w, 3);
  for (let p = 0; p < w * h; p++) {
    x.d[p * 3] = rgba[p * 4] / 255 - 0.5;
    x.d[p * 3 + 1] = rgba[p * 4 + 1] / 255 - 0.5;
    x.d[p * 3 + 2] = rgba[p * 4 + 2] / 255 - 0.5;
  }
  const v = { x }, t = net.t;
  for (const o of net.ops) {
    switch (o.op) {
      case 'conv': v[o.dst] = conv3(v[o.src], t[`${o.name}.w`], t[`${o.name}.b`], o.cout, o.s, o.relu); break;
      case 'dw': v[o.dst] = dw3(v[o.src], t[`${o.name}.w`], t[`${o.name}.b`], o.s, o.d, o.relu); break;
      case 'pw': v[o.dst] = pw(v[o.src], t[`${o.name}.w`], t[`${o.name}.b`], o.cout, o.relu); break;
      case 'add': case 'addb': v[o.dst] = add(v[o.a], v[o.b]); break;
      case 'up2': v[o.dst] = up2(v[o.src]); break;
      case 'cat': v[o.dst] = cat(v[o.a], v[o.b]); break;
      case 'gap': v[o.dst] = gap(v[o.src]); break;
      default: throw new Error(`sky model: unknown step ${o.op}`);
    }
  }
  return v.y;
}

/** The size the network reads a w × h picture at: about 160 × 352 pixels in all, each side a multiple of 16. */
export function inputSize(w, h, area = 160 * 352) {
  const s = Math.sqrt(area / (w * h));
  const iw = Math.max(16, Math.round((w * s) / 16) * 16), ih = Math.max(16, Math.round((h * s) / 16) * 16);
  return { w: iw, h: ih };
}

/**
 * Sky, land and near for a picture of any size: it is read at the network's
 * size (inputSize; padded with its last row and column, not stretched) and the
 * answers are chances 0–1 at half that size. Returns { w, h (of the maps),
 * sky, land, near (Float32Arrays w·h), scale (map pixels per picture pixel) }.
 */
export function skyMaps(net, rgba, w, h) {
  const size = inputSize(w, h);
  const s = Math.min(size.w / w, size.h / h);
  const cw = Math.min(size.w, Math.round(w * s)), ch = Math.min(size.h, Math.round(h * s));
  // the picture at cw × ch (area average), padded to size.w × size.h
  const buf = new Uint8ClampedArray(size.w * size.h * 4);
  for (let y = 0; y < size.h; y++) {
    const yy = Math.min(y, ch - 1), y0 = Math.floor(yy / s), y1 = Math.max(y0 + 1, Math.min(h, Math.floor((yy + 1) / s)));
    for (let x = 0; x < size.w; x++) {
      const xx = Math.min(x, cw - 1), x0 = Math.floor(xx / s), x1 = Math.max(x0 + 1, Math.min(w, Math.floor((xx + 1) / s)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let q = y0; q < y1; q++) {
        for (let p = x0; p < x1; p++) {
          const i = (q * w + p) * 4;
          r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
        }
      }
      const o = (y * size.w + x) * 4;
      buf[o] = r / n; buf[o + 1] = g / n; buf[o + 2] = b / n; buf[o + 3] = 255;
    }
  }
  const y = skyScores(net, buf, size.w, size.h);
  const mw = Math.ceil(cw / 2), mh = Math.ceil(ch / 2);
  const sky = new Float32Array(mw * mh), land = new Float32Array(mw * mh), near = new Float32Array(mw * mh);
  for (let r = 0; r < mh; r++) {
    for (let c = 0; c < mw; c++) {
      const i = (r * y.w + c) * 3, o = r * mw + c;
      const a = y.d[i], b = y.d[i + 1], d = y.d[i + 2], m = Math.max(a, b, d);
      const ea = Math.exp(a - m), eb = Math.exp(b - m), ed = Math.exp(d - m), z = ea + eb + ed;
      sky[o] = ea / z; land[o] = eb / z; near[o] = ed / z;
    }
  }
  return { w: mw, h: mh, sky, land, near, scale: s / 2 };
}
