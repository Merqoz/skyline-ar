// ---------------------------------------------------------------------------
// Reading vector map tiles (Mapbox Vector Tile 2.1, protobuf-encoded) — only
// what the trails and roads need: one layer's features, their properties
// and their lines, in the tile's own units.
//
// A tile is a list of layers; a layer has a name, an extent (4096 units to
// the tile's side), a table of keys and one of values, and features. A
// feature's tags are pairs of indexes into those tables, and its geometry a
// stream of commands — move to, line to, close — with zigzag-encoded steps
// from the last point.
// ---------------------------------------------------------------------------

const utf8 = new TextDecoder();

/** A protobuf reader over a byte array: just the wire types a tile uses. */
class Pbf {
  constructor(bytes, pos = 0, end = bytes.length) {
    this.b = bytes;
    this.pos = pos;
    this.end = end;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  varint() {
    const b = this.b;
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const x = b[this.pos++];
      v |= (x & 0x7f) << (7 * i);
      if (x < 0x80) return v >>> 0;
    }
    let big = v >>> 0, mul = 2 ** 28, x;
    do {
      x = b[this.pos++];
      big += (x & 0x7f) * mul;
      mul *= 128;
    } while (x >= 0x80 && this.pos < this.end);
    // A negative int64 comes as ten bytes, its two's complement.
    return big >= 2 ** 63 ? big - 2 ** 64 : big;
  }

  zigzag() {
    const v = this.varint();
    return v % 2 === 1 ? (v + 1) / -2 : v / 2;
  }

  bytes() {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    return [start, this.pos];
  }

  string() {
    const [s, e] = this.bytes();
    return utf8.decode(this.b.subarray(s, e));
  }

  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos += this.varint();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`a wire type no tile uses (${wire})`);
  }
}

function readValue(p, end) {
  let v = null;
  while (p.pos < end) {
    const tag = p.varint();
    const f = tag >> 3, wire = tag & 7;
    if (f === 1) v = p.string();
    else if (f === 2) { v = p.view.getFloat32(p.pos, true); p.pos += 4; }
    else if (f === 3) { v = p.view.getFloat64(p.pos, true); p.pos += 8; }
    else if (f === 4 || f === 5) v = p.varint();
    else if (f === 6) v = p.zigzag();
    else if (f === 7) v = p.varint() !== 0;
    else p.skip(wire);
  }
  return v;
}

/** Feature types, as the tile numbers them. */
export const GEOM = { point: 1, line: 2, polygon: 3 };

/**
 * The geometry of a feature as rings or lines of [x, y] in tile units: one
 * array per "move to".
 */
function readGeometry(p, end) {
  const parts = [];
  let cur = null, x = 0, y = 0;
  while (p.pos < end) {
    const cmdInt = p.varint();
    const cmd = cmdInt & 7, count = cmdInt >> 3;
    if (cmd === 1 || cmd === 2) {
      for (let k = 0; k < count && p.pos < end; k++) {
        x += p.zigzag();
        y += p.zigzag();
        if (cmd === 1) { cur = [[x, y]]; parts.push(cur); } else cur?.push([x, y]);
      }
    } else if (cmd === 7) {
      if (cur?.length) cur.push([cur[0][0], cur[0][1]]);
    } else break;                       // not a command: the rest is damaged
  }
  return parts;
}

/**
 * One layer of a tile, or null when the tile has none of that name:
 * { extent, features: [{ type, props, parts }] }. `want(type, props)`, when
 * given, says which features to read the geometry of (the rest are left out).
 */
export function readLayer(bytes, name, want = null) {
  const p = new Pbf(bytes);
  while (p.pos < p.end) {
    const tag = p.varint();
    if (tag >> 3 === 3 && (tag & 7) === 2) {
      const [s, e] = p.bytes();
      const layer = readLayerAt(bytes, s, e, name, want);
      if (layer) return layer;
    } else {
      p.skip(tag & 7);
    }
  }
  return null;
}

function readLayerAt(bytes, start, end, name, want) {
  const p = new Pbf(bytes, start, end);
  let layerName = null, extent = 4096;
  const keys = [], values = [], feats = [];
  while (p.pos < end) {
    const tag = p.varint();
    const f = tag >> 3, wire = tag & 7;
    if (f === 1 && wire === 2) {
      layerName = p.string();
      if (layerName !== name) return null;
    } else if (f === 2 && wire === 2) feats.push(p.bytes());
    else if (f === 3 && wire === 2) keys.push(p.string());
    else if (f === 4 && wire === 2) { const [s, e] = p.bytes(); values.push(readValue(new Pbf(bytes, s, e), e)); }
    else if (f === 5 && wire === 0) extent = p.varint();
    else p.skip(wire);
  }
  if (layerName !== name) return null;
  const features = [];
  for (const [s, e] of feats) {
    const q = new Pbf(bytes, s, e);
    let type = 0, tags = null, geom = null;
    while (q.pos < e) {
      const tag = q.varint();
      const f = tag >> 3, wire = tag & 7;
      if (f === 2 && wire === 2) tags = q.bytes();
      else if (f === 3 && wire === 0) type = q.varint();
      else if (f === 4 && wire === 2) geom = q.bytes();
      else q.skip(wire);
    }
    const props = {};
    if (tags) {
      const t = new Pbf(bytes, tags[0], tags[1]);
      while (t.pos < tags[1]) {
        const k = keys[t.varint()], v = values[t.varint()];
        if (k !== undefined) props[k] = v;
      }
    }
    if (want && !want(type, props)) continue;
    features.push({ type, props, parts: geom ? readGeometry(new Pbf(bytes, geom[0], geom[1]), geom[1]) : [] });
  }
  return { extent, features };
}

/** A tile's bytes, unpacked when they came gzipped without the browser doing it. */
export async function tileBytes(buffer) {
  const b = new Uint8Array(buffer);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b;
  const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
