// ---------------------------------------------------------------------------
// Named summits from OpenStreetMap (natural=peak / volcano, and the small
// tops mapped as natural=hill) via the Overpass API. Peaks are annotated with distance, bearing and apparent
// elevation angle from the observer, then tested for line-of-sight against
// the DEM so hidden summits don't get labelled onto the ridge in front.
//
// Every named summit in the area is asked for, with no cap: a capped answer
// is an arbitrary slice of the map (Overpass returns elements in id or
// quadtile order, not by height or distance), and in a mountain region such
// as Møre og Romsdal a 50 km circle holds thousands of mapped tops. The last
// answers are kept in the browser, so a place visited before is named at
// once, and still named when the peak service is busy or the phone offline.
// ---------------------------------------------------------------------------

import { OVERPASS_ENDPOINTS, OVERPASS_TIMEOUT_MS, PEAK_CACHE_NAME, PEAK_FRESH_MS } from './config.js';
import { bearing, haversine, wrap360 } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';

/** Overpass refuses nothing this size, but beyond it the answer gets heavy. */
export const MAX_PEAK_RADIUS = 100000;

export const NAME_KEY = '^name(:[A-Za-z_-]+)?$';

/**
 * The Overpass question. Named summits: all of them, and the named small
 * tops (natural=hill — a knoll above a village, a hump on a ridge) with
 * them. With unnamed ones too, the named still come first and complete, and
 * at most `unnamedCap` unnamed summits are added, so a cap can never cost a
 * name. Unnamed hills are never asked for: they would bury the view.
 */
export function peakQuery(lat, lon, radiusM, { includeUnnamed = false, unnamedCap = 4000 } = {}) {
  const r = Math.min(Math.round(radiusM), MAX_PEAK_RADIUS);
  const at = `(around:${r},${lat.toFixed(5)},${lon.toFixed(5)})`;
  const named = `[~"${NAME_KEY}"~"."]`;
  if (!includeUnnamed) {
    return `[out:json][timeout:25];
(
  node["natural"="peak"]${named}${at};
  node["natural"="volcano"]${named}${at};
  node["natural"="hill"]${named}${at};
);
out body qt;`;
  }
  return `[out:json][timeout:40];
node["natural"~"^(peak|volcano)$"]${at}->.all;
node.all${named}->.named;
(.all; - .named;)->.unnamed;
node["natural"="hill"]${named}${at}->.hills;
.named out body qt;
.hills out body qt;
.unnamed out body qt ${unnamedCap};`;
}

const hostOf = (url) => { try { return new URL(url).host; } catch { return String(url); } };
const abortError = (signal) => (signal?.reason?.name === 'AbortError' ? signal.reason : new DOMException('cancelled', 'AbortError'));

/**
 * Ask Overpass a question. Tries each instance in turn, each with its own
 * deadline (covering the whole answer, not just the headers). An answer
 * that reports a server-side error is treated as a failure, because
 * Overpass sends whatever it had gathered when it ran out of time — a
 * partial list would quietly lose names. Resolves to { json, source }; the
 * error it throws when every instance failed carries `failures`.
 */
