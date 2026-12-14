// ---------------------------------------------------------------------------
// What the crosshair is on, and the cards: the tag beside the crosshair, the
// colour of its ring, and the full card a tap opens.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { haversine } from '../geo.js';
import { pickPoint } from '../horizon.js';
import { VirtualOrientation } from '../sensors.js';
import { declination, modelValidity } from '../geomagnetic.js';
import { facts, fmtCoords, geonamesUrl, islandSubject, osmUrl, otherNames, peakSource, peakSubject, peekFigures, peekLine, placeSource, placeSubject, poiSubject, prominenceLine, relativeHeight, ridgeSubject, situation, trafficDetail, trafficLinks, trafficSource, trafficSubject, wikipediaUrl } from '../details.js';
import { app, canvas, pois, renderer, ui } from './state.js';
import { invalidate } from './loop.js';
import { keepInSight, loadDetailExtras } from './cardactions.js';
import { wholePathView } from './wholepath.js';

// ===========================================================================
// Information cards
//
// The crosshair finds what it rests on — one of your points, a named summit,
// an aircraft or a ship, a town, or bare skyline — and takes its colour, and
// its label lights up. Nothing more until you tap the screen: then a
// one-line card, the peek, stands beside the crosshair. Tapping the peek (or
// the subject again), or a label anywhere in the view, opens the full card:
// the line of sight as a cross-section, the figures for a map and compass,
// when the sun is on it, and what you can do with it. The words come from
// details.js.
// ===========================================================================

const AIM = {
  poi: 42, peak: 46,       // px from the crosshair that count as "on it"
  hold: 66,                // ...and how far the current subject may drift
  ridgeDeg: 1.6, ridgeHoldDeg: 2.4,
  grace: 1200,             // ms a peek outlives losing its subject (hand shake)
};

/** One of your points within a summit's footprint: its notes join the card. */
export function pointAt(s) {
  if (s.kind !== 'peak') return null;
  return pois.list().find(p => haversine(p.lat, p.lon, s.lat, s.lon) < 80) ?? null;
}

const firstLine = (t) => String(t ?? '').split('\n').find(l => l.trim())?.trim() ?? '';

/**
 * A point you marked on a named summit belongs to that summit's card (its
 * notes are shown there, with a button to edit them), so aiming at or
 * tapping it opens the summit rather than hiding it behind your own mark.
 */
export function summitFor(poi, peakHits) {
  const hit = (peakHits ?? []).find(h => haversine(h.peak.lat, h.peak.lon, poi.lat, poi.lon) < 80);
  return hit ? peakSubject(hit.peak) : null;
}

/**
 * What the crosshair is on. The subject already shown keeps a wider catch
 * and a head start, so a hand-held phone hovering between two summits does
 * not flick the card back and forth.
 */
function aimedSubject() {
  const r = app.lastResult;
  if (!r || !app.horizon) return null;
  const cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
  const cur = app.aimed?.key ?? app.peek?.key;
  const nearest = (hits, keyOf, radius) => {
    let best = null, bd = Infinity;
    for (const hit of hits) {
      const mine = keyOf(hit) === cur;
      const d = Math.hypot(hit.x - cx, hit.y - cy) - (mine ? 12 : 0);
      if (d < (mine ? AIM.hold : radius) && d < bd) { bd = d; best = hit; }
    }
    return best;
  };
  const poi = nearest(r.poiHits ?? [], h => `o${h.poi.id}`, AIM.poi);
  if (poi) return summitFor(poi.poi, r.peakHits) ?? poiSubject(poi.poi);
  // An aircraft passing a summit: whichever is nearer the crosshair.
  const craft = nearest(r.trafficHits ?? [], h => `t:${h.item.id}`, AIM.peak);
  const peak = nearest(r.peakHits ?? [], h => `p${h.peak.id}`, AIM.peak);
  const off = (hit) => (hit ? Math.hypot(hit.x - cx, hit.y - cy) : Infinity);
  if (craft && off(craft) <= off(peak)) return trafficSubject(craft.item);
  if (peak) return peakSubject(peak.peak);
  const place = nearest(r.placeHits ?? [], h => `l${h.place.id}`, AIM.poi);
  if (place) return placeSubject(place.place);
  // On an island's land, anywhere on it: the island, its name point seen or not.
  const isle = islandAimed(r);
  if (isle) return isle;
  const c = r.center;
  if (c && c.dist > 0) {
    const tol = cur?.startsWith('r') ? AIM.ridgeHoldDeg : AIM.ridgeDeg;
    if (Math.abs(r.pitch - c.angle) < tol) return ridgeSubject(c, app.horizon, renderer.peaks);
  }
  return null;
}

