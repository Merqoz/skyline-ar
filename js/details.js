// ---------------------------------------------------------------------------
// What the information cards say.
//
// A card is about a "subject": a named summit, one of your own points, or a
// stretch of skyline with no name. These functions turn a subject into the
// sentences and figures on its card. They touch no DOM, so every word the
// app prints about a place can be tested — and the wording is the design:
// a card says "On your skyline, 21 km to the west-south-west" rather than
// stacking up labels for the reader to assemble.
// ---------------------------------------------------------------------------

import { COARSE_BANDS, EFFECTIVE_EARTH_RADIUS, zoomForDistance } from './config.js';
import { RAD, cardinal, destPoint, fmtElev, haversine, wrap360 } from './geo.js';
import { computeHorizon, planTiles } from './horizon.js';
import { kindOf } from './poi.js';
import { KV_TYPE_WORDS } from './kartverket.js';
import { PLACE_KINDS } from './placenames.js';
import { navStatusWords, trafficKindWords, trafficTitle } from './traffic.js';
import { sunClear, sunPosition, sunlitIntervals, terrainSunEvents } from './sun.js';

// ---- subjects ---------------------------------------------------------------

/**
 * A summit from peaks.js, as a card subject. One whose summit is out of
 * sight behind a top of its own mountain (falsepeaks.js) is drawn on that
 * top: `behind` says how far behind it the summit is.
 */
export function peakSubject(p) {
  return {
    kind: 'peak',
    key: `p${p.id}`,
    id: p.id,
    title: p.name ?? 'Unnamed summit',
    named: !!p.name,
    lat: p.lat, lon: p.lon,
    ele: p.ele ?? null,
    eleFromMap: p.eleSource !== 'dem' && p.ele != null,
    sightElev: p.eleGeom ?? p.ele ?? 0,
    dist: p.dist, az: p.az, angle: p.angle,
    status: p.onSkyline ? 'skyline' : p.visible === false ? 'hidden' : 'front',
    visible: p.visible !== false,
    behind: p.behind ? { m: p.behind.m } : null,
    // Where the line of sight to the summit itself runs (for one drawn on a
    // top in front of it, not where the label is), and whether it is clear.
    sightAz: p.sightAz ?? p.az,
    sightClear: !p.behind && p.visible !== false,
    source: p.source ?? 'osm',
    tags: p.tags ?? {},
  };
}

/** A town, an island or a name on the water (placenames.js), as a card subject. */
export function placeSubject(p) {
  const k = PLACE_KINDS[p.kind] ?? {};
  return {
    kind: 'place',
    key: `l${p.id}`,
    id: p.id,
    placeKind: p.kind,
    what: k.label ?? 'Place',
    onWater: k.group === 'sea',
    water: !!k.water,
    title: p.name,
    named: true,
    lat: p.lat, lon: p.lon,
    ele: p.ele ?? null,
    sightElev: p.sightElev ?? p.ele ?? 0,
    dist: p.dist, az: p.az, angle: p.angle,
    status: p.visible === false ? 'hidden' : 'front',
    visible: p.visible !== false,
    population: p.population ?? null,
    osmType: p.osmType ?? null, osmId: p.osmId ?? null,
    source: p.source ?? 'osm', geonamesId: p.geonamesId ?? null,
    tags: p.tags ?? {},
  };
}

/**
 * An island under the crosshair, found by its land (islands.js): the card
 * is the island's, the distance and direction those of the ground aimed at
 * — its name may stand well inland, out of sight.
 */
export function islandSubject(p, at) {
  return {
    ...placeSubject({ ...p, lat: at.lat, lon: at.lon, dist: at.dist, az: at.az, angle: at.angle, ele: at.elev, sightElev: at.elev, visible: true }),
    byLand: true,
  };
}

const article = (word) => (/^[aeiou]/i.test(word) ? 'An' : 'A');
const people = (n) => `${Math.round(n).toLocaleString('en-US').replace(/,/g, '\u2009')} people`;

