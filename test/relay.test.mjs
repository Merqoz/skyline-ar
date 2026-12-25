// Relay tests: the Cloudflare Worker in relay/worker.js, run under Node with
// every upstream replaced by a fake. Checks routing, validation, CORS, the
// aircraft fallback chain, the BarentsWatch sign-in and fleet caching, the
// tracks of one ship or aircraft, and that no secret can leak into an answer.
import assert from 'node:assert';

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a})`);

// --- a fake internet -------------------------------------------------------------
let routes = [];
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, init });
  for (const [test, reply] of routes) if (test(u, init)) return reply(u, init);
  return new Response('not found', { status: 404 });
};
const on = (test, reply) => routes.push([test, reply]);
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fresh = 0;
const load = async () => (await import(`../relay/worker.js?fresh=${++fresh}`)).default;
const get = (worker, path, { env = {}, origin, method = 'GET' } = {}) => {
  const headers = origin ? { Origin: origin } : {};
  return worker.fetch(new Request(`https://relay.example.dev${path}`, { method, headers }), env, {});
};
const reset = () => { routes = []; calls.length = 0; };

const AC = (hex, extra = {}) => ({
  hex, flight: 'SAS4YR  ', r: 'LN-RRA', t: 'B738', lat: 62.6, lon: 7.8, alt_baro: 36000, alt_geom: 36350,
  gs: 452.1, track: 225.4, baro_rate: 0, seen_pos: 0.8, seen: 0.2, rssi: -12.3, mlat: [], tisb: [], ...extra,
});

console.log('relay — routes, validation and CORS');
{
  reset();
  const w = await load();
  let r = await get(w, '/');
  let b = await r.json();
  ok(r.status === 200 && b.ok === true && b.aircraft === true, 'the root says what the relay serves');
  eq(b.vessels, false, 'ships are off until BarentsWatch credentials are set');
  eq(r.headers.get('Access-Control-Allow-Origin'), '*', 'any page may use it by default');

  r = await get(w, '/', { env: { BW_CLIENT_ID: 'id', BW_CLIENT_SECRET: 's3cr3t' } });
  eq((await r.json()).vessels, true, 'and on once they are');

  r = await get(w, '/aircraft', { method: 'OPTIONS' });
  ok(r.status === 204 && r.headers.get('Access-Control-Allow-Methods').includes('GET'), 'the CORS preflight is answered');
  eq((await get(w, '/aircraft?lat=62&lon=7', { method: 'POST' })).status, 405, 'anything but GET is refused');
  eq((await get(w, '/aircraft?lat=62')).status, 400, 'a missing longitude is refused');
  eq((await get(w, '/aircraft?lat=62&lon=7&km=900')).status, 400, 'and so is a silly radius');
  eq((await get(w, '/aircraft?lat=95&lon=7')).status, 400, 'and an impossible latitude');
  eq((await get(w, '/nowhere')).status, 404, 'unknown paths are 404');
  ok(calls.length === 0, 'none of that reached the internet');

  const env = { ALLOW_ORIGIN: 'https://me.github.io, https://skyline.example.org/' };
  r = await get(w, '/', { env, origin: 'https://evil.example' });
  eq(r.status, 403, 'ALLOW_ORIGIN refuses other sites');
  ok(r.headers.get('Access-Control-Allow-Origin') === 'https://evil.example' &&
     /ALLOW_ORIGIN/.test((await r.json()).error), 'and the refused page can read why, so Settings can explain');
  eq((await get(w, '/aircraft?lat=62&lon=7', { env, origin: 'https://evil.example' })).status, 403,
     'the refusal comes before any data is fetched');
  ok(calls.length === 0, 'so a refused site costs no upstream request');
  r = await get(w, '/', { env, origin: 'https://skyline.example.org' });
  ok(r.status === 200 && r.headers.get('Access-Control-Allow-Origin') === 'https://skyline.example.org', 'and names the allowed one back');
  eq(r.headers.get('Vary'), 'Origin', 'with Vary: Origin so caches keep them apart');
  r = await get(w, '/', { env });
  ok(r.status === 200 && !r.headers.get('Access-Control-Allow-Origin'), 'a non-browser call gets no CORS header');
}

