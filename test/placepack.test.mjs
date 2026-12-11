// SkylineAR place pack tests — towns, islands and the names on the water
// from GeoNames, read from our own static tiles: the two layers, how far
// out each kind is wanted, and what happens when the pack is missing or
// broken. The fixture in test/fixtures/summit-pack/places was written by the
// real builder (summit-pack/test_build_places.py --fixture …).
// Run from the project root:  node test/placepack.test.mjs
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';

const { PlacePack, readPlaceIndex, layerReach, tilePlaces, placePackBase, placePackAddress, PLACES_FORMAT } = await import('../js/placepack.js');
const { PackError, packAddress } = await import('../js/packs.js');
const { SummitPack, summitPackAddress } = await import('../js/peakpack.js');
const { PLACE_KINDS, PLACE_MARGIN_M } = await import('../js/placenames.js');
const { haversine } = await import('../js/geo.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };

const ROOT = new URL('./fixtures/summit-pack/', import.meta.url);
const BASE = 'https://me.example/summits/places/v1/';
const ixJson = JSON.parse(await readFile(new URL('places/v1/index.json', ROOT), 'utf8'));

function server({ extra = {}, down = false } = {}) {
  const asked = [];
  const fetchImpl = async (url, opts = {}) => {
    const rel = url.replace(BASE, '');
    asked.push(rel);
    if (opts.signal?.aborted) throw opts.signal.reason;
    if (down) throw new TypeError('Failed to fetch');
    if (rel in extra) return typeof extra[rel] === 'function' ? extra[rel](opts) : extra[rel];
    try {
      const bytes = await readFile(new URL(`places/v1/${rel}`, ROOT));
      return { ok: true, status: 200, json: async () => JSON.parse(bytes.toString('utf8')), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
    } catch {
      return { ok: false, status: 404, json: async () => { throw new SyntaxError('not json'); }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
  };
  return { fetchImpl, asked };
}
const resp = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body,
  arrayBuffer: async () => { const b = Buffer.from(JSON.stringify(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });

/** A point `km` from (lat, lon) due east. */
const east = (lat, lon, km) => [lat, lon + km / (111.32 * Math.cos(lat * Math.PI / 180))];

console.log('placePackBase — where the place pack is');
{
  eq(placePackBase('', 'https://me.github.io/skyline-ar-summits/peaks/v1/'), 'https://me.github.io/skyline-ar-summits/places/v1/', 'beside the summit pack, by default');
  eq(placePackBase('https://other.example/places/v1/', 'https://me.github.io/x/peaks/v1/'), 'https://other.example/places/v1/', 'its own address, when one is set');
  eq(placePackBase('', ''), '', 'no summit pack and no address: no place pack');
  eq(placePackBase('', 'https://me.example/elsewhere/'), '', 'a summit pack at an address of another shape: no guess');
}

console.log('beside the app — where the packs are looked for by default');
{
  const SITE = 'https://kari.github.io/skyline-ar/';
  eq(summitPackAddress('', SITE), { base: `${SITE}peaks/v1/`, beside: true }, 'no address set: the summit pack beside the app');
  eq(summitPackAddress('', `${SITE}index.html?debug=1#x`).base, `${SITE}peaks/v1/`, 'whatever page of the app is open');
  eq(placePackAddress('', '', SITE), { base: `${SITE}places/v1/`, beside: true }, 'and the place pack beside it');
  eq(summitPackAddress('', 'file:///home/kari/skyline-ar/index.html'), { base: '', beside: false }, 'a page opened from disk: none');
  eq(summitPackAddress('', undefined), { base: '', beside: false }, 'no page at all (tests): none');
  eq(summitPackAddress('off', SITE), { base: '', beside: false }, "'off': none");
  eq(placePackAddress('', 'off', SITE).base, '', 'summit pack off: no place pack beside it either');
  eq(placePackAddress('off', '', SITE).base, '', 'place pack off on its own');
  eq(summitPackAddress('https://me.github.io/p/peaks/v1/', SITE), { base: 'https://me.github.io/p/peaks/v1/', beside: false }, 'an address set wins, and is not "beside"');
  eq(packAddress('  ', 'x/v1/', SITE), { base: `${SITE}x/v1/`, beside: true }, 'blank counts as unset');

  const absent = { ok: false, status: 404, json: async () => ({}) };
  const html = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
  const failing = { ok: false, status: 500, json: async () => ({}) };
  const mk = (res, beside) => new SummitPack({ base: `${SITE}peaks/v1/`, beside, fetchImpl: async () => res });
  const quiet = mk(absent, true);
  const e1 = await caught(quiet.summits({ lat: 62.5, lon: 7.5, radius: 50000 }));
  ok(e1?.kind === 'absent' && quiet.quietAbsence(e1), 'beside the app and not there: absent, and nothing to report');
  eq(quiet.state().status, 'off', 'the status line treats it as no pack');
  const page = mk(html, true);
  ok(page.quietAbsence(await caught(page.summits({ lat: 62.5, lon: 7.5, radius: 50000 }))), 'a site that answers every address with its page: the same');
  const broken = mk(failing, true);
  ok(!broken.quietAbsence(await caught(broken.summits({ lat: 62.5, lon: 7.5, radius: 50000 }))), 'but a server error beside the app is reported');
  const set = mk(absent, false);
  const e2 = await caught(set.summits({ lat: 62.5, lon: 7.5, radius: 50000 }));
  ok(!set.quietAbsence(e2) && set.state().status === 'absent', 'an address you set that has no pack is reported');
}

console.log('readPlaceIndex — two layers');
{
  const ix = readPlaceIndex(ixJson);
  eq([ix.format, ix.v, ix.count], [PLACES_FORMAT, 1, 17], 'the fixture’s index reads');
  eq(Object.fromEntries(Object.entries(ix.layers).map(([k, l]) => [k, l.kinds])),
    { far: ['city', 'town', 'island', 'fjord'], near: ['village', 'hamlet', 'islet', 'strait', 'bay', 'cape'] }, 'far and near, with their kinds');
  ok(ix.layers.far.bits instanceof Uint8Array && ix.layers.near.bits.length * 8 >= 180 * 360, 'each with its bitmap');
  const err = (j) => { try { readPlaceIndex(j); return null; } catch (e) { return e; } };
  eq(err({ format: 'skylinear-summits', v: 1 })?.kind, 'absent', 'a summit pack is not a place pack');
  eq(err({ ...ixJson, v: 2 })?.kind, 'failed', 'a newer version: not read');
  eq(err({ ...ixJson, layers: {} })?.kind, 'failed', 'no layers: not read');
  eq(err({ ...ixJson, layers: { '../x': ixJson.layers.far } })?.kind, 'failed', 'a layer name that is not a plain word: not read');
  eq(err({ ...ixJson, layers: { far: { ...ixJson.layers.far, cells: 'AA' } } })?.kind, 'failed', 'a bitmap cut short: not read');
  const future = readPlaceIndex({ ...ixJson, layers: { far: { ...ixJson.layers.far, kinds: ['town', 'castle'] } } });
  eq(future.layers.far.kinds, ['town'], 'kinds this app does not name are left aside');
}

console.log('layerReach — each layer as far as its farthest kind is named');
{
  eq(layerReach(['city', 'town', 'island', 'fjord'], 60000), 60000, 'far kinds: the whole circle');
  eq(layerReach(['village', 'hamlet', 'islet', 'strait', 'bay', 'cape'], 90000), PLACE_KINDS.strait.showM + PLACE_MARGIN_M, 'near kinds: as far as a sound is named (30 km), plus the 10 km margin');
  eq(layerReach(['hamlet', 'islet'], 90000), 18000, 'hamlets and islets alone: 18 km');
  eq(layerReach(['village'], 20000), 20000, 'never past the circle');
}

console.log('tilePlaces — each kind only as far out as it is named');
{
  const c = { lat: 62.5, lon: 7.8 };
  const at = (km) => east(c.lat, c.lon, km);
  const rows = [
    [1, ...at(15), 'hamlet', 'Nærgrend', 0], [2, ...at(19), 'hamlet', 'Fjerngrend', 0],
    [3, ...at(34), 'village', 'Bygda', 600], [4, ...at(36), 'village', 'Fjernbygda', 600],
    [5, ...at(24), 'cape', 'Neset', 0], [6, ...at(26), 'cape', 'Fjerneset', 0],
    [7, ...at(39), 'strait', 'Sundet', 0], [8, ...at(80), 'town', 'Byen', 5000], [9, ...at(80), 'island', 'Øya', 0],
    [10, ...at(5), 'castle', 'Borgen', 0], [11, ...at(5), 'constructor', 'Proto', 0], [12, ...at(5), 'town', '  ', 0],
    [13, 'x', 7.8, 'town', 'Broken', 0], ['short'],
  ];
  const got = tilePlaces({ v: 1, places: rows }, { ...c, radius: 90000 });
  eq(got.map(p => p.name), ['Nærgrend', 'Bygda', 'Neset', 'Sundet', 'Byen', 'Øya'],
    'a hamlet to 18 km, a village to 35, a headland to 25, a sound to 40, towns and islands to the circle’s edge');
  eq(tilePlaces({ v: 1, places: rows }, { ...c, radius: 60000 }).map(p => p.name).includes('Byen'), false, 'a smaller circle: the far town is out');
  const town = got.find(p => p.name === 'Byen');
  eq([town.id, town.source, town.geonamesId, town.osmType, town.population, town.area], ['g8', 'geonames', 8, null, 5000, false],
    'a place from GeoNames says so, and has no OSM id');
  eq(got.find(p => p.name === 'Øya').population, null, 'no population: none, not 0');
}

console.log('PlacePack — an area’s places');
{
  const S = server();
  const pack = new PlacePack({ base: BASE, fetchImpl: S.fetchImpl });
  ok(pack.enabled, 'with an address, the pack is on');
  const ans = await pack.places({ lat: 62.5675, lon: 7.687, radius: 60000 });
  eq(ans.places.map(p => p.name).sort(), ['Innfjorden', 'Isfjorden', 'Kvitneset', 'Litleholmen', 'Mellomby', 'Molde', 'Romsdalsfjorden', 'Sekken', 'Storby', 'Vågen', 'Øverbø', 'Åndalsnes'].sort(),
    'around Åndalsnes: towns and an island to 60 km, a village and hamlets close by; not Grend (33 km off, a hamlet) nor Midsundet (53 km off, a sound)');
  ok(ans.places.every(p => haversine(62.5675, 7.687, p.lat, p.lon) <= Math.min(60000, PLACE_KINDS[p.kind].showM + PLACE_MARGIN_M)), 'each within its own reach');
  eq([ans.withPlaces, ans.packed, ans.radius], [true, true, 60000], 'an answer like the servers’ places');
  eq(ans.source, 'GeoNames, in your place pack (built 10 Dec 2026)', 'says where it came from, and how old it is');
  eq(S.asked.slice().sort(), ['far/152/187.json.gz', 'index.json', 'near/152/186.json.gz', 'near/152/187.json.gz'],
    'the index, the far tile, and the near tiles within 40 km — no others');
  await pack.places({ lat: 62.57, lon: 7.69, radius: 60000 });
  eq(S.asked.filter(u => u === 'index.json').length, 1, 'the index is read once');
  eq(pack.state().status, 'ready', 'state: ready');
}

console.log('PlacePack — off, missing, broken');
{
  const off = new PlacePack({ base: '' });
  ok(!off.enabled, 'no address: off');
  eq((await caught(off.places({ lat: 62, lon: 7, radius: 1000 })))?.kind, 'off', 'and says so');
  const missing = new PlacePack({ base: BASE, fetchImpl: server({ extra: { 'index.json': { ok: false, status: 404, json: async () => ({}) } } }).fetchImpl });
  const e = await caught(missing.places({ lat: 62.5675, lon: 7.687, radius: 60000 }));
  ok(e instanceof PackError && e.kind === 'absent' && /place pack/.test(e.message), `no pack at the address: absent (${e?.message})`);
  const bad = new PlacePack({ base: BASE, fetchImpl: server({ extra: { 'near/152/187.json.gz': resp('oops', 500) } }).fetchImpl });
  eq((await caught(bad.places({ lat: 62.5675, lon: 7.687, radius: 60000 })))?.kind, 'failed', 'a tile that fails: the area fails (the servers are asked instead)');
  const plain = new PlacePack({ base: BASE, fetchImpl: server({ extra: { 'far/152/187.json.gz': resp({ v: 1, layer: 'far', cell: [152, 187], places: [[42, 62.57, 7.7, 'town', 'Midtby', 900]] }) } }).fetchImpl });
  ok((await plain.places({ lat: 62.5675, lon: 7.687, radius: 60000 })).places.some(p => p.name === 'Midtby'), 'a tile the server already unpacked is read too');
}

console.log('cards — a place from GeoNames credits GeoNames');
{
  const { placeSubject, geonamesUrl, osmUrl } = await import('../js/details.js');
  const [g] = tilePlaces({ v: 1, places: [[3162955, 62.5675, 7.687, 'town', 'Åndalsnes', 2300]] }, { lat: 62.56, lon: 7.68, radius: 60000 });
  const s = placeSubject(g);
  eq([s.source, s.geonamesId, s.osmType], ['geonames', 3162955, null], 'the card knows where the name came from');
  eq(geonamesUrl(s), 'https://www.geonames.org/3162955', 'and links to its GeoNames page');
  ok(/^https:\/\/www\.openstreetmap\.org\/\?mlat=62\.56750&mlon=7\.68700/.test(osmUrl(s)), 'the map link opens the spot, not an OSM object it is not');
  const osmPlace = placeSubject({ id: 'n1', osmType: 'node', osmId: 1, kind: 'town', lat: 62.5, lon: 7.8, name: 'Fjordvik', tags: {} });
  eq([osmPlace.source, geonamesUrl(osmPlace)], ['osm', null], 'a place from OpenStreetMap has no GeoNames link');
}

console.log(`\nPLACE PACK READER: ${pass} checks passed`);
