// SkylineAR place-name tests — the Overpass question for towns, islands and
// the names on the water, reading the answer, and which of them can be seen
// from a boat in a (synthetic) fjord.
// Run from the project root:  node test/placenames.test.mjs
import assert from 'node:assert';

const geo = await import('../js/geo.js');
const { computeHorizon } = await import('../js/horizon.js');
const N = await import('../js/placenames.js');
const { PLACE_KINDS, PLACE_MARGIN_M, placeKindOf, placeQuery, parsePlaces, fetchPlaces, dedupePlaces, annotatePlaces } = N;

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);

console.log('placeKindOf — which tags are which kind');
{
  eq(placeKindOf({ place: 'town' }), 'town', 'a town');
  eq(placeKindOf({ place: 'islet' }), 'islet', 'an islet');
  eq(placeKindOf({ natural: 'bay', bay: 'fjord' }), 'fjord', 'a bay tagged as a fjord is a fjord');
  eq(placeKindOf({ natural: 'fjord' }), 'fjord', 'the old natural=fjord too');
  eq(placeKindOf({ natural: 'bay' }), 'bay', 'a plain bay');
  eq(placeKindOf({ natural: 'strait' }), 'strait', 'a sound');
  eq(placeKindOf({ natural: 'cape' }), 'cape', 'a headland');
  eq(placeKindOf({ place: 'suburb' }), null, 'a suburb is not one of ours');
  eq(placeKindOf({ place: 'toString' }), null, 'nor anything that only looks like a key');
  eq(PLACE_KINDS.strait.label, 'Sound', 'natural=strait is called a sound on the card');
}

console.log('placeQuery — each kind only as far out as it is shown');
{
  const q = placeQuery(62.6, 7.2, 60000);
  const radiusIn = (query, sel) => {
    const line = query.split('\n').find(l => l.trim().startsWith(sel));
    return Number(/around:(\d+),/.exec(line ?? '')?.[1]);
  };
  const r = (sel) => radiusIn(q, sel);
  eq(r('node["place"="town"]'), 60000, 'towns: the whole circle');
  eq(r('node["place"="village"]'), PLACE_KINDS.village.showM + PLACE_MARGIN_M, 'villages: shown to 25 km, asked for to 35 km');
  eq(r('node["place"="hamlet"]'), PLACE_KINDS.hamlet.showM + PLACE_MARGIN_M, 'hamlets: 8 km plus the margin');
  eq(r('node["place"="islet"]'), PLACE_KINDS.islet.showM + PLACE_MARGIN_M, 'islets: 8 km plus the margin');
  eq(r('way["place"="island"]'), 60000, 'islands mapped as areas: the whole circle');
  ok(q.includes('relation["natural"="bay"]') && q.includes('way["natural"="strait"]'), 'fjords and sounds as areas too');
  ok(/\.n out body qt;\s*\.wr out tags center qt;\s*$/.test(q), 'nodes with positions, areas with their middle');
  eq(Number(/around:(\d+)/.exec(placeQuery(62, 7, 250000))[1]), 100000, 'the circle is capped at 100 km');
  const small = placeQuery(62.6, 7.2, 20000);
  eq(radiusIn(small, 'node["place"="village"]'), 20000, 'a small kind’s circle is never larger than the big one');
}

console.log('parsePlaces — reading the answer');
{
  const list = parsePlaces({ elements: [
    { type: 'node', id: 1, lat: 62.6, lon: 7.2, tags: { place: 'town', name: 'Åndalsnes', population: '2 300', wikipedia: 'no:Åndalsnes' } },
    { type: 'way', id: 2, center: { lat: 62.7, lon: 7.1 }, tags: { place: 'island', name: 'Sekken' } },
    { type: 'relation', id: 3, center: { lat: 62.65, lon: 7.0 }, tags: { natural: 'bay', bay: 'fjord', name: 'Romsdalsfjorden', 'name:en': 'Romsdal Fjord' } },
    { type: 'node', id: 4, lat: 62.6, lon: 7.2, tags: { place: 'village' } },
    { type: 'node', id: 5, lat: 62.6, lon: 7.2, tags: { amenity: 'pub', name: 'Puben' } },
    { type: 'way', id: 6, tags: { place: 'island', name: 'Nowhere' } },
  ] });
  eq(list.map(p => p.id), ['n1', 'w2', 'r3'], 'nodes, ways and relations; nameless, foreign and positionless left out');
  eq(list.map(p => p.kind), ['town', 'island', 'fjord'], 'each with its kind');
  eq(list[0].population, 2300, 'population read through the spacing');
  eq([list[1].lat, list[1].lon, list[1].area], [62.7, 7.1, true], "an area's middle is its position");
  eq(list[2].tags['name:en'], 'Romsdal Fjord', 'other names kept for the card');
  eq(list[0].tags.wikipedia, 'no:Åndalsnes', 'and the Wikipedia link');
}

