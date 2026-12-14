// ---------------------------------------------------------------------------
// Names: summits, small tops, towns and the names on the water. Saved answers
// first, then your own packs, then the public name servers for what is still
// missing; what Settings → Names says about it; and marking which of them can
// be seen.
// ---------------------------------------------------------------------------

import { PEAK_CACHE_AREAS, settings } from '../config.js';
import { haversine } from '../geo.js';
import { PeakCache, annotatePeaks, dropOldPeakCaches } from '../peaks.js';
import { OverpassClient } from '../overpass.js';
import { fetchNames } from '../names.js';
import { SummitPack } from '../peakpack.js';
import { PlacePack } from '../placepack.js';
import { PLACE_MARGIN_M, annotatePlaces } from '../placenames.js';
import { app, renderer, store, ui } from './state.js';
import { invalidate } from './loop.js';

// ---- names: summits, small tops, towns and the names on the water --------------
//
// Saved answers come first (instant, and offline): one younger than two
// months is used as it is; an older one is shown while a fresh one is had.
// Then the summit pack, if one is set up (peakpack.js: static files, no
// rate limits). Then one question per area to the Overpass servers for
// whatever is still missing — places, unnamed tops, or everything when
// there is no pack — through overpass.js, which keeps it polite: one at a
// time, at least 30 s of quiet after a server says it is busy, waits that
// survive a reload, a daily cap.
//
// While you move, the list in hand is re-tested from where you are
// (recomputeView); a new question goes only when you leave the circle it
// covers — and then only after you have settled for a moment, so jumping
// about the map asks once, for where you stop.

const overpass = new OverpassClient();
const summitPack = new SummitPack();
const placePack = new PlacePack();
export const peakCache = new PeakCache({ max: PEAK_CACHE_AREAS });           // up to 1.15: summits alone
const placeCache = new PeakCache({ kind: 'places', max: PEAK_CACHE_AREAS });
export const namesCache = new PeakCache({ kind: 'names', max: PEAK_CACHE_AREAS });     // summits, asked without places
export const namesPCache = new PeakCache({ kind: 'namesp', max: PEAK_CACHE_AREAS });   // summits and places, one answer
dropOldPeakCaches().catch(() => {});
const NAMES_SETTLE_MS = 1500;    // after a move, wait this long for the next one
const NAMES_ATTEMPTS = 6;        // requests turned away (about 3 per server, at their pace) before only a move or ⟳ asks

/** The circle the names are fetched for: a margin past the view, to walk in. */
const peakRadius = () => Math.min(100000, settings.maxDist + 10000);

/** Does the list in hand cover the view from (lat, lon)? */
export function peaksCover(lat, lon) {
  return !!app.rawPeaks && circleCovers(app.peakArea, lat, lon);
}

function usePeakAnswer(ans, { saved }) {
  app.rawPeaks = ans.peaks;
  app.peakArea = { lat: ans.lat, lon: ans.lon, radius: ans.radius, unnamed: ans.unnamed };
  const named = ans.peaks.reduce((n, p) => n + (p.name ? 1 : 0), 0);
  app.peakInfo = { named, total: ans.peaks.length, source: ans.source, at: ans.at, saved, error: null };
  showPeakStatus();
}

/** Does an answer (or a question under way) for this circle cover the view from (lat, lon)? */
function circleCovers(c, lat, lon) {
  return !!c && (c.unnamed || !settings.includeUnnamed) &&
    haversine(c.lat, c.lon, lat, lon) + settings.maxDist <= c.radius + 250;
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
 */
export function loadNames(lat, lon, { settle = false, user = false } = {}) {
  if (user) { app.namesAttempts = 0; app.namesTold = false; }
  if (namesCover(lat, lon)) return;
  if (askCovers(app.namesAsking, lat, lon) || askCovers(app.namesNext, lat, lon)) return;
  app.namesNext = {
    lat, lon, radius: peakRadius(), unnamed: !!settings.includeUnnamed, places: placesWanted(),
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
    const a = await cache.find({ ...w, ...extra }).catch(() => null);
    if (a) return { ...a, withPlaces: cache === namesPCache };
  }
  const pk = await peakCache.find(w).catch(() => null);
  if (!pk) return null;
  if (!w.places) return { ...pk, places: [], withPlaces: false };
  const pl = await placeCache.find({ ...w, unnamed: false, ...shift }).catch(() => null);
  if (!pl) return null;
  return { ...pk, places: pl.places, withPlaces: true, fresh: pk.fresh && pl.fresh,
    radius: Math.min(pk.radius, pl.radius), at: Math.min(pk.at, pl.at) };
}

/** Is an answer still of use where the view now is? */
const answerUseful = (ans) => app.running && app.pos && circleCovers(ans, app.pos.lat, app.pos.lon);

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
    placeSource: places?.source ?? rest?.source,
    lat: w.lat, lon: w.lon,
    radius: Math.min(...parts.map(a => a.radius)),
    unnamed: !!rest?.unnamed,
    at: Math.min(...parts.map(a => a.at ?? Date.now())),
  };
}

