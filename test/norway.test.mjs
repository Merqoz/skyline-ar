// Norway's border, and Kartverket's names joined with OpenStreetMap's beyond
// it: which side of the border a point is, how far from it, when a view
// reaches over it, and which of OpenStreetMap's names are kept.
// Run from the project root:  node test/norway.test.mjs
import assert from 'node:assert';

const N = await import('../js/norway.js');
const K = await import('../js/kartverket.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);

const PLACES = {
  Åndalsnes: [62.567, 7.687], Oslo: [59.913, 10.752], Narvik: [68.438, 17.427], Kirkenes: [69.727, 30.045],
  Halden: [59.123, 11.387], Hvaler: [59.07, 10.97], Kautokeino: [69.012, 23.04], 'the North Sea off Stad': [62.2, 4.5],
  Stockholm: [59.329, 18.069], Kiruna: [67.856, 20.225], Murmansk: [68.97, 33.075], Strömstad: [58.938, 11.171],
  Skagen: [57.72, 10.59], Enontekiö: [68.385, 23.64], Longyearbyen: [78.223, 15.647],
};

console.log('which side of the border');
{
  const inside = ['Åndalsnes', 'Oslo', 'Narvik', 'Kirkenes', 'Halden', 'Hvaler', 'Kautokeino', 'the North Sea off Stad'];
  const outside = ['Stockholm', 'Kiruna', 'Murmansk', 'Strömstad', 'Skagen', 'Enontekiö', 'Longyearbyen'];
  eq(inside.filter(n => !N.inNorway(...PLACES[n])), [], `in Norway: ${inside.join(', ')}`);
  eq(outside.filter(n => N.inNorway(...PLACES[n])), [], `not: ${outside.join(', ')} (Svalbard's names are not Kartverket's)`);
  ok(N.NORWAY_BORDER.length > 200 && N.NORWAY_BORDER.every(([lon, lat]) => lon > 4 && lon < 32 && lat > 58 && lat < 71),
    `the line: ${N.NORWAY_BORDER.length} points from the Skagerrak to the Barents Sea`);
}

console.log('how far from it');
{
  const km = (n) => N.borderDistance(...PLACES[n]) / 1000;
  ok(Math.abs(km('Åndalsnes') - 226) < 10, `Åndalsnes: ${km('Åndalsnes').toFixed(0)} km from the border`);
  ok(Math.abs(km('Narvik') - 29) < 5, `Narvik: ${km('Narvik').toFixed(0)} km`);
  ok(km('Halden') < 6, `Halden: ${km('Halden').toFixed(1)} km`);
  ok(km('Kirkenes') < 15, `Kirkenes: ${km('Kirkenes').toFixed(0)} km`);
}

console.log('when a view reaches over it');
{
  const view = (n, radius = 60000) => ({ lat: PLACES[n][0], lon: PLACES[n][1], radius });
  ok(!N.reachesAbroad(view('Åndalsnes')), 'Romsdalen with 60 km: all in Norway, so all Kartverket’s');
  ok(N.reachesAbroad(view('Narvik')), 'Narvik with 60 km: over into Sweden');
  ok(!N.reachesAbroad(view('Narvik', 20000)), '…but not with 20 km');
  ok(N.reachesAbroad(view('Stockholm', 1000)), 'a view outside Norway is abroad whatever its reach');
}

console.log('Kartverket’s names with OpenStreetMap’s beyond the border');
{
  const w = { lat: 68.43, lon: 17.6, radius: 60000, unnamed: false, places: true };
  const kv = {
    peaks: [{ id: 'kv1', name: 'Rombakstøtta', lat: 68.42, lon: 17.65, source: 'kartverket' }],
    places: [{ id: 'kv2', kind: 'town', name: 'Narvik', lat: 68.438, lon: 17.427, source: 'kartverket' }],
    withPlaces: true, source: 'Kartverket', at: 1000,
  };
  const osm = {
    peaks: [
      { id: 11, name: 'Rombakstøtta', lat: 68.4201, lon: 17.6502 },        // in Norway: Kartverket's
      { id: 12, name: 'Kebnekaise', lat: 67.9, lon: 18.53 },               // in Sweden
      { id: 13, name: 'Grensefjellet', lat: 68.4264, lon: 18.1263 },       // at the border (Riksgränsen)
      { id: 14, name: null, lat: 68.4, lon: 17.7 },                        // unnamed, in Norway
    ],
    places: [
      { id: 'n21', kind: 'village', name: 'Bjørnfjell', lat: 68.44, lon: 18.07 },   // in Norway, 3 km in
      { id: 'n22', kind: 'village', name: 'Abisko', lat: 68.35, lon: 18.83 },       // in Sweden
    ],
    withPlaces: true, source: 'overpass-api.de', unnamed: false, at: 500,
  };
  const j = K.withAbroad(w, kv, osm, { abroad: true });
  eq(j.peaks.map(p => p.id), ['kv1', 12, 13, 14], 'Kartverket’s summits; OpenStreetMap’s beyond the border, at it, and unnamed ones');
  eq(j.places.map(p => p.id), ['kv2', 'n22'], 'places likewise: the Norwegian village is Kartverket’s to name');
  eq([j.source, j.placeSource, j.placeAbroadFrom, j.osmFrom, j.osmFor, j.abroad], ['Kartverket', 'Kartverket', 'overpass-api.de', 'overpass-api.de', 'abroad', true],
    'credited: Kartverket, and OpenStreetMap beyond the border');
  eq([j.lat, j.lon, j.radius, j.at, j.partial, j.withPlaces], [68.43, 17.6, 60000, 500, null, true], 'for the circle asked about, as old as its older part');

  const home = K.withAbroad({ ...w, unnamed: true }, kv, { ...osm, unnamed: true }, { abroad: false });
  eq(home.peaks.map(p => p.id), ['kv1', 14], 'all in Norway: only the unnamed tops are OpenStreetMap’s');
  eq([home.places.length, home.osmFor, home.unnamed, home.placeAbroadFrom], [1, 'unnamed', true, null], 'no places of its, and credited for the tops');

  const lone = K.withAbroad(w, kv, null, { abroad: true, partial: 'abroad' });
  eq([lone.peaks.length, lone.osmFrom, lone.partial, lone.unnamed], [1, null, 'abroad', false], 'OpenStreetMap missing: Kartverket’s alone, and what is missing said');
  eq(K.BORDER_MARGIN_M, 1500, 'the margin kept on Norway’s side');
}

console.log(`\nNORWAY: ${pass} checks passed`);
