// Live-traffic tests: reading the two feeds, moving targets between updates,
// placing them against the terrain, the polling feed's behaviour, and the
// trails: remembered live, and started from where each one was before.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const geo = await import('../js/geo.js');
const T = await import('../js/traffic.js');
const { computeHorizon, apparentAngle } = await import('../js/horizon.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${typeof a === 'number' ? a.toFixed(3) : a}, want ${b}±${tol})`);
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);

console.log('traffic.js — the relay address');
{
  eq(T.relayBase(' skyline-traffic.me.workers.dev/ '), 'https://skyline-traffic.me.workers.dev', 'a bare host gets https and loses its slash');
  eq(T.relayBase('https://relay.example.org/traffic/'), 'https://relay.example.org/traffic', 'a path is kept');
  eq(T.relayBase('https://relay.example.org/?x=1#y'), 'https://relay.example.org', 'query and fragment are dropped');
  eq(T.relayBase('http://relay.example.org'), null, 'plain http is refused (a secure page could not call it)');
  eq(T.relayBase('http://127.0.0.1:8099/relay'), 'http://127.0.0.1:8099/relay', 'except on this machine');
  eq(T.relayBase('/api/traffic/'), '/api/traffic', 'a relay on the same site is a path');
  eq(T.relayBase('not a url'), null, 'nonsense is refused');
  eq(T.relayBase(''), null, 'and empty means none');
}

console.log('traffic.js — reading aircraft (ADS-B)');
{
  const received = 1_800_000_000_000;
  const body = {
    source: 'airplanes.live', globe: 'https://globe.airplanes.live/',
    now: received - 2000, served: received - 100,
    ac: [
      { hex: '4AC9E1', flight: 'SAS4YR  ', r: 'LN-RRA', t: 'B738', desc: 'BOEING 737-800', category: 'A3',
        lat: 62.6, lon: 7.8, alt_baro: 36000, alt_geom: 36350, gs: 452, track: 225.4, geom_rate: -640, seen_pos: 1.5, dbFlags: 0 },
      { hex: '478f21', flight: 'NAX741', lat: 62.7, lon: 7.3, alt_baro: 'ground', alt_geom: 30, gs: 12, track: 90, seen_pos: 3 },
      { hex: '47a0b2', lat: 62.5, lon: 7.5, alt_baro: 2500, gs: 110, track: 10, seen_pos: 0, category: 'a7', dbFlags: 1, emergency: 'none' },
      { hex: 'dead01', lat: 62.5, lon: 7.5, alt_baro: 9000, seen_pos: 300 },
      { hex: 'nolat1', lon: 7.5, alt_baro: 9000 },
      { hex: '~2a0001', lat: 62.4, lon: 7.4, alt_baro: 1200, seen: 2 },
    ],
  };
  const a = T.normaliseAircraft(body, received);
  eq(a.length, 4, 'four usable aircraft; the stale and the position-less are dropped');
  const sas = a[0];
  eq(sas.id, 'a:4ac9e1', 'ids are lower-case ICAO hex');
  eq(sas.callsign, 'SAS4YR', 'callsigns lose their padding');
  near(sas.alt, 36350 * 0.3048, 0.01, 'GPS height is preferred, in metres');
  near(sas.speed, 452 * 0.514444, 0.01, 'ground speed in metres per second');
  near(sas.vrate, -640 * 0.00508, 1e-9, 'climb rate in metres per second');
  eq(sas.desc, 'Boeing 737-800', 'the type reads as words');
  eq(sas.at, received - 2000 - 1500, 'its fix time comes from the feed clock and the fix age');
  const gnd = a[1];
  ok(gnd.ground && gnd.alt === null, 'an aircraft on the ground has no airborne height');
  const heli = a[2];
  ok(heli.military && heli.category === 'A7' && heli.emergency === null, 'military flag and category read; "none" is no emergency');
  near(heli.alt, 2500 * 0.3048, 0.01, 'barometric altitude when that is all there is');
  eq(a[3].hex, '2a0001', 'non-ICAO addresses lose their ~');

  // A phone whose clock is three minutes fast must not fling aircraft ahead.
  const skewed = T.normaliseAircraft({ ...body, ac: [body.ac[0]] }, received + 180000);
  near(skewed[0].at, sas.at + 180000, 200, 'a fast phone clock is corrected using the relay’s time');
  eq(T.normaliseAircraft({ ac: [] }, received).length, 0, 'an empty sky is fine');
  eq(T.normaliseAircraft(null, received).length, 0, 'and so is a broken answer');
}

