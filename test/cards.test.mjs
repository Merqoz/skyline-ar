// Information-card tests: the words, the line of sight, and the light.
//
// The cards make claims a walker will act on — "hidden behind a 1 210 m rise
// 5 km out", "246° on a compass", "the summit keeps the sun 37 minutes after
// it leaves you" — so each kind of claim is checked against a situation built
// to have a known answer.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const geo = await import('../js/geo.js');
const D = await import('../js/details.js');
const P = await import('../js/profile.js');
const { apparentAngle } = await import('../js/horizon.js');
const { sunlitIntervals, terrainSunEvents } = await import('../js/sun.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${typeof a === 'number' ? a.toFixed(3) : a}, want ${b}±${tol})`);
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);
const TS = '\u2009';   // thin space, the digit grouping used on cards

console.log('details.js — words');
{
  eq(D.compassWords(250), 'west-south-west', '250° reads as west-south-west');
  eq(D.compassWords(45), 'north-east', '45° reads as north-east');
  eq(D.compassWords(0), 'north', 'due north is one word');
  eq(D.compassWords(22.5), 'north-north-east', '22.5° is north-north-east');
  eq(D.fmtKm(853), '850 m', 'under a kilometre rounds to 10 m');
  eq(D.fmtKm(2412), '2.4 km', 'a walk is given to 100 m');
  eq(D.fmtKm(21290), '21.3 km', 'and so is a view');
  eq(D.fmtKm(112400), '112 km', 'past 100 km, whole kilometres');
  eq(D.fmtHeight(1430), `1${TS}430 m`, 'heights group thousands with a thin space');
  eq(D.relativeHeight(1430, 10), `1${TS}420 m above you`, 'height relative to your eye');
  eq(D.relativeHeight(300, 812), '512 m below you', 'and below it');
  eq(D.relativeHeight(815, 812), 'Level with you', 'within 10 m is level');
  eq(D.fmtDuration(37), '37 min', 'short durations in minutes');
  eq(D.fmtDuration(72), '1 h 12 min', 'longer ones in hours and minutes');
  eq(D.fmtDuration(120), '2 h', 'whole hours without a dangling 0 min');
  eq(D.fmtCoords(62.52, -7.56), '62.52000° N, 7.56000° W', 'coordinates carry their hemisphere');
}

