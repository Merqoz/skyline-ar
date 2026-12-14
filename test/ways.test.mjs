// Trails and roads: reading vector tiles, which ways are ours, which tiles a
// view needs, the two rings, fetching and keeping tiles, and draping the
// ways on the terrain with the march's own sight test — against made-up
// tiles and a made-up fjord, so nothing is fetched.
// Run from the project root:  node test/ways.test.mjs
import assert from 'node:assert';
import { writeTile } from './mvt-write.mjs';

const M = await import('../js/mvt.js');
const W = await import('../js/ways.js');
const geo = await import('../js/geo.js');
const { computeHorizon } = await import('../js/horizon.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);

console.log('reading a vector tile');
{
  const bytes = writeTile({
    water: [{ type: 'polygon', props: { class: 'lake' }, parts: [[[0, 0], [100, 0], [100, 100], [0, 100]]] }],
    transportation: [
      { props: { class: 'path', subclass: 'path', name: 'Romsdalseggen' }, parts: [[[10, 20], [400, 300], [900, 900]]] },
      { props: { class: 'primary', brunnel: 'tunnel' }, parts: [[[0, 0], [4096, 4096]]] },
      { props: { class: 'secondary', layer: -1, oneway: 1, ramp: false }, parts: [[[4000, 10], [3000, 2000]], [[50, 4000], [60, 4090]]] },
      { props: { class: 'rail', subclass: 'rail' }, parts: [[[0, 10], [10, 0]]] },
      { type: 'polygon', props: { class: 'path', subclass: 'pedestrian' }, parts: [[[0, 0], [5, 0], [5, 5]]] },
    ],
  });
  const all = M.readLayer(bytes, 'transportation');
  eq([all.extent, all.features.length], [4096, 5], 'the layer asked for, past another one, with its extent and every feature');
  eq(all.features[0].props, { class: 'path', subclass: 'path', name: 'Romsdalseggen' }, 'properties: keys and values read back');
  eq(all.features[0].parts, [[[10, 20], [400, 300], [900, 900]]], 'a line: its points, step by step');
  eq([all.features[2].props.layer, all.features[2].props.oneway, all.features[2].props.ramp], [-1, 1, false], 'numbers, negative too, and true or false');
  eq(all.features[2].parts.length, 2, 'a line in two pieces');
  eq(all.features[4].parts[0].at(-1), [0, 0], 'a ring is closed');
  eq(M.readLayer(bytes, 'water').features[0].type, M.GEOM.polygon, 'another layer, by name');
  eq(M.readLayer(bytes, 'nothing'), null, 'a layer the tile has not: null');
  const mine = M.readLayer(bytes, 'transportation', (type, props) => type === M.GEOM.line && !!W.wayKind(props));
  eq(mine.features.map(f => f.props.class), ['path', 'secondary'], 'with a choice given, only those features are read');

  const gz = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  eq((await M.tileBytes(gz)).length, bytes.length, 'a tile sent gzipped is unpacked');
  eq((await M.tileBytes(bytes.buffer)).length, bytes.length, 'one that is not is read as it is');
}

console.log('which ways are ours');
{
  const kind = (p) => W.wayKind(p)?.kind ?? null;
  eq(['path', 'bridleway', 'steps'].map(s => kind({ class: 'path', subclass: s })), ['trail', 'trail', 'trail'], 'paths, bridleways and steps are trails');
  eq(['footway', 'cycleway'].map(s => kind({ class: 'path', subclass: s })), [null, null], 'footways and cycleways, as a rule a town’s pavements, are not…');
  eq(['footway', 'cycleway'].map(s => kind({ class: 'path', subclass: s, surface: 'unpaved' })), ['trail', 'trail'], '…unless they are unpaved');
  eq(kind({ class: 'path', subclass: 'steps', surface: 'paved' }), null, 'nor paved steps');
  eq(kind({ class: 'track' }), 'track', 'a track is a track');
  eq(['motorway', 'primary', 'secondary', 'tertiary', 'minor', 'service'].map(c => W.wayKind({ class: c }).grade), [0, 0, 1, 1, 2, 2], 'roads, by importance');
  eq([kind({ class: 'primary', brunnel: 'tunnel' }), kind({ class: 'primary', brunnel: 'bridge' })], [null, 'road'], 'no tunnels (the road is inside the mountain); bridges stay');
  eq([kind({ class: 'service', service: 'driveway' }), kind({ class: 'service', service: 'parking_aisle' })], [null, null], 'no driveways or parking aisles');
  eq([kind({ class: 'path', subclass: 'corridor' }), kind({ class: 'path', indoor: 1 }), kind({ class: 'rail' }), kind({ class: 'ferry' })], [null, null, null, null],
    'no corridors, nothing indoors, no railways or ferries');
}

console.log('tiles');
{
  const at = { lat: 62.5715, lon: 7.6872 };
  const t = W.tileXY(at.lat, at.lon, 14);
  const back = W.tileLonLat(t.x, t.y, 14);
  ok(Math.abs(back.lat - at.lat) < 1e-9 && Math.abs(back.lon - at.lon) < 1e-9, 'a point to tile coordinates and back');
  const near = W.tilesFor(at.lat, at.lon, W.NEAR_M, 14), far = W.tilesFor(at.lat, at.lon, W.FAR_M, 13);
  ok(near.length >= 20 && near.length <= 45, `every path within 3 km: ${near.length} tiles at zoom 14`);
  ok(far.length >= 40 && far.length <= 80, `the marked trails and roads within 8 km: ${far.length} at zoom 13`);
  const c = W.tileXY(at.lat, at.lon, 14);
  eq([near[0].x, near[0].y], [Math.floor(c.x), Math.floor(c.y)], 'nearest first: the tile you stand in');
  const corner = W.tileLonLat(near.at(-1).x + 0.5, near.at(-1).y + 0.5, 14);
  ok(geo.haversine(at.lat, at.lon, corner.lat, corner.lon) < W.NEAR_M + 1200, 'the furthest still reaches into the circle');

  const tile = { z: 14, x: Math.floor(c.x), y: Math.floor(c.y) };
  const bytes = writeTile({ transportation: [{ props: { class: 'path', name: 'Rampestreken' }, parts: [[[0, 0], [4096, 4096]]] }] });
  const ways = W.tileWays(M.readLayer(bytes, 'transportation'), tile);
  const nw = W.tileLonLat(tile.x, tile.y, 14), se = W.tileLonLat(tile.x + 1, tile.y + 1, 14);
  eq([ways.length, ways[0].kind, ways[0].name], [1, 'trail', 'Rampestreken'], 'a tile’s ways, with their names');
  ok(Math.abs(ways[0].pts[0] - nw.lon) < 1e-9 && Math.abs(ways[0].pts[1] - nw.lat) < 1e-9 && Math.abs(ways[0].pts[2] - se.lon) < 1e-9 && Math.abs(ways[0].pts[3] - se.lat) < 1e-9,
    'from corner to corner of the tile, in longitude and latitude');
}

console.log('the two rings');
{
  const O = { lat: 62.5, lon: 7.5 };
  const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
  const line = (...xy) => ({ kind: 'trail', grade: 2, name: '', pts: new Float64Array(xy.flatMap(([x, y]) => [O.lon + x / kx, O.lat + y / ky])) });
  const across = line([0, 0], [1000, 0], [2000, 0], [2900, 0], [3200, 0], [4000, 0], [9000, 0]);
  const inner = W.ringCut([across], O.lat, O.lon, 0, 3000);
  const outer = W.ringCut([across], O.lat, O.lon, 3000, 8000);
  const xs = (w) => [...w.pts].filter((_, i) => i % 2 === 0).map(lon => Math.round((lon - O.lon) * kx));
  eq(inner.map(xs), [[0, 1000, 2000, 2900, 3200]], 'inside 3 km, and the step that crosses out');
  eq(outer.map(xs), [[2900, 3200, 4000, 9000]], 'beyond, from the step that crosses in to the one that crosses out: the rings overlap, never gap');
  eq(W.ringCut([line([5000, 0], [6000, 0])], O.lat, O.lon, 0, 3000), [], 'a way wholly outside is dropped');
  const twice = W.ringCut([line([-4000, 0], [-1000, 0], [1000, 0], [4000, 0], [4000, 5000], [-4000, 5000], [-4000, 0])], O.lat, O.lon, 3000, 8000);
  ok(twice.length === 2, `a loop through the inner circle leaves the outer ring in ${twice.length} pieces`);
}

// ---- a stand-in for the tile server ----
const BASE = 'https://tiles.example/planet/20261201/{z}/{x}/{y}.pbf';
function server({ failTileJson = false, missing = () => false, empty = () => false, allFail = false } = {}) {
  const log = [];
  const fetchImpl = async (url) => {
    log.push(url);
    if (url === W.WAY_TILEJSON) {
      return failTileJson ? new Response('down', { status: 503 }) : Response.json({ tiles: [BASE], maxzoom: 14 });
    }
    const m = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url);
    const [z, x, y] = m.slice(1).map(Number);
    if (allFail) return new Response('busy', { status: 503 });
    if (missing(z, x, y)) return new Response('busy', { status: 503 });
    if (empty(z, x, y)) return new Response('', { status: 404 });
    // One trail along the tile's diagonal, named after the tile.
    return new Response(writeTile({ transportation: [{ props: { class: 'path', name: `${z}/${x}/${y}` }, parts: [[[0, 0], [2048, 2048], [4096, 4096]]] }] }));
  };
  return { fetchImpl, log };
}
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

