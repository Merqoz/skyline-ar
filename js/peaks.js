// ---------------------------------------------------------------------------
// Named summits from OpenStreetMap (natural=peak / volcano, and the small
// tops mapped as natural=hill). Peaks are annotated with distance, bearing
// and apparent elevation angle from the observer, then tested for
// line-of-sight against the DEM so hidden summits don't get labelled onto
// the ridge in front.
//
// They are asked for in one question with the place names (names.js),
// through the one polite door to the Overpass servers (overpass.js). Every
// named summit in the area is asked for, with no cap: a capped answer is an
// arbitrary slice of the map (Overpass returns elements in id or quadtile
// order, not by height or distance), and in a mountain region such as Møre
// og Romsdal a 50 km circle holds thousands of mapped tops. The answers are
// kept in the browser (PeakCache), so a place visited before is named at
// once, and still named when the name servers are busy or the phone offline.
// ---------------------------------------------------------------------------

import { PEAK_CACHE_NAME, PEAK_FRESH_MS, zoomForDistance } from './config.js';
import { DEG, bearing, haversine, wrap360 } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';
import { falsePeaks } from './falsepeaks.js';
import { crowdsOf, onTheLine, thinCrowds } from './truepeaks.js';

/** Overpass refuses nothing this size, but beyond it the answer gets heavy. */
export const MAX_PEAK_RADIUS = 100000;

export const NAME_KEY = '^name(:[A-Za-z_-]+)?$';

/** One OSM node as a summit (or small top). */
export function toPeak(el) {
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
  /**
   * kind    what the answers are: "peaks", "places" (each saved apart up to
   *         1.15), "names" (summits only) or "namesp" (summits and places,
   *         one answer, names.js)
   * fields  the lists an answer of this kind must carry
   */
  constructor({ name = PEAK_CACHE_NAME, storage = globalThis.caches, max = 16, freshMs = PEAK_FRESH_MS, kind = 'peaks',
    fields = kind === 'names' ? ['peaks'] : kind === 'namesp' ? ['peaks', 'places'] : [kind] } = {}) {
    this.name = name;
    this.storage = storage;
    this.max = max;
    this.freshMs = freshMs;
    this.kind = kind;
    this.fields = fields;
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
        if (!this.fields.every(f => Array.isArray(data?.[f]))) continue;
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
    const body = JSON.stringify({ source: answer.source, ...Object.fromEntries(this.fields.map(f => [f, answer[f]])) });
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

/**
 * Of nodes within `m` of each other, the first (highest) — except that a
 * name beats no name: an unnamed top from OpenStreetMap a metre higher than
 * the point Kartverket names there gives way to the name.
 */
function dedupeByDistance(sortedHighFirst, m) {
  const kept = [];
  const grid = new Map();
  const cellLat = m / 111320;
  const cellOf = (p) => {
    const cellLon = cellLat / Math.max(0.05, Math.cos(p.lat * Math.PI / 180));
    return `${Math.floor(p.lon / cellLon)},${Math.floor(p.lat / cellLat)}`;
  };
  const add = (p) => {
    const k = cellOf(p);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(p);
  };
  for (const p of sortedHighFirst) {
    const [gx, gy] = cellOf(p).split(',').map(Number);
    let dup = null, dupD = Infinity, named = false;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          const d = haversine(p.lat, p.lon, q.lat, q.lon);
          if (d >= m) continue;
          named ||= !!q.name;
          if (d < dupD) { dup = q; dupD = d; }
        }
      }
    }
    if (!dup) { kept.push(p); add(p); continue; }
    if (p.name && !named) {
      kept[kept.indexOf(dup)] = p;
      const cell = grid.get(cellOf(dup));
      cell.splice(cell.indexOf(dup), 1);
      add(p);
    }
  }
  return kept;
}

const now = () => (globalThis.performance?.now?.() ?? Date.now());

/** How far a name from Kartverket may be moved up to the top it names (metres walked uphill). */
export const SNAP_M = 400;
const AROUND = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const tops = new WeakMap();

