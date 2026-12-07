// ---------------------------------------------------------------------------
// Place names: towns and villages, and the names on the water — islands and
// islets, fjords, bays, sounds and headlands — from OpenStreetMap via the
// Overpass API, tested for sight from where you stand like the summits are.
//
// Two groups, each with its own switch in Settings:
//   towns   city · town · village · hamlet
//   sea     island · islet · fjord · bay · sound (natural=strait) · headland
//
// The small kinds only matter close by — a hamlet 40 km off is noise — so
// each kind has a distance it is shown to, and the question asks for each
// kind only that far out (plus the margin you can walk before the names are
// asked for again). That keeps the answer small on a coast like Møre og
// Romsdal's, where a 60 km circle holds thousands of named skerries.
//
// Names come with the summits' request pattern: one answer per circle, kept
// in the browser with the summits' (PeakCache, kind "places"), so a place
// visited before is named at once and offline.
// ---------------------------------------------------------------------------

import { OVERPASS_ENDPOINTS, OVERPASS_TIMEOUT_MS } from './config.js';
import { bearing, haversine } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';
import { MAX_PEAK_RADIUS, NAME_KEY, askOverpass, behindSkyline, displayName, pickTags } from './peaks.js';

/** How far you can move before the names are asked for again (main.js keeps to it). */
export const PLACE_MARGIN_M = 10000;

/**
 * What each kind is, how far out it is named, and how high above its ground
 * a line of sight has to reach for it to count as seen: a town's roofs and
 * church, an islet's rocks, a mast on the fjord.
 *   rank  lower is more important: it wins a crowded spot on the screen
 *   showM named up to this far from you (and never beyond the view's reach)
 */
export const PLACE_KINDS = {
  city:    { group: 'towns', label: 'City',     rank: 0, showM: Infinity, lift: 30 },
  town:    { group: 'towns', label: 'Town',     rank: 1, showM: Infinity, lift: 20 },
  village: { group: 'towns', label: 'Village',  rank: 3, showM: 25000,    lift: 12 },
  hamlet:  { group: 'towns', label: 'Hamlet',   rank: 5, showM: 8000,     lift: 8 },
  island:  { group: 'sea',   label: 'Island',   rank: 2, showM: Infinity, lift: 8 },
  islet:   { group: 'sea',   label: 'Islet',    rank: 5, showM: 8000,     lift: 4 },
  fjord:   { group: 'sea',   label: 'Fjord',    rank: 1, showM: Infinity, lift: 30, water: true },
  strait:  { group: 'sea',   label: 'Sound',    rank: 3, showM: 30000,    lift: 30, water: true },
  bay:     { group: 'sea',   label: 'Bay',      rank: 4, showM: 25000,    lift: 30, water: true },
  cape:    { group: 'sea',   label: 'Headland', rank: 4, showM: 15000,    lift: 8 },
};

/** The kind of an OSM element's tags, or null if it is none of ours. */
export function placeKindOf(t = {}) {
  if (Object.hasOwn(PLACE_KINDS, t.place) && t.place) return t.place;
  if (t.natural === 'fjord' || (t.natural === 'bay' && t.bay === 'fjord')) return 'fjord';
  if (t.natural === 'bay') return 'bay';
  if (t.natural === 'strait') return 'strait';
  if (t.natural === 'cape') return 'cape';
  return null;
}

/**
 * The Overpass question: every kind out to where it is shown, plus the
 * margin. Nodes come with their position; ways and relations (islands and
 * fjords are often mapped as areas) with the middle of their outline.
 */
export function placeQuery(lat, lon, radiusM, { margin = PLACE_MARGIN_M } = {}) {
  const R = Math.min(Math.round(radiusM), MAX_PEAK_RADIUS);
  const at = (showM) => `(around:${Math.round(Math.min(R, showM + margin))},${lat.toFixed(5)},${lon.toFixed(5)})`;
  const all = at(Infinity);
  const named = `[~"${NAME_KEY}"~"."]`;
  return `[out:json][timeout:40];
(
  node["place"="city"]${named}${all};
  node["place"="town"]${named}${all};
  node["place"="village"]${named}${at(PLACE_KINDS.village.showM)};
  node["place"="hamlet"]${named}${at(PLACE_KINDS.hamlet.showM)};
  node["place"="island"]${named}${all};
  node["place"="islet"]${named}${at(PLACE_KINDS.islet.showM)};
  node["natural"="bay"]${named}${all};
  node["natural"="fjord"]${named}${all};
  node["natural"="strait"]${named}${all};
  node["natural"="cape"]${named}${at(PLACE_KINDS.cape.showM)};
)->.n;
(
  way["place"="island"]${named}${all};
  relation["place"="island"]${named}${all};
  way["place"="islet"]${named}${at(PLACE_KINDS.islet.showM)};
  way["natural"="bay"]${named}${all};
  relation["natural"="bay"]${named}${all};
  way["natural"="fjord"]${named}${all};
  relation["natural"="fjord"]${named}${all};
  way["natural"="strait"]${named}${all};
  relation["natural"="strait"]${named}${all};
)->.wr;
.n out body qt;
.wr out tags center qt;`;
}

