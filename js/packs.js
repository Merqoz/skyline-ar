// ---------------------------------------------------------------------------
// What our own static packs have in common (summit-pack/ in this repository
// builds them once a month): a 1° grid of gzip-compressed JSON tiles, an
// index.json with a bitmap of the tiles that exist, read with a deadline,
// a few at a time, and looked for again later when the pack is missing.
//
//   peakpack.js   the summit pack (OpenStreetMap):  peaks/v1/
//   placepack.js  the place pack (GeoNames):        places/v1/
// ---------------------------------------------------------------------------

import { haversine } from './geo.js';

const INDEX_TTL_MS = 12 * 3600 * 1000;   // the index is read again after this long (a new month's pack)
const INDEX_RETRY_MS = 3600 * 1000;      // no pack, or a broken one: look again after an hour
export const TILE_TIMEOUT_MS = 20000;
export const CONCURRENCY = 6;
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

export function base64Bytes(s) {
  if (typeof s !== 'string') return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/** Check an index's grid (format and version are each pack's own); throws a PackError. */
export function checkGrid(json, { format, version, what }) {
  if (json?.format !== format) throw new PackError(`there is no ${what} at this address`, 'absent');
  if (json.v !== version) throw new PackError(`the ${what} is version ${json.v}; this app reads version ${version}`);
  const { cell, rows, cols } = json;
  if (!(cell > 0) || rows !== Math.round(180 / cell) || cols !== Math.round(360 / cell)) {
    throw new PackError(`the ${what}’s grid is not one this app reads`);
  }
}

/** A bitmap of tiles from its base64, checked against the grid. */
export function gridBits(json, b64, what) {
  const bits = base64Bytes(b64);
  if (bits.length * 8 < json.rows * json.cols) throw new PackError(`the ${what}’s index is cut short`);
  return bits;
}

/** Does the bitmap hold a tile for this cell? `g` is { cols, bits }. */
export function hasCell(g, row, col) {
  const i = row * g.cols + col;
  return ((g.bits[i >> 3] >> (i & 7)) & 1) === 1;
}

/** The longitude in [w, e] nearest to lon, going round the date line if that is shorter. */
function nearestLon(lon, w, e) {
  const dw = wrap(lon - w), de = wrap(lon - e);
  if (dw >= 0 && de <= 0) return lon;
  return Math.abs(dw) <= Math.abs(de) ? w : e;
}

/**
 * The cells, among those a bitmap holds, that a circle touches, as [row, col].
 * `g` is { cell, rows, cols, bits }. A cell is taken when its nearest point
 * is within the radius (plus 1 km for the small difference between that and
 * the true nearest point on a sphere).
 */
export function cellsForCircle(g, lat, lon, radiusM) {
  const { cell, rows, cols } = g;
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
      if (!hasCell(g, r, col)) continue;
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

/** "1 Dec 2026" from the index's ISO time (or the text as it is, if it is not one). */
export function builtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10)
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Run `fn` over `items`, at most `n` at a time; rejects with the first failure. */
export async function pool(items, n, fn) {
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
export function deadline(outer, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new PackError(`no answer in ${Math.round(ms / 1000)} s`)), ms);
  const onAbort = () => ctl.abort(outer.reason);
  if (outer) {
    if (outer.aborted) ctl.abort(outer.reason);
    else outer.addEventListener('abort', onAbort, { once: true });
  }
  return { signal: ctl.signal, done: () => { clearTimeout(timer); outer?.removeEventListener?.('abort', onAbort); } };
}

/**
 * One pack at an address: its index (read at most every 12 h; a missing
 * pack is looked for again after an hour) and its tiles. Each pack says how
 * to read its index (readIndexJson) and what its tiles hold.
 */
/**
 * Where to look for a pack. `url` as configured: an address, '' for beside
 * the app (`sub`, e.g. 'peaks/v1/', under the page's own address — only on
 * a web page), or 'off'. Returns { base, beside }; base '' means no pack.
 */
export function packAddress(url, sub, here = globalThis.location?.href) {
  const u = String(url ?? '').trim();
  if (u === 'off') return { base: '', beside: false };
  if (u) return { base: u, beside: false };
  try {
    const page = new URL(here);
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return { base: '', beside: false };
    return { base: new URL(sub, page).href, beside: true };
  } catch { return { base: '', beside: false }; }
}

