// ---------------------------------------------------------------------------
// Names: summits, small tops, towns and the names on the water. In Norway,
// Kartverket's register first (or, when Settings says so, OpenStreetMap
// first, with Kartverket's names standing in when its servers cannot
// answer); beyond the border OpenStreetMap's. Saved answers first, then our
// own packs, then the public name servers for what is still missing; what
// Settings → Names says about it; and marking which of them can be seen.
// ---------------------------------------------------------------------------

import { PEAK_CACHE_AREAS, settings } from '../config.js';
import { haversine } from '../geo.js';
import { PeakCache, annotatePeaks, dropOldPeakCaches } from '../peaks.js';
import { OverpassClient } from '../overpass.js';
import { fetchNames } from '../names.js';
import { Kartverket, KV_SOURCE, withAbroad } from '../kartverket.js';
import { reachesAbroad } from '../norway.js';
import { SummitPack } from '../peakpack.js';
import { PlacePack } from '../placepack.js';
import { PLACE_MARGIN_M, annotatePlaces, placeLayers } from '../placenames.js';
import { app, logFailure, renderer, store, ui } from './state.js';
import { invalidate } from './loop.js';
import { clockAt, MISSING, namesStatus } from '../status.js';

// ---- names: summits, small tops, towns and the names on the water --------------
//
// Kartverket first (the default): for a circle that reaches Norway, the
// register (kartverket.js) gives the summits and the places — summits go up
// as soon as they are in, places after. OpenStreetMap is asked only for
// what the register cannot give: the names beyond the border (norway.js
// tells when the circle reaches it) and unnamed tops, when those are
// switched on. Each source's answer is saved on its own, so a part that
// failed is asked for again without asking the other. When Kartverket
// cannot be asked and nothing of its is saved, OpenStreetMap gives
// everything, as when it comes first.
//
// OpenStreetMap first: saved answers first (instant, and offline): one
// younger than two months is used as it is; an older one is shown while a
// fresh one is had. Then the summit pack, if one is set up (peakpack.js:
// static files, no rate limits). Then one question per area to the Overpass
// servers for whatever is still missing — places, unnamed tops, or
// everything when there is no pack — through overpass.js, which keeps it
// polite: one at a time, at least 30 s of quiet after a server says it is
// busy, waits that survive a reload, a daily cap. When the servers cannot
// answer and no summits are on screen for here, Kartverket's names stand in
// for Norway; they never count as fresh, so the next visit asks the name
// servers again.
//
// While you move, the list in hand is re-tested from where you are
// (recomputeView); a new question goes only when you leave the circle it
// covers — and then only after you have settled for a moment, so jumping
// about the map asks once, for where you stop.

const overpass = new OverpassClient();
const kartverket = new Kartverket();
const summitPack = new SummitPack();
const placePack = new PlacePack();
export const peakCache = new PeakCache({ max: PEAK_CACHE_AREAS });           // up to 1.15: summits alone
const placeCache = new PeakCache({ kind: 'places', max: PEAK_CACHE_AREAS });
export const namesCache = new PeakCache({ kind: 'names', max: PEAK_CACHE_AREAS });     // summits, asked without places
export const namesPCache = new PeakCache({ kind: 'namesp', max: PEAK_CACHE_AREAS });   // summits and places, one answer
export const kvCache = new PeakCache({ kind: 'kv', fields: ['peaks'], max: PEAK_CACHE_AREAS });              // Kartverket's summits
export const kvPCache = new PeakCache({ kind: 'kvp', fields: ['peaks', 'places'], max: PEAK_CACHE_AREAS });  // …and its places
dropOldPeakCaches().catch(logFailure('clearing old saved names'));
const NAMES_SETTLE_MS = 1500;    // after a move, wait this long for the next one
const NAMES_ATTEMPTS = 6;        // requests turned away (about 3 per server, at their pace) before only a move or ⟳ asks

/** In Norway, Kartverket's names first (Settings → Names in Norway from). */
export const kvFirst = () => settings.namesSource !== 'osm';

