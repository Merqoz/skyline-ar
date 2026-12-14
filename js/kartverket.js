// ---------------------------------------------------------------------------
// Norway's own names: Kartverket's place-name register (Sentralt
// stedsnavnregister, SSR) — summits, towns and the names on the water, the
// first source inside Norway (or, when OpenStreetMap is chosen, its stand-in
// when the name servers cannot answer).
//
// Two open services, no key, called straight from the page:
//
//   · the municipality service (kommuneinfo /fylkerkommuner): one call gives
//     the bounding box of every Norwegian municipality — kept for 90 days;
//   · the place-name service (stedsnavn /sted): the names of up to 10
//     municipalities and up to 10 kinds of name per call, 500 to a page, and
//     only the first 5 000 of a question.
//
// So the names around a view are a handful of calls: the municipalities whose
// box reaches the circle, ten at a time, for the mountain kinds (a mountain
// municipality such as Rauma has a couple of hundred), and the place kinds in
// three sets by how far out they are named. Inside Norway the register is the
// official spelling of every name; it ends at the border.
//
// The register gives a point and a name, not a height: the height comes from
// the terrain model, and peaks.js moves the point to the top it names.
// Licence: CC BY 4.0, © Kartverket.
// ---------------------------------------------------------------------------

import { haversine } from './geo.js';
import { borderDistance, inNorway } from './norway.js';

export const KV_PLACE_API = 'https://api.kartverket.no/stedsnavn/v1';
export const KV_MUNI_API = 'https://api.kartverket.no/kommuneinfo/v1';
export const KV_SOURCE = 'Kartverket';

/**
 * The kinds of name asked for (the register's codes, which it wants in lower
 * case). Fjell and topp are summits; the others are small tops. Ridges,
 * shoulders and cliffs (egg, rygg, fjellkant, hammar) are not tops and are
 * left out: moved to the highest ground near them, their names would land on
 * the mountain they belong to.
 */
export const KV_SUMMIT_TYPES = ['fjell', 'topp'];
export const KV_HILL_TYPES = ['høyde', 'berg', 'ås', 'hei', 'haug'];
const SUMMIT = new Set(KV_SUMMIT_TYPES);

/** What the register calls them, in plain English, for the card. */
export const KV_TYPE_WORDS = {
  fjell: 'a mountain', topp: 'a top on a mountain', 'høyde': 'a hill', berg: 'a rocky hill',
  'ås': 'a long hill', hei: 'an upland hill', haug: 'a knoll',
  by: 'a town', tettsted: 'an urban settlement', tettbebyggelse: 'a built-up area',
  'bygdelag (bygd)': 'a rural community', grend: 'a hamlet',
  'øy i sjø': 'an island in the sea', 'øygruppe i sjø': 'a group of islands in the sea', 'øy': 'an island in a lake or river',
  'holme i sjø': 'an islet in the sea', 'holmegruppe i sjø': 'a group of islets in the sea', holme: 'an islet in a lake or river',
  fjord: 'a fjord', 'sund i sjø': 'a sound of the sea', sund: 'a sound in a lake or river',
  'vik i sjø': 'a bay of the sea', 'våg i sjø': 'a cove of the sea', vik: 'a bay of a lake',
  'nes i sjø': 'a headland on the sea', 'halvøy i sjø': 'a peninsula on the sea', nes: 'a headland on a lake', 'halvøy': 'a peninsula on a lake',
  'innsjø': 'a lake', vann: 'a lake',
};

/**
 * The place kinds asked for (the register's codes), in three sets by how
 * far out they are named (placenames.js): towns, sea islands and fjords as
 * far as the view reaches; villages, sounds, bays and lakes to 40 km;
 * hamlets, islets, headlands and islands in lakes to 25 km — so a coast's
 * thousands of skerries are asked for only close by.
 */
export const KV_PLACE_SETS = [
  { reach: Infinity, types: ['by', 'tettsted', 'øyISjø', 'øygruppeISjø', 'fjord'] },
  { reach: 40000, types: ['tettbebyggelse', 'bygdelagBygd', 'sundISjø', 'sund', 'vikISjø', 'vik', 'vågISjø', 'innsjø', 'vann'] },
  { reach: 25000, types: ['grend', 'holmeISjø', 'holme', 'holmegruppeISjø', 'nesISjø', 'nes', 'halvøyISjø', 'halvøy', 'øy'] },
];

