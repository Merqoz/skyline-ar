// ---------------------------------------------------------------------------
// Our own summit pack (summit-pack/ in this repository): every named summit,
// small top and volcano in OpenStreetMap, in 1° tiles, published as static
// files and rebuilt once a month. Read before the Overpass servers: static
// files have no rate limits and no busy hours, and an area's summits are a
// few hundred kilobytes, gzip-compressed.
//
//   <PEAK_PACK_URL>index.json              format, cell size, a bitmap of the tiles that exist
//   <PEAK_PACK_URL>t/<row>/<col>.json.gz   { v, cell: [row, col], peaks: [[id, lat, lon, {tags}], …] }
//
// Each summit keeps the OSM tags the app uses, so it is read by the same
// toPeak() as an answer from Overpass and looks the same on screen.
// ---------------------------------------------------------------------------

import { PEAK_PACK_URL } from './config.js';
import { haversine } from './geo.js';
import { MAX_PEAK_RADIUS, toPeak } from './peaks.js';

export const PACK_FORMAT = 'skylinear-summits';
export const PACK_VERSION = 1;
const INDEX_TTL_MS = 12 * 3600 * 1000;   // the index is read again after this long (a new month's pack)
const INDEX_RETRY_MS = 3600 * 1000;      // no pack, or a broken one: look again after an hour
const TILE_TIMEOUT_MS = 20000;
const CONCURRENCY = 6;
const M_PER_DEG = 111320;

export class PackError extends Error {
  /** kind  'off' no address set · 'absent' nothing at the address · 'failed' there, but could not be read */
  constructor(message, kind = 'failed') {
    super(message);
    this.name = 'PackError';
    this.kind = kind;
  }
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const wrap = (d) => ((d % 360) + 540) % 360 - 180;          // an angle difference, to [-180, 180)

function base64Bytes(s) {
  if (typeof s !== 'string') return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/** Check an index.json and decode its bitmap; throws a PackError when it is not one we can read. */
export function readIndex(json) {
  if (json?.format !== PACK_FORMAT) throw new PackError('there is no summit pack at this address', 'absent');
  if (json.v !== PACK_VERSION) throw new PackError(`the pack is version ${json.v}; this app reads version ${PACK_VERSION}`);
  const { cell, rows, cols } = json;
  if (!(cell > 0) || rows !== Math.round(180 / cell) || cols !== Math.round(360 / cell)) {
    throw new PackError('the pack’s grid is not one this app reads');
  }
  const bits = base64Bytes(json.cells);
  if (bits.length * 8 < rows * cols) throw new PackError('the pack’s index is cut short');
  return { ...json, bits, built: String(json.built ?? '') };
}

/** Does the pack hold a tile for this cell? */
export function hasCell(ix, row, col) {
  const i = row * ix.cols + col;
  return ((ix.bits[i >> 3] >> (i & 7)) & 1) === 1;
}

/** The longitude in [w, e] nearest to lon, going round the date line if that is shorter. */
function nearestLon(lon, w, e) {
  const dw = wrap(lon - w), de = wrap(lon - e);
  if (dw >= 0 && de <= 0) return lon;
  return Math.abs(dw) <= Math.abs(de) ? w : e;
}

/**
 * The cells, among those the pack holds, that a circle touches, as [row, col].
 * A cell is taken when its nearest point is within the radius (plus 1 km for
 * the small difference between that and the true nearest point on a sphere).
 */
export function cellsForCircle(ix, lat, lon, radiusM) {
  const { cell, rows, cols } = ix;
  const dLat = radiusM / M_PER_DEG;
  const south = Math.max(-90, lat - dLat), north = Math.min(90, lat + dLat);
  const r0 = clamp(Math.floor((south + 90) / cell), 0, rows - 1);
  const r1 = clamp(Math.floor((north + 90) / cell), 0, rows - 1);
  const cosMin = Math.cos(Math.max(Math.abs(south), Math.abs(north)) * Math.PI / 180);
  const dLon = cosMin < 1e-6 ? 180 : Math.min(180, dLat / cosMin);
  const out = [], seen = new Set();
  for (let r = r0; r <= r1; r++) {
    const cs = -90 + r * cell;
    const nearLat = clamp(lat, cs, cs + cell);
    const c0 = Math.floor((lon - dLon + 180) / cell), c1 = Math.floor((lon + dLon + 180) / cell);
    for (let c = c0; c <= c1 && c - c0 < cols; c++) {
      const col = ((c % cols) + cols) % cols;
      const key = r * cols + col;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!hasCell(ix, r, col)) continue;
      const cw = -180 + col * cell;
      if (haversine(lat, lon, nearLat, nearestLon(lon, cw, cw + cell)) <= radiusM + 1000) out.push([r, col]);
    }
  }
  return out;
}

/** A tile's bytes as text: gzip is undone here, unless the server already did it. */
export async function tileText(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] !== 0x1f || u8[1] !== 0x8b) return new TextDecoder().decode(u8);
  if (typeof DecompressionStream !== 'function') throw new PackError('this browser cannot unpack the pack’s tiles');
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
}

/** The summits of one tile within `radius` of a point, as the app's peak objects. */
export function tilePeaks(json, { lat, lon, radius }) {
  const out = [];
  for (const row of json?.peaks ?? []) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const [id, la, lo, tags] = row;
    if (!Number.isFinite(la) || !Number.isFinite(lo) || !tags || typeof tags !== 'object') continue;
    if (haversine(lat, lon, la, lo) > radius) continue;
    const p = toPeak({ id, lat: la, lon: lo, tags: { natural: 'peak', ...tags } });
    if (p.name) out.push(p);
  }
  return out;
}