export async function askOverpass(query, signal, {
  endpoints = OVERPASS_ENDPOINTS,
  timeoutMs = OVERPASS_TIMEOUT_MS,
  fetchImpl = (u, o) => fetch(u, o),
} = {}) {
  const body = 'data=' + encodeURIComponent(query);
  const failures = [];

  for (const url of endpoints) {
    if (signal?.aborted) throw abortError(signal);
    const ac = new AbortController();
    const onAbort = () => ac.abort(abortError(signal));
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: ac.signal,
      });
      if (!res.ok) throw new Error(res.status === 429 ? 'busy (HTTP 429)' : `HTTP ${res.status}`);
      const json = await res.json();
      if (typeof json?.remark === 'string' && /error|timed out|memory|too many|abort/i.test(json.remark)) {
        throw new Error(json.remark.replace(/\s+/g, ' ').trim().slice(0, 140));
      }
      return { json, source: hostOf(url) };
    } catch (e) {
      if (signal?.aborted) throw abortError(signal);
      failures.push(`${hostOf(url)}: ${e?.message ?? e}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  const err = new Error(failures.join('; ') || 'No peak service configured');
  err.failures = failures;
  throw err;
}

/**
 * Fetch the summits within `radiusM` of a point.
 * Resolves to { peaks, source, lat, lon, radius, unnamed, at }.
 */
export async function fetchPeaks(lat, lon, radiusM, signal, {
  includeUnnamed = false,
  endpoints = OVERPASS_ENDPOINTS,
  timeoutMs = OVERPASS_TIMEOUT_MS,
  fetchImpl = (u, o) => fetch(u, o),
} = {}) {
  const radius = Math.min(Math.round(radiusM), MAX_PEAK_RADIUS);
  const { json, source } = await askOverpass(peakQuery(lat, lon, radius, { includeUnnamed }), signal,
    { endpoints, timeoutMs, fetchImpl });
  const peaks = [];
  for (const el of json?.elements ?? []) {
    if (el?.type && el.type !== 'node') continue;
    if (!Number.isFinite(el?.lat) || !Number.isFinite(el?.lon)) continue;
    peaks.push(toPeak(el));
  }
  return { peaks, source, lat, lon, radius, unnamed: includeUnnamed, at: Date.now() };
}

function toPeak(el) {
  const t = el.tags ?? {};
  return {
    id: el.id,
    kind: t.natural === 'hill' ? 'hill' : 'peak',
    lat: el.lat,
    lon: el.lon,
    name: displayName(t),
    ele: parseEle(t.ele),
    tags: pickTags(t),
  };
}

/** Languages to fall back on when a summit has no plain `name`. */
function preferredLanguages() {
  const out = [];
  try {
    for (const l of (globalThis.navigator?.languages ?? [globalThis.navigator?.language])) {
      const code = String(l ?? '').toLowerCase().split('-')[0];
      if (code && !out.includes(code)) out.push(code);
    }
  } catch { /* no navigator */ }
  // Norwegian has three codes in use on the map; treat them as one.
  if (out.some(c => c === 'nb' || c === 'nn' || c === 'no')) out.push('nb', 'no', 'nn');
  out.push('en');
  return out;
}

/**
 * The name to show: the summit's own `name`, else a name in one of the
 * reader's languages, else any language-tagged name at all.
 */
export function displayName(tags = {}) {
  const ok = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  if (ok(tags.name)) return ok(tags.name);
  for (const lang of preferredLanguages()) if (ok(tags[`name:${lang}`])) return ok(tags[`name:${lang}`]);
  for (const [k, v] of Object.entries(tags)) if (/^name:[A-Za-z_-]+$/.test(k) && ok(v)) return ok(v);
  return null;
}

/**
 * The few extra tags the information card uses: links out, other names, and
 * prominence where a mapper has recorded it. Everything else is dropped so a
 * few thousand peaks stay small in memory.
 */
export function pickTags(t = {}) {
  const out = {};
  const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  if (str(t.wikipedia)) out.wikipedia = str(t.wikipedia);
  if (str(t.wikidata, 40)) out.wikidata = str(t.wikidata, 40);
  if (str(t['name:en'], 120)) out['name:en'] = str(t['name:en'], 120);
  if (str(t.alt_name, 240)) out.alt_name = str(t.alt_name, 240);
  const prom = parseEle(t.prominence);
  if (prom != null && prom > 0) out.prominence = prom;
  return out;
}

/**
 * OSM `ele` is free text in practice: "1234", "1234 m", "1.234,5", "4,007 ft".
 * Parse the leading number, honour an explicit feet unit, and reject values
 * outside anything on Earth so a typo can't put a summit in the stratosphere.
 */
export function parseEle(v) {
  if (v == null) return null;
  let t = String(v).trim().toLowerCase();
  const feet = /(ft|feet|')\s*$/.test(t);
  t = t.replace(/(\d)[\s ]+(?=\d)/g, '$1');   // "1 200" → "1200"
  t = t.replace(/[^0-9.,+-].*$/, '').trim();
  // "1.234,5" is European decimal notation; "1,234.5" is thousands-separated.
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  const n = parseFloat(t);
  if (!Number.isFinite(n)) return null;
  const m = feet ? n * 0.3048 : n;
  return (m > -500 && m < 9000) ? m : null;
}

// ---- keeping answers -----------------------------------------------------------

/**
 * The last few answers, kept with the Cache API under made-up addresses that
 * carry what each one covers, so finding one never means reading them all:
 *   https://skylinear.invalid/<kind>/<lat>/<lon>/<radius>/<unnamed 0|1>/<time>
 * `kind` is "peaks" for summits and "places" for towns, islands and the like
 * (placenames.js); the two share one store and are cleared together. Without the
 * Cache API (old browsers, tests) it keeps nothing and finds nothing.
 */
export class PeakCache {
  constructor({ name = PEAK_CACHE_NAME, storage = globalThis.caches, max = 16, freshMs = PEAK_FRESH_MS, kind = 'peaks' } = {}) {
    this.name = name;
    this.storage = storage;
    this.max = max;
    this.freshMs = freshMs;
    this.kind = kind;
  }

  static keyOf(e, kind = 'peaks') {
    return `https://skylinear.invalid/${kind}/${e.lat.toFixed(5)}/${e.lon.toFixed(5)}/${Math.round(e.radius)}/${e.unnamed ? 1 : 0}/${Math.round(e.at)}`;
  }

  static parseKey(url, kind = 'peaks') {
    const m = /\/([a-z]+)\/(-?[\d.]+)\/(-?[\d.]+)\/(\d+)\/([01])\/(\d+)$/.exec(String(url));
    if (!m || m[1] !== kind) return null;
    return { lat: +m[2], lon: +m[3], radius: +m[4], unnamed: m[5] === '1', at: +m[6] };
  }

  async _entries() {
    if (!this.storage) return { cache: null, list: [] };
    const cache = await this.storage.open(this.name);
    const list = [];
    for (const req of await cache.keys()) {
      const meta = PeakCache.parseKey(req.url ?? req, this.kind);
      if (meta) list.push({ req, meta });
    }
    return { cache, list };
  }

  /**
   * The freshest saved answer that covers the whole circle asked for (an
   * answer with unnamed tops serves a question without them too), from a
   * centre no more than `maxShift` away — place names fetch their small
   * kinds only a margin past where they are shown. Resolves to
   * { ...answer, fresh } or null.
   */
  async find({ lat, lon, radius, unnamed = false, maxShift = Infinity }) {
    const { cache, list } = await this._entries();
    const covers = list
      .filter(({ meta }) => (meta.unnamed || !unnamed) &&
        haversine(meta.lat, meta.lon, lat, lon) + radius <= meta.radius + 250 &&
        haversine(meta.lat, meta.lon, lat, lon) <= maxShift)
      .sort((a, b) => b.meta.at - a.meta.at);
    for (const { req, meta } of covers) {
      const res = await cache.match(req);
      if (!res) continue;
      try {
        const data = await res.json();
        if (!Array.isArray(data?.[this.kind])) continue;
        return { ...data, ...meta, fresh: Date.now() - meta.at < this.freshMs };
      } catch { /* a damaged entry: try the next */ }
    }
    return null;
  }

  /** Keep an answer; the oldest go once there are more than `max`. */
  async put(answer) {
    const { cache, list } = await this._entries();
    if (!cache) return;
    const key = PeakCache.keyOf(answer, this.kind);
    // One answer per place: a newer one for the same circle replaces it.
    for (const { req, meta } of list) {
      if (meta.unnamed === !!answer.unnamed && meta.radius === Math.round(answer.radius) &&
          haversine(meta.lat, meta.lon, answer.lat, answer.lon) < 50) await cache.delete(req);
    }
    const body = JSON.stringify({ source: answer.source, [this.kind]: answer[this.kind] });
    await cache.put(key, new Response(body, { headers: { 'Content-Type': 'application/json' } }));
    const after = (await this._entries()).list.sort((a, b) => b.meta.at - a.meta.at);
    for (const { req } of after.slice(this.max)) await cache.delete(req);
  }

  async count() {
    return (await this._entries()).list.length;
  }

  async clear() {
    if (this.storage) await this.storage.delete(this.name);
  }
}