/**
 * Each kind as the register names it in its answers, as the app's place
 * kind; `inland` water lies at its own height, not the sea's.
 */
const PLACE_OF = {
  'by': { kind: 'city' }, 'tettsted': { kind: 'town' }, 'tettbebyggelse': { kind: 'village' },
  'bygdelag (bygd)': { kind: 'village' }, 'grend': { kind: 'hamlet' },
  'øy i sjø': { kind: 'island' }, 'øygruppe i sjø': { kind: 'island' }, 'øy': { kind: 'island', inland: true },
  'holme i sjø': { kind: 'islet' }, 'holmegruppe i sjø': { kind: 'islet' }, 'holme': { kind: 'islet', inland: true },
  'fjord': { kind: 'fjord' }, 'sund i sjø': { kind: 'strait' }, 'sund': { kind: 'strait', inland: true },
  'vik i sjø': { kind: 'bay' }, 'våg i sjø': { kind: 'bay' }, 'vik': { kind: 'bay', inland: true },
  'nes i sjø': { kind: 'cape' }, 'halvøy i sjø': { kind: 'cape' }, 'nes': { kind: 'cape' }, 'halvøy': { kind: 'cape' },
  'innsjø': { kind: 'lake', inland: true }, 'vann': { kind: 'lake', inland: true },
};

export const KV_PAGE = 500;              // the most the service gives per page
export const KV_MAX_RESULTS = 5000;      // …and per question
export const KV_KNR_PER_CALL = 10;       // municipalities per question
const MUNI_KEY = 'skylinear.kommuner.v1';
export const MUNI_FRESH_MS = 90 * 24 * 3600 * 1000;
const TIMEOUT_MS = 20000;

/**
 * Mainland Norway with a margin, [south, west, north, east]: a circle that
 * does not reach it is not asked about at all. (Svalbard's names are kept
 * by the Polar Institute, not in this register.)
 */
export const NORWAY_BOX = [57.7, 4.0, 71.4, 31.3];

/** The fields of a place the app reads; everything else stays at Kartverket. */
const FIELDS = [
  'metadata', 'navn.stedsnummer', 'navn.navneobjekttype', 'navn.stedstatus', 'navn.representasjonspunkt',
  'navn.stedsnavn.skrivemåte', 'navn.stedsnavn.navnestatus', 'navn.stedsnavn.skrivemåtestatus', 'navn.stedsnavn.språk',
].join(',');

/** Spellings and names the register keeps for the record only. */
const NOT_IN_USE = /avslått|historisk|feilført|foreslått/i;

export class KartverketError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'KartverketError';
    this.status = status;
    this.kind = 'failed';
  }
}

/** Does the circle { lat, lon, radius } reach the box [s, w, n, e]? */
export function circleMeetsBox({ lat, lon, radius }, [s, w, n, e]) {
  const la = Math.min(n, Math.max(s, lat)), lo = Math.min(e, Math.max(w, lon));
  return haversine(lat, lon, la, lo) <= radius;
}

/**
 * [south, west, north, east] of a closed ring of [longitude, latitude]
 * corners, or null. (In Norway a longitude is always below the latitude: a
 * pair that is not came the other way round.)
 */
function boxOfRing(ring) {
  if (!Array.isArray(ring)) return null;
  let s = 90, w = 180, n = -90, e = -180;
  for (const pt of ring) {
    let [x, y] = Array.isArray(pt) ? pt : [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x > y) [x, y] = [y, x];
    s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x);
  }
  return s <= n && w <= e ? [s, w, n, e] : null;
}

/**
 * The municipalities and their boxes, from the municipality service's
 * answer (a list of counties, each with its municipalities).
 */
export function parseMunicipalities(json) {
  const counties = Array.isArray(json) ? json : (json?.fylker ?? []);
  const out = [];
  for (const k of counties.flatMap(c => c?.kommuner ?? [])) {
    const knr = String(k?.kommunenummer ?? '');
    const box = boxOfRing(k?.avgrensningsboks?.coordinates?.[0]);
    if (/^\d{4}$/.test(knr) && box) out.push({ knr, box });
  }
  return out;
}

