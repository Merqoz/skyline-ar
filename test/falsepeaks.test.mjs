// False-peak tests: a named summit hidden behind a top of its own mountain
// is named on that top — only when the top is within 1 000 m, lower, and
// joined to the summit without a dip of more than 30 m — and names from
// Kartverket are moved up to the top they name.
//
// The terrain is a knife-edge ridge running north from the observer, with
// a false peak in front and the summit behind it, so every case has a
// known answer.
// Run from the project root:  node test/falsepeaks.test.mjs
import assert from 'node:assert';

globalThis.window = globalThis;

const geo = await import('../js/geo.js');
const { computeHorizon } = await import('../js/horizon.js');
const { annotatePeaks, topNear, SNAP_M } = await import('../js/peaks.js');
const FP = await import('../js/falsepeaks.js');
const D = await import('../js/details.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${typeof a === 'number' ? a.toFixed(1) : a}, want ${b}±${tol})`);

const O = { lat: 61.0, lon: 9.0 };
const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 111320;
const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
const toXY = (lat, lon) => ({ x: (lon - O.lon) * kx, y: (lat - O.lat) * ky });
const storeOf = (elevXY) => {
  const elev = (lat, lon) => { const p = toXY(lat, lon); return elevXY(p.x, p.y); };
  return { elev, trySample: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
};

/**
 * A ridge running north, its crest along x = 0 with 45° flanks: rising
 * from 1.5 km to the false peak at 3 km (foreH), dipping `dip` metres, then
 * up to each summit in `summits` ({ y, h }), and down again past the last.
 */
function ridge({ foreH = 800, dip = 20, summits = [{ y: 3600, h: 900 }] } = {}) {
  const knots = [[1500, 0], [3000, foreH]];
  let prev = { y: 3000, h: foreH };
  for (const s of summits) {
    knots.push([(prev.y + s.y) / 2, prev.h - dip], [s.y, s.h]);
    prev = s;
  }
  knots.push([prev.y + 1500, 0]);
  const crest = (y) => {
    if (y <= knots[0][0] || y >= knots[knots.length - 1][0]) return 0;
    for (let i = 1; i < knots.length; i++) {
      const [y0, h0] = knots[i - 1], [y1, h1] = knots[i];
      if (y <= y1) return h0 + (h1 - h0) * (y - y0) / (y1 - y0);
    }
    return 0;
  };
  return storeOf((x, y) => Math.max(0, crest(y) - Math.abs(x)));
}

const named = (id, name, x, y, extra = {}) => ({ id, kind: 'peak', ...toLL(x, y), name, ele: null, tags: {}, ...extra });
const view = async (store, raw, opts) => {
  const h = await computeHorizon(store, O.lat, O.lon, 10000, { fast: true });
  return { h, vis: await annotatePeaks(raw, store, h, opts) };
};

console.log('a summit hidden behind its own false peak');
{
  const store = ridge();
  const { h, vis } = await view(store, [named(1, 'Storetind', 0, 3600)]);
  eq(vis.map(p => p.name), ['Storetind'], 'the hidden summit is named');
  const s = vis[0];
  ok(!!s.behind, 'on the top in front of it, marked as such');
  near(s.behind.m, 600, 40, 'which is 600 m in front of the summit');
  near(s.az, 0, 0.5, 'the label stands where that top is seen');
  near(s.angle, h.skyline[0], 0.05, 'on the skyline');
  ok(s.onSkyline, 'and says so');
  near(s.dist, 3600, 5, 'it keeps the summit’s own distance');
  near(s.ele, 900, 1, 'and height');
  near(s.behind.ele, 800, 25, 'the top in front is the lower one');

  const card = D.peakSubject(s);
  const said = D.situation(card);
  // the top in front is found within ±40 m of 600 (the march's steps), and the card rounds to 10 m
  ok(/^On your skyline, 3\.6 km to the north\. The summit itself is out of sight, (5[6-9]|6[0-4])0 m behind the top you see\.$/.test(said),
    `its card says the summit is just behind (“${said}”)`);
  eq(D.peekLine(card), '3.6 km away, the summit just out of sight', 'and so does the tag by the crosshair');
  ok(card.sightClear === false && Math.abs(card.sightAz - geo.bearing(O.lat, O.lon, s.lat, s.lon)) < 0.01,
    'its line of sight is traced to the summit itself, and is not clear');

  const off = await annotatePeaks([named(1, 'Storetind', 0, 3600)], store, h, { falsePeaks: false });
  eq(off.length, 0, 'with the rule off, it is not named at all (as before)');
}

console.log('when it is not the summit’s own false peak');
{
  const deep = await view(ridge({ dip: 60 }), [named(1, 'Storetind', 0, 3600)]);
  eq(deep.vis.length, 0, 'a dip of 60 m between them: the top in front stands on its own, unnamed');
  const far = await view(ridge({ summits: [{ y: 4300, h: 900 }] }), [named(1, 'Storetind', 0, 4300)]);
  eq(far.vis.length, 0, 'the summit 1 300 m behind the top: too far to lend it its name');
  const low = await view(ridge({ foreH: 800, summits: [{ y: 3600, h: 780 }] }), [named(1, 'Lågtind', 0, 3600)]);
  ok(!low.vis.some(p => p.behind), 'a summit lower than the top in front does not name it');
  const seen = await view(ridge(), [named(1, 'Storetind', 0, 3600), named(2, 'Forkollen', 0, 3000)]);
  eq(seen.vis.map(p => p.name), ['Forkollen'], 'a top with a name of its own keeps it');
  const two = await view(ridge({ summits: [{ y: 3600, h: 900 }, { y: 3900, h: 950 }] }),
    [named(1, 'Nærtind', 0, 3600), named(2, 'Bakertind', 0, 3900)]);
  eq(two.vis.map(p => p.name), ['Nærtind'], 'two summits behind one top: the nearer one names it, once');
}

console.log('the pieces');
{
  const store = ridge();
  const h = await computeHorizon(store, O.lat, O.lon, 10000, { fast: true });
  const tops = FP.contourTops(h).flat();
  const onRidge = tops.filter(t => Math.abs(geo.wrap360(t.az + 180) - 180) < 3);
  eq(onRidge.length, 1, 'the ridge shows one top on the skyline');
  const T = { ...toLL(0, 3600), dist: 3600, az: 0, eleGeom: 900 };
  const near1 = FP.contourNear(h, T);
  ok(near1.length >= 1 && near1[0].gap < 650, `the contour near the summit is found (${Math.round(near1[0]?.gap)} m)`);
  ok(await FP.owns(store, T, near1[0]), 'the summit owns its false peak');
  const deep = ridge({ dip: 60 });
  ok(!(await FP.owns(deep, T, near1[0])), 'not across a 60 m dip');
  ok(await FP.owns(deep, T, near1[0], { dip: 70 }), 'unless 70 m are allowed');
}

console.log('names from Kartverket are moved to their top');
{
  // A cone 500 m high at 3 km to the east; the register's point 250 m down its western slope.
  const C = { x: 3000, y: 0 };
  const store = storeOf((x, y) => Math.max(0, 500 * (1 - Math.hypot(x - C.x, y - C.y) / 900)));
  const raw = [
    { id: 'kv1', kind: 'peak', ...toLL(C.x - 250, 0), name: 'Kjeglen', ele: null, source: 'kartverket', tags: { ssrType: 'fjell' } },
  ];
  const { vis } = await view(store, raw);
  eq(vis.map(p => p.name), ['Kjeglen'], 'the name is seen');
  const top = toLL(C.x, C.y);
  ok(geo.haversine(vis[0].lat, vis[0].lon, top.lat, top.lon) < 25, `on its top (${Math.round(geo.haversine(vis[0].lat, vis[0].lon, top.lat, top.lon))} m off)`);
  near(vis[0].ele, 500, 12, 'its height read from the terrain there');
  eq(vis[0].eleSource, 'dem', 'and said to be so');

  const pair = [
    { id: 'kv2', kind: 'peak', ...toLL(C.x + 120, 60), name: 'Kjegletoppen', ele: null, source: 'kartverket', tags: { ssrType: 'topp' } },
    { id: 'kv3', kind: 'peak', ...toLL(C.x - 150, -40), name: 'Kjeglefjellet', ele: null, source: 'kartverket', tags: { ssrType: 'fjell' } },
  ];
  const both = await view(store, pair);
  eq(both.vis.map(p => p.name), ['Kjeglefjellet'], 'two names for one top: the mountain’s name before the top’s');

  // A long gentle slope: the climb stops after SNAP_M.
  const slope = storeOf((x) => Math.max(0, 2000 - Math.abs(x - 6000) * 0.2));
  const start = { id: 'kv4', ...toLL(3000, 0), name: 'Bakken', source: 'kartverket', tags: {} };
  const t = await topNear(slope, start, 3000);
  const moved = geo.haversine(start.lat, start.lon, t.lat, t.lon);
  ok(moved > SNAP_M * 0.7 && moved <= SNAP_M + 40, `a name far down a long slope climbs ${Math.round(moved)} m at most, not onto another mountain`);
  ok((await topNear(slope, start, 3000)) === t, 'the climb is done once per name and zoom');
}

console.log(`\nFALSE PEAKS: ${pass} checks passed`);