/** The circle the names are fetched for: a margin past the view, to walk in. */
const peakRadius = () => Math.min(100000, settings.maxDist + 10000);

/** Does the list in hand cover the view from (lat, lon)? */
export function peaksCover(lat, lon) {
  return !!app.rawPeaks && circleCovers(app.peakArea, lat, lon);
}

function usePeakAnswer(ans, { saved }) {
  app.rawPeaks = ans.peaks;
  app.peakArea = { lat: ans.lat, lon: ans.lon, radius: ans.radius, unnamed: ans.unnamed, partial: ans.partial ?? null };
  const named = ans.peaks.reduce((n, p) => n + (p.name ? 1 : 0), 0);
  app.peakInfo = {
    named, total: ans.peaks.length, source: ans.source, at: ans.at, saved, error: null, fallback: !!ans.fallback,
    abroad: ans.abroad ?? reachesAbroad(ans), osmFrom: ans.osmFrom ?? null, osmFor: ans.osmFor ?? null,
  };
  showPeakStatus();
}

/** An answer whose summits are Kartverket's (from 1.21 on, saved with the name servers' ones). */
const fromKartverket = (a) => a?.source === KV_SOURCE;

/** Everything the name servers had for a question went well: no trouble to tell. */
function namesWell() {
  app.namesAttempts = 0;
  app.namesTrouble = null;
  app.namesTold = false;
}

/** Does an answer (or a question under way) for this circle cover the view from (lat, lon)? */
function circleCovers(c, lat, lon) {
  return !!c && haversine(c.lat, c.lon, lat, lon) + settings.maxDist <= c.radius + 250;
}

/** Everything wanted for the view from (lat, lon) is in hand. */
export const namesCover = (lat, lon) => peaksCover(lat, lon) && (!placesWanted() || placesCover(lat, lon));

/** A question (asked or about to be) answers the view from (lat, lon). */
const askCovers = (w, lat, lon) => !!w && circleCovers(w, lat, lon) &&
  (!placesWanted() || (w.places && placeCircleCovers(w, lat, lon)));

/**
 * Ask for the names around (lat, lon) — unless what is in hand, or a
 * question already on its way, covers the view from there.
 *   settle  wait NAMES_SETTLE_MS first: a move may be followed by another
 *   user    a tap (⟳, a fresh start): the count of tries starts again
 *   again   the servers' pause is over: a part still missing (the names
 *           beyond the border) is asked for again — a move does not ask
 *           for it, or every few steps would
 *   renew   ask even so: the names on screen are the other source's
 */
export function loadNames(lat, lon, { settle = false, user = false, again = false, renew = false } = {}) {
  if (user) { app.namesAttempts = 0; app.namesTold = false; }
  const missingPart = (user || again) && !!app.peakArea?.partial;
  if (!renew && !missingPart && namesCover(lat, lon)) return;
  if (!renew && !missingPart && (askCovers(app.namesAsking, lat, lon) || askCovers(app.namesNext, lat, lon))) return;
  app.namesNext = {
    lat, lon, radius: peakRadius(), unnamed: false, places: placesWanted(),
    notBefore: settle ? Date.now() + NAMES_SETTLE_MS : 0,
  };
  pumpNames();
}

/** One question at a time; while one is out, only the newest wish waits behind it. */
async function pumpNames() {
  if (app.namesPumping) return;
  app.namesPumping = true;
  try {
    while (app.namesNext) {
      const w = app.namesNext;
      const wait = w.notBefore - Date.now();
      if (wait > 0) {
        await new Promise(r => setTimeout(r, wait));
        if (app.namesNext !== w) continue;             // moved again meanwhile
      }
      app.namesNext = null;
      // (The view may still be starting: only a move away drops the question.)
      if (app.pos && !askCovers(w, app.pos.lat, app.pos.lon)) continue;
      app.namesAsking = w;
      try { await namesFor(w); } finally { app.namesAsking = null; }
    }
  } finally {
    app.namesPumping = false;
  }
}