/**
 * The island whose ground lies under the crosshair (islands.js), or null —
 * also just above an island's outline, so its skyline counts as its own.
 */
function islandAimed(r) {
  const isl = app.islands, h = app.horizon, c = r.center;
  if (!isl || isl.horizon !== h || !c || !(c.dist > 0)) return null;
  if (r.pitch > c.angle + AIM.ridgeDeg) return null;          // the sky
  const angle = Math.min(r.pitch, c.angle - 0.02);
  const at = pickPoint(h, r.heading, angle);
  if (!at) return null;
  const hit = isl.at(at.az, at.dist);
  return hit ? islandSubject(hit.place, { ...at, angle }) : null;
}

/**
 * Each frame: what the crosshair rests on (`app.aimed`). It lights up at
 * once. With the tag switched on (settings.showTag) its peek stands beside
 * the crosshair at once too, and stays while the crosshair stays on it —
 * unless a tap put it away. Switched off, no peek: a tap opens the card.
 */
export function updateAim() {
  if (!app.lastResult || performance.now() < app.cardArmedAt) return;
  if (ui.detailOpen || app.placing || ui.poiEditorOpen) return;
  const s = aimedSubject();
  if (s) {
    clearTimeout(app.peekTimer);
    app.peekTimer = 0;
    const moved = s.key !== app.aimed?.key;
    app.aimed = s;
    if (moved) {
      // Something else under the crosshair: it lights up, and the peek of
      // the last one goes — the new one's stands there at once, if the tag
      // is on.
      app.peekAsked = null;
      if (app.peek) { app.peek = null; ui.hidePeek(); }
      select(s);
      if (settings.showTag) askPeek();
      return;
    }
    if (!settings.showTag && app.peek) dismissPeek();     // switched off meanwhile
    if (app.peekAsked !== s.key) return;
    if (s.key !== app.peek?.key) {
      app.peek = s;
      app.peekAt = performance.now();
      ui.showPeek(peekView(s));
    } else if (s.traffic && performance.now() - app.peekAt > 1000) {
      // Same aircraft or ship, new numbers: it has moved.
      app.peek = s;
      app.peekAt = performance.now();
      ui.showPeek(peekView(s), { refresh: true });
    }
    return;
  }
  // Lost it: wait a moment before letting go, in case the hand comes back.
  // A timer rather than the next frame, because a still view draws no frames.
  if (app.aimed && !app.peekTimer) {
    app.peekTimer = setTimeout(() => {
      app.peekTimer = 0;
      if (!ui.detailOpen) clearPeek();
    }, AIM.grace);
  }
}

/**
 * A tap on the view asked for the peek of what the crosshair rests on:
 * shown now, and kept while the crosshair stays on it. False when the
 * crosshair rests on nothing.
 */
export function askPeek() {
  const s = app.aimed;
  if (!s || ui.detailOpen) return false;
  app.peekAsked = s.key;
  app.peek = s;
  app.peekAt = performance.now();
  select(s);
  ui.showPeek(peekView(s));
  return true;
}

/** Put the peek away; what the crosshair rests on stays lit, and a tap brings it back. */
export function dismissPeek() {
  app.peekAsked = null;
  if (!app.peek) return;
  app.peek = null;
  ui.hidePeek();
}

export function clearPeek() {
  clearTimeout(app.peekTimer);
  app.peekTimer = 0;
  app.aimed = null;
  app.peekAsked = null;
  if (!app.peek) {
    ui.hidePeek();
    if (!app.detail) select(null);
    return;
  }
  app.peek = null;
  ui.hidePeek();
  if (!app.detail) select(null);
}

