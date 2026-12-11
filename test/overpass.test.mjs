// SkylineAR Overpass client tests — asking the name servers politely: one
// question at a time and spaced, at least 30 s of quiet after "busy", waits
// that double and survive a reload, a daily cap, and never giving up on an
// answer while the server may still be working on it.
// Run from the project root:  node test/overpass.test.mjs
import assert from 'node:assert';

const { OverpassClient, BusyError, OVERPASS_POLICY, parseStatus, declaredTimeoutMs, regionCovers, circleBox } = await import('../js/overpass.js');
const { OVERPASS_ENDPOINTS } = await import('../js/config.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);
const within = (x, lo, hi, msg) => ok(x >= lo && x <= hi, `${msg} (got ${x}, want ${lo}…${hi})`);

const A = 'https://a.test/api/interpreter', B = 'https://b.test/api/interpreter';
const Q = '[out:json][timeout:20];node(1);out;';
const S = 1000;

const memory = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};
const answer = (obj, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) });
const text = (body, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });
const hang = (opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
const BUSY_38 = 'Connected as: 1\nRate limit: 2\nSlot available after: 2026-12-08T10:00:38Z, in 38 seconds.\nSlot available after: 2026-12-08T10:01:08Z, in 68 seconds.\nCurrently running queries (pid, space limit, time limit, start time):\n';
const FREE = 'Connected as: 1\nRate limit: 2\n2 slots available now.\nCurrently running queries (pid, space limit, time limit, start time):\n';

/**
 * A client on a fake clock. `plan` says what each server does: keys are
 * "host ask" / "host status" (or just "host" for both); a missing key is a
 * network failure. Sleeping moves the clock.
 */
function rig({ plan = {}, start = '2026-12-08T10:00:00Z', storage = memory(), policy = {}, endpoints = [A, B] } = {}) {
  const clock = { t: Date.parse(start) };
  const calls = [], sleeps = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const kind = u.pathname.endsWith('/status') ? 'status' : 'ask';
    calls.push({ host: u.host, kind, at: clock.t, opts });
    const step = plan[`${u.host} ${kind}`] ?? plan[u.host];
    if (!step) throw new TypeError('Failed to fetch');
    return step(opts, clock);
  };
  const client = new OverpassClient({ endpoints, storage, now: () => clock.t, fetchImpl, policy,
    sleep: async (ms) => { sleeps.push(ms); clock.t += ms; } });
  return { client, clock, calls, sleeps, storage, asks: () => calls.filter(c => c.kind === 'ask'), status: () => calls.filter(c => c.kind === 'status') };
}
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };

console.log('parseStatus — when the server says a slot frees up');
{
  eq(parseStatus(FREE), 0, 'slots free now: no wait');
  eq(parseStatus(BUSY_38), 38 * S, 'busy: the first slot to free up');
  eq(parseStatus('Slot available after: 2026-12-08T10:00:00Z, in -3 seconds.'), 0, 'a slot already past is no wait');
  eq(parseStatus('Connected as: 1\nRate limit: 2\n'), null, 'nothing said: unknown');
  eq(parseStatus(undefined), null, 'no page: unknown');
}

console.log('declaredTimeoutMs — the run time a question declares');
{
  eq(declaredTimeoutMs('[out:json][timeout:20][maxsize:268435456];'), 20 * S, 'read from the question');
  eq(declaredTimeoutMs('[out:json];node(1);out;'), 180 * S, 'none declared: the server’s default, 180 s');
}

console.log('the policy — what the operators ask for');
{
  ok(OVERPASS_POLICY.restAfter429Ms >= 30 * S, 'at least 30 s of quiet after a 429');
  ok(OVERPASS_POLICY.answerMarginMs >= 15 * S, 'answers are waited for past the server’s own 15 s wait for a slot');
  ok(OVERPASS_POLICY.dailyCap <= 50, 'no more questions a day than a whole app’s fair share');
}

console.log('a question answered');
{
  const r = rig({ plan: { 'a.test': answer({ elements: [{ id: 1 }] }) } });
  const got = await r.client.ask(Q);
  eq([got.source, got.json.elements.length], ['a.test', 1], 'the answer, and which server gave it');
  eq(r.calls.length, 1, 'one request');
  const o = r.calls[0].opts;
  ok(o.method === 'POST' && o.headers['Content-Type'] === 'application/x-www-form-urlencoded', 'POSTed as a form, as Overpass expects');
  eq(o.body, 'data=' + encodeURIComponent(Q), 'the question, encoded');
  const st = r.client.state();
  eq([st.count, st.good, st.lastError], [1, 'a.test', null], 'counted; the server is remembered as good');
  eq(st.nextAt, r.clock.t + OVERPASS_POLICY.minGapMs, 'the next question may go after the gap');
}