/**
 * The saved answer for a question, if one covers it — from 1.16 on one per
 * area, before that two. When places are wanted, an answer with summits
 * alone (the pack's, kept while the places could not be had) still serves
 * the summits.
 */
async function savedNames(w) {
  const shift = { maxShift: PLACE_MARGIN_M - 250 };
  const tries = w.places ? [[namesPCache, shift], [namesCache, {}]] : [[namesCache, {}], [namesPCache, {}]];
  for (const [cache, extra] of tries) {
    const a = await cache.find({ ...w, ...extra }).catch(logFailure('reading saved names', null));
    if (a) return { ...a, withPlaces: cache === namesPCache };
  }
  const pk = await peakCache.find(w).catch(logFailure('reading saved names', null));
  if (!pk) return null;
  if (!w.places) return { ...pk, places: [], withPlaces: false };
  const pl = await placeCache.find({ ...w, unnamed: false, ...shift }).catch(logFailure('reading saved names', null));
  if (!pl) return null;
  return { ...pk, places: pl.places, withPlaces: true, fresh: pk.fresh && pl.fresh,
    radius: Math.min(pk.radius, pl.radius), at: Math.min(pk.at, pl.at) };
}

/** Kartverket's saved answer for a question (with its places when they are wanted), or null. */
async function savedKv(w) {
  const tries = w.places ? [[kvPCache, { maxShift: PLACE_MARGIN_M - 250 }]] : [[kvCache, {}], [kvPCache, {}]];
  for (const [cache, extra] of tries) {
    const a = await cache.find({ ...w, unnamed: false, ...extra }).catch(logFailure('reading saved names', null));
    if (a) return { ...a, source: KV_SOURCE, withPlaces: cache === kvPCache, placeSource: cache === kvPCache ? KV_SOURCE : undefined };
  }
  return null;
}

/** Keep an answer of Kartverket's. */
const keepKv = (a) => (a.withPlaces ? kvPCache : kvCache).put(a).catch(logFailure('saving names'));

/** Is an answer still of use where the view now is? */
const answerUseful = (ans) => app.running && app.pos && circleCovers(ans, app.pos.lat, app.pos.lon);
/** …even with a part missing (unnamed tops not in it, say). */
const answerHere = (ans) => app.running && app.pos && circleCovers({ ...ans, unnamed: true }, app.pos.lat, app.pos.lon);

/** Put an answer up: its summits (unless `peaks` is false: none came) and, if it has them, its places. */
async function useNames(ans, { saved, peaks = true }) {
  if (peaks) usePeakAnswer(ans, { saved });
  if (ans.withPlaces) usePlaceAnswer(ans, { saved });
  await Promise.all([reAnnotatePeaks(), reAnnotatePlaces()]);
}

/** Read one of our own packs; null when there is none or it could not be read (Overpass is asked instead). */
async function fromPack(pack, read, troubleKey) {
  if (!pack.enabled) return null;
  try {
    const ans = await read();
    app[troubleKey] = null;
    return ans;
  } catch (e) {
    // Looked for beside the app and not there: the usual case, not trouble.
    if (pack.quietAbsence(e)) { app[troubleKey] = null; return null; }
    console.warn(`[SkylineAR] ${pack.what}:`, e?.message ?? e);
    app[troubleKey] = { error: e?.message ?? String(e), kind: e?.kind ?? 'failed' };
    return null;
  }
}
const packSummits = (w) => fromPack(summitPack, () => summitPack.summits(w), 'packTrouble');
const packPlaces = (w) => fromPack(placePack, () => placePack.places(w), 'placePackTrouble');

