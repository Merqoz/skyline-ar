// SkylineAR island tests — islands found as land in the view's own terrain,
// on a synthetic coast: the mainland behind you, a big island whose name
// point hides behind a taller island in front of it, a skerry, two islands
// joined by a low neck, one running out of reach, a name in a lake and one
// at sea. Which are main, what of each is in sight, what the crosshair on
// their slopes says, and the names that follow from it.
// Run from the project root:  node test/islands.test.mjs
import assert from 'node:assert';

const geo = await import('../js/geo.js');
const { computeHorizon, pickPoint, apparentAngle, horizonAngleAt, isPeakVisible } = await import('../js/horizon.js');
const I = await import('../js/islands.js');
const { annotatePlaces } = await import('../js/placenames.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${typeof a === 'number' ? a.toFixed(3) : a}, want ${b}±${tol})`);

// Metres east (x) and north (y) of where you stand, on the Helgeland coast.
const OBS = { lat: 65.9, lon: 12.15 };
const KX = 111320 * Math.cos(OBS.lat * geo.DEG), KY = 110540;
const at = (x, y) => ({ lat: OBS.lat + y / KY, lon: OBS.lon + x / KX });
const cone = (x, y, cx, cy, r, top) => {
  const d = Math.hypot(x - cx, y - cy);
  return d < r ? 2 + (top - 2) * (1 - d / r) : -Infinity;
};
function height(lat, lon) {
  const x = (lon - OBS.lon) * KX, y = (lat - OBS.lat) * KY;
  let h = -20;                                                   // the sea
  if (y < 200) h = 10 + (200 - y) * 0.05;                        // the mainland, rising inland
  h = Math.max(h,
    cone(x, y, 0, 12000, 2500, 300),                             // Storøya: big, 300 m
    cone(x, y, 0, 7000, 1000, 502),                              // Framøya: in front of it, 502 m
    cone(x, y, 4000, 3000, 250, 8),                              // Skjæret: a skerry
    cone(x, y, -8000, 15000, 1500, 120),                         // Nordøya …
    cone(x, y, -8000, 11500, 1500, 120),                         // … and Sørøya,
    cone(x, y, 8000, 22000, 4000, 200));                         // Langøya, running out of reach
  if (x > -8200 && x < -7800 && y > 12500 && y < 14000) h = Math.max(h, 3);   // the neck joining them
  return h;
}
const store = { trySample: (lat, lon) => height(lat, lon), sample: async (lat, lon) => height(lat, lon), ensure: async () => {} };
const h = await computeHorizon(store, OBS.lat, OBS.lon, 25000, { fast: true });

const place = (id, name, x, y, kind = 'island', extra = {}) => ({ id, kind, name, ...at(x, y), area: false, source: 'kartverket', tags: { ssrType: kind === 'islet' ? 'holme i sjø' : 'øy i sjø' }, ...extra });
const NAMES = [
  place('kv1', 'Storøya', 0, 12000),
  place('kv2', 'Framøya', 0, 7000),
  place('kv3', 'Skjæret', 4000, 3000, 'islet'),
  place('kv4', 'Nordøya', -8000, 15000),
  place('kv5', 'Sørøya', -8000, 11500),
  place('kv6', 'Langøya', 8000, 21000),
  place('kv7', 'Vassøya', -2000, -3000, 'island', { inland: true, tags: { ssrType: 'øy' } }),
  place('kv8', 'Havøya', 6000, 18000),
  place('kv9', 'Holmen', 0, 9600, 'islet'),                     // an islet's name on Storøya's shore
];
const inReach = NAMES.map(p => ({ ...p, dist: geo.haversine(OBS.lat, OBS.lon, p.lat, p.lon), az: geo.bearing(OBS.lat, OBS.lon, p.lat, p.lon) }));

console.log('islands.js — land masses in the view’s own terrain');
const land = I.landMasses(h);
{
  const massAt = (x, y) => {
    const p = at(x, y), az = geo.bearing(OBS.lat, OBS.lon, p.lat, p.lon), d = geo.haversine(OBS.lat, OBS.lon, p.lat, p.lon);
    const i = Math.round(geo.wrap360(az) / h.azStep) % h.n;
    let j = 0;
    while (j < h.nd - 1 && h.rayD[j + 1] <= d) j++;
    return land.masses[land.label[i * h.nd + j]] ?? null;
  };
  const home = massAt(0, -2000);
  ok(home?.home && home.open, 'the land you stand on runs out of reach: the mainland');
  const stor = massAt(0, 12000);
  ok(stor && !stor.open && !stor.home, 'Storøya is land of its own, wholly in reach');
  near(stor.area / 1e6, Math.PI * 2.5 ** 2, 2.5, 'about the area it has (km²)');
  near(massAt(4000, 3000).area / 1e6, Math.PI * 0.25 ** 2, 0.1, 'the skerry is small');
  ok(massAt(-8000, 15000) === massAt(-8000, 11500), 'two islands joined by a low neck are one mass');
  ok(massAt(8000, 22000)?.open && massAt(8000, 22000).edgeDeg < 30, `Langøya runs out of reach, along ${massAt(8000, 22000).edgeDeg.toFixed(1)}° of the edge`);
  ok(home.edgeDeg > 150, `the mainland along ${home.edgeDeg.toFixed(0)}°`);
  ok(I.landMasses(h) === land, 'worked out once per view');
}

console.log('islands.js — which island, what of it is in sight');
const isl = I.islandsOf(h, inReach);
{
  const stor = isl.info('kv1');
  ok(stor?.main, `Storøya is a main island (${(stor.area / 1e6).toFixed(1)} km²)`);
  const hidden = !(await isPeakVisible(store, OBS.lat, OBS.lon, h.obsElev, { ele: 308, dist: inReach[0].dist, az: inReach[0].az }));
  ok(hidden, 'its name point is out of sight behind Framøya');
  ok(stor.seen && stor.seen.rays >= 2, `but its land is seen on ${stor.seen?.rays} rays`);
  const off = Math.abs(((stor.seen.az + 180) % 360) - 180);
  ok(off > 7 && off < 13, `and its name can stand on a flank, clear of Framøya (${stor.seen.az.toFixed(1)}°)`);
  ok(stor.seen.angle > 0 && stor.seen.angle < 1.4, `on the land in sight (${stor.seen.angle.toFixed(2)}°)`);
  ok(isl.info('kv2')?.main, 'Framøya is main too (3 km²)');
  ok(isl.info('kv3') && !isl.info('kv3').main, 'the skerry is not');
  eq(isl.info('kv9'), null, 'an islet’s name on a big island’s shore does not name it');
  ok(isl.info('kv4')?.main && isl.info('kv5')?.main, 'two names on one mass: each a main island of its own');
  near((isl.info('kv4').area + isl.info('kv5').area) / 1e6, 2 * Math.PI * 1.5 ** 2, 3, 'sharing its land between them');
  ok(isl.info('kv6')?.main, 'an island running out of reach is named by the one island name on it');
  eq(isl.info('kv7'), null, 'an island in a lake is not looked for in the sea');
  eq(isl.info('kv8'), null, 'a name at sea with no land under it names nothing');
}

console.log('islands.js — the crosshair on an island’s slopes');
{
  const aim = (x, y, lift = 0) => {
    const p = at(x, y), d = geo.haversine(OBS.lat, OBS.lon, p.lat, p.lon), az = geo.bearing(OBS.lat, OBS.lon, p.lat, p.lon);
    return pickPoint(h, az, apparentAngle(height(p.lat, p.lon) + lift, h.obsElev, d));
  };
  const flank = aim(2200, 12000, 0);
  eq(isl.at(flank.az, flank.dist)?.place.name, 'Storøya', 'aimed at its flank: Storøya');
  const front = aim(0, 6600);
  eq(isl.at(front.az, front.dist)?.place.name, 'Framøya', 'aimed at the island in front: that one');
  // Just under each top's own outline in the view.
  const under = (x, y) => {
    const p = at(x, y), az = geo.bearing(OBS.lat, OBS.lon, p.lat, p.lon);
    return pickPoint(h, az, horizonAngleAt(h, az) - 0.04);
  };
  const north = under(-8000, 15000), south = under(-8000, 11500);
  eq([isl.at(north.az, north.dist)?.place.name, isl.at(south.az, south.dist)?.place.name], ['Nordøya', 'Sørøya'],
    'on one mass with two names, each lobe answers to its own');
  const main = aim(-3000, -1500);
  eq(isl.at(main.az, main.dist), null, 'the mainland is no island');
  eq(isl.at(30, 3000), null, 'nor is the sea');
}

console.log('placenames.js — main islands only, or every one');
{
  const raw = NAMES.map(p => ({ ...p }));
  const mains = await annotatePlaces(raw, store, h, { allIslands: false });
  const names = mains.map(p => p.name).sort();
  ok(names.includes('Storøya') && names.includes('Framøya') && names.includes('Nordøya') && names.includes('Sørøya'), `main islands only: ${names.join(', ')}`);
  ok(!names.includes('Skjæret') && !names.includes('Holmen') && !names.includes('Havøya'), 'no skerries, islets or names without land');
  const stor = mains.find(p => p.name === 'Storøya');
  ok(stor.byLand && Math.abs(stor.az - isl.info('kv1').seen.az) < 1e-9, 'Storøya, its point out of sight, is named on the part of it you see');
  ok(!mains.find(p => p.name === 'Framøya').byLand, 'Framøya, its point in sight, where it always was');
  ok(mains.islands && mains.islands.at, 'the answer carries the islands, for the crosshair');
  const all = await annotatePlaces(NAMES.map(p => ({ ...p })), store, h, { allIslands: true });
  ok(all.some(p => p.name === 'Skjæret'), 'every island: the skerry too');
  ok(all.length > mains.length, `${all.length} names against ${mains.length}`);
  const off = await annotatePlaces(NAMES.map(p => ({ ...p })), store, h, { layers: { islands: false } });
  ok(!off.some(p => p.kind === 'island' || p.kind === 'islet') && !off.islands, 'islands switched off: none, and nothing for the crosshair');
}

console.log(`\nISLANDS: ${pass} checks passed`);