/** The question for one page of mountain names in some municipalities. */
export function stedUrl(knrs, types, side = 1) {
  const q = new URLSearchParams();
  for (const k of knrs) q.append('knr', k);
  for (const t of types) q.append('navneobjekttype', t);
  q.set('utkoordsys', '4258');               // ETRS89: WGS84 to within a metre
  q.set('treffPerSide', String(KV_PAGE));
  q.set('side', String(side));
  q.set('filtrer', FIELDS);
  return `${KV_PLACE_API}/sted?${q}`;
}

const round5 = (v) => Math.round(v * 1e5) / 1e5;

/**
 * The names of a place still in use, once each: { main, others }. The main
 * one is the one the register marks as such — of its spellings, the one
 * marked first choice ("prioritert") — else the first; the others (a Sami
 * or Kven name beside the Norwegian one, an older spelling, a name for part
 * of the mountain) go with it. Null when none is in use.
 */
function namesOf(stedsnavn) {
  const names = [];
  for (const n of stedsnavn ?? []) {
    const v = typeof n?.skrivemåte === 'string' ? n.skrivemåte.trim() : '';
    if (!v || NOT_IN_USE.test(n.skrivemåtestatus ?? '') || NOT_IN_USE.test(n.navnestatus ?? '')) continue;
    const rank = (n.navnestatus === 'hovednavn' ? 2 : 0) + (/prioritert/i.test(n.skrivemåtestatus ?? '') ? 1 : 0);
    const known = names.find(m => m.v === v);
    if (known) known.rank = Math.max(known.rank, rank);
    else names.push({ v, rank });
  }
  if (!names.length) return null;
  const main = names.reduce((a, b) => (b.rank > a.rank ? b : a));
  return { main: main.v, others: names.filter(m => m !== main).map(m => m.v).slice(0, 4) };
}

/** A place's point, { lat, lon }, or null. */
function pointOf(it) {
  const rp = it?.representasjonspunkt ?? {};
  const lat = Number(rp.nord), lon = Number(rp['øst'] ?? rp.ost);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat: round5(lat), lon: round5(lon) } : null;
}

/**
 * Each place of the register in use, once, within `area` ({ lat, lon,
 * radius }) when given, as { no, at, names, type } — `type` the kind as the
 * register names it, in lower case.
 */
function* readPlaces(items, area) {
  const seen = new Set();
  for (const it of items ?? []) {
    const no = Number(it?.stedsnummer);
    if (!Number.isInteger(no) || seen.has(no) || (it.stedstatus && it.stedstatus !== 'aktiv')) continue;
    const at = pointOf(it);
    if (!at || (area && haversine(area.lat, area.lon, at.lat, at.lon) > area.radius)) continue;
    const names = namesOf(it.stedsnavn);
    if (!names) continue;
    seen.add(no);
    yield { no, at, names, type: String(it.navneobjekttype ?? '').trim().toLocaleLowerCase('nb') };
  }
}

const tagsOf = (type, names) => ({ ssrType: type, ...(names.others.length ? { alt_name: names.others.join(';') } : {}) });

/**
 * Places from the register as summits (the same shape as peaks.js toPeak),
 * each once, and only those in use and within `area` ({ lat, lon, radius })
 * when given.
 */
export function parsePlaceNames(items, area = null) {
  const out = [];
  for (const { no, at, names, type } of readPlaces(items, area)) {
    out.push({
      id: `kv${no}`, kind: SUMMIT.has(type) ? 'peak' : 'hill', ...at,
      name: names.main, ele: null, source: 'kartverket', tags: tagsOf(type, names),
    });
  }
  return out;
}

/**
 * Places from the register as towns and names on the water (the same shape
 * as placenames.js toPlace), each once, within `area` when given; kinds the
 * app does not letter are left out.
 */
export function parseKvPlaces(items, area = null) {
  const out = [];
  for (const { no, at, names, type } of readPlaces(items, area)) {
    const k = PLACE_OF[type];
    if (!k) continue;
    out.push({
      id: `kv${no}`, kind: k.kind, ...at, name: names.main, area: false, population: null,
      source: 'kartverket', ...(k.inland ? { inland: true } : {}), tags: tagsOf(type, names),
    });
  }
  return out;
}

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};