console.log('relay — aircraft');
{
  reset();
  const w = await load();
  on(u => u.includes('airplanes.live'), () => new Response('busy', { status: 503 }));
  on(u => u.includes('adsb.fi'), () => jsonRes({ ac: [AC('4ac9e1'), AC('478f21', { flight: 'NAX741', alt_baro: 'ground' })], now: 1733321234.5, total: 2 }));
  const r = await get(w, '/aircraft?lat=62.56612&lon=7.95041&km=50');
  const b = await r.json();
  eq(r.status, 200, 'answers when one feed is down');
  eq(b.source, 'adsb.fi', 'by falling back to the next feed');
  ok(calls[0].url === 'https://api.airplanes.live/v2/point/62.566/7.950/27', `asks the first feed with nautical miles (${calls[0].url.split('/').slice(-3).join('/')})`);
  ok(calls[1].url.startsWith('https://opendata.adsb.fi/api/v3/lat/62.566/lon/7.950/dist/27'), 'then the second, in its own dialect');
  eq(b.now, 1733321234500, 'readsb seconds become milliseconds');
  ok(Math.abs(b.served - Date.now()) < 2000, 'and every answer carries the relay’s own clock');
  eq(b.ac.length, 2, 'every aircraft comes through');
  ok(!('rssi' in b.ac[0]) && !('mlat' in b.ac[0]) && b.ac[0].alt_geom === 36350, 'with only the fields the app uses');
  eq(b.ac[1].alt_baro, 'ground', 'aircraft on the ground say so');
  eq(b.globe, 'https://globe.adsb.fi/', 'and the answer names where to see more');
  eq(r.headers.get('Cache-Control'), 'public, max-age=5', 'it may be cached for five seconds');

  const n = calls.length;
  await get(w, '/aircraft?lat=62.5662&lon=7.9504&km=50');
  eq(calls.length, n, 'a second viewer in the same spot is served from memory');

  reset();
  const w2 = await load();
  on(u => u.includes('airplanes.live'), () => { throw new DOMException('slow', 'TimeoutError'); });
  on(u => u.includes('adsb.fi'), () => new Response('x', { status: 429 }));
  on(u => u.includes('adsb.lol'), () => jsonRes({ nothing: true }));
  const bad = await get(w2, '/aircraft?lat=62&lon=7&km=20');
  const bb = await bad.json();
  eq(bad.status, 502, 'when every feed fails the relay says so');
  ok(bb.tried.join(' | ') === 'airplanes.live: timed out | adsb.fi: HTTP 429 | adsb.lol: unexpected answer', `and why: ${bb.tried.join(' | ')}`);
}