/** Light up the subject in the view: its label, its point, or a ring. */
/** The crosshair's colour for a subject (renderer.js). */
const aimToneOf = (s) => (!s ? null : s.traffic ? s.kind : s.kind === 'ridge' ? (s.sea ? 'water' : 'ridge')
  : s.kind === 'place' ? (s.water ? 'water' : 'place') : s.kind);

export function select(s) {
  renderer.aimTone = aimToneOf(s);
  renderer.selectedId = s?.kind === 'peak' ? s.id : null;
  renderer.selectedPoiId = s?.kind === 'poi' ? s.id : null;
  renderer.selectedPlaceId = s?.kind === 'place' ? s.id : null;
  renderer.selectedTrafficId = s?.traffic ? s.id : null;
  renderer.focus = s?.kind === 'ridge' && (app.detail?.key === s.key) ? { az: s.az, angle: s.angle, kind: 'ridge' } : null;
  invalidate();
}

/** Heights read off the terrain model wear a ≈; mapped ones and the sea do not. */
const isApprox = (s) => (s.kind === 'peak' ? !s.eleFromMap : s.kind === 'ridge' ? !s.sea : s.kind === 'place' ? !s.water : false);

const KIND_ICON = (s) => (s.kind === 'peak' ? 'k-summit' : s.kind === 'poi' ? `k-${s.poiKind}`
  : s.kind === 'place' ? (s.water ? 'k-water' : s.onWater ? 'i-island' : 'i-town')
  : s.sea ? 'k-water' : 'i-ridge');

/** The main figure for an aircraft (its height) or a ship (its speed). */
function trafficHero(s) {
  if (s.kind === 'aircraft') return { ele: s.ele, unit: 'm', approx: false };
  const kn = (s.speed ?? 0) / 0.514444;
  return { ele: kn < 10 ? kn.toFixed(1) : String(Math.round(kn)), unit: 'kn', approx: false };
}

const TRAFFIC_ICON = (s) => (s.kind === 'vessel' ? 'i-ship' : 'i-plane');

function peekView(s) {
  if (s.traffic) {
    const hero = trafficHero(s);
    return { kind: s.kind, icon: TRAFFIC_ICON(s), title: s.title, line: peekLine(s), figures: peekFigures(s, hero), note: '', ...hero };
  }
  const mine = pointAt(s);
  return {
    kind: s.kind,
    water: (s.kind === 'poi' && s.poiKind === 'water') || !!s.sea || !!s.onWater,
    icon: KIND_ICON(s),
    title: s.title,
    line: peekLine(s),
    figures: peekFigures(s, { approx: isApprox(s) }),
    note: s.kind === 'poi' ? firstLine(s.note) : mine ? firstLine(mine.note) || mine.title : '',
    ele: s.ele,
    approx: isApprox(s),
  };
}

/** Declination here and now, when the magnetic model can be trusted. */
function localDeclination() {
  if (!app.pos || !modelValidity(new Date()).valid) return null;
  return declination(app.pos.lat, app.pos.lon, app.horizon?.obsGround ?? 0, new Date());
}

const fmtDay = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

function sourceLine(s) {
  if (s.kind === 'peak') return peakSource(s);
  if (s.kind === 'poi') {
    const made = fmtDay(s.created), edited = fmtDay(s.updated);
    const when = made ? `Marked ${made}${edited && edited !== made ? `, edited ${edited}` : ''}. ` : '';
    return `${when}Kept in this browser — export your points to keep them safe.`;
  }
  if (s.kind === 'place') return placeSource(s);
  if (s.sea) return 'The sea’s surface, where your line of sight meets it; the horizon’s distance depends on how high you stand.';
  return 'Height read from the terrain model where your line of sight meets the skyline.';
}

