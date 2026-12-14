// ---------------------------------------------------------------------------
// What Settings says about names, trails and roads, and live traffic, worded
// from plain facts so that it can be tested without a page.
// js/app/nameflow.js, js/app/waysflow.js and js/app/trafficui.js gather the
// facts and put the words on screen.
// ---------------------------------------------------------------------------

const groupDigits = (n) => n.toLocaleString('en-US').replace(/,/g, ' ');

/** "14:05" today, "14:05 tomorrow" otherwise. */
export function clockAt(t, now = Date.now()) {
  const d = new Date(t);
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? hm : `${hm} tomorrow`;
}

/** Which names could not be had, for a toast (`what`) and for Settings (`also`). */
export const MISSING = {
  names: { what: 'Names', also: '' },
  peaks: { what: 'Peak names', also: ' — peak names are missing' },
  places: { what: 'Town and island names', also: ' — town and island names are missing' },
  unnamed: { what: 'Unnamed tops', also: ' — unnamed tops are missing' },
  abroad: { what: 'Names beyond the border', also: ' — names beyond the border are missing' },
};

/** What OpenStreetMap gave beside Kartverket's names. */
const OSM_FOR = {
  abroad: 'Beyond the border,',
  unnamed: 'Unnamed tops',
  both: 'Beyond the border, and unnamed tops,',
};

/** Where the summits on screen came from, and when. */
function summitsLine(summits, radiusM, trouble, now) {
  const when = new Date(summits.at);
  const today = new Date(now).toDateString() === when.toDateString();
  const stamp = today
    ? when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const kv = summits.source === 'Kartverket';
  const from = kv ? 'from Kartverket’s place-name register' : `from OpenStreetMap via ${summits.source}`;
  let text = `${groupDigits(summits.named)} named summits within ${Math.round(radiusM / 1000)} km, ` +
    `${from}${summits.saved ? `, saved ${stamp}` : ` at ${stamp}`}.`;
  if (kv && summits.fallback && !trouble) text += ' The OpenStreetMap name servers did not answer.';
  if (kv && summits.osmFrom) text += ` ${OSM_FOR[summits.osmFor] ?? OSM_FOR.abroad} from OpenStreetMap via ${summits.osmFrom}.`;
  else if (kv && summits.abroad) text += ' Its names end at Norway’s border.';
  if (trouble?.saved) text += ' A fresh copy could not be had just now.';
  return text;
}

/**
 * Settings → Names: where the summits came from and when, the places around,
 * what went wrong (the servers, a pack that could not be read), and how many
 * of the day's questions are used.
 *
 *   summits     { named, source, at, saved, fallback, abroad, osmFrom, osmFor } —
 *               the summit list on screen, or null
 *   radiusM     the circle it covers
 *   trouble     { kind: 'failed'|'resting'|'cap', error, retryAt, saved, missing } or null
 *   places      { count, source, abroadFrom } or null; placesWanted: whether places are switched on
 *   summitPack  { trouble: { error } | null, host } when a summit pack is in use, else null
 *   placePack   the same for the place pack
 *   kartverket  { trouble: { error } | null, first } — `first`: Kartverket's names come first
 *   asked       { count, cap } — the day's questions to the name servers
 *
 * summits.source 'Kartverket' (kartverket.js) means Kartverket's register
 * gave them; summits.fallback, that it did because the name servers did not;
 * summits.abroad, that the circle reaches beyond Norway's border, where
 * OpenStreetMap (via summits.osmFrom) gave the names — or, osmFor
 * 'unnamed' / 'both', the unnamed tops.
 */