console.log('traffic.js — reading ships (AIS)');
{
  const received = Date.parse('2026-12-04T15:00:00Z');
  const body = {
    source: 'BarentsWatch', served: received - 50,
    vessels: [
      { mmsi: 257000001, name: 'MS FJORDLYS@@@', lat: 62.567, lon: 7.80, sog: 12.1, cog: 88, hdg: 90, type: 60, nav: 0, len: 110, dest: 'MOLDE', msgtime: '2026-12-04T14:59:40Z' },
      { mmsi: 257000002, name: 'KYSTFANGST', lat: 62.566, lon: 7.90, sog: 102.3, cog: 360, hdg: 511, type: 30, nav: 1, msgtime: '2026-12-04T14:58:00Z' },
      { mmsi: 257000003, name: 'OLD NEWS', lat: 62.5, lon: 7.9, sog: 3, cog: 10, msgtime: '2026-12-04T13:00:00Z' },
      { mmsi: null, name: 'NO ID', lat: 62.5, lon: 7.9, msgtime: '2026-12-04T14:59:00Z' },
    ],
  };
  const v = T.normaliseVessels(body, received);
  eq(v.length, 2, 'two usable ships; two hours old and missing MMSI are dropped');
  eq(v[0].name, 'MS Fjordlys', 'names lose AIS padding and shouting, but keep their MS');
  near(v[0].speed, 12.1 * 0.514444, 1e-9, 'speed over ground in metres per second');
  eq(v[0].track, 88, 'course over ground is the track');
  eq(v[0].destination, 'Molde', 'the destination reads as a word');
  ok(v[1].speed === null && v[1].heading === null && v[1].track === null, 'AIS “not available” values (102.3 kn, 360°, 511°) become unknowns');
  eq(T.shipTypeWords(60), 'Passenger ship', 'ship types in words');
  eq(T.shipTypeWords(30), 'Fishing vessel', 'including the special ones');
  eq(T.shipTypeWords(0), null, 'and none for "not available"');
  eq(T.navStatusWords(1), 'At anchor', 'navigational status in words');
  eq(T.aircraftCategoryWords('A7'), 'Helicopter', 'and aircraft categories');
  eq(T.trafficTitle({ kind: 'vessel', mmsi: 257000009, name: null }), 'MMSI 257000009', 'a ship without a name is called by its MMSI');
  eq(T.trafficTitle({ kind: 'aircraft', hex: '4ac9e1', callsign: null, reg: 'LN-RRA' }), 'LN-RRA', 'an aircraft without a callsign by its registration');
  eq(T.trafficTitle({ kind: 'aircraft', hex: '478d11', callsign: 'LNOOA', reg: 'LN-OOA' }), 'LN-OOA', 'a registration used as callsign is written as painted');
  eq(T.trafficTitle({ kind: 'aircraft', hex: '4ac9e1', callsign: 'SAS4YR', reg: 'LN-RRA' }), 'SAS4YR', 'an airline callsign is kept');
  eq(T.trafficKindWords({ kind: 'aircraft', desc: null, category: 'A7', type: 'EC35' }), 'Helicopter', 'and described by category when the type is unknown');
}

console.log('traffic.js — moving targets between updates');
{
  const plane = { kind: 'aircraft', lat: 62.5, lon: 7.5, alt: 3000, speed: 200, track: 90, vrate: 5, at: 1000 };
  const p = T.positionAt(plane, 11000);
  near(geo.haversine(62.5, 7.5, p.lat, p.lon), 2000, 1, 'ten seconds at 200 m/s is two kilometres');
  near(geo.bearing(62.5, 7.5, p.lat, p.lon), 90, 0.05, 'along its track');
  near(p.alt, 3050, 1e-9, 'climbing at its climb rate');
  const late = T.positionAt(plane, 1000 + 600000);
  near(geo.haversine(62.5, 7.5, late.lat, late.lon), 200 * T.FEEDS.aircraft.extrapolateS, 1, 'but never carried on for more than 45 s');
  near(late.alt, 3000 + 5 * 20, 1e-9, 'and its climb for no more than 20 s');
  const early = T.positionAt(plane, 0);
  ok(early.lat === 62.5 && early.lon === 7.5, 'a fix from the future is not run backwards');
  const parked = T.positionAt({ ...plane, ground: true }, 11000);
  ok(parked.lat === 62.5 && parked.lon === 7.5, 'aircraft on the ground are left where they are');
}

console.log('traffic.js — placing targets against the terrain');
{
  // A 1 000 m cone due north of the viewer at 10 km, flat sea elsewhere.
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const store = {
    trySample: (lat, lon) => {
      const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
      return r < 3000 ? 1000 * (1 - r / 3000) : 0;
    },
    ensure: async () => {},
  };
  const h = await computeHorizon(store, OBS.lat, OBS.lon, 40000, { fast: true });
  const at = (dist, az, alt, extra = {}) => {
    const p = geo.destPoint(OBS.lat, OBS.lon, dist, az);
    return { kind: 'aircraft', id: `a:${dist}${az}${alt}`, lat: p.lat, lon: p.lon, alt, speed: 0, track: 0, at: 0, ...extra };
  };
  const items = [
    at(20000, 0, 500),          // low, behind the cone
    at(20000, 0, 9000),         // high above it
    at(20000, 90, 300),         // low, but open sea to the east
    { ...at(15000, 0, 0), kind: 'vessel', alt: 0 },   // a ship behind the cone
    { ...at(15000, 90, 0), kind: 'vessel', alt: 0 },  // a ship in open water
    at(20, 0, 2),               // that is you
    at(90000, 45, 9000),        // beyond the computed world
    { ...at(8000, 200, null) }, // no altitude at all
  ];
  const placed = T.placeTraffic(items, h, 0, () => 0);
  eq(placed.length, 5, 'five placed: yourself, the far one and the height-less one are left out');
  const find = (dist, az, alt, kind = 'aircraft') => placed.find(p => p.kind === kind && Math.abs(p.dist - dist) < 5 && Math.abs(p.az - az) < 0.5 && (kind === 'vessel' || Math.abs(p.pos.alt - alt) < 1));
  ok(find(20000, 0, 500).hidden, 'a plane low behind the mountain is hidden');
  ok(!find(20000, 0, 9000).hidden, 'one high above it is in the open');
  ok(!find(20000, 90, 300).hidden, 'a low one over open sea is in the open');
  ok(find(15000, 0, 0, 'vessel').hidden, 'a ship behind the mountain is hidden');
  ok(!find(15000, 90, 0, 'vessel').hidden, 'a ship on open water is not');
  near(find(15000, 90, 0, 'vessel').pos.alt, T.VESSEL_SIGHT_M, 1e-9, 'ships are seen a few metres above the water');
  near(find(20000, 0, 9000).angle, apparentAngle(9000, h.obsElev, find(20000, 0, 9000).dist), 1e-9, 'elevation angles allow for the curve of the Earth');
  ok(placed.every((p, i) => i === 0 || p.dist <= placed[i - 1].dist), 'farthest first, so near targets draw on top');

  const lake = T.placeTraffic([{ ...at(5000, 90, 0), kind: 'vessel' }], h, 0, () => 123)[0];
  near(lake.pos.alt, 123 + T.VESSEL_SIGHT_M, 1e-9, 'a ship on a lake sits at the lake’s height');
  const shore = T.placeTraffic([{ ...at(5000, 90, 0), kind: 'vessel' }], h, 0, () => 18)[0];
  near(shore.pos.alt, T.VESSEL_SIGHT_M, 1e-9, 'but a blurred shoreline does not lift a ship off the sea');
}