function trafficView(s) {
  const links = trafficLinks(s);
  const air = s.kind === 'aircraft';
  return {
    kind: s.kind,
    traffic: true,
    icon: TRAFFIC_ICON(s),
    title: s.title,
    situation: situation(s),
    aka: [],
    note: null,
    ...trafficHero(s),
    rel: air ? (s.ground ? 'On the ground' : relativeHeight(s.ele, app.horizon?.obsElev)) : trafficDetail(s),
    prominence: air ? trafficDetail(s) : '',
    facts: facts(s),
    coords: fmtCoords(s.lat, s.lon),
    links,
    source: trafficSource(s),
    path: wholePathView(s),
    actions: {
      // Our own map first: you and it in one picture. The tracker's page
      // (its full history, its route) is one tap further.
      primary: { id: 'onmap', label: 'Show on map', icon: 'i-onmap' },
      go: links.length
        ? { id: 'tracker', label: s.kind === 'vessel' ? 'MyShipTracking' : 'Live tracker', icon: 'i-external' }
        : null,
    },
    lightTitle: '',
  };
}

function detailView(s) {
  if (s.traffic) return trafficView(s);
  const mine = pointAt(s);
  const wiki = s.kind === 'peak' || s.kind === 'place' ? wikipediaUrl(s.tags?.wikipedia) : null;
  return {
    kind: s.kind,
    water: (s.kind === 'poi' && s.poiKind === 'water') || !!s.sea || !!s.onWater,
    icon: KIND_ICON(s),
    title: s.title,
    situation: situation(s),
    aka: s.kind === 'peak' || s.kind === 'place' ? otherNames(s) : [],
    note: s.kind === 'poi'
      ? (s.note ? { head: '', text: s.note } : null)
      : mine ? { head: `Your point: ${mine.title}`, text: mine.note } : null,
    ele: s.ele,
    approx: isApprox(s),
    rel: relativeHeight(s.ele, app.horizon?.obsElev),
    prominence: prominenceLine(s),
    facts: facts(s, { decl: localDeclination() }),
    coords: fmtCoords(s.lat, s.lon),
    links: [
      geonamesUrl(s) && { label: 'GeoNames', href: geonamesUrl(s) },
      { label: 'OpenStreetMap', href: osmUrl(s) },
      wiki && { label: 'Wikipedia', href: wiki },
    ].filter(Boolean),
    source: sourceLine(s),
    actions: {
      primary: s.kind === 'poi' ? { id: 'edit', label: 'Edit', icon: 'i-edit' }
        : mine ? { id: 'editMine', label: 'Your point', icon: 'i-edit' }
        : { id: 'mark', label: s.kind === 'peak' ? 'Mark it' : 'Mark spot', icon: 'i-mark' },
      go: { id: 'go', label: s.kind === 'peak' ? 'Stand on top' : 'Stand there', icon: 'i-stand' },
    },
    lightTitle: s.kind === 'peak' ? 'Sun on the summit' : 'Sun on that spot',
  };
}

/** Open the full card for a subject (or switch the open card to it). */
export function openDetail(s) {
  if (!s || !app.horizon) return;
  clearTimeout(app.peekTimer);
  app.peekTimer = 0;
  app.peek = null;
  app.peekAsked = null;          // closed again, the card leaves no tag behind (with the tag on, the next look brings it)
  app.detail = s;
  app.lastPick = { s, at: Date.now() };
  select(s);
  ui.openDetail(detailView(s));
  if (!s.traffic) loadDetailExtras(s);
  // Only the synthetic view may be turned for you; over the camera the
  // drawing must stay locked to the picture it was aligned with.
  if (app.mode === 'virtual' && app.tracker instanceof VirtualOrientation) keepInSight(s);
}

ui.onPeekOpen = () => { if (app.peek) openDetail(app.peek); };

// A card about an aircraft or a ship follows it: fresh numbers every second,
// taken from the position drawn this frame. If it vanishes from the feed
// (landed, out of range) the card keeps the last numbers it had.
setInterval(() => {
  const s = app.detail;
  if (!s?.traffic || !ui.detailOpen) return;
  const it = renderer.traffic.find(t => t.id === s.id);
  if (!it) return;
  app.detail = trafficSubject(it);
  ui.refreshDetail(detailView(app.detail));
}, 1000);
