// ---------------------------------------------------------------------------
// The maps: the small one in the corner and the big one, its markers and
// following, its search (places, summits, your points, coordinates), its
// base maps, and what a tap on a summit, aircraft, ship or point opens.
// ---------------------------------------------------------------------------

import { FALLBACK_TILE_HOST, settings } from '../config.js';
import { DEG, bearing, destPoint, fmtElev, haversine } from '../geo.js';
import { compassWords, fmtCoords, fmtKm, peakSubject, poiSubject, situation, trafficSubject } from '../details.js';
import { DevMap, outsideBox } from '../devmap.js';
import { GlDevMap, hasWebGL, loadMapLibre } from '../devmap-gl.js';
import { PlaceSearch, searchTrouble } from '../places.js';
import { $, app, location, minimap, noGps, renderer, store, ui } from './state.js';
import { invalidate } from './loop.js';
import { recomputeView } from './viewpoint.js';
import { openDetail } from './cards.js';
import { mapWays } from './waysflow.js';

// The big map draws from the same elevation mirror the skyline chose.
const terrainMap = new DevMap($('devMapCanvas'), {
  tileUrl: (z, x, y) => (store.host ?? FALLBACK_TILE_HOST)(z, x, y),
});
export let devMap = terrainMap;     // becomes the detailed map on first opening, where it can run

// ===========================================================================
// The map
// ===========================================================================

function mapOpen() {
  return settings.showMap && app.running;
}

export function drawMap() {
  if (!mapOpen()) return;
  const r = app.lastResult;
  minimap.render({
    store,
    horizon: app.horizon,
    peaks: renderer.peaks,
    pois: renderer.pois,
    heading: r?.heading,
    hfov: r?.hfov,
    pos: app.pos,
    eyeHeight: settings.eyeOffset,
    traffic: renderer.traffic,
    selectedTrafficId: renderer.selectedTrafficId,
    layers: noGps.layers?.compass ? [noGps.layers.compass] : [],
  });
}

export function syncMapChrome() {
  const show = mapOpen();
  $('mapWrap').classList.toggle('hidden', !show);
  $('mapHint').textContent = app.mode === 'virtual' ? 'drag to move, tap for the map' : 'tap for the big map';
  document.body.classList.toggle('map-open', show);
  $('moveCtl').classList.toggle('hidden', !app.running || app.mode !== 'virtual');
  setTimeout(invalidate, 260);   // after the map's height transition
  invalidate();
}

// ===========================================================================
// The big map (expand on the compass map): search, look, put the viewpoint anywhere.
// Its zoom is its own — the camera view's zoom and the viewing distance are
// never touched by it.
// ===========================================================================

// Two renderers, one surface: the detailed MapLibre map when this browser
// can draw it, the terrain-only canvas map otherwise. `devMap` is whichever
// is in use; the first opening decides.
let glMap = null, glTried = false;

/** The viewshed as a ring of places, worked out once per viewpoint. */
let viewshedCache = { h: null, ring: null };
function viewshedRing() {
  const h = app.horizon;
  if (!h || !app.pos) return null;
  if (viewshedCache.h !== h) {
    const ring = [];
    const every = Math.max(1, Math.round(1 / h.azStep));        // about one point a degree
    for (let i = 0; i < h.n; i += every) {
      const d = Math.min(h.skyDist[i] || 0, settings.maxDist);
      ring.push(destPoint(app.pos.lat, app.pos.lon, Math.max(d, 1), i * h.azStep));
    }
    viewshedCache = { h, ring };
  }
  return viewshedCache.ring;
}

const devScene = () => {
  const it = focusItem();
  return {
    pos: app.pos,
    heading: app.lastResult?.heading,
    hfov: app.lastResult?.hfov,
    maxDist: settings.maxDist,
    peaks: renderer.peaks,
    hiddenPeaks: app.hiddenPeaks,
    namesArea: app.rawPeaks ? app.peakArea : null,
    pois: renderer.pois,
    traffic: renderer.traffic,
    viewshed: viewshedRing(),
    focus: it && app.pos ? { id: it.id, title: mapFocus.title || trafficSubject(it).title, sub: focusSub(it) } : null,
    selectedId: renderer.selectedId ?? (mapSpot?.kind === 'peak' ? mapSpot.id : null),
    ways: mapWays(),
    layers: noGps.layers?.map ? [noGps.layers.map] : [],
    // An aircraft's or ship's whole path, asked for on its card: the times along it.
    wholePath: app.wholePath ? { id: app.wholePath.id, points: app.wholePath.line ?? app.wholePath.points } : null,
  };
};
/** How much of the map's bottom the card covers, so the scale bar sits above it. */
const cardCover = () => {
  const card = document.querySelector('.dm-card');
  return card ? Math.max(0, window.innerHeight - card.getBoundingClientRect().top) : 0;
};
for (const m of [terrainMap]) {
  m.getScene = devScene;
  m.onMarker = (mk) => markerMoved(mk);
  m.onPick = (hit) => pickOnMap(hit);
  m.coveredBelow = cardCover;
}