/**
 * The top a name stands for. Kartverket's register gives each name a point,
 * and for a mountain that may be where a map letters it rather than its
 * highest point. From there: uphill on the terrain model, a pixel at a time,
 * until nothing around is higher — at most SNAP_M along the way, so a name
 * never climbs onto the next mountain. Read at the zoom the view uses at that
 * distance, so the top found is the one the visibility test sees; kept per
 * summit and zoom. Resolves to { lat, lon, ele, z }.
 */
export async function topNear(store, p, dist) {
  const z = zoomForDistance(dist);
  const kept = tops.get(p);
  if (kept?.z === z) return kept;
  const step = Math.max(12, 156543.03392 * Math.cos(p.lat * DEG) / 2 ** z);
  const kLat = step / 111320, kLon = step / (111320 * Math.cos(p.lat * DEG));
  const read = async (la, lo) => {
    let v = store.trySample(la, lo, z);
    if (v === undefined) {
      await store.ensure(la, lo, z);
      v = store.trySample(la, lo, z);
    }
    return v ?? 0;
  };
  let cur = { lat: p.lat, lon: p.lon, ele: await read(p.lat, p.lon) };
  for (let went = 0; went < SNAP_M;) {
    let best = null;
    for (const [dx, dy] of AROUND) {
      const la = cur.lat + dy * kLat, lo = cur.lon + dx * kLon;
      const e = await read(la, lo);
      if (e > (best ?? cur).ele + 0.25) best = { lat: la, lon: lo, ele: e, d: step * Math.hypot(dx, dy) };
    }
    if (!best) break;
    went += best.d;
    cur = best;
  }
  const out = { lat: cur.lat, lon: cur.lon, ele: cur.ele, z };
  tops.set(p, out);
  return out;
}

/**
 * One summit as seen from the view: where it is (a name from Kartverket
 * moved to the top it names), its heights, distance, bearing and angle —
 * or null when it is too near or beyond the view.
 */
async function placeSummit(p0, store, horizon) {
  const { lat, lon, obsElev, maxDist } = horizon;
  let p = p0, dist = haversine(lat, lon, p0.lat, p0.lon), demEle = null;
  if (p0.source === 'kartverket') {
    if (dist > maxDist + SNAP_M) return null;
    const top = await topNear(store, p0, dist);
    p = { ...p0, lat: top.lat, lon: top.lon };
    dist = haversine(lat, lon, top.lat, top.lon);
    demEle = top.ele;
  }
  if (dist < 150 || dist > maxDist) return null;

  // Two heights, deliberately. The OSM `ele` tag is the authoritative
  // number to SHOW. But the visibility test marches through the DEM, and
  // the two disagree by tens of metres all the time — if the tag is the
  // lower of the pair, the terrain at the summit rises above the peak's
  // own computed angle and a plainly visible mountain gets culled as
  // "hidden behind something". So geometry uses whichever is higher.
  demEle ??= await store.sample(p.lat, p.lon, dist);
  const ele = p.ele ?? demEle;
  const eleGeom = Math.max(ele, demEle);
  return {
    ...p,
    ele,
    eleSource: p.ele != null ? 'map' : 'dem',
    eleGeom,
    eleDem: demEle,
    dist,
    az: bearing(lat, lon, p.lat, p.lon),
    angle: apparentAngle(eleGeom, obsElev, dist),
  };
}

/** Of two names for one top, the one to keep: a mountain's name before a top's, a top's before a hill's. */
const nameRank = (p) => (p.source !== 'kartverket' ? 0 : p.tags?.ssrType === 'fjell' ? 0 : p.tags?.ssrType === 'topp' ? 1 : 2);

