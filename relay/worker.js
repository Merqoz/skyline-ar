// ---------------------------------------------------------------------------
// SkylineAR live-traffic relay — one Cloudflare Worker, fits the free plan.
//
// Why it exists. The open aircraft feeds (airplanes.live, adsb.fi, adsb.lol)
// send no CORS headers, so a web page is not allowed to read them; and
// Norway's open AIS ship data (Kystverket, served by BarentsWatch) needs a
// client secret that must never be shipped inside a web page. The relay asks
// on the app's behalf, keeps only the fields the app draws, and answers with
// CORS headers. It holds no data of its own and logs nothing.
//
//   GET /                                    what this relay can serve
//   GET /aircraft?lat=62.566&lon=7.95&km=50  aircraft within km of a point
//   GET /vessels?lat=62.566&lon=7.95&km=50   ships within km of a point
//   GET /vessels/track?mmsi=259139000        where one ship has been, the
//                                            last half hour (BarentsWatch);
//       &from=…&to=…                         or any span of up to six hours
//                                            in the last 14 days (ms)
//   GET /aircraft/track?hex=4ac9e1           where one aircraft has been,
//                                            the last minutes (OpenSky);
//       &whole=1                             or its whole flight
//   GET /aurora?lat=67.28&lon=14.40          NOAA's 30-minute aurora forecast
//                                            (OVATION), the stretch round a
//                                            point the app can see the
//                                            northern lights over (~30 kB
//                                            rather than NOAA's 0.9 MB)
//
// Settings → Variables and Secrets (all optional):
//   BW_CLIENT_ID, BW_CLIENT_SECRET   a BarentsWatch *AIS* client, for ships
//                                    and their tracks (free: barentswatch.no/
//                                    minside → API access → New client → AIS
//                                    client; the id looks like
//                                    you@example.com:name)
//   OPENSKY_CLIENT_ID,               an OpenSky Network API client, for the
//   OPENSKY_CLIENT_SECRET            tracks of aircraft (free account at
//                                    opensky-network.org → Account → API
//                                    client). Without it, aircraft trails
//                                    start when the view opens.
//   ALLOW_ORIGIN                     e.g. https://you.github.io — when set,
//                                    only pages from these origins (comma-
//                                    separated) may use the relay
//
// Deploy: Cloudflare dashboard → Workers & Pages → Create application →
// Hello World → Deploy; then "Edit code", replace everything with this file,
// and Deploy again. Step by step: "Live aircraft and ships" in the README.
// ---------------------------------------------------------------------------

const VERSION = 4;

// Tried in order; the first that answers wins. All three speak the same
// "ADSBExchange v2" dialect, and all are free for non-commercial use.
const AIRCRAFT_FEEDS = [
  {
    name: 'airplanes.live', site: 'https://airplanes.live/', globe: 'https://globe.airplanes.live/',
    url: (lat, lon, nm) => `https://api.airplanes.live/v2/point/${lat}/${lon}/${nm}`,
  },
  {
    name: 'adsb.fi', site: 'https://adsb.fi/', globe: 'https://globe.adsb.fi/',
    url: (lat, lon, nm) => `https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/${nm}`,
  },
  {
    name: 'adsb.lol', site: 'https://adsb.lol/', globe: 'https://adsb.lol/',
    url: (lat, lon, nm) => `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${nm}`,
  },
];

// Only what the app draws or puts on a card.
const AIRCRAFT_FIELDS = [
  'hex', 'flight', 'r', 't', 'desc', 'category', 'lat', 'lon', 'alt_baro', 'alt_geom',
  'gs', 'track', 'true_heading', 'baro_rate', 'geom_rate', 'seen_pos', 'seen',
  'squawk', 'emergency', 'dbFlags',
];

