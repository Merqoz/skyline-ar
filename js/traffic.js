// ---------------------------------------------------------------------------
// Live traffic: aircraft (ADS-B) and ships (AIS) around the viewpoint.
//
// The feeds are read through a small relay you run yourself
// (relay/worker.js) — none of the open services may be read by a web page
// directly. This module turns their answers into one kind of record, moves
// each target along its course between updates (an airliner covers two
// kilometres in the ten seconds between polls), and places it in the view:
// its direction, its elevation angle, and whether a ridge stands in the way,
// judged by the same rule that draws the skyline. It also remembers where
// each target has been, for the line drawn behind it.
// ---------------------------------------------------------------------------

import { bearing, clamp, destPoint, haversine } from './geo.js';
import { apparentAngle, depthAt, horizonAngleAt } from './horizon.js';

const FT = 0.3048;          // feet → metres
const KT = 0.514444;        // knots → metres per second
const FPM = 0.00508;        // feet per minute → metres per second

export const FEEDS = {
  //            how often to ask      drop after       move it along for at most
  aircraft: { path: 'aircraft', every: 10000, maxAgeS: 60, extrapolateS: 45 },
  vessels: { path: 'vessels', every: 30000, maxAgeS: 1800, extrapolateS: 300 },
};

/** A ship is seen by its hull and wheelhouse, a few metres above the water. */
export const VESSEL_SIGHT_M = 6;

/**
 * The line behind each target: a point for every report, one every `stepS`
 * seconds (the feed's own pace), `max` points at most — forty behind an
 * aircraft, about seven minutes of sky (90 km behind an airliner, 25 km
 * behind a helicopter), and sixty behind a ship, half an hour of fjord.
 * The positions reported while the view is open are joined, at its start, by
 * where each one was before: the relay asks BarentsWatch for a ship's AIS
 * track and the OpenSky Network for an aircraft's (see "history" below).
 */
export const TRAIL = {
  aircraft: { keepS: 400, max: 40, stepS: FEEDS.aircraft.every / 1000 },
  vessels: { keepS: 1800, max: 60, stepS: FEEDS.vessels.every / 1000 },
};
// Reports closer together than this (a ship at anchor, a plane waiting at
// the runway) refresh the last point instead of piling up on one spot.
const TRAIL_STEP_M = 12;
const TRAIL_STEP_ALT_M = 30;

// ---- the relay address ----------------------------------------------------------

/**
 * Tidy what someone pasted: "skyline-traffic.me.workers.dev/" becomes
 * "https://skyline-traffic.me.workers.dev". A path starting with "/" is a
 * relay on this same site. Plain http is refused except on this machine,
 * because a secure page may not call it anyway.
 */