/** One of your own points (already annotated by poi.js). */
export function poiSubject(p) {
  return {
    kind: 'poi',
    key: `o${p.id}`,
    id: p.id,
    title: p.title || 'Untitled',
    poiKind: kindOf(p.kind).id,
    note: p.note ?? '',
    created: p.created ?? null,
    updated: p.updated ?? null,
    lat: p.lat, lon: p.lon,
    ele: p.elev ?? null,
    sightElev: p.elev ?? 0,
    dist: p.dist ?? 0, az: p.az ?? 0, angle: p.angle ?? 0,
    status: p.visible === false ? 'hidden' : p.onSkyline ? 'skyline' : 'front',
    visible: p.visible !== false,
  };
}

/**
 * The skyline under the crosshair, which has no name of its own. It borrows
 * one from the nearest named summit when there is one close by, because
 * "the ridge near Vesletind" is a place and "a ridge" is not.
 */
export function ridgeSubject(center, horizon, peaks = []) {
  const az = wrap360(center.az);
  const at = destPoint(horizon.lat, horizon.lon, center.dist, az);
  let near = null, nd = 2000;
  for (const pk of peaks) {
    if (!pk.name) continue;
    const dd = haversine(at.lat, at.lon, pk.lat, pk.lon);
    if (dd < nd) { nd = dd; near = pk; }
  }
  // Where the skyline is the sea's own edge, say so: on a coast that is
  // most of the view, and "a ridge at 0 m" would be nonsense.
  const sea = center.elev <= 0.5;
  return {
    kind: 'ridge',
    key: `r${Math.round(az / 4) % 90}`,
    title: sea ? 'Sea horizon' : 'Skyline ridge',
    sea,
    near: near && !sea ? { name: near.name, dist: nd } : null,
    lat: at.lat, lon: at.lon,
    ele: center.elev,
    sightElev: center.elev,
    dist: center.dist, az, angle: center.angle,
    status: 'skyline',
    visible: true,
  };
}

/**
 * An aircraft or a ship, as traffic.js placed it this frame. Its numbers
 * change every second, so a card about it is rebuilt from a fresh one.
 */
export function trafficSubject(t) {
  return {
    kind: t.kind,                       // 'aircraft' | 'vessel'
    traffic: true,
    key: `t:${t.id}`,
    id: t.id,
    title: trafficTitle(t),
    what: trafficKindWords(t),
    lat: t.pos.lat, lon: t.pos.lon,
    ele: t.kind === 'aircraft' ? (t.ground ? t.pos.alt - 3 : t.pos.alt) : null,
    sightElev: t.pos.alt,
    dist: t.dist, az: t.az, angle: t.angle,
    status: t.hidden ? 'hidden' : 'front',
    visible: !t.hidden,
    speed: t.speed ?? null, track: t.track ?? null, vrate: t.vrate ?? null,
    ground: !!t.ground, age: t.age ?? 0,
    hex: t.hex, callsign: t.callsign, reg: t.reg, type: t.type,
    squawk: t.squawk, emergency: t.emergency, military: !!t.military,
    mmsi: t.mmsi, navStatus: t.navStatus, destination: t.destination, length: t.length,
    source: t.source, globe: t.globe, trailFrom: t.trailFrom ?? null,
  };
}

const moving = (s) => s.speed > 0.5 && s.track !== null && s.track !== undefined;

// ---- words ------------------------------------------------------------------

const WORD = { N: 'north', E: 'east', S: 'south', W: 'west' };

/** 'WSW' → 'west-south-west', the way a forecast would say it. */
export function compassWords(az) {
  const c = cardinal(az);
  if (c.length === 1) return WORD[c];
  if (c.length === 2) return `${WORD[c[0]]}-${WORD[c[1]]}`;
  return `${WORD[c[0]]}-${WORD[c[1]]}-${WORD[c[2]]}`;
}

