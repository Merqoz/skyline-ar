// Kartverket tests: the municipality boxes, the questions for mountain names,
// paging and splitting, reading the register's places as summits, and what
// happens when the services do not answer — against a stand-in for the two
// services, so nothing is fetched.
// Run from the project root:  node test/kartverket.test.mjs
import assert from 'node:assert';

const K = await import('../js/kartverket.js');
const geo = await import('../js/geo.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);

const ring = ([s, w, n, e]) => ({ type: 'Polygon', coordinates: [[[w, s], [w, n], [e, n], [e, s], [w, s]]] });

console.log('boxes and circles');
{
  const box = [62.0, 7.0, 63.0, 8.5];
  ok(K.circleMeetsBox({ lat: 62.5, lon: 7.5, radius: 1 }, box), 'a circle inside the box meets it');
  ok(K.circleMeetsBox({ lat: 62.5, lon: 8.9, radius: 25000 }, box), 'a circle centred 21 km east of it reaches it with a 25 km radius');
  ok(!K.circleMeetsBox({ lat: 62.5, lon: 8.9, radius: 15000 }, box), 'not with a 15 km one');
  const kv = new K.Kartverket({ fetchImpl: () => { throw new Error('no call expected'); } });
  ok(kv.touches({ lat: 62.57, lon: 7.69, radius: 60000 }), 'Romsdalen is in Norway');
  ok(!kv.touches({ lat: 46.5, lon: 8.0, radius: 60000 }), 'the Alps are not');
  ok(!kv.touches({ lat: 78.2, lon: 15.6, radius: 60000 }), 'nor Svalbard, whose names are not in this register');
}

console.log('the municipality list');
{
  const json = [
    { fylkesnummer: '15', fylkesnavn: 'Møre og Romsdal', kommuner: [
      { kommunenummer: '1539', kommunenavn: 'Rauma', avgrensningsboks: ring([62.05, 7.05, 62.75, 8.45]) },
      { kommunenummer: '1506', kommunenavn: 'Molde', avgrensningsboks: ring([62.55, 6.7, 63.05, 8.0]) },
    ] },
    { fylkesnummer: '34', kommuner: [
      // the pairs the other way round, [latitude, longitude]
      { kommunenummer: '3432', avgrensningsboks: { coordinates: [[[61.9, 8.3], [62.4, 8.3], [62.4, 9.1], [61.9, 9.1]]] } },
      { kommunenummer: 'x', avgrensningsboks: ring([1, 1, 2, 2]) },
      { kommunenummer: '3433' },
    ] },
  ];
  const list = K.parseMunicipalities(json);
  eq(list.map(m => m.knr), ['1539', '1506', '3432'], 'each municipality with a number and a box');
  eq(list[0].box, [62.05, 7.05, 62.75, 8.45], 'its box as [south, west, north, east]');
  eq(list[2].box, [61.9, 8.3, 62.4, 9.1], 'pairs given as latitude, longitude are turned round');
  eq(K.parseMunicipalities({ fylker: json }).length, 3, 'the counties under a key are read too');
  eq(K.parseMunicipalities(null), [], 'nothing from nothing');
}

console.log('the question');
{
  const u = new URL(K.stedUrl(['1539', '1506'], ['fjell', 'topp'], 3));
  eq(u.origin + u.pathname, 'https://api.kartverket.no/stedsnavn/v1/sted', 'the place search at the new address');
  eq(u.searchParams.getAll('knr'), ['1539', '1506'], 'one knr per municipality');
  eq(u.searchParams.getAll('navneobjekttype'), ['fjell', 'topp'], 'the kinds in lower case, as the service wants them');
  eq([u.searchParams.get('treffPerSide'), u.searchParams.get('side'), u.searchParams.get('utkoordsys')], ['500', '3', '4258'],
    '500 a page, the page asked for, in ETRS89');
  ok(u.searchParams.get('filtrer').split(',').includes('navn.stedsnavn.skrivemåte'), 'only the fields the app reads');
  ok(u.searchParams.get('filtrer').split(',').includes('metadata'), 'and the count, for the paging');
  eq(K.KV_SUMMIT_TYPES.length + K.KV_HILL_TYPES.length <= 10, true, 'every kind fits one question (10 at most)');
}

// Places as the service sends them (the fields asked for).
const place = (no, type, names, lat, lon, extra = {}) => ({
  stedsnummer: no, navneobjekttype: type, stedstatus: 'aktiv',
  representasjonspunkt: { nord: lat, 'øst': lon },
  stedsnavn: names.map(([v, status = 'hovednavn', spell = 'godkjent og prioritert', sprak = 'Norsk']) =>
    ({ skrivemåte: v, navnestatus: status, skrivemåtestatus: spell, språk: sprak })),
  ...extra,
});

console.log('places read as summits');
{
  const items = [
    place(801806, 'Fjell', [['Romsdalshornet']], 62.49131, 7.78588),
    place(436657, 'Topp', [['Smørbottfjellet'], ['Smørbottind', 'undernavn']], 62.62451, 7.67133),
    place(555001, 'Fjell', [['Gáisi', 'sidenavn', 'vedtatt', 'Nordsamisk'], ['Store Kjeisen'], ['Kjeisen', 'sidenavn', 'avslått']], 62.4, 7.5),
    place(555002, 'Høyde', [['Nebba']], 62.49899, 7.57613),
    place(555003, 'Fjell', [['Gamlefjellet', 'historisk']], 62.45, 7.6),
    place(555004, 'Fjell', [['Borte']], 62.46, 7.61, { stedstatus: 'historisk' }),
    place(801806, 'Fjell', [['Romsdalshornet']], 62.49131, 7.78588),
    place(555005, 'Fjell', [['Langt unna']], 64.0, 10.0),
    { stedsnummer: 555006, navneobjekttype: 'Fjell', stedsnavn: [{ skrivemåte: 'Uten punkt' }] },
  ];
  const area = { lat: 62.5, lon: 7.65, radius: 60000 };
  const peaks = K.parsePlaceNames(items, area);
  eq(peaks.map(p => p.name), ['Romsdalshornet', 'Smørbottfjellet', 'Store Kjeisen', 'Nebba'],
    'one summit per place in the circle; rejected, historical and placeless ones left out');
  const [horn, smor, kjeis, nebba] = peaks;
  eq([horn.id, horn.kind, horn.source, horn.ele, horn.lat, horn.lon], ['kv801806', 'peak', 'kartverket', null, 62.49131, 7.78588],
    'an id of its own, a summit, no height (the terrain gives it)');
  eq([smor.kind, smor.tags.alt_name, smor.tags.ssrType], ['peak', 'Smørbottind', 'topp'], 'a top is a summit; its sub-name goes along');
  eq([kjeis.name, kjeis.tags.alt_name], ['Store Kjeisen', 'Gáisi'], 'the main name first; the Sami one beside it; the rejected spelling dropped');
  eq([nebba.kind, nebba.tags.ssrType], ['hill', 'høyde'], 'a høyde is a small top');
  eq(K.parsePlaceNames(items).length, 5, 'with no circle given, every place in use (once)');
  eq(K.KV_TYPE_WORDS.fjell, 'a mountain', 'the kind in plain words, for the card');
}

// ---- a stand-in for the two services ----
const MUNIS = [
  { fylkesnummer: '15', kommuner: [] },
  { fylkesnummer: '99', kommuner: [] },
];
// 120 municipalities in a 12 × 10 grid around Romsdalen, 0.1° × 0.2° each.
for (let r = 0; r < 12; r++) {
  for (let c = 0; c < 10; c++) {
    const s = 61.9 + r * 0.1, w = 6.7 + c * 0.2;
    MUNIS[r < 6 ? 0 : 1].kommuner.push({ kommunenummer: String(5000 + r * 10 + c), avgrensningsboks: ring([s, w, s + 0.1, w + 0.2]) });
  }
}
const TYPES = [...K.KV_SUMMIT_TYPES, ...K.KV_HILL_TYPES];
function service({ perType = 4, failSted = 0, failMunis = false, hang = false } = {}) {
  const log = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    log.push(u);
    if (hang) {
      return new Promise((res, rej) => opts.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    }
    if (u.pathname.endsWith('/fylkerkommuner')) {
      if (failMunis) return new Response('down', { status: 503 });
      return Response.json(MUNIS);
    }
    if (failSted) return new Response('busy', { status: failSted });
    const knrs = u.searchParams.getAll('knr'), types = u.searchParams.getAll('navneobjekttype');
    const all = [];
    for (const k of knrs) {
      const n = Number(k) - 5000, r = Math.floor(n / 10), c = n % 10;
      for (const t of types) {
        for (let i = 0; i < perType; i++) {
          all.push(place(Number(k) * 100000 + TYPES.indexOf(t) * 10000 + i, t.replace(/^./, ch => ch.toUpperCase()),
            [[`${t} ${k}-${i}`]], 61.9 + r * 0.1 + 0.05, 6.7 + c * 0.2 + 0.1));
        }
      }
    }
    const per1 = Number(u.searchParams.get('treffPerSide')), side = Number(u.searchParams.get('side'));
    const from = (side - 1) * per1;
    return Response.json({ metadata: { totaltAntallTreff: all.length, side, treffPerSide: per1 }, navn: all.slice(from, from + per1) });
  };
  return { fetchImpl, log };
}
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const VIEW = { lat: 62.5, lon: 7.7, radius: 30000 };

console.log('asking the services');
{
  const svc = service();
  const storage = memory();
  const kv = new K.Kartverket({ fetchImpl: svc.fetchImpl, storage, now: () => 1e12 });
  const ans = await kv.summits(VIEW);
  const muniCalls = svc.log.filter(u => u.pathname.endsWith('/fylkerkommuner')).length;
  const sted = svc.log.filter(u => u.pathname.endsWith('/sted'));
  eq(muniCalls, 1, 'the municipality list is asked for once');
  const asked = sted.flatMap(u => u.searchParams.getAll('knr'));
  const reach = K.parseMunicipalities(MUNIS).filter(m => K.circleMeetsBox({ ...VIEW, radius: VIEW.radius + 1000 }, m.box)).map(m => m.knr);
  eq([...new Set(asked)].sort(), reach.sort(), `only the ${reach.length} municipalities whose box reaches the circle`);
  ok(sted.every(u => u.searchParams.getAll('knr').length <= 10), 'ten at most per question');
  ok(sted.every(u => u.searchParams.getAll('navneobjekttype').length === 7), 'every mountain kind in each question');
  ok(ans.peaks.length > 100 && ans.peaks.every(p => geo.haversine(VIEW.lat, VIEW.lon, p.lat, p.lon) <= VIEW.radius),
    `${ans.peaks.length} summits, all within the circle`);
  eq([ans.source, ans.unnamed, ans.withPlaces, ans.radius], ['Kartverket', false, false, 30000], 'an answer like the summit pack’s');
  eq(kv.calls, svc.log.length, `${kv.calls} calls in all`);

  const svc2 = service();
  const again = new K.Kartverket({ fetchImpl: svc2.fetchImpl, storage, now: () => 1e12 + 1000 });
  await again.summits(VIEW);
  eq(svc2.log.filter(u => u.pathname.endsWith('/fylkerkommuner')).length, 0, 'the list is kept: a new page does not ask again');
  const later = new K.Kartverket({ fetchImpl: service().fetchImpl, storage, now: () => 1e12 + K.MUNI_FRESH_MS + 1 });
  const before = later.calls;
  await later.municipalities();
  eq(later.calls - before, 1, 'after 90 days it is asked for again');

  const stale = new K.Kartverket({ fetchImpl: service({ failMunis: true }).fetchImpl, storage, now: () => 1e12 + 3 * K.MUNI_FRESH_MS });
  ok((await stale.municipalities()).length === 120, 'an old list still serves when a fresh one cannot be had');

  const svc3 = service();
  const none = new K.Kartverket({ fetchImpl: svc3.fetchImpl, storage: memory() });
  eq(await none.summits({ lat: 46.5, lon: 8.0, radius: 60000 }), null, 'outside Norway: no answer…');
  eq(svc3.log.length, 0, '…and nothing asked');
  eq(await none.summits({ lat: 60.0, lon: 30.5, radius: 20000 }), null, 'in Norway’s box but in no municipality’s: none either');
}

console.log('paging and splitting');
{
  const ten = Array.from({ length: 10 }, (_, i) => String(5000 + i));
  const svc = service({ perType: 20 });
  const kv = new K.Kartverket({ fetchImpl: svc.fetchImpl, storage: memory() });
  const got = await kv.places(ten, TYPES);
  eq(got.items.length, 1400, 'every place of ten municipalities (1 400)');
  eq(svc.log.map(u => u.searchParams.get('side')), ['1', '2', '3'], 'three pages of 500');
  ok(!got.short, 'none cut short');

  const big = service({ perType: 100 });
  const kv2 = new K.Kartverket({ fetchImpl: big.fetchImpl, storage: memory() });
  const all = await kv2.places(ten, TYPES);
  eq(all.items.length, 7000, 'a question with more than 5 000 is split, and nothing is lost (7 000)');
  eq(new Set(all.items.map(i => i.stedsnummer)).size, 7000, 'each place once');
  ok(big.log.slice(1).every(u => u.searchParams.getAll('knr').length === 5), 'into two halves of five municipalities');
  ok(!all.short, 'none cut short');

  const huge = service({ perType: 3000 });
  const kv3 = new K.Kartverket({ fetchImpl: huge.fetchImpl, storage: memory() });
  const two = await kv3.places(['5000'], ['fjell', 'topp']);
  ok(two.items.length === 6000 && !two.short, `one municipality with too many of two kinds is split by kind (${two.items.length})`);
  const over = service({ perType: 6000 });
  const one = await new K.Kartverket({ fetchImpl: over.fetchImpl, storage: memory() }).places(['5000'], ['fjell']);
  ok(one.short && one.items.length === 5000, 'what still overflows alone is cut at 5 000, and marked so');
  eq(over.log.length, 10, 'in ten pages');
}

console.log('when the services do not answer');
{
  const kv = new K.Kartverket({ fetchImpl: service({ failSted: 503 }).fetchImpl, storage: memory() });
  let err = null;
  try { await kv.summits(VIEW); } catch (e) { err = e; }
  ok(err instanceof K.KartverketError && err.message === 'HTTP 503', `a refusal is a KartverketError (${err?.message})`);
  const dead = new K.Kartverket({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, storage: memory() });
  err = null;
  try { await dead.summits(VIEW); } catch (e) { err = e; }
  eq(err?.message, 'Failed to fetch', 'no connection says so');
  const slow = new K.Kartverket({ fetchImpl: service({ hang: true }).fetchImpl, storage: memory(), timeoutMs: 600 });
  err = null;
  try { await slow.summits(VIEW); } catch (e) { err = e; }
  eq(err?.message, 'no answer in 1 s', 'one that never answers is given up on');
  const ac = new AbortController();
  const hung = new K.Kartverket({ fetchImpl: service({ hang: true }).fetchImpl, storage: memory(), timeoutMs: 5000 });
  const p = hung.summits(VIEW, { signal: ac.signal });
  ac.abort();
  err = null;
  try { await p; } catch (e) { err = e; }
  eq(err?.name, 'AbortError', 'a question no longer wanted stops');
}

console.log(`\nKARTVERKET: ${pass} checks passed`);