const BW_TOKEN_URL = 'https://id.barentswatch.no/connect/token';
const BW_LATEST_URL = 'https://live.ais.barentswatch.no/v1/latest/combined';
const BW_TRACKS_URL = 'https://historic.ais.barentswatch.no/v1/historic/tracks';
const BW_TRACKS_24H_URL = 'https://historic.ais.barentswatch.no/v1/historic/trackslast24hours';
const OSN_TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const OSN_TRACKS_URL = 'https://opensky-network.org/api/tracks/all';

const AIRCRAFT_TTL_S = 5;        // an answer is reused for this long
const FLEET_TTL_S = 20;          // the whole Norwegian fleet is fetched at most this often
const VESSEL_MAX_AGE_MIN = 30;   // older positions are not "where it is" any more
const TRACK_TTL_S = 60;          // one target's track is reused for this long
const SHIP_TRACK_MIN = 35;       // minutes of a ship's track asked for
const AIR_TRACK_MIN = 8;         // minutes of an aircraft's track passed on
const TRACK_STEP_S = 10;         // reports closer together than this are thinned out
const TRACK_MAX = 240;           // points in one answer, at most
const SPAN_MAX_H = 6;            // one question about a ship's path covers at most this
const SPAN_POINTS = 360;         // …thinned to about this many points (one a minute)
const HISTORY_DAYS = 14;         // BarentsWatch keeps this much
const WHOLE_MAX = 2000;          // waypoints of a whole flight, at most
const UPSTREAM_TIMEOUT_MS = 7000;
// NOAA SWPC's aurora forecast for the whole Earth (US government work, free to use), every five minutes.
const NOAA_OVATION_URL = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const AURORA_TTL_S = 240;
const AURORA_UPSTREAM_TIMEOUT_MS = 15000;
const MAX_KM = 150;
const MAX_ITEMS = 400;
const UA = { 'User-Agent': 'SkylineAR-traffic-relay/1', Accept: 'application/json' };

export default {
  async fetch(request, env = {}, ctx = {}) {
    const origin = request.headers.get('Origin');
    const allow = allowedOrigin(origin, env.ALLOW_ORIGIN);
    // The refusal is readable by the page it refuses, so the app's Settings can
    // say why instead of a misleading "could not reach the relay". No data.
    if (allow === false) {
      return json({ error: 'This relay only serves the sites named in its ALLOW_ORIGIN setting.' }, 403, origin);
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(allow) });
    if (request.method !== 'GET') return json({ error: 'Only GET is supported.' }, 405, allow);

    const url = new URL(request.url);
    const route = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (route === '/' || route === '/status') {
        return json({
          ok: true, relay: 'skylinear-traffic', version: VERSION,
          aircraft: true, vessels: hasBarentsWatch(env), aurora: true,
          // Where each kind's trail can start from before the view opened.
          tracks: { aircraft: hasOpenSky(env), vessels: hasBarentsWatch(env) },
        }, 200, allow, 60);
      }
      if (route === '/aircraft' || route === '/vessels') {
        const q = readArea(url);
        if (!q) return json({ error: `Give lat, lon and km (1–${MAX_KM}).` }, 400, allow);
        return route === '/aircraft' ? await aircraft(q, allow) : await vessels(q, env, allow);
      }
      if (route === '/aurora') {
        const q = readPoint(url);
        if (!q) return json({ error: 'Give lat and lon.' }, 400, allow);
        return await aurora(q, allow);
      }
      if (route === '/aircraft/track') {
        const hex = (url.searchParams.get('hex') ?? '').trim().toLowerCase();
        if (!/^[0-9a-f]{6}$/.test(hex)) return json({ error: 'Give hex: the aircraft’s six-character ICAO address.' }, 400, allow);
        return await aircraftTrack(hex, env, allow, url.searchParams.get('whole') === '1');
      }
      if (route === '/vessels/track') {
        const mmsi = (url.searchParams.get('mmsi') ?? '').trim();
        if (!/^\d{9}$/.test(mmsi)) return json({ error: 'Give mmsi: the ship’s nine-digit MMSI.' }, 400, allow);
        const span = readSpan(url);
        if (span === false) {
          return json({ error: `Give from and to in milliseconds: at most ${SPAN_MAX_H} hours apart, within the last ${HISTORY_DAYS} days.` }, 400, allow);
        }
        return await shipTrack(mmsi, env, allow, span);
      }
      return json({ error: 'Not found. Try /aircraft or /vessels.' }, 404, allow);
    } catch (e) {
      // Never echo anything that could carry a secret: messages are our own.
      return json({ error: e instanceof RelayError ? e.message : 'The relay hit an unexpected error.' },
        e instanceof RelayError ? e.status : 500, allow);
    }
  },
};