console.log('spacing and one at a time');
{
  const r = rig({ plan: { 'a.test': answer({ elements: [] }) } });
  await r.client.ask(Q);
  await r.client.ask(Q);
  eq(r.asks().map(c => c.at - r.asks()[0].at), [0, OVERPASS_POLICY.minGapMs], 'a second question waits the gap after the first');

  // Two asked together: the second goes only when the first is answered.
  let inFlight = 0, most = 0;
  const release = [];
  const r2 = rig({ plan: { 'a.test': () => {
    inFlight++; most = Math.max(most, inFlight);
    return new Promise((res) => release.push(() => { inFlight--; res({ ok: true, status: 200, json: async () => ({ elements: [] }) }); }));
  } } });
  const p1 = r2.client.ask(Q), p2 = r2.client.ask(Q);
  for (let k = 0; k < 20 && release.length < 1; k++) await new Promise(res => setImmediate(res));
  eq(release.length, 1, 'while the first is out, the second has not gone');
  release.shift()();
  for (let k = 0; k < 20 && release.length < 1; k++) await new Promise(res => setImmediate(res));
  release.shift()();
  await Promise.all([p1, p2]);
  eq(most, 1, 'never two questions out at once');
}

console.log('a 429: the status page says when, then the other server');
{
  const r = rig({ plan: { 'a.test ask': answer({}, 429), 'a.test status': text(BUSY_38), 'b.test ask': answer({ elements: [] }) } });
  const t0 = r.clock.t;
  const got = await r.client.ask(Q);
  eq(got.source, 'b.test', 'the other server answers');
  eq(r.calls.map(c => `${c.host} ${c.kind}`), ['a.test ask', 'a.test status', 'b.test ask'], 'the busy server’s own status page is read');
  ok(r.asks()[1].at - r.asks()[0].at >= OVERPASS_POLICY.minGapMs, 'the gap is kept before the other server too');
  const st = r.client.state();
  eq(st.resting['a.test'] - t0, 41 * S, 'the busy server is left alone until its slot frees (38 s) and 3 s more');
  eq([st.count, st.good], [2, 'b.test'], 'both requests counted; the server that answered is now first');
  eq(r.status().length, 1, 'the status page is read only after a 429');

  const n = r.calls.length;
  r.clock.t += 120 * S;
  await r.client.ask(Q);
  eq(r.calls.slice(n).map(c => c.host), ['b.test'], 'the next question goes to the server that answered');
}

console.log('a 429 everywhere: a BusyError that says when, and quiet until then');
{
  const r = rig({ plan: { 'a.test ask': answer({}, 429), 'a.test status': text(BUSY_38), 'b.test ask': answer({}, 429) } });
  const t0 = r.clock.t;
  const e = await caught(r.client.ask(Q));
  ok(e instanceof BusyError && e.kind === 'failed' && e.asked === 2, 'a BusyError: both asked, neither answered');
  ok(/a\.test: busy \(HTTP 429\)/.test(e.message) && /b\.test: busy \(HTTP 429\)/.test(e.message), `each reason readable (${e.message})`);
  const st = r.client.state();
  const restB = st.resting['b.test'] - r.asks()[1].at;
  within(restB, 30 * S, 33 * S, 'with no status page to read, at least 30 s (plus up to 10 % so many apps do not return together)');
  eq(e.retryAt, Math.min(st.resting['a.test'], st.resting['b.test']), 'retryAt: when the first server may be asked');
  ok(e.retryAt - t0 >= 30 * S, 'never sooner than 30 s');

  const n = r.calls.length;
  const e2 = await caught(r.client.ask(Q));
  ok(e2 instanceof BusyError && e2.kind === 'resting' && e2.asked === 0, 'asked again at once: refused here, as the servers asked');
  eq(r.calls.length, n, 'and no request goes out');
  r.clock.t = e.retryAt;
  await caught(r.client.ask(Q));
  ok(r.calls.length > n, 'at retryAt, it asks again');
}