console.log('details.js — subjects and sentences');
{
  const peak = D.peakSubject({ id: 42, name: 'Vesletind', lat: 62.52, lon: 7.56, ele: 1430, eleGeom: 1436,
    eleSource: 'map', dist: 21290, az: 250, angle: 3.6, onSkyline: true, visible: true,
    tags: { prominence: 905, 'name:en': 'Little Peak', alt_name: 'Vesle Tind;Little Peak' } });
  eq(peak.key, 'p42', 'peaks are keyed by their OSM id');
  eq(peak.sightElev, 1436, 'the sight line aims at the higher of map and terrain heights');
  ok(peak.eleFromMap, 'a mapped height is flagged as such');
  eq(D.situation(peak), 'On your skyline, 21.3 km to the west-south-west.', 'skyline sentence');
  eq(D.peekLine(peak), '21.3 km away, on the skyline', 'peek line');
  eq(D.peekFigures(peak), `${D.fmtHeight(1430)} · 21.3 km`, 'the tag beside the crosshair: height and distance');
  eq(D.peekFigures({ ...peak, ele: 980 }, { approx: true }), '≈980 m · 21.3 km', 'a height from the terrain model wears ≈');
  eq(D.peekFigures({ ...peak, dist: 30 }), `${D.fmtHeight(1430)} · right here`, 'and standing on it');
  eq(D.situation({ ...peak, status: 'front' }), 'In front of the skyline, 21.3 km to the west-south-west.', 'foreground sentence');
  eq(D.situation({ ...peak, dist: 30 }), 'Right where you are standing.', 'standing on it');
  eq(D.otherNames(peak).join(' / '), 'Little Peak / Vesle Tind', 'other names: English first, no repeats');

  const unmapped = D.peakSubject({ id: 7, name: null, lat: 1, lon: 1, ele: 980, eleGeom: 980, eleSource: 'dem',
    dist: 5000, az: 10, angle: 1, onSkyline: false, visible: true });
  eq(unmapped.title, 'Unnamed summit', 'a summit without a name says so');
  ok(!unmapped.eleFromMap, 'and a terrain-model height is not passed off as surveyed');

  const poi = D.poiSubject({ id: 'poi_a', title: 'Bivouac ledge', kind: 'camp', note: 'Flat.', lat: 62.55, lon: 7.97,
    elev: 383, dist: 2040, az: 133, angle: 0.4, visible: false });
  eq(D.situation(poi), 'Out of sight from here, 2.0 km to the south-east.', 'a hidden point says so');
  eq(D.peekLine(poi), 'Camp, 2.0 km away, out of sight', 'and its peek names its kind');
  eq(D.peekFigures(poi), 'Camp · 2.0 km', 'the tag names its kind, not a height');

  const horizon = { lat: 62.566, lon: 7.95 };
  const center = { az: 250.4, dist: 21000, elev: 1400, angle: 3.5 };
  const atRidge = geo.destPoint(horizon.lat, horizon.lon, 21000, 250.4);
  const nearby = { name: 'Vesletind', lat: atRidge.lat + 0.004, lon: atRidge.lon };   // ~450 m north
  const ridge = D.ridgeSubject(center, horizon, [nearby, { name: null, lat: atRidge.lat, lon: atRidge.lon }]);
  eq(ridge.near?.name, 'Vesletind', 'an unnamed ridge borrows the nearest named summit');
  ok(D.situation(ridge).endsWith('near Vesletind.'), `ridge sentence: “${D.situation(ridge)}”`);
  near(geo.haversine(ridge.lat, ridge.lon, atRidge.lat, atRidge.lon), 0, 1, 'and sits where the skyline is');
  const lonely = D.ridgeSubject(center, horizon, [{ name: 'Far', lat: atRidge.lat + 0.1, lon: atRidge.lon }]);
  ok(lonely.near === null, 'but not from a summit kilometres away');
  const sea = D.ridgeSubject({ az: 270, dist: 5411, elev: 0, angle: -0.04 }, horizon, [nearby]);
  eq(sea.title, 'Sea horizon', 'a skyline at sea level is the sea horizon');
  eq(D.situation(sea), 'The edge of the sea, 5.4 km to the west.', 'and is described as such');
  eq(D.peekLine(sea), '5.4 km away, where the sea meets the sky', 'in the peek too');
  eq(D.peekFigures(sea), '5.4 km', 'the sea horizon’s tag: no "0 m", just how far');
  eq(D.peekFigures(ridge, { approx: true }).startsWith('≈'), true, 'a ridge’s height is the terrain model’s');
}

console.log('details.js — compass and facts');
{
  near(D.magneticBearing(250, 4.2), 245.8, 1e-9, 'magnetic = true − easterly declination');
  near(D.magneticBearing(2, 4.2), 357.8, 1e-9, 'and it wraps through north');
  const s = { kind: 'peak', dist: 21290, az: 250, angle: -1.24, tags: { prominence: 905 } };
  const f = D.facts(s, { decl: 4.2 });
  eq(f.map(x => x.id).join(','), 'dist,bearing,compass,angle', 'facts in reading order');
  eq(D.prominenceLine(s), `905 m prominence`, 'prominence, where mapped, joins the height');
  eq(D.prominenceLine({ tags: {} }), '', 'and is left out where it is not');
  eq(f[1].value, '250°', 'bearing in three digits');
  eq(f[2].value, '246°', 'compass bearing, rounded');
  eq(f[3].label, 'Look down', 'a negative angle says look down');
  eq(f[3].value, '1.2°', 'without a sign to decode');
  eq(D.facts(s, { decl: null }).some(x => x.id === 'compass'), false, 'no compass figure without a magnetic model');
  eq(D.facts({ ...s, az: 5 }, {})[1].value, '005°', 'bearings keep their leading zeros');
}

