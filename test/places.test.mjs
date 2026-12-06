// Place search: coordinates typed in, matching your own things, the two open
// geocoders' answers made alike, and the search flow (with a fake network).
import assert from 'node:assert';

const P = await import('../js/places.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a})`);

console.log('places.js — coordinates');
{
  const at = (t) => P.parseCoords(t);
  eq(at('62.5675, 7.687'), { lat: 62.5675, lon: 7.687 }, 'decimal degrees with a comma');
  eq(at('62.5675 7.687'), { lat: 62.5675, lon: 7.687 }, 'or a space');
  eq(at('62,5675 7,687'), { lat: 62.5675, lon: 7.687 }, 'Norwegian decimal commas');
  eq(at('62.5,7.6'), { lat: 62.5, lon: 7.6 }, 'no space at all');
  eq(at('62.5675N 7.687E'), { lat: 62.5675, lon: 7.687 }, 'with hemisphere letters');
  eq(at('7.687E 62.5675N'), { lat: 62.5675, lon: 7.687 }, 'longitude first, when the letters say so');
  eq(at('62.5675 N, 7.687 Ø'), { lat: 62.5675, lon: 7.687 }, 'Ø for øst');
  eq(at('33.86S 151.21E'), { lat: -33.86, lon: 151.21 }, 'south is negative');
  eq(at('-33.86, 151.21'), { lat: -33.86, lon: 151.21 }, 'and so is a minus sign');
  const dms = at('62°34\'03"N 7°41\'13"E');
  near(dms.lat, 62.5675, 1e-9, 'degrees, minutes and seconds');
  near(dms.lon, 7 + 41 / 60 + 13 / 3600, 1e-9, '…for both');
  eq(at('Åndalsnes'), null, 'a name is not coordinates');
  eq(at('Romsdalshorn 1550'), null, 'nor a name with a number');
  eq(at('Bø 3'), null, 'even a short one');
  eq(at('95, 10'), null, 'no latitude beyond the poles');
  eq(at('62.5'), null, 'one number is not a place');
  eq(at('62 30 61'), null, 'nor three');
}

console.log('places.js — words');
{
  eq(P.fold('Åndalsnes'), 'andalsnes', 'å folds so "andalsnes" finds Åndalsnes');
  eq(P.fold('Bø i Telemark'), 'bo i telemark', 'ø too');
  eq(P.fold('Ærøy'), 'aeroy', 'and æ');
  eq(P.kindWords('place', 'town'), 'town', 'a town is a town');
  eq(P.kindWords('natural', 'peak'), 'peak', 'a peak is a peak');
  eq(P.kindWords('tourism', 'alpine_hut'), 'mountain hut', 'an alpine hut is a mountain hut');
  eq(P.kindWords('amenity', 'parking_space'), 'parking space', 'unknown kinds are made readable');
  ok(P.zoomForKind('town') < P.zoomForKind('peak') || P.zoomForKind('town') <= 13, 'towns are shown wider than single summits');
}

console.log('places.js — answers made alike');
{
  const town = P.fromPhoton({
    type: 'Feature', geometry: { type: 'Point', coordinates: [7.6866, 62.5675] },
    properties: { osm_type: 'N', osm_id: 25400111, osm_key: 'place', osm_value: 'town', type: 'city', name: 'Åndalsnes',
      county: 'Rauma', state: 'Møre og Romsdal', country: 'Norway', extent: [7.65, 62.58, 7.72, 62.55] },
  });
  eq([town.name, town.kind, town.lat, town.lon], ['Åndalsnes', 'town', 62.5675, 7.6866], 'Photon: name, kind and place');
  eq(town.detail, 'Rauma, Møre og Romsdal, Norway', 'where it is, in the words people use');
  eq(town.bbox, [7.65, 62.55, 7.72, 62.58], 'its extent, as west, south, east, north');
  const peak = P.fromPhoton({ geometry: { coordinates: [7.8211, 62.4939] },
    properties: { osm_key: 'natural', osm_value: 'peak', name: 'Romsdalshorn', state: 'Møre og Romsdal', country: 'Norway' } });
  eq([peak.kind, peak.bbox], ['peak', null], 'a summit has no extent');
  eq(P.fromPhoton({ geometry: { coordinates: [] }, properties: { name: 'x' } }), null, 'no position, no result');

  const nom = P.fromNominatim({ place_id: 1, osm_type: 'node', osm_id: 25400111, lat: '62.5675', lon: '7.6866',
    category: 'place', type: 'town', addresstype: 'town', name: 'Åndalsnes',
    display_name: 'Åndalsnes, Rauma, Møre og Romsdal, Norway', boundingbox: ['62.55', '62.58', '7.65', '7.72'] });
  eq([nom.name, nom.kind, nom.lat, nom.lon, nom.detail], ['Åndalsnes', 'town', 62.5675, 7.6866, 'Rauma, Møre og Romsdal, Norway'],
    'Nominatim answers look the same');
  eq(nom.bbox, [7.65, 62.55, 7.72, 62.58], 'extent included');

  const z = P.zoomFor(town, 380);
  ok(z > 11 && z < 15, `a town fills the screen (zoom ${z.toFixed(1)})`);
  eq(P.zoomFor(peak), P.zoomForKind('peak'), 'a summit gets a summit’s zoom');
}

console.log('places.js — your own things first');
{
  const peaks = [{ name: 'Romsdalshorn', lat: 62.49, lon: 7.82, ele: 1550 }, { name: 'Store Vengetind', lat: 62.52, lon: 7.86, ele: 1852 },
    { name: 'Kongen', lat: 62.47, lon: 7.80, ele: 1614 }, { name: null, lat: 1, lon: 1 }];
  const pois = [{ name: 'Bivouac ledge', lat: 62.5, lon: 7.8 }];
  const m = P.localMatches('rom', { peaks, pois });
  eq(m.map(r => r.name), ['Romsdalshorn'], 'a summit in view is found by its first letters');
  eq(m[0].detail, '1550 m', 'with its height');
  eq(P.localMatches('veng', { peaks }).map(r => r.name), ['Store Vengetind'], 'or by the start of any word');
  eq(P.localMatches('ivoua', { pois }).map(r => r.kind), ['your point'], 'your points too');
  eq(P.localMatches('r', { peaks }), [], 'one letter is too little');
}

console.log('places.js — searching (fake network)');
{
  const calls = [];
  let mode = 'ok';
  const photonBody = { features: [
    { geometry: { coordinates: [7.6866, 62.5675] }, properties: { osm_key: 'place', osm_value: 'town', name: 'Åndalsnes', state: 'Møre og Romsdal', country: 'Norway' } },
    { geometry: { coordinates: [7.8211, 62.4939] }, properties: { osm_key: 'natural', osm_value: 'peak', name: 'Romsdalshorn', country: 'Norway' } },
  ] };
  const fetchImpl = async (url, opts) => {
    calls.push(url);
    if (url.startsWith(P.PHOTON_URL)) {
      if (mode === 'down') throw new TypeError('Failed to fetch');
      if (mode === 'slow') return new Promise((_, no) => opts.signal.addEventListener('abort', () => no(opts.signal.reason)));
      return { ok: true, json: async () => photonBody };
    }
    if (url.startsWith(P.NOMINATIM_URL)) {
      return { ok: true, json: async () => [{ place_id: 9, lat: '62.5675', lon: '7.6866', name: 'Åndalsnes', category: 'place', type: 'town',
        display_name: 'Åndalsnes, Rauma, Norway' }] };
    }
    throw new Error('unexpected ' + url);
  };
  const s = new P.PlaceSearch({ fetchImpl });
  const near = { lat: 62.56, lon: 7.95 };
  const local = { peaks: [{ name: 'Romsdalshorn', lat: 62.4939, lon: 7.8211, ele: 1550 }] };

  let r = await s.search('62.5675, 7.687', { near });
  eq([r.source, r.results.length, calls.length], ['coords', 1, 0], 'coordinates are answered without the network');
  r = await s.search('ro', { near, local });
  eq([r.source, r.results.map(x => x.name), calls.length], ['local', ['Romsdalshorn'], 0], 'two letters search only your own things');

  r = await s.search('Åndal', { near, local });
  const u = new URL(calls.at(-1));
  eq([u.origin + u.pathname, u.searchParams.get('q'), u.searchParams.get('lat'), u.searchParams.get('lon')],
    [P.PHOTON_URL, 'Åndal', '62.560', '7.950'], 'three letters ask Photon, leaning towards where the map looks');
  eq(r.results.map(x => x.name), ['Åndalsnes', 'Romsdalshorn'], 'and its places come back');

  r = await s.search('Roms', { near, local });
  eq(r.results.map(x => `${x.name}:${x.source}`), ['Romsdalshorn:peak', 'Åndalsnes:photon'],
    'your summit comes first, and the same summit from Photon is not listed twice');

  const n = calls.length;
  await s.search('Roms', { near, local });
  eq(calls.length, n, 'asking again is answered from memory');

  mode = 'down';
  r = await s.search('Molde', { near });
  ok(r.results.length === 0 && r.error instanceof TypeError, 'while typing, a failed search just says so');
  ok(!calls.some(c => c.startsWith(P.NOMINATIM_URL)), '…without bothering Nominatim');
  ok(/connection/.test(P.searchTrouble(r.error)), `in words: “${P.searchTrouble(r.error)}”`);
  r = await s.search('Molde', { near, submit: true });
  eq([r.source, r.results[0]?.name], ['nominatim', 'Åndalsnes'], 'on Enter, Nominatim stands in for Photon');

  mode = 'slow';
  const first = s.search('Trollstigen', { near });
  const second = s.search('Trollveggen', { near });
  await assert.rejects(first, (e) => e.name === 'AbortError', 'a newer search cancels the older one');
  pass++; console.log('  ✓ a newer search cancels the older one still in flight');
  mode = 'ok';
  second.catch(() => {});
  s.ctrl.abort();
  ok(/took too long/.test(P.searchTrouble(Object.assign(new Error('t'), { name: 'TimeoutError' }))), 'a slow answer is explained');
}

console.log(`\nPLACES: ${pass} checks passed`);