export const devMapOpen = () => devMap.isOpen;

/** Trails or roads switched on or off: the big map follows. */
export function syncMapWays() {
  glMap?.setTrails(!!settings.showPaths);
  devMap.invalidate?.();
}

/** First opening: try the detailed map; keep the terrain map if it cannot run. */
async function chooseDevMap() {
  if (glTried) return;
  glTried = true;
  if (!hasWebGL()) return;
  $('dmPlace').textContent = 'Loading the map…';
  try {
    const maplibre = await loadMapLibre();
    glMap = new GlDevMap($('devMapGl'), $('devMapCanvas'), {
      demTiles: () => (store.host ?? FALLBACK_TILE_HOST)('{z}', '{x}', '{y}'),
      maplibre,
    });
    glMap.getScene = devScene;
    glMap.coveredBelow = cardCover;
    glMap.onMarker = (mk) => markerMoved(mk);
    glMap.onPick = (hit) => pickOnMap(hit);
    glMap.onNotice = (text) => ui.toast(text, { ttl: 5000 });
    glMap.marker = devMap.marker;
    glMap.lastView = devMap.view;
    glMap.setTrails(!!settings.showPaths);
    devMap = glMap;
  } catch (e) {
    console.warn('[SkylineAR] detailed map unavailable, using the terrain map:', e);
  }
}

let devOpening = false;

// ---- what you looked at in the view ------------------------------------------------
//
// The map opens on what you last opened a card about — in the view, or on
// the map — so you can see which summit, aircraft or ship it was: a summit,
// place or point marked and named, an aircraft or ship ringed and followed,
// framed with you. It stays the map's until you open another card, or put
// the marker somewhere else.

const PICK_FRESH_MS = 15 * 60 * 1000;
let mapSpot = null;           // the summit, place or point the marker stands on for you

/** The subject of the card open now, or of the last one opened (not long ago, and not far off). */
function recentPick() {
  if (app.detail) return app.detail;
  const p = app.lastPick;
  if (!p || Date.now() - p.at > PICK_FRESH_MS || !app.pos) return null;
  if (!p.s.traffic && haversine(app.pos.lat, app.pos.lon, p.s.lat, p.s.lon) > settings.maxDist * 1.5) return null;
  return p.s;
}

const sameSpot = (m, s) => !!m && !!s && Math.abs(m.lat - s.lat) < 1e-7 && Math.abs(m.lon - s.lon) < 1e-7;

/** The marker moved: if not by us onto what you picked, the pick is no longer the map's. */
function markerMoved(mk) {
  if (mapSpot && !sameSpot(mk, mapSpot)) mapSpot = null;
  if (mk && app.lastPick && !app.lastPick.s.traffic && !sameSpot(mk, app.lastPick.s)) app.lastPick = null;
  describeDevMarker(mk);
}

/** You and the summit, place or point, in one frame. */
const spotFrame = (s) => (s && app.pos ? { points: [app.pos, { lat: s.lat, lon: s.lon }], pad: mapPad(), maxZoom: 13, slack: 0.35 } : null);

/**
 * Open the big map: on the viewpoint, or — given `focus`, an aircraft or
 * ship — on the view that holds both you and it, with it ringed, named and
 * followed as it moves. Without one, on what you last opened a card about
 * (recentPick): an aircraft or ship as with `focus`, a summit, place or
 * point marked and named.
 */