export class Kartverket {
  constructor({
    fetchImpl = (u, o) => fetch(u, o),
    storage = (() => { try { return globalThis.localStorage ?? memoryStorage(); } catch { return memoryStorage(); } })(),
    now = () => Date.now(),
    timeoutMs = TIMEOUT_MS,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.storage = storage;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.munis = null;
    this.calls = 0;              // questions asked, for tests and the console
  }

  /** Could the circle hold Norwegian names at all? (No call is made.) */
  touches(area) {
    return !!area && circleMeetsBox(area, NORWAY_BOX);
  }

  async _get(url, signal) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, this.timeoutMs);
    const onAbort = () => ac.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    this.calls++;
    try {
      let res;
      try {
        res = await this.fetchImpl(url, { signal: ac.signal, headers: { Accept: 'application/json' } });
      } catch (e) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
        throw new KartverketError(timedOut ? `no answer in ${Math.round(this.timeoutMs / 1000)} s` : (e?.message || 'no connection'));
      }
      if (!res.ok) throw new KartverketError(`HTTP ${res.status}`, res.status);
      try { return await res.json(); } catch { throw new KartverketError('an unreadable answer'); }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  _readKept() {
    try {
      const v = JSON.parse(this.storage.getItem(MUNI_KEY) ?? 'null');
      return v && Array.isArray(v.list) && Number.isFinite(v.at) ? v : null;
    } catch { return null; }
  }

  /**
   * Every municipality and its box: kept for 90 days. A list older than that
   * still serves when a fresh one cannot be had (municipalities change only
   * at a new year, and rarely).
   */
  async municipalities({ signal } = {}) {
    const kept = this.munis ?? this._readKept();
    if (kept && this.now() - kept.at < MUNI_FRESH_MS) { this.munis = kept; return kept.list; }
    try {
      const list = parseMunicipalities(await this._get(`${KV_MUNI_API}/fylkerkommuner?utkoordsys=4258`, signal));
      if (list.length < 100) throw new KartverketError('the list of municipalities came back short');
      this.munis = { at: this.now(), list };
      try { this.storage.setItem(MUNI_KEY, JSON.stringify(this.munis)); } catch { /* full or blocked: kept in memory */ }
      return list;
    } catch (e) {
      if (kept && e?.name !== 'AbortError') { this.munis = kept; return kept.list; }
      throw e;
    }
  }

  /**
   * Every place of the given kinds in the given municipalities. When a
   * question would have more than the service gives (5 000), it is split —
   * the municipalities in two, or for one municipality the kinds — and only
   * what still overflows on its own is cut short (`short` is set).
   */
  async places(knrs, types, { signal } = {}) {
    const first = await this._get(stedUrl(knrs, types, 1), signal);
    const total = Number(first?.metadata?.totaltAntallTreff ?? first?.navn?.length ?? 0);
    if (total > KV_MAX_RESULTS && (knrs.length > 1 || types.length > 1)) return this._split(knrs, types, signal);
    const items = [...(first?.navn ?? [])];
    const want = Math.min(total, KV_MAX_RESULTS);
    for (let side = 2; (side - 1) * KV_PAGE < want; side++) {
      const got = (await this._get(stedUrl(knrs, types, side), signal))?.navn ?? [];
      items.push(...got);
      if (got.length < KV_PAGE) break;
    }
    return { items, short: total > KV_MAX_RESULTS };
  }

  /** A question too big for one: the municipalities in two halves, or for one municipality the kinds. */
  async _split(knrs, types, signal) {
    const half = (a) => [a.slice(0, a.length >> 1), a.slice(a.length >> 1)];
    const parts = knrs.length > 1 ? half(knrs).map(k => [k, types]) : half(types).map(t => [knrs, t]);
    const x = await this.places(...parts[0], { signal });
    const y = await this.places(...parts[1], { signal });
    return { items: x.items.concat(y.items), short: x.short || y.short };
  }

  /** Every place of the given kinds in the municipalities whose box comes within `reach` of the circle's centre. */
  async _within(munis, area, reach, types, signal) {
    const r = Math.min(area.radius, reach) + 1000;
    const knrs = munis.filter(m => circleMeetsBox({ ...area, radius: r }, m.box)).map(m => m.knr);
    const items = [];
    let short = false;
    // One question after another: a few calls per area, never a burst.
    for (let i = 0; i < knrs.length; i += KV_KNR_PER_CALL) {
      const got = await this.places(knrs.slice(i, i + KV_KNR_PER_CALL), types, { signal });
      items.push(...got.items);
      short ||= got.short;
    }
    return { items, short, knrs };
  }

