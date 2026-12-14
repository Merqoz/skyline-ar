// ---------------------------------------------------------------------------
// Place names: towns and villages, and the names on the water — islands and
// islets, fjords, bays, sounds, headlands and lakes — from Kartverket's
// register in Norway (kartverket.js) and from OpenStreetMap via the Overpass
// API, tested for sight from where you stand like the summits are.
//
// Each kind has its switch in Settings (`layer`):
//   towns    city · town · village · hamlet
//   islands  island · islet
//   fjords   fjord
//   sounds   sound (natural=strait): narrow sea between islands
//   lakes    lake (Kartverket's only)
//   coast    bay · headland
// and for telling apart two names at one spot, two groups: the towns, and
// the names on the water (`group`).
//
// The small kinds only matter close by — a hamlet 40 km off is noise — so
// each kind has a distance it is shown to, and the question asks for each
// kind only that far out (plus the margin you can walk before the names are
// asked for again). That keeps the answer small on a coast like Møre og
// Romsdal's, where a 60 km circle holds thousands of named skerries.
//
// They are asked for in the same question as the summits (names.js: each
// kind only as far out as PLACE_KINDS shows it, plus PLACE_MARGIN_M), and
// the answer is kept in the browser with them, so a place visited before is
// named at once and offline.
// ---------------------------------------------------------------------------

import { bearing, haversine } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';
import { islandsOf } from './islands.js';
import { behindSkyline, displayName, pickTags } from './peaks.js';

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
  city:    { group: 'towns', layer: 'towns',   label: 'City',     rank: 0, showM: Infinity, lift: 30 },
  town:    { group: 'towns', layer: 'towns',   label: 'Town',     rank: 1, showM: Infinity, lift: 20 },
  village: { group: 'towns', layer: 'towns',   label: 'Village',  rank: 3, showM: 25000,    lift: 12 },
  hamlet:  { group: 'towns', layer: 'towns',   label: 'Hamlet',   rank: 5, showM: 8000,     lift: 8 },
  island:  { group: 'sea',   layer: 'islands', label: 'Island',   rank: 2, showM: Infinity, lift: 8 },
  islet:   { group: 'sea',   layer: 'islands', label: 'Islet',    rank: 5, showM: 8000,     lift: 4 },
  fjord:   { group: 'sea',   layer: 'fjords',  label: 'Fjord',    rank: 1, showM: Infinity, lift: 30, water: true },
  strait:  { group: 'sea',   layer: 'sounds',  label: 'Sound',    rank: 3, showM: 30000,    lift: 30, water: true },
  bay:     { group: 'sea',   layer: 'coast',   label: 'Bay',      rank: 4, showM: 25000,    lift: 30, water: true },
  cape:    { group: 'sea',   layer: 'coast',   label: 'Headland', rank: 4, showM: 15000,    lift: 8 },
  lake:    { group: 'sea',   layer: 'lakes',   label: 'Lake',     rank: 4, showM: 20000,    lift: 6, water: true },
};

/** Each layer's switch in Settings. */
export const PLACE_SWITCHES = {
  towns: 'showTowns', islands: 'showIslands', fjords: 'showFjords', sounds: 'showSounds', lakes: 'showLakes', coast: 'showCoast',
};

/** Which layers the settings show: { towns: true, islands: false, … } (a switch never set is on). */
export const placeLayers = (settings) =>
  Object.fromEntries(Object.entries(PLACE_SWITCHES).map(([layer, key]) => [layer, settings?.[key] !== false]));

/** Is a place of this kind shown, by the settings? */
export const placeShown = (kind, settings) => settings?.[PLACE_SWITCHES[PLACE_KINDS[kind]?.layer]] !== false;

/** The kind of an OSM element's tags, or null if it is none of ours. */
export function placeKindOf(t = {}) {
  if (Object.hasOwn(PLACE_KINDS, t.place) && t.place) return t.place;
  if (t.natural === 'fjord' || (t.natural === 'bay' && t.bay === 'fjord')) return 'fjord';
  if (t.natural === 'bay') return 'bay';
  if (t.natural === 'strait') return 'strait';
  if (t.natural === 'cape') return 'cape';
  return null;
}