/** Turn an Overpass answer into a flat list of places. */
export function parsePlaces(json) {
  const out = [];
  for (const el of json?.elements ?? []) {
    const lat = el?.lat ?? el?.center?.lat, lon = el?.lon ?? el?.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const t = el.tags ?? {};
    const kind = placeKindOf(t);
    const name = displayName(t);
    if (!kind || !name) continue;
    const pop = parseInt(String(t.population ?? '').replace(/[\s ,.]/g, ''), 10);
    out.push({
      id: `${String(el.type ?? 'node')[0]}${el.id}`,
      osmType: el.type ?? 'node',
      osmId: el.id,
      kind,
      lat, lon,
      name,
      area: (el.type ?? 'node') !== 'node',
      population: Number.isFinite(pop) && pop > 0 ? pop : null,
      tags: pickTags(t),
    });
  }
  return out;
}

/**
 * Fetch the places within `radiusM` of a point.
 * Resolves to { places, source, lat, lon, radius, unnamed: false, at }.
 */
export async function fetchPlaces(lat, lon, radiusM, signal, {
  margin = PLACE_MARGIN_M,
  endpoints = OVERPASS_ENDPOINTS,
  timeoutMs = OVERPASS_TIMEOUT_MS,
  fetchImpl = (u, o) => fetch(u, o),
} = {}) {
  const radius = Math.min(Math.round(radiusM), MAX_PEAK_RADIUS);
  const { json, source } = await askOverpass(placeQuery(lat, lon, radius, { margin }), signal,
    { endpoints, timeoutMs, fetchImpl });
  return { places: parsePlaces(json), source, lat, lon, radius, unnamed: false, at: Date.now() };
}

// ---- what can be seen ------------------------------------------------------------

/** How close two of the same name in one group are taken to be one place. */
const SAME_NAME_M = { towns: 3000, sea: 6000 };

/**
 * One name per place. A town is often a node and an outline, an island a
 * node on it and the coastline around it, a fjord a node in it and a
 * polygon: keep the first of each name (the list comes best first, and a
 * mapper's node before an outline's middle), and of two different names at
 * one spot, the more important.
 */
export function dedupePlaces(sortedBestFirst) {
  const kept = [];
  for (const p of sortedBestFirst) {
    const group = PLACE_KINDS[p.kind]?.group;
    const key = p.name.trim().toLocaleLowerCase('nb');
    const clash = kept.some(q => {
      if (PLACE_KINDS[q.kind]?.group !== group) return false;
      const d = haversine(p.lat, p.lon, q.lat, q.lon);
      if (d < 60) return true;
      return d < SAME_NAME_M[group] && q.name.trim().toLocaleLowerCase('nb') === key;
    });
    if (!clash) kept.push(p);
  }
  return kept;
}

const now = () => (globalThis.performance?.now?.() ?? Date.now());

/**
 * Geometry from the observer, then the same sight test the summits get:
 * at the skyline → seen; below it and beyond the ridge that makes it →
 * hidden; otherwise trace the line of sight, nearest first. Returns the
 * places that can be seen, most important first.
 *
 * A place is anchored on its ground (sea level for water), and counts as
 * seen when a line of sight reaches `lift` metres above it: the roofs of a
 * town, the rocks of an islet, a mast on the fjord. An outline's middle
 * that lands on land is no place to letter a fjord, so such water is left
 * out.
 */
export async function annotatePlaces(raw, store, horizon, { towns = true, sea = true, maxTrace = 900 } = {}) {
  const { lat, lon, obsElev, maxDist } = horizon;
  const list = [];

  for (const p of raw ?? []) {
    const k = PLACE_KINDS[p.kind];
    if (!k || (k.group === 'towns' ? !towns : !sea)) continue;
    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist < 250 || dist > Math.min(maxDist, k.showM)) continue;
    const dem = await store.sample(p.lat, p.lon, dist);
    if (k.water && p.area && dem > 8) continue;
    const ground = k.water ? 0 : Math.max(0, dem ?? 0);
    const sightElev = ground + k.lift;
    list.push({
      ...p,
      group: k.group,
      rank: k.rank,
      water: !!k.water,
      dist,
      az: bearing(lat, lon, p.lat, p.lon),
      ele: ground,
      sightElev,
      angle: apparentAngle(ground, obsElev, dist),
      sightAngle: apparentAngle(sightElev, obsElev, dist),
    });
  }

  list.sort((a, b) => a.rank - b.rank || (a.area === b.area ? 0 : a.area ? 1 : -1) || a.dist - b.dist);
  const kept = dedupePlaces(list);

  const toTrace = [];
  for (const p of kept) {
    const hAng = horizonAngleAt(horizon, p.az);
    if (p.sightAngle >= hAng - 0.12) { p.visible = true; continue; }
    p.visible = false;
    if (!behindSkyline(horizon, { az: p.az, angle: p.sightAngle, dist: p.dist })) toTrace.push(p);
  }

  toTrace.sort((a, b) => a.dist - b.dist);
  let since = now();
  for (const p of toTrace.slice(0, maxTrace)) {
    if (now() - since > 12) {
      await new Promise(r => setTimeout(r, 0));
      since = now();
    }
    p.visible = await isPeakVisible(store, lat, lon, obsElev, { ele: p.sightElev, dist: p.dist, az: p.az });
  }

  return kept.filter(p => p.visible);
}