console.log('traffic.js — the polling feed');
{
  // A fake clock and timers, and a fake relay.
  let clock = 1_800_000_000_000;
  const timers = new Map(); let nextId = 1;
  const fakeTimers = {
    set: (f, ms) => { const id = nextId++; timers.set(id, { f, due: clock + ms }); return id; },
    clear: (id) => timers.delete(id),
  };
  const runDue = async () => {
    for (const [id, t] of [...timers]) if (t.due <= clock) { timers.delete(id); await t.f(); }
  };
  const asked = [];
  let vesselsConfigured = false, failAircraft = false;
  const fetchImpl = async (url) => {
    asked.push(url);
    const u = new URL(url, 'https://relay.test');
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (failAircraft && u.pathname.endsWith('/aircraft')) throw new TypeError('Failed to fetch');
    if (u.pathname.endsWith('/aircraft')) {
      return reply(200, { source: 'airplanes.live', served: clock, now: clock, ac: [{ hex: 'abc123', lat: 62.6, lon: 7.9, alt_baro: 9000, gs: 300, track: 90, seen_pos: 1 }] });
    }
    if (u.pathname.endsWith('/vessels')) {
      return vesselsConfigured
        ? reply(200, { source: 'BarentsWatch', served: clock, vessels: [{ mmsi: 1, name: 'A', lat: 62.56, lon: 7.9, sog: 5, cog: 10, msgtime: new Date(clock).toISOString() }] })
        : reply(501, { error: 'Ships need a BarentsWatch AIS client on the relay.', configured: false });
    }
    if (u.pathname === '/' || u.pathname === '') return reply(200, { ok: true, aircraft: true, vessels: vesselsConfigured, version: 1 });
    return reply(404, {});
  };
  const feed = new T.TrafficFeed({ fetchImpl, now: () => clock, timers: fakeTimers });
  let changes = 0;
  feed.onChange = () => changes++;

  feed.configure({ relay: 'relay.example.dev', aircraft: true, vessels: true });
  feed.setArea(62.566, 7.95, 50);
  ok(asked.length === 0 && timers.size === 0, 'nothing is asked before a view is open');
  feed.start();
  await runDue();
  ok(asked.some(u => u === 'https://relay.example.dev/aircraft?lat=62.5660&lon=7.9500&km=50'), 'aircraft are asked for around the viewpoint, in km');
  eq(feed.state.aircraft.status, 'ok', 'the aircraft feed is live');
  eq(feed.state.aircraft.count, 1, 'with one aircraft');
  eq(feed.state.vessels.status, 'unconfigured', 'a relay without BarentsWatch says ships are not set up');
  eq(feed.items().length, 1, 'one target to draw');

  asked.length = 0;
  clock += 10000; await runDue();
  ok(asked.length === 1 && asked[0].includes('/aircraft'), 'aircraft are asked again after 10 s, ships are not pestered');

  // The relay goes away: back off, keep the last fix while it is fresh.
  failAircraft = true;
  clock += 10000; await runDue();
  eq(feed.state.aircraft.status, 'error', 'a failed ask is reported');
  ok(/check the address/.test(feed.state.aircraft.error), `in words: “${feed.state.aircraft.error}”`);
  eq(feed.state.aircraft.unreachable, true, 'and marked as no answer at all, not an answer with an error');
  eq(feed.items().length, 1, 'the last aircraft stays while its fix is fresh');
  const [{ due }] = [...timers.values()];
  ok(due - clock === 20000, 'and the next try backs off to 20 s');
  clock += 61000;
  eq(feed.items().length, 0, 'a minute later it is too old to draw');

  failAircraft = false;
  vesselsConfigured = true;
  const test = await feed.test();
  ok(test.ok && test.aircraft && test.vessels, 'the Test button reads what the relay can do');
  feed.retry();
  asked.length = 0;
  await runDue();
  ok(asked.some(u => u.includes('/vessels')), 'after a retry ships are asked for');
  eq(feed.state.vessels.status, 'ok', 'and arrive');
  eq(feed.state.aircraft.unreachable, false, 'a good answer clears the no-answer mark');
  eq(feed.items().length, 2, 'aircraft and ships together');

  // A short walk does not trigger a new ask; a long one does.
  asked.length = 0;
  feed.setArea(62.567, 7.951, 50);
  await runDue();
  eq(asked.length, 0, 'walking 100 m asks nothing new');
  const far = geo.destPoint(62.566, 7.95, 5000, 90);
  feed.setArea(far.lat, far.lon, 50);
  await runDue();
  eq(asked.length, 2, 'moving 5 km asks for both feeds at once');

  feed.pause();
  ok(timers.size === 0, 'a page in the background asks nothing');
  feed.resume();
  ok(timers.size === 2, 'and picks up again when it returns');

  feed.configure({ relay: 'relay.example.dev', aircraft: false, vessels: true });
  ok(feed.items().every(i => i.kind === 'vessel'), 'switching aircraft off removes them at once');
  eq(feed.state.aircraft.status, 'off', 'and says so');

  feed.stop();
  ok(timers.size === 0 && feed.items().length === 0, 'closing the view stops asking and forgets the traffic');
  ok(changes > 5, 'every change is announced to the app');

  const none = await new T.TrafficFeed({ fetchImpl }).test('');
  ok(!none.ok && /web address/.test(none.error), 'testing an empty address explains itself');
}