/** One OSM element as a place, or null if it is none of ours. */
export function toPlace(el) {
  const lat = el?.lat ?? el?.center?.lat, lon = el?.lon ?? el?.center?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const t = el.tags ?? {};
  const kind = placeKindOf(t);
  const name = displayName(t);
  if (!kind || !name) return null;
  const pop = parseInt(String(t.population ?? '').replace(/[\s ,.]/g, ''), 10);
  return {
    id: `${String(el.type ?? 'node')[0]}${el.id}`,
    osmType: el.type ?? 'node',
    osmId: el.id,
    kind,
    lat, lon,
    name,
    area: (el.type ?? 'node') !== 'node',
    population: Number.isFinite(pop) && pop > 0 ? pop : null,
    tags: pickTags(t),
  };
}

/** Turn an Overpass answer into a flat list of places. */
export function parsePlaces(json) {
  const out = [];
  for (const el of json?.elements ?? []) {
    const p = toPlace(el);
    if (p) out.push(p);
  }
  return out;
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
 * A place is anchored on its ground (sea level for the sea; a lake, and a
 * bay or sound of one, at its own height), and counts as seen when a line of
 * sight reaches `lift` metres above it: the roofs of a town, the rocks of an
 * islet, a mast on the fjord, the far shore of a lake. An outline's middle
 * that lands on land is no place to letter a fjord, so such water is left
 * out.
 *
 * `layers` says which kinds are wanted ({ towns, islands, fjords, sounds,
 * lakes, coast }, each on unless false); `towns` and `sea` set the towns and
 * every layer on the water at once.
 *
 * Islands are also found as land (islands.js): one whose name point is out
 * of sight is still named when enough of its land is seen — on that part
 * (`byLand`) — and with `allIslands` false only the main islands are named
 * at all. The answer carries the islands as `.islands`, for the crosshair.
 */
export async function annotatePlaces(raw, store, horizon, { layers = {}, towns, sea, maxTrace = 900, allIslands = true } = {}) {
  const { lat, lon, obsElev, maxDist } = horizon;
  const list = [];
  const on = { ...layers };
  if (towns !== undefined) on.towns = towns;
  if (sea !== undefined) for (const l of ['islands', 'fjords', 'sounds', 'lakes', 'coast']) on[l] = sea;
  const isl = on.islands !== false ? islandsIn(raw, horizon) : null;

  for (const p of raw ?? []) {
    const k = PLACE_KINDS[p.kind];
    if (!k || on[k.layer] === false) continue;
    const isle = k.layer === 'islands' ? isl?.info(p.id) ?? null : null;
    if (k.layer === 'islands' && !allIslands && !isle?.main) continue;
    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist < 250 || dist > Math.min(maxDist, k.showM)) continue;
    const dem = await store.sample(p.lat, p.lon, dist);
    const onSea = k.water && !p.inland && p.kind !== 'lake';
    if (onSea && p.area && dem > 8) continue;
    const ground = onSea ? 0 : Math.max(0, dem ?? 0);
    const sightElev = ground + k.lift;
    list.push({
      ...p,
      ...(isle ? { isle } : {}),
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

  // An island whose name point is out of sight, behind its own mountain or
  // another island, but whose land is in view: named on the part you see.
  for (const p of kept) {
    const seen = p.isle?.seen;
    if (p.visible || !seen) continue;
    Object.assign(p, { visible: true, byLand: true, az: seen.az, angle: seen.angle, sightAngle: seen.angle, dist: seen.dist });
  }

  const out = kept.filter(p => p.visible);
  out.islands = isl;
  return out;
}

/**
 * The view's islands (islands.js), named by every island and islet name in
 * reach — each name once (a node and an outline of one island are one).
 */
function islandsIn(raw, horizon) {
  if (!horizon.rayH) return null;
  const { lat, lon, maxDist } = horizon;
  const names = [];
  for (const p of raw ?? []) {
    if (p.kind !== 'island' && p.kind !== 'islet') continue;
    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist < 250 || dist > maxDist) continue;
    names.push({ ...p, dist, az: bearing(lat, lon, p.lat, p.lon), rank: PLACE_KINDS[p.kind].rank });
  }
  names.sort((a, b) => a.rank - b.rank || (a.area === b.area ? 0 : a.area ? 1 : -1) || a.dist - b.dist);
  return islandsOf(horizon, dedupePlaces(names));
}