console.log('fetchPlaces');
{
  let body = '';
  const impl = async (url, o) => {
    body = decodeURIComponent(o.body.slice(5));
    if (url.includes('a.test')) return { ok: false, status: 429, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ elements: [{ type: 'node', id: 9, lat: 62.6, lon: 7.2, tags: { place: 'hamlet', name: 'Tunet' } }] }) };
  };
  const ans = await fetchPlaces(62.6, 7.2, 40000, undefined,
    { endpoints: ['https://a.test/api/interpreter', 'https://b.test/api/interpreter'], fetchImpl: impl });
  eq([ans.places.length, ans.source, ans.radius, ans.unnamed], [1, 'b.test', 40000, false], 'a busy instance is passed over for the next');
  ok(body.includes('node["place"="hamlet"]'), 'the place question is what is sent');
}

console.log('dedupePlaces');
{
  const at = (dx, dy) => ({ lat: 62.6 + dy / 110540, lon: 7.2 + dx / (111320 * Math.cos(62.6 * geo.DEG)) });
  const kept = dedupePlaces([
    { id: 'n1', kind: 'island', name: 'Øya', ...at(0, 0), area: false },
    { id: 'w1', kind: 'island', name: 'Øya', ...at(120, 300), area: true },
    { id: 'n2', kind: 'village', name: 'Øya', ...at(200, 0), area: false },
    { id: 'n3', kind: 'islet', name: 'Holmen', ...at(20, 20), area: false },
    { id: 'n4', kind: 'island', name: 'Øya', ...at(9000, 0), area: false },
  ]);
  eq(kept.map(p => p.id), ['n1', 'n2', 'n4'],
    'an island mapped twice is named once; a village of the same name stays; a different name on the same spot gives way; one far off is another place');
}