export async function openDevMap({ focus = null } = {}) {
  if (!app.running || !app.pos || devMap.isOpen || devOpening) return;
  const pick = focus ? null : recentPick();
  const traffic = focus ?? (pick?.traffic ? pick : null);
  const spot = !traffic && pick ? pick : null;
  if (traffic) setMapFocus(traffic); else clearMapFocus();
  ui.toggleSettings(false);
  ui.closeDetail();
  $('devMap').classList.remove('hidden');
  document.body.classList.add('devmap-open');
  devOpening = true;
  try { await chooseDevMap(); } finally { devOpening = false; }
  if (!app.running || $('devMap').classList.contains('hidden')) return;     // closed while loading
  const gl = devMap === glMap;
  $('devMap').classList.toggle('gl', gl);
  $('btnDmBase').classList.toggle('hidden', !gl);
  // The card says what it is first, so the frame allows for its real height.
  if (mapFocus.id) describeFocus();
  if (spot) {
    mapSpot = spot;
    devMap.placeMarker({ lat: spot.lat, lon: spot.lon, name: spot.title });
  }
  const frame = focusFrame() ?? spotFrame(spot) ?? trackFrame();
  try {
    devMap.open({ center: app.pos, fitRadius: settings.maxDist, frame });
  } catch (e) {
    // WebGL can still refuse at the last moment (lost context, blocked GPU).
    console.warn('[SkylineAR] detailed map failed, using the terrain map:', e);
    devMap = terrainMap;
    $('devMap').classList.remove('gl');
    $('btnDmBase').classList.add('hidden');
    devMap.open({ center: app.pos, fitRadius: settings.maxDist, frame });
  }
  devMap.onUserMove = () => { if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); } };
  $('btnDmGps').classList.toggle('hidden', !(app.mode === 'ar' && app.devPos));
  syncFollowButton();
  describeDevMarker(devMap.marker);
}

// ---- an aircraft or ship on the big map ------------------------------------------

const mapFocus = { id: null, kind: null, title: '', follow: false, back: null };

function setMapFocus(s) {
  Object.assign(mapFocus, { id: s.id, kind: s.kind, title: s.title, follow: true, back: s });
}

function clearMapFocus() {
  Object.assign(mapFocus, { id: null, kind: null, title: '', follow: false, back: null });
}

const focusItem = () => (mapFocus.id ? renderer.traffic.find(t => t.id === mapFocus.id) ?? null : null);

/** What the map keeps clear: the search bar, the buttons, the card — and room for the name. */
const mapPad = () => ({ top: 110, right: 96, bottom: cardCover() + 46, left: 46 });

/** While tracking without GPS: the track so far, and the area the boat may be in. */
function trackFrame() {
  const ov = noGps.handle?.tracker.overlay();
  if (!ov?.here) return null;
  const { here, ellipse } = ov;
  const r = 2 * (ellipse?.a ?? 0) + 60;
  const kx = 111320 * Math.cos(here.lat * DEG);
  const points = [ov.origin, here, ...ov.fixes,
    { lat: here.lat + r / 110540, lon: here.lon }, { lat: here.lat - r / 110540, lon: here.lon },
    { lat: here.lat, lon: here.lon + r / kx }, { lat: here.lat, lon: here.lon - r / kx }];
  return { points, pad: mapPad(), maxZoom: 15, slack: 0.2 };
}

/** You and it, in one frame. */
function focusFrame() {
  if (!mapFocus.id || !app.pos) return null;
  const it = focusItem();
  const at = it ? it.pos : mapFocus.back;
  return at ? { points: [app.pos, { lat: at.lat, lon: at.lon }], pad: mapPad(), maxZoom: 13, slack: 0.35 } : null;
}

/** "9 544 m · 31.2 km" or "12 kn · 4.2 km": the figures beside the ring. */
function focusSub(it) {
  const d = haversine(app.pos.lat, app.pos.lon, it.pos.lat, it.pos.lon);
  if (it.kind === 'aircraft') return `${it.ground ? 'on the ground' : fmtElev(it.pos.alt)} · ${fmtKm(d)}`;
  const kn = (it.speed ?? 0) / 0.514444;
  return `${kn < 10 ? kn.toFixed(1) : Math.round(kn)} kn · ${fmtKm(d)}`;
}

function syncFollowButton() {
  const b = $('btnDmFollow');
  b.classList.toggle('hidden', !mapFocus.id);
  if (!mapFocus.id) return;
  b.querySelector('use').setAttribute('href', mapFocus.kind === 'vessel' ? '#i-ship' : '#i-plane');
  b.setAttribute('aria-pressed', String(mapFocus.follow));
  const t = mapFocus.title || (mapFocus.kind === 'vessel' ? 'the ship' : 'the aircraft');
  b.title = mapFocus.follow ? `Following ${t}` : `Follow ${t}`;
  b.setAttribute('aria-label', b.title);
}