async function namesFor(w) {
  clearTimeout(app.namesRetryTimer);
  const complete = (a) => a.withPlaces || !w.places;
  const saved = await savedNames(w);
  const savedOk = !!saved && answerUseful(saved);
  if (savedOk) {
    const done = saved.fresh && complete(saved);
    if (done) { app.namesAttempts = 0; app.namesTrouble = null; app.namesTold = false; }
    await useNames(saved, { saved: true });
    if (done) return;                        // nothing to ask: the servers are not troubled at all
  }
  // Our own packs first, for exactly this circle: the summits (OpenStreetMap)
  // and the places (GeoNames). (A saved answer is used only whole: its
  // circle is not this one.)
  const [summits, places] = await Promise.all([packSummits(w), w.places ? packPlaces(w) : null]);
  // The servers are asked only for what is still missing — often nothing.
  const ask = {
    ...w,
    summits: summits ? (w.unnamed ? 'unnamed' : 'none') : (w.unnamed ? 'all' : 'named'),
    places: !!w.places && !places,
  };
  let rest = null;
  if (ask.summits !== 'none' || ask.places) {
    try {
      rest = await fetchNames(overpass, ask);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      if (summits || places) {
        // What the packs gave goes up while the rest waits; the summits are
        // kept, so a walk back finds them.
        const part = joinNames(w, summits, places, null);
        if (summits) (part.withPlaces ? namesPCache : namesCache).put(part).catch(() => {});
        if (app.running && app.pos && circleCovers({ ...part, unnamed: true }, app.pos.lat, app.pos.lon)) {
          await useNames(part, { saved: false, peaks: !!summits });
        }
      }
      const missing = !summits ? (places || savedOk ? 'peaks' : 'names') : ask.places ? 'places' : 'unnamed';
      namesTrouble(e, { saved: savedOk && complete(saved), missing });
      return;
    }
  }
  const ans = joinNames(w, summits, places, rest);
  app.namesAttempts = 0;
  app.namesTrouble = null;
  app.namesTold = false;
  // Saved either way: a later visit, or a walk back, finds it at once.
  (ans.withPlaces ? namesPCache : namesCache).put(ans).catch(() => {});
  if (!answerUseful(ans)) return;
  await useNames(ans, { saved: false });
}