console.log('the waits double while a server keeps refusing, and stop at 15 min');
{
  const r = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 429), 'a.test status': text(FREE) } });
  const rests = [];
  for (let k = 0; k < 7; k++) {
    await caught(r.client.ask(Q));
    const until = r.client.state().resting['a.test'];
    rests.push(Math.round((until - r.asks().at(-1).at) / S));
    r.clock.t = until;
  }
  const want = [30, 60, 120, 240, 480, 900, 900];
  ok(rests.every((x, i) => x >= want[i] && x <= Math.min(900, want[i] * 1.1)), `30, 60, 120 s … up to 15 min (got ${rests.join(', ')} s)`);

  // One answer wipes the slate.
  r.client.fetchImpl = async (url) => (url.endsWith('/status') ? text(FREE)() : answer({ elements: [] })());
  await r.client.ask(Q);
  eq(r.client.state().resting, {}, 'an answer ends the wait');
  r.client.fetchImpl = async (url) => (url.endsWith('/status') ? text(FREE)() : answer({}, 429)());
  r.clock.t += 60 * S;
  await caught(r.client.ask(Q));
  within(r.client.state().resting['a.test'] - r.clock.t, 30 * S, 33 * S, 'and the next refusal starts again from 30 s');
}

console.log('other failures');
{
  {
    const r = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 406) } });
    const e = await caught(r.client.ask(Q));
    eq(r.client.state().resting['a.test'] - r.clock.t, 6 * 3600 * S, 'a 406 (this app refused) leaves that server for 6 hours');
    eq(r.status().length, 0, 'without reading its status page');
    ok(/HTTP 406/.test(e.message), 'the reason says so');
  }
  {
    const r = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 403) } });
    await caught(r.client.ask(Q));
    eq(r.client.state().resting['a.test'] - r.clock.t, 6 * 3600 * S, 'a 403 likewise');
  }
  {
    const r = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 504) } });
    const e = await caught(r.client.ask(Q));
    within(r.client.state().resting['a.test'] - r.clock.t, 45 * S, 49.5 * S, 'an overloaded server (504): 45 s');
    ok(/overloaded \(HTTP 504\)/.test(e.message), 'and the reason says so');
  }
  {
    const r = rig({ endpoints: [A], plan: {} });
    const e = await caught(r.client.ask(Q));
    within(r.client.state().resting['a.test'] - r.clock.t, 45 * S, 49.5 * S, 'no connection: 45 s');
    ok(/Failed to fetch/.test(e.message), 'the reason kept');
  }
  {
    const r = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 429) } });   // status page unreachable
    await caught(r.client.ask(Q));
    within(r.client.state().resting['a.test'] - r.clock.t, 30 * S, 33 * S, 'a 429 with the status page unreachable: still 30 s');
  }
  {
    // Overpass answers 200 with what it had when it ran out of time.
    const r = rig({ plan: {
      'a.test ask': answer({ remark: 'runtime error: Query timed out in "query" at line 3 after 21 seconds.', elements: [{ id: 1 }] }),
      'b.test ask': answer({ elements: [{ id: 1 }, { id: 2 }] }) } });
    const got = await r.client.ask(Q);
    eq([got.source, got.json.elements.length], ['b.test', 2], 'a partial answer with a runtime error is not used');
    ok(r.client.state().resting['a.test'] > r.clock.t, 'and the server that sent it rests');
  }
  {
    const r = rig({ plan: { 'a.test ask': answer({ remark: 'some note', elements: [{ id: 1 }] }) } });
    eq((await r.client.ask(Q)).source, 'a.test', 'a harmless remark is no failure');
  }
}

console.log('the answer is waited for as long as the server may take');
{
  {
    // Declared 0 s, margin 150 ms: an answer at 60 ms comes in; one that never comes is given up at 150 ms.
    const r = rig({ endpoints: [A], policy: { answerMarginMs: 150 }, plan: { 'a.test ask': () => new Promise(res => setTimeout(() => res({ ok: true, status: 200, json: async () => ({ elements: [] }) }), 60)) } });
    eq((await r.client.ask('[timeout:0];')).source, 'a.test', 'a slow answer within the margin is taken');
    const r2 = rig({ endpoints: [A], policy: { answerMarginMs: 150 }, plan: { 'a.test ask': hang } });
    const t = Date.now();
    const e = await caught(r2.client.ask('[timeout:0];'));
    within(Date.now() - t, 130, 1500, 'one that never comes is given up after the margin');
    ok(e instanceof BusyError && /no answer/.test(e.message), 'and reported as no answer');
    within(r2.client.state().resting['a.test'] - r2.clock.t, 45 * S, 49.5 * S, 'that server then rests 45 s');
  }
  {
    // The declared run time counts: [timeout:1] with a 100 ms margin waits 1.1 s.
    const r = rig({ endpoints: [A], policy: { answerMarginMs: 100 }, plan: { 'a.test ask': () => new Promise(res => setTimeout(() => res({ ok: true, status: 200, json: async () => ({ elements: [] }) }), 400)) } });
    eq((await r.client.ask('[timeout:1];')).source, 'a.test', 'an answer within the declared run time is waited for');
  }
  {
    // The deadline covers reading the answer, not only its headers.
    const r = rig({ endpoints: [A], policy: { answerMarginMs: 100 }, plan: { 'a.test ask': (opts) => ({ ok: true, status: 200, json: () => hang(opts) }) } });
    const e = await caught(r.client.ask('[timeout:0];'));
    ok(e instanceof BusyError && /no answer/.test(e.message), 'a body that never finishes is given up too');
  }
}