console.log('details.js — links and sharing');
{
  eq(D.wikipediaUrl('no:Romsdalshorn'), 'https://no.wikipedia.org/wiki/Romsdalshorn', 'lang:title becomes a link');
  eq(D.wikipediaUrl('en:Store Vengetind'), 'https://en.wikipedia.org/wiki/Store_Vengetind', 'spaces become underscores');
  eq(D.wikipediaUrl('no:Store Skagastølstind'), 'https://no.wikipedia.org/wiki/Store_Skagast%C3%B8lstind', 'and letters like ø are escaped');
  eq(D.wikipediaUrl('de:Zugspitze (Berg)'), 'https://de.wikipedia.org/wiki/Zugspitze_(Berg)', 'brackets stay readable, as Wikipedia writes them');
  eq(D.wikipediaUrl('https://en.wikipedia.org/wiki/Trollveggen'), 'https://en.wikipedia.org/wiki/Trollveggen', 'a pasted Wikipedia URL is accepted');
  eq(D.wikipediaUrl('https://example.com/wiki/Trollveggen'), null, 'but not a URL to anywhere else');
  eq(D.wikipediaUrl('Trollveggen'), null, 'and a bare title has no language to link to');
  eq(D.osmUrl({ kind: 'peak', id: 123 }), 'https://www.openstreetmap.org/node/123', 'summits link to their OSM node');
  ok(D.osmUrl({ kind: 'poi', lat: 62.5, lon: 7.9 }).includes('mlat=62.50000&mlon=7.90000'), 'points link to a marker');
  ok(D.osmUrl({ kind: 'peak', id: 'kv801806', lat: 62.49131, lon: 7.78588 }).includes('mlat=62.49131&mlon=7.78588'),
    'a summit from Kartverket has no OSM node: the map at its spot');
  const kvPeak = D.peakSubject({ id: 'kv801806', name: 'Romsdalshornet', lat: 62.49131, lon: 7.78588, ele: 1546, eleGeom: 1546, eleSource: 'dem',
    dist: 12000, az: 120, angle: 6, onSkyline: true, visible: true, source: 'kartverket', tags: { ssrType: 'fjell' } });
  eq(D.peakSource(kvPeak), 'Name from Kartverket’s place-name register, which lists it as a mountain (© Kartverket, CC BY 4.0). The register gives no height: it is read from the terrain model at the highest point by the name.',
    'a Kartverket name says where it came from, and where its height did');
  ok(D.peakSource({ kind: 'peak', eleFromMap: true }).startsWith('Name and height from OpenStreetMap'), 'an OpenStreetMap summit as before');
  eq(kvPeak.behind, null, 'a summit seen itself is not marked as behind anything');

  const link = D.shareLink('https://example.org/skyline/', { lat: 62.566, lon: 7.95 }, { az: 250.4 });
  const u = new URL(link);
  eq(u.searchParams.get('look'), '250', 'a shared link faces the subject');
  eq(u.searchParams.get('virtual'), '1', 'and opens the 3D view');
  eq(u.searchParams.get('lat'), '62.56600', 'from where you stand');
  const text = D.shareText({ kind: 'peak', title: 'Vesletind', ele: 1430, dist: 21290, az: 250, lat: 62.52, lon: 7.56 });
  ok(text.startsWith('Vesletind (1 430 m), 21.3 km to the west-south-west of me.'), `share text: “${text.split('\n')[0]}”`);
  ok(text.endsWith('62.52000, 7.56000'), 'ends with coordinates a map app can read');
}