/** "14:05", or "01:00 tomorrow" — when the next question may go. */
const clock = (t) => {
  const d = new Date(t);
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${hm} tomorrow`;
};

/**
 * The servers would not answer, or asked for a pause: say so, and ask again
 * when they allow it — until NAMES_ATTEMPTS requests in a row were turned
 * away. A question held back here (a pause still running, or the day's
 * questions used up) cost the servers nothing and is not counted.
 */
const MISSING = {
  names: { what: 'Names', also: '' },
  peaks: { what: 'Peak names', also: ' — peak names are missing' },
  places: { what: 'Town and island names', also: ' — town and island names are missing' },
  unnamed: { what: 'Unnamed tops', also: ' — unnamed tops are missing' },
};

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
    if (!app.namesTold) tell(`Today’s questions to the name servers are used up — new places get ${missing === 'names' ? 'names' : what.toLowerCase()} from ${clock(retryAt)}. Places you have seen before keep theirs.`, 7000);
  } else if (!more) {
    tell(`${what} are still unavailable — the name servers are busy. Tap ⟳ later; places you have seen before keep their names.`, 7000);
    return;
  } else if (!app.namesTold) {
    tell(`${what} didn’t load — the name servers are busy. Asking again at ${clock(retryAt)}${missing === 'names' ? '; the contour works meanwhile' : ''}.`, 6000);
  }
  clearTimeout(app.namesRetryTimer);
  app.namesRetryTimer = setTimeout(() => {
    if (app.running && app.pos && !namesCover(app.pos.lat, app.pos.lon)) loadNames(app.pos.lat, app.pos.lon);
  }, Math.max(1000, retryAt - Date.now() + 500));
}

/** One line in Settings on where the names came from (or why they did not). */
export function showPeakStatus() {
  const i = app.peakInfo;
  const T = app.namesTrouble;
  let text = '';
  if (i?.source) {
    const when = new Date(i.at);
    const today = new Date().toDateString() === when.toDateString();
    const stamp = today
      ? when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    text = `${i.named.toLocaleString('en-US').replace(/,/g, ' ')} named summits within ${Math.round((app.peakArea?.radius ?? 0) / 1000)} km, ` +
      `from OpenStreetMap via ${i.source}${i.saved ? `, saved ${stamp}` : ` at ${stamp}`}.`;
    if (T?.saved) text += ' A fresh copy could not be had just now.';
  }
  const pl = app.placeInfo;
  if (placesWanted() && pl?.count != null) {
    const from = /GeoNames/.test(pl.source ?? '') ? `, from ${pl.source}` : '';
    text += pl.count === 0 ? ` No towns, islands or fjords named around${from}.`
      : ` ${pl.count.toLocaleString('en-US').replace(/,/g, ' ')} ${pl.count === 1 ? 'name' : 'names'} of towns, islands and fjords around${from}.`;
  }
  if (T && !T.saved) {
    const missing = (MISSING[T.missing] ?? MISSING.names).also;
    text += T.kind === 'cap' ? ` Today’s questions to the name servers are used up${missing}.`
      : T.kind === 'resting' ? ` The name servers asked for a pause${missing}.`
      : ` The name servers did not answer (${T.error})${missing}.`;
    text += T.retryAt ? ` Asking again at ${clock(T.retryAt)}.` : ' Tap ⟳ to try again later.';
  }
  const P = app.packTrouble;
  if (P && summitPack.enabled) {
    text += ` The summit pack at ${summitPack.host()} could not be read (${P.error}), so the name servers were asked for the summits too.`;
  }
  const PP = app.placePackTrouble;
  if (PP && placePack.enabled && placesWanted()) {
    text += ` The place pack at ${placePack.host()} could not be read (${PP.error}), so the name servers were asked for the places too.`;
  }
  const st = overpass.state();
  text += ` ${st.count} of ${st.cap} questions to the name servers today (one per new area; answers are kept for two months).`;
  ui.setPeakStatus(text.trim());
}

// ---- town and water names --------------------------------------------------------
//
// Asked for with the summits, in the same question (names.js); fetched once
// for both switches, so turning one on is instant.

export const placesWanted = () => settings.showTowns !== false || settings.showIslands !== false;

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
  app.placeInfo = { count: ans.places.length, source: ans.placeSource ?? ans.source, at: ans.at, saved, error: null };
  showPeakStatus();
}

/** Test the place list in hand from the view as it now is. */
export async function reAnnotatePlaces() {
  const horizon = app.horizon, raw = app.rawPlaces;
  if (!horizon) return;
  const gen = ++app.placeGen;
  if (!raw || !placesWanted()) { renderer.setPlaces([]); invalidate(); return; }
  const list = await annotatePlaces(raw, store, horizon, {
    towns: settings.showTowns !== false,
    sea: settings.showIslands !== false,
  });
  if (gen !== app.placeGen || horizon !== app.horizon || raw !== app.rawPlaces || !app.running) return;
  app.placeStats = { candidates: raw.length, visible: list.length };
  renderer.setPlaces(list);
  invalidate();
}

export async function reAnnotatePeaks(epoch = app.epoch, { quiet = false } = {}) {
  const horizon = app.horizon, raw = app.rawPeaks;
  if (!horizon || !raw) return;
  const t0 = performance.now();
  const peaks = await annotatePeaks(raw, store, horizon, {
    includeUnnamed: settings.includeUnnamed,
    includeHills: settings.showHills !== false,
  });
  app.peakStats = { candidates: raw.length, visible: peaks.length, ms: Math.round(performance.now() - t0) };
  // Measured from a view (or with a list) that has since been replaced: the
  // newer run puts up its own result.
  if (horizon !== app.horizon || raw !== app.rawPeaks || !app.running) return;
  // A saved list refreshed from the network usually changes nothing: say
  // so only when the count does, or the view is new.
  const same = app.peakToast?.epoch === epoch && app.peakToast.count === peaks.length;
  renderer.setPeaks(peaks);
  invalidate();
  if (same || quiet) return;
  app.peakToast = { epoch, count: peaks.length };
  ui.toast(peaks.length
    ? `${peaks.length} visible peaks identified`
    : 'No named peaks in view from here', { ttl: 3000 });
}