$('btnDmFollow').onclick = () => {
  const it = focusItem();
  if (!it || !app.pos) return;
  mapFocus.follow = true;
  devMap.frameTo([app.pos, { lat: it.pos.lat, lon: it.pos.lon }], { pad: mapPad(), maxZoom: 13, slack: 0.35 });
  syncFollowButton();
};

/** The card under the map, while it shows the aircraft or ship and no marker. */
function describeFocus() {
  const it = focusItem();
  $('btnDmGo').disabled = true;
  if (!it) {
    $('dmPlace').textContent = `${mapFocus.title} has dropped out of the feed — it may have landed or moved out of range.`;
    $('dmCoords').textContent = '';
    return;
  }
  const s = trafficSubject(it);
  $('dmPlace').textContent = `${s.title}: ${situation(s)}`;
  $('dmCoords').textContent = `${fmtCoords(s.lat, s.lon)}, ${focusSub(it)}`;
}

// Once a second while the map shows an aircraft or ship: keep its card
// current and, while following, when it reaches the edge of the clear part
// of the map, frame you and it together again — zooming out as it flies
// away, never in, so where it is stays plain relative to where you are.
setInterval(() => {
  if (!devMap.isOpen || !mapFocus.id) return;
  syncFollowButton();
  if (!devMap.marker) describeFocus();
  const it = focusItem();
  if (!it || !mapFocus.follow || !devMap.screenOf || !app.pos) return;
  const { w, h } = devMap.size();
  const pad = mapPad();
  if (!outsideBox(devMap.screenOf(it.pos.lat, it.pos.lon), w, h, pad) &&
      !outsideBox(devMap.screenOf(app.pos.lat, app.pos.lon), w, h, pad)) return;
  devMap.frameTo([app.pos, { lat: it.pos.lat, lon: it.pos.lon }], { pad, maxZoom: devMap.view.zoom, slack: 0.35 });
}, 1000);

/** The aircraft or ship of an open card, on the big map (already open: there). */
export function showOnMap(s) {
  if (devMap.isOpen) {
    ui.closeDetail();
    focusTraffic(s);
    return;
  }
  openDevMap({ focus: s });
}

/**
 * A whole path just fetched (wholepath.js): the big map framed on all of it
 * and on you, the aircraft or ship ringed but not followed, so the frame
 * stays on the path. Opened from the card, ✕ goes back to it.
 */
export async function showPathOnMap(s, points) {
  const step = Math.max(1, Math.floor(points.length / 300));
  const frame = points.filter((_, i) => i % step === 0);
  frame.push(points[points.length - 1]);
  if (app.pos) frame.push(app.pos);
  if (devMap.isOpen) {
    ui.closeDetail();
    focusTraffic(s);
  } else {
    await openDevMap({ focus: s });
  }
  if (!devMap.isOpen) return;
  mapFocus.follow = false;
  syncFollowButton();
  devMap.frameTo(frame, { pad: mapPad(), maxZoom: 13 });
}

/** Ring and follow an aircraft or ship on the open map, framed with you. */
function focusTraffic(s) {
  setMapFocus(s);
  devMap.placeMarker(null);
  syncFollowButton();
  describeFocus();
  const it = focusItem();
  if (it && app.pos) devMap.frameTo([app.pos, { lat: it.pos.lat, lon: it.pos.lon }], { pad: mapPad(), maxZoom: devMap.view.zoom, slack: 0.35 });
}

// ---- a tap on a summit, an aircraft, a ship or one of your points ----------------

/**
 * Something tapped on the big map becomes its focus — an aircraft or ship
 * ringed and followed, a summit or point marked — and its card opens over
 * the map: the same card as in the view, with what you can do from there.
 */
function pickOnMap(hit) {
  if (!app.horizon) return;
  hideResults();
  showBases(false);
  if (hit.kind === 'traffic') {
    const s = trafficSubject(hit.item);
    setMapFocus(s);
    devMap.placeMarker(null);
    syncFollowButton();
    openDetail(s);
    keepAboveCard(s.lat, s.lon);
    return;
  }
  const s = hit.kind === 'peak' ? peakSubject(hit.item) : poiSubject(hit.item);
  if (mapFocus.id) { clearMapFocus(); syncFollowButton(); }
  mapSpot = s;
  devMap.placeMarker({ lat: s.lat, lon: s.lon, name: s.title });
  openDetail(s);
  keepAboveCard(s.lat, s.lon);
}

