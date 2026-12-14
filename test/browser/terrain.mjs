// Synthetic terrain for the browser tests: a massif with six summits and a
// fjord at sea level running east–west at 62.567° N, near Åndalsnes,
// served as Terrarium PNG tiles, so the app runs its whole pipeline with no
// network. (The same terrain the earlier checks used.)
import zlib from 'node:zlib';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const cr = Buffer.alloc(4); cr.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, cr]);
}
function png(w, h, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Height in metres at a point. */
export function height(lat, lon) {
  const ridge = (a) => 1 - Math.abs(Math.sin(a));
  const peak = (plat, plon, top, r) => {
    const d = Math.hypot((lat - plat) * 111.3, (lon - plon) * 51.5);   // km
    return d < r ? top * Math.pow(Math.cos(Math.PI * d / (2 * r)), 1.5) : 0;
  };
  let h = 90 + 260 * ridge(lat * 11 + lon * 5) + 120 * ridge(lat * 27 - lon * 19 + 0.6)
    + 45 * Math.sin(lat * 150) * Math.cos(lon * 120);
  h += peak(62.631, 7.760, 1680, 7.5);
  h += peak(62.520, 7.560, 1430, 6.0);
  h += peak(62.600, 7.420, 1240, 5.0);
  h += peak(62.700, 7.900, 1850, 9.0);
  h += peak(62.470, 7.880, 980, 4.5);
  h += peak(62.560, 8.050, 1560, 7.0);
  const rough = 150 * ridge(lat * 280 + lon * 140 + 1.3) + 105 * ridge(lat * 190 - lon * 260 + 0.4)
    + 55 * ridge(lat * 520 + lon * 330 + 2.1) + 28 * ridge(lat * 900 - lon * 610 + 0.7);
  h += rough * Math.min(1.2, Math.max(0, (h - 250) / 800));
  const trench = Math.exp(-Math.pow((lat - 62.567) * 52, 2));
  h = h * (1 - 0.95 * trench) - 90 * trench;
  return Math.max(0, h);
}

const cache = new Map();
/** The Terrarium tile z/x/y, as PNG bytes. */
export function terrariumTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) return cache.get(key);
  const N = 256, scale = 256 * Math.pow(2, z);
  const buf = Buffer.alloc(N * N * 3);
  for (let py = 0; py < N; py++) {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y * N + py) / scale))) * 180 / Math.PI;
    for (let px = 0; px < N; px++) {
      const lon = ((x * N + px) / scale) * 360 - 180;
      const v = Math.round(height(lat, lon)) + 32768;
      const o = (py * N + px) * 3;
      buf[o] = (v >> 8) & 0xff; buf[o + 1] = v & 0xff; buf[o + 2] = 0;
    }
  }
  const out = png(N, N, buf);
  cache.set(key, out);
  return out;
}