/** Distances with the precision a walker uses: 850 m, 2.4 km, 21.3 km, 112 km. */
export function fmtKm(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  if (m < 100000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}

/** Height with the same thin grouping the labels use: 1 430 m. */
export const fmtHeight = (m) => fmtElev(m).replace(/ (?=\d)/g, ' ');

/** Where the subject is, in one sentence. */
export function situation(s) {
  if (s.dist < 60) return 'Right where you are standing.';
  const where = `${fmtKm(s.dist)} to the ${compassWords(s.az)}`;
  if (s.kind === 'aircraft' || s.kind === 'vessel') return trafficSituation(s, where);
  if (s.kind === 'place') {
    const what = s.what.toLowerCase();
    const size = s.population && !s.onWater ? ` of ${people(s.population)},` : '';
    if (s.status === 'hidden') return `${article(what)} ${what}${size} out of sight from here, ${where}.`;
    return `${article(what)} ${what}${size} ${where}.`;
  }
  if (s.sea) return `The edge of the sea, ${where}.`;
  if (s.behind) {
    const seen = s.status === 'front' ? `In front of the skyline, ${where}` : `On your skyline, ${where}`;
    return `${seen}. The summit itself is out of sight, ${fmtKm(s.behind.m)} behind the top you see.`;
  }
  if (s.status === 'hidden') return `Out of sight from here, ${where}.`;
  if (s.status === 'front') return `In front of the skyline, ${where}.`;
  if (s.kind === 'ridge' && s.near) {
    return `On your skyline, ${where}, ${s.near.dist < 150 ? 'at' : 'near'} ${s.near.name}.`;
  }
  return `On your skyline, ${where}.`;
}

function trafficSituation(s, where) {
  const going = moving(s) ? `, heading ${compassWords(s.track)}` : '';
  if (s.kind === 'aircraft') {
    if (s.ground) return `On the ground, ${where}.`;
    return s.status === 'hidden'
      ? `Behind the terrain from here, ${where}${going}.`
      : `In the air ${where}${going}.`;
  }
  if (s.status === 'hidden') return `Out of sight behind land, ${where}${going}.`;
  const state = navStatusWords(s.navStatus);
  const lead = state && state !== 'Under way' ? state : moving(s) ? 'Under way' : 'Lying still';
  return `${lead}, ${where}${going}.`;
}

/** The short version for the peek card. */
export function peekLine(s) {
  if (s.dist < 60) return 'Right here';
  const away = `${fmtKm(s.dist)} away`;
  if (s.traffic) return `${s.what}, ${away}${s.status === 'hidden' ? ', behind terrain' : ''}`;
  if (s.kind === 'poi') {
    const k = kindOf(s.poiKind).label;
    return `${k}, ${away}${s.status === 'hidden' ? ', out of sight' : ''}`;
  }
  if (s.kind === 'place') return `${s.what}, ${away}${s.status === 'hidden' ? ', out of sight' : ''}`;
  if (s.kind === 'ridge') return s.sea ? `${away}, where the sea meets the sky` : s.near ? `${away}, near ${s.near.name}` : `${away} on the skyline`;
  if (s.behind) return `${away}, the summit just out of sight`;
  if (s.status === 'front') return `${away}, in front of the skyline`;
  if (s.status === 'hidden') return `${away}, out of sight`;
  return `${away}, on the skyline`;
}

/**
 * The peek's short line, small enough to sit beside the crosshair: what
 * kind of thing it is (your points, places), else its height (a ship: its
 * speed), then how far. "1 430 m · 21.3 km", "≈604 m · 2.9 km", "Camp ·
 * 2.0 km". The sea horizon has no height worth saying: just the distance.
 * `ele`/`approx`/`unit` as the card's main figure (a ship's is a string).
 */
export function peekFigures(s, { ele = s.ele, approx = false, unit = 'm' } = {}) {
  const parts = [];
  if (s.kind === 'poi') parts.push(kindOf(s.poiKind).label);
  else if (s.kind === 'place') parts.push(s.what);
  else if (typeof ele === 'string') parts.push(`${ele} ${unit}`);
  else if (Number.isFinite(ele) && !s.sea) parts.push(`${approx ? '≈' : ''}${fmtHeight(ele)}`);
  parts.push(s.dist < 60 ? 'right here' : fmtKm(s.dist));
  return parts.join(' · ');
}

/** "1 420 m above you" — measured from your eye, so it holds when flying. */
export function relativeHeight(ele, eyeElev) {
  if (ele == null || eyeElev == null) return '';
  const dz = ele - eyeElev;
  if (Math.abs(dz) < 10) return 'Level with you';
  return `${fmtHeight(Math.abs(dz))} ${dz > 0 ? 'above' : 'below'} you`;
}

/** Declination-corrected bearing: what to set on a baseplate compass. */
export const magneticBearing = (trueAz, decl) => wrap360(trueAz - decl);

const deg3 = (a) => `${String(Math.round(wrap360(a)) % 360).padStart(3, '0')}°`;

const kmh = (ms) => `${Math.round(ms * 3.6)} km/h`;
const knots = (ms) => {
  const k = ms / 0.514444;
  return `${k < 10 ? k.toFixed(1) : Math.round(k)} kn`;
};

/** The figures under the profile. */
export function facts(s, { decl = null } = {}) {
  if (s.traffic) return trafficFacts(s);
  const out = [
    { id: 'dist', label: 'Distance', value: fmtKm(s.dist) },
    { id: 'bearing', label: 'Bearing', value: deg3(s.az), unit: cardinal(s.az), mono: true },
  ];
  if (decl != null && Number.isFinite(decl)) {
    out.push({ id: 'compass', label: 'On a compass', value: deg3(magneticBearing(s.az, decl)), unit: 'mag', mono: true });
  }
  if (s.dist >= 60) {
    out.push({ id: 'angle', label: s.angle >= 0 ? 'Look up' : 'Look down', value: `${Math.abs(s.angle).toFixed(1)}°` });
  }
  return out;
}

function trafficFacts(s) {
  const out = [
    { id: 'dist', label: 'Distance', value: fmtKm(s.dist) },
    { id: 'bearing', label: 'Bearing', value: deg3(s.az), unit: cardinal(s.az), mono: true },
  ];
  if (s.kind === 'aircraft') {
    out.push({ id: 'angle', label: s.angle >= 0 ? 'Look up' : 'Look down', value: `${Math.abs(s.angle).toFixed(1)}°` });
    if (s.speed !== null) out.push({ id: 'speed', label: 'Speed', value: kmh(s.speed) });
    if (s.track !== null) out.push({ id: 'track', label: 'Heading', value: deg3(s.track), unit: cardinal(s.track), mono: true });
    if (!s.ground && s.vrate !== null) {
      out.push({
        id: 'climb', label: s.vrate > 0.5 ? 'Climbing' : s.vrate < -0.5 ? 'Descending' : 'Climb',
        value: Math.abs(s.vrate) > 0.5 ? `${Math.abs(s.vrate).toFixed(Math.abs(s.vrate) < 10 ? 1 : 0)} m/s` : 'Level',
      });
    }
  } else {
    if (s.speed !== null) out.push({ id: 'speed', label: 'Speed', value: knots(s.speed) });
    if (moving(s)) out.push({ id: 'track', label: 'Course', value: deg3(s.track), unit: cardinal(s.track), mono: true });
    if (s.length) out.push({ id: 'len', label: 'Length', value: `${Math.round(s.length)} m` });
  }
  return out;
}

/** "12 s old", "3 min old" — how stale a traffic position is. */
export function ageWords(sec) {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} s old`;
  return `${Math.round(sec / 60)} min old`;
}

/** The second line under a target's main figure. */
export function trafficDetail(s) {
  if (s.kind === 'aircraft') {
    const bits = [s.what, s.reg].filter(Boolean);
    if (s.emergency) bits.unshift(`Emergency: ${s.emergency}`);
    return bits.join(', ');
  }
  const bits = [s.what];
  if (s.length) bits.push(`${Math.round(s.length)} m long`);
  return `${bits.join(', ')}${s.destination ? `, bound for ${s.destination}` : ''}`;
}

/** How far along a path of { lat, lon } points, in metres. */
export function pathLength(pts) {
  let m = 0;
  for (let i = 1; i < pts.length; i++) m += haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  return m;
}

/** When a path starts, as a clock says it: 14:05 today, 18:42 yesterday, or Mon 14:05 before that. */
export function sinceWords(ms, now = Date.now()) {
  const d = new Date(ms), today = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(today) - day(d)) / 86400000);
  if (days <= 0) return hm;
  if (days === 1) return `${hm} yesterday`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${hm}`;
}