/** With a card over the map, move the map so (lat, lon) shows in the strip above the card. */
function keepAboveCard(lat, lon) {
  requestAnimationFrame(() => {
    if (!devMap.isOpen) return;
    const { w } = devMap.size();
    const top = 110, bottom = Math.max(top + 80, ui.detailOpen ? ui.detailTop() : window.innerHeight);
    const at = devMap.screenOf(lat, lon);
    if (at.y > top + 10 && at.y < bottom - 30 && at.x > 40 && at.x < w - 70) return;    // in sight already
    devMap.bringTo(lat, lon, w / 2, (top + bottom) / 2);
  });
}


/**
 * Close the big map. `back`: it was opened from an aircraft's or ship's
 * card, so go back to that card (closing by hand, not by viewing from a
 * marker or ending the session).
 */
export function closeDevMap({ back = false } = {}) {
  hideResults();
  showBases(false);
  document.body.classList.remove('devmap-open');
  const from = back && app.running ? mapFocus.back : null;
  clearMapFocus();
  if (!devMap.isOpen) { $('devMap').classList.add('hidden'); return; }
  devMap.close();
  $('devMap').classList.add('hidden');
  invalidate();
  if (from) {
    const it = renderer.traffic.find(t => t.id === from.id);
    if (it) openDetail(trafficSubject(it));
  }
}

let markerAsk = 0;

/** The card under the map: where the marker is, in words and figures. */
function describeDevMarker(m) {
  const go = $('btnDmGo');
  const ask = ++markerAsk;
  if (!m && mapFocus.id && app.pos) { describeFocus(); return; }
  if (!m || !app.pos) {
    $('dmPlace').textContent = 'Search, or tap the map to place a marker.';
    $('dmCoords').textContent = '';
    go.disabled = true;
    return;
  }
  go.disabled = false;
  const d = haversine(app.pos.lat, app.pos.lon, m.lat, m.lon);
  const where = d < 60 ? 'right where you are viewing from'
    : `${fmtKm(d)} ${compassWords(bearing(app.pos.lat, app.pos.lon, m.lat, m.lon))} of the viewpoint`;
  $('dmPlace').textContent = m.name ? `${m.name}, ${where}.` : `${where[0].toUpperCase()}${where.slice(1)}.`;
  const coords = fmtCoords(m.lat, m.lon);
  $('dmCoords').textContent = coords;
  // One fine tile tells how high the ground is there.
  store.sample(m.lat, m.lon, 0).then((elev) => {
    if (ask === markerAsk) $('dmCoords').textContent = `${coords}, ground ${fmtElev(elev)}`;
  }).catch(() => { /* offline: the coordinates stand alone */ });
}

/** Stand at the marker. In camera view it stands in for GPS until Back to GPS. */
function viewFromMarker() {
  const m = devMap.marker;
  if (!m || !app.running) return;
  closeDevMap();
  devMap.placeMarker(null);
  $('dmQuery').value = '';
  if (app.mode === 'ar') {
    app.devPos = true;
    ui.toast('Viewing from the marker. GPS is set aside until you choose Back to GPS on the map.', { ttl: 6000 });
  }
  recomputeView({ lat: m.lat, lon: m.lon, why: 'map' });
}

export async function backToGps() {
  app.devPos = false;
  closeDevMap();
  let fix = app.gpsFix;
  if (!fix) {
    try {
      const p = await location.getOnce();
      fix = { lat: p.coords.latitude, lon: p.coords.longitude };
    } catch (e) {
      ui.toast(e.message, { error: true });
      return;
    }
  }
  recomputeView({ lat: fix.lat, lon: fix.lon, why: 'gps' });
}

// ---- search: places, summits, your points, coordinates ----------------------------

const placeSearch = new PlaceSearch();
const search = { results: [], active: -1, timer: 0, seq: 0 };

function hideResults() {
  clearTimeout(search.timer);
  search.results = [];
  search.active = -1;
  $('dmResults').classList.add('hidden');
  $('dmResults').replaceChildren();
  $('dmQuery').setAttribute('aria-expanded', 'false');
  $('dmQuery').removeAttribute('aria-activedescendant');
}

function showMessage(text) {
  const li = document.createElement('li');
  li.className = 'dm-msg';
  li.setAttribute('role', 'presentation');
  li.textContent = text;
  $('dmResults').replaceChildren(li);
  $('dmResults').classList.remove('hidden');
  $('dmQuery').setAttribute('aria-expanded', 'true');
}