export function namesStatus({
  summits = null, radiusM = 0, trouble = null, places = null, placesWanted = true,
  summitPack = null, placePack = null, kartverket = null, asked = { count: 0, cap: 0 }, now = Date.now(),
}) {
  let text = summits?.source ? summitsLine(summits, radiusM, trouble, now) : '';
  if (placesWanted && places?.count != null) {
    const src = places.source ?? '';
    const from = /GeoNames/.test(src) ? `, from ${src}` : src === 'Kartverket' ? ', from Kartverket' : '';
    const beyond = places.abroadFrom
      ? `, and beyond the border from ${/GeoNames/.test(places.abroadFrom) ? places.abroadFrom : 'OpenStreetMap'}` : '';
    text += places.count === 0 ? ` No towns, islands or fjords named around${from}.`
      : ` ${groupDigits(places.count)} ${places.count === 1 ? 'name' : 'names'} of towns, islands and fjords around${from}${beyond}.`;
  }
  if (trouble && !trouble.saved) {
    const missing = (MISSING[trouble.missing] ?? MISSING.names).also;
    text += trouble.kind === 'cap' ? ` Today’s questions to the name servers are used up${missing}.`
      : trouble.kind === 'resting' ? ` The name servers asked for a pause${missing}.`
      : ` The name servers did not answer (${trouble.error})${missing}.`;
    text += trouble.retryAt ? ` Asking again at ${clockAt(trouble.retryAt, now)}.` : ' Tap ⟳ to try again later.';
  }
  if (summitPack?.trouble) {
    text += ` The summit pack at ${summitPack.host} could not be read (${summitPack.trouble.error}), so the name servers were asked for the summits too.`;
  }
  if (placePack?.trouble && placesWanted) {
    text += ` The place pack at ${placePack.host} could not be read (${placePack.trouble.error}), so the name servers were asked for the places too.`;
  }
  if (kartverket?.trouble) {
    const err = kartverket.trouble.error;
    text += !kartverket.first ? ` Kartverket’s place-name register could not be asked either (${err}).`
      : summits?.source && summits.source !== 'Kartverket'
        ? ` Kartverket’s place-name register could not be asked (${err}), so the names are OpenStreetMap’s.`
        : ` Kartverket’s place-name register could not be asked just now (${err}).`;
  }
  text += ` ${asked.count} of ${asked.cap} questions to the name servers today (one per new area; answers are kept for two months).`;
  return text.trim();
}

/**
 * Settings → Trails and roads: what is in hand, from where, or why not.
 *   paths, roads  the switches
 *   loading       a fetch is under way
 *   km            { trail, track, road } in hand, or null
 *   missing       tiles that could not be had
 *   trouble       { error } when none could be had
 */
export function waysStatus({ paths = false, roads = false, loading = false, km = null, missing = 0, trouble = null }) {
  if (!paths && !roads) return 'Off. Each new area loads about a hundred small map tiles.';
  if (loading && !km) return 'Loading the map tiles around you…';
  if (trouble && !km) return `They could not be loaded (${trouble.error}). A move, or switching them on again, asks again.`;
  if (!km) return 'They load once a view is open.';
  const fmt = (v) => `${v < 10 ? v.toFixed(1) : Math.round(v)} km`;
  const have = [
    paths && `${fmt(km.trail + km.track)} of trails and tracks`,
    roads && `${fmt(km.road)} of roads`,
  ].filter(Boolean);
  let text = `${have.join(' and ')} within 8 km — every path close by, the marked trails further out — from OpenStreetMap via OpenFreeMap.`;
  if (paths) text += ' The big map shows them too.';
  if (missing) text += ` ${missing} ${missing === 1 ? 'tile' : 'tiles'} could not be had.`;
  if (loading) text += ' Loading the tiles for where you are now…';
  return text;
}

/**
 * What the Settings "Test" button found: which kinds the relay serves, and
 * whether their trails can start from where each one was before the view
 * opened (ship tracks come with the BarentsWatch client, aircraft tracks
 * need an OpenSky client). `r` is TrafficFeed.test()'s answer; `tracks` is
 * null for a relay from before tracks.
 */