// ---- a boat in a fjord ---------------------------------------------------------
//
//            N
//   hamlet far off (15 km)          city far off (40 km)
//            fjord node (9 km, in the water, beside the island)
//   island Øya (6 km, in the fjord, node + outline)
//   town Fjordby (west shore, 3 km)    village Bakdal (behind the east ridge)
//   cape Neset (west shore)            "Landfjorden": an outline whose middle is on the ridge
//            O  (in the water)
//   islet Holmen (2 km south)
//
// West shore rises gently; the east side is a 1000 m ridge with a parallel
// valley behind it.
function fjordScene() {
  const O = { lat: 62.6, lon: 7.2 };
  const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
  const toXY = (lat, lon) => ({ x: (lon - O.lon) * kx, y: (lat - O.lat) * ky });
  const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
  const bump = (x, y, cx, cy, r, h) => { const d = Math.hypot(x - cx, y - cy); return d < r ? h * (1 - d / r) : 0; };
  const elevXY = (x, y) => {
    let e;
    if (x <= -1000) e = Math.min(900, (-x - 1000) * 0.6);
    else if (x < 1000) e = 0;
    else if (x < 2000) e = (x - 1000);
    else if (x < 4000) e = 1000;
    else if (x < 5000) e = 1000 - (x - 4000) * 0.97;
    else if (x < 7000) e = 30;
    else if (x < 8000) e = 30 + (x - 7000) * 0.77;
    else e = 800;
    e = Math.max(e, bump(x, y, 0, 6000, 300, 60), bump(x, y, 0, -2000, 40, 5));
    return e;
  };
  const elev = (lat, lon) => { const p = toXY(lat, lon); return elevXY(p.x, p.y); };
  const store = { trySample: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
  const P = (id, kind, name, x, y, extra = {}) => ({ id, kind, name, ...toLL(x, y), area: id[0] !== 'n', osmType: id[0] === 'n' ? 'node' : 'way', osmId: 1, population: null, tags: {}, ...extra });
  const raw = [
    P('n1', 'town', 'Fjordby', -1100, 3000, { population: 1800 }),
    P('n2', 'village', 'Bakdal', 6000, 3000),
    P('n3', 'island', 'Øya', 0, 6000),
    P('w3', 'island', 'Øya', 40, 6080),
    P('n4', 'islet', 'Holmen', 0, -2000),
    P('n5', 'fjord', 'Testfjorden', 700, 9000),
    P('r6', 'fjord', 'Landfjorden', 3000, 0),
    P('n7', 'hamlet', 'Langtunna', -1200, 15000),
    P('n8', 'city', 'Storby', 0, 40000),
    P('n9', 'cape', 'Neset', -1000, 1000),
  ];
  return { O, store, raw, elev };
}

console.log('annotatePlaces — from a boat in a fjord');
{
  const S = fjordScene();
  const h = await computeHorizon(S.store, S.O.lat, S.O.lon, 30000, { fast: true });
  const vis = await annotatePlaces(S.raw, S.store, h);
  const names = vis.map(p => p.name);
  ok(names.includes('Fjordby'), 'the town on the shore is named');
  ok(!names.includes('Bakdal'), 'the village behind the ridge is not');
  ok(names.includes('Øya') && vis.filter(p => p.name === 'Øya').length === 1, 'the island is named once');
  eq(vis.find(p => p.name === 'Øya')?.id, 'n3', '…at the point a mapper put on it, not the outline’s middle');
  ok(names.includes('Holmen') && names.includes('Neset'), 'the islet and the headland close by are named');
  ok(names.includes('Testfjorden'), 'the fjord ahead is named at its point in the water');
  ok(!names.includes('Landfjorden'), 'an outline whose middle lands on a mountain is not lettered there');
  ok(!names.includes('Langtunna'), 'a hamlet 15 km off is too small to name');
  ok(!names.includes('Storby'), 'nothing beyond the view’s reach');
  const town = vis.find(p => p.name === 'Fjordby');
  ok(Math.abs(town.ele - 60) < 1 && town.sightElev === town.ele + PLACE_KINDS.town.lift, 'a town stands on its ground; it counts as seen by its roofs');
  const fj = vis.find(p => p.name === 'Testfjorden');
  ok(fj.ele === 0 && fj.water, 'water is at sea level');
  ok(vis.every((p, i) => i === 0 || vis[i - 1].rank <= p.rank), 'most important first');
  eq(vis.find(p => p.name === 'Fjordby').population, 1800, 'the population rides along for the card');

  const townsOnly = await annotatePlaces(S.raw, S.store, h, { sea: false });
  eq(townsOnly.map(p => p.name), ['Fjordby'], 'islands and water switched off: only the town');
  const seaOnly = await annotatePlaces(S.raw, S.store, h, { towns: false });
  ok(!seaOnly.some(p => p.group === 'towns') && seaOnly.length === vis.length - 1, 'towns switched off: only the names on the water');
}

console.log('annotatePlaces — from the ridge, the village is in view');
{
  // On the eastern edge of the ridge, above the drop into the next valley
  // (from the middle of the flat top the edge itself hides the valley floor).
  const S = fjordScene();
  const top = { lat: S.O.lat + 3000 / 110540, lon: S.O.lon + 3990 / (111320 * Math.cos(S.O.lat * geo.DEG)) };
  const h = await computeHorizon(S.store, top.lat, top.lon, 30000, { fast: true });
  const vis = await annotatePlaces(S.raw, S.store, h);
  ok(vis.some(p => p.name === 'Bakdal'), 'standing on the ridge, the village in the next valley is named');
  const bak = vis.find(p => p.name === 'Bakdal');
  ok(bak.angle < -5, `and lettered down in the valley (${bak.angle.toFixed(1)}°)`);
}

console.log(`\nPLACE NAMES: ${pass} checks passed`);