console.log('details.js — towns, islands and fjords');
{
  const town = D.placeSubject({ id: 'n1', kind: 'town', name: 'Åndalsnes', lat: 62.567, lon: 7.687, ele: 12, sightElev: 32,
    dist: 12400, az: 315, angle: -1.2, visible: true, population: 2300, osmType: 'node', osmId: 1, tags: { 'name:en': 'Andalsnes' } });
  eq(town.kind, 'place', 'a town is a place subject');
  eq(town.key, 'ln1', 'with a key of its own');
  eq(D.situation(town), `A town of 2${TS}300 people, 12.4 km to the north-west.`, 'a town says how many live there');
  eq(D.peekLine(town), 'Town, 12.4 km away', 'the peek says what it is');
  eq(D.peekFigures(town), 'Town · 12.4 km', 'and so does its tag');
  eq(D.osmUrl(town), 'https://www.openstreetmap.org/node/1', 'it links to its own OSM element');
  ok(D.shareText(town).startsWith('Åndalsnes (town), 12.4 km to the north-west of me.'), 'and shares as a town');
  eq(D.otherNames(town)[0], 'Andalsnes', 'other names come along');

  const isle = D.placeSubject({ id: 'w2', kind: 'island', name: 'Sekken', lat: 62.7, lon: 7.1, ele: 40, dist: 3200, az: 200, angle: 0.4, osmType: 'way', osmId: 2 });
  eq(D.situation(isle), 'An island 3.2 km to the south-south-west.', 'an island');
  ok(isle.onWater && !isle.water, 'lettered with the water, but it is land');
  eq(D.osmUrl(isle), 'https://www.openstreetmap.org/way/2', 'an island mapped as an outline links to the way');

  const fjord = D.placeSubject({ id: 'r3', kind: 'fjord', name: 'Romsdalsfjorden', lat: 62.6, lon: 7.2, ele: 0, dist: 8000, az: 270, angle: -5, osmType: 'relation', osmId: 3 });
  eq(D.situation(fjord), 'A fjord 8.0 km to the west.', 'a fjord');
  ok(fjord.water && fjord.ele === 0, 'water, at sea level');
  const sound = D.placeSubject({ id: 'n4', kind: 'strait', name: 'Sundet', lat: 62.6, lon: 7.2, ele: 0, dist: 900, az: 90, angle: -1, visible: false });
  eq(D.situation(sound), 'A sound out of sight from here, 900 m to the east.', 'one out of sight says so');

  const lake = D.placeSubject({ id: 'kv10', kind: 'lake', name: 'Eikesdalsvatnet', lat: 62.52, lon: 8.15, ele: 22, dist: 21000, az: 80, angle: -2,
    source: 'kartverket', inland: true, tags: { ssrType: 'innsjø' } });
  eq(D.situation(lake), 'A lake 21.0 km to the east.', 'a lake from Kartverket’s register');
  ok(lake.water && lake.ele === 22, 'water, at its own height');
  eq(D.placeSource(lake), 'Name from Kartverket’s place-name register, which lists it as a lake (© Kartverket, CC BY 4.0), at the spot it gives.',
    'its card says where the name came from');
  eq(D.placeSource({ ...town, source: 'kartverket', tags: { ssrType: 'tettsted' } }),
    'Name from Kartverket’s place-name register, which lists it as an urban settlement (© Kartverket, CC BY 4.0), at the spot it gives; the height of the ground there from the terrain model.',
    'a town from it: the register’s word for it, and the height from the terrain');
  eq(D.placeSource(town), 'Name from OpenStreetMap; the height of the ground there from the terrain model.', 'one from OpenStreetMap as before');
  eq(D.placeSource({ ...fjord, source: 'geonames' }), 'Name from GeoNames (CC BY 4.0), at the spot it gives.', 'and from GeoNames');
  ok(D.osmUrl(lake).includes('mlat=62.52000'), 'with no OpenStreetMap element, the map at its spot');
}