export function relayTestLine(r) {
  const base = r.vessels
    ? 'The relay works: aircraft and ships are ready.'
    : 'The relay works for aircraft. Ships need a BarentsWatch client on it — see the README.';
  if (!r.tracks) {
    return `${base} Paste the new relay code into it for trails that start where each one was before you opened the view.`;
  }
  const { aircraft, vessels } = r.tracks;
  // A relay of version 2 has the trails but not the whole paths.
  const update = (r.version ?? 0) < 3 && (aircraft || vessels) ? ' Paste the new relay code into it for each one’s whole path.' : '';
  if (aircraft && vessels) return `${base} Trails start where each one was before you opened the view.${update}`;
  if (vessels) {
    return `${base} Ships’ trails start where they were before you opened the view; for aircraft that takes an OpenSky client on the relay — see the README.${update}`;
  }
  if (aircraft) return `${base} Aircraft trails start where they were before you opened the view.${update}`;
  return r.vessels
    ? `${base} With an OpenSky client on it, aircraft trails start where they were before you opened the view — see the README.`
    : 'The relay works for aircraft. Ships need a BarentsWatch client on it, and an OpenSky client starts aircraft trails where they were before you opened the view — see the README.';
}

/**
 * Settings → Live traffic: what is in range and from where, or what is wrong.
 * Returns { text, tone: 'ok' | 'warn' | '', count: '' | 'n' } for the line and
 * its badge.
 *
 *   show      { aircraft, vessels } — which are switched on
 *   relay     the relay's address as the app understood it ('' if none or not a web address)
 *   typed     the address as typed in Settings
 *   aircraft, vessels   the feed's state for each: { status, count, error, source, unreachable }
 *   running   whether a view is open
 *   history   traffic.historyOff when trails are drawn: 'old relay' for a kind
 *             means the relay's code is from before tracks
 */
export function trafficStatus({ show, relay, typed, aircraft: a, vessels: v, running, history = null }) {
  if (!show.aircraft && !show.vessels) return { text: 'Both switched off.', tone: '', count: '' };
  if (!relay) {
    return typed
      ? { text: 'That does not look like a web address — it should start with https://.', tone: 'warn', count: '' }
      : { text: 'Add your relay’s address to see aircraft and ships.', tone: '', count: '' };
  }
  const have = [], problems = [];
  if (show.aircraft) {
    if (a.status === 'ok') have.push(`${a.count} aircraft`);
    else if (a.status === 'error') problems.push(`Aircraft: ${a.error}`);
  }
  if (show.vessels) {
    if (v.status === 'ok') have.push(`${v.count} ${v.count === 1 ? 'ship' : 'ships'}`);
    else if (v.status === 'unconfigured') problems.push('Ships need a BarentsWatch client on your relay — see the README.');
    // The same relay answering for aircraft but not at all for ships is, on
    // Cloudflare's free plan, almost always its CPU limit: the ship list is
    // the heavy job. Say so rather than "check the address".
    else if (v.status === 'error') {
      problems.push(v.unreachable && show.aircraft && a.status === 'ok'
        ? 'Ships: the relay works for aircraft but failed on the ship list — on Cloudflare’s free plan that is usually its CPU limit (see the README).'
        : `Ships: ${v.error}`);
    }
  }
  const from = [
    show.aircraft && a.status === 'ok' && a.source ? `aircraft from ${a.source}` : null,
    show.vessels && v.status === 'ok' ? 'ships from BarentsWatch' : null,
  ].filter(Boolean);
  let text;
  if (have.length) {
    text = `${have.join(' and ')} in range.${from.length ? ` ${from.join(', ').replace(/^./, c => c.toUpperCase())}.` : ''}`;
  } else if (!problems.length) {
    text = running ? 'Asking the relay…' : 'Ready. Traffic appears once a view is open.';
  } else {
    text = '';
  }
  // A relay from before tracks still works; it just cannot say where each one was.
  const stale = history && ((show.aircraft && history.aircraft === 'old relay') || (show.vessels && history.vessels === 'old relay'));
  const update = stale ? 'Paste the new relay code into it for trails that start where each one was before you opened the view.' : '';
  text = [text, ...problems, update].filter(Boolean).join(' ');
  const total = (a.status === 'ok' ? a.count : 0) + (v.status === 'ok' ? v.count : 0);
  return { text, tone: problems.length ? 'warn' : have.length ? 'ok' : '', count: have.length ? String(total) : '' };
}