/** Stores from earlier versions, whose answers lack what this one asks for. */
export async function dropOldPeakCaches(storage = globalThis.caches, keep = PEAK_CACHE_NAME) {
  if (!storage?.keys) return 0;
  let n = 0;
  for (const name of await storage.keys()) {
    if (/^skylinear-peaks-v\d+$/.test(name) && name !== keep) { await storage.delete(name); n++; }
  }
  return n;
}

// ---- what can be seen ------------------------------------------------------------

/**
 * Hidden without tracing a line of sight: the summit is below the skyline
 * and further away than the ridge that forms the skyline there — on both of
 * the computed rays either side of it, with a margin in angle and distance,
 * so a summit standing in a notch between two rays is still traced.
 */
export function behindSkyline(h, p) {
  const a = wrap360(p.az) / h.azStep;
  const i0 = ((Math.floor(a) % h.n) + h.n) % h.n, i1 = (i0 + 1) % h.n;
  const blockAng = Math.min(h.skyline[i0], h.skyline[i1]);
  const blockDist = Math.max(h.skyDist[i0], h.skyDist[i1]);
  return blockDist > 0 && p.angle < blockAng - 0.2 && p.dist > blockDist + 300;
}

/**
 * One label per summit. Keep the highest of several nodes within `m` metres
 * of each other, and of nodes with the same name within `sameName` metres —
 * an imported point and a hand-mapped one for one top are often a few
 * hundred metres apart, and the same name twice on one ridge reads as a
 * mistake.
 */
export function dedupeNearby(sortedHighFirst, m = 150, sameName = 1000) {
  const near = dedupeByDistance(sortedHighFirst, m);
  const kept = [];
  const byName = new Map();
  for (const p of near) {
    const key = p.name ? p.name.trim().toLocaleLowerCase('nb') : null;
    if (key) {
      const twins = byName.get(key) ?? [];
      if (twins.some(q => haversine(p.lat, p.lon, q.lat, q.lon) < sameName)) continue;
      twins.push(p);
      byName.set(key, twins);
    }
    kept.push(p);
  }
  return kept;
}