/** Summits and places from our packs and the rest from the servers, as one answer for the circle `w`. */
function joinNames(w, summits, places, rest) {
  if (!summits && !places) return rest;
  const parts = [summits, places, rest].filter(Boolean);
  const seen = new Set((summits?.peaks ?? []).map(p => p.id));
  const restPeaks = (rest?.peaks ?? []).filter(p => !seen.has(p.id));
  return {
    peaks: summits ? summits.peaks.concat(restPeaks) : restPeaks,
    places: places ? places.places : rest?.withPlaces ? rest.places : [],
    withPlaces: !!w.places && (!!places || !!rest?.withPlaces),
    source: summits?.source ?? rest?.source ?? '',
    placeSource: places?.placeSource ?? places?.source ?? rest?.source,
    lat: w.lat, lon: w.lon,
    radius: Math.min(...parts.map(a => a.radius)),
    unnamed: !!rest?.unnamed,
    at: Math.min(...parts.map(a => a.at ?? Date.now())),
  };
}

/**
 * OpenStreetMap's names for the circle `w`: our packs first, then the name
 * servers for whatever is still missing — often nothing. Resolves to
 * { ans } (saved, too), or when the servers could not answer to { error,
 * summits, places, ask }: what the packs gave and what was asked.
 */
async function osmNames(w) {
  // Our own packs first, for exactly this circle: the summits (OpenStreetMap)
  // and the places (GeoNames).
  const [summits, places] = await Promise.all([packSummits(w), w.places ? packPlaces(w) : null]);
  const ask = {
    ...w,
    summits: summits ? (w.unnamed ? 'unnamed' : 'none') : (w.unnamed ? 'all' : 'named'),
    places: !!w.places && !places,
  };
  let rest = null;
  if (ask.summits !== 'none' || ask.places) {
    try {
      rest = await fetchNames(overpass, ask);
    } catch (error) {
      return { error, summits, places, ask };
    }
  }
  const ans = joinNames(w, summits, places, rest);
  // Saved either way: a later visit, or a walk back, finds it at once.
  (ans.withPlaces ? namesPCache : namesCache).put(ans).catch(logFailure('saving names'));
  return { ans };
}

async function namesFor(w) {
  clearTimeout(app.namesRetryTimer);
  if (kvFirst() && kartverket.touches(w)) {
    const done = await namesKartverketFirst(w);
    if (done) return;
    // Kartverket has nothing here, or could not be asked and nothing of its
    // is saved: OpenStreetMap for everything.
    await namesOsmFirst(w, { kvTried: true });
    return;
  }
  await namesOsmFirst(w);
}

// ---- Kartverket first ----------------------------------------------------------

/**
 * What a question to OpenStreetMap that failed leaves missing, in
 * Kartverket-first terms: the names beyond the border when they were in it,
 * else unnamed tops.
 */
const missingFor = (ask, abroad) =>
  (abroad && (ask.summits === 'all' || ask.summits === 'named' || ask.places) ? 'abroad' : 'unnamed');

/**
 * Kartverket first. Resolves to false when Kartverket has nothing for this
 * circle, or could not be asked and nothing of its is saved — OpenStreetMap
 * then gives everything.
 */
