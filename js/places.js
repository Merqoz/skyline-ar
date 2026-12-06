// ---------------------------------------------------------------------------
// Place search for the developer map.
//
// Three kinds of answer, best first:
//   coordinates  typed straight in: "62.5675, 7.687", "62.5675N 7.687E",
//                "62°34'03\"N 7°41'13\"E" — found without any network
//   your things  the summits in view and your own points, matched locally
//   places       towns, peaks, lakes, huts… from OpenStreetMap through
//                Photon (komoot's open geocoder, made for search-as-you-
//                type), biased towards where the map is looking; Nominatim
//                when Photon does not answer — only on Enter, as its rules ask
// ---------------------------------------------------------------------------

import { haversine } from './geo.js';

export const PHOTON_URL = 'https://photon.komoot.io/api/';
export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const SEARCH_TIMEOUT_MS = 8000;

// ---- coordinates ------------------------------------------------------------------

const NUM = String.raw`[-+]?\d+(?:[.,]\d+)?`;

/** One latitude or longitude: decimal or degrees/minutes/seconds, with N/S/E/W. */
function parseAngle(part) {
  const t = part.trim().toUpperCase().replace(/\s+/g, ' ');
  const hemi = (t.match(/[NSEWØV]/) || [])[0] ?? null;      // Ø/V: øst and vest
  const nums = [...t.matchAll(new RegExp(NUM, 'g'))].map(m => Number(m[0].replace(',', '.')));
  if (!nums.length || nums.length > 3) return null;
  const [d, m = 0, s = 0] = nums;
  if (m < 0 || m >= 60 || s < 0 || s >= 60) return null;
  let v = Math.abs(d) + m / 60 + s / 3600;
  if (d < 0 || hemi === 'S' || hemi === 'W' || hemi === 'V') v = -v;
  return { v, hemi: hemi === 'Ø' ? 'E' : hemi === 'V' ? 'W' : hemi };
}

/**
 * Coordinates typed in, or null. Latitude first unless the letters say
 * otherwise ("7.687E 62.567N" works too).
 */
export function parseCoords(text) {
  const t = String(text ?? '').trim();
  if (!t || /[a-zæø]/i.test(t.replace(/[NSEWØV]/gi, ''))) return null;   // words: a place name
  // Split into two halves: at a semicolon, at ", " between numbers, after a
  // hemisphere letter; else at the space between two numbers (which may use
  // a decimal comma, as in Norway: "62,5675 7,687"); else at a bare comma.
  let parts = t.split(/\s*;\s*|(?<=\d)\s*,\s+(?=[-+\d])|(?<=[NSEWØV])\s*,?\s*(?=[-+\d])/i).filter(Boolean);
  if (parts.length !== 2) parts = t.split(/\s+/).filter(Boolean);
  if (parts.length !== 2) parts = t.split(/\s*,\s*/).filter(Boolean);
  if (parts.length !== 2) return null;
  const a = parseAngle(parts[0]), b = parseAngle(parts[1]);
  if (!a || !b) return null;
  let lat = a.v, lon = b.v;
  if (a.hemi === 'E' || a.hemi === 'W' || b.hemi === 'N' || b.hemi === 'S') { lat = b.v; lon = a.v; }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

// ---- words ------------------------------------------------------------------------

const KIND = {
  'place:city': 'city', 'place:town': 'town', 'place:village': 'village', 'place:hamlet': 'hamlet',
  'place:isolated_dwelling': 'farm', 'place:farm': 'farm', 'place:locality': 'place', 'place:island': 'island',
  'place:islet': 'islet', 'place:suburb': 'district', 'place:neighbourhood': 'neighbourhood',
  'place:county': 'county', 'place:state': 'region', 'place:country': 'country', 'place:municipality': 'municipality',
  'natural:peak': 'peak', 'natural:volcano': 'volcano', 'natural:ridge': 'ridge', 'natural:saddle': 'pass',
  'natural:glacier': 'glacier', 'natural:water': 'lake', 'natural:bay': 'bay', 'natural:strait': 'strait',
  'natural:valley': 'valley', 'natural:cape': 'cape', 'natural:fjord': 'fjord', 'natural:cliff': 'cliff',
  'water:lake': 'lake', 'water:reservoir': 'reservoir', 'water:river': 'river', 'waterway:river': 'river',
  'waterway:waterfall': 'waterfall', 'mountain_pass:yes': 'pass',
  'tourism:alpine_hut': 'mountain hut', 'tourism:wilderness_hut': 'cabin', 'tourism:hotel': 'hotel',
  'tourism:camp_site': 'campsite', 'tourism:viewpoint': 'viewpoint', 'tourism:attraction': 'sight',
  'aeroway:aerodrome': 'airport', 'railway:station': 'station', 'amenity:ferry_terminal': 'ferry',
  'boundary:administrative': 'area', 'highway:residential': 'street', 'highway:primary': 'road',
};

/** What a place is, in a word: "town", "peak", "mountain hut"… */
export function kindWords(key, value, type) {
  return KIND[`${key}:${value}`] ?? (type === 'city' ? 'city' : type === 'street' ? 'street' : type === 'house' ? 'address'
    : String(value ?? type ?? 'place').replace(/_/g, ' '));
}

// A sensible zoom (the map's own 256-px scale) when a place has no extent.
const KIND_ZOOM = {
  country: 6, region: 8, county: 9, municipality: 10, city: 12, town: 13, village: 14, hamlet: 15, farm: 15,
  district: 14, neighbourhood: 15, island: 12, islet: 15, peak: 14, volcano: 13, ridge: 13, pass: 14,
  glacier: 12, lake: 13, reservoir: 13, fjord: 11, valley: 12, river: 12, 'mountain hut': 15, cabin: 15,
};
export const zoomForKind = (kind) => KIND_ZOOM[kind] ?? 15;

/** "Rauma, Møre og Romsdal, Norway" — the parts that are not the name itself. */
function detailOf(name, parts) {
  const seen = new Set([String(name ?? '').toLowerCase()]);
  const out = [];
  for (const p of parts) {
    const v = String(p ?? '').trim();
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length === 3) break;
  }
  return out.join(', ');
}

