// SkylineAR names tests — the one question for an area's summits, small
// tops, towns and the names on the water, and reading its answer.
// Run from the project root:  node test/names.test.mjs
import assert from 'node:assert';

const { namesQuery, parseNames, fetchNames, AREA_REACH_M, NAMES_TIMEOUT_S, NAMES_TIMEOUT_UNNAMED_S, NAMES_MAXSIZE } = await import('../js/names.js');
const { PLACE_KINDS, PLACE_MARGIN_M } = await import('../js/placenames.js');
const { OverpassClient, BusyError, declaredTimeoutMs, OVERPASS_POLICY } = await import('../js/overpass.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);

/** The radius one line of a question asks for. */
const radiusIn = (q, sel) => {
  const line = q.split('\n').find(l => l.trim().startsWith(sel));
  return Number(/around:(\d+),/.exec(line ?? '')?.[1]);
};

console.log('namesQuery — summits and places in one question');
{
  const q = namesQuery(62.6, 7.2, 60000);
  ok(q.startsWith(`[out:json][timeout:${NAMES_TIMEOUT_S}][maxsize:${NAMES_MAXSIZE}];`), 'a short declared run time and a modest size, so a busy server admits it sooner');
  ok(NAMES_TIMEOUT_S <= 25 && NAMES_MAXSIZE <= 256 * 1024 * 1024, '25 s and 256 MiB: well under the server’s defaults (180 s, 512 MiB)');
  ok(q.includes('node["natural"="peak"][~"^name(:[A-Za-z_-]+)?$"~"."](around:60000,62.60000,7.20000)'), 'named summits, by any name key, in the whole circle');
  ok(q.includes('node["natural"="volcano"][~"^name') && q.includes('node["natural"="hill"][~"^name'), 'volcanoes and named small tops with them');
  eq(radiusIn(q, 'node["place"="town"]'), 60000, 'towns: the whole circle');
  eq(radiusIn(q, 'node["place"="village"]'), PLACE_KINDS.village.showM + PLACE_MARGIN_M, 'villages: as far as they are shown (25 km), plus the margin');
  eq(radiusIn(q, 'node["place"="hamlet"]'), PLACE_KINDS.hamlet.showM + PLACE_MARGIN_M, 'hamlets: 8 km plus the margin');
  eq(radiusIn(q, 'node["place"="islet"]'), PLACE_KINDS.islet.showM + PLACE_MARGIN_M, 'islets: 8 km plus the margin');
  eq(radiusIn(q, 'node["natural"="cape"]'), PLACE_KINDS.cape.showM + PLACE_MARGIN_M, 'headlands: 15 km plus the margin');
  eq(radiusIn(q, 'way["place"="island"]'), AREA_REACH_M, 'outlines (the costly part) only to 40 km');
  ok(q.includes('relation["natural"="bay"]') && q.includes('way["natural"="strait"]'), 'fjords and sounds as outlines too');
  ok(/\.n out body qt;\s*\(/.test(q) && /\.wr out tags center qt;\s*$/.test(q), 'nodes with positions; outlines by their middle only');
  ok(!/out body qt\s+\d/.test(q), 'no cap on the named: every one comes back');
  eq(q.match(/\[out:json\]/g).length, 1, 'one question, not two');

  eq(radiusIn(namesQuery(62, 7, 250000), 'node["natural"="peak"]'), 100000, 'the circle is capped at 100 km');
  const small = namesQuery(62.6, 7.2, 20000);
  eq([radiusIn(small, 'node["place"="village"]'), radiusIn(small, 'way["place"="island"]')], [20000, 20000], 'no part reaches past a small circle');
}

console.log('namesQuery — without places, and with unnamed summits');
{
  const q = namesQuery(62.6, 7.2, 60000, { places: false });
  ok(!q.includes('"place"') && !q.includes('->.wr'), 'places switched off: not asked for');
  ok(/\.n out body qt;\s*$/.test(q), 'summits only');

  const u = namesQuery(62.6, 7.2, 50000, { unnamed: true, unnamedCap: 3000 });
  eq(declaredTimeoutMs(u), NAMES_TIMEOUT_UNNAMED_S * 1000, 'with unnamed summits a little longer run time is declared');
  ok(u.includes('->.all;') && u.includes('node.all[~"^name'), 'all tops, then the named among them');
  ok(u.includes('(.all; - .named;)->.unnamed;'), 'unnamed = all minus named');
  ok(/\.n out body qt;/.test(u) && /\.unnamed out body qt 3000;\s*$/.test(u), 'the named come back complete; only the unnamed are capped');
  ok(u.includes('node["natural"="hill"][~"^name'), 'small tops still named only');
  ok(!/natural"~"\^\(peak\|volcano\|hill/.test(u), 'unnamed small tops are never asked for');
  ok(u.includes('node["place"="town"]'), 'places in the same question');
}

console.log('namesQuery — with a summit pack: only what it lacks');
{
  const q = namesQuery(62.6, 7.2, 60000, { summits: 'none' });
  ok(!q.includes('"natural"="peak"') && !q.includes('"natural"="hill"') && !q.includes('.unnamed'), 'places only: no summits asked for');
  ok(q.includes('node["place"="town"]') && q.includes('->.wr;'), 'towns and outlines as before');
  eq(declaredTimeoutMs(q), NAMES_TIMEOUT_S * 1000, 'the short run time');

  const u = namesQuery(62.6, 7.2, 60000, { summits: 'unnamed' });
  ok(u.includes('(.all; - .named;)->.unnamed;') && /\.unnamed out body qt 4000;\s*$/.test(u), 'unnamed tops only, capped');
  ok(!u.includes('  .named;') && !u.includes('node["natural"="hill"]'), 'not the named ones (the pack has them)');
  ok(u.includes('node["place"="town"]'), 'places with them');
  const uo = namesQuery(62.6, 7.2, 60000, { summits: 'unnamed', places: false });
  ok(!uo.includes('->.n;') && /\.unnamed out body qt 4000;\s*$/.test(uo), 'unnamed tops alone');
  let threw = false;
  try { namesQuery(62.6, 7.2, 60000, { summits: 'none', places: false }); } catch { threw = true; }
  ok(threw, 'nothing to ask for: no question');
  eq(namesQuery(62.6, 7.2, 60000, { summits: 'all' }), namesQuery(62.6, 7.2, 60000, { unnamed: true }), "'all' is the old unnamed: true");
  eq(namesQuery(62.6, 7.2, 60000, { summits: 'named' }), namesQuery(62.6, 7.2, 60000), "'named' is the default");
}

console.log('parseNames — one answer, split into summits and places');
{
  const { peaks, places } = parseNames({ elements: [
    { type: 'node', id: 1, lat: 62.55, lon: 7.75, tags: { natural: 'peak', name: 'Romsdalshornet', ele: '1550' } },
    { type: 'node', id: 2, lat: 62.51, lon: 7.71, tags: { natural: 'hill', name: 'Knaus' } },
    { type: 'node', id: 3, lat: 62.40, lon: 7.90, tags: { natural: 'volcano', 'name:en': 'Smoky' } },
    { type: 'node', id: 4, lat: 62.40, lon: 7.90, tags: { natural: 'peak' } },
    { type: 'node', id: 5, lat: 62.60, lon: 7.20, tags: { place: 'town', name: 'Åndalsnes', population: '2 300' } },
    { type: 'way', id: 6, center: { lat: 62.70, lon: 7.10 }, tags: { place: 'island', name: 'Sekken' } },
    { type: 'relation', id: 7, center: { lat: 62.65, lon: 7.00 }, tags: { natural: 'bay', bay: 'fjord', name: 'Romsdalsfjorden' } },
    { type: 'way', id: 8, center: { lat: 62.5, lon: 7.5 }, tags: { natural: 'peak', name: 'Not a node' } },
    { type: 'node', id: 9, tags: { natural: 'peak', name: 'Nowhere' } },
    { type: 'node', id: 10, lat: 62.6, lon: 7.2, tags: { amenity: 'pub', name: 'Puben' } },
  ] });
  eq(peaks.map(p => [p.id, p.kind, p.name]), [[1, 'peak', 'Romsdalshornet'], [2, 'hill', 'Knaus'], [3, 'peak', 'Smoky'], [4, 'peak', null]],
    'summits, small tops and volcanoes (unnamed kept for the unnamed setting)');
  eq(peaks[0].ele, 1550, 'heights read');
  eq(places.map(p => [p.id, p.kind]), [['n5', 'town'], ['w6', 'island'], ['r7', 'fjord']], 'towns, islands and fjords; nothing else');
  eq(parseNames(null), { peaks: [], places: [] }, 'no answer: nothing, and no error');
}

console.log('fetchNames — asked once, through the polite client');
{
  const sent = [];
  const fake = { ask: async (q) => { sent.push(q); return { source: 'a.test', json: { elements: [
    { type: 'node', id: 1, lat: 62.55, lon: 7.75, tags: { natural: 'peak', name: 'Top' } },
    { type: 'node', id: 2, lat: 62.60, lon: 7.20, tags: { place: 'village', name: 'Tunet' } },
  ] } }; } };
  const ans = await fetchNames(fake, { lat: 62.6, lon: 7.2, radius: 250000, unnamed: false, places: true });
  eq(sent.length, 1, 'one question for summits and places together');
  eq([ans.peaks.length, ans.places.length, ans.withPlaces, ans.source, ans.radius, ans.unnamed], [1, 1, true, 'a.test', 100000, false],
    'the answer says what it holds, where from, and the circle (capped) it covers');
  ok(Number.isFinite(ans.at), 'and when it came');
  const noPlaces = await fetchNames(fake, { lat: 62.6, lon: 7.2, radius: 60000, places: false });
  ok(!sent[1].includes('"place"') && noPlaces.withPlaces === false, 'with places off, the answer says it has none');

  const placesOnly = await fetchNames(fake, { lat: 62.6, lon: 7.2, radius: 60000, places: true, summits: 'none' });
  ok(!sent[2].includes('"natural"="peak"') && placesOnly.summits === 'none' && placesOnly.unnamed === false, 'a places-only question when the pack has the summits');
  const unnamedOnly = await fetchNames(fake, { lat: 62.6, lon: 7.2, radius: 60000, places: false, summits: 'unnamed' });
  ok(sent[3].includes('.unnamed out') && unnamedOnly.unnamed === true, 'an unnamed-tops question says it holds unnamed tops');

  const busy = { ask: async () => { throw new BusyError('waiting, as the name servers asked', 12345, { kind: 'resting' }); } };
  let e = null;
  try { await fetchNames(busy, { lat: 62.6, lon: 7.2, radius: 60000 }); } catch (err) { e = err; }
  ok(e instanceof BusyError && e.retryAt === 12345, 'a refusal comes through with when to try again');
}

console.log('the whole way: one request on a fake server');
{
  const calls = [];
  const client = new OverpassClient({ endpoints: ['https://a.test/api/interpreter'], storage: { getItem: () => null, setItem: () => {} },
    sleep: async () => {}, fetchImpl: async (url, o) => { calls.push(decodeURIComponent(o.body.slice(5))); return { ok: true, status: 200, json: async () => ({ elements: [] }) }; } });
  const ans = await fetchNames(client, { lat: 62.6, lon: 7.2, radius: 60000, places: true });
  eq([calls.length, ans.source], [1, 'a.test'], 'one request');
  eq(declaredTimeoutMs(calls[0]) + OVERPASS_POLICY.answerMarginMs, 45000, 'and its answer is waited for 45 s: 25 s run time, 15 s for a slot, and the transfer');
}

console.log(`\nNAMES: ${pass} checks passed`);
