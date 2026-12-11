// ---------------------------------------------------------------------------
// Our own place pack (summit-pack/ builds it beside the summit pack): towns,
// villages, islands, fjords, bays, sounds and headlands from GeoNames, in 1°
// tiles of two layers, rebuilt once a month. Read before the Overpass
// servers, like the summits.
//
//   <base>index.json                      format, cell size, a bitmap per layer
//   <base>far/<row>/<col>.json.gz         city, town, island, fjord — named as far as you see
//   <base>near/<row>/<col>.json.gz        village, hamlet, islet, sound, bay, headland
//
// Each row is [id, lat, lon, kind, name, population]. The small kinds are
// only named close by (PLACE_KINDS.showM), so their layer is read for a
// much smaller circle: each layer as far as the farthest of its kinds is
// named, plus the margin you can walk before names are asked for again —
// the same reach the Overpass question asks each kind for.
//
// GeoNames data is under a Creative Commons Attribution 4.0 License: these
// places carry source 'geonames', and the cards and credits say so.
// ---------------------------------------------------------------------------

import { PEAK_PACK_URL, PLACE_PACK_URL } from './config.js';
import { haversine } from './geo.js';
import { MAX_PEAK_RADIUS } from './peaks.js';
import { PLACE_KINDS, PLACE_MARGIN_M } from './placenames.js';
import { PackError, StaticPack, builtDate, checkGrid, gridBits, packAddress } from './packs.js';

export const PLACES_FORMAT = 'skylinear-places';
export const PLACES_VERSION = 1;

/**
 * The place pack's address, as { base, beside }: as set in PLACE_PACK_URL,
 * else beside the summit pack (…/places/v1/ next to …/peaks/v1/) — which
 * itself may be beside the app. 'off' for either: none.
 */
export function placePackAddress(placeUrl = PLACE_PACK_URL, peakUrl = PEAK_PACK_URL, here) {
  const own = String(placeUrl ?? '').trim();
  if (own) return packAddress(own, 'places/v1/', here);
  const peaks = packAddress(peakUrl, 'peaks/v1/', here);
  const m = /^(.*\/)peaks\/v1\/?$/.exec(peaks.base);
  return m ? { base: `${m[1]}places/v1/`, beside: peaks.beside } : { base: '', beside: false };
}

/** Just the address (empty: none). */
export const placePackBase = (placeUrl, peakUrl, here) => placePackAddress(placeUrl, peakUrl, here).base;

/** Check an index.json and decode each layer's bitmap; throws a PackError when it is not one we can read. */
export function readPlaceIndex(json) {
  checkGrid(json, { format: PLACES_FORMAT, version: PLACES_VERSION, what: 'place pack' });
  const layers = {};
  for (const [name, l] of Object.entries(json.layers ?? {})) {
    if (!/^[a-z]+$/.test(name) || !Array.isArray(l?.kinds)) throw new PackError('the place pack’s layers are not ones this app reads');
    layers[name] = { ...l, kinds: l.kinds.filter(k => Object.hasOwn(PLACE_KINDS, k)), bits: gridBits(json, l.cells, 'place pack') };
  }
  if (!Object.keys(layers).length) throw new PackError('the place pack has no layers');
  return { ...json, layers, built: String(json.built ?? '') };
}

/** How far out a layer is needed: as far as the farthest of its kinds is named, plus the margin; never past the circle. */
export function layerReach(kinds, radius) {
  let reach = 0;
  for (const k of kinds) reach = Math.max(reach, Math.min(radius, (PLACE_KINDS[k]?.showM ?? 0) + PLACE_MARGIN_M));
  return reach;
}

/** The places of one tile that are wanted from a point, as the app's place objects. */
export function tilePlaces(json, { lat, lon, radius }) {
  const out = [];
  for (const row of json?.places ?? []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [id, la, lo, kind, name, pop] = row;
    if (!Object.hasOwn(PLACE_KINDS, kind) || typeof name !== 'string' || !name.trim()) continue;
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
    if (haversine(lat, lon, la, lo) > Math.min(radius, PLACE_KINDS[kind].showM + PLACE_MARGIN_M)) continue;
    out.push({
      id: `g${id}`, source: 'geonames', geonamesId: id, osmType: null, osmId: null,
      kind, lat: la, lon: lo, name: name.trim(), area: false,
      population: Number.isFinite(pop) && pop > 0 ? pop : null, tags: {},
    });
  }
  return out;
}

export class PlacePack extends StaticPack {
  /** base: the pack's address, ending in places/v1/; by default as config.js says (beside the summit pack). */
  constructor({ base, beside = false, fetchImpl, now } = {}) {
    const at = base === undefined ? placePackAddress() : { base, beside };
    super({ base: at.base, beside: at.beside, what: 'place pack', fetchImpl, now });
  }

  readIndexJson(json) { return readPlaceIndex(json); }

  /**
   * The places wanted around (want.lat, want.lon) — each kind as far out as
   * it is named, within want.radius. Resolves like fetchNames()'s places;
   * throws a PackError when the pack is off, missing, or a tile could not
   * be read.
   */
  async places(want, { signal } = {}) {
    const radius = Math.min(Math.round(want.radius), MAX_PEAK_RADIUS);
    const at = { lat: want.lat, lon: want.lon, radius };
    const first = await this.index({ signal });
    const out = [];
    const reads = await Promise.all(Object.keys(first.layers).map((name) => {
      const reach = layerReach(first.layers[name].kinds, radius);
      if (reach <= 0) return { ix: first, cells: 0 };
      return this.readCircle({ lat: want.lat, lon: want.lon, radius: reach }, {
        signal, version: PLACES_VERSION,
        grid: (ix) => ({ cell: ix.cell, rows: ix.rows, cols: ix.cols, bits: ix.layers[name]?.bits ?? new Uint8Array(0) }),
        path: (r, c) => `${name}/${r}/${c}.json.gz`,
        each: (json) => { for (const p of tilePlaces(json, at)) out.push(p); },
      });
    }));
    const ix = reads.at(-1)?.ix ?? first;
    out.sort((a, b) => a.geonamesId - b.geonamesId);
    return {
      places: out, withPlaces: true, packed: true,
      source: `GeoNames, in your place pack (built ${builtDate(ix.built)})`, built: ix.built,
      cells: reads.reduce((n, r) => n + r.cells, 0),
      lat: want.lat, lon: want.lon, radius, at: this.now(),
    };
  }
}