/**
 * Where to see more, and where the numbers came from. A ship's page is
 * found by its MMSI on MyShipTracking; MarineTraffic no longer opens a ship
 * from its MMSI (such a link lands on its front map).
 */
export function trafficLinks(s) {
  if (s.kind === 'aircraft') {
    return s.globe && s.hex ? [{ label: `Follow on ${s.source ?? 'the tracker'}`, href: `${s.globe}?icao=${encodeURIComponent(s.hex)}` }] : [];
  }
  return /^\d{9}$/.test(String(s.mmsi ?? ''))
    ? [{ label: 'MyShipTracking', href: `https://www.myshiptracking.com/vessels/mmsi-${s.mmsi}` }]
    : [];
}

export function trafficSource(s) {
  const age = ageWords(s.age);
  if (s.kind === 'aircraft') {
    // The start of its trail, when another service told where it was before the view opened.
    const before = s.trailFrom && s.trailFrom !== s.source
      ? ` Its trail from before you opened the view: ${/network$/i.test(s.trailFrom) ? 'the ' : ''}${s.trailFrom}.` : '';
    return `Position from ${s.source ?? 'an open ADS-B feed'}, as volunteers’ receivers heard it, ${age}; between updates it is carried along its track. Height is the aircraft’s GPS height where it sends one.${before}`;
  }
  return `Position from the Norwegian Coastal Administration’s open AIS data via BarentsWatch, ${age}. Fishing boats under 15 m and leisure craft under 45 m are not included.`;
}