console.log('traffic.js — trails: remembering where each target has been');
{
  let clock = 1_800_000_000_000;
  const timers = new Map(); let nextId = 1;
  const fakeTimers = {
    set: (f, ms) => { const id = nextId++; timers.set(id, { f, due: clock + ms }); return id; },
    clear: (id) => timers.delete(id),
  };
  const runDue = async () => {
    for (const [id, t] of [...timers]) if (t.due <= clock) { timers.delete(id); await t.f(); }
  };
  // The plane flies 2 km east between asks and climbs; the ship lies at anchor.
  let leg = 0;
  const fetchImpl = async (url) => {
    const u = new URL(url, 'https://relay.test');
    const reply = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.pathname.endsWith('/aircraft')) {
      const p = geo.destPoint(63, 10, 2000 * leg, 90);
      return reply({ source: 'test', now: clock, served: clock, ac: [
        { hex: 'abc123', flight: 'TST1', lat: p.lat, lon: p.lon, alt_geom: 10000 + 300 * leg, gs: 400, track: 90, seen_pos: 0 },
      ] });
    }
    return reply({ source: 'test', served: clock, vessels: [
      { mmsi: 257000001, name: 'ANCHORED', lat: 63.1, lon: 10.1, sog: 0, cog: 360, hdg: 511, msgtime: new Date(clock).toISOString() },
    ] });
  };
  const feed = new T.TrafficFeed({ fetchImpl, now: () => clock, timers: fakeTimers });
  feed.configure({ relay: 'relay.test', aircraft: true, vessels: true });
  feed.setArea(63, 10, 50);
  feed.start();
  await runDue();
  eq(feed.trailOf('a:abc123')?.length, 1, 'a trail starts with the first report');
  eq(feed.trailOf('v:257000001')?.length, 1, 'for ships too');
  feed.retry();
  await runDue();
  eq(feed.trailOf('a:abc123').length, 1, 'the same report heard twice is one point, not two');

  for (let i = 1; i <= 45; i++) { clock += 10000; leg = i; await runDue(); }
  const tr = feed.trailOf('a:abc123');
  eq(tr.length, 40, 'forty reports are kept behind a plane, one every ten seconds');
  ok(tr[0].at >= clock - T.TRAIL.aircraft.keepS * 1000 && clock - tr[0].at >= 380000, `nothing older than about seven minutes (${(clock - tr[0].at) / 1000} s)`);
  ok(tr.every((p, i) => i === 0 || p.at > tr[i - 1].at), 'oldest first');
  near(geo.haversine(tr.at(-1).lat, tr.at(-1).lon, ...Object.values(geo.destPoint(63, 10, 90000, 90))), 0, 1, 'the newest point is the latest report');
  near(tr.at(-1).alt - tr.at(-2).alt, 300 * 0.3048, 0.01, 'each point keeps the height it was reported at');
  const ship = feed.trailOf('v:257000001');
  eq(ship.length, 1, 'a ship at anchor stays one point instead of piling up');
  ok(clock - ship[0].at < 31000, 'but that point is kept fresh, so it does not age away');

  // A burst of reports a second apart: the cap holds the trail to its length.
  const burst = Array.from({ length: 100 }, (_, i) => ({
    kind: 'aircraft', id: 'a:burst', lat: 63, lon: 10 + i * 0.01, alt: 5000, at: clock - 99000 + i * 1000,
  }));
  for (const b of burst) feed._record('aircraft', [b]);
  eq(feed.trailOf('a:burst').length, T.TRAIL.aircraft.max, `never more than ${T.TRAIL.aircraft.max} points`);

  feed.configure({ relay: 'relay.test', aircraft: false, vessels: true });
  ok(!feed.trailOf('a:abc123') && !feed.trailOf('a:burst') && feed.trailOf('v:257000001'),
    'switching aircraft off forgets their trails, not the ships’');
  feed.stop();
  eq(feed.trails.size, 0, 'closing the view forgets every trail');
}

