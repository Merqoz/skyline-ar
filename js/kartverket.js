// ---------------------------------------------------------------------------
// Norway's own names: Kartverket's place-name register (Sentralt
// stedsnavnregister, SSR), asked for the summits when the OpenStreetMap name
// servers cannot answer.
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
// box reaches the circle, ten at a time, asked for the mountain kinds only
// (a mountain municipality such as Rauma has a couple of hundred). Inside
// Norway the register is the official spelling of every name; it ends at the
// border, so beyond it a view has no names from here.
//
// The register gives a point and a name, not a height: the height comes from
// the terrain model, and peaks.js moves the point to the top it names.
// Licence: CC BY 4.0, © Kartverket.
// ---------------------------------------------------------------------------

import { haversine } from './geo.js';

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
 * one is the one the register marks as such (else the first); the others —
 * a Sami or Kven name beside the Norwegian one, a name for part of the
 * mountain — go with it. Null when none is in use.
 */
function namesOf(stedsnavn) {
  const names = [];
  for (const n of stedsnavn ?? []) {
    const v = typeof n?.skrivemåte === 'string' ? n.skrivemåte.trim() : '';
    if (!v || NOT_IN_USE.test(n.skrivemåtestatus ?? '') || NOT_IN_USE.test(n.navnestatus ?? '')) continue;
    const main = n.navnestatus === 'hovednavn';
    const known = names.find(m => m.v === v);
    if (known) known.main ||= main;
    else names.push({ v, main });
  }
  if (!names.length) return null;
  const main = names.find(m => m.main) ?? names[0];
  return { main: main.v, others: names.filter(m => m !== main).map(m => m.v).slice(0, 4) };
}

/** A place's point, { lat, lon }, or null. */
function pointOf(it) {
  const rp = it?.representasjonspunkt ?? {};
  const lat = Number(rp.nord), lon = Number(rp['øst'] ?? rp.ost);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat: round5(lat), lon: round5(lon) } : null;
}

/**
 * Places from the register as summits (the same shape as peaks.js toPeak),
 * each once, and only those in use and within `area` ({ lat, lon, radius })
 * when given.
 */
export function parsePlaceNames(items, area = null) {
  const out = [];
  const seen = new Set();
  for (const it of items ?? []) {
    const no = Number(it?.stedsnummer);
    if (!Number.isInteger(no) || seen.has(no) || (it.stedstatus && it.stedstatus !== 'aktiv')) continue;
    const at = pointOf(it);
    if (!at || (area && haversine(area.lat, area.lon, at.lat, at.lon) > area.radius)) continue;
    const names = namesOf(it.stedsnavn);
    if (!names) continue;
    const code = String(it.navneobjekttype ?? '').trim().toLocaleLowerCase('nb');
    seen.add(no);
    out.push({
      id: `kv${no}`,
      kind: SUMMIT.has(code) ? 'peak' : 'hill',
      ...at,
      name: names.main,
      ele: null,
      source: 'kartverket',
      tags: { ssrType: code, ...(names.others.length ? { alt_name: names.others.join(';') } : {}) },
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

  /**
   * The named summits and small tops within `area` ({ lat, lon, radius }),
   * as an answer like the summit pack's — or null when no Norwegian
   * municipality reaches the circle. Throws a KartverketError when the
   * services do not answer.
   */
  async summits(area, { signal } = {}) {
    if (!this.touches(area)) return null;
    const munis = await this.municipalities({ signal });
    const knrs = munis.filter(m => circleMeetsBox({ ...area, radius: area.radius + 1000 }, m.box)).map(m => m.knr);
    if (!knrs.length) return null;
    const items = [];
    let short = false;
    // One question after another: a few calls per area, never a burst.
    for (let i = 0; i < knrs.length; i += KV_KNR_PER_CALL) {
      const got = await this.places(knrs.slice(i, i + KV_KNR_PER_CALL), [...KV_SUMMIT_TYPES, ...KV_HILL_TYPES], { signal });
      items.push(...got.items);
      short ||= got.short;
    }
    return {
      peaks: parsePlaceNames(items, area),
      places: [],
      withPlaces: false,
      source: KV_SOURCE,
      lat: area.lat, lon: area.lon, radius: area.radius,
      unnamed: false,
      municipalities: knrs.length,
      short,
      at: this.now(),
    };
  }
}