/** Where a summit's name and height came from, for the foot of its card. */
export function peakSource(s) {
  if (s.source === 'kartverket') {
    const what = KV_TYPE_WORDS[s.tags?.ssrType];
    return `Name from Kartverket’s place-name register${what ? `, which lists it as ${what}` : ''} (© Kartverket, CC BY 4.0). ` +
      'The register gives no height: it is read from the terrain model at the highest point by the name.';
  }
  return s.eleFromMap
    ? 'Name and height from OpenStreetMap; the ground from the AWS terrain tiles.'
    : 'Name from OpenStreetMap. No surveyed height is mapped, so the height is read from the terrain model.';
}

/** Where a town's or a water's name came from, for the foot of its card. */
export function placeSource(s) {
  if (s.byLand) {
    const by = s.source === 'kartverket' ? 'Kartverket’s place-name register (© Kartverket, CC BY 4.0)'
      : s.source === 'geonames' ? 'GeoNames (CC BY 4.0)' : 'OpenStreetMap';
    return `Name from ${by}. The ground you aimed at is the island’s: the terrain model shows land all the way to where its name stands.`;
  }
  if (s.source === 'kartverket') {
    const what = KV_TYPE_WORDS[s.tags?.ssrType];
    return `Name from Kartverket’s place-name register${what ? `, which lists it as ${what}` : ''} (© Kartverket, CC BY 4.0), ` +
      (s.water ? 'at the spot it gives.' : 'at the spot it gives; the height of the ground there from the terrain model.');
  }
  const from = s.source === 'geonames' ? 'GeoNames (CC BY 4.0)' : 'OpenStreetMap';
  return s.water
    ? `Name from ${from}, at the spot ${s.source === 'geonames' ? 'it gives' : 'the map letters it'}.`
    : `Name from ${from}; the height of the ground there from the terrain model.`;
}

/** "905 m prominence" — how far the summit stands above its highest saddle. */
export function prominenceLine(s) {
  return s.tags?.prominence ? `${fmtHeight(s.tags.prominence)} prominence` : '';
}

/** What the sight line tells you, as the profile's caption. */
export function sightCaption(prof, s) {
  if (s.dist < 60) return 'You are standing on it';
  if (prof?.blocker) {
    const b = prof.blocker;
    return `Hidden behind ${b.h > 1 ? `a ${fmtHeight(b.h)} rise` : 'the ground'} ${fmtKm(b.d)} out`;
  }
  if (prof?.graze) return `Just clears a rise ${fmtKm(prof.graze.d)} out`;
  return 'Nothing in the way';
}