console.log('details.js — aircraft and ships');
{
  const plane = D.trafficSubject({
    kind: 'aircraft', id: 'a:4ac9e1', hex: '4ac9e1', callsign: 'SAS4YR', reg: 'LN-RRA', desc: 'Boeing 737-800',
    category: 'A3', pos: { lat: 62.7, lon: 8.1, alt: 11080 }, dist: 26400, az: 45, angle: 22.1,
    hidden: false, speed: 230, track: 225, vrate: -6.2, ground: false, age: 4,
    source: 'airplanes.live', globe: 'https://globe.airplanes.live/',
  });
  eq(plane.key, 't:a:4ac9e1', 'traffic is keyed apart from summits and points');
  eq(plane.title, 'SAS4YR', 'an aircraft is called by its callsign');
  eq(D.situation(plane), 'In the air 26.4 km to the north-east, heading south-west.', 'and placed in a sentence');
  eq(D.peekLine(plane), 'Boeing 737-800, 26.4 km away', 'its peek says what it is');
  ok(/^[\d\u202f\u2009 ]+ m · 26\.4 km$/.test(D.peekFigures(plane)), `its tag: height and distance (${D.peekFigures(plane)})`);
  eq(D.peekFigures({ ...plane, kind: 'vessel' }, { ele: '12', unit: 'kn' }), '12 kn · 26.4 km', 'a ship’s: speed and distance');
  const f = D.facts(plane);
  eq(f.map(x => x.id).join(','), 'dist,bearing,angle,speed,track,climb', 'its figures: where, how fast, which way, climbing or not');
  eq(f.find(x => x.id === 'speed').value, '828 km/h', 'speed in km/h');
  eq(f.find(x => x.id === 'climb').label, 'Descending', 'a negative rate reads as descending');
  eq(f.find(x => x.id === 'climb').value, '6.2 m/s', 'without a minus sign to decode');
  eq(D.trafficDetail(plane), 'Boeing 737-800, LN-RRA', 'type and registration');
  eq(D.trafficLinks(plane)[0].href, 'https://globe.airplanes.live/?icao=4ac9e1', 'a link to follow it on the feed’s own map');
  ok(D.trafficSource(plane).includes('airplanes.live') && D.trafficSource(plane).includes('4 s old'), 'the card says where the position came from and how old it is');
  ok(D.trafficSource({ ...plane, trailFrom: 'OpenSky Network' }).endsWith('Its trail from before you opened the view: the OpenSky Network.'),
    'and where the start of its trail came from, when another service told');
  ok(D.shareText(plane).startsWith('SAS4YR (Boeing 737-800) at 11 080 m, 26.4 km to the north-east of me.'), `share text: “${D.shareText(plane).split('\n')[0]}”`);

  const hidden = D.trafficSubject({ ...plane, kind: 'aircraft', id: 'a:1', hex: '1', pos: plane, hidden: true, dist: 30000, az: 180, track: 90, speed: 50 });
  eq(D.situation({ ...hidden, lat: 0, lon: 0 }), 'Behind the terrain from here, 30.0 km to the south, heading east.', 'one behind a ridge says so');
  const parked = D.trafficSubject({ kind: 'aircraft', id: 'a:2', hex: '2', pos: { lat: 1, lon: 1, alt: 23 }, dist: 12000, az: 270, angle: -0.1, hidden: false, speed: 3, track: 90, ground: true, age: 2 });
  eq(D.situation(parked), 'On the ground, 12.0 km to the west.', 'and one on the ground');
  eq(parked.ele, 20, 'standing on its airfield');
  ok(!D.facts(parked).some(x => x.id === 'climb'), 'with no climb rate');

  const ship = D.trafficSubject({
    kind: 'vessel', id: 'v:257000001', mmsi: 257000001, name: 'MS Fjordlys', shipType: 60, navStatus: 0,
    destination: 'Molde', length: 110, pos: { lat: 62.567, lon: 7.8, alt: 6 }, dist: 7600, az: 268, angle: -0.03,
    hidden: false, speed: 6.2, track: 88, age: 40, source: 'BarentsWatch',
  });
  eq(ship.title, 'MS Fjordlys', 'a ship is called by its name');
  eq(D.situation(ship), 'Under way, 7.6 km to the west, heading east.', 'under way, in a sentence');
  eq(D.peekLine(ship), 'Passenger ship, 7.6 km away', 'its peek says what kind of ship');
  eq(D.facts(ship).map(x => x.id).join(','), 'dist,bearing,speed,track,len', 'its figures');
  eq(D.facts(ship).find(x => x.id === 'speed').value, '12 kn', 'speed in knots');
  eq(D.trafficDetail(ship), 'Passenger ship, 110 m long, bound for Molde', 'kind, size and destination');
  eq(D.trafficLinks(ship)[0].href, 'https://www.myshiptracking.com/vessels/mmsi-257000001', 'a link to the ship’s own page by MMSI (MarineTraffic’s land on its front map)');
  eq(D.trafficLinks(ship)[0].label, 'MyShipTracking', 'named for where it goes');
  {
    const isle = { id: 'kv1', kind: 'island', name: 'Dønna', lat: 66.1, lon: 12.5, dist: 14000, az: 20, angle: 0.4, source: 'kartverket', tags: { ssrType: 'øy i sjø' } };
    const s = D.islandSubject(isle, { lat: 66.05, lon: 12.4, dist: 9800, az: 24.5, angle: 0.31, elev: 140 });
    ok(s.title === 'Dønna' && s.key === 'lkv1' && s.byLand, 'an island aimed at by its land is the island, under its own key');
    ok(s.dist === 9800 && s.az === 24.5 && s.ele === 140, 'at the ground aimed at, not where its name stands');
    ok(/The ground you aimed at is the island’s/.test(D.placeSource(s)) && /Kartverket’s place-name register/.test(D.placeSource(s)),
      'its card says how it knows, and where the name is from');
  }
  {
    const now = new Date(2026, 11, 14, 18, 50).getTime();
    eq(D.sinceWords(new Date(2026, 11, 14, 6, 5).getTime(), now), '06:05', 'a whole path that began today: its time');
    eq(D.sinceWords(new Date(2026, 11, 13, 18, 42).getTime(), now), '18:42 yesterday', 'yesterday says so');
    eq(D.sinceWords(new Date(2026, 11, 10, 9, 0).getTime(), now), 'Thu 09:00', 'before that, the day');
    near(D.pathLength([{ lat: 63, lon: 10 }, { lat: 63.1, lon: 10 }, { lat: 63.2, lon: 10 }]), 22239, 30, 'a path’s length, along it');
  }
  eq(D.trafficLinks({ ...ship, mmsi: 25 }).length, 0, 'no link for an MMSI that is not nine digits');
  ok(/open AIS data via BarentsWatch, 40 s old/.test(D.trafficSource(ship)), 'sourced to the Coastal Administration’s open data');
  ok(/leisure craft under 45 m are not included/.test(D.trafficSource(ship)), 'and honest about what that data leaves out');
  const anchored = { ...ship, speed: 0, navStatus: 1, track: null };
  eq(D.situation(anchored), 'At anchor, 7.6 km to the west.', 'a ship at anchor says so');
  eq(D.situation({ ...ship, status: 'hidden' }), 'Out of sight behind land, 7.6 km to the west, heading east.', 'and one behind a headland');
  eq(D.facts({ ...ship, speed: 2.3 }).find(x => x.id === 'speed').value, '4.5 kn', 'slow speeds keep a decimal');
}

