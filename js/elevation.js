// ---------------------------------------------------------------------------
// TileStore — the digital elevation model.
//
// Tiles are 256×256 Terrarium PNGs decoded once into Int16 metres and cached
// for the session. The critical design point is that the horizon ray-marcher
// must never wait on the network: every tile it will touch is planned and
// downloaded in parallel first (see prefetch), so the march itself runs as
// pure synchronous maths. Fetching lazily inside the march turns one round
// trip per tile into a serial stall and makes first load take half a minute.
// ---------------------------------------------------------------------------

import { TILE_HOSTS, FALLBACK_TILE_HOST, TILE_TIMEOUT_MS, PROBE_TIMEOUT_MS,
         TILE_CONCURRENCY, MAX_TILES, zoomForDistance } from './config.js';
import { lonLatToGlobalPx } from './geo.js';

/** fetch with a hard deadline, plus an optional external abort signal. */
export async function fetchWithTimeout(url, ms, outerSignal) {
  if (outerSignal?.aborted) throw new DOMException('cancelled', 'AbortError');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('timeout')), ms);
  const onAbort = () => ac.abort(outerSignal.reason);
  outerSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(url, { signal: ac.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onAbort);
  }
}

/** Run `fn` over items with bounded concurrency. */
async function pool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

export class TileStore {
  constructor() {
    this.tiles = new Map();     // "z/x/y" -> { status: 'ok'|'bad', data?: Int16Array, used }
    this.pending = new Map();   // "z/x/y" -> Promise
    this.loadedCount = 0;
    this.failedCount = 0;
    this.clock = 0;             // monotonic counter for LRU eviction
    this.host = null;           // chosen tile mirror (null until probed)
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

  /**
   * Pick the fastest reachable mirror, once per session. Races a probe of the
   * single world tile (z0) against every host; the first that answers wins.
   * If none does, we keep the canonical bucket and let normal errors surface.
   */
  async chooseHost() {
    if (this.host) return this.host;
    const probe = async (host) => {
      const res = await fetchWithTimeout(host(0, 0, 0), PROBE_TIMEOUT_MS);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.arrayBuffer();
      return host;
    };
    try {
      this.host = await Promise.any(TILE_HOSTS.map(probe));
    } catch {
      this.host = FALLBACK_TILE_HOST;
    }
    return this.host;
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

  /**
   * Sample at the best zoom that is actually in memory.
   *
   * The march loads fine tiles nearby and coarse ones far away, so a map or
   * overview asking at a single zoom finds holes. Falling back to a coarser
   * level (and then a finer one) returns real elevation wherever any tile
   * covering the point has been loaded.
   */
  sampleBest(lat, lon, preferredZ) {
    for (const dz of [0, -1, 1, -2, 2]) {
      const z = preferredZ + dz;
      if (z < 1 || z > 15) continue;
      const v = this.trySample(lat, lon, z);
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /** Make sure the tile containing (lat, lon) at zoom z is in memory. */
  ensure(lat, lon, z) {
    const { tx, ty } = this._locate(lat, lon, z);
    return this.fetchTile(z, tx, ty);
  }

  /**
   * Download every planned tile in parallel. `plan` comes from planTiles()
   * in horizon.js, so after this resolves the ray-march needs no network.
   */
  async prefetch(plan, onProgress, signal) {
    await this.chooseHost();
    const missing = plan.filter(t => !this.tiles.has(`${t.z}/${t.x}/${t.y}`));
    let done = 0;
    onProgress?.(0, missing.length);
    await pool(missing, TILE_CONCURRENCY, async (t) => {
      if (signal?.aborted) return;
      await this.fetchTile(t.z, t.x, t.y, signal);
      onProgress?.(++done, missing.length);
    });
    return missing.length;
  }

  fetchTile(z, x, y, signal) {
    const key = `${z}/${x}/${y}`;
    if (this.tiles.has(key)) return Promise.resolve();
    if (this.pending.has(key)) return this.pending.get(key);

    // Working-set cap: evict cold tiles instead of silently failing new ones.
    // With the service-worker cache (sw.js) a re-fetch is a local disk read.
    if (this.tiles.size + this.pending.size >= MAX_TILES) this._evict(64);

    const p = (async () => {
      try {
        const url = (this.host ?? FALLBACK_TILE_HOST)(z, x, y);
        const res = await fetchWithTimeout(url, TILE_TIMEOUT_MS, signal);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bmp = await createImageBitmap(await res.blob());
        // Decode is synchronous, so the shared scratch canvas is safe even
        // with many fetches in flight.
        this._ctx.drawImage(bmp, 0, 0);
        const img = this._ctx.getImageData(0, 0, 256, 256).data;
        bmp.close?.();
        // Int16 metres: half the RAM of floats; the ±0.5 m rounding is noise
        // next to the DEM's own ~30 m horizontal resolution.
        //
        // The tiles carry the depth of the sea floor under every ocean and
        // fjord. What you see from a shore is the water's surface, so depths
        // are lifted to sea level: a fjord is a flat sheet of water, not a
        // canyon, and someone on a ferry stands at 0 m, not on the bottom.
        // (The price is that dry land below sea level — the Dead Sea shore —
        // reads as 0 m too.)
        const data = new Int16Array(256 * 256);
        for (let i = 0, j = 0; i < data.length; i++, j += 4) {
          const m = Math.round((img[j] * 256 + img[j + 1] + img[j + 2] / 256) - 32768);
          data[i] = m > 0 ? m : 0;
        }
        this.tiles.set(key, { status: 'ok', data, used: ++this.clock });
        this.loadedCount++;
      } catch (_) {
        // Ocean tiles, timeouts and network hiccups land here → sea level.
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
   * Async sample at a point `distFromObserver` metres away (distance picks
   * the zoom). Always resolves to a number.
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