async function namesKartverketFirst(w) {
  const abroad = reachesAbroad(w);
  // OpenStreetMap only for what the register cannot give.
  const osmW = abroad || w.unnamed ? { ...w, places: !!w.places && abroad } : null;
  const [kvSaved, osmSaved] = await Promise.all([savedKv(w), osmW ? savedNames(osmW) : null]);
  const osmHave = osmW && osmSaved && !fromKartverket(osmSaved) && (osmSaved.withPlaces || !osmW.places) ? osmSaved : null;
  const lacking = osmW && !osmHave ? (abroad ? 'abroad' : 'unnamed') : null;
  const show = async (kv, osm, partial, saved) => {
    const ans = withAbroad(w, kv, osm, { abroad, partial });
    if (answerHere(ans)) await useNames(ans, { saved });
  };

  let kv = kvSaved;
  if (kv) {
    await show(kv, osmHave, lacking, true);
  } else {
    // Nothing of Kartverket's saved for here yet: OpenStreetMap's saved
    // names, if there are any, stand in while the register is asked.
    const old = await savedNames(w);
    if (old && answerUseful(old)) await useNames(old, { saved: true });
  }
  if (!kv?.fresh) {
    try {
      const got = await kartverket.names(w, {
        places: !!w.places,
        // With nothing for here on screen yet, the summits go up at once;
        // the places follow.
        onSummits: (s) => (!kv && !(app.pos && peaksCover(app.pos.lat, app.pos.lon)) ? show(s, osmHave, lacking, false) : null),
      });
      if (!got) return false;                    // no Norwegian municipality reaches the circle
      app.kvTrouble = null;
      kv = got;
      keepKv(got);
      await show(kv, osmHave, lacking, false);
    } catch (e) {
      if (e?.name === 'AbortError') return true;
      console.warn('[SkylineAR] Kartverket:', e?.message ?? e);
      app.kvTrouble = { error: e?.message ?? String(e) };
      if (!kv) return false;
      // Its older answer is up, and serves until the register answers again.
    }
  }
  if (!osmW || osmHave?.fresh) {
    namesWell();
    showPeakStatus();
    return true;
  }
  const r = await osmNames(osmW);
  if (r.error?.name === 'AbortError') return true;
  if (r.error) {
    // Kartverket's names stay up, with what our packs gave; an older answer
    // of OpenStreetMap's, if there is one, serves until a fresh one comes.
    const osm = osmHave ?? (r.summits || r.places ? joinNames(osmW, r.summits, r.places, null) : null);
    const partial = osmHave ? null : missingFor(r.ask, abroad);
    await show(kv, osm, partial, false);
    namesTrouble(r.error, { saved: !!osmHave, missing: partial ?? 'abroad' });
    return true;
  }
  namesWell();
  await show(kv, r.ans, null, false);
  return true;
}

// ---- OpenStreetMap first ----------------------------------------------------------

/**
 * OpenStreetMap first — or for everything, when Kartverket has nothing here
 * (`kvTried`: it was just asked, so it is not asked again to stand in).
 */
async function namesOsmFirst(w, { kvTried = false } = {}) {
  const complete = (a) => a.withPlaces || !w.places;
  const saved = await savedNames(w);
  const savedOk = !!saved && answerUseful(saved);
  if (savedOk) {
    // Kartverket's summits (saved by 1.21–1.22) stand in only until the name servers answer.
    const done = saved.fresh && complete(saved) && !fromKartverket(saved);
    if (done) namesWell();
    await useNames(saved, { saved: true });
    if (done) return;                        // nothing to ask: the servers are not troubled at all
  }
  const r = await osmNames(w);
  if (r.error?.name === 'AbortError') return;
  if (r.error) {
    await namesFailed(r.error, w, { saved: savedOk ? saved : null, summits: r.summits, places: r.places, ask: r.ask, kvTried });
    return;
  }
  namesWell();
  if (!kvTried) app.kvTrouble = null;
  if (!answerUseful(r.ans)) return;
  await useNames(r.ans, { saved: false });
}

/**
 * Kartverket's names to stand in for the circle `w` when the name servers
 * cannot answer: saved ones, or asked for. Null when it has none here or
 * cannot be asked (that is noted for Settings).
 */
async function kartverketStandIn(w) {
  if (!kartverket.touches(w)) return null;
  const saved = await savedKv(w);
  if (saved?.fresh) return saved;
  try {
    const ans = await kartverket.names(w, { places: !!w.places });
    app.kvTrouble = null;
    if (ans) keepKv(ans);
    return ans?.peaks.length || ans?.places.length ? ans : saved;
  } catch (e) {
    if (e?.name === 'AbortError') return saved;
    console.warn('[SkylineAR] Kartverket:', e?.message ?? e);
    app.kvTrouble = { error: e?.message ?? String(e) };
    return saved;
  }
}

/**
 * The name servers did not answer the question `ask` for the circle `w`.
 * What is in hand goes up — the packs' summits and places, or, with no
 * summits for here from anywhere yet (no pack, none saved on screen), in
 * Norway Kartverket's summits and places — and what is still missing is
 * told, unless Kartverket gave all that was wanted. `saved`: the saved
 * answer on screen, if any.
 */