console.log('relay — ships (BarentsWatch)');
{
  reset();
  const w = await load();
  const none = await get(w, '/vessels?lat=62.56&lon=7.69&km=30');
  const nb = await none.json();
  ok(none.status === 501 && nb.configured === false, 'without credentials ships answer 501, configured: false');

  reset();
  const w2 = await load();
  const env = { BW_CLIENT_ID: 'me@example.org:skyline', BW_CLIENT_SECRET: 'p4ss-W0rd' };
  const now = Date.now();
  const iso = (agoS) => new Date(now - agoS * 1000).toISOString();
  const fleet = [
    { mmsi: 257000001, name: 'NEAR FERRY', latitude: 62.567, longitude: 7.80, speedOverGround: 12.1, courseOverGround: 88, trueHeading: 90, shipType: 60, navigationalStatus: 0, msgtime: iso(20) },
    { mmsi: 257000002, name: 'CLOSER TUG', latitude: 62.566, longitude: 7.90, speedOverGround: 0, courseOverGround: 360, trueHeading: 511, shipType: 52, navigationalStatus: 5, msgtime: iso(90) },
    { mmsi: 257000003, name: 'FAR AWAY', latitude: 70.0, longitude: 20.0, speedOverGround: 9, courseOverGround: 10, trueHeading: 10, shipType: 70, msgtime: iso(10) },
    { mmsi: 257000004, name: 'GHOST', latitude: 62.567, longitude: 7.85, speedOverGround: 3, courseOverGround: 10, trueHeading: 10, shipType: 30, msgtime: iso(3 * 3600) },
    { mmsi: 257000005, name: 'BROKEN', latitude: null, longitude: 7.85, msgtime: iso(5) },
  ];
  let tokens = 0, latest = 0;
  on(u => u === 'https://id.barentswatch.no/connect/token', (u, init) => {
    tokens++;
    const f = new URLSearchParams(init.body);
    const good = f.get('client_id') === env.BW_CLIENT_ID && f.get('client_secret') === env.BW_CLIENT_SECRET
      && f.get('scope') === 'ais' && f.get('grant_type') === 'client_credentials';
    return good ? jsonRes({ access_token: `tok${tokens}`, expires_in: 3600, token_type: 'Bearer' }) : jsonRes({ error: 'invalid_client' }, 400);
  });
  on(u => u === 'https://live.ais.barentswatch.no/v1/latest/combined', (u, init) => {
    latest++;
    return init.headers.Authorization?.startsWith('Bearer tok') ? jsonRes(fleet) : new Response('', { status: 401 });
  });

  let r = await get(w2, '/vessels?lat=62.566&lon=7.95&km=30', { env });
  let b = await r.json();
  eq(r.status, 200, 'with credentials ships are served');
  eq(tokens, 1, 'after one sign-in');
  const tokenCall = calls.find(c => c.url.includes('connect/token'));
  ok(tokenCall.init.method === 'POST' && tokenCall.init.headers['Content-Type'] === 'application/x-www-form-urlencoded', 'the sign-in is a form POST (OAuth client credentials)');
  eq(b.vessels.map(v => v.name).join(','), 'CLOSER TUG,NEAR FERRY', 'only ships within the radius, nearest first');
  ok(!b.vessels.some(v => v.name === 'GHOST'), 'a position three hours old is not "where it is"');
  const tug = b.vessels[0];
  ok(tug.lat === 62.566 && tug.sog === 0 && tug.hdg === 511 && tug.nav === 5 && tug.type === 52, 'fields arrive under short names, AIS sentinels intact');
  ok(!JSON.stringify(b).includes('p4ss') && !JSON.stringify(b).includes('tok1'), 'no secret or token ever reaches the answer');

  await get(w2, '/vessels?lat=62.0&lon=6.0&km=50', { env });
  ok(tokens === 1 && latest === 1, 'a second area within 20 s reuses the fleet and the token');

  // An expired token: the fleet is refetched, the 401 renews the sign-in once.
  const realNow = Date.now;
  Date.now = () => realNow() + 25000;
  fleet[0].msgtime = new Date(Date.now() - 5000).toISOString();
  let revoked = true;
  routes.unshift([u => u.includes('latest/combined') && revoked, () => { revoked = false; latest++; return new Response('', { status: 401 }); }]);
  r = await get(w2, '/vessels?lat=62.566&lon=7.95&km=30', { env });
  Date.now = realNow;
  eq(r.status, 200, 'a revoked token is renewed and the request retried');
  eq(tokens, 2, 'with exactly one fresh sign-in');

  reset();
  const w3 = await load();
  on(u => u.includes('connect/token'), () => jsonRes({ error: 'invalid_client' }, 400));
  r = await get(w3, '/vessels?lat=62.566&lon=7.95&km=30', { env: { BW_CLIENT_ID: 'x', BW_CLIENT_SECRET: 'wrong-secret' } });
  b = await r.json();
  ok(r.status === 502 && /refused the client id or secret/.test(b.error), `wrong credentials are explained: “${b.error}”`);
  ok(!JSON.stringify(b).includes('wrong-secret'), 'without repeating the secret');
}