console.log('traffic.js — trails: placed in the view like their targets');
{
  // The same 1 000 m cone due north at 10 km.
  const OBS = { lat: 63.0, lon: 10.0 };
  const CTR = geo.destPoint(OBS.lat, OBS.lon, 10000, 0);
  const store = {
    trySample: (lat, lon) => {
      const r = geo.haversine(lat, lon, CTR.lat, CTR.lon);
      return r < 3000 ? 1000 * (1 - r / 3000) : 0;
    },
    ensure: async () => {},
  };
  const h = await computeHorizon(store, OBS.lat, OBS.lon, 40000, { fast: true });
  // A plane at 600 m sweeping from the open north-east in behind the cone.
  const pt = (az, alt) => ({ ...geo.destPoint(OBS.lat, OBS.lon, 20000, az), alt, at: 0 });
  const behind = [pt(45, 600), pt(35, 600), pt(25, 600), pt(12, 600), pt(3, 600)];
  const now = { kind: 'aircraft', id: 'a:sweep', ...geo.destPoint(OBS.lat, OBS.lon, 20000, 0), alt: 600, speed: 0, track: 270, at: 0 };
  const [plane] = T.placeTraffic([now], h, 0, () => 0, () => behind);
  eq(plane.trail.length, behind.length, 'every reported point is placed');
  ok(!plane.trail[0].hidden, 'where it flew over open ground the line is in the open');
  ok(plane.trail.at(-1).hidden && plane.hidden, 'and where it went behind the mountain it is hidden, like the plane');
  near(plane.trail[0].az, geo.bearing(OBS.lat, OBS.lon, behind[0].lat, behind[0].lon), 1e-9, 'each point has its own direction');
  near(plane.trail[0].angle, apparentAngle(600, h.obsElev, plane.trail[0].dist), 1e-9, 'and its own elevation angle');

  const climbing = [pt(30, 300), pt(20, 9000)];
  const [c] = T.placeTraffic([{ ...now, id: 'a:climb' }], h, 0, () => 0, () => climbing);
  ok(c.trail[1].angle > c.trail[0].angle + 10, 'a plane’s trail keeps the heights it was reported at');

  const wake = [pt(80, null), pt(85, null)];
  const [s] = T.placeTraffic([{ ...now, kind: 'vessel', id: 'v:1', ...geo.destPoint(OBS.lat, OBS.lon, 20000, 90), alt: 0 }],
    h, 0, () => 0, () => wake);
  near(s.trail[0].angle, apparentAngle(T.VESSEL_SIGHT_M, h.obsElev, s.trail[0].dist), 1e-9, 'a ship’s trail lies on the water with it');

  const cached = behind[0].view;
  T.placeTraffic([now], h, 0, () => 0, () => behind);
  ok(behind[0].view === cached, 'from the same viewpoint a point is not worked out again');
  const moved = { ...h };
  T.placeTraffic([now], moved, 0, () => 0, () => behind);
  ok(behind[0].view !== cached, 'from a new viewpoint it is');
  eq(T.placeTraffic([now], h, 0, () => 0)[0].trail, null, 'with trails switched off a target carries none');
}

console.log('traffic.js — trails: read off a track from before the view opened');
{
  const now = 1_800_000_000_000;
  const V = T.TRAIL.vessels, A = T.TRAIL.aircraft;
  // A ferry steaming east at 6 m/s, reported every 5 s for the last 40 minutes.
  const at = (s) => ({ ...geo.destPoint(63, 10, 6 * s, 90), alt: null, at: now - 2400000 + s * 1000 });
  const ferry = Array.from({ length: 481 }, (_, i) => at(i * 5));
  const join = { ...at(2400), alt: 0 };                 // the first position heard live, now
  const back = T.trailBefore(ferry.slice(0, -1), join, { ...V, room: V.max - 1 }, now);
  eq(back.length, V.max - 1, 'a ship’s trail fills up to sixty points with the live one');
  ok(back.every((p, i) => i === 0 || p.at - back[i - 1].at === 30000) && join.at - back.at(-1).at === 30000,
    'one every thirty seconds, the pace of the live reports, right up to the first of them');
  ok(back.every(p => p.past === true), 'each marked as from before');
  near(geo.haversine(back[0].lat, back[0].lon, ...Object.values(geo.destPoint(63, 10, 6 * (2400 - 59 * 30), 90))), 0, 1,
    'each where the ship was at that moment');
  ok(now - back[0].at <= V.keepS * 1000, 'reaching back no further than half an hour');

  const anchored = ferry.map(p => ({ ...p, lat: 63, lon: 10 }));
  eq(T.trailBefore(anchored, { ...join, lat: 63, lon: 10 }, { ...V, room: 59 }, now).length, 0, 'a ship at anchor all along stays one point');

  // At the quay until ten minutes ago, then out along the fjord.
  const leaving = ferry.map(p => (p.at < now - 600000 ? { ...p, ...geo.destPoint(63, 10, 6 * 1800, 90) } : p));
  const left = T.trailBefore(leaving, join, { ...V, room: 59 }, now);
  eq(left.length, 20, 'ten minutes under way give twenty points, and the time at the quay none more');
  near(geo.haversine(left[0].lat, left[0].lon, ...Object.values(geo.destPoint(63, 10, 6 * 1800, 90))), 0, 1, 'the oldest at the quay');

  // An aircraft's waypoints (OpenSky): sparse where it flew straight and level.
  const wp = (agoS, km, alt, ground = false) => ({ ...geo.destPoint(63, 10, km * 1000, 45), alt, at: now - agoS * 1000, ground });
  const way = [wp(600, 0, 10668), wp(360, 50, 10668), wp(180, 90, 10973), wp(60, 120, 10973)];
  const head = { ...wp(0, 135, 11000), ground: undefined };
  const sky = T.trailBefore(way, head, { ...A, room: A.max - 1 }, now);
  eq(sky.length, A.max - 1, 'an aircraft’s trail fills up to forty points');
  ok(sky.every((p, i) => i === 0 || p.at - sky[i - 1].at === 10000), 'one every ten seconds, as live');
  const at360 = sky.find(p => p.at === now - 360000);
  near(geo.haversine(at360.lat, at360.lon, way[1].lat, way[1].lon), 0, 1, 'through each waypoint');
  near(sky.find(p => p.at === now - 270000).alt, (10668 + 10973) / 2, 0.01, 'climbing between them as it climbed');
  ok(now - sky[0].at === 390000, 'seven minutes back');

  const solo = T.trailBefore(way, null, { ...A, room: 5 }, now);
  ok(solo.length === 5 && solo.at(-1).at === way.at(-1).at, 'without a live point it starts from the track’s own last report');
  eq(T.trailBefore(way, head, { ...A, room: 0 }, now).length, 0, 'a full trail takes nothing');
  eq(T.trailBefore(way, { ...head, at: now - 900000 }, { ...A, room: 39 }, now).length, 0, 'nor anything newer than the live trail');
  eq(T.trailBefore([], head, { ...A, room: 39 }, now).length, 0, 'an empty track adds nothing');

  const read = T.readTrack({ served: now - 60000, points: [[now - 120000, 63, 10, 10668, 0], [now - 180000, 63.1, 10.1, null, 1], ['x', 1, 2], [now, 95, 10]] }, now);
  ok(read.length === 2 && read[0].at < read[1].at, 'a track from the relay is read oldest first, broken points left out');
  ok(read[0].ground && read[0].alt === null && !read[1].ground && read[1].alt === 10668, 'with its heights and whether it was on the ground');
  eq(read[1].at, now - 60000, 'on this phone’s clock when the relay’s is a minute behind');
}