async function namesFailed(e, w, { saved, summits, places, ask, kvTried }) {
  const savedPeaks = saved?.peaks?.length > 0;
  const kv = !kvTried && !summits && !savedPeaks ? await kartverketStandIn(w) : null;
  const got = summits ?? (kv?.peaks.length ? kv : null);
  const gotPlaces = places ?? (ask.places && kv?.withPlaces ? kv : null);
  if (got || gotPlaces) {
    // What the packs (or Kartverket) gave goes up while the rest waits; the
    // packs' summits are kept, so a walk back finds them (Kartverket's are
    // kept apart).
    const part = joinNames(w, got, gotPlaces, null);
    if (kv) part.fallback = true;
    if (summits && !kv) (part.withPlaces ? namesPCache : namesCache).put(part).catch(logFailure('saving names'));
    if (answerHere(part)) await useNames(part, { saved: false, peaks: !!got });
  }
  if (kv && got && (!ask.places || gotPlaces) && !w.unnamed) {
    // All that was wanted, and Kartverket gave it.
    namesWell();
    showPeakStatus();
    return;
  }
  const missing = stillMissing(w, ask, got ?? (savedPeaks ? saved : null), { places: gotPlaces, saved });
  namesTrouble(e, { saved: !!saved && (saved.withPlaces || !w.places), missing });
}

/**
 * What a failed question leaves missing (as MISSING in status.js), with the
 * summits up for the circle (`have`: ours, saved or Kartverket's, or null).
 * With every wanted part in hand, it is the fresh copy of the summits.
 */
function stillMissing(w, ask, have, { places, saved }) {
  if (!have) return places || saved ? 'peaks' : 'names';
  if (ask.places && !have.withPlaces && !places) return 'places';
  if (w.unnamed && !have.unnamed) return 'unnamed';
  return 'peaks';
}

/**
 * The servers would not answer, or asked for a pause: say so, and ask again
 * when they allow it — until NAMES_ATTEMPTS requests in a row were turned
 * away. A question held back here (a pause still running, or the day's
 * questions used up) cost the servers nothing and is not counted.
 */
function namesTrouble(e, { saved, missing = 'names' }) {
  console.warn('[SkylineAR] names:', e?.message ?? e);
  const kind = e?.kind ?? 'failed';                 // 'failed' | 'resting' | 'cap'
  const retryAt = e?.retryAt ?? Date.now() + 60000;
  if (kind === 'failed') app.namesAttempts = (app.namesAttempts ?? 0) + Math.max(1, e?.asked ?? 1);
  const more = !saved && app.namesAttempts < NAMES_ATTEMPTS;
  app.namesTrouble = { error: e?.message ?? String(e), kind, retryAt: more ? retryAt : null, saved, missing };
  showPeakStatus();
  if (saved) return;                       // the saved names stay up; no hurry
  const tell = (msg, ttl) => { ui.toast(msg, { error: true, ttl }); app.namesTold = true; };
  // With some names up from our own packs, say only what is missing.
  const { what } = MISSING[missing] ?? MISSING.names;
  if (kind === 'cap') {
    if (!app.namesTold) tell(`Today’s questions to the name servers are used up — new places get ${missing === 'names' ? 'names' : what.toLowerCase()} from ${clockAt(retryAt)}. Places you have seen before keep theirs.`, 7000);
  } else if (!more) {
    tell(`${what} are still unavailable — the name servers are busy. Tap ⟳ later; places you have seen before keep their names.`, 7000);
    return;
  } else if (!app.namesTold) {
    tell(`${what} didn’t load — the name servers are busy. Asking again at ${clockAt(retryAt)}${missing === 'names' ? '; the contour works meanwhile' : ''}.`, 6000);
  }
  clearTimeout(app.namesRetryTimer);
  app.namesRetryTimer = setTimeout(() => {
    if (app.running && app.pos && (!namesCover(app.pos.lat, app.pos.lon) || app.peakArea?.partial)) {
      loadNames(app.pos.lat, app.pos.lon, { again: true });
    }
  }, Math.max(1000, retryAt - Date.now() + 500));
}

