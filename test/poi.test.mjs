// Points of interest: storage, portability, and the rule that a note is only
// shown when the ground it describes can actually be seen from here.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const geo = await import('../js/geo.js');
const { computeHorizon, pickPoint } = await import('../js/horizon.js');
const { PoiStore, POI_KINDS, kindOf, annotatePois } = await import('../js/poi.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a.toFixed(3)}, want ${b}±${tol})`);

/** A localStorage stand-in, optionally one that refuses to store anything. */
function memStorage({ full = false } = {}) {
  const data = {};
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      if (full) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
      data[k] = v;
    },
    removeItem: (k) => { delete data[k]; },
  };
}

console.log('poi.js — storing a point and getting it back');
{
  const mem = memStorage();
  const s = new PoiStore(mem);
  ok(s.size === 0, 'a fresh store is empty');

  const p = s.add({ lat: 62.631, lon: 7.760, elev: 1680, title: 'Storhornet', note: 'Climbed it in June', kind: 'summit' });
  ok(p && p.id.startsWith('poi_'), 'adding returns the stored point with an id');
  ok(p.created && p.updated, 'stamped with times');

  const reopened = new PoiStore(mem);
  ok(reopened.size === 1, 'it survives a reload');
  ok(reopened.list()[0].note === 'Climbed it in June', 'with the note intact');

  reopened.update(p.id, { title: 'Storhornet S ridge' });
  ok(new PoiStore(mem).list()[0].title === 'Storhornet S ridge', 'edits persist');

  reopened.remove(p.id);
  ok(new PoiStore(mem).size === 0, 'and so do deletions');

  // Delete all, and its undo: every point back as it was, ids and notes intact.
  const all = new PoiStore(mem);
  for (const [k, t] of ['One', 'Two', 'Three'].entries()) all.add({ lat: 62.6 + k / 100, lon: 7.7, elev: 900, title: t, note: `n${k}` });
  const gone = all.list();
  all.clear();
  ok(new PoiStore(mem).size === 0, 'delete all empties the store, for good');
  all.restore(gone);
  const back = new PoiStore(mem).list();
  ok(back.length === 3 && back.every((q, i) => q.id === gone[i].id && q.note === gone[i].note), 'and undo puts every one back as it was');
  all.restore(gone);
  ok(new PoiStore(mem).size === 3, 'an undo twice over does not double them');
  all.clear();
}

console.log('poi.js — bad input cannot corrupt the store');
{
  const s = new PoiStore(memStorage());
  ok(s.add({ lat: 'nonsense', lon: 7 }) === null, 'a point with no real position is refused');
  ok(s.add({ lat: 95, lon: 7 }) === null, 'and so is one off the Earth');
  const long = s.add({ lat: 62, lon: 7, title: 'x'.repeat(400), note: 'y'.repeat(5000) });
  ok(long.title.length === 120 && long.note.length === 2000, 'absurdly long text is trimmed, not rejected');
  const odd = s.add({ lat: 62, lon: 7, kind: 'not-a-kind' });
  ok(odd.kind === 'note', 'an unknown kind falls back to a plain note');
  ok(kindOf('not-a-kind').id === 'note', 'and so does the lookup');
  ok(POI_KINDS.every(k => k.glyph && k.label), 'every kind has a glyph and a label');
  ok(s.add({ lat: 62, lon: 7, elev: null }).elev === null, 'a missing height stays missing, not sea level');
  ok(s.add({ lat: 62, lon: 7, elev: '' }).elev === null, 'and so does an empty one');
  ok(s.add({ lat: 62, lon: 7, elev: '812' }).elev === 812, 'while a height written as text is read');
}

console.log('poi.js — a browser that will not store anything');
{
  const s = new PoiStore(memStorage({ full: true }));
  const p = s.add({ lat: 62, lon: 7, title: 'Camp' });
  ok(p !== null, 'the point is still created in memory');
  ok(s.size === 1, 'and usable for this session');
  ok(/export/i.test(s.lastError ?? ''), `with an honest message: "${s.lastError}"`);

  const broken = new PoiStore({ getItem: () => '{{{not json', setItem: () => {} });
  ok(broken.size === 0, 'a corrupt store opens empty instead of throwing');
}