/** "62.52000° N, 7.56000° E" */
export function fmtCoords(lat, lon) {
  return `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(5)}° ${lon >= 0 ? 'E' : 'W'}`;
}

// ---- links and sharing --------------------------------------------------------

/**
 * OpenStreetMap's wikipedia tag is "lang:Article title". Some mappers paste a
 * full URL instead; accept that too, but only for wikipedia.org.
 */
export function wikipediaUrl(tag) {
  if (!tag || typeof tag !== 'string') return null;
  const t = tag.trim();
  if (/^https?:\/\//i.test(t)) {
    try {
      const u = new URL(t);
      return /(^|\.)wikipedia\.org$/i.test(u.hostname) ? u.href : null;
    } catch { return null; }
  }
  const m = /^([a-z]{2,3}(?:-[a-z]{2,8})?):\s*(.+)$/i.exec(t);
  if (!m) return null;
  const title = m[2].trim().replace(/ /g, '_');
  return `https://${m[1].toLowerCase()}.wikipedia.org/wiki/${encodeURIComponent(title)}`;
}

/** The GeoNames page of a place that came from GeoNames (the place pack), else null. */
export function geonamesUrl(s) {
  return s.kind === 'place' && s.source === 'geonames' && Number.isInteger(s.geonamesId)
    ? `https://www.geonames.org/${s.geonamesId}` : null;
}