/** One line in Settings on where the names came from (or why they did not). */
export function showPeakStatus() {
  ui.setPeakStatus(namesStatus({
    summits: app.peakInfo,
    radiusM: app.peakArea?.radius ?? 0,
    trouble: app.namesTrouble,
    places: app.placeInfo,
    placesWanted: placesWanted(),
    summitPack: summitPack.enabled ? { trouble: app.packTrouble, host: summitPack.host() } : null,
    placePack: placePack.enabled ? { trouble: app.placePackTrouble, host: placePack.host() } : null,
    kartverket: { trouble: app.kvTrouble, first: kvFirst() },
    asked: overpass.state(),
  }));
}

// ---- town and water names --------------------------------------------------------
//
// Asked for with the summits, in the same question (names.js); fetched once
// for both switches, so turning one on is instant.

export const placesWanted = () => Object.values(placeLayers(settings)).some(Boolean);

/**
 * Does a place answer (or a question under way) for this circle cover the
 * view from (lat, lon)? The small kinds — villages, islets — were asked for
 * only PLACE_MARGIN_M past where they are shown, so that is as far as the
 * centre may have moved.
 */
function placeCircleCovers(c, lat, lon) {
  if (!c) return false;
  const d = haversine(c.lat, c.lon, lat, lon);
  return d <= PLACE_MARGIN_M && d + settings.maxDist <= c.radius + 250;
}

export function placesCover(lat, lon) {
  return !!app.rawPlaces && placeCircleCovers(app.placeArea, lat, lon);
}

function usePlaceAnswer(ans, { saved }) {
  app.rawPlaces = ans.places;
  app.placeArea = { lat: ans.lat, lon: ans.lon, radius: ans.radius };
  app.placeInfo = {
    count: ans.places.length, source: ans.placeSource ?? ans.source, at: ans.at, saved, error: null,
    abroadFrom: ans.placeAbroadFrom ?? null,
  };
  showPeakStatus();
}

/** Test the place list in hand from the view as it now is. */
export async function reAnnotatePlaces() {
  const horizon = app.horizon, raw = app.rawPlaces;
  if (!horizon) return;
  const gen = ++app.placeGen;
  if (!raw || !placesWanted()) { app.islands = null; renderer.setPlaces([]); invalidate(); return; }
  const list = await annotatePlaces(raw, store, horizon, { layers: placeLayers(settings), allIslands: !!settings.allIslands });
  if (gen !== app.placeGen || horizon !== app.horizon || raw !== app.rawPlaces || !app.running) return;
  app.placeStats = { candidates: raw.length, visible: list.length };
  app.islands = list.islands ?? null;          // for the crosshair on an island's slopes
  renderer.setPlaces(list);
  invalidate();
}

export async function reAnnotatePeaks(epoch = app.epoch, { quiet = false } = {}) {
  const horizon = app.horizon, raw = app.rawPeaks;
  if (!horizon || !raw) return;
  const t0 = performance.now();
  const peaks = await annotatePeaks(raw, store, horizon, {
    includeHills: settings.showHills !== false,
    everySmallTop: !!settings.everySmallTop,
  });
  app.peakStats = { candidates: raw.length, visible: peaks.length, ms: Math.round(performance.now() - t0) };
  // Measured from a view (or with a list) that has since been replaced: the
  // newer run puts up its own result.
  if (horizon !== app.horizon || raw !== app.rawPeaks || !app.running) return;
  // A saved list refreshed from the network usually changes nothing: say
  // so only when the count does, or the view is new.
  const same = app.peakToast?.epoch === epoch && app.peakToast.count === peaks.length;
  app.hiddenPeaks = peaks.hidden ?? [];
  renderer.setPeaks(peaks);
  invalidate();
  if (same || quiet) return;
  app.peakToast = { epoch, count: peaks.length };
  ui.toast(peaks.length
    ? `${peaks.length} visible peaks identified`
    : 'No named peaks in view from here', { ttl: 3000 });
}