console.log('cancelling');
{
  const ac = new AbortController();
  const r = rig({ plan: { 'a.test ask': hang, 'b.test ask': answer({ elements: [] }) } });
  setTimeout(() => ac.abort(), 20);
  const e = await caught(r.client.ask(Q, { signal: ac.signal }));
  ok(e?.name === 'AbortError', 'a cancelled question ends with an AbortError');
  eq(r.asks().map(c => c.host), ['a.test'], 'without trying the other server');
  eq(r.client.state().resting, {}, 'and without holding it against the server');
}

console.log('the waits and the count survive a reload');
{
  const storage = memory();
  const r = rig({ storage, plan: { 'a.test ask': answer({}, 429), 'a.test status': text(BUSY_38), 'b.test ask': answer({ elements: [] }) } });
  await r.client.ask(Q);
  const later = rig({ storage, start: new Date(r.clock.t + 5 * S).toISOString(), plan: { 'b.test ask': answer({ elements: [] }) } });
  const st = later.client.state();
  eq([st.count, st.good, Object.keys(st.resting)], [2, 'b.test', ['a.test']], 'a new page sees the count, the good server and the wait');
  await later.client.ask(Q);
  eq(later.calls.map(c => c.host), ['b.test'], 'and asks the server that is not resting');
  ok(later.asks()[0].at - r.asks().at(-1).at >= OVERPASS_POLICY.minGapMs, 'the gap holds across the reload too');
}
{
  // A private window: storage refuses every write; the waits hold in memory.
  const broken = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  const r = rig({ storage: broken, plan: { 'a.test ask': answer({}, 429), 'b.test ask': answer({}, 429) } });
  await caught(r.client.ask(Q));
  const n = r.calls.length;
  const e = await caught(r.client.ask(Q));
  ok(e?.kind === 'resting' && r.calls.length === n, 'storage refused: the waits still hold for the page');
  const r2 = rig({ storage: { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } }, plan: { 'a.test': answer({ elements: [] }) } });
  eq((await r2.client.ask(Q)).source, 'a.test', 'storage that throws on read is no obstacle either');
}

console.log('the daily cap');
{
  const r = rig({ start: '2026-12-08T22:00:00Z', policy: { dailyCap: 3 }, plan: { 'a.test': answer({ elements: [] }) } });
  for (let k = 0; k < 3; k++) await r.client.ask(Q);
  const e = await caught(r.client.ask(Q));
  ok(e instanceof BusyError && e.kind === 'cap' && e.asked === 0, 'the question after the cap is refused here');
  eq(r.asks().length, 3, 'with no request');
  eq(new Date(e.retryAt).toISOString(), '2026-12-09T00:00:00.000Z', 'it may go again tomorrow (UTC)');
  ok(/3 questions/.test(e.message), `and says why (${e.message})`);
  r.clock.t = Date.parse('2026-12-09T00:00:01Z');
  eq(r.client.state().count, 0, 'a new day, a new count');
  await r.client.ask(Q);
  eq(r.asks().length, 4, 'and questions go again');
}

console.log('reset');
{
  const r = rig({ plan: { 'a.test ask': answer({}, 429), 'b.test ask': answer({}, 429) } });
  await caught(r.client.ask(Q));
  r.client.reset();
  const st = r.client.state();
  eq([st.count, st.resting, st.lastError], [0, {}, null], 'forgets the waits and the count');
}

