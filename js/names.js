// ---------------------------------------------------------------------------
// All the names for one area, in one question.
//
// Summits and small tops (peaks.js) and towns, islands and the names on
// the water (placenames.js) used to be two questions per area. The Overpass
// servers meter every question and turn away the second when it follows the
// first too closely, so they are now one: the same parts, joined, asked
// once through the polite client (overpass.js). With a summit pack
// (peakpack.js) the named summits come from it, and the question asks only
// for the rest.
//
// The question declares a short run time and a modest memory size: when a
// server is busy it admits small declared questions sooner, and it stops a
// question by itself when the declared time runs out — so the client waits
// that long (plus the 15 s a server may hold it for a free slot) and never
// leaves a question running behind it.
// ---------------------------------------------------------------------------

import { MAX_PEAK_RADIUS, NAME_KEY, toPeak } from './peaks.js';
import { PLACE_KINDS, PLACE_MARGIN_M, toPlace } from './placenames.js';

/** Outlines (islands, fjords as polygons) are the costly part: not asked for past this. */
export const AREA_REACH_M = 40000;
/**
 * Declared run times. Short enough that a busy server admits the question
 * readily, long enough for the heaviest area (the Alps, 90 km around) on a
 * loaded server: as the summits alone (25 s) declared before 1.16.
 */
export const NAMES_TIMEOUT_S = 25;
export const NAMES_TIMEOUT_UNNAMED_S = 40;
export const NAMES_MAXSIZE = 256 * 1024 * 1024;     // half Overpass's default

const PEAK_NATURAL = new Set(['peak', 'volcano', 'hill']);

/**
 * The question for the names within `radiusM` of a point.
 *   summits  'named'   every named summit and small top (the default)
 *            'all'     those, and unnamed peaks too (at most `unnamedCap`)
 *            'unnamed' only the unnamed peaks (the named come from the summit pack)
 *            'none'    no summits (they come from the summit pack)
 *   unnamed  the older way to say 'all' (true) or 'named' (false)
 *   places   towns, islands and water names too (each kind only as far
 *            out as it is shown, plus the margin)
 */
export function namesQuery(lat, lon, radiusM, { summits = 'named', unnamed, places = true, margin = PLACE_MARGIN_M, unnamedCap = 4000 } = {}) {
  if (unnamed !== undefined) summits = unnamed ? 'all' : 'named';
  const wantNamed = summits === 'named' || summits === 'all';
  const wantUnnamed = summits === 'all' || summits === 'unnamed';
  if (!wantNamed && !wantUnnamed && !places) throw new Error('namesQuery: nothing to ask for');
  const R = Math.min(Math.round(radiusM), MAX_PEAK_RADIUS);
  const ll = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const at = (reach = Infinity) => `(around:${Math.round(Math.min(R, reach))},${ll})`;
  const near = (showM) => at(showM + margin);
  const named = `[~"${NAME_KEY}"~"."]`;
  const timeout = wantUnnamed ? NAMES_TIMEOUT_UNNAMED_S : NAMES_TIMEOUT_S;
  const head = `[out:json][timeout:${timeout}][maxsize:${NAMES_MAXSIZE}];`;

  const summitNodes = !wantNamed ? '' : wantUnnamed ? `
  .named;
  node["natural"="hill"]${named}${at()};` : `
  node["natural"="peak"]${named}${at()};
  node["natural"="volcano"]${named}${at()};
  node["natural"="hill"]${named}${at()};`;
  const placeNodes = places ? `
  node["place"="city"]${named}${at()};
  node["place"="town"]${named}${at()};
  node["place"="village"]${named}${near(PLACE_KINDS.village.showM)};
  node["place"="hamlet"]${named}${near(PLACE_KINDS.hamlet.showM)};
  node["place"="island"]${named}${at()};
  node["place"="islet"]${named}${near(PLACE_KINDS.islet.showM)};
  node["natural"="bay"]${named}${at()};
  node["natural"="fjord"]${named}${at()};
  node["natural"="strait"]${named}${at()};
  node["natural"="cape"]${named}${near(PLACE_KINDS.cape.showM)};` : '';
  const A = at(AREA_REACH_M);
  const areas = places ? `
(
  way["place"="island"]${named}${A};
  relation["place"="island"]${named}${A};
  way["place"="islet"]${named}${near(PLACE_KINDS.islet.showM)};
  way["natural"="bay"]${named}${A};
  relation["natural"="bay"]${named}${A};
  way["natural"="fjord"]${named}${A};
  relation["natural"="fjord"]${named}${A};
  way["natural"="strait"]${named}${A};
  relation["natural"="strait"]${named}${A};
)->.wr;
.wr out tags center qt;` : '';
  const sets = wantUnnamed ? `
node["natural"~"^(peak|volcano)$"]${at()}->.all;
node.all${named}->.named;
(.all; - .named;)->.unnamed;` : '';
  const nodes = summitNodes || placeNodes ? `
(${summitNodes}${placeNodes}
)->.n;
.n out body qt;` : '';
  const tail = wantUnnamed ? `
.unnamed out body qt ${unnamedCap};` : '';
  return `${head}${sets}${nodes}${areas}${tail}`;
}

/** Split an answer into summits and places. */
export function parseNames(json) {
  const peaks = [], places = [];
  for (const el of json?.elements ?? []) {
    const t = el?.tags ?? {};
    if ((el?.type ?? 'node') === 'node' && PEAK_NATURAL.has(t.natural)) {
      if (Number.isFinite(el.lat) && Number.isFinite(el.lon)) peaks.push(toPeak(el));
      continue;
    }
    const p = toPlace(el);
    if (p) places.push(p);
  }
  return { peaks, places };
}

/**
 * Ask for the names around a point. `want` is { lat, lon, radius, unnamed,
 * places, summits? } — `summits` as in namesQuery (by default 'all' or
 * 'named', after `unnamed`). Resolves to { peaks, places, withPlaces,
 * source, lat, lon, radius, unnamed, at }; throws what the client throws (a
 * BusyError with retryAt when it may not ask now).
 */
export async function fetchNames(client, want, { signal } = {}) {
  const radius = Math.min(Math.round(want.radius), MAX_PEAK_RADIUS);
  const summits = want.summits ?? (want.unnamed ? 'all' : 'named');
  const query = namesQuery(want.lat, want.lon, radius, { summits, places: !!want.places });
  const { json, source } = await client.ask(query, { signal, area: { lat: want.lat, lon: want.lon, radius } });
  const { peaks, places } = parseNames(json);
  return { peaks, places, withPlaces: !!want.places, source, lat: want.lat, lon: want.lon, radius,
    unnamed: summits === 'all' || summits === 'unnamed', summits, at: Date.now() };
}