  /**
   * The named summits and small tops within `area` ({ lat, lon, radius }),
   * as an answer like the name servers' — or null when no Norwegian
   * municipality reaches the circle. Throws a KartverketError when the
   * services do not answer.
   */
  async summits(area, { signal } = {}) {
    if (!this.touches(area)) return null;
    const munis = await this.municipalities({ signal });
    const top = await this._within(munis, area, Infinity, [...KV_SUMMIT_TYPES, ...KV_HILL_TYPES], signal);
    if (!top.knrs.length) return null;
    return {
      peaks: parsePlaceNames(top.items, area),
      places: [],
      withPlaces: false,
      source: KV_SOURCE,
      lat: area.lat, lon: area.lon, radius: area.radius,
      unnamed: false,
      municipalities: top.knrs.length,
      short: top.short,
      at: this.now(),
    };
  }

  /**
   * The towns and the names on the water within `area`, each set of kinds
   * only as far out as it is named: { places, short, at }, or null when no
   * Norwegian municipality reaches the circle.
   */
  async placeNames(area, { signal } = {}) {
    if (!this.touches(area)) return null;
    const munis = await this.municipalities({ signal });
    const places = [];
    let short = false, any = false;
    for (const set of KV_PLACE_SETS) {
      const got = await this._within(munis, area, set.reach, set.types, signal);
      any ||= got.knrs.length > 0;
      places.push(...parseKvPlaces(got.items, { ...area, radius: Math.min(area.radius, set.reach) }));
      short ||= got.short;
    }
    return any ? { places, short, at: this.now() } : null;
  }

  /**
   * The summits and, with `places`, the towns and the names on the water,
   * as one answer (null when no Norwegian municipality reaches the circle).
   * `onSummits(answer)` is told of the summits before the places are asked
   * for, so they can go up at once.
   */
  async names(area, { places = false, signal, onSummits = null } = {}) {
    const top = await this.summits(area, { signal });
    if (!top || !places) return top;
    await onSummits?.(top);
    const got = await this.placeNames(area, { signal });
    return {
      ...top,
      places: got?.places ?? [],
      withPlaces: true,
      placeSource: KV_SOURCE,
      short: top.short || !!got?.short,
      at: Math.min(top.at, got?.at ?? top.at),
    };
  }
}

// ---- with OpenStreetMap's names beyond the border ------------------------------

/** OpenStreetMap's names are kept this close to the border on Norway's side too: the line is good to a kilometre or so. */
export const BORDER_MARGIN_M = 1500;

/**
 * Kartverket's names, and OpenStreetMap's where it has none: beyond the
 * border (and on Norway's side within BORDER_MARGIN_M of it, the line being
 * good to a kilometre or so — a summit there twice is merged with its
 * twin), and unnamed tops everywhere. One answer for the circle `w`.
 *   abroad   the circle reaches beyond the border
 *   partial  what OpenStreetMap was wanted for and did not give: 'abroad' or
 *            'unnamed' (as MISSING in status.js), else null
 */
export function withAbroad(w, kv, osm, { abroad = false, partial = null } = {}) {
  const outside = (p) => !inNorway(p.lat, p.lon) || borderDistance(p.lat, p.lon) < BORDER_MARGIN_M;
  const osmPeaks = (osm?.peaks ?? []).filter(p => !p.name || (abroad && outside(p)));
  const osmPlaces = abroad && osm?.withPlaces ? osm.places.filter(outside) : [];
  return {
    peaks: kv.peaks.concat(osmPeaks),
    places: (kv.places ?? []).concat(osmPlaces),
    withPlaces: !!kv.withPlaces,
    source: KV_SOURCE,
    placeSource: KV_SOURCE,
    placeAbroadFrom: osmPlaces.length ? (osm.placeSource ?? osm.source) : null,
    abroad,
    osmFrom: osm ? osm.source || null : null,
    osmFor: osm ? (abroad && w.unnamed ? 'both' : abroad ? 'abroad' : 'unnamed') : null,
    lat: w.lat, lon: w.lon, radius: w.radius,
    unnamed: !!osm?.unnamed,
    partial,
    at: Math.min(kv.at ?? Date.now(), osm?.at ?? Infinity),
  };
}
