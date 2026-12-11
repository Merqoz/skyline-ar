// ---------------------------------------------------------------------------
// Our own summit pack (summit-pack/ in this repository): every named summit,
// small top and volcano in OpenStreetMap, in 1° tiles, published as static
// files and rebuilt once a month. Read before the Overpass servers: static
// files have no rate limits and no busy hours, and an area's summits are a
// few hundred kilobytes, gzip-compressed.
//
//   <PEAK_PACK_URL>index.json              format, cell size, a bitmap of the tiles that exist
//   <PEAK_PACK_URL>t/<row>/<col>.json.gz   { v, cell: [row, col], peaks: [[id, lat, lon, {tags}], …] }
//
// Each summit keeps the OSM tags the app uses, so it is read by the same
// toPeak() as an answer from Overpass and looks the same on screen. The
// reading itself (index, cells, tiles) is shared with the place pack, in
// packs.js.
// ---------------------------------------------------------------------------

import { PEAK_PACK_URL } from './config.js';
import { haversine } from './geo.js';
import { MAX_PEAK_RADIUS, toPeak } from './peaks.js';
import { PackError, StaticPack, builtDate, cellsForCircle, checkGrid, gridBits, hasCell, tileText, packAddress } from './packs.js';

export { PackError, cellsForCircle, hasCell, tileText };
export const PACK_FORMAT = 'skylinear-summits';
export const PACK_VERSION = 1;

/** Check an index.json and decode its bitmap; throws a PackError when it is not one we can read. */
export function readIndex(json) {
  checkGrid(json, { format: PACK_FORMAT, version: PACK_VERSION, what: 'summit pack' });
  return { ...json, bits: gridBits(json, json.cells, 'summit pack'), built: String(json.built ?? '') };
}

/** The summits of one tile within `radius` of a point, as the app's peak objects. */
export function tilePeaks(json, { lat, lon, radius }) {
  const out = [];
  for (const row of json?.peaks ?? []) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const [id, la, lo, tags] = row;
    if (!Number.isFinite(la) || !Number.isFinite(lo) || !tags || typeof tags !== 'object') continue;
    if (haversine(lat, lon, la, lo) > radius) continue;
    const p = toPeak({ id, lat: la, lon: lo, tags: { natural: 'peak', ...tags } });
    if (p.name) out.push(p);
  }
  return out;
}

/** The summit pack's address: as set in PEAK_PACK_URL, or beside the app. */
export const summitPackAddress = (url = PEAK_PACK_URL, here) => packAddress(url, 'peaks/v1/', here);

export class SummitPack extends StaticPack {
  /** base: the pack's address, ending in peaks/v1/; by default as config.js says (PEAK_PACK_URL). */
  constructor({ base, beside = false, fetchImpl, now } = {}) {
    const at = base === undefined ? summitPackAddress() : { base, beside };
    super({ base: at.base, beside: at.beside, what: 'summit pack', fetchImpl, now });
  }

  readIndexJson(json) { return readIndex(json); }

  /**
   * Every named summit within `want.radius` of (want.lat, want.lon). Resolves
   * like fetchNames()'s answer, without places; throws a PackError when the
   * pack is off, missing, or a tile could not be read.
   */
  async summits(want, { signal } = {}) {
    const radius = Math.min(Math.round(want.radius), MAX_PEAK_RADIUS);
    const at = { lat: want.lat, lon: want.lon, radius };
    const peaks = [];
    const { ix, cells } = await this.readCircle(at, {
      signal, version: PACK_VERSION,
      grid: (ix) => ix,
      path: (r, c) => `t/${r}/${c}.json.gz`,
      each: (json) => { for (const p of tilePeaks(json, at)) peaks.push(p); },
    });
    peaks.sort((a, b) => a.id - b.id);
    return {
      peaks, places: [], withPlaces: false, packed: true,
      source: `your summit pack (built ${builtDate(ix.built)})`, built: ix.built, cells,
      lat: want.lat, lon: want.lon, radius, unnamed: false, at: this.now(),
    };
  }
}