function dedupeByDistance(sortedHighFirst, m) {
  const kept = [];
  const grid = new Map();
  const cellLat = m / 111320;
  for (const p of sortedHighFirst) {
    const cellLon = cellLat / Math.max(0.05, Math.cos(p.lat * Math.PI / 180));
    const gx = Math.floor(p.lon / cellLon), gy = Math.floor(p.lat / cellLat);
    let dup = false;
    for (let dx = -1; dx <= 1 && !dup; dx++) {
      for (let dy = -1; dy <= 1 && !dup; dy++) {
        for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (haversine(p.lat, p.lon, q.lat, q.lon) < m) { dup = true; break; }
        }
      }
    }
    if (dup) continue;
    kept.push(p);
    const k = `${gx},${gy}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  }
  return kept;
}

const now = () => (globalThis.performance?.now?.() ?? Date.now());

/**
 * Enrich raw peaks with geometry relative to the observer, fill missing
 * elevations from the DEM, run visibility tests, and return the visible
 * ones, highest first.
 *
 * Every summit is tested, not just the highest: from a valley floor the tops
 * that can be seen are the near walls' own, often lower than the distant
 * giants they hide. Three steps, cheapest first:
 *   1. at the computed skyline (within a hair) → it is the skyline: visible;
 *   2. below it and beyond the ridge that forms it → hidden (behindSkyline);
 *   3. otherwise a foreground top: trace the line of sight, nearest first.
 * `maxTrace` bounds step 3 for very open views; the nearest are traced.
 */
export async function annotatePeaks(rawPeaks, store, horizon, { includeUnnamed = false, includeHills = true, maxTrace = 2500 } = {}) {
  const { lat, lon, obsElev, maxDist } = horizon;
  const peaks = [];

  for (const p of rawPeaks) {
    if (!includeUnnamed && !p.name) continue;
    if (!includeHills && p.kind === 'hill') continue;

    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist < 150 || dist > maxDist) continue;

    // Two heights, deliberately. The OSM `ele` tag is the authoritative
    // number to SHOW. But the visibility test marches through the DEM, and
    // the two disagree by tens of metres all the time — if the tag is the
    // lower of the pair, the terrain at the summit rises above the peak's
    // own computed angle and a plainly visible mountain gets culled as
    // "hidden behind something". So geometry uses whichever is higher.
    const demEle = await store.sample(p.lat, p.lon, dist);
    const ele = p.ele ?? demEle;
    const eleGeom = Math.max(ele, demEle);

    peaks.push({
      ...p,
      ele,
      eleSource: p.ele != null ? 'map' : 'dem',
      eleGeom,
      dist,
      az: bearing(lat, lon, p.lat, p.lon),
      angle: apparentAngle(eleGeom, obsElev, dist),
    });
  }

  // Highest first, so of several nodes for one summit (OSM often has a few)
  // the highest is the one kept.
  peaks.sort((a, b) => (b.eleGeom ?? 0) - (a.eleGeom ?? 0));
  const deduped = dedupeNearby(peaks, 150);

  const toTrace = [];
  for (const p of deduped) {
    const hAng = horizonAngleAt(horizon, p.az);
    if (p.angle >= hAng - 0.12) {
      // At (or above) the computed skyline → it *is* the skyline here.
      p.visible = true;
      p.onSkyline = true;
    } else {
      p.onSkyline = false;
      p.visible = false;
      if (!behindSkyline(horizon, p)) toTrace.push(p);
    }
  }

  // Below the skyline but in front of it: could be a visible foreground top.
  toTrace.sort((a, b) => a.dist - b.dist);
  let since = now();
  for (const p of toTrace.slice(0, maxTrace)) {
    // Line-of-sight tests are pure maths once tiles are cached; breathe
    // every few milliseconds so the view keeps rendering while they run.
    if (now() - since > 12) {
      await new Promise(r => setTimeout(r, 0));
      since = now();
    }
    p.visible = await isPeakVisible(store, lat, lon, obsElev, { ...p, ele: p.eleGeom });
  }

  const visible = deduped.filter(p => p.visible);
  for (const p of visible) {
    // Label priority. "Relief" is how far the summit stands clear of the
    // horizon a couple of degrees to either side — a cheap prominence proxy.
    // A lone horn outranks a high point on a long plateau, which is what the
    // eye actually looks for.
    const relief = p.angle - Math.max(
      horizonAngleAt(horizon, p.az - 2.5),
      horizonAngleAt(horizon, p.az + 2.5));
    p.relief = relief;
    // A small top yields to a summit when their labels would collide.
    p.score = relief * 2.5 + p.angle + (p.onSkyline ? 1.5 : 0) - (p.kind === 'hill' ? 3 : 0);
  }
  return visible;
}