console.log('relay — where a ship has been (BarentsWatch historic AIS)');
{
  reset();
  const w = await load();
  const none = await get(w, '/vessels/track?mmsi=259139000');
  ok(none.status === 501 && (await none.json()).configured === false, 'without credentials a ship’s track answers 501, configured: false');
  const env = { BW_CLIENT_ID: 'me@example.org:skyline', BW_CLIENT_SECRET: 'p4ss-W0rd' };
  eq((await get(w, '/vessels/track?mmsi=25913', { env })).status, 400, 'an MMSI that is not nine digits is refused');
  eq((await get(w, '/vessels/track', { env })).status, 400, 'and so is none at all');
  ok(calls.length === 0, 'without asking anyone');

  const now = Date.now();
  const iso = (agoS) => new Date(now - agoS * 1000).toISOString().replace('Z', '+00:00');
  // Every 2 s for 40 minutes, handed over newest first, with a broken one.
  const reports = [];
  for (let s = 0; s <= 40 * 60; s += 2) {
    reports.push({ mmsi: 259139000, name: 'NORDLYS', latitude: 63.6 + s * 1e-5, longitude: 9.4 + s * 2e-5, courseOverGround: 249.7, speedOverGround: 14.2, msgtime: iso(s) });
  }
  reports.splice(100, 0, { mmsi: 259139000, latitude: null, longitude: 9.4, msgtime: iso(200) });
  let tokens = 0, asked = 0;
  on(u => u === 'https://id.barentswatch.no/connect/token', () => { tokens++; return jsonRes({ access_token: `tok${tokens}`, expires_in: 3600 }); });
  on(u => u === 'https://live.ais.barentswatch.no/v1/latest/combined', () => jsonRes([]));
  on(u => u.startsWith('https://historic.ais.barentswatch.no/v1/historic/tracks/259139000/'), (u, init) => {
    asked++;
    return init.headers.Authorization === 'Bearer tok1' ? jsonRes(reports) : new Response('', { status: 401 });
  });
  await get(w, '/vessels?lat=63.6&lon=9.4&km=30', { env });
  let r = await get(w, '/vessels/track?mmsi=259139000', { env });
  let b = await r.json();
  eq(r.status, 200, 'with credentials a ship’s track is served');
  eq(tokens, 1, 'on the same sign-in as the ship list');
  const ask = calls.find(c => c.url.includes('/historic/tracks/'));
  const [, from, to] = ask.url.match(/tracks\/259139000\/([^/]+)\/([^/]+)$/) ?? [];
  ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/.test(from) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/.test(to),
    `asked for a time span in BarentsWatch’s own spelling (${from} → ${to})`);
  near(Date.parse(to) - Date.parse(from), 35 * 60000, 1000, 'the last 35 minutes of it');
  ok(Math.abs(Date.parse(to) - now) < 3000, 'up to now');
  const p = b.points;
  ok(p.every((q, i) => i === 0 || q[0] > p[i - 1][0]), 'points come oldest first, whatever order they were sent in');
  ok(p.every((q, i) => i === 0 || q[0] - p[i - 1][0] >= 10000 || i === p.length - 1), 'reports two seconds apart are thinned to one every ten');
  eq(p.at(-1)[0], Date.parse(iso(0)), 'and the newest report is kept');
  ok(p[0][0] >= now - 35 * 60000 - 1000, 'nothing older than the span asked for');
  ok(p.every(q => q.length === 3 && Number.isFinite(q[1]) && Number.isFinite(q[2])), 'each a [time, lat, lon], the broken report left out');
  ok(p.length > 150 && p.length <= 240, `${p.length} points`);
  eq(b.mmsi, 259139000, 'the answer says whose track it is');
  ok(!JSON.stringify(b).includes('p4ss') && !JSON.stringify(b).includes('tok1'), 'no secret or token in it');
  eq(r.headers.get('Cache-Control'), 'public, max-age=60', 'it may be cached for a minute');

  await get(w, '/vessels/track?mmsi=259139000', { env });
  eq(asked, 1, 'the same ship asked for again within a minute comes from memory');

  on(u => u.includes('/historic/tracks/258000001/'), () => new Response('', { status: 404 }));
  r = await get(w, '/vessels/track?mmsi=258000001', { env });
  b = await r.json();
  ok(r.status === 200 && Array.isArray(b.points) && b.points.length === 0, 'a ship with no track is an empty one, not an error');
  on(u => u.includes('/historic/tracks/258000002/'), () => new Response('', { status: 200 }));
  r = await get(w, '/vessels/track?mmsi=258000002', { env });
  eq((await r.json()).points?.length, 0, 'and so is an empty answer');
  on(u => u.includes('/historic/tracks/258000004/'), () => new Response('bad date', { status: 400 }));
  on(u => u.endsWith('/historic/trackslast24hours/258000004'), () => jsonRes([
    { mmsi: 258000004, latitude: 63.1, longitude: 9.1, msgtime: iso(3 * 3600) },
    { mmsi: 258000004, latitude: 63.2, longitude: 9.2, msgtime: iso(600) },
    { mmsi: 258000004, latitude: 63.3, longitude: 9.3, msgtime: iso(60) },
  ]));
  r = await get(w, '/vessels/track?mmsi=258000004', { env });
  b = await r.json();
  ok(r.status === 200 && b.points.length === 2 && b.points[0][1] === 63.2, 'a refused time span falls back to the last 24 hours, cut to the last 35 minutes');
  // A span of a day's path: one of four six-hour questions.
  const spanTo = Math.floor(now / 60000) * 60000, spanFrom = spanTo - 6 * 3600000;
  const day = [];
  for (let s = 0; s <= 6 * 3600; s += 5) day.push({ mmsi: 259139000, latitude: 63 + s * 1e-5, longitude: 9 + s * 1e-5, msgtime: new Date(spanFrom + s * 1000).toISOString() });
  let spanAsked = null;
  routes.unshift([u => u.includes(`/historic/tracks/259139000/${new Date(spanFrom).toISOString().slice(0, 19)}`), (u) => { spanAsked = u; return jsonRes(day); }]);
  r = await get(w, `/vessels/track?mmsi=259139000&from=${spanFrom}&to=${spanTo}`, { env });
  b = await r.json();
  eq(r.status, 200, 'a six-hour span of a ship’s path is served');
  ok(spanAsked?.endsWith(`/259139000/${new Date(spanFrom).toISOString().slice(0, 19)}+00:00/${new Date(spanTo).toISOString().slice(0, 19)}+00:00`),
    'BarentsWatch is asked for exactly that span');
  ok(b.points.length >= 340 && b.points.length <= 400 && b.points.every((q, i) => i === 0 || q[0] - b.points[i - 1][0] >= 60000 || i === b.points.length - 1),
    `thinned to about one point a minute (${b.points.length})`);
  ok(b.span?.from === spanFrom && b.span?.to === spanTo, 'and the answer says which span it is (a relay from before spans would not)');
  eq((await get(w, `/vessels/track?mmsi=259139000&from=${spanTo}&to=${spanFrom}`, { env })).status, 400, 'a span that ends before it starts is refused');
  eq((await get(w, `/vessels/track?mmsi=259139000&from=${spanTo - 7 * 3600000}&to=${spanTo}`, { env })).status, 400, 'and one longer than six hours');
  eq((await get(w, `/vessels/track?mmsi=259139000&from=${now - 15 * 86400000}&to=${now - 15 * 86400000 + 3600000}`, { env })).status, 400, 'and one older than BarentsWatch keeps');
  on(u => u.includes('/historic/tracks/258000003/'), () => new Response('down', { status: 503 }));
  r = await get(w, '/vessels/track?mmsi=258000003', { env });
  b = await r.json();
  ok(r.status === 502 && /HTTP 503/.test(b.error), `a failing BarentsWatch is reported: “${b.error}”`);
}