console.log('fetching and keeping the tiles');
{
  const at = { lat: 62.5715, lon: 7.6872 };
  const svc = server({ missing: (z, x) => z === 13 && x % 7 === 0, empty: (z, x, y) => z === 14 && y % 5 === 0 });
  const storage = memory();
  const wt = new W.WayTiles({ fetchImpl: svc.fetchImpl, storage, now: () => 1e12 });
  const got = await wt.around(at.lat, at.lon);
  const tiles = svc.log.filter(u => u.endsWith('.pbf'));
  eq(svc.log[0], W.WAY_TILEJSON, 'the map’s description first, for where its tiles are this week');
  ok(tiles.every(u => u.startsWith('https://tiles.example/planet/20261201/')), 'then the tiles, at that address');
  eq(got.tiles, tiles.length, `${tiles.length} tiles, each asked for once`);
  ok(got.missing > 0 && got.ways.length > 50, `a tile that could not be had is passed over (${got.missing}); the rest are used (${got.ways.length} ways)`);
  ok(!got.ways.some(w => /^14\/\d+\/\d*[05]$/.test(w.name) && Number(w.name.split('/')[2]) % 5 === 0), 'a tile with nothing in it (404) is empty, not missing');
  const dist = (w) => [...Array(w.pts.length / 2).keys()].map(i => geo.haversine(at.lat, at.lon, w.pts[2 * i + 1], w.pts[2 * i]));
  const from14 = got.ways.filter(w => w.name.startsWith('14/')), from13 = got.ways.filter(w => w.name.startsWith('13/'));
  ok(from14.length && from14.every(w => dist(w).slice(1, -1).every(d => d <= W.NEAR_M + 20)), 'close by, the ways of the finest tiles');
  ok(from13.length && from13.every(w => dist(w).slice(1, -1).every(d => d >= W.NEAR_M - 20 && d <= W.FAR_M + 20)), 'further out, those of the next zoom');

  const before = svc.log.length;
  await wt.around(at.lat, at.lon);
  eq(svc.log.length - before, got.missing, 'asked again: only the tiles that could not be had are asked for again');
  const other = new W.WayTiles({ fetchImpl: server().fetchImpl, storage, now: () => 1e12 + 3600e3 });
  await other.tileUrl();
  eq(other.calls, 0, 'the tile address is kept: a new page does not ask for it again');
  const stale = new W.WayTiles({ fetchImpl: server({ failTileJson: true }).fetchImpl, storage, now: () => 1e12 + 30 * 3600e3 });
  eq(await stale.tileUrl(), BASE, 'an old address still serves when a fresh one cannot be had');

  let err = null;
  try { await new W.WayTiles({ fetchImpl: server({ allFail: true }).fetchImpl, storage: memory() }).around(at.lat, at.lon); } catch (e) { err = e; }
  ok(err instanceof W.WayError && /HTTP 503/.test(err.message), `no tile at all: a WayError (${err?.message})`);
  err = null;
  try { await new W.WayTiles({ fetchImpl: server({ failTileJson: true }).fetchImpl, storage: memory() }).around(at.lat, at.lon); } catch (e) { err = e; }
  ok(err instanceof W.WayError, `no address for the tiles: a WayError too (${err?.message})`);
  const ac = new AbortController();
  const p = new W.WayTiles({ fetchImpl: (u, o) => new Promise((res, rej) => o.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))), storage: memory() })
    .around(at.lat, at.lon, { signal: ac.signal });
  ac.abort();
  err = null;
  try { await p; } catch (e) { err = e; }
  eq(err?.name, 'AbortError', 'a fetch no longer wanted stops');
}