console.log('traffic.js — trails: the feed asks the relay where each one was');
{
  let clock = 1_800_000_000_000;
  const timers = new Map(); let nextId = 1;
  const fakeTimers = {
    set: (f, ms) => { const id = nextId++; timers.set(id, { f, due: clock + ms }); return id; },
    clear: (id) => timers.delete(id),
  };
  const runDue = async () => {
    for (const [id, t] of [...timers]) if (t.due <= clock) { timers.delete(id); await t.f(); }
  };
  const settle = () => new Promise(r => setTimeout(r, 0));
  // Two ships, the near one ten kilometres out; a plane overhead at 9 000 m.
  const ships = [
    { mmsi: 257000002, name: 'FAR', lat: 63.3, lon: 10, sog: 10, cog: 90, msgtime: '' },
    { mmsi: 257000001, name: 'NEAR', lat: 63.09, lon: 10, sog: 10, cog: 90, msgtime: '' },
    { mmsi: 25, name: 'NO MMSI', lat: 63.05, lon: 10, sog: 0, cog: 0, msgtime: '' },
  ];
  const asked = [];
  let inFlight = 0, most = 0, trackReply = null, hold = null;
  const shipTrack = (lat) => ({
    source: 'BarentsWatch', served: clock,
    points: Array.from({ length: 200 }, (_, i) => [clock - (200 - i) * 10000, lat, 9.9 + i * 0.0005]),
  });
  const fetchImpl = async (url) => {
    asked.push(url);
    const u = new URL(url);
    const reply = (status, body, headers = {}) => ({ ok: status < 300, status, json: async () => body, headers });
    if (u.pathname.endsWith('/track')) {
      inFlight++; most = Math.max(most, inFlight);
      await settle();
      if (hold) await hold;
      inFlight--;
      if (trackReply) return trackReply(u);
      if (u.pathname.startsWith('/vessels')) return reply(200, shipTrack(Number(ships.find(v => `${v.mmsi}` === u.searchParams.get('mmsi')).lat)));
      return reply(200, { source: 'OpenSky Network', served: clock, points: [[clock - 300000, 62.8, 10, 9000, 0], [clock - 60000, 62.95, 10, 9100, 0]] });
    }
    if (u.pathname.endsWith('/aircraft')) {
      return reply(200, { source: 'test', now: clock, served: clock, ac: [
        { hex: 'abc123', flight: 'TST1', lat: 63, lon: 10, alt_geom: 30000, alt_baro: 29500, gs: 400, track: 0, seen_pos: 0 },
      ] });
    }
    return reply(200, { source: 'BarentsWatch', served: clock, vessels: ships.map(v => ({ ...v, msgtime: new Date(clock).toISOString() })) });
  };
  const feed = new T.TrafficFeed({ fetchImpl, now: () => clock, timers: fakeTimers });
  let changes = 0;
  feed.onChange = () => changes++;
  feed.configure({ relay: 'https://relay.test', aircraft: true, vessels: true, trails: true });
  feed.setArea(63, 10, 50);
  feed.start();
  await runDue();
  for (let i = 0; i < 20; i++) await settle();
  const tracks = asked.filter(u => u.includes('/track'));
  eq(tracks.length, 3, 'once both lists are in, each target with an id the relay can look up is asked about once');
  ok(tracks[0] === 'https://relay.test/aircraft/track?hex=abc123' || tracks[0].endsWith('mmsi=257000001'), `nearest first (${tracks[0].split('/').pop()})`);
  ok(tracks.indexOf('https://relay.test/vessels/track?mmsi=257000001') < tracks.indexOf('https://relay.test/vessels/track?mmsi=257000002'), 'the near ship before the far one');
  ok(!tracks.some(u => u.endsWith('mmsi=25')), 'a ship without a proper MMSI is not asked about');
  eq(most, 2, 'never more than two at a time');
  const near1 = feed.trailOf('v:257000001');
  eq(near1.length, T.TRAIL.vessels.max, 'a ship’s trail is full at once: sixty points');
  ok(near1.slice(0, -1).every(p => p.past) && !near1.at(-1).past, 'the live point last, where it was before ahead of it');
  eq(near1.from, 'BarentsWatch', 'the trail knows who told where it was before');
  const plane = feed.trailOf('a:abc123');
  ok(plane.length > 20 && plane[0].past, `an aircraft’s too (${plane.length} points)`);
  const ft = 0.3048;
  const p0 = plane.find(p => p.at === clock - 300000);
  near(p0.alt, 9000 + (30000 - 29500) * ft, 0.01, 'its barometric heights brought to the GPS height it flies at now');
  ok(changes > 0, 'and the view is told to draw them');

  asked.length = 0;
  clock += 30000; await runDue();
  for (let i = 0; i < 20; i++) await settle();
  ok(!asked.some(u => u.includes('/track')), 'the next reports ask about no one again');

  // A relay from before tracks: asked once, then never again for that kind.
  feed.stop();
  trackReply = (u) => (u.pathname.startsWith('/vessels')
    ? { ok: false, status: 404, json: async () => ({ error: 'Not found. Try /aircraft or /vessels.' }) }
    : { ok: false, status: 501, json: async () => ({ error: 'Aircraft tracks need an OpenSky API client on the relay.', configured: false }) });
  asked.length = 0;
  feed.start();
  await runDue();
  for (let i = 0; i < 20; i++) await settle();
  const again = asked.filter(u => u.includes('/track'));
  eq(again.length, 2, 'an old relay, or one without a client, is asked once for each kind');
  eq(feed.historyOff.vessels, 'old relay', 'ships: the relay is too old');
  eq(feed.historyOff.aircraft, 'no client', 'aircraft: no OpenSky client');
  eq(feed.trailOf('v:257000001').length, 1, 'and the trails start when the view opens, as they always did');
  eq(feed.state.vessels.status, 'ok', 'without troubling the traffic itself');
  feed.retry();
  for (let i = 0; i < 20; i++) await settle();
  ok(asked.filter(u => u.includes('/track')).length > 2, 'Test (a retry) asks again: the relay may have been updated');

  // Credits spent: hold off as long as asked.
  feed.stop();
  trackReply = () => ({ ok: false, status: 429, json: async () => ({ error: 'OpenSky has no credits left for now.', retryAfter: 1200 }) });
  feed.configure({ relay: 'https://relay.test', aircraft: true, vessels: false });
  asked.length = 0;
  feed.start();
  await runDue();
  for (let i = 0; i < 20; i++) await settle();
  eq(asked.filter(u => u.includes('/track')).length, 1, 'spent credits: asked once');
  clock += 600000; await runDue();
  for (let i = 0; i < 20; i++) await settle();
  eq(asked.filter(u => u.includes('/track')).length, 1, 'then not again for the twenty minutes it said');
  trackReply = null;
  clock += 620000; await runDue();
  for (let i = 0; i < 20; i++) await settle();
  eq(asked.filter(u => u.includes('/track')).length, 2, 'and once they are up, again');

  // Trails switched off: no one is asked about.
  feed.stop();
  feed.configure({ relay: 'https://relay.test', aircraft: true, vessels: true, trails: false });
  asked.length = 0;
  feed.start();
  await runDue();
  for (let i = 0; i < 20; i++) await settle();
  ok(!asked.some(u => u.includes('/track')), 'with trails switched off no past is asked for');
  feed.configure({ relay: 'https://relay.test', aircraft: true, vessels: true, trails: true });
  for (let i = 0; i < 20; i++) await settle();
  ok(asked.some(u => u.includes('/track')), 'switched on, it is');

  // An answer that arrives after the view was closed is dropped.
  feed.stop();
  let release;
  hold = new Promise(r => { release = r; });
  feed.configure({ relay: 'https://relay.test', aircraft: false, vessels: true, trails: true });
  feed.start();
  await runDue();
  for (let i = 0; i < 5; i++) await settle();
  feed.stop();
  release(); hold = null;
  for (let i = 0; i < 20; i++) await settle();
  eq(feed.trails.size, 0, 'an answer for a closed view is not put anywhere');
  eq(feed.historyBusy, 0, 'and nothing is left counted as asking');
}

