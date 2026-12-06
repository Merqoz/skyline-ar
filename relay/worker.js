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
//
// Settings → Variables and Secrets (all optional):
//   BW_CLIENT_ID, BW_CLIENT_SECRET   a BarentsWatch *AIS* client, for ships
//                                    (free: barentswatch.no/minside → API
//                                    access → New client → AIS client; the
//                                    id looks like you@example.com:name)
//   ALLOW_ORIGIN                     e.g. https://you.github.io — when set,
//                                    only pages from these origins (comma-
//                                    separated) may use the relay
//
// Deploy: Cloudflare dashboard → Workers & Pages → Create application →
// Hello World → Deploy; then "Edit code", replace everything with this file,
// and Deploy again. Step by step: "Live aircraft and ships" in the README.
// ---------------------------------------------------------------------------

const VERSION = 1;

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

const AIRCRAFT_TTL_S = 5;        // an answer is reused for this long
const FLEET_TTL_S = 20;          // the whole Norwegian fleet is fetched at most this often
const VESSEL_MAX_AGE_MIN = 30;   // older positions are not "where it is" any more
const UPSTREAM_TIMEOUT_MS = 7000;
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
          aircraft: true, vessels: hasBarentsWatch(env),
        }, 200, allow, 60);
      }
      if (route === '/aircraft' || route === '/vessels') {
        const q = readArea(url);
        if (!q) return json({ error: `Give lat, lon and km (1–${MAX_KM}).` }, 400, allow);
        return route === '/aircraft' ? await aircraft(q, allow) : await vessels(q, env, allow);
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

// ---- ships (BarentsWatch open AIS) ------------------------------------------

let token = null, tokenUntil = 0, tokenJob = null;
let fleet = null, fleetAt = 0, fleetJob = null;

const hasBarentsWatch = (env) => !!(env.BW_CLIENT_ID && env.BW_CLIENT_SECRET);

async function bwToken(env, renew = false) {
  if (!renew && token && Date.now() < tokenUntil) return token;
  if (!tokenJob) {
    tokenJob = (async () => {
      try {
        const res = await upstream(BW_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: env.BW_CLIENT_ID, client_secret: env.BW_CLIENT_SECRET,
            scope: 'ais', grant_type: 'client_credentials',
          }).toString(),
        });
        if (!res.ok) {
          throw new RelayError(res.status === 400 || res.status === 401
            ? 'BarentsWatch refused the client id or secret — check that it is an AIS client.'
            : `BarentsWatch sign-in failed (HTTP ${res.status}).`);
        }
        const t = await res.json();
        if (!t?.access_token) throw new RelayError('BarentsWatch sign-in gave no token.');
        token = t.access_token;
        tokenUntil = Date.now() + Math.max(60, (Number(t.expires_in) || 3600) - 60) * 1000;
        return token;
      } finally {
        tokenJob = null;
      }
    })();
  }
  return tokenJob;
}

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
        const get = async (renew) => upstream(BW_LATEST_URL, {
          headers: { Authorization: `Bearer ${await bwToken(env, renew)}` },
        });
        let res = await get(false);
        if (res.status === 401) res = await get(true);     // token revoked early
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
