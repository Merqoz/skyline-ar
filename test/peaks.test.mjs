// SkylineAR peak tests — the Overpass question, falling back between
// instances, keeping answers, and which summits are named from where.
// Run from the project root:  node test/peaks.test.mjs
import assert from 'node:assert';

const geo = await import('../js/geo.js');
const { computeHorizon, apparentAngle } = await import('../js/horizon.js');
const P = await import('../js/peaks.js');
const { peakQuery, fetchPeaks, displayName, parseEle, PeakCache, annotatePeaks, behindSkyline, dedupeNearby } = P;

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${a}, want ${b}±${tol})`);

console.log('peakQuery — what is asked for');
{
  const q = peakQuery(62.5671, 7.6866, 60000);
  ok(q.includes('node["natural"="peak"][~"^name(:[A-Za-z_-]+)?$"~"."](around:60000,62.56710,7.68660)'),
    'named summits only, by any name key, within the radius');
  ok(q.includes('node["natural"="volcano"]'), 'volcanoes too');
  ok(/out body qt;\s*$/.test(q), 'no cap on the answer: every named summit comes back');
  ok(!/out body\s+\d/.test(q) && !/qt\s+\d/.test(q), 'no number after out');
  ok(peakQuery(62, 7, 250000).includes('around:100000,'), 'radius capped at 100 km');

  const u = peakQuery(62, 7, 50000, { includeUnnamed: true, unnamedCap: 3000 });
  ok(u.includes('->.all;') && u.includes('node.all[~"^name'), 'with unnamed: all tops, then the named among them');
  ok(u.includes('(.all; - .named;)->.unnamed;'), 'unnamed = all minus named');
  ok(/\.named out body qt;/.test(u), 'the named come back complete');
  ok(/\.unnamed out body qt 3000;/.test(u), 'only the unnamed are capped');
}

console.log('displayName and parseEle');
{
  eq(displayName({ name: 'Romsdalshornet', 'name:en': 'Romsdal Horn' }), 'Romsdalshornet', 'own name first');
  eq(displayName({ 'name:en': 'Troll Wall' }), 'Troll Wall', 'English when there is no plain name');
  eq(displayName({ 'name:se': 'Gáisi' }), 'Gáisi', 'any language-tagged name rather than none');
  eq(displayName({ name: '  ' }), null, 'blank is no name');
  eq(displayName({ natural: 'peak' }), null, 'nameless is null');
  eq(parseEle('1 550'), 1550, 'spaced thousands');
  near(parseEle('4,007 ft'), 1221.3, 0.1, 'feet converted');
  eq(parseEle('1.234,5'), 1234.5, 'European decimal comma');
  eq(parseEle('ca. 900'), null, 'leading words are not a height');
  eq(parseEle('12000'), null, 'nothing on Earth is that high');
}

// A fake fetch: each endpoint gets a script of what it does.
function fakeFetch(plan) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    const host = new URL(url).host;
    const step = plan[host];
    if (typeof step === 'function') return step(opts);
    throw new TypeError('Failed to fetch');
  };
  return { impl, calls };
}
const json = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
const ELEMENTS = [
  { type: 'node', id: 1, lat: 62.55, lon: 7.75, tags: { natural: 'peak', name: 'Romsdalshornet', ele: '1550', wikidata: 'Q1' } },
  { type: 'node', id: 2, lat: 62.50, lon: 7.80, tags: { natural: 'peak', 'name:en': 'Troll Wall', ele: '1 700 m' } },
  { type: 'node', id: 3, lat: 62.40, lon: 7.90 },                                   // no tags at all
  { type: 'way', id: 9, tags: { name: 'not a node' } },
];
const EP = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

console.log('fetchPeaks — falling back between instances');
{
  {
    const f = fakeFetch({
      'overpass-api.de': async () => json({ remark: 'busy' }, 504),
      'overpass.private.coffee': async () => json({ elements: ELEMENTS }),
    });
    const r = await fetchPeaks(62.56, 7.69, 60000, null, { endpoints: EP, fetchImpl: f.impl });
    eq(f.calls.map(c => new URL(c.url).host), ['overpass-api.de', 'overpass.private.coffee'], 'a 504 moves on to the next instance');
    eq(r.source, 'overpass.private.coffee', 'the answer says which instance gave it');
    eq(r.peaks.map(p => p.name), ['Romsdalshornet', 'Troll Wall', null], 'nodes only, names read (any language)');
    eq(r.peaks[1].ele, 1700, 'heights parsed');
    eq(r.peaks[0].tags.wikidata, 'Q1', 'card tags kept');
    eq([r.radius, r.unnamed], [60000, false], 'the circle and kind asked for are recorded');
    ok(f.calls[0].opts.method === 'POST' && f.calls[0].opts.body.startsWith('data='), 'POSTed as a form, as Overpass expects');
    ok(decodeURIComponent(f.calls[0].opts.body.slice(5)).includes('out body qt;'), 'the uncapped question is sent');
  }
  {
    // Overpass answers 200 with whatever it had when it ran out of time.
    const f = fakeFetch({
      'overpass-api.de': async () => json({ remark: 'runtime error: Query timed out in "query" at line 3 after 26 seconds.', elements: ELEMENTS.slice(0, 1) }),
      'overpass.private.coffee': async () => json({ elements: ELEMENTS }),
    });
    const r = await fetchPeaks(62.56, 7.69, 60000, null, { endpoints: EP, fetchImpl: f.impl });
    eq(r.peaks.length, 3, 'a partial answer with a runtime error is not used: the full one from the next instance is');
  }
  {
    // The first instance never answers; the deadline moves on.
    const f = fakeFetch({
      'overpass-api.de': (opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason))),
      'overpass.private.coffee': async () => json({ elements: ELEMENTS }),
    });
    const t0 = Date.now();
    const r = await fetchPeaks(62.56, 7.69, 60000, null, { endpoints: EP, fetchImpl: f.impl, timeoutMs: 80 });
    ok(r.peaks.length === 3 && Date.now() - t0 < 1500, 'a hanging instance is given up after its deadline');
  }
  {
    // The deadline covers reading the answer, not just its headers.
    const f = fakeFetch({
      'overpass-api.de': async (opts) => ({ ok: true, status: 200,
        json: () => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason))) }),
      'overpass.private.coffee': async () => json({ elements: ELEMENTS }),
    });
    const r = await fetchPeaks(62.56, 7.69, 60000, null, { endpoints: EP, fetchImpl: f.impl, timeoutMs: 80 });
    eq(r.source, 'overpass.private.coffee', 'a body that never finishes also times out');
  }
  {
    const f = fakeFetch({
      'overpass-api.de': async () => json({}, 429),
      'overpass.private.coffee': async () => { throw new TypeError('Failed to fetch'); },
    });
    let err = null;
    try { await fetchPeaks(62.56, 7.69, 60000, null, { endpoints: EP, fetchImpl: f.impl }); } catch (e) { err = e; }
    ok(err && err.failures.length === 2, 'all instances failing rejects, with each failure listed');
    ok(/overpass-api\.de: busy \(HTTP 429\)/.test(err.message) && /private\.coffee: Failed to fetch/.test(err.message),
      `the reasons are readable (${err.message})`);
  }
  {
    const ac = new AbortController();
    const f = fakeFetch({
      'overpass-api.de': (opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason))),
      'overpass.private.coffee': async () => json({ elements: ELEMENTS }),
    });
    setTimeout(() => ac.abort(), 20);
    let err = null;
    try { await fetchPeaks(62.56, 7.69, 60000, ac.signal, { endpoints: EP, fetchImpl: f.impl, timeoutMs: 5000 }); } catch (e) { err = e; }
    ok(err?.name === 'AbortError' && f.calls.length === 1, 'cancelling stops at once, without trying the next instance');
  }
}

// A stand-in for the browser's CacheStorage.
function fakeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      keys: async () => [...m.keys()].map(url => ({ url })),
      match: async (req) => { const v = m.get(req.url ?? req); return v ? new Response(v) : undefined; },
      put: async (url, res) => { m.set(url.url ?? url, await res.text()); },
      delete: async (req) => m.delete(req.url ?? req),
    };
  };
  return { open, delete: async (name) => stores.delete(name), stores };
}

console.log('PeakCache — answers kept in the browser');
{
  const storage = fakeCaches();
  const cache = new PeakCache({ storage, max: 3, freshMs: 1000 * 3600 });
  const ans = (lat, lon, radius, at, extra = {}) => ({ lat, lon, radius, unnamed: false, at, source: 'overpass-api.de',
    peaks: [{ id: 1, lat, lon, name: 'A', ele: 1000, tags: {} }], ...extra });
  eq(await cache.find({ lat: 62.56, lon: 7.69, radius: 60000 }), null, 'empty to begin with');
  await cache.put(ans(62.56, 7.69, 60000, Date.now()));
  const hit = await cache.find({ lat: 62.56, lon: 7.69, radius: 60000 });
  ok(hit && hit.fresh && hit.peaks.length === 1 && hit.source === 'overpass-api.de', 'the same circle is found, fresh');
  ok(await cache.find({ lat: 62.60, lon: 7.69, radius: 50000 }), 'a smaller circle inside it is covered');
  eq(await cache.find({ lat: 62.70, lon: 7.69, radius: 60000 }), null, 'a circle reaching outside it is not');
  eq(await cache.find({ lat: 62.56, lon: 7.69, radius: 60000, unnamed: true }), null,
    'an answer without unnamed tops does not serve a question for them');
  // Old answers still serve, but say they are stale.
  await cache.put(ans(61.0, 7.0, 40000, Date.now() - 5 * 3600 * 1000));
  const old = await cache.find({ lat: 61.0, lon: 7.0, radius: 40000 });
  ok(old && old.fresh === false, 'an old answer is found but marked stale');
  // A newer answer for the same circle replaces the older.
  await cache.put(ans(62.56, 7.69, 60000, Date.now() + 1, { source: 'overpass.private.coffee' }));
  eq(await cache.count(), 2, 'one entry per place');
  eq((await cache.find({ lat: 62.56, lon: 7.69, radius: 60000 })).source, 'overpass.private.coffee', 'the newer one is used');
  // The oldest go past the cap.
  await cache.put(ans(60.0, 6.0, 40000, Date.now() + 2));
  await cache.put(ans(59.0, 6.0, 40000, Date.now() + 3));
  eq(await cache.count(), 3, 'kept to the cap');
  eq(await cache.find({ lat: 61.0, lon: 7.0, radius: 40000 }), null, 'the oldest was the one dropped');
  await cache.clear();
  eq(await cache.count(), 0, 'clear empties it');
  const none = new PeakCache({ storage: undefined });
  eq(await none.find({ lat: 1, lon: 1, radius: 1 }), null, 'without the Cache API nothing is found…');
  await none.put(ans(1, 1, 1, 1));
  ok(true, '…and keeping does nothing, without throwing');
  eq(PeakCache.parseKey(PeakCache.keyOf({ lat: 62.5, lon: -7.25, radius: 60000, unnamed: true, at: 123 })),
    { lat: 62.5, lon: -7.25, radius: 60000, unnamed: true, at: 123 }, 'the address carries what it covers');
}

console.log('dedupeNearby');
{
  const pts = [
    { lat: 62.0, lon: 8.0, eleGeom: 1500 },
    { lat: 62.0005, lon: 8.0005, eleGeom: 1490 },   // ~65 m away: same summit
    { lat: 62.01, lon: 8.0, eleGeom: 1400 },        // 1.1 km: another
  ];
  eq(dedupeNearby(pts, 150).map(p => p.eleGeom), [1500, 1400], 'the highest of a cluster is kept, the next summit too');
  const twins = [
    { name: 'Kongen', lat: 62.0, lon: 8.0, eleGeom: 1614 },
    { name: 'Kongen', lat: 62.004, lon: 8.0, eleGeom: 1600 },      // ~450 m off: the same top mapped twice
    { name: 'Dronninga', lat: 62.004, lon: 8.007, eleGeom: 1580 }, // a different name 370 m away stays
    { name: 'kongen ', lat: 62.02, lon: 8.0, eleGeom: 1500 },      // 2.2 km off: another top of that name
  ];
  eq(dedupeNearby(twins).map(p => `${p.name.trim()} ${p.eleGeom}`), ['Kongen 1614', 'Dronninga 1580', 'kongen 1500'],
    'the same name twice within a kilometre is one summit (the higher); further apart, or another name, stays');
}

// ---------------------------------------------------------------------------
// A Romsdalen-like valley: the floor at 10 m, steep walls 600–1800 m either
// side running north–south, horns on their crests at 1300–1550 m — and
// beyond, hundreds of bigger mountains (1600–2300 m) on the plateaus. From
// the floor the walls hide nearly all of them. The old rule (test only the
// 140 highest) never even looked at the wall tops, which are the ones in
// view; this is the case that left a valley with no names.
// ---------------------------------------------------------------------------

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

function valleyScene() {
  const O = { lat: 62.56, lon: 7.70 };
  const kx = 111320 * Math.cos(O.lat * geo.DEG), ky = 110540;
  const toXY = (lat, lon) => ({ x: (lon - O.lon) * kx, y: (lat - O.lat) * ky });
  const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
  const rand = rng(7);

  // horns on the crests of both walls (set back from the edge, a top would
  // be hidden by the wall itself — that is the brute-force check's business)
  const tops = [];
  for (const side of [-1, 1]) {
    for (let y = -6000; y <= 6000; y += 3000) {
      tops.push({ x: side * (1750 + rand() * 100), y: y + rand() * 600, h: 1300 + rand() * 250 });
    }
  }
  // an unnamed horn, and knolls on the valley floor: A stands in the open,
  // B hides behind A, C is below the skyline but in front of it (traced)
  const unnamedHorn = { x: -1780, y: 1500, h: 1500 };
  tops.push(unnamedHorn);
  const knolls = [
    { name: 'Knoll A', x: 0, y: 1200, h: 300, r: 350 },
    { name: 'Knoll B', x: 60, y: 2600, h: 250, r: 350 },
    { name: 'Knoll C', x: -420, y: 2000, h: 200, r: 300 },
  ];
  // the giants beyond
  const giants = [];
  while (giants.length < 320) {
    const x = (rand() * 2 - 1) * 45000, y = (rand() * 2 - 1) * 45000;
    if (Math.abs(x) < 4000 || Math.hypot(x, y) > 44000) continue;
    giants.push({ x, y, h: 1600 + rand() * 700 });
  }
  const CELL = 5000;
  const grid = new Map();
  for (const g of giants) {
    const k = `${Math.floor(g.x / CELL)},${Math.floor(g.y / CELL)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(g);
  }
  const wall = (x) => {
    const a = Math.abs(x);
    return a < 600 ? 10 : a < 1800 ? 10 + (a - 600) / 1200 * 1090 : 1100;
  };
  const elevXY = (x, y) => {
    let e = wall(x);
    for (const k of knolls) {
      const r = Math.hypot(x - k.x, y - k.y);
      if (r < k.r) e = Math.max(e, 10 + (k.h - 10) * (1 - r / k.r));
    }
    for (const t of tops) {
      const r = Math.hypot(x - t.x, y - t.y);
      if (r < 450) e = Math.max(e, 1100 + (t.h - 1100) * (1 - r / 450));
    }
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const g of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        const r = Math.hypot(x - g.x, y - g.y);
        if (r < 2500) e = Math.max(e, 1100 + (g.h - 1100) * (1 - r / 2500));
      }
    }
    return e;
  };
  const elev = (lat, lon) => { const p = toXY(lat, lon); return elevXY(p.x, p.y); };
  let samples = 0;
  const store = {
    trySample: (lat, lon) => { samples++; return elev(lat, lon); },
    ensure: async () => {},
    sample: async (lat, lon) => elev(lat, lon),
  };
  const raw = [
    ...tops.map((t, i) => ({ id: 100 + i, ...toLL(t.x, t.y), name: t === unnamedHorn ? null : `Wall top ${i + 1}`, ele: Math.round(t.h), tags: {} })),
    ...knolls.map((k, i) => ({ id: 50 + i, ...toLL(k.x, k.y), name: k.name, ele: k.h, tags: {} })),
    ...giants.map((g, i) => ({ id: 1000 + i, ...toLL(g.x, g.y), name: `Giant ${i + 1}`, ele: Math.round(g.h), tags: {} })),
  ];
  return { O, store, raw, elev, samples: () => samples };
}