/** "1 Dec 2026" from the index's ISO time (or the text as it is, if it is not one). */
function builtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10)
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Run `fn` over `items`, at most `n` at a time; rejects with the first failure. */
async function pool(items, n, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/** An AbortSignal that fires on `outer` or after `ms`. */
function deadline(outer, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new PackError(`no answer in ${Math.round(ms / 1000)} s`)), ms);
  const onAbort = () => ctl.abort(outer.reason);
  if (outer) {
    if (outer.aborted) ctl.abort(outer.reason);
    else outer.addEventListener('abort', onAbort, { once: true });
  }
  return { signal: ctl.signal, done: () => { clearTimeout(timer); outer?.removeEventListener?.('abort', onAbort); } };
}

export class SummitPack {
  /**
   * base       the pack's address, ending in peaks/v1/ (PEAK_PACK_URL); empty = no pack
   * fetchImpl  fetch, or a stand-in for tests
   */
  constructor({ base = PEAK_PACK_URL, fetchImpl = (u, o) => fetch(u, o), now = () => Date.now() } = {}) {
    this.base = base ? (base.endsWith('/') ? base : `${base}/`) : '';
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.ix = null;
    this.ixAt = 0;
    this.loading = null;
    this.fail = null;        // { at, error } — the last time the index could not be had
  }

  get enabled() { return !!this.base; }

  /** For the status line: 'off' | 'unknown' | 'ready' | 'absent' | 'failed', and what is known. */
  state() {
    if (!this.enabled) return { status: 'off' };
    if (this.ix) return { status: 'ready', built: this.ix.built, count: this.ix.count, source: this.ix.source, host: this.host() };
    if (this.fail) return { status: this.fail.error.kind, error: this.fail.error.message, host: this.host() };
    return { status: 'unknown', host: this.host() };
  }

  host() {
    try { return new URL(this.base, globalThis.location?.href ?? 'http://localhost/').host; } catch { return this.base; }
  }

  /** The pack's index (read at most every 12 h; a missing pack is looked for again after an hour). */
  async index({ signal, fresh = false } = {}) {
    if (!this.enabled) throw new PackError('no summit pack address is set', 'off');
    const t = this.now();
    if (this.ix && !fresh && t - this.ixAt < INDEX_TTL_MS) return this.ix;
    if (this.fail && !fresh && t - this.fail.at < INDEX_RETRY_MS) throw this.fail.error;
    this.loading ??= this.loadIndex(signal).finally(() => { this.loading = null; });
    return this.loading;
  }

  async loadIndex(signal) {
    const dl = deadline(signal, TILE_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.base}index.json`, { signal: dl.signal, cache: 'no-cache' });
      if (res.status === 404) throw new PackError('there is no summit pack at this address', 'absent');
      if (!res.ok) throw new PackError(`the pack’s index: HTTP ${res.status}`);
      let json;
      try { json = await res.json(); } catch { throw new PackError('there is no summit pack at this address', 'absent'); }
      const ix = readIndex(json);
      this.ix = ix;
      this.ixAt = this.now();
      this.fail = null;
      return ix;
    } catch (e) {
      if (signal?.aborted) throw e;
      const err = e instanceof PackError ? e : new PackError(`the pack could not be reached (${e?.message ?? e})`);
      this.fail = { at: this.now(), error: err };
      throw err;
    } finally {
      dl.done();
    }
  }

  async tile(row, col, signal) {
    const dl = deadline(signal, TILE_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.base}t/${row}/${col}.json.gz`, { signal: dl.signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new PackError(`tile ${row}/${col}: HTTP ${res.status}`);
      const json = JSON.parse(await tileText(new Uint8Array(await res.arrayBuffer())));
      if (json?.v !== PACK_VERSION || !Array.isArray(json.peaks)) throw new PackError(`tile ${row}/${col} is not one this app reads`);
      return json;
    } catch (e) {
      if (signal?.aborted) throw e;
      throw e instanceof PackError ? e : new PackError(`tile ${row}/${col} could not be read (${e?.message ?? e})`);
    } finally {
      dl.done();
    }
  }

  /**
   * Every named summit within `want.radius` of (want.lat, want.lon). Resolves
   * like fetchNames()'s answer, without places; throws a PackError when the
   * pack is off, missing, or a tile could not be read.
   */
  async summits(want, { signal } = {}) {
    let ix = await this.index({ signal });
    const radius = Math.min(Math.round(want.radius), MAX_PEAK_RADIUS);
    const at = { lat: want.lat, lon: want.lon, radius };
    const peaks = [];
    let cells = cellsForCircle(ix, want.lat, want.lon, radius);
    let stale = false;
    await pool(cells, CONCURRENCY, async ([r, c]) => {
      let json = await this.tile(r, c, signal);
      if (!json) {
        // The index promised this tile: perhaps a new month's pack has replaced it. Read the index again, once.
        if (!stale) { stale = true; ix = await this.index({ signal, fresh: true }); }
        if (hasCell(ix, r, c)) throw new PackError(`tile ${r}/${c} is missing`);
        json = { peaks: [] };
      }
      for (const p of tilePeaks(json, at)) peaks.push(p);
    });
    peaks.sort((a, b) => a.id - b.id);
    return {
      peaks, places: [], withPlaces: false, packed: true,
      source: `your summit pack (built ${builtDate(ix.built)})`, built: ix.built, cells: cells.length,
      lat: want.lat, lon: want.lon, radius, unnamed: false, at: this.now(),
    };
  }
}