console.log('relay — where an aircraft has been (OpenSky Network)');
{
  reset();
  const w = await load();
  const none = await get(w, '/aircraft/track?hex=4ac9e1');
  ok(none.status === 501 && (await none.json()).configured === false, 'without an OpenSky client an aircraft’s track answers 501, configured: false');
  const env = { OPENSKY_CLIENT_ID: 'kari-api-client', OPENSKY_CLIENT_SECRET: 'sky-S3cret' };
  let r = await get(w, '/', { env });
  let b = await r.json();
  ok(b.version >= 2 && b.tracks?.aircraft === true && b.tracks?.vessels === false, 'the root says which tracks it can give');
  eq((await get(w, '/aircraft/track?hex=~4ac9e', { env })).status, 400, 'a non-ICAO address is refused');
  eq((await get(w, '/aircraft/track?hex=zzzzzz', { env })).status, 400, 'and so is one that is not hex');
  ok(calls.length === 0, 'without asking anyone');

  const now = Date.now();
  const s = (agoMin) => Math.round((now - agoMin * 60000) / 1000);
  let tokens = 0, asked = 0;
  on(u => u.startsWith('https://auth.opensky-network.org/'), (u, init) => {
    tokens++;
    const f = new URLSearchParams(init.body);
    const good = f.get('client_id') === env.OPENSKY_CLIENT_ID && f.get('client_secret') === env.OPENSKY_CLIENT_SECRET
      && f.get('grant_type') === 'client_credentials';
    return good ? jsonRes({ access_token: `osn${tokens}`, expires_in: 1800 }) : jsonRes({ error: 'invalid_client' }, 401);
  });
  on(u => u === 'https://opensky-network.org/api/tracks/all?icao24=4ac9e1&time=0', (u, init) => {
    asked++;
    if (init.headers.Authorization !== 'Bearer osn1') return new Response('', { status: 401 });
    return jsonRes({
      icao24: '4ac9e1', callsign: 'SAS4YR  ', startTime: s(20), endTime: s(1),
      path: [
        [s(20), 60.19, 11.1, null, 190, true],
        [s(19), 60.15, 11.08, 350.4, 190, false],
        [s(15), 60.5, 10.2, 6200.6, 300, false],
        [s(10), 61.0, 9.0, 10668, 305, false],
        [s(6), 61.4, 8.1, 10668, 310, false],
        [s(3), 61.7, 7.4, 10972.8, 312, false],
        [s(1), 61.9, 7.0, 10972.8, 312, false],
      ],
    });
  });
  r = await get(w, '/aircraft/track?hex=4AC9E1', { env });
  b = await r.json();
  eq(r.status, 200, 'with a client an aircraft’s track is served');
  const signIn = calls.find(c => c.url.startsWith('https://auth.opensky-network.org/'));
  ok(signIn.init.method === 'POST' && /openid-connect\/token$/.test(signIn.url) && !new URLSearchParams(signIn.init.body).has('scope'),
    'after an OpenSky sign-in (OAuth client credentials)');
  eq(b.points.map(p => Math.round((now - p[0]) / 60000)).join(','), '10,6,3,1', 'the last eight minutes, from the waypoint just before them');
  ok(b.points.every(p => p.length === 5), 'each a [time, lat, lon, height, on the ground]');
  ok(b.points[0][3] === 10668 && b.points.at(-1)[3] === 10973, 'heights in whole metres');
  eq(b.hex, '4ac9e1', 'the answer says whose track it is');
  ok(!JSON.stringify(b).includes('S3cret') && !JSON.stringify(b).includes('osn1'), 'no secret or token in it');

  await get(w, '/aircraft/track?hex=4ac9e1', { env });
  eq(asked, 1, 'asked for again within a minute it comes from memory');
  r = await get(w, '/aircraft/track?hex=4ac9e1&whole=1', { env });
  b = await r.json();
  eq(b.points.length, 7, 'with whole=1, the whole flight: every waypoint since take-off');
  eq(b.whole, true, 'saying it is the whole flight');
  ok(b.points[0][4] === 1 && b.points[0][3] === null, 'starting on the runway');
  eq(asked, 1, 'from the same answer, so it costs no more credits');

  on(u => u.includes('icao24=478f21'), () => jsonRes({ icao24: '478f21', path: [[s(30), 60.19, 11.1, null, 0, true], [s(29), 60.19, 11.11, null, 90, true]] }));
  r = await get(w, '/aircraft/track?hex=478f21', { env });
  b = await r.json();
  ok(b.points.length === 1 && b.points[0][3] === null && b.points[0][4] === 1, 'a track that ended long ago leaves just its last waypoint, on the ground');
  on(u => u.includes('icao24=47a0b1'), () => new Response('', { status: 404 }));
  r = await get(w, '/aircraft/track?hex=47a0b1', { env });
  b = await r.json();
  ok(r.status === 200 && b.points.length === 0, 'no flight under way is an empty track, not an error');
  on(u => u.includes('icao24=4ca7e1'), () => new Response('', { status: 429, headers: { 'X-Rate-Limit-Retry-After-Seconds': '5400' } }));
  r = await get(w, '/aircraft/track?hex=4ca7e1', { env });
  b = await r.json();
  ok(r.status === 429 && b.retryAfter === 5400, `spent credits say how long to wait (${b.retryAfter} s)`);

  reset();
  const w2 = await load();
  on(u => u.startsWith('https://auth.opensky-network.org/'), () => jsonRes({ error: 'invalid_client' }, 401));
  r = await get(w2, '/aircraft/track?hex=4ac9e1', { env: { OPENSKY_CLIENT_ID: 'x', OPENSKY_CLIENT_SECRET: 'wrong-secret' } });
  b = await r.json();
  ok(r.status === 502 && /OpenSky refused/.test(b.error) && !JSON.stringify(b).includes('wrong-secret'), `a wrong OpenSky client is explained: “${b.error}”`);
}