// ---- normalising each source ------------------------------------------------------

/** A Photon GeoJSON feature → a result. */
export function fromPhoton(f) {
  const p = f?.properties ?? {};
  const [lon, lat] = f?.geometry?.coordinates ?? [];
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const name = p.name ?? [p.street, p.housenumber].filter(Boolean).join(' ') ?? null;
  if (!name) return null;
  const kind = kindWords(p.osm_key, p.osm_value, p.type);
  // extent: [west, north, east, south]
  const e = Array.isArray(p.extent) && p.extent.length === 4 ? p.extent : null;
  return {
    id: `osm:${p.osm_type ?? ''}${p.osm_id ?? `${lat},${lon}`}`,
    name, kind, lat, lon,
    detail: detailOf(name, [p.city ?? p.locality ?? p.district, p.county, p.state, p.country]),
    bbox: e ? [e[0], e[3], e[2], e[1]] : null,          // [west, south, east, north]
    source: 'photon',
  };
}

/** A Nominatim (jsonv2) item → a result. */
export function fromNominatim(it) {
  const lat = Number(it?.lat), lon = Number(it?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const parts = String(it.display_name ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const name = it.name || parts[0];
  if (!name) return null;
  const b = (it.boundingbox ?? []).map(Number);           // [south, north, west, east]
  return {
    id: `osm:${it.osm_type?.[0] ?? ''}${it.osm_id ?? it.place_id}`,
    name, kind: kindWords(it.category, it.type, it.addresstype), lat, lon,
    detail: detailOf(name, parts.slice(1).reverse().slice(0, 3).reverse()),
    bbox: b.length === 4 && b.every(Number.isFinite) ? [b[2], b[0], b[3], b[1]] : null,
    source: 'nominatim',
  };
}

/** Summits in view and your own points whose names start with (or contain) the query. */
export function localMatches(query, { peaks = [], pois = [] } = {}, limit = 4) {
  const q = fold(query);
  if (q.length < 2) return [];
  const score = (name) => {
    const n = fold(name);
    return n.startsWith(q) ? 2 : n.split(/[\s-]+/).some(w => w.startsWith(q)) ? 1 : n.includes(q) ? 0.5 : 0;
  };
  const out = [];
  for (const p of peaks) {
    const s = p.name ? score(p.name) : 0;
    if (s) out.push({ id: `peak:${p.id ?? p.name}`, name: p.name, kind: 'peak in view', lat: p.lat, lon: p.lon,
      detail: Number.isFinite(p.ele) ? `${Math.round(p.ele)} m` : '', bbox: null, source: 'peak', s });
  }
  for (const p of pois) {
    const s = p.name ? score(p.name) : 0;
    if (s) out.push({ id: `poi:${p.id ?? p.name}`, name: p.name, kind: 'your point', lat: p.lat, lon: p.lon,
      detail: p.note ?? '', bbox: null, source: 'poi', s });
  }
  return out.sort((a, b) => b.s - a.s).slice(0, limit).map(({ s, ...r }) => r);
}

/** Lower case, accents off, æøå kept apart from a/o: "Åndalsnes" ≈ "andalsnes". */
export function fold(s) {
  return String(s ?? '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}

/** The zoom (256-px scale) that shows a result well. */
export function zoomFor(r, viewPx = 380) {
  if (r.bbox) {
    const [w, s, e, n] = r.bbox;
    const span = Math.max(haversine(s, w, s, e), haversine(s, w, n, w), 200);
    const z = Math.log2((156543.03392 * Math.cos(r.lat * Math.PI / 180) * viewPx) / (span * 1.3));
    return Math.max(5, Math.min(zoomForKind(r.kind) + 1, z));
  }
  return r.source === 'coords' ? 14 : zoomForKind(r.kind.replace(' in view', ''));
}

// ---- searching ----------------------------------------------------------------------

/**
 * One search box's worth of searching. `search(q, { near, submit })` gives
 * { results, source, error }. Typing searches Photon; `submit` (Enter) may
 * also ask Nominatim if Photon did not answer. A newer search cancels an
 * older one still in flight.
 */
export class PlaceSearch {
  constructor({ fetchImpl } = {}) {
    this.fetch = fetchImpl ?? ((u, o) => fetch(u, o));
    this.ctrl = null;
    this.cache = new Map();             // query|near → results, for back-and-forth typing
  }

  async search(query, { near, local, submit = false } = {}) {
    const q = String(query ?? '').trim();
    const coords = parseCoords(q);
    if (coords) {
      return { results: [{ id: 'coords', name: `${coords.lat.toFixed(5)}°, ${coords.lon.toFixed(5)}°`, kind: 'coordinates',
        lat: coords.lat, lon: coords.lon, detail: 'typed in', bbox: null, source: 'coords' }], source: 'coords' };
    }
    const mine = localMatches(q, local);
    if (q.length < 3 && !submit) return { results: mine, source: 'local' };
    this.ctrl?.abort();
    const ctrl = this.ctrl = new AbortController();
    const key = `${fold(q)}|${near ? `${near.lat.toFixed(1)},${near.lon.toFixed(1)}` : ''}`;
    let found = this.cache.get(key), source = 'photon', error = null;
    if (!found) {
      try {
        found = await this._photon(q, near, ctrl.signal);
      } catch (e) {
        if (ctrl.signal.aborted) throw e;                 // superseded: the caller ignores it
        error = e;
        if (submit) {
          try { found = await this._nominatim(q, ctrl.signal); source = 'nominatim'; error = null; } catch (e2) {
            if (ctrl.signal.aborted) throw e2;
            error = e2;
          }
        }
      }
      if (found) this.cache.set(key, found);
    }
    // Your own things first, then places, without repeating a name twice.
    const names = new Set(mine.map(r => fold(r.name)));
    const results = [...mine, ...(found ?? []).filter(r => !names.has(fold(r.name)) || r.kind !== 'peak')].slice(0, 8);
    return { results, source: found ? source : 'local', error: found ? null : error };
  }

  async _get(url, signal) {
    const timer = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    const res = await this.fetch(url, { signal: AbortSignal.any ? AbortSignal.any([signal, timer]) : signal,
      headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async _photon(q, near, signal) {
    const u = new URL(PHOTON_URL);
    u.searchParams.set('q', q);
    u.searchParams.set('limit', '8');
    if (near) {
      u.searchParams.set('lat', near.lat.toFixed(3));
      u.searchParams.set('lon', near.lon.toFixed(3));
    }
    const body = await this._get(u.href, signal);
    return (body?.features ?? []).map(fromPhoton).filter(Boolean);
  }

  async _nominatim(q, signal) {
    const u = new URL(NOMINATIM_URL);
    u.searchParams.set('q', q);
    u.searchParams.set('format', 'jsonv2');
    u.searchParams.set('limit', '8');
    const body = await this._get(u.href, signal);
    return (Array.isArray(body) ? body : []).map(fromNominatim).filter(Boolean);
  }
}

/** Why a search came back empty, in words for the results list. */
export function searchTrouble(e) {
  if (!e) return null;
  if (e.name === 'TimeoutError') return 'The place search took too long. Try again, or type coordinates.';
  if (e instanceof TypeError) return 'Place search needs a connection. Coordinates work offline.';
  return 'The place search did not answer. Try again in a moment, or type coordinates.';
}