export function osmUrl(s) {
  // (A summit from Kartverket has no node: the map at its spot instead.)
  if (s.kind === 'peak' && Number.isInteger(s.id)) return `https://www.openstreetmap.org/node/${s.id}`;
  if (s.kind === 'place' && s.osmType && s.osmId != null) return `https://www.openstreetmap.org/${s.osmType}/${s.osmId}`;
  const la = s.lat.toFixed(5), lo = s.lon.toFixed(5);
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=15/${la}/${lo}`;
}

/** Alternative names worth showing (English name, alt_name), minus the main one. */
export function otherNames(s) {
  const t = s.tags ?? {};
  const seen = new Set([String(s.title).toLowerCase()]);
  const out = [];
  for (const raw of [t['name:en'], ...(String(t.alt_name ?? '').split(';'))]) {
    const v = String(raw ?? '').trim();
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
    if (out.length === 2) break;
  }
  return out;
}

/**
 * A link that opens this app where you are, facing the subject — so the
 * person you send it to sees what you are looking at.
 */
export function shareLink(base, obs, s) {
  const q = new URLSearchParams({
    lat: obs.lat.toFixed(5), lon: obs.lon.toFixed(5), virtual: '1', look: String(Math.round(s.az) % 360),
  });
  return `${base}?${q}`;
}

export function shareText(s) {
  const where = `${fmtKm(s.dist)} to the ${compassWords(s.az)} of me`;
  let line;
  if (s.kind === 'aircraft') line = `${s.title} (${s.what})${s.ground ? ' on the ground' : s.ele != null ? ` at ${fmtElev(s.ele)}` : ''}, ${where}.`;
  else if (s.kind === 'vessel') line = `${s.title} (${s.what}), ${where}.`;
  else if (s.kind === 'peak') line = `${s.title}${s.ele != null ? ` (${fmtElev(s.ele)})` : ''}, ${where}.`;
  else if (s.kind === 'poi') line = `${s.title}, ${where}.${s.note ? `\n${s.note}` : ''}`;
  else if (s.kind === 'place') line = `${s.title} (${s.what.toLowerCase()}), ${where}.`;
  else line = `${s.sea ? 'The sea horizon' : 'The skyline'} ${where}${s.near ? `, near ${s.near.name}` : ''}.`;
  return `${line}\n${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`;
}

// ---- sunlight at the subject ------------------------------------------------

const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function fmtDuration(min) {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** Angle of the sea's horizon from h metres up (negative: it lies below level). */
export function seaHorizonDip(h) {
  return h > 0 ? -Math.atan(Math.sqrt((2 * h) / EFFECTIVE_EARTH_RADIUS)) * RAD : 0;
}

/**
 * When the sun reaches and leaves a place, from that place's own horizon.
 *
 * Works the horizon out again from the subject — at one ray per degree and a
 * coarse zoom, because the sun's disc is half a degree wide and an evening's
 * timing only needs the broad shape of the land. Beyond the sampled range
 * the ground can only be at or above sea level, so the horizon is never
 * allowed below the sea's own: from a 1 400 m summit that is −1.1°.
 */
export async function lightAt(store, place, date, { signal, maxDist = 60000, azStep = 1 } = {}) {
  const plan = planTiles(place.lat, place.lon, maxDist, COARSE_BANDS);
  if (store.prefetch) await store.prefetch(plan, null, signal);
  if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');

  // Stand on the summit itself, not on the smoothed terrain model under it.
  const z0 = zoomForDistance(0, COARSE_BANDS);
  let ground = store.trySample(place.lat, place.lon, z0);
  if (ground === undefined) {
    await store.ensure(place.lat, place.lon, z0);
    ground = store.trySample(place.lat, place.lon, z0) ?? 0;
  }
  const eyeHeight = Math.max(2, (place.elev ?? ground) - ground + 2);

  const horizon = await computeHorizon(store, place.lat, place.lon, maxDist,
    { eyeHeight, azStep, bands: COARSE_BANDS, signal, fast: true });
  const dip = seaHorizonDip(horizon.obsElev);
  for (let i = 0; i < horizon.n; i++) if (horizon.skyline[i] < dip) horizon.skyline[i] = dip;

  return {
    horizon,
    events: terrainSunEvents(date, place.lat, place.lon, horizon),
    intervals: sunlitIntervals(date, place.lat, place.lon, horizon),
  };
}

/**
 * The light, in words. `there` is lightAt() for the subject, `here` the same
 * for you ({ events, intervals, horizon }), `now` the moment shown.
 */
export function lightSummary(s, there, here, now, place) {
  const up = s.kind === 'peak' ? 'the summit' : 'that spot';
  const Up = up[0].toUpperCase() + up.slice(1);
  const ev = there.events;
  const lines = [];

  if (ev.alwaysDown) lines.push(`No direct sun on ${up} today.`);
  else if (ev.alwaysUp) lines.push(`Sun on ${up} all day.`);
  else if (ev.rise && ev.set) lines.push(`First sun ${hhmm(ev.rise)}, last sun ${hhmm(ev.set)}.`);
  else if (ev.set) lines.push(`Last sun ${hhmm(ev.set)}.`);
  else if (ev.rise) lines.push(`First sun ${hhmm(ev.rise)}.`);

  // The comparison is the point: the summit catching the sun after it has
  // left you is alpenglow, and worth staying out for.
  const mine = here?.events;
  if (mine && !ev.alwaysDown) {
    const total = there.intervals.reduce((a, iv) => a + (iv.toMin - iv.fromMin), 0);
    if (mine.alwaysDown) {
      lines.push(`You get no direct sun today; ${up} has ${fmtDuration(total)} of it.`);
    } else if (ev.set && mine.set) {
      const late = (ev.set - mine.set) / 60000;
      const early = mine.rise && ev.rise ? (mine.rise - ev.rise) / 60000 : 0;
      if (late >= 3) lines.push(`${Up} keeps the sun ${fmtDuration(late)} after it leaves you.`);
      else if (late <= -3) lines.push(`${Up} loses the sun ${fmtDuration(-late)} before you do.`);
      else if (early >= 3) lines.push(`${Up} gets the sun ${fmtDuration(early)} before you do.`);
    }
  }

  let lit = null;
  if (now && place && there.horizon) {
    const sun = sunPosition(now, place.lat, place.lon);
    if (sun.elevation > -2) {
      lit = sunClear(now, place.lat, place.lon, there.horizon);
      lines.push(lit ? `In sunshine at ${hhmm(now)}.` : `In shade at ${hhmm(now)}.`);
    }
  }
  return { title: s.kind === 'peak' ? 'Sun on the summit' : 'Sun on that spot', lines, lit };
}

/** Local-clock minutes for a moment, for the 24-hour strip. */
export function clockMinutes(date) {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
}