console.log('relay — the northern lights (NOAA’s aurora forecast, cropped)');
{
  reset();
  const w = await load();
  // NOAA's whole Earth: the chance is the latitude's last two digits at 0–9° E, 0 elsewhere
  const coordinates = [];
  for (let lon = 0; lon < 360; lon++) for (let lat = -90; lat <= 90; lat++) coordinates.push([lon, lat, lon < 10 ? Math.abs(lat) % 100 : 0]);
  let asked = 0;
  on((u) => u === 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json',
    () => { asked++; return jsonRes({ 'Observation Time': '2026-12-25T20:00:00Z', 'Forecast Time': '2026-12-25T20:35:00Z', coordinates }); });
  let r = await get(w, '/aurora?lat=63.43&lon=10.40');
  let b = await r.json();
  const at = (lat, lon) => b.p[(lat - b.lat0) * b.nLon + ((((lon - b.lon0) % 360) + 360) % 360)];
  ok(r.status === 200 && b.ovation === 1 && b.forecast === '2026-12-25T20:35:00Z' && b.lat0 === 38 && b.nLat === 52 && b.nLon === 360,
    `Trondheim: 25° of latitude either way, all the way round (the 2600 km the app draws reach the pole) — ${b.nLat} × ${b.nLon}`);
  ok(at(70, 5) === 70 && at(63, 9) === 63 && at(70, 20) === 0 && b.p.length === b.nLat * b.nLon, 'the chances, where NOAA put them');
  ok(JSON.stringify(b).length < 60000 && r.headers.get('Access-Control-Allow-Origin') === '*', `a fraction of NOAA’s size (${(JSON.stringify(b).length / 1000).toFixed(0)} kB), readable by any page`);
  r = await get(w, '/aurora?lat=40.42&lon=-3.70');
  b = await r.json();
  ok(b.nLon < 360 && b.lon0 < -3 && b.lon0 + b.nLon > -3 && b.lat0 === 15, `Madrid: a narrower stretch (${b.nLon}° of longitude from ${b.lon0}°)`);
  eq(asked, 1, 'NOAA asked once for both: its forecast is reused for four minutes');
  eq((await get(w, '/aurora?lat=63')).status, 400, 'a missing longitude is refused');
  b = await (await get(w, '/')).json();
  ok(b.aurora === true && b.version >= 4, 'the root says it serves the northern lights');
  reset();
  const w2 = await load();
  on((u) => u.startsWith('https://services.swpc.noaa.gov/'), () => new Response('down', { status: 503 }));
  r = await get(w2, '/aurora?lat=63.43&lon=10.40');
  b = await r.json();
  ok(r.status === 502 && /NOAA answered HTTP 503/.test(b.error), `NOAA down: said so (“${b.error}”)`);
}

console.log(`\nRELAY: ${pass} checks passed`);
