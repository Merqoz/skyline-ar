// Settings status-line tests: what the app says about where the names came
// from, what went wrong with the name servers or the packs, and what live
// traffic is doing. These lines are how a problem is reported from a phone,
// so each case is checked word for word.
import assert from 'node:assert';

const S = await import('../js/status.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);
const has = (text, part, m) => ok(text.includes(part), `${m} (got ${JSON.stringify(text)})`);

// A Monday at 12:21, local time, wherever the tests run.
const NOW = new Date(2026, 11, 14, 12, 21).getTime();
const AT = (h, m, dayShift = 0) => new Date(2026, 11, 14 + dayShift, h, m).getTime();
const ASKED = { count: 2, cap: 50 };
const TAIL = ' 2 of 50 questions to the name servers today (one per new area; answers are kept for two months).';

console.log('names — where they came from');
{
  const base = { summits: { named: 5, source: 'ovp.dresel.systems', at: AT(12, 21), saved: false }, radiusM: 60000, asked: ASKED, now: NOW };
  eq(S.namesStatus(base), `5 named summits within 60 km, from OpenStreetMap via ovp.dresel.systems at 12:21.${TAIL}`, 'fresh today: the time');
  has(S.namesStatus({ ...base, summits: { ...base.summits, saved: true, at: AT(9, 5, -11) } }), ', saved 3 Dec.', 'saved on another day: the date');
  has(S.namesStatus({ ...base, summits: { ...base.summits, named: 1234 } }), '1 234 named summits', 'thousands grouped with a space');
  has(S.namesStatus({ ...base, trouble: { saved: true } }), 'A fresh copy could not be had just now.', 'a saved copy when the servers would not answer');
  eq(S.namesStatus({ asked: { count: 0, cap: 50 }, now: NOW }), '0 of 50 questions to the name servers today (one per new area; answers are kept for two months).', 'nothing yet: only the count');
}

console.log('names — places');
{
  const base = { asked: ASKED, now: NOW };
  has(S.namesStatus({ ...base, places: { count: 0, source: 'ovp.dresel.systems' } }), 'No towns, islands or fjords named around.', 'none around');
  has(S.namesStatus({ ...base, places: { count: 1, source: 'ovp.dresel.systems' } }), '1 name of towns, islands and fjords around.', 'one, in the singular');
  has(S.namesStatus({ ...base, places: { count: 4, source: 'GeoNames, in your place pack (built 10 Dec 2026)' } }),
    '4 names of towns, islands and fjords around, from GeoNames, in your place pack (built 10 Dec 2026).', 'from GeoNames: credited');
  ok(!S.namesStatus({ ...base, placesWanted: false, places: { count: 4, source: 'x' } }).includes('towns'), 'switched off: not mentioned');
}

console.log('names — trouble');
{
  const base = { asked: ASKED, now: NOW };
  has(S.namesStatus({ ...base, trouble: { kind: 'failed', error: 'ovp.dresel.systems: busy (HTTP 429)', retryAt: AT(12, 30), missing: 'peaks' } }),
    'The name servers did not answer (ovp.dresel.systems: busy (HTTP 429)) — peak names are missing. Asking again at 12:30.', 'no answer: why, what is missing, when again');
  has(S.namesStatus({ ...base, trouble: { kind: 'resting', retryAt: AT(12, 40) } }), 'The name servers asked for a pause. Asking again at 12:40.', 'a pause asked for');
  has(S.namesStatus({ ...base, trouble: { kind: 'cap', retryAt: AT(0, 5, 1), missing: 'places' } }),
    'Today’s questions to the name servers are used up — town and island names are missing. Asking again at 00:05 tomorrow.', 'the day’s questions used up: tomorrow');
  has(S.namesStatus({ ...base, trouble: { kind: 'failed', error: 'x' } }), 'Tap ⟳ to try again later.', 'no time to try again: ⟳');
  has(S.namesStatus({ ...base, summitPack: { trouble: { error: 'there is no summit pack at this address' }, host: 'kari.github.io' } }),
    'The summit pack at kari.github.io could not be read (there is no summit pack at this address), so the name servers were asked for the summits too.', 'a summit pack that could not be read');
  ok(!S.namesStatus({ ...base, summitPack: { trouble: null, host: 'kari.github.io' } }).includes('pack'), 'a pack that worked: nothing to say');
  ok(!S.namesStatus({ ...base, placesWanted: false, placePack: { trouble: { error: 'x' }, host: 'h' } }).includes('place pack'), 'the place pack, with places off: not mentioned');
  eq(S.clockAt(AT(18, 15), NOW), '18:15', 'the clock: today');
  eq(S.clockAt(AT(6, 0, 1), NOW), '06:00 tomorrow', 'and tomorrow');
  eq(S.MISSING.unnamed.what, 'Unnamed tops', 'what a toast calls what is missing');
}

console.log('names — from Kartverket');
{
  const kv = { named: 188, source: 'Kartverket', at: AT(12, 21), saved: false, fallback: true, abroad: true };
  const base = { summits: kv, radiusM: 60000, asked: ASKED, now: NOW, kartverket: { trouble: null, first: false } };
  eq(S.namesStatus(base), `188 named summits within 60 km, from Kartverket’s place-name register at 12:21. The OpenStreetMap name servers did not answer. Its names end at Norway’s border.${TAIL}`,
    'standing in: from where, and why');
  has(S.namesStatus({ ...base, summits: { ...kv, fallback: false, saved: true, at: AT(9, 5, -11) } }),
    'from Kartverket’s place-name register, saved 3 Dec. Its names end at Norway’s border.', 'saved earlier: the date, no reason given');
  has(S.namesStatus({ ...base, trouble: { kind: 'failed', error: 'x', retryAt: AT(12, 30), missing: 'places' } }),
    'Its names end at Norway’s border. The name servers did not answer (x) — town and island names are missing. Asking again at 12:30.',
    'with the places still missing, the servers’ trouble instead');
  ok(!S.namesStatus({ ...base, summits: { ...kv, abroad: false } }).includes('border'), 'a circle all in Norway: no word of the border');
  has(S.namesStatus({ asked: ASKED, now: NOW, trouble: { kind: 'failed', error: 'x', missing: 'names' }, kartverket: { trouble: { error: 'HTTP 503' }, first: false } }),
    'Kartverket’s place-name register could not be asked either (HTTP 503).', 'when Kartverket could not be asked either');
  ok(!S.namesStatus({ asked: ASKED, now: NOW, kartverket: { trouble: null, first: true } }).includes('Kartverket'), 'nothing to say of it: not mentioned');
}

console.log('names — Kartverket first');
{
  const kv = { named: 1204, source: 'Kartverket', at: AT(12, 21), saved: false, abroad: false };
  const base = { summits: kv, radiusM: 60000, asked: ASKED, now: NOW, kartverket: { trouble: null, first: true } };
  eq(S.namesStatus(base), `1 204 named summits within 60 km, from Kartverket’s place-name register at 12:21.${TAIL}`,
    'all in Norway: where from, and when');
  has(S.namesStatus({ ...base, summits: { ...kv, abroad: true, osmFrom: 'overpass-api.de', osmFor: 'abroad' } }),
    'at 12:21. Beyond the border, from OpenStreetMap via overpass-api.de.', 'beyond the border: OpenStreetMap’s, and via where');
  has(S.namesStatus({ ...base, summits: { ...kv, osmFrom: 'overpass-api.de', osmFor: 'unnamed' } }),
    'at 12:21. Unnamed tops from OpenStreetMap via overpass-api.de.', 'unnamed tops: OpenStreetMap’s');
  has(S.namesStatus({ ...base, summits: { ...kv, abroad: true, osmFrom: 'x.org', osmFor: 'both' } }),
    'Beyond the border, and unnamed tops, from OpenStreetMap via x.org.', 'both');
  has(S.namesStatus({ ...base, summits: { ...kv, abroad: true }, trouble: { kind: 'failed', error: 'x', retryAt: AT(12, 30), missing: 'abroad' } }),
    'Its names end at Norway’s border. The name servers did not answer (x) — names beyond the border are missing. Asking again at 12:30.',
    'beyond the border missing: said so, and when again');
  has(S.namesStatus({ ...base, places: { count: 412, source: 'Kartverket', abroadFrom: 'overpass-api.de' } }),
    '412 names of towns, islands and fjords around, from Kartverket, and beyond the border from OpenStreetMap.', 'places: from Kartverket, and beyond the border');
  has(S.namesStatus({ ...base, places: { count: 3, source: 'Kartverket', abroadFrom: 'GeoNames (place pack)' } }),
    'and beyond the border from GeoNames (place pack).', 'beyond the border from the place pack');
  has(S.namesStatus({ ...base, summits: { ...kv, source: 'overpass-api.de' }, kartverket: { trouble: { error: 'HTTP 503' }, first: true } }),
    'Kartverket’s place-name register could not be asked (HTTP 503), so the names are OpenStreetMap’s.', 'Kartverket down: OpenStreetMap’s names, and why');
  has(S.namesStatus({ ...base, summits: { ...kv, saved: true }, kartverket: { trouble: { error: 'HTTP 503' }, first: true } }),
    'Kartverket’s place-name register could not be asked just now (HTTP 503).', 'Kartverket down, its saved names up');
  eq(S.MISSING.abroad.what, 'Names beyond the border', 'what a toast calls it');
}

console.log('trails and roads');
{
  eq(S.waysStatus({}), 'Off. Each new area loads about a hundred small map tiles.', 'both off: what switching on costs');
  eq(S.waysStatus({ paths: true, loading: true }), 'Loading the map tiles around you…', 'on, the first time: loading');
  eq(S.waysStatus({ paths: true }), 'They load once a view is open.', 'on, no view yet');
  const km = { trail: 41.25, track: 6, road: 123.4 };
  eq(S.waysStatus({ paths: true, roads: true, km }),
    '47 km of trails and tracks and 123 km of roads within 8 km — every path close by, the marked trails further out — from OpenStreetMap via OpenFreeMap. The big map shows them too.',
    'both: how much, how far, from where');
  eq(S.waysStatus({ roads: true, km: { trail: 0, track: 0, road: 4.26 } }),
    '4.3 km of roads within 8 km — every path close by, the marked trails further out — from OpenStreetMap via OpenFreeMap.', 'roads alone: not on the big map (it has its own)');
  has(S.waysStatus({ paths: true, km, missing: 3 }), '3 tiles could not be had.', 'some tiles missing: how many');
  has(S.waysStatus({ paths: true, km, loading: true }), 'Loading the tiles for where you are now…', 'moved on: the next area loading');
  eq(S.waysStatus({ paths: true, trouble: { error: 'HTTP 503' } }), 'They could not be loaded (HTTP 503). A move, or switching them on again, asks again.', 'none could be had: why, and what asks again');
}

console.log('live traffic');
{
  const both = { aircraft: true, vessels: true };
  const ok3 = { status: 'ok', count: 3, source: 'airplanes.live' };
  const ship1 = { status: 'ok', count: 1 };
  const T = (o) => S.trafficStatus({ show: both, relay: 'https://relay.example', typed: 'https://relay.example', aircraft: { status: 'idle' }, vessels: { status: 'idle' }, running: true, ...o });
  eq(S.trafficStatus({ show: { aircraft: false, vessels: false } }).text, 'Both switched off.', 'both off');
  const none = T({ relay: '', typed: '' });
  ok(none.text === 'Add your relay’s address to see aircraft and ships.' && none.tone === '', 'no relay yet: how to get one, not a warning');
  const bad = T({ relay: '', typed: 'relay.example' });
  ok(/should start with https/.test(bad.text) && bad.tone === 'warn', 'not a web address: a warning');
  const live = T({ aircraft: ok3, vessels: ship1 });
  eq(live.text, '3 aircraft and 1 ship in range. Aircraft from airplanes.live, ships from BarentsWatch.', 'what is in range, and from where');
  ok(live.tone === 'ok' && live.count === '4', 'a green line, and the count for the badge');
  has(T({ aircraft: ok3, vessels: { status: 'unconfigured' } }).text, 'Ships need a BarentsWatch client on your relay', 'ships not set up on the relay');
  has(T({ aircraft: ok3, vessels: { status: 'error', error: 'HTTP 503', unreachable: true } }).text, 'usually its CPU limit', 'aircraft fine, ships failing: the likely cause');
  eq(T({ aircraft: ok3, vessels: { status: 'error', error: 'HTTP 503' } }).tone, 'warn', 'a problem makes it a warning');
  eq(T({}).text, 'Asking the relay…', 'nothing yet, a view open: asking');
  eq(T({ running: false }).text, 'Ready. Traffic appears once a view is open.', 'nothing yet, no view: ready');
}

console.log('live traffic — a relay from before tracks');
{
  const both = { aircraft: true, vessels: true };
  const base = { show: both, relay: 'https://relay.example', typed: 'https://relay.example', running: true,
    aircraft: { status: 'ok', count: 3, source: 'airplanes.live' }, vessels: { status: 'ok', count: 1 } };
  eq(S.trafficStatus({ ...base, history: { aircraft: 'old relay', vessels: 'old relay' } }).text,
    '3 aircraft and 1 ship in range. Aircraft from airplanes.live, ships from BarentsWatch. Paste the new relay code into it for trails that start where each one was before you opened the view.',
    'an old relay: the count, then what to do about the trails');
  eq(S.trafficStatus({ ...base, history: { aircraft: 'old relay', vessels: 'old relay' } }).tone, 'ok', 'not a warning: everything else works');
  eq(S.trafficStatus({ ...base, history: { aircraft: 'no client', vessels: null } }).text,
    '3 aircraft and 1 ship in range. Aircraft from airplanes.live, ships from BarentsWatch.', 'no OpenSky client is not nagged about here');
  eq(S.trafficStatus({ ...base, history: null }).text, '3 aircraft and 1 ship in range. Aircraft from airplanes.live, ships from BarentsWatch.', 'trails off: nothing said');
}

console.log('live traffic — what Test found');
{
  const L = (vessels, tracks, version = 3) => S.relayTestLine({ ok: true, aircraft: true, vessels, tracks, version });
  eq(L(true, null), 'The relay works: aircraft and ships are ready. Paste the new relay code into it for trails that start where each one was before you opened the view.',
    'a relay from before tracks: works, and asks for the new code');
  eq(L(true, { aircraft: true, vessels: true }), 'The relay works: aircraft and ships are ready. Trails start where each one was before you opened the view.',
    'both tracks');
  eq(L(true, { aircraft: false, vessels: true }), 'The relay works: aircraft and ships are ready. Ships’ trails start where they were before you opened the view; for aircraft that takes an OpenSky client on the relay — see the README.',
    'ship tracks only: says what aircraft tracks take');
  eq(L(false, { aircraft: true, vessels: false }), 'The relay works for aircraft. Ships need a BarentsWatch client on it — see the README. Aircraft trails start where they were before you opened the view.',
    'aircraft tracks without ships');
  eq(L(true, { aircraft: false, vessels: true }, 2), 'The relay works: aircraft and ships are ready. Ships’ trails start where they were before you opened the view; for aircraft that takes an OpenSky client on the relay — see the README. Paste the new relay code into it for each one’s whole path.',
    'a relay of version 2: the trails, and the new code for whole paths');
  eq(L(false, { aircraft: false, vessels: false }), 'The relay works for aircraft. Ships need a BarentsWatch client on it, and an OpenSky client starts aircraft trails where they were before you opened the view — see the README.',
    'neither, said once');
}

console.log(`\nSTATUS LINES: ${pass} checks passed`);