export class StaticPack {
  /**
   * base       the pack's address, ending in /v1/; empty = no pack
   * beside     looked for beside the app rather than set: its absence is
   *            the normal case (most sites have none) and is not reported
   * what       how it is named in messages ('summit pack', 'place pack')
   * fetchImpl  fetch, or a stand-in for tests
   */
  constructor({ base = '', beside = false, what = 'pack', fetchImpl = (u, o) => fetch(u, o), now = () => Date.now() } = {}) {
    this.base = base ? (base.endsWith('/') ? base : `${base}/`) : '';
    this.beside = !!(this.base && beside);
    this.what = what;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.ix = null;
    this.ixAt = 0;
    this.loading = null;
    this.fail = null;        // { at, error } — the last time the index could not be had
  }

  get enabled() { return !!this.base; }

  /** Subclasses check their own format and decode their bitmaps here. */
  readIndexJson(json) { return json; }

  /** Not there, where it was only looked for: nothing to report. */
  quietAbsence(e) { return this.beside && !this.ix && e?.kind === 'absent'; }

  /** For the status line: 'off' | 'unknown' | 'ready' | 'absent' | 'failed', and what is known. */
  state() {
    if (!this.enabled) return { status: 'off' };
    if (this.beside && !this.ix && this.fail?.error.kind === 'absent') return { status: 'off', beside: true };
    if (this.ix) return { status: 'ready', built: this.ix.built, count: this.ix.count, source: this.ix.source, host: this.host() };
    if (this.fail) return { status: this.fail.error.kind, error: this.fail.error.message, host: this.host() };
    return { status: 'unknown', host: this.host() };
  }

  host() {
    try { return new URL(this.base, globalThis.location?.href ?? 'http://localhost/').host; } catch { return this.base; }
  }

  async index({ signal, fresh = false } = {}) {
    if (!this.enabled) throw new PackError(`no ${this.what} address is set`, 'off');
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
      if (res.status === 404) throw new PackError(`there is no ${this.what} at this address`, 'absent');
      if (!res.ok) throw new PackError(`the ${this.what}’s index: HTTP ${res.status}`);
      let json;
      try { json = await res.json(); } catch { throw new PackError(`there is no ${this.what} at this address`, 'absent'); }
      const ix = this.readIndexJson(json);
      this.ix = ix;
      this.ixAt = this.now();
      this.fail = null;
      return ix;
    } catch (e) {
      if (signal?.aborted) throw e;
      const err = e instanceof PackError ? e : new PackError(`the ${this.what} could not be reached (${e?.message ?? e})`);
      this.fail = { at: this.now(), error: err };
      throw err;
    } finally {
      dl.done();
    }
  }

  /** One tile's JSON, or null when there is none (404). `path` is relative to the pack, e.g. 't/152/187.json.gz'. */
  async tile(path, signal, version) {
    const dl = deadline(signal, TILE_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.base}${path}`, { signal: dl.signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new PackError(`tile ${path}: HTTP ${res.status}`);
      const json = JSON.parse(await tileText(new Uint8Array(await res.arrayBuffer())));
      if (json?.v !== version) throw new PackError(`tile ${path} is not one this app reads`);
      return json;
    } catch (e) {
      if (signal?.aborted) throw e;
      throw e instanceof PackError ? e : new PackError(`tile ${path} could not be read (${e?.message ?? e})`);
    } finally {
      dl.done();
    }
  }

  /**
   * The tiles of one bitmap that a circle touches, each handed to `each(json)`.
   * `grid(ix)` picks the bitmap from the index; `path(r, c)` names a tile.
   * A tile the index promised but the server lacks: the index is read again
   * once (a new month's pack may have dropped it), and if the fresh index
   * still promises it, the read fails.
   */
  async readCircle({ lat, lon, radius }, { signal, grid, path, version, each }) {
    let ix = await this.index({ signal });
    const cells = cellsForCircle(grid(ix), lat, lon, radius);
    let stale = false;
    await pool(cells, CONCURRENCY, async ([r, c]) => {
      let json = await this.tile(path(r, c), signal, version);
      if (!json) {
        if (!stale) { stale = true; ix = await this.index({ signal, fresh: true }); }
        if (hasCell(grid(ix), r, c)) throw new PackError(`tile ${path(r, c)} is missing`);
        return;
      }
      each(json);
    });
    return { ix, cells: cells.length };
  }
}