console.log('profile.js — the line of sight');
{
  // Flat ground at 100 m, a 1 000 m summit at 10 km, and optionally a ridge
  // at 5 km standing in the way.
  const mk = (ridgeTop, { visible } = {}) => {
    const n = 201, end = 10800;
    const d = new Float32Array(n), h = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      d[i] = end * i / (n - 1);
      const x = d[i];
      let z = 100;
      if (Math.abs(x - 10000) < 1500) z = Math.max(z, 1000 - Math.abs(x - 10000) * 0.6);
      if (ridgeTop && Math.abs(x - 5000) < 460) z = Math.max(z, ridgeTop - Math.max(0, Math.abs(x - 5000) - 60) * 1.2);
      h[i] = z;
    }
    return P.analyseProfile({ d, h, n, end, obsElev: 102, obsGround: 100,
      target: { dist: 10000, az: 0, elev: 1000, visible } });
  };

  const clear = mk(0);
  ok(!clear.blocked && !clear.blocker, 'nothing in the way: the summit is in sight');
  eq(D.sightCaption(clear, { dist: 10000 }), 'Nothing in the way', 'and the caption says so');
  ok(!clear.graze, 'the summit’s own shoulder is not “a rise in the way”');
  near(P.sightHeight(102, clear.aim, 10000), 1000, 0.01, 'the bowed sight line lands exactly on the summit');
  ok(clear.visible[200 - 4] === 0, 'the far side of the summit is dead ground');
  ok(clear.visible[176] === 1, 'its near face is in view');
  ok(clear.visible[150] === 0, 'while flat ground 8 km out has dropped behind the curve of the Earth');

  const blocked = mk(900);
  ok(blocked.blocked, 'a 900 m ridge at 5 km cuts the sight line');
  near(blocked.blocker.d, 5000, 70, 'and the cut is found at the ridge');
  ok(blocked.blocker.clearance < 0, 'where the ground stands above the sight line');
  const cap = D.sightCaption(blocked, { dist: 10000 });
  ok(cap === 'Hidden behind a 900 m rise 5.0 km out', `caption: “${cap}”`);
  const behind = blocked.visible.slice(Math.round(200 * 5600 / 10800), Math.round(200 * 7000 / 10800));
  ok(behind.every(v => v === 0), 'the ground just behind the ridge is dead ground');

  // A ridge that comes within a hair of the line: clear, but "just".
  const aimAt5k = P.sightHeight(102, apparentAngle(1000, 102, 10000), 5000);
  const grazing = mk(aimAt5k - 4);
  ok(!grazing.blocked && grazing.graze, 'a ridge 4 m under the line is a graze, not a block');
  ok(D.sightCaption(grazing, { dist: 10000 }).startsWith('Just clears a rise'), 'and the caption says it just clears');

  // Sampled from a terrain model, the cut is re-examined finely, so the
  // caption names the ridge's real top rather than a sample on its flank.
  {
    const O = { lat: 63.0, lon: 10.0 };
    const store = {
      trySample: (la, lo) => {
        const x = geo.haversine(O.lat, O.lon, la, lo);
        let z = 100;
        if (Math.abs(x - 10000) < 1500) z = Math.max(z, 1000 - Math.abs(x - 10000) * 0.6);
        if (Math.abs(x - 5000) < 400) z = Math.max(z, 900 - Math.abs(x - 5000) * 1.2);
        return z;
      },
      ensure: async () => {},
    };
    const prof = await P.sampleProfile(store, { lat: O.lat, lon: O.lon, obsElev: 102, obsGround: 100 },
      { dist: 10000, az: 0, elev: 1000 });
    ok(prof.blocked, 'sampled from a terrain model, the ridge still blocks');
    near(prof.blocker.h, 900, 8, 'and the refined cut finds the ridge’s real top');
    near(prof.blocker.d, 5000, 20, 'at the ridge’s real distance');
  }

  // When the rest of the app has already ruled, the card agrees with it.
  ok(!mk(aimAt5k + 3, { visible: true }).blocked, 'a label shown as visible is never drawn as blocked');
  ok(mk(0, { visible: false }).blocked, 'and a point the app hides is never drawn as clear');
}

