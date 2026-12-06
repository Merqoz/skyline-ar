// Relay tests: the Cloudflare Worker in relay/worker.js, run under Node with
// every upstream replaced by a fake. Checks routing, validation, CORS, the
// aircraft fallback chain, the BarentsWatch sign-in and fleet caching, and
// that no secret can leak into an answer.
import assert from 'node:assert';

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);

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

console.log(`\nRELAY: ${pass} checks passed`);