/**
 * Enrich raw peaks with geometry relative to the observer, fill missing
 * elevations from the DEM, run visibility tests, and return the visible
 * ones, highest first — with `.hidden` on the list: the named summits in
 * range that cannot be seen (and stand in for no false peak).
 *
 * Every summit is tested, not just the highest: from a valley floor the tops
 * that can be seen are the near walls' own, often lower than the distant
 * giants they hide. Three steps, cheapest first:
 *   1. at the computed skyline (within a hair) → it is the skyline: visible;
 *   2. below it and beyond the ridge that forms it → hidden (behindSkyline);
 *   3. otherwise a foreground top: trace the line of sight, nearest first.
 * `maxTrace` bounds step 3 for very open views; the nearest are traced.
 *
 * Names from Kartverket are first moved to the top they name (topNear). And
 * a named summit out of sight behind a top of its own mountain is drawn on
 * that top, marked `behind` (falsepeaks.js) — unless `falsePeaks` is false.
 *
 * Then only true peaks keep their names (truepeaks.js): a summit seen in the
 * middle of a mountain face, on no line you see, is left out — unless
 * `trueTops` is false. And small tops and hills crowded together are named
 * once, by the highest you can see — unless `everySmallTop`. Those left out
 * go with the summits out of sight, for the big map, except a crowd's.
 */
export async function annotatePeaks(rawPeaks, store, horizon, {
  includeUnnamed = false, includeHills = true, maxTrace = 2500, falsePeaks: behindTops = true,
  trueTops = true, everySmallTop = false, crowd = {},
} = {}) {
  const peaks = [];
  for (const p0 of rawPeaks) {
    if (!includeUnnamed && !p0.name) continue;
    if (!includeHills && p0.kind === 'hill') continue;
    const p = await placeSummit(p0, store, horizon);
    if (p) peaks.push(p);
  }

  // Highest first, so of several nodes for one summit (OSM often has a few)
  // the highest is the one kept.
  peaks.sort((a, b) => ((b.eleGeom ?? 0) - (a.eleGeom ?? 0)) || (nameRank(a) - nameRank(b)));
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
    p.visible = await isPeakVisible(store, horizon.lat, horizon.lon, horizon.obsElev, { ...p, ele: p.eleGeom });
  }

  let visible = deduped.filter(p => p.visible);
  // True peaks only: a summit on no line you see — a name in the middle of a
  // mountain face — is not named in the view.
  const offLine = trueTops ? visible.filter(p => p.kind === 'peak' && !p.onSkyline && !onTheLine(horizon, p)) : [];
  if (offLine.length) {
    const off = new Set(offLine);
    visible = visible.filter(p => !off.has(p));
  }
  // A named summit hidden behind a top of its own mountain: its name on that top.
  let named = new Set();
  if (behindTops) {
    const hidden = deduped.filter(p => !p.visible && p.name);
    if (hidden.length) {
      const stand = await falsePeaks(store, horizon, hidden, visible);
      named = new Set(stand.map(p => p.id));
      visible.push(...stand);
      visible.sort((a, b) => (b.eleGeom ?? 0) - (a.eleGeom ?? 0));
    }
  }
  // Small tops crowded together: one name for the crowd.
  if (!everySmallTop && includeHills) {
    const { kept, dropped } = thinCrowds(visible, crowdsOf(deduped, crowd));
    if (dropped.length) visible = kept;
  }
  // The named summits left out of sight (and those on no line you see), for
  // the big map to letter more quietly.
  visible.hidden = [...deduped.filter(p => !p.visible && p.name && !named.has(p.id)), ...offLine.filter(p => p.name)];
  for (const p of visible) {
    // Label priority. "Relief" is how far the summit stands clear of the
    // horizon a couple of degrees to either side — a cheap prominence proxy.
    // A lone horn outranks a high point on a long plateau, which is what the
    // eye actually looks for.
    const relief = p.angle - Math.max(
      horizonAngleAt(horizon, p.az - 2.5),
      horizonAngleAt(horizon, p.az + 2.5));
    p.relief = relief;
    // A small top yields to a summit when their labels would collide, and a
    // name standing in for a hidden summit to one seen itself.
    p.score = relief * 2.5 + p.angle + (p.onSkyline ? 1.5 : 0) - (p.kind === 'hill' ? 3 : 0) - (p.behind ? 1 : 0);
  }
  return visible;
}
