// A small vector tile writer for the tests: layers of line features with
// properties, encoded as a map server would send them (Mapbox Vector Tile
// 2.1). Only what the tests need — lines, polygons and points, string and
// number values.

const varint = (n) => {
  const out = [];
  let v = n;
  while (v > 127) { out.push((v & 127) | 128); v = Math.floor(v / 128); }
  out.push(v);
  return out;
};
const zz = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const tag = (field, wire) => varint(field * 8 + wire);
const bytesField = (field, bytes) => [...tag(field, 2), ...varint(bytes.length), ...bytes];
const utf8 = (s) => [...new TextEncoder().encode(s)];

function valueBytes(v) {
  if (typeof v === 'string') return bytesField(1, utf8(v));
  if (typeof v === 'boolean') return [...tag(7, 0), v ? 1 : 0];
  if (Number.isInteger(v) && v >= 0) return [...tag(5, 0), ...varint(v)];
  if (Number.isInteger(v)) return [...tag(6, 0), ...varint(zz(v))];
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, true);
  return [...tag(3, 1), ...b];
}

/** Geometry commands for `parts` (arrays of [x, y]): lines, or rings when `close`. */
function geometry(parts, close = false) {
  const out = [];
  let x = 0, y = 0;
  for (const part of parts) {
    out.push(...varint(1 | (1 << 3)), ...varint(zz(part[0][0] - x)), ...varint(zz(part[0][1] - y)));
    [x, y] = part[0];
    if (part.length > 1) {
      out.push(...varint(2 | ((part.length - 1) << 3)));
      for (const [px, py] of part.slice(1)) { out.push(...varint(zz(px - x)), ...varint(zz(py - y))); x = px; y = py; }
    }
    if (close) out.push(...varint(7 | (1 << 3)));
  }
  return out;
}

/**
 * A tile: { layerName: [{ type: 'line' | 'polygon' | 'point', props, parts }] }.
 * Returns the bytes.
 */
export function writeTile(layers, extent = 4096) {
  const tile = [];
  for (const [name, features] of Object.entries(layers)) {
    const keys = [], values = [], kIdx = new Map(), vIdx = new Map();
    const feats = [];
    for (const f of features) {
      const tags = [];
      for (const [k, v] of Object.entries(f.props ?? {})) {
        if (!kIdx.has(k)) { kIdx.set(k, keys.length); keys.push(k); }
        const vk = `${typeof v}:${v}`;
        if (!vIdx.has(vk)) { vIdx.set(vk, values.length); values.push(v); }
        tags.push(kIdx.get(k), vIdx.get(vk));
      }
      const type = { point: 1, line: 2, polygon: 3 }[f.type ?? 'line'];
      feats.push([
        ...tag(3, 0), ...varint(type),
        ...bytesField(2, tags.flatMap(varint)),
        ...bytesField(4, geometry(f.parts, type === 3)),
      ]);
    }
    const layer = [
      ...tag(15, 0), ...varint(2),
      ...bytesField(1, utf8(name)),
      ...feats.flatMap(f => bytesField(2, f)),
      ...keys.flatMap(k => bytesField(3, utf8(k))),
      ...values.flatMap(v => bytesField(4, valueBytes(v))),
      ...tag(5, 0), ...varint(extent),
    ];
    tile.push(...bytesField(3, layer));
  }
  return new Uint8Array(tile);
}

/** The tile-unit point (0 … extent) of (lat, lon) in tile (z, x, y). */
export function toTileUnits(lat, lon, { z, x, y }, extent = 4096) {
  const n = 2 ** z;
  const s = Math.sin((lat * Math.PI) / 180);
  const fx = ((lon + 180) / 360) * n, fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return [Math.round((fx - x) * extent), Math.round((fy - y) * extent)];
}