console.log('poi.js — export and import');
{
  const a = new PoiStore(memStorage());
  a.add({ lat: 62.63, lon: 7.76, title: 'Storhornet', kind: 'summit', note: 'long way up' });
  a.add({ lat: 62.52, lon: 7.56, title: 'River crossing', kind: 'water' });
  const file = a.exportJson();
  ok(JSON.parse(file).format === 'skylinear.pois', 'the export names its own format');

  const b = new PoiStore(memStorage());
  const r1 = b.importJson(file);
  ok(r1.ok && r1.added === 2, 'importing brings both points across');
  ok(b.list().find(p => p.title === 'Storhornet').note === 'long way up', 'notes come with them');

  const r2 = b.importJson(file);
  ok(r2.added === 0 && r2.skipped === 2, 'importing the same file again adds nothing');

  b.add({ lat: 63.1, lon: 8.2, title: 'Later idea' });
  const r3 = b.importJson(file, { replace: true });
  ok(r3.ok && b.size === 2, 'replacing swaps the whole set');

  ok(!b.importJson('this is not json').ok, 'nonsense is refused');
  ok(!b.importJson('{"something":"else"}').ok, 'so is a file with no points');
  ok(b.size === 2, 'and a refused import leaves the store alone');
}

console.log('poi.js — a note is shown only where its ground can be seen');
{
  // Two cones due north: a near one at 5 km and a taller one at 20 km that
  // the near one completely hides.
  const OBS = { lat: 62.0, lon: 8.0 };
  const A = geo.destPoint(OBS.lat, OBS.lon, 5000, 0);
  const B = geo.destPoint(OBS.lat, OBS.lon, 20000, 0);
  const cone = (lat, lon, c, top, R) => {
    const r = geo.haversine(lat, lon, c.lat, c.lon);
    return r < R ? top * (1 - r / R) : 0;
  };
  const elev = (lat, lon) => Math.max(cone(lat, lon, A, 800, 2500), cone(lat, lon, B, 1400, 6000));
  const tiles = { trySample: (la, lo) => elev(la, lo), ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
  const horizon = await computeHorizon(tiles, OBS.lat, OBS.lon, 50000, { fast: true });

  const onNear = { id: 'a', lat: A.lat, lon: A.lon, elev: 800, title: 'Near summit', kind: 'summit', note: '' };
  const onFar = { id: 'b', lat: B.lat, lon: B.lon, elev: 1400, title: 'Hidden summit', kind: 'summit', note: '' };

  const shown = await annotatePois([onNear, onFar], tiles, horizon, {});
  const titles = shown.map(p => p.title);
  ok(titles.includes('Near summit'), 'the point on the visible peak is shown');
  ok(!titles.includes('Hidden summit'), 'the point behind it is not — it cannot be seen from here');

  const all = await annotatePois([onNear, onFar], tiles, horizon, { showHidden: true });
  ok(all.length === 2, 'unless you ask for hidden points as well');

  const near1 = shown.find(p => p.title === 'Near summit');
  near(near1.dist / 1000, 5, 0.1, 'with the distance worked out');
  near(near1.az, 0, 0.5, 'and the bearing');
  ok(near1.onSkyline, 'and flagged as standing on the skyline');

  // Drawn nearest-last, so close notes sit on top of far ones.
  const two = await annotatePois([
    { id: 'c', lat: B.lat, lon: B.lon, elev: 1400, title: 'far', kind: 'note' },
    onNear,
  ], tiles, horizon, { showHidden: true });
  ok(two[two.length - 1].dist <= two[0].dist, 'the nearest point is drawn last');
}

console.log('poi.js — placing a point by aiming at the mountain');
{
  const dem = (la, lo) => 600 + 900 * Math.sin(la * 190) * Math.cos(lo * 150);
  const tiles = { trySample: (la, lo) => dem(la, lo), ensure: async () => {}, sample: async (la, lo) => dem(la, lo) };
  const horizon = await computeHorizon(tiles, 62.5, 7.7, 50000, { fast: true });

  // Aim somewhere below the skyline, pick the ground, store it, then check
  // the stored point is where the aim said it was.
  const az = 137, el = horizon.skyline[Math.round(az / horizon.azStep)] * 0.6;
  const hit = pickPoint(horizon, az, el);
  ok(hit !== null, 'aiming below the skyline picks ground');
  near(Math.abs(hit.elev - dem(hit.lat, hit.lon)), 0, 60, 'the picked height matches the terrain there');

  const s = new PoiStore(memStorage());
  const saved = s.add({ lat: hit.lat, lon: hit.lon, elev: hit.elev, title: 'Marked from the view', kind: 'note' });
  const back = await annotatePois([saved], tiles, horizon, {});
  ok(back.length === 1, 'and the saved point is visible from where it was placed');
  near(back[0].az, az, 0.5, 'in the direction it was aimed');
  near(back[0].dist, hit.dist, 50, 'at the distance it was picked');
}

console.log(`\nPOI: ${pass} checks passed`);