console.log('regions — a continent-sized server is asked only for circles it holds');
{
  const at = (lat, lon, km) => ({ lat, lon, radius: km * 1000 });
  const yes = [
    ['Oslo, 100 km', at(59.91, 10.75, 100)], ['Bergen, 150 km', at(60.39, 5.32, 150)], ['Ålesund, 150 km', at(62.47, 6.15, 150)],
    ['Lofoten, 150 km', at(68.2, 13.6, 150)], ['Tromsø, 150 km', at(69.65, 18.96, 150)], ['Nordkapp, 100 km', at(71.17, 25.78, 100)],
    ['Copenhagen, 100 km (across two boxes)', at(55.68, 12.57, 100)], ['Vilnius, 100 km (three boxes)', at(54.69, 25.28, 100)],
    ['Reykjavík, 150 km', at(64.15, -21.94, 150)], ['the Alps, 150 km', at(46.5, 9.8, 150)], ['Rome, 100 km', at(41.9, 12.5, 100)],
    ['Madrid, 150 km', at(40.4, -3.7, 150)], ['Athens, 100 km', at(37.98, 23.73, 100)], ['Lviv, 100 km', at(49.84, 24.03, 100)],
  ];
  for (const [what, a] of yes) ok(regionCovers('europe', a), `Europe holds ${what}`);
  const no = [
    ['Kirkenes (Russia is next door)', at(69.73, 30.05, 100)], ['Kaliningrad', at(54.71, 20.51, 50)], ['Gdańsk, 100 km (reaches Kaliningrad)', at(54.35, 18.65, 100)],
    ['Tunis', at(36.8, 10.18, 50)], ['Algiers', at(36.75, 3.06, 50)], ['Málaga, 100 km (reaches Morocco)', at(36.72, -4.42, 100)],
    ['Svalbard', at(78.22, 15.65, 100)], ['Istanbul', at(41.01, 28.98, 50)], ['Moscow', at(55.75, 37.62, 100)], ['New York', at(40.71, -74.0, 50)],
    ['a circle over the date line', at(65, 179.5, 100)],
  ];
  for (const [what, a] of no) ok(!regionCovers('europe', a), `but not ${what}`);
  ok(regionCovers(null, at(40.71, -74.0, 50)) && regionCovers('europe', null), 'no region is the world; no circle, any server');
  ok(!regionCovers('atlantis', at(59.91, 10.75, 10)), 'an unknown region holds nothing');
  const [s, w, n, e] = circleBox(at(60, 10, 111.32));
  within(n - s, 1.999, 2.001, 'the box is the circle’s height');
  within(e - w, 4.0, 4.3, 'and its width at its wider edge');

  const EU = { url: 'https://eu.test/api/interpreter', region: 'europe' };
  const r = rig({ endpoints: [EU, A], plan: { 'eu.test': answer({ elements: [] }), 'a.test': answer({ elements: [] }) } });
  eq((await r.client.ask(Q, { area: at(59.91, 10.75, 100) })).source, 'eu.test', 'in Europe the European server is asked first');
  r.clock.t += 60 * S;
  eq((await r.client.ask(Q, { area: at(40.71, -74.0, 50) })).source, 'a.test', 'elsewhere only the world-wide one');
  eq(r.asks().map(c => c.host), ['eu.test', 'a.test'], 'and the European one is not even asked');
  const r2 = rig({ endpoints: [EU], plan: { 'eu.test': answer({ elements: [] }) } });
  const e2 = await caught(r2.client.ask(Q, { area: at(40.71, -74.0, 50) }));
  ok(e2 instanceof BusyError && r2.calls.length === 0, `with no server for the place, nothing is asked (${e2?.message})`);
  eq(r.asks()[0].opts.referrerPolicy, 'strict-origin-when-cross-origin', 'every question carries the page’s address as Referer');
  const r3 = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 406) } });
  const e3 = await caught(r3.client.ask(Q));
  ok(/refuses this app \(HTTP 406\)/.test(e3?.message), `a refusal says so (${e3?.message})`);
  const r4 = rig({ endpoints: [A], plan: { 'a.test ask': answer({}, 502) } });
  ok(/at capacity \(HTTP 502\)/.test((await caught(r4.client.ask(Q)))?.message), 'and "at capacity" too');
}

console.log('the servers the app asks');
{
  const hosts = OVERPASS_ENDPOINTS.map(e => new URL(typeof e === 'string' ? e : e.url).host);
  ok(!hosts.includes('overpass-api.de'), `not the main instance, whose rules exclude apps (${hosts.join(', ')})`);
  ok(OVERPASS_ENDPOINTS.some(e => typeof e === 'string' || !e.region), 'at least one holds the whole world');
}

console.log(`\nOVERPASS CLIENT: ${pass} checks passed`);