function showResults(results) {
  search.results = results;
  search.active = -1;
  const list = $('dmResults');
  list.replaceChildren(...results.map((r, i) => {
    const li = document.createElement('li');
    li.id = `dmRes${i}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    const name = document.createElement('span');
    name.className = 'r-name';
    name.textContent = r.name;
    const dist = document.createElement('span');
    dist.className = 'r-dist';
    if (app.pos) dist.textContent = fmtKm(haversine(app.pos.lat, app.pos.lon, r.lat, r.lon));
    const what = document.createElement('span');
    what.className = 'r-what';
    const kind = document.createElement('b');
    kind.textContent = r.kind;
    what.append(kind, r.detail ? `  ${r.detail}` : '');
    li.append(name, dist, what);
    li.addEventListener('pointerdown', (e) => e.preventDefault());   // keep the field's focus
    li.addEventListener('click', () => chooseResult(i));
    return li;
  }));
  list.classList.toggle('hidden', !results.length);
  $('dmQuery').setAttribute('aria-expanded', String(!!results.length));
}

function setActive(i) {
  const n = search.results.length;
  if (!n) return;
  search.active = (i + n) % n;
  [...$('dmResults').children].forEach((li, k) => li.setAttribute('aria-selected', String(k === search.active)));
  $('dmQuery').setAttribute('aria-activedescendant', `dmRes${search.active}`);
  $(`dmRes${search.active}`)?.scrollIntoView({ block: 'nearest' });
}

async function runSearch({ submit = false } = {}) {
  const q = $('dmQuery').value.trim();
  const seq = ++search.seq;
  if (!q) { hideResults(); return; }
  if (submit && search.results.length && !search.stale) { chooseResult(Math.max(0, search.active)); return; }
  if (q.length >= 3 || submit) showMessage('Searching…');
  try {
    const { results, error } = await placeSearch.search(q, {
      near: devMap.view?.center ?? app.pos,
      local: { peaks: renderer.peaks, pois: renderer.pois },
      submit,
    });
    if (seq !== search.seq) return;
    search.stale = false;
    if (results.length) {
      showResults(results);
      if (submit) chooseResult(0);
    } else if (error) showMessage(searchTrouble(error));
    else if (q.length >= 3 || submit) showMessage(`Nothing found for “${q}”.`);
    else hideResults();
  } catch {
    /* a newer search took over */
  }
}

function chooseResult(i) {
  const r = search.results[i];
  if (!r) return;
  hideResults();
  $('dmQuery').value = r.name;
  $('dmQuery').blur();
  if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); }
  devMap.flyTo(r);
  devMap.placeMarker({ lat: r.lat, lon: r.lon, name: r.source === 'coords' ? null : r.name });
}

$('dmQuery').addEventListener('input', () => {
  search.stale = true;
  clearTimeout(search.timer);
  search.timer = setTimeout(() => runSearch(), 320);
});
$('dmQuery').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(search.active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(search.active - 1); }
  else if (e.key === 'Escape') {
    e.preventDefault();
    if (!$('dmResults').classList.contains('hidden')) hideResults();
    else if ($('dmQuery').value) $('dmQuery').value = '';
    else $('dmQuery').blur();
  }
});
$('dmSearch').addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(search.timer);
  if (search.active >= 0 && !search.stale) chooseResult(search.active);
  else runSearch({ submit: true });
});
$('dmQuery').addEventListener('focus', () => showBases(false));

// ---- base map ---------------------------------------------------------------------

function showBases(show) {
  $('dmBases').classList.toggle('hidden', !show);
  $('btnDmBase').setAttribute('aria-expanded', String(show));
  if (show) {
    const current = glMap?.base ?? 'map';
    for (const b of $('dmBases').querySelectorAll('[data-base]')) b.setAttribute('aria-checked', String(b.dataset.base === current));
  }
}
$('btnDmBase').onclick = () => showBases($('dmBases').classList.contains('hidden'));
for (const b of $('dmBases').querySelectorAll('[data-base]')) {
  b.onclick = () => { glMap?.setBase(b.dataset.base); showBases(false); };
}

$('btnDmClose').onclick = () => closeDevMap({ back: true });
$('btnDmIn').onclick = () => devMap.zoomBy(1);
$('btnDmOut').onclick = () => devMap.zoomBy(-1);
$('btnDmHome').onclick = () => {
  if (!app.pos) return;
  if (mapFocus.follow) { mapFocus.follow = false; syncFollowButton(); }
  devMap.centreOn(app.pos.lat, app.pos.lon);
};
$('btnDmGo').onclick = () => viewFromMarker();
$('btnDmGps').onclick = () => backToGps();
$('btnMapExpand').onclick = () => openDevMap();