class RelayError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

// ---- aircraft ----------------------------------------------------------------

async function aircraft(q, allow) {
  const nm = Math.min(250, Math.max(1, Math.ceil(q.km / 1.852)));
  const lat = q.lat.toFixed(3), lon = q.lon.toFixed(3);
  const key = `aircraft:${lat},${lon},${nm}`;
  let body = recall(key, AIRCRAFT_TTL_S);
  if (!body) {
    const tried = [];
    for (const feed of AIRCRAFT_FEEDS) {
      try {
        const res = await upstream(feed.url(lat, lon, nm));
        if (!res.ok) { tried.push(`${feed.name}: HTTP ${res.status}`); continue; }
        const data = await res.json();
        const list = Array.isArray(data?.ac) ? data.ac : Array.isArray(data?.aircraft) ? data.aircraft : null;
        if (!list) { tried.push(`${feed.name}: unexpected answer`); continue; }
        body = {
          source: feed.name, site: feed.site, globe: feed.globe,
          now: toMs(data.now) ?? Date.now(),
          ac: list.slice(0, MAX_ITEMS).map(pickAircraft),
        };
        break;
      } catch (e) {
        tried.push(`${feed.name}: ${e?.name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
      }
    }
    if (!body) return json({ error: 'No aircraft feed answered.', tried }, 502, allow);
    remember(key, body);
  }
  // `served` lets the app correct for a phone whose clock is off: positions
  // are extrapolated from their timestamps, and seconds matter at 800 km/h.
  return json({ ...body, served: Date.now() }, 200, allow, AIRCRAFT_TTL_S);
}

function pickAircraft(a) {
  const out = {};
  for (const k of AIRCRAFT_FIELDS) if (a?.[k] !== undefined) out[k] = a[k];
  return out;
}

/** readsb reports seconds, the v2 APIs milliseconds; answer in milliseconds. */
function toMs(t) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

// ---- signing in (OAuth client credentials) ------------------------------------

const hasBarentsWatch = (env) => !!(env.BW_CLIENT_ID && env.BW_CLIENT_SECRET);
const hasOpenSky = (env) => !!(env.OPENSKY_CLIENT_ID && env.OPENSKY_CLIENT_SECRET);

// Both services hand out a token for a client id and secret; it is kept
// until shortly before it expires, and one sign-in is shared by every
// request that needs it meanwhile.
const SIGN_IN = {
  bw: {
    name: 'BarentsWatch', url: BW_TOKEN_URL,
    form: (env) => ({ client_id: env.BW_CLIENT_ID, client_secret: env.BW_CLIENT_SECRET, scope: 'ais', grant_type: 'client_credentials' }),
    refused: 'BarentsWatch refused the client id or secret — check that it is an AIS client.',
  },
  osn: {
    name: 'OpenSky', url: OSN_TOKEN_URL,
    form: (env) => ({ client_id: env.OPENSKY_CLIENT_ID, client_secret: env.OPENSKY_CLIENT_SECRET, grant_type: 'client_credentials' }),
    refused: 'OpenSky refused the client id or secret — check the API client on your OpenSky account page.',
  },
};
const tokens = {};

async function signIn(which, env, renew = false) {
  const s = (tokens[which] ??= { token: null, until: 0, job: null });
  if (!renew && s.token && Date.now() < s.until) return s.token;
  if (!s.job) {
    const how = SIGN_IN[which];
    s.job = (async () => {
      try {
        const res = await upstream(how.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(how.form(env)).toString(),
        });
        if (!res.ok) {
          throw new RelayError(res.status === 400 || res.status === 401
            ? how.refused : `${how.name} sign-in failed (HTTP ${res.status}).`);
        }
        const t = await res.json();
        if (!t?.access_token) throw new RelayError(`${how.name} sign-in gave no token.`);
        s.token = t.access_token;
        s.until = Date.now() + Math.max(60, (Number(t.expires_in) || 1800) - 60) * 1000;
        return s.token;
      } finally {
        s.job = null;
      }
    })();
  }
  return s.job;
}

/** A GET with the service's token; a token revoked early is renewed once. */
async function signedGet(which, env, url) {
  const get = async (renew) => upstream(url, { headers: { Authorization: `Bearer ${await signIn(which, env, renew)}` } });
  const res = await get(false);
  return res.status === 401 ? get(true) : res;
}

// ---- ships (BarentsWatch open AIS) ------------------------------------------

let fleet = null, fleetAt = 0, fleetJob = null;

/**
 * The latest position of every vessel in the open Norwegian AIS data. The
 * endpoint has no area filter, so the whole fleet (a few thousand ships) is
 * fetched at most every FLEET_TTL_S seconds and filtered here.
 */
async function bwFleet(env) {
  if (fleet && Date.now() - fleetAt < FLEET_TTL_S * 1000) return fleet;
  if (!fleetJob) {
    fleetJob = (async () => {
      try {
        const res = await signedGet('bw', env, BW_LATEST_URL);
        if (!res.ok) throw new RelayError(`BarentsWatch answered HTTP ${res.status}.`);
        const all = await res.json();
        const cutoff = Date.now() - VESSEL_MAX_AGE_MIN * 60000;
        const out = [];
        for (const v of Array.isArray(all) ? all : []) {
          const at = Date.parse(v?.msgtime);
          if (!(at > cutoff) || !Number.isFinite(v.latitude) || !Number.isFinite(v.longitude)) continue;
          out.push({
            mmsi: v.mmsi, name: v.name ?? null,
            lat: v.latitude, lon: v.longitude,
            sog: v.speedOverGround ?? null, cog: v.courseOverGround ?? null,
            hdg: v.trueHeading ?? null, rot: v.rateOfTurn ?? null,
            type: v.shipType ?? null, nav: v.navigationalStatus ?? null,
            len: v.shipLength ?? null, dest: v.destination ?? null,
            msgtime: v.msgtime,
          });
        }
        fleet = out;
        fleetAt = Date.now();
        return fleet;
      } finally {
        fleetJob = null;
      }
    })();
  }
  return fleetJob;
}

async function vessels(q, env, allow) {
  if (!hasBarentsWatch(env)) {
    return json({
      error: 'Ships need a BarentsWatch AIS client on the relay (BW_CLIENT_ID and BW_CLIENT_SECRET).',
      configured: false,
    }, 501, allow);
  }
  const list = await bwFleet(env);
  const near = [];
  for (const v of list) {
    const d = distKm(q.lat, q.lon, v.lat, v.lon);
    if (d <= q.km) near.push([d, v]);
  }
  near.sort((a, b) => a[0] - b[0]);
  return json({
    source: 'BarentsWatch', site: 'https://www.barentswatch.no/',
    served: Date.now(), vessels: near.slice(0, MAX_ITEMS).map(([, v]) => v),
  }, 200, allow, 15);
}

// ---- where one target has been: the start of its trail --------------------------
//
// The live lists carry only where each one is now, so a trail drawn from
// them starts when the view opens. These two give the stretch before that:
// asked for once per target, and answered as [time (ms), lat, lon] points
// for a ship and [time, lat, lon, height (m) or null, on the ground 1/0] for
// an aircraft, oldest first. No track at all is an empty list, not an error.

/**
 * A ship's AIS track from BarentsWatch's historic API: the last
 * SHIP_TRACK_MIN minutes, or a span asked for (`span`, { from, to } in ms)
 * — a whole day's path is asked for as four such spans, so no one answer is
 * too long to read within the free plan's CPU time.
 */
async function shipTrack(mmsi, env, allow, span = null) {
  if (!hasBarentsWatch(env)) {
    return json({ error: 'Ship tracks need a BarentsWatch AIS client on the relay.', configured: false }, 501, allow);
  }
  const key = span ? `v:${mmsi}:${span.from}-${span.to}` : `v:${mmsi}`;
  let body = recallTrack(key);
  if (!body) {
    const to = span?.to ?? Date.now(), from = span?.from ?? to - SHIP_TRACK_MIN * 60000;
    let res = await signedGet('bw', env, `${BW_TRACKS_URL}/${mmsi}/${isoUtc(from)}/${isoUtc(to)}`);
    // Should the time span ever be refused, the last 24 hours, cut here.
    if (res.status === 400) res = await signedGet('bw', env, `${BW_TRACKS_24H_URL}/${mmsi}`);
    let points = [];
    // A long span is thinned to about one point a minute.
    const step = Math.max(TRACK_STEP_S, Math.round((to - from) / 1000 / SPAN_POINTS));
    if (res.ok) points = shipPoints(await readJson(res), from, to, step, span ? SPAN_POINTS + 40 : TRACK_MAX);
    else if (res.status !== 404) throw new RelayError(`BarentsWatch answered HTTP ${res.status}.`);
    // A span says so, so the app can tell this relay from one before spans.
    body = { source: 'BarentsWatch', mmsi: Number(mmsi), points, ...(span ? { span } : {}) };
    rememberTrack(key, body);
  }
  return json({ ...body, served: Date.now() }, 200, allow, TRACK_TTL_S);
}

/**
 * from and to (ms) of a ship's span: null when neither is given, false when
 * they are not a span of up to SPAN_MAX_H hours in the last HISTORY_DAYS
 * days. Whole minutes, so two viewers asking share an answer.
 */
function readSpan(url) {
  const p = url.searchParams;
  if (!p.has('from') && !p.has('to')) return null;
  const minute = (k) => (p.get(k)?.trim() ? Math.round(Number(p.get(k)) / 60000) * 60000 : NaN);
  const from = minute('from'), to = minute('to'), now = Date.now();
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return false;
  if (to - from > SPAN_MAX_H * 3600000 || from < now - HISTORY_DAYS * 86400000 || to > now + 300000) return false;
  return { from, to };
}

/** BarentsWatch's "2026-12-14T16:30:00+00:00": seconds, and UTC spelt out. */
function isoUtc(ms) {
  return `${new Date(ms).toISOString().slice(0, 19)}+00:00`;
}

function shipPoints(list, since, until = Infinity, stepS = TRACK_STEP_S, max = TRACK_MAX) {
  const pts = [];
  for (const v of Array.isArray(list) ? list : []) {
    const t = Date.parse(v?.msgtime);
    const lat = v?.latitude, lon = v?.longitude;
    if (!(t >= since) || t > until || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    pts.push([t, round5(lat), round5(lon)]);
  }
  return thinTrack(pts, stepS, max);
}

/**
 * An aircraft's live track from the OpenSky Network: its waypoints since it
 * took off or came into their receivers' range. Waypoints are sparse where
 * it flew straight and level (at least one every 15 minutes) and close
 * where it turned or climbed, so the line between them is the path flown.
 * Only the last AIR_TRACK_MIN minutes are passed on, starting from the
 * waypoint just before them — or, with `whole`, the whole flight. One
 * question to OpenSky serves both for a minute (each costs credits).
 */
async function aircraftTrack(hex, env, allow, whole = false) {
  if (!hasOpenSky(env)) {
    return json({ error: 'Aircraft tracks need an OpenSky API client on the relay.', configured: false }, 501, allow);
  }
  const key = `a:${hex}`;
  let flight = recallTrack(key);
  if (!flight) {
    const res = await signedGet('osn', env, `${OSN_TRACKS_URL}?icao24=${hex}&time=0`);
    if (res.status === 429) {
      // The day's credits are spent: say how long to wait, so the app stops asking.
      const wait = Number(res.headers.get('X-Rate-Limit-Retry-After-Seconds'));
      return json({
        error: 'OpenSky has no credits left for now.',
        retryAfter: Number.isFinite(wait) && wait > 0 ? Math.round(wait) : 3600,
      }, 429, allow);
    }
    let points = [];
    if (res.ok) points = aircraftPoints(await readJson(res), -Infinity, WHOLE_MAX);
    else if (res.status !== 404) throw new RelayError(`OpenSky answered HTTP ${res.status}.`);
    flight = { points };
    rememberTrack(key, flight);
  }
  const points = whole ? flight.points : lastStretch(flight.points, Date.now() - AIR_TRACK_MIN * 60000).slice(-TRACK_MAX);
  return json({ source: 'OpenSky Network', hex, points, ...(whole ? { whole: true } : {}), served: Date.now() }, 200, allow, TRACK_TTL_S);
}

/** From the waypoint just before `since` on: the line into that stretch starts where it was. */
function lastStretch(pts, since) {
  let first = pts.findIndex(p => p[0] >= since);
  if (first === -1) first = pts.length;
  return pts.slice(Math.max(0, first - 1));
}

/** A flight's waypoints, oldest first, from the one just before `since` (the newest `max`). */
function aircraftPoints(data, since, max = TRACK_MAX) {
  const pts = [];
  for (const w of Array.isArray(data?.path) ? data.path : []) {
    if (!Array.isArray(w)) continue;
    const t = Number(w[0]) * 1000, lat = w[1], lon = w[2];
    if (!Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const alt = typeof w[3] === 'number' && Number.isFinite(w[3]) ? Math.round(w[3]) : null;   // barometric, metres
    pts.push([t, round5(lat), round5(lon), alt, w[5] ? 1 : 0]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  return lastStretch(pts, since).slice(-max);
}

/** Oldest first; reports closer together than `stepS` thinned out, the newest kept. */
function thinTrack(pts, stepS = TRACK_STEP_S, max = TRACK_MAX) {
  pts.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && p[0] - last[0] < stepS * 1000) {
      if (p === pts[pts.length - 1]) out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
  return out.slice(-max);
}

const round5 = (x) => Math.round(x * 1e5) / 1e5;

/**
 * An empty answer reads as no track rather than a broken one. One too long
 * to read within the free plan's CPU time is refused before it is parsed.
 */
async function readJson(res) {
  const text = await res.text();
  if (!text.trim()) return null;
  if (text.length > 3e6) throw new RelayError('The track was too long to read.');
  try {
    return JSON.parse(text);
  } catch {
    throw new RelayError('The track came back unreadable.');
  }
}

// ---- the northern lights --------------------------------------------------------

/**
 * NOAA's OVATION forecast, the stretch round a point: 25° of latitude either way, and as far east and west as
 * 2600 km reaches there (the app draws the glow that far off). As { ovation: 1, source, observed, forecast,
 * lat0, lon0, nLat, nLon, p }: the chance (%) in rows from lat0 up, columns from lon0 east.
 */
async function aurora(q, allow) {
  let all = recall('aurora', AURORA_TTL_S);
  if (!all) {
    let res;
    try {
      res = await fetch(NOAA_OVATION_URL, { headers: UA, signal: AbortSignal.timeout(AURORA_UPSTREAM_TIMEOUT_MS) });
    } catch (e) {
      throw new RelayError(e?.name === 'TimeoutError' ? 'NOAA took too long to answer.' : 'NOAA could not be reached.');
    }
    if (!res.ok) throw new RelayError(`NOAA answered HTTP ${res.status}.`);
    let data;
    try { data = await res.json(); } catch { throw new RelayError('NOAA’s forecast came back unreadable.'); }
    if (!Array.isArray(data?.coordinates)) throw new RelayError('NOAA’s forecast came back unreadable.');
    const grid = new Uint8Array(181 * 360);
    for (const c of data.coordinates) {
      if (!Array.isArray(c) || c.length < 3) continue;
      const x = ((Math.round(+c[0]) % 360) + 360) % 360, y = Math.round(+c[1]) + 90;
      if (y >= 0 && y < 181 && Number.isFinite(+c[2])) grid[y * 360 + x] = Math.max(0, Math.min(100, Math.round(+c[2])));
    }
    all = { observed: data['Observation Time'] ?? null, forecast: data['Forecast Time'] ?? null, grid };
    remember('aurora', all);
  }
  const lat0 = Math.max(-90, Math.floor(q.lat) - 25), lat1 = Math.min(90, Math.floor(q.lat) + 26);
  const far = Math.min(Math.abs(q.lat) + 23, 89);
  const half = Math.min(180, Math.ceil(2700 / (111.32 * Math.cos(far * Math.PI / 180))));
  const nLon = Math.min(360, 2 * half + 1), lon0 = Math.floor(q.lon) - (nLon === 360 ? 180 : half);
  const nLat = lat1 - lat0 + 1, p = new Array(nLat * nLon);
  for (let i = 0; i < nLat; i++) {
    const row = (lat0 + i + 90) * 360;
    for (let j = 0; j < nLon; j++) p[i * nLon + j] = all.grid[row + ((((lon0 + j) % 360) + 360) % 360)];
  }
  return json({ ovation: 1, source: 'NOAA SWPC OVATION (services.swpc.noaa.gov), cropped', observed: all.observed,
    forecast: all.forecast, lat0, lon0, nLat, nLon, p }, 200, allow, 120);
}

// ---- plumbing -------------------------------------------------------------------

const memo = new Map();
function recall(key, ttlS) {
  const m = memo.get(key);
  return m && Date.now() - m.at < ttlS * 1000 ? m.body : null;
}
function remember(key, body) {
  memo.set(key, { at: Date.now(), body });
  if (memo.size > 64) memo.delete(memo.keys().next().value);
}

// Tracks have their own shelf: a view asks for dozens at once, and they
// must not push the area answers out.
const trackMemo = new Map();
function recallTrack(key) {
  const m = trackMemo.get(key);
  return m && Date.now() - m.at < TRACK_TTL_S * 1000 ? m.body : null;
}
function rememberTrack(key, body) {
  trackMemo.delete(key);
  trackMemo.set(key, { at: Date.now(), body });
  if (trackMemo.size > 256) trackMemo.delete(trackMemo.keys().next().value);
}

function upstream(url, init = {}) {
  return fetch(url, {
    ...init,
    headers: { ...UA, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
}

function readArea(url) {
  const p = url.searchParams;
  // Number(null) is 0, so a missing value must be caught before converting.
  const num = (k) => (p.get(k)?.trim() ? Number(p.get(k)) : NaN);
  const lat = num('lat'), lon = num('lon');
  const km = p.has('km') ? num('km') : 50;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(km)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || km < 1 || km > MAX_KM) return null;
  return { lat, lon, km };
}

function readPoint(url) {
  const p = url.searchParams;
  const num = (k) => (p.get(k)?.trim() ? Number(p.get(k)) : NaN);
  const lat = num('lat'), lon = num('lon');
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function distKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * '*' for anyone; the caller's origin if it is on the list; false to refuse
 * a browser page from elsewhere; null (no CORS header) for non-browser calls.
 */
function allowedOrigin(origin, list) {
  if (!list) return '*';
  if (!origin) return null;
  const ok = String(list).split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return ok.includes(origin) ? origin : false;
}

function cors(allow) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  if (allow) {
    h['Access-Control-Allow-Origin'] = allow;
    if (allow !== '*') h.Vary = 'Origin';
  }
  return h;
}

function json(body, status, allow, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
      ...cors(allow),
    },
  });
}