// ---- on the terrain: a boat in a fjord -------------------------------------
//
// West shore rising gently (facing you); to the east a 1000 m ridge with a
// valley behind it.
const O = { lat: 62.6, lon: 7.2 };
const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
function elevXY(x) {
  if (x <= -1000) return Math.min(900, (-x - 1000) * 0.3);
  if (x < 1000) return 0;
  if (x < 2000) return x - 1000;
  if (x < 4000) return 1000;
  if (x < 5000) return 1000 - (x - 4000) * 0.97;
  if (x < 7000) return 30;
  return 30 + (x - 7000) * 0.5;
}
const elev = (lat, lon) => elevXY((lon - O.lon) * kx);
const store = { trySample: elev, sampleBest: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
const line = (kind, grade, ...xy) => ({ kind, grade, name: kind, pts: new Float64Array(xy.flatMap(([x, y]) => { const p = toLL(x, y); return [p.lon, p.lat]; })) });

console.log('on the terrain, and in sight');
{
  const h = await computeHorizon(store, O.lat, O.lon, 30000, { fast: true });
  const ways = [
    line('trail', 2, [-1500, 500], [-2000, 1200], [-2600, 2000]),            // up the slope facing you
    line('trail', 2, [6000, -1000], [6000, 1000]),                             // in the valley behind the ridge
    line('road', 1, [-1100, -2000], [-1100, 3000]),                            // along the shore
    line('track', 2, [-12000, 0], [-13000, 500]),                              // beyond the reach
  ];
  const draped = W.drapeWays(ways, store, h);
  const seen = (w) => w.vis.reduce((a, b) => a + b, 0) / w.vis.length;
  eq(draped.map(w => w.kind), ['trail', 'road'], 'the trail on the slope and the road are kept; the valley behind the ridge and what is out of reach are not');
  ok(seen(draped[0]) > 0.9, `the trail up the slope facing you is in sight (${Math.round(seen(draped[0]) * 100)} %)`);
  ok(seen(draped[1]) > 0.9, `the shore road too (${Math.round(seen(draped[1]) * 100)} %)`);
  const t = draped[0];
  ok(t.dist.length > 50 && t.dist.every((d, i) => i === 0 || Math.abs(d - t.dist[i - 1]) < 30), `points every few metres (${t.dist.length})`);
  ok([...Array(t.dist.length).keys()].every(i => Math.abs(Math.hypot(t.dir[3 * i], t.dir[3 * i + 1], t.dir[3 * i + 2]) - 1) < 1e-5), 'each with its direction from you');
  const first = toLL(-1500, 500);
  const az = geo.bearing(O.lat, O.lon, first.lat, first.lon);
  ok(Math.abs(Math.atan2(t.dir[0], t.dir[1]) * geo.RAD - (az > 180 ? az - 360 : az)) < 0.01, 'pointing the right way');
  eq(W.drapeWays(ways, store, h, { kinds: { road: true } }).map(w => w.kind), ['road'], 'only the kinds switched on');

  // The march's own test, point by point.
  const behind = toLL(6000, 0), slope = toLL(-2000, 1200);
  const seenAt = (p) => W.drapeWays([{ kind: 'trail', grade: 2, name: '', pts: new Float64Array([p.lon, p.lat, p.lon + 1e-5, p.lat]) }], store, h).length > 0;
  ok(seenAt(slope) && !seenAt(behind), 'one point on the slope seen, one behind the ridge not');

  const lengths = W.wayLengths(ways);
  ok(Math.abs(lengths.road - 5) < 0.05 && Math.abs(lengths.trail - 3.86) < 0.05 && Math.abs(lengths.track - 1.12) < 0.05, `how much of each, in km (${lengths.trail.toFixed(1)}, ${lengths.road.toFixed(1)}, ${lengths.track.toFixed(1)})`);
  eq(W.drapeWays([], store, h), [], 'nothing in, nothing out');
  eq(W.drapeWays(ways, store, null), [], 'no view yet: nothing');
}

console.log(`\nWAYS: ${pass} checks passed`);