console.log('traffic.js — the whole path, asked for on a card');
{
  const clock = Date.UTC(2026, 11, 14, 17, 40, 30);
  const asked = [];
  let inFlight = 0, most = 0, reply = null;
  const fetchImpl = async (url) => {
    asked.push(url);
    inFlight++; most = Math.max(most, inFlight);
    await new Promise(r => setTimeout(r, 0));
    inFlight--;
    const u = new URL(url);
    if (reply) return reply(u);
    if (u.pathname === '/vessels/track') {
      const from = Number(u.searchParams.get('from')), to = Number(u.searchParams.get('to'));
      const points = [];
      for (let t = from; t <= Math.min(to, clock); t += 60000) points.push([t, 63 + (t - from) / 1e9, 10 + (t - clock) / 1e8]);
      return { ok: true, status: 200, json: async () => ({ source: 'BarentsWatch', served: clock, points, span: { from, to } }) };
    }
    return { ok: true, status: 200, json: async () => ({ source: 'OpenSky Network', served: clock, whole: true,
      points: [[clock - 3 * 3600000, 60.19, 11.1, null, 1], [clock - 2.9 * 3600000, 60.3, 11, 3000, 0], [clock - 600000, 62.9, 10, 11000, 0]] }) };
  };
  const feed = new T.TrafficFeed({ fetchImpl, now: () => clock });
  feed.configure({ relay: 'https://relay.test', aircraft: true, vessels: true });
  const ship = { kind: 'vessel', id: 'v:257000001', mmsi: 257000001, lat: 63, lon: 10, at: clock };
  feed.trails.set(ship.id, [{ lat: 63.001, lon: 10.001, alt: 0, at: clock - 30000, past: true }, { lat: 63.002, lon: 10.002, alt: 0, at: clock + 1000 }]);
  const w = await feed.wholePath(ship);
  const spans = asked.map(u => new URL(u)).map(u => [Number(u.searchParams.get('from')), Number(u.searchParams.get('to'))]);
  eq(spans.length, 4, 'a ship’s last 24 hours are asked for as four spans');
  ok(spans.every(([f, t]) => t - f === 6 * 3600000), 'of six hours each');
  ok(spans[0][1] >= clock && spans[0][1] - clock < 60000 && spans[3][0] - (clock - 24 * 3600000) < 60000, 'reaching from now back a day');
  eq(most, 2, 'two at a time');
  ok(w.points.every((p, i) => i === 0 || p.at > w.points[i - 1].at), 'the path comes oldest first, each moment once (the spans meet)');
  ok(clock - w.points[0].at >= 24 * 3600000 - 60000, 'starting a day ago');
  eq(w.points.at(-1).at, clock + 1000, 'and joined to what was heard live since');
  ok(!w.points.some(p => p.past), 'without the trail’s own stretch from before, which the path already holds');
  eq(w.source, 'BarentsWatch', 'and it says where it came from');

  asked.length = 0;
  const plane = { kind: 'aircraft', id: 'a:4ac9e1', hex: '4ac9e1', lat: 63, lon: 10, at: clock };
  const f = await feed.wholePath(plane);
  ok(asked.length === 1 && asked[0] === 'https://relay.test/aircraft/track?hex=4ac9e1&whole=1', 'an aircraft’s whole flight is one question');
  ok(f.points.length === 3 && f.points[0].ground, 'from the runway on');

  const fails = async (status, body, words) => {
    reply = () => ({ ok: status < 300, status, json: async () => body });
    let err = null;
    try { await feed.wholePath(plane); } catch (e) { err = e.message; }
    ok(err && words.test(err), `HTTP ${status}: “${err}”`);
  };
  await fails(404, { error: 'Not found.' }, /older than the app: paste the new relay code/);
  await fails(200, { source: 'OpenSky Network', points: [[clock - 60000, 63, 10, 9000, 0]] }, /older than the app/);
  await fails(501, { configured: false }, /OpenSky client on the relay/);
  await fails(429, { retryAfter: 60 }, /no credits left/);
  await fails(502, { error: 'OpenSky answered HTTP 503.' }, /OpenSky answered HTTP 503/);
  reply = () => { throw new TypeError('Failed to fetch'); };
  let err = null;
  try { await feed.wholePath(plane); } catch (e) { err = e.message; }
  ok(/check the address/.test(err), `no answer at all: “${err}”`);
  reply = null;
  err = null;
  try { await feed.wholePath({ ...ship, mmsi: 12 }); } catch (e) { err = e.message; }
  ok(/no MMSI/.test(err), `a ship without a proper MMSI: “${err}”`);
}

