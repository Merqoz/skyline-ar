// ---------------------------------------------------------------------------
// TileStore — lazy-loading digital elevation model.
//
// Tiles are 256×256 Terrarium PNGs. Each is decoded once into a Float32Array
// of metres and cached for the session. Sampling has a synchronous fast path
// (tile already decoded) so the horizon ray-marcher stays cheap.
// ---------------------------------------------------------------------------

import { TILE_URL, MAX_TILES, zoomForDistance } from './config.js';
import { lonLatToGlobalPx } from './geo.js';

export class TileStore {
  constructor() {
    this.tiles = new Map();     // "z/x/y" -> { status: 'ok'|'bad', data?: Int16Array, used }
    this.pending = new Map();   // "z/x/y" -> Promise
    this.loadedCount = 0;
    this.failedCount = 0;
    this.clock = 0;             // monotonic counter for LRU eviction
    this.onTile = null;         // progress callback

    this._cv = document.createElement('canvas');
    this._cv.width = this._cv.height = 256;
    this._ctx = this._cv.getContext('2d', { willReadFrequently: true });
  }

  reset() {
    this.tiles.clear();
    this.pending.clear();
    this.loadedCount = 0;
    this.failedCount = 0;
  }

  /** Drop the n least-recently-used tiles (failed ones age out first). */
  _evict(n) {
    const cold = [...this.tiles.entries()]
      .sort((a, b) => (a[1].used ?? 0) - (b[1].used ?? 0));
    for (let i = 0; i < Math.min(n, cold.length); i++) this.tiles.delete(cold[i][0]);
  }

  /** Forget failed tiles so the next terrain load re-fetches them. */
  clearFailed() {
    for (const [k, t] of this.tiles) if (t.status !== 'ok') this.tiles.delete(k);
  }

  _locate(lat, lon, z) {
    const { px, py } = lonLatToGlobalPx(lon, lat, z);
    const tx = Math.floor(px / 256);
    const ty = Math.floor(py / 256);
    return { tx, ty, fx: px - tx * 256, fy: py - ty * 256 };
  }

  /**
   * Synchronous sample. Returns metres, or `undefined` when the tile has not
   * been decoded yet (caller should `ensure()` and retry), or 0 for tiles
   * that failed to load (treated as sea level).
   */
  trySample(lat, lon, z) {
    const { tx, ty, fx, fy } = this._locate(lat, lon, z);
    const t = this.tiles.get(`${z}/${tx}/${ty}`);
    if (!t) return undefined;
    t.used = ++this.clock;
    if (t.status !== 'ok') return 0;

    // Bilinear inside the tile (clamped at edges; a one-pixel seam error is
    // far below the DEM's own noise floor).
    const x0 = Math.min(254, Math.max(0, Math.floor(fx - 0.5)));
    const y0 = Math.min(254, Math.max(0, Math.floor(fy - 0.5)));
    const dx = Math.min(1, Math.max(0, fx - 0.5 - x0));
    const dy = Math.min(1, Math.max(0, fy - 0.5 - y0));
    const d = t.data, i = y0 * 256 + x0;
    const top = d[i] * (1 - dx) + d[i + 1] * dx;
    const bot = d[i + 256] * (1 - dx) + d[i + 257] * dx;
    return top * (1 - dy) + bot * dy;
  }

  /** Make sure the tile containing (lat, lon) at zoom z is in memory. */
  ensure(lat, lon, z) {
    const { tx, ty } = this._locate(lat, lon, z);
    return this._fetchTile(z, tx, ty);
  }

  _fetchTile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (this.tiles.has(key)) return Promise.resolve();
    if (this.pending.has(key)) return this.pending.get(key);

    // Working-set cap: evict cold tiles instead of silently failing new
    // ones. With the service-worker cache (sw.js) a re-fetch of an evicted
    // tile is a local disk read, so this bounds memory without losing data.
    if (this.tiles.size + this.pending.size >= MAX_TILES) this._evict(48);

    const p = (async () => {
      try {
        const res = await fetch(TILE_URL(z, x, y));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bmp = await createImageBitmap(await res.blob());
        this._ctx.drawImage(bmp, 0, 0);
        const img = this._ctx.getImageData(0, 0, 256, 256).data;
        // Int16 metres: half the RAM of floats; the ±0.5 m rounding is noise
        // next to the DEM's own ~30 m horizontal resolution.
        const data = new Int16Array(256 * 256);
        for (let i = 0, j = 0; i < data.length; i++, j += 4) {
          data[i] = Math.round((img[j] * 256 + img[j + 1] + img[j + 2] / 256) - 32768);
        }
        this.tiles.set(key, { status: 'ok', data, used: ++this.clock });
        this.loadedCount++;
      } catch (_) {
        // Ocean tiles and network hiccups land here → treat as sea level.
        this.tiles.set(key, { status: 'bad', used: ++this.clock });
        this.failedCount++;
      } finally {
        this.pending.delete(key);
        this.onTile?.(this.loadedCount, this.failedCount);
      }
    })();

    this.pending.set(key, p);
    return p;
  }

  /**
   * Async sample at a point that sits `distFromObserver` metres away
   * (distance chooses the zoom level). Always resolves to a number.
   */
  async sample(lat, lon, distFromObserver) {
    const z = zoomForDistance(distFromObserver);
    let v = this.trySample(lat, lon, z);
    if (v === undefined) {
      await this.ensure(lat, lon, z);
      v = this.trySample(lat, lon, z);
    }
    return v ?? 0;
  }
}
