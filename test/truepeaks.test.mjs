// True peaks and crowds of small tops: a summit is named only when it
// stands on the line you see (the skyline, or the top edge of a ridge in
// front of it, within 30 m) — not in the middle of a mountain face — and six
// or more small tops close together are named once, by the highest you can
// see. On made-up terrain, so every case has a known answer.
// Run from the project root:  node test/truepeaks.test.mjs
import assert from 'node:assert';

globalThis.window = globalThis;

const geo = await import('../js/geo.js');
const { computeHorizon, apparentAngle } = await import('../js/horizon.js');
const { annotatePeaks } = await import('../js/peaks.js');
const T = await import('../js/truepeaks.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);

const O = { lat: 62.5, lon: 7.0 };
const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
const storeOf = (elevXY) => {
  const elev = (lat, lon) => elevXY((lon - O.lon) * kx, (lat - O.lat) * ky);
  return { trySample: elev, sampleBest: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
};

// Looking east from the shore: a face rising to a 600 m top 3 km off, a
// valley behind it, and a 4 000 m range 15–18 km off that makes the skyline.
function eastward(x) {
  if (x < 500) return 0;
  if (x < 3000) return (x - 500) * 0.24;
  if (x < 3500) return 600 - (x - 3000) * 0.6;
  if (x < 15000) return 300;
  if (x < 18000) return 300 + (x - 15000) * 1.2333;
  return 4000;
}
const store = storeOf((x) => eastward(x));
const summit = (id, name, x, y = 0, extra = {}) => ({ id, kind: 'peak', name, ...toLL(x, y), ele: Math.round(eastward(x)), tags: {}, ...extra });

console.log('peaks: on the line you see');
{
  const h = await computeHorizon(store, O.lat, O.lon, 30000, { fast: true });
  const at = (x, y = 0, up = 0) => {
    const p = toLL(x, y), dist = geo.haversine(O.lat, O.lon, p.lat, p.lon);
    return { az: geo.bearing(O.lat, O.lon, p.lat, p.lon), dist, angle: apparentAngle(eastward(x) + up, h.obsElev, dist) };
  };
  ok(T.onTheLine(h, at(18000)), 'the far range’s top, on the skyline, is on the line');
  ok(T.onTheLine(h, at(3000)), 'so is the top of the face, with the valley out of sight behind it');
  ok(!T.onTheLine(h, at(1750)), 'a point halfway up the face is not: the face goes on above it');
  ok(T.onTheLine(h, at(3000, 0, -20)), 'within 30 m below the edge still counts');
  ok(!T.onTheLine(h, at(3000, 0, -70)), '70 m below it does not');
  ok(!T.onTheLine(h, at(17800)), 'a point on the far range’s face, in sight above the near top but below its skyline, is not either');

  const raw = [
    summit(1, 'Fjerntoppen', 18000),
    summit(2, 'Nærtoppen', 3000),
    summit(3, 'Midtveis', 1750),
    summit(4, 'Lia', 17800, 40),
  ];
  const all = await annotatePeaks(raw, store, h, { trueTops: false });
  eq(all.map(p => p.name).sort(), ['Fjerntoppen', 'Lia', 'Midtveis', 'Nærtoppen'], 'seen from the shore: all four are in sight');
  const named = await annotatePeaks(raw, store, h);
  eq(named.map(p => p.name).sort(), ['Fjerntoppen', 'Nærtoppen'], 'named: only the two that top a line you see');
  eq(named.hidden.map(p => p.name).sort(), ['Lia', 'Midtveis'], 'the two on faces go to the big map, with the summits out of sight');
  const mapped = await annotatePeaks([summit(6, 'Kvassnebba', 3000, 1500, { ele: 690 })], store, h);
  eq(mapped.map(p => p.name), ['Kvassnebba'], 'a summit mapped 90 m above the terrain model’s smoothed top still stands on its edge');
  const hill = { ...summit(5, 'Haugen', 1250), kind: 'hill' };
  ok((await annotatePeaks([...raw, hill], store, h)).some(p => p.name === 'Haugen'), 'a small top is not held to it (it has rules of its own)');
}

// ---- crowds of small tops ---------------------------------------------------
//
// A flat coast at 5 m with low knolls: around Husvær, say. Each knoll is a
// little cone, and every name sits on its top.
const knolls = [];
const coneAt = (x, y) => {
  let e = 5;
  for (const k of knolls) e = Math.max(e, k.h - Math.hypot(x - k.x, y - k.y) * 0.25);
  return e;
};
const coast = storeOf(coneAt);
const knoll = (id, name, x, y, h, kind = 'hill') => {
  knolls.push({ x, y, h });
  return { id, kind, name, ...toLL(x, y), ele: h, tags: {} };
};

console.log('small tops: one name for a crowd');
{
  const crowd = [
    knoll(10, 'Svartåsen', 3000, 0, 27),
    knoll(11, 'Rundhågjen', 3400, 300, 22),
    knoll(12, 'Stibakken', 3150, -250, 20),
    knoll(13, 'Lomshågjen', 3900, 500, 18),
    knoll(14, 'Tjønnhågjen', 3700, 900, 25),
    knoll(15, 'Låvåsen', 1500, 700, 15),
    knoll(16, 'Blåbærhågjen', 2300, -1500, 12),
  ];
  const lone = [knoll(20, 'Einstøingen', 9000, -4000, 40)];
  const other = [0, 1, 2, 3, 4].map(k => knoll(30 + k, `Holmen ${k}`, 6000 + k * 250, 2500, 14 - k));
  const h = await computeHorizon(coast, O.lat, O.lon, 20000, { fast: true });
  const raw = [...crowd, ...lone, ...other];

  const every = await annotatePeaks(raw, coast, h, { everySmallTop: true });
  eq(every.length, 13, 'every small top: all 13 named, as before');
  const thinned = await annotatePeaks(raw, coast, h);
  eq(thinned.map(p => p.name).sort(), ['Einstøingen', 'Holmen 0', 'Holmen 1', 'Holmen 2', 'Holmen 3', 'Holmen 4', 'Svartåsen'],
    'seven knolls within 2 km of each other: only the highest, Svartåsen (27 m); a lone top and a group of five stay');
  ok(!thinned.hidden.some(p => crowd.some(c => c.id === p.id && c.id !== 10)), 'the crowd’s others are not lettered on the big map either');

  const member = T.crowdsOf(every.map(p => ({ ...p })));
  eq([...new Set([...member.values()].map(s => s.name))], ['Svartåsen'], 'one crowd, headed by its highest top');
  eq(member.size, 6, 'with six members');
  const noHead = every.filter(p => p.name !== 'Svartåsen');
  eq(T.thinCrowds(noHead, member).kept.filter(p => crowd.some(c => c.id === p.id)).map(p => p.name), ['Tjønnhågjen'],
    'when its highest cannot be seen, the highest that can be names the crowd');

  const tall = [knoll(40, 'Varden', 0, 9000, 500, 'peak'), ...[0, 1, 2, 3, 4, 5].map(k => knoll(41 + k, `Kollen ${k}`, 300 + k * 200, 9000, 400))];
  const m1 = T.crowdsOf(tall.map(p => ({ ...p, eleGeom: p.ele })));
  eq([m1.size, [...new Set([...m1.values()].map(q => q.name))]], [5, ['Kollen 0']],
    'tops 100 m lower than a summit are no crowd of its (40 m at most) — six of them together make one of their own');
  const peakHead = [knoll(50, 'Toppen', -9000, 0, 60, 'peak'), ...[0, 1, 2, 3, 4].map(k => knoll(51 + k, `Rabben ${k}`, -9000 + (k + 1) * 250, 100, 50))];
  const m2 = T.crowdsOf(peakHead.map(p => ({ ...p, eleGeom: p.ele })));
  eq([m2.size, m2.get(51)?.name], [5, 'Toppen'], 'a summit can head a crowd of small tops; it is never thinned itself');
  eq(T.crowdsOf(peakHead.slice(0, 5).map(p => ({ ...p, eleGeom: p.ele }))).size, 0, 'five in all are not a crowd (six or more)');
  eq(T.thinCrowds([1, 2].map(i => ({ id: i })), new Map()).kept.length, 2, 'no crowds: nothing thinned');
}

console.log(`\nTRUE PEAKS: ${pass} checks passed`);