/** Brute force: march finely toward the summit and see if anything rises above it. */
function bruteMargin(elev, h, p) {
  const target = apparentAngle(p.eleGeom, h.obsElev, p.dist);
  let worst = -Infinity;
  for (let d = 50; d < p.dist - 400; d += 25) {
    const q = geo.destPoint(h.lat, h.lon, d, p.az);
    worst = Math.max(worst, apparentAngle(elev(q.lat, q.lon), h.obsElev, d) - target);
  }
  return worst;          // > 0.06: hidden (the same tolerance isPeakVisible allows)
}

console.log('annotatePeaks — a valley floor among the giants (Romsdalen-like)');
{
  const S = valleyScene();
  const h = await computeHorizon(S.store, S.O.lat, S.O.lon, 50000, { fast: true });
  const before = S.samples();
  const vis = await annotatePeaks(S.raw, S.store, h, { includeUnnamed: false });
  const traced = S.samples() - before;
  // Which horns can really be seen from the floor (a low one close under
  // its wall hides behind its own flank, as it would in life)?
  const geomOf = (p0) => {
    const dist = geo.haversine(h.lat, h.lon, p0.lat, p0.lon);
    return { ...p0, dist, eleGeom: Math.max(p0.ele, S.elev(p0.lat, p0.lon)), az: geo.bearing(h.lat, h.lon, p0.lat, p0.lon) };
  };
  const horns = S.raw.filter(p => p.name?.startsWith('Wall top'));
  const seen = horns.filter(p0 => bruteMargin(S.elev, h, geomOf(p0)) <= 0.06).map(p => p.name).sort();
  const shownHorns = vis.filter(p => p.name.startsWith('Wall top')).map(p => p.name).sort();
  ok(horns.length === 10 && seen.length >= 8, `${seen.length} of the 10 horns on the walls can be seen from the floor`);
  eq(shownHorns, seen, `every one of them is named (${shownHorns.length})`);
  ok(S.raw.filter(p => p.name?.startsWith('Giant')).length > 140,
    'there are more than 140 higher mountains around — the old cap would have tested only those');
  ok(!vis.some(p => p.name == null), 'unnamed tops are left out unless asked for');

  // Every verdict agrees with a brute-force line of sight (borderline aside).
  const all = await annotatePeaks(S.raw, S.store, h, { includeUnnamed: false, maxTrace: Infinity });
  const shown = new Set(all.map(p => p.id));
  let disagree = 0, borderline = 0, checked = 0;
  // annotate's own candidate list, rebuilt: every named peak in range
  for (const p0 of S.raw) {
    if (!p0.name) continue;
    const dist = geo.haversine(h.lat, h.lon, p0.lat, p0.lon);
    if (dist < 150 || dist > h.maxDist) continue;
    const eleGeom = Math.max(p0.ele, S.elev(p0.lat, p0.lon));
    const p = { ...p0, dist, eleGeom, az: geo.bearing(h.lat, h.lon, p0.lat, p0.lon) };
    const m = bruteMargin(S.elev, h, p);
    checked++;
    if (Math.abs(m - 0.06) < 0.3) { borderline++; continue; }
    if ((m <= 0.06) !== shown.has(p.id)) disagree++;
  }
  eq(disagree, 0, `no summit is wrongly shown or hidden (${checked} checked, ${borderline} within 0.3° of the line left out)`);
  ok(all.length >= vis.length, `${all.length} visible of ${checked} in range`);
  ok(traced < 50000, `the skyline shortcut keeps line-of-sight work small (${traced} terrain samples)`);

  const knoll = (n) => vis.some(p => p.name === `Knoll ${n}`);
  ok(knoll('A') && !knoll('B'), 'a knoll in the open is named; the one behind it is not');
  ok(knoll('C'), 'a knoll below the skyline but in front of it is traced and named');
  ok(traced > 0, `foreground tops were traced (${traced} terrain samples)`);

  const withUnnamed = await annotatePeaks(S.raw, S.store, h, { includeUnnamed: true });
  ok(withUnnamed.some(p => p.name == null), 'with unnamed asked for, the unnamed horn appears');

  // behindSkyline: a giant right behind the east wall, low in the sky.
  const hid = { az: 90, dist: 20000, angle: h.skyline[Math.round(90 / h.azStep)] - 1 };
  ok(behindSkyline(h, hid), 'a summit below the wall and beyond it is hidden without tracing');
  ok(!behindSkyline(h, { ...hid, dist: 1000 }), 'one in front of the wall is not ruled out');
  ok(!behindSkyline(h, { ...hid, angle: hid.angle + 0.95 }), 'nor one within 0.2° of the skyline');
}