export function relayBase(input) {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (s.startsWith('/')) return s.replace(/\/+$/, '') || null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    if (!u.hostname.includes('.') && !local) return null;
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

// ---- making sense of the feeds ------------------------------------------------

const num = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

/**
 * The relay's clock minus ours. Positions carry the feed's timestamps; a phone
 * whose clock is a minute out would otherwise draw every aircraft kilometres
 * from where it is. Network delay (well under a second) is not worth fixing.
 */
function clockSkew(body, received) {
  const served = num(body?.served);
  if (served === null) return 0;
  const skew = received - served;
  return Math.abs(skew) < 1500 ? 0 : skew;
}

/** "BOEING 737-800" → "Boeing 737-800"; words with digits are left alone. */
export function tidyName(s) {
  const t = String(s ?? '').replace(/@+$/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  // Short words stay as they are: "MS", "MF" and "KV" are ship prefixes.
  return t.split(' ').map(w => (/^[A-ZÆØÅÄÖÜ'-]+$/i.test(w) && w === w.toUpperCase() && w.length > 2
    ? w[0] + w.slice(1).toLowerCase() : w)).join(' ');
}

/** Records from the ADSBExchange-v2 dialect the relay passes through. */
export function normaliseAircraft(body, received = Date.now()) {
  const list = Array.isArray(body?.ac) ? body.ac : Array.isArray(body?.aircraft) ? body.aircraft : [];
  const skew = clockSkew(body, received);
  const base = num(body?.now) ?? num(body?.served) ?? received - skew;
  const out = [];
  for (const a of list) {
    const lat = num(a?.lat), lon = num(a?.lon);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const seen = num(a.seen_pos) ?? num(a.seen) ?? 0;
    if (seen > FEEDS.aircraft.maxAgeS) continue;
    const hex = String(a.hex ?? '').toLowerCase().replace(/^~/, '');
    if (!hex) continue;
    const ground = a.alt_baro === 'ground';
    const ftGeom = num(a.alt_geom), ftBaro = ground ? null : num(a.alt_baro);
    // GPS height when the aircraft reports it: barometric altitude can be a
    // couple of hundred metres out on a low-pressure day.
    const alt = ftGeom !== null && !ground ? ftGeom * FT : ftBaro !== null ? ftBaro * FT : null;
    const rate = num(a.geom_rate) ?? num(a.baro_rate);
    const emergency = a.emergency && a.emergency !== 'none' ? String(a.emergency) : null;
    out.push({
      kind: 'aircraft',
      id: `a:${hex}`,
      hex,
      callsign: String(a.flight ?? '').trim() || null,
      reg: String(a.r ?? '').trim() || null,
      type: String(a.t ?? '').trim() || null,
      desc: tidyName(a.desc),
      category: a.category ? String(a.category).toUpperCase() : null,
      lat, lon, alt, ground,
      baro: ftBaro !== null ? ftBaro * FT : null,       // to bring a barometric track to the same heights
      speed: num(a.gs) !== null ? num(a.gs) * KT : null,
      track: num(a.track) ?? num(a.true_heading),
      vrate: rate !== null ? rate * FPM : null,
      squawk: a.squawk ? String(a.squawk) : null,
      emergency,
      military: (Number(a.dbFlags) & 1) === 1,
      at: base - seen * 1000 + skew,
      source: body?.source ?? null,
      globe: body?.globe ?? null,
    });
  }
  return out;
}

/** Records from BarentsWatch's open AIS data, as the relay shortens them. */
export function normaliseVessels(body, received = Date.now()) {
  const list = Array.isArray(body?.vessels) ? body.vessels : Array.isArray(body) ? body : [];
  const skew = clockSkew(body, received);
  const out = [];
  for (const v of list) {
    const lat = num(v?.lat ?? v?.latitude), lon = num(v?.lon ?? v?.longitude);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const mmsi = num(v.mmsi);
    if (mmsi === null) continue;
    const t = Date.parse(v.msgtime);
    const at = (Number.isFinite(t) ? t : received - skew) + skew;
    if (received - at > FEEDS.vessels.maxAgeS * 1000) continue;
    // AIS spells "not available" with out-of-range numbers.
    const sog = num(v.sog ?? v.speedOverGround);
    const cog = num(v.cog ?? v.courseOverGround);
    const hdg = num(v.hdg ?? v.trueHeading);
    const speed = sog !== null && sog < 102.2 ? sog * KT : null;
    const heading = hdg !== null && hdg < 360 ? hdg : null;
    const track = cog !== null && cog < 360 ? cog : heading;
    const len = num(v.len ?? v.shipLength);
    out.push({
      kind: 'vessel',
      id: `v:${mmsi}`,
      mmsi,
      name: tidyName(v.name),
      shipType: num(v.type ?? v.shipType),
      navStatus: num(v.nav ?? v.navigationalStatus),
      destination: tidyName(v.dest ?? v.destination),
      length: len !== null && len > 0 ? len : null,
      lat, lon, alt: 0,
      speed, track, heading,
      at,
      source: body?.source ?? null,
    });
  }
  return out;
}

// ---- words ------------------------------------------------------------------------

/** AIS ship-and-cargo type, in words a walker would use. */
export function shipTypeWords(code) {
  const c = Number(code);
  if (!Number.isFinite(c) || c <= 0) return null;
  const named = {
    30: 'Fishing vessel', 31: 'Tug with tow', 32: 'Tug with tow', 33: 'Dredger', 34: 'Dive vessel',
    35: 'Naval vessel', 36: 'Sailing boat', 37: 'Pleasure boat', 50: 'Pilot boat',
    51: 'Rescue vessel', 52: 'Tug', 53: 'Port tender', 54: 'Pollution control vessel',
    55: 'Police or coastguard', 58: 'Ambulance boat',
  }[c];
  if (named) return named;
  if (c >= 20 && c <= 29) return 'Wing-in-ground craft';
  if (c >= 40 && c <= 49) return 'High-speed craft';
  if (c >= 60 && c <= 69) return 'Passenger ship';
  if (c >= 70 && c <= 79) return 'Cargo ship';
  if (c >= 80 && c <= 89) return 'Tanker';
  return 'Vessel';
}

/** AIS navigational status, where it says something useful. */
export function navStatusWords(n) {
  return {
    0: 'Under way', 1: 'At anchor', 2: 'Not under command', 3: 'Restricted in manoeuvring',
    4: 'Constrained by draught', 5: 'Moored', 6: 'Aground', 7: 'Fishing', 8: 'Under sail',
    14: 'Emergency beacon',
  }[Number(n)] ?? null;
}

/** ADS-B emitter category. */
export function aircraftCategoryWords(c) {
  return {
    A1: 'Light aircraft', A2: 'Small aircraft', A3: 'Airliner', A4: 'Large jet', A5: 'Heavy jet',
    A6: 'High-performance aircraft', A7: 'Helicopter', B1: 'Glider', B2: 'Balloon',
    B3: 'Parachutist', B4: 'Microlight', B6: 'Drone', B7: 'Spacecraft',
    C1: 'Emergency vehicle', C2: 'Service vehicle', C3: 'Obstacle',
  }[String(c ?? '').toUpperCase()] ?? null;
}

/**
 * What to call it: callsign, then registration, then ship name or MMSI.
 * Light aircraft fly with their registration as callsign ("LNOOA"); then
 * it is shown the way it is painted on the side, "LN-OOA".
 */
export function trafficTitle(it) {
  if (it.kind === 'aircraft') {
    const plain = (s) => String(s ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (it.callsign && it.reg && plain(it.callsign) === plain(it.reg)) return it.reg;
    return it.callsign || it.reg || it.hex.toUpperCase();
  }
  return it.name || `MMSI ${it.mmsi}`;
}

/** What it is: "Boeing 737-800", "Helicopter", "Passenger ship". */
export function trafficKindWords(it) {
  if (it.kind === 'aircraft') return it.desc || aircraftCategoryWords(it.category) || it.type || 'Aircraft';
  return shipTypeWords(it.shipType) ?? 'Vessel';
}

// ---- where it is now ---------------------------------------------------------------

/**
 * Dead reckoning: carry the last known position along its track at its speed.
 * Height follows the climb rate for only a short while — climbs level off.
 */
export function positionAt(it, t) {
  const cap = (it.kind === 'aircraft' ? FEEDS.aircraft : FEEDS.vessels).extrapolateS;
  const dt = clamp((t - it.at) / 1000, 0, cap);
  let lat = it.lat, lon = it.lon;
  if (!it.ground && it.speed > 0.3 && it.track !== null && it.track !== undefined && dt > 0) {
    const p = destPoint(lat, lon, it.speed * dt, it.track);
    lat = p.lat; lon = p.lon;
  }
  let alt = it.alt;
  if (alt !== null && alt !== undefined && it.vrate && dt > 0) alt = Math.max(0, alt + it.vrate * Math.min(dt, 20));
  return { lat, lon, alt, dt };
}

/**
 * Is something at this direction and distance behind terrain? Above the
 * skyline nothing can hide it. Below, the line of sight at that elevation
 * meets the ground somewhere (depthAt); if that is well short of the target,
 * a ridge is in the way.
 */
export function hiddenByTerrain(h, az, angle, dist) {
  if (angle >= horizonAngleAt(h, az) - 0.03) return false;
  const d = depthAt(h, az, angle);
  if (!d) return false;
  return d < dist - Math.max(150, dist * 0.04);
}

// Each trail point keeps where it falls in the view, worked out once per
// viewpoint: the points stand still, so only a move of the viewpoint
// changes them. Horizons get a number rather than being held by the cache,
// so an old one can be garbage-collected.
const horizonIds = new WeakMap();
let nextHorizonId = 1;
function horizonId(h) {
  let id = horizonIds.get(h);
  if (!id) { id = nextHorizonId++; horizonIds.set(h, id); }
  return id;
}

/** Where one reported point of a trail falls in the view from `h`. */
function trailPoint(h, q, height) {
  const hid = horizonId(h);
  let v = q.view;
  if (!v || v.hid !== hid || v.height !== height) {
    const dist = haversine(h.lat, h.lon, q.lat, q.lon);
    const az = bearing(h.lat, h.lon, q.lat, q.lon);
    const angle = apparentAngle(height, h.obsElev, dist);
    v = q.view = { hid, height, dist, az, angle, hidden: dist > 30 && hiddenByTerrain(h, az, angle, dist) };
  }
  return { lat: q.lat, lon: q.lon, az: v.az, angle: v.angle, dist: v.dist, hidden: v.hidden };
}

/**
 * Place every target for one frame. `groundAt(lat, lon, dist)` reads the
 * terrain synchronously (undefined when that tile is not loaded); it puts a
 * ship on a mountain lake at the lake's height, and a taxiing plane on its
 * airfield. Farthest first, so near targets draw on top.
 *
 * `trailOf(id)`, when given, returns the reported positions behind a target
 * (oldest first); each placed target then carries them as `trail`, placed
 * in the view like the target itself. Aircraft points keep the height they
 * were reported at, so a climb-out draws as a climbing line from the
 * runway, where the points on the ground lie on the terrain.
 */
export function placeTraffic(items, h, t, groundAt, trailOf) {
  if (!h) return [];
  const out = [];
  for (const it of items) {
    const p = positionAt(it, t);
    const dist = haversine(h.lat, h.lon, p.lat, p.lon);
    if (dist < 30 || dist > h.maxDist * 1.05) continue;
    let height;
    if (it.kind === 'vessel') {
      const g = groundAt?.(p.lat, p.lon, dist) ?? 0;
      height = (g > 50 ? g : 0) + VESSEL_SIGHT_M;      // the sea, or a lake well above it
    } else if (it.ground) {
      height = (groundAt?.(p.lat, p.lon, dist) ?? 0) + 3;
    } else if (p.alt !== null && p.alt !== undefined) {
      height = p.alt;
    } else {
      continue;                                          // no altitude: cannot place it
    }
    const az = bearing(h.lat, h.lon, p.lat, p.lon);
    const angle = apparentAngle(height, h.obsElev, dist);
    let trail = null;
    const pts = trailOf?.(it.id);
    if (pts?.length) {
      // On the water or the ground everything sits at one height.
      const flat = it.kind === 'vessel' || it.ground;
      trail = pts.map(q => trailPoint(h, q, flat ? height
        : q.ground ? (groundAt?.(q.lat, q.lon, haversine(h.lat, h.lon, q.lat, q.lon)) ?? 0) + 3
          : (q.alt ?? height)));
    }
    out.push({
      ...it,
      pos: { lat: p.lat, lon: p.lon, alt: height },
      dist, az, angle,
      hidden: hiddenByTerrain(h, az, angle, dist),
      age: Math.max(0, (t - it.at) / 1000),
      trail,
      trailFrom: trail ? pts.from ?? null : null,     // who gave the stretch from before the view opened
      whole: !!(trail && pts.whole),                  // the line is its whole path, asked for on its card
    });
  }
  out.sort((a, b) => b.dist - a.dist);
  return out;
}

// ---- where each one was before the view opened -----------------------------------

/**
 * A track from the relay (`/vessels/track`, `/aircraft/track`): its
 * [time, lat, lon, height, on the ground] points as trail points on this
 * phone's clock, oldest first.
 */
export function readTrack(body, received = Date.now()) {
  const skew = clockSkew(body, received);
  const out = [];
  for (const p of Array.isArray(body?.points) ? body.points : []) {
    if (!Array.isArray(p)) continue;
    const at = num(p[0]), lat = num(p[1]), lon = num(p[2]);
    if (at === null || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({ lat, lon, alt: num(p[3]), at: at + skew, ground: p[4] === 1 || p[4] === true });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Linear between two reports: the track between them was straight. */
function between(a, b, t) {
  const f = b.at > a.at ? clamp((t - a.at) / (b.at - a.at), 0, 1) : 1;
  const alt = a.alt !== null && a.alt !== undefined && b.alt !== null && b.alt !== undefined
    ? a.alt + (b.alt - a.alt) * f : (f < 0.5 ? a.alt : b.alt) ?? null;
  return {
    lat: a.lat + (b.lat - a.lat) * f,
    lon: a.lon + (b.lon - a.lon) * f,
    alt,
    at: t,
    ground: (f < 0.5 ? a.ground : b.ground) || undefined,
  };
}

/**
 * The stretch of a trail from before the view opened, read off a reported
 * track: a point every `stepS` seconds back from `join` (the first position
 * heard live; without one, from the track's own last report), until there
 * are `room` points, the track runs out or `keepS` seconds have gone by —
 * just as if the view had been open all along. Where the track's reports
 * are far apart (an aircraft's waypoints, a ship out of a station's range)
 * the points lie on the straight line between them. A ship lying still
 * stays one point, as it does live. Oldest first.
 */
export function trailBefore(track, join, { stepS, keepS, room }, now) {
  if (!track?.length || room <= 0) return [];
  const path = join ? track.filter(p => p.at < join.at).concat([join]) : track.slice();
  if (path.length < (join ? 2 : 1)) return [];
  const step = stepS * 1000;
  const start = Math.max(path[0].at, now - keepS * 1000);
  const out = [];
  let prev = join, i = path.length - 2;
  for (let t = join ? join.at - step : path[path.length - 1].at; t >= start && out.length < room; t -= step) {
    while (i > 0 && path[i].at > t) i--;
    const q = path.length === 1 ? { ...path[0] } : between(path[i], path[i + 1] ?? path[i], t);
    if (prev && haversine(prev.lat, prev.lon, q.lat, q.lon) < TRAIL_STEP_M &&
        Math.abs((q.alt ?? 0) - (prev.alt ?? 0)) < TRAIL_STEP_ALT_M) continue;
    q.past = true;
    out.push(q);
    prev = q;
  }
  return out.reverse();
}

const trackQuery = (it) => (it.kind === 'aircraft'
  ? (/^[0-9a-f]{6}$/.test(it.hex ?? '') ? `hex=${it.hex}` : null)
  : (/^\d{9}$/.test(String(it.mmsi ?? '')) ? `mmsi=${it.mmsi}` : null));

// Two at a time, nearest first: a view with fifty targets has all their
// pasts in a few seconds without a burst of fifty requests.
const HISTORY_PARALLEL = 2;

/** How far back a ship's whole path goes (an aircraft's is its flight). */
export const WHOLE_HOURS = 24;
const OLD_RELAY = 'The relay’s code is older than the app: paste the new relay code into it (see the README).';

// ---- polling the relay -------------------------------------------------------------

// `unreachable`: the last ask got no readable answer at all (no CORS headers,
// no network) as opposed to an answer saying what went wrong.
const blank = (status = 'off') => ({ status, count: 0, source: null, site: null, globe: null, at: 0, error: null, unreachable: false });

function describe(e) {
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'The relay took too long to answer.';
  if (e instanceof TypeError) return 'Could not reach the relay — check the address.';
  return String(e?.message ?? e).slice(0, 160);
}

/**
 * Asks the relay for aircraft every 10 s and ships every 30 s while a view is
 * open, backs off when it fails, and keeps the last good answer until it is
 * too old to trust. `onChange` fires after every answer or change of state.
 */
export class TrafficFeed {
  constructor({ fetchImpl, now = () => Date.now(), timers } = {}) {
    this.fetch = fetchImpl ?? ((...a) => globalThis.fetch(...a));
    this.now = now;
    this.timers = timers ?? { set: (f, ms) => setTimeout(f, ms), clear: (id) => clearTimeout(id) };
    this.relay = null;
    this.want = { aircraft: false, vessels: false };
    this.area = null;
    this.running = false;
    this.paused = false;
    this.state = { aircraft: blank(), vessels: blank() };
    this.data = { aircraft: [], vessels: [] };
    this.timer = { aircraft: 0, vessels: 0 };
    this.fails = { aircraft: 0, vessels: 0 };
    this.seq = { aircraft: 0, vessels: 0 };
    this.trails = new Map();          // id → reported positions, oldest first
    this.trailsOn = true;             // no trails drawn: no pasts asked for
    // Each target's past is asked for once: id → 'asking' | 'done' | 'none'.
    this.history = new Map();
    this.historyBusy = 0;
    this.historyAsking = { aircraft: 0, vessels: 0 };
    this.historyProven = { aircraft: false, vessels: false }; // the relay has answered one: ask freely
    this.historyTicket = { aircraft: 0, vessels: 0 };   // answers to an older ticket are dropped
    this.historyOff = { aircraft: null, vessels: null }; // 'old relay' | 'no client': not asked again
    this.historyWait = { aircraft: 0, vessels: 0 };      // told to hold off until then
    this.onChange = null;
  }

  /**
   * Where this target has been, oldest first: reported since the view
   * opened, after where it was before that once the relay has said.
   */
  trailOf(id) {
    return this.trails.get(id) ?? null;
  }

  /** Add one answer's positions to the trails, and let old ones fall away. */
  _record(kind, items) {
    const { keepS, max } = TRAIL[kind];
    for (const it of items) {
      let tr = this.trails.get(it.id);
      if (!tr) { tr = []; this.trails.set(it.id, tr); }
      const last = tr[tr.length - 1];
      if (last && it.at <= last.at) continue;            // the same report again
      if (last && haversine(last.lat, last.lon, it.lat, it.lon) < TRAIL_STEP_M &&
          Math.abs((it.alt ?? 0) - (last.alt ?? 0)) < TRAIL_STEP_ALT_M) {
        last.at = it.at;                                 // still there: keep it fresh
        continue;
      }
      tr.push({ lat: it.lat, lon: it.lon, alt: it.alt ?? null, at: it.at, ground: it.ground || undefined });
    }
    const cutoff = this.now() - keepS * 1000;
    const prefix = kind === 'aircraft' ? 'a:' : 'v:';
    for (const [id, tr] of this.trails) {
      if (!id.startsWith(prefix)) continue;
      let drop = 0;
      while (drop < tr.length && tr[drop].at < cutoff) drop++;
      drop = Math.max(drop, tr.length - max);
      if (drop > 0) tr.splice(0, drop);
      if (!tr.length) this.trails.delete(id);
    }
  }

  _forget(kind) {
    const prefix = kind === 'aircraft' ? 'a:' : 'v:';
    for (const id of [...this.trails.keys()]) if (id.startsWith(prefix)) this.trails.delete(id);
    for (const id of [...this.history.keys()]) if (id.startsWith(prefix)) this.history.delete(id);
    this.historyTicket[kind]++;
    this.historyOff[kind] = null;
    this.historyWait[kind] = 0;
    this.historyProven[kind] = false;
  }

  // ---- where each one was before the view opened ----

  /** Ask for the pasts not yet asked for, nearest first, a couple at a time. */
  _pumpHistory() {
    while (this.historyBusy < HISTORY_PARALLEL) {
      const it = this._nextHistory();
      if (!it) return;
      this._fetchHistory(it.kind === 'aircraft' ? 'aircraft' : 'vessels', it);
    }
  }

  _nextHistory() {
    if (!this.trailsOn || !this.running || this.paused || !this.relay || !this.area) return null;
    const t = this.now();
    let best = null, bestD = Infinity;
    for (const kind of ['aircraft', 'vessels']) {
      if (!this.want[kind] || this.historyOff[kind] || t < this.historyWait[kind]) continue;
      // One question first: a relay that cannot answer is found out with one request, not two.
      if (!this.historyProven[kind] && this.historyAsking[kind]) continue;
      const { keepS, stepS } = TRAIL[kind];
      for (const it of this.data[kind]) {
        if (this.history.has(it.id) || !trackQuery(it)) continue;
        const tr = this.trails.get(it.id);
        // Heard from for as long as a trail reaches back: nothing to add.
        if (tr?.length && tr[tr.length - 1].at - tr[0].at >= (keepS - stepS) * 1000) { this.history.set(it.id, 'done'); continue; }
        const d = haversine(this.area.lat, this.area.lon, it.lat, it.lon);
        if (d < bestD) { bestD = d; best = it; }
      }
    }
    return best;
  }

  async _fetchHistory(kind, it) {
    const ticket = this.historyTicket[kind];
    const current = () => ticket === this.historyTicket[kind];
    this.history.set(it.id, 'asking');
    this.historyBusy++;
    this.historyAsking[kind]++;
    try {
      const res = await this.fetch(`${this.relay}/${FEEDS[kind].path}/track?${trackQuery(it)}`,
        { cache: 'no-store', signal: timeoutSignal(15000) });
      const body = await res.json().catch(() => null);
      if (!current()) return;
      if (res.status === 404 || res.status === 501) {
        // A relay from before tracks, or one without a client for them:
        // these trails start when the view opens, as they always did.
        this.historyOff[kind] = res.status === 404 ? 'old relay' : 'no client';
        this.history.delete(it.id);
        this._changed();
      } else if (res.status === 429) {
        this.historyWait[kind] = this.now() + clamp(num(body?.retryAfter) ?? 600, 60, 86400) * 1000;
        this.history.delete(it.id);
      } else if (!res.ok) {
        this.history.set(it.id, 'none');
      } else {
        this.history.set(it.id, 'done');
        this.historyProven[kind] = true;
        if (this._addHistory(kind, it.id, readTrack(body, this.now()), body?.source ?? null)) this._changed();
      }
    } catch {
      // No answer at all: try again in a minute rather than give up on everyone.
      if (current()) {
        this.history.delete(it.id);
        this.historyWait[kind] = this.now() + 60000;
      }
    } finally {
      this.historyBusy--;
      this.historyAsking[kind]--;
      this._pumpHistory();
    }
  }

  /** Put a reported track in front of a trail. True when the trail grew. */
  _addHistory(kind, id, track, source) {
    if (!track.length) return false;
    const item = this.data[kind].find(x => x.id === id);
    let tr = this.trails.get(id);
    if (!tr) {
      if (!item) return false;                       // gone from the view meanwhile
      tr = [];
      this.trails.set(id, tr);
    }
    let pts = track;
    // An aircraft's track has barometric heights; the live ones are its GPS
    // height where it sends one. Shift the track by the difference it reports now.
    const shift = kind === 'aircraft' && item && !item.ground && Number.isFinite(item.alt) && Number.isFinite(item.baro) ? item.alt - item.baro : 0;
    if (shift) pts = track.map(p => (p.alt === null || p.ground ? p : { ...p, alt: p.alt + shift }));
    const { keepS, max, stepS } = TRAIL[kind];
    const before = trailBefore(pts, tr[0] ?? null, { stepS, keepS, room: max - tr.length }, this.now());
    if (!before.length) return false;
    tr.unshift(...before);
    if (source) tr.from = source;
    return true;
  }

  /**
   * Everything the relay can say about where one aircraft or ship has
   * been: a ship's last `hours` (asked for as six-hour spans, two at a
   * time, so no one answer is too long for the relay to read), an
   * aircraft's whole flight since it took off or came into range. Resolves
   * to { points, source } — points oldest first on this phone's clock,
   * joined to what has been heard live since — and throws an Error whose
   * message the card can show.
   */
  async wholePath(it, { hours = WHOLE_HOURS } = {}) {
    const kind = it.kind === 'aircraft' ? 'aircraft' : 'vessels';
    if (!this.relay) throw new Error('Live traffic needs your relay — see Settings.');
    const q = trackQuery(it);
    if (!q) throw new Error(kind === 'aircraft' ? 'It sends no ICAO address to look its path up by.' : 'It sends no MMSI to look its path up by.');
    const urls = [];
    if (kind === 'aircraft') {
      urls.push(`${this.relay}/aircraft/track?${q}&whole=1`);
    } else {
      const to = Math.ceil(this.now() / 60000) * 60000, span = 6 * 3600000;
      for (let k = 0; k * 6 < hours; k++) urls.push(`${this.relay}/vessels/track?${q}&from=${to - (k + 1) * span}&to=${to - k * span}`);
    }
    const parts = [];
    let source = null;
    const ask = async (url) => {
      let res, body;
      try {
        res = await this.fetch(url, { cache: 'no-store', signal: timeoutSignal(20000) });
        body = await res.json().catch(() => null);
      } catch (e) {
        throw new Error(describe(e));
      }
      if (res.status === 404) throw new Error(OLD_RELAY);
      if (res.status === 501) {
        throw new Error(kind === 'aircraft'
          ? 'A flight’s path needs an OpenSky client on the relay — see the README.'
          : 'A ship’s path needs a BarentsWatch client on the relay.');
      }
      if (res.status === 429) throw new Error('OpenSky has no credits left for now — try again later.');
      if (!res.ok) throw new Error(body?.error ?? `The relay answered HTTP ${res.status}.`);
      // A relay from before whole paths answers with the last minutes instead, and says nothing of it.
      if (!(kind === 'aircraft' ? body?.whole : body?.span)) throw new Error(OLD_RELAY);
      source ??= body?.source ?? null;
      parts.push(readTrack(body, this.now()));
    };
    for (let i = 0; i < urls.length; i += 2) await Promise.all(urls.slice(i, i + 2).map(ask));
    const seen = new Set();
    const points = parts.flat().sort((a, b) => a.at - b.at).filter(p => !seen.has(p.at) && seen.add(p.at));
    // Joined to the positions heard live since the last of them.
    const last = points[points.length - 1]?.at ?? -Infinity;
    for (const p of this.trails.get(it.id) ?? []) if (p.at > last && !p.past) points.push({ ...p, view: undefined });
    return { points, source };
  }

  configure({ relay, aircraft, vessels, trails = true }) {
    const base = relayBase(relay);
    const moved = base !== this.relay;
    this.relay = base;
    this.trailsOn = trails !== false;
    for (const [kind, on] of [['aircraft', !!aircraft], ['vessels', !!vessels]]) {
      const was = this.want[kind];
      this.want[kind] = on;
      if (!on || !base) {
        this._cancel(kind);
        this.data[kind] = [];
        this._forget(kind);
        this.state[kind] = blank(on ? 'idle' : 'off');
      } else if (moved || !was) {
        this._cancel(kind);
        this.data[kind] = [];
        this._forget(kind);
        this.state[kind] = blank('idle');
        this.fails[kind] = 0;
        this._schedule(kind, 0);
      }
    }
    this._pumpHistory();
    this._changed();
  }

  /** Where to look, and how far. A short walk does not trigger a new ask. */
  setArea(lat, lon, km) {
    const prev = this.area;
    this.area = { lat, lon, km };
    if (!prev || prev.km !== km || haversine(prev.lat, prev.lon, lat, lon) > 2000) {
      for (const kind of ['aircraft', 'vessels']) this._schedule(kind, 0);
    }
  }

  start() {
    this.running = true;
    this.paused = false;
    for (const kind of ['aircraft', 'vessels']) this._schedule(kind, 0);
  }

  stop() {
    this.running = false;
    for (const kind of ['aircraft', 'vessels']) {
      this._cancel(kind);
      this.data[kind] = [];
      this._forget(kind);
      if (this.state[kind].status !== 'off') this.state[kind] = blank(this.want[kind] && this.relay ? 'idle' : 'off');
    }
    this._changed();
  }

  /** The page went to the background: stop asking until it comes back. */
  pause() {
    this.paused = true;
    for (const kind of ['aircraft', 'vessels']) this._cancel(kind);
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    for (const kind of ['aircraft', 'vessels']) {
      const stale = this.now() - this.state[kind].at > FEEDS[kind].every;
      this._schedule(kind, stale ? 0 : FEEDS[kind].every);
    }
    this._pumpHistory();
  }

  /** Ask again now — after the relay was fixed, updated or given credentials. */
  retry() {
    for (const kind of ['aircraft', 'vessels']) {
      if (this.state[kind].status === 'unconfigured' || this.state[kind].status === 'error') {
        this.state[kind] = blank(this.want[kind] && this.relay ? 'idle' : 'off');
      }
      this.fails[kind] = 0;
      this.historyOff[kind] = null;
      this.historyWait[kind] = 0;
      this._schedule(kind, 0);
    }
    this._pumpHistory();
    this._changed();
  }

  /** Every target still fresh enough to draw. */
  items() {
    const t = this.now();
    const out = [];
    for (const kind of ['aircraft', 'vessels']) {
      const max = FEEDS[kind].maxAgeS * 1000;
      for (const it of this.data[kind]) if (t - it.at <= max) out.push(it);
    }
    return out;
  }

  /** Ask the relay what it can do — the Settings "Test" button. */
  async test(relay = this.relay) {
    const base = relayBase(relay);
    if (!base) return { ok: false, error: 'That does not look like a web address.' };
    try {
      const res = await this.fetch(`${base}/`, { cache: 'no-store', signal: timeoutSignal(10000) });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) return { ok: false, error: body?.error ?? `The relay answered HTTP ${res.status}.` };
      return {
        ok: true, aircraft: !!body.aircraft, vessels: !!body.vessels, version: body.version ?? null,
        // A relay from before tracks says nothing about them.
        tracks: body.tracks ? { aircraft: !!body.tracks.aircraft, vessels: !!body.tracks.vessels } : null,
      };
    } catch (e) {
      return { ok: false, error: describe(e) };
    }
  }

  _cancel(kind) {
    if (this.timer[kind]) this.timers.clear(this.timer[kind]);
    this.timer[kind] = 0;
    this.seq[kind]++;                 // an answer already on its way is ignored
  }

  _schedule(kind, delay) {
    if (!this.running || this.paused || !this.want[kind] || !this.relay || !this.area) return;
    if (this.state[kind].status === 'unconfigured') return;
    this._cancel(kind);
    this.timer[kind] = this.timers.set(() => this._poll(kind), delay);
  }

  async _poll(kind) {
    this.timer[kind] = 0;
    if (!this.running || this.paused || !this.want[kind] || !this.relay || !this.area) return;
    const f = FEEDS[kind];
    const { lat, lon, km } = this.area;
    const seq = ++this.seq[kind];
    const url = `${this.relay}/${f.path}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&km=${Math.round(clamp(km, 1, 150))}`;
    if (this.state[kind].status !== 'ok') this._set(kind, { status: 'loading' });
    let delay = f.every;
    try {
      const res = await this.fetch(url, { cache: 'no-store', signal: timeoutSignal(15000) });
      if (seq !== this.seq[kind]) return;
      const body = await res.json().catch(() => null);
      if (seq !== this.seq[kind]) return;
      if (kind === 'vessels' && res.status === 501) {
        // The relay has no BarentsWatch client: nothing will change until it does.
        this.data.vessels = [];
        this._set(kind, { ...blank('unconfigured'), error: body?.error ?? null });
        return;
      }
      if (!res.ok) throw new Error(body?.error ?? `The relay answered HTTP ${res.status}.`);
      const received = this.now();
      const items = kind === 'aircraft' ? normaliseAircraft(body, received) : normaliseVessels(body, received);
      this.data[kind] = items;
      this._record(kind, items);
      this._pumpHistory();
      this.fails[kind] = 0;
      this._set(kind, {
        status: 'ok', count: items.length, error: null, unreachable: false, at: received,
        source: body?.source ?? null, site: body?.site ?? null, globe: body?.globe ?? null,
      });
    } catch (e) {
      if (seq !== this.seq[kind]) return;
      this.fails[kind]++;
      delay = Math.min(120000, f.every * 2 ** Math.min(4, this.fails[kind]));
      const max = f.maxAgeS * 1000, t = this.now();
      this.data[kind] = this.data[kind].filter(it => t - it.at <= max);
      this._set(kind, {
        status: 'error', count: this.data[kind].length, error: describe(e), unreachable: e instanceof TypeError,
      });
    } finally {
      if (seq === this.seq[kind] && this.running && !this.paused && this.want[kind] &&
          this.state[kind].status !== 'unconfigured') {
        this.timer[kind] = this.timers.set(() => this._poll(kind), delay);
      }
    }
  }

  _set(kind, patch) {
    this.state[kind] = { ...this.state[kind], ...patch };
    this._changed();
  }

  _changed() {
    try { this.onChange?.(this); } catch (e) { console.error(e); }
  }
}

function timeoutSignal(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}