console.log('profile.js — layout and drawing');
{
  eq(P.niceStep(2300), 2000, '1-2-5 ticks: 2300 → 2000');
  eq(P.niceStep(4100), 5000, '4100 → 5000');
  eq(P.niceStep(0.13), 0.1, '0.13 → 0.1');

  // A real sampled profile from a terrain model: a cone mountain due north.
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const elevAt = (lat, lon) => {
    const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
    if (geo.haversine(lat, lon, OBS.lat, OBS.lon) < 3000) return -40;       // a fjord to stand by
    return r < 3000 ? 1000 * (1 - r / 3000) : 50;
  };
  const store = { trySample: (la, lo) => elevAt(la, lo), ensure: async () => {} };
  const horizon = { lat: OBS.lat, lon: OBS.lon, obsElev: 2, obsGround: 0 };
  const prof = await P.sampleProfile(store, horizon, { dist: 10000, az: 0, elev: 1000 });
  eq(prof.n, P.PROFILE_SAMPLES, `sampled at ${P.PROFILE_SAMPLES} points`);
  ok(prof.end > 10000 && prof.end < 11500, `and a little past the target (${Math.round(prof.end)} m) to show its far side`);
  ok(prof.h.every(v => v >= 0), 'sea-floor depths never reach the chart: water is at sea level');
  ok(prof.water(5) && !prof.water(150), 'the fjord is recognised as water');
  ok(!prof.blocked, 'the cone is in plain sight across the water');

  const L = P.layoutProfile(prof, 340, 150, { padL: 4, padR: 6, padT: 6, padB: 18 });
  ok(L.ex >= 1, `heights are stretched, never squashed (×${L.ex.toFixed(1)})`);
  near(L.X(0), 4, 1e-9, 'distance starts at the left edge');
  near(L.X(prof.end), 334, 1e-9, 'and ends at the right');
  ok(L.Y(1000) > L.y0 && L.Y(0) < L.y1, 'summit and sea both fit inside the plot');
  ok(L.xTicks.length >= 3 && L.xTicks.length <= 7, `${L.xTicks.length} distance ticks`);
  ok(L.yTicks.every((t, i, a) => i === 0 || t > a[i - 1]), 'height ticks ascend');
  eq(P.sampleAt(prof, L, 4), 0, 'scrubbing the left edge reads the first sample');
  eq(P.sampleAt(prof, L, 9999), prof.n - 1, 'and past the right edge clamps to the last');

  // Draw into a recording context: every coordinate must be a real number.
  let calls = 0, bad = 0;
  const num = (...a) => { calls++; for (const v of a) if (typeof v === 'number' && !Number.isFinite(v)) bad++; };
  const ctx = new Proxy({}, {
    get(t, k) {
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k === 'createLinearGradient') return (...a) => { num(...a); return { addColorStop() {} }; };
      if (k in t) return t[k];
      return (...a) => num(...a);
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  globalThis.Path2D = class { moveTo(...a) { num(...a); } lineTo(...a) { num(...a); } closePath() {} };
  for (const scrub of [-1, 0, 80, prof.n - 1]) {
    P.drawProfile(ctx, prof, L, { kind: 'peak', maxDist: 50000, scrub, targetLabel: '1 000 m' });
  }
  P.drawProfile(ctx, mkBlockedFrom(prof), L, { kind: 'poi', maxDist: 50000 });
  ok(calls > 400 && bad === 0, `drawn with ${calls} canvas calls, none with a non-finite coordinate`);

  function mkBlockedFrom(p) {
    return P.analyseProfile({ ...p, target: { ...p.target, visible: false } });
  }
}

console.log('sun.js + details.js — light on the subject');
{
  const n = 360, azStep = 1;
  const mk = (fn) => {
    const skyline = new Float32Array(n);
    for (let i = 0; i < n; i++) skyline[i] = fn(i * azStep);
    return { n, azStep, skyline, skyDist: new Float32Array(n).fill(5000), skyElev: new Float32Array(n), maxDist: 50000 };
  };
  const LAT = 62.5675, LON = 7.687, DAY = new Date('2026-09-15T12:00:00Z');
  const flat = mk(() => 0);
  const ivs = sunlitIntervals(DAY, LAT, LON, flat);
  eq(ivs.length, 1, 'a flat horizon gives one sunlit stretch');
  const ev = terrainSunEvents(DAY, LAT, LON, flat);
  near(Math.abs(ivs[0].from - ev.rise) / 1000, 0, 2, 'starting at the terrain sunrise');
  near(Math.abs(ivs[0].to - ev.set) / 1000, 0, 2, 'and ending at the terrain sunset');
  ok(ivs[0].fromMin > 0 && ivs[0].toMin < 1440 && ivs[0].toMin > ivs[0].fromMin, 'placed on the local clock');

  // A peak due south at noon: the sun goes behind it and comes back.
  const spike = mk((az) => (Math.abs(az - 180) < 8 ? 40 : 0));
  const split = sunlitIntervals(DAY, LAT, LON, spike);
  eq(split.length, 2, 'a peak in front of the noon sun splits the day in two');
  ok(split[0].to < split[1].from, 'with the shadow in between');

  const polar = sunlitIntervals(new Date('2026-06-21T12:00:00Z'), 78.22, 15.65, flat);
  ok(polar.length === 1 && polar[0].fromMin === 0 && polar[0].toMin === 1440, 'midnight sun: lit around the clock');

  // The sea horizon floor: from 1 430 m up, the sea's edge lies 1.13° down.
  near(D.seaHorizonDip(1430), -1.13, 0.02, 'sea horizon dip from 1 430 m');
  eq(D.seaHorizonDip(0), 0, 'and none at sea level');

  // lightAt() on a world of flat sea, standing on a 1 430 m pillar: the
  // summit must see the sun set later than someone at sea level.
  const sea = { trySample: () => 0, ensure: async () => {}, prefetch: async () => 0 };
  const top = await D.lightAt(sea, { lat: LAT, lon: LON, elev: 1430 }, DAY, { maxDist: 20000 });
  const low = await D.lightAt(sea, { lat: LAT, lon: LON, elev: 0 }, DAY, { maxDist: 20000 });
  ok(top.horizon.n === 360, 'the subject’s horizon is worked out at one ray per degree');
  near(top.horizon.skyline[90], -1.13, 0.03, 'and never drops below the sea’s own horizon');
  const later = (top.events.set - low.events.set) / 60000;
  ok(later > 4 && later < 20, `the summit keeps the sun ${later.toFixed(1)} min longer than sea level`);

  const sum = D.lightSummary({ kind: 'peak' }, top, low, null, null);
  eq(sum.title, 'Sun on the summit', 'the light block is titled for summits');
  ok(/^First sun \d\d:\d\d, last sun \d\d:\d\d\.$/.test(sum.lines[0]), `first line: “${sum.lines[0]}”`);
  ok(/^The summit keeps the sun \d+ min after it leaves you\.$/.test(sum.lines[1]), `and the comparison: “${sum.lines[1]}”`);

  const shade = D.lightSummary({ kind: 'poi' }, low, { events: { alwaysDown: true } }, null, null);
  ok(shade.lines.some(l => l.startsWith('You get no direct sun today')), 'a valley in shade all day is told what it is missing');

  const noon = new Date(DAY); noon.setHours(12, 0, 0, 0);
  const lit = D.lightSummary({ kind: 'peak' }, top, low, noon, { lat: LAT, lon: LON });
  ok(lit.lit === true && lit.lines.at(-1).startsWith('In sunshine at 12:00'), 'and at noon it is in the sun');
}

console.log(`\nCARDS: ${pass} checks passed`);