console.log('annotatePeaks — a wide-open view names more than 140 summits');
{
  // From 1500 m above a plain of small cones every one of them can be seen.
  const O = { lat: 61.0, lon: 9.0 };
  const rand = rng(3);
  const cones = [];
  while (cones.length < 260) {
    const d = 2000 + rand() * 28000, az = rand() * 360;
    cones.push({ ...geo.destPoint(O.lat, O.lon, d, az), h: 200 + rand() * 300 });
  }
  const elev = (lat, lon) => {
    let e = 0;
    for (const c of cones) {
      const dy = (lat - c.lat) * 110540;
      if (Math.abs(dy) > 600) continue;
      const r = Math.hypot(dy, (lon - c.lon) * 111320 * Math.cos(lat * geo.DEG));
      if (r < 600) e = Math.max(e, c.h * (1 - r / 600));
    }
    return e;
  };
  const store = { trySample: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
  const h = await computeHorizon(store, O.lat, O.lon, 32000, { fast: true, eyeHeight: 1500 });
  const raw = cones.map((c, i) => ({ id: i, lat: c.lat, lon: c.lon, name: `Cone ${i}`, ele: Math.round(c.h), tags: {} }));
  const vis = await annotatePeaks(raw, store, h, { includeUnnamed: false });
  ok(vis.length > 140, `${vis.length} summits named — no longer capped at 140`);
  ok(vis.every(p => Number.isFinite(p.score) && Number.isFinite(p.relief)), 'every visible summit gets a label priority');
  ok(vis.every((p, i) => i === 0 || vis[i - 1].eleGeom >= p.eleGeom), 'returned highest first');
}

console.log('small tops (natural=hill)');
{
  const q = peakQuery(62.5, 7.7, 50000);
  ok(q.includes('node["natural"="hill"][~"^name'), 'named hills are asked for with the summits');
  const u = peakQuery(62.5, 7.7, 50000, { includeUnnamed: true });
  ok(u.includes('node["natural"="hill"][~"^name') && u.includes('.hills out body qt;'), 'with unnamed peaks: hills still named only');
  ok(!/natural"~"\^\(peak\|volcano\|hill/.test(u), 'unnamed hills are never asked for');

  const { impl } = fakeFetch({ 'a.test': async () => json({ elements: [
    { type: 'node', id: 1, lat: 62.5, lon: 7.7, tags: { natural: 'peak', name: 'Top' } },
    { type: 'node', id: 2, lat: 62.51, lon: 7.71, tags: { natural: 'hill', name: 'Knaus' } },
  ] }) });
  const ans = await fetchPeaks(62.5, 7.7, 30000, undefined, { endpoints: ['https://a.test/api/interpreter'], fetchImpl: impl });
  eq(ans.peaks.map(p => p.kind), ['peak', 'hill'], 'each answer says which is a summit and which a small top');

  // Two tops seen alike from a plain: the hill can be switched off, and
  // yields to the summit for a label.
  const O = { lat: 61, lon: 9 };
  const a = geo.destPoint(O.lat, O.lon, 3000, 10), b = geo.destPoint(O.lat, O.lon, 3000, 30);
  const cone = (c, h) => (lat, lon) => {
    const r = geo.haversine(lat, lon, c.lat, c.lon);
    return r < 500 ? h * (1 - r / 500) : 0;
  };
  const e1 = cone(a, 300), e2 = cone(b, 300);
  const elev = (la, lo) => Math.max(e1(la, lo), e2(la, lo));
  const store = { trySample: elev, ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };
  const h = await computeHorizon(store, O.lat, O.lon, 10000, { fast: true });
  const raw = [
    { id: 1, kind: 'peak', ...a, name: 'Summit', ele: 300, tags: {} },
    { id: 2, kind: 'hill', ...b, name: 'Knaus', ele: 300, tags: {} },
  ];
  const both = await annotatePeaks(raw, store, h);
  eq(both.map(p => p.name).sort(), ['Knaus', 'Summit'], 'both are named by default');
  const sc = Object.fromEntries(both.map(p => [p.name, p.score]));
  ok(sc.Summit > sc.Knaus, 'a summit outranks a small top of the same height');
  const noHills = await annotatePeaks(raw, store, h, { includeHills: false });
  eq(noHills.map(p => p.name), ['Summit'], 'with small tops switched off, only the summit');
}

console.log('PeakCache — summits and places kept apart');
{
  const storage = fakeCaches();
  const peaks = new PeakCache({ storage });
  const places = new PeakCache({ storage, kind: 'places' });
  const at = Date.now();
  await peaks.put({ lat: 62.5, lon: 7.7, radius: 60000, unnamed: false, at, source: 's', peaks: [{ id: 1 }] });
  await places.put({ lat: 62.5, lon: 7.7, radius: 60000, unnamed: false, at, source: 's', places: [{ id: 'n1' }, { id: 'w2' }] });
  const pk = await peaks.find({ lat: 62.5, lon: 7.7, radius: 50000 });
  const pl = await places.find({ lat: 62.5, lon: 7.7, radius: 50000 });
  eq([pk?.peaks?.length, pl?.places?.length], [1, 2], 'each kind finds its own answer in the shared store');
  eq([await peaks.count(), await places.count()], [1, 1], 'and counts only its own');
  ok(PeakCache.keyOf({ lat: 1, lon: 2, radius: 3, at: 4 }, 'places').includes('/places/'), 'place keys are marked as such');
  eq(PeakCache.parseKey(PeakCache.keyOf({ lat: 1, lon: 2, radius: 3, at: 4 }, 'places')), null, 'a place key is no summit key');
  const shifted = geo.destPoint(62.5, 7.7, 8000, 90);
  ok(await places.find({ ...shifted, radius: 50000 }) != null, 'an answer covers a view 8 km off');
  eq(await places.find({ ...shifted, radius: 50000, maxShift: 5000 }), null, '…unless it may not have moved that far');

  const old = fakeCaches();
  await old.open('skylinear-peaks-v1');
  await old.open('skylinear-peaks-v2');
  await old.open('skylinear-tiles-v1');
  old.keys = async () => [...old.stores.keys()];
  eq(await P.dropOldPeakCaches(old, 'skylinear-peaks-v2'), 1, 'the store from an older version is dropped');
  eq([...old.stores.keys()].sort(), ['skylinear-peaks-v2', 'skylinear-tiles-v1'], 'the current one and the terrain stay');
}

console.log(`\nPEAKS: ${pass} checks passed`);