console.log('traffic.js — trails: from the runway');
{
  const OBS = { lat: 63.0, lon: 10.0 };
  const store = { trySample: () => 0, ensure: async () => {} };
  const h = await computeHorizon(store, OBS.lat, OBS.lon, 40000, { fast: true });
  const runway = { ...geo.destPoint(OBS.lat, OBS.lon, 8000, 90), alt: null, at: 0, ground: true };
  const climb = { ...geo.destPoint(OBS.lat, OBS.lon, 10000, 90), alt: 500, at: 1 };
  const plane = { kind: 'aircraft', id: 'a:up', ...geo.destPoint(OBS.lat, OBS.lon, 14000, 90), alt: 1500, speed: 0, track: 90, at: 0 };
  const trail = [runway, climb];
  trail.from = 'OpenSky Network';
  const [p] = T.placeTraffic([plane], h, 0, () => 120, () => trail);
  near(p.trail[0].angle, apparentAngle(123, h.obsElev, p.trail[0].dist), 1e-9, 'a point on the ground lies on the terrain, not up at the plane’s height');
  near(p.trail[1].angle, apparentAngle(500, h.obsElev, p.trail[1].dist), 1e-9, 'one in the air keeps its height');
  eq(p.trailFrom, 'OpenSky Network', 'the placed target says who gave the start of its trail');
}

console.log(`\nTRAFFIC: ${pass} checks passed`);
