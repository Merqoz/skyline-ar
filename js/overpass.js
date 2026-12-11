// ---------------------------------------------------------------------------
// The one door to the Overpass servers — kept polite.
//
// The public Overpass servers are run by volunteers and have been at
// capacity since 2026. Their operators meter use per IP and per app (an
// app's use is the sum of all its users'), ban clients that keep running
// into the rate limit (HTTP 429) sooner, and ask for at least 30 s of quiet
// after a 429. Every question the app asks goes through here, and here:
//
//   · only servers whose database covers the circle are asked (some hold
//     one continent: `region` in config.js);
//   · the request carries the page's address as its Referer, which the
//     operators require of browsers (it is how they tell apps apart);
//   · one question at a time, and at least `minGapMs` between two;
//   · a server that refused (429) is left alone until its /api/status says
//     a slot is free — never less than 30 s, doubling with each refusal in
//     a row, up to 15 min; one that failed or did not answer, likewise;
//   · a server that refuses this app outright (403/406) is left for hours;
//   · we wait for an answer as long as the server may take: it holds a new
//     question up to 15 s for a free slot, then runs it for up to the time
//     the question declares — so we never give up while it is still working
//     on it (giving up early leaves the slot taken against our next question);
//   · the waits survive a reload (localStorage): reloading the page after
//     "names did not load" does not knock again at once;
//   · no more than `dailyCap` questions a day from this device: the
//     operators put a fair share at about 50 a day for a whole app.
//
// When a question cannot go now, ask() throws a BusyError that says when it
// can (retryAt) and whether anything was asked at all, so the caller can
// tell you and try then.
// ---------------------------------------------------------------------------

import { OVERPASS_ENDPOINTS } from './config.js';

export const OVERPASS_POLICY = {
  minGapMs: 8000,             // between two questions, to any server
  restAfter429Ms: 30000,      // the operators' "at least 30 s"
  restAfterFailMs: 45000,     // no answer, a server error, a cut-short answer
  restAfterBlockMs: 6 * 3600 * 1000,   // 403/406: this server refuses this app
  restMaxMs: 15 * 60 * 1000,  // doubling stops here
  answerMarginMs: 20000,      // past the declared run time: the server's 15 s wait for a slot, and the transfer
  statusTimeoutMs: 5000,
  dailyCap: 50,
};

const KEY = 'skylinear.overpass.v1';
const hostOf = (url) => { try { return new URL(url).host; } catch { return url; } };
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Regions. A regional server is built from one Geofabrik continent extract,
// so for a circle outside it its answer would be empty, not wrong-looking —
// and an empty list would be kept as "no summits here". So a regional server
// is asked only when the whole circle lies inside boxes that are certainly
// in its extract. The boxes are drawn inside the coast and the borders, not
// along them: Geofabrik's Europe leaves out Russia (Kaliningrad too) and
// North Africa, so a circle that reaches towards those goes to a world-wide
// server instead. [south, west, north, east], degrees.
// ---------------------------------------------------------------------------
export const REGIONS = {
  europe: [
    [55.4, -8.7, 66.5, 27.0],    // southern Norway and Sweden, west Finland, Denmark's north, Scotland, the Faroes, the Baltics' north
    [66.5, 5.0, 72.5, 27.0],     // northern Norway, Sweden and Finland, up to the open Barents Sea (not Jan Mayen)
    [70.0, 5.0, 72.5, 30.5],     // Finnmark's coast north of where the Russian border meets the sea
    [54.2, -10.6, 55.4, 19.5],   // west of Kaliningrad: Ireland's north, Denmark's south, the German and Polish coast
    [54.2, 23.0, 55.4, 27.0],    // east of Kaliningrad: Lithuania, Belarus
    [43.0, -10.6, 54.2, 27.0],   // western and central Europe
    [36.0, -9.6, 43.0, -2.0],    // Portugal and western Spain, north of the Strait
    [37.3, -2.0, 43.0, 7.5],     // eastern Spain, the Balearics, the French south, north of Algeria's coast
    [37.6, 7.5, 43.0, 19.5],     // Italy, Corsica, Sardinia, the Adriatic, north of Tunisia's coast
    [34.8, 19.5, 43.0, 27.0],    // Greece, the southern Balkans
    [44.4, 27.0, 52.0, 33.0],    // Ukraine west of the Dnieper, Moldova, Belarus' south
    [62.5, -25.5, 67.5, -12.5],  // Iceland
  ],
};

const M_PER_DEG = 111320;

/** The box around a circle { lat, lon, radius (m) }: [south, west, north, east]. */
export function circleBox({ lat, lon, radius = 0 }) {
  const dLat = radius / M_PER_DEG;
  const far = Math.min(89.9, Math.max(Math.abs(lat - dLat), Math.abs(lat + dLat)));
  const dLon = radius / (M_PER_DEG * Math.cos(far * Math.PI / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

/**
 * Does a server for `region` hold the whole circle `area`? No region: the
 * whole world. No area: yes (a question with no place attached).
 * Exact for a union of boxes: the circle's box is cut along every box edge
 * that crosses it, and each piece must lie in some box.
 */
export function regionCovers(region, area) {
  if (!region) return true;
  if (!area) return true;
  const boxes = REGIONS[region];
  if (!boxes) return false;
  const [s, w, n, e] = circleBox(area);
  if (w < -180 || e > 180) return false;
  const cut = (lo, hi, edges) => [...new Set([lo, hi, ...edges.filter(v => v > lo && v < hi)])].sort((a, b) => a - b);
  const ys = cut(s, n, boxes.flatMap(b => [b[0], b[2]]));
  const xs = cut(w, e, boxes.flatMap(b => [b[1], b[3]]));
  for (let j = 0; j + 1 < ys.length; j++) {
    for (let i = 0; i + 1 < xs.length; i++) {
      const y = (ys[j] + ys[j + 1]) / 2, x = (xs[i] + xs[i + 1]) / 2;
      if (!boxes.some(b => y >= b[0] && y <= b[2] && x >= b[1] && x <= b[3])) return false;
    }
  }
  return true;
}

/** A server from config: a plain address, or { url, region }. */
const toServer = (e) => (typeof e === 'string' ? { url: e, region: null } : { url: e.url, region: e.region ?? null });

export class BusyError extends Error {
  /**
   * kind  'failed'  asked, and no server answered
   *       'resting' nothing asked: every server is in a wait it asked for
   *       'cap'     nothing asked: today's questions are used up
   */
  constructor(message, retryAt, { failures = [], kind = 'failed', asked = 0 } = {}) {
    super(message);
    this.name = 'BusyError';
    this.retryAt = retryAt;
    this.failures = failures;
    this.kind = kind;
    this.asked = asked;
  }
}

/** "Slot available after: …, in 38 seconds." → the longest such wait, ms (0 if a slot is free). */
export function parseStatus(text) {
  const t = String(text ?? '');
  if (/(\d+)\s+slots? available now/i.test(t)) return 0;
  let wait = null;
  for (const m of t.matchAll(/Slot available after:[^\n]*?in\s+(-?\d+)\s+seconds?/gi)) {
    const s = Math.max(0, Number(m[1]));
    wait = wait == null ? s : Math.min(wait, s);           // the first slot to free up
  }
  return wait == null ? null : wait * 1000;
}

/** The run time a question declares ([timeout:N]), in ms. */
export function declaredTimeoutMs(query) {
  const m = /\[timeout:(\d+)\]/.exec(String(query));
  return m ? Number(m[1]) * 1000 : 180000;               // Overpass's default
}

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};

export class OverpassClient {
  constructor({
    endpoints = OVERPASS_ENDPOINTS,
    storage = (() => { try { return globalThis.localStorage ?? memoryStorage(); } catch { return memoryStorage(); } })(),
    now = () => Date.now(),
    fetchImpl = (u, o) => fetch(u, o),
    sleep = (ms, signal) => new Promise((res, rej) => {
      const t = setTimeout(res, ms);
      signal?.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason ?? new DOMException('aborted', 'AbortError')); }, { once: true });
    }),
    policy = OVERPASS_POLICY,
  } = {}) {
    this.servers = endpoints.map(toServer);
    this.endpoints = this.servers.map(sv => sv.url);
    this.storage = storage;
    this.now = now;
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.policy = { ...OVERPASS_POLICY, ...policy };
    this.queue = Promise.resolve();
    this.mem = null;
  }

  // ---- the record, kept across reloads ----
  // (In memory too: where the browser refuses storage — a private window —
  // the waits still hold for as long as the page is open.)
  _load() {
    const read = (get) => { try { const v = JSON.parse(get() ?? 'null'); return v && typeof v === 'object' ? v : null; } catch { return null; } };
    const stored = read(() => this.storage.getItem(KEY)), mine = read(() => this.mem);
    // the newer of the two (another tab may have written since; or storage refused our last write)
    let s = (mine?.saved ?? -1) > (stored?.saved ?? -1) ? mine : stored;
    s ??= {};
    s.rest ??= {};          // host → resting until (ms)
    s.fails ??= {};         // host → refusals/failures in a row
    s.day ??= dayOf(this.now());
    s.count ??= 0;
    if (s.day !== dayOf(this.now())) { s.day = dayOf(this.now()); s.count = 0; }
    return s;
  }
  _save(s) {
    s.saved = this.now();
    this.mem = JSON.stringify(s);
    try { this.storage.setItem(KEY, this.mem); } catch { /* full or blocked: the copy in memory holds */ }
  }

  /**
   * Servers in the order to try for a circle: those that hold it, the one
   * that answered last first.
   */
  _order(s, area) {
    const list = this.servers.filter(sv => regionCovers(sv.region, area)).map(sv => sv.url);
    const k = list.findIndex(u => hostOf(u) === s.good);
    if (k > 0) list.unshift(...list.splice(k, 1));
    return list;
  }

  /** What the panel shows: questions today, and when the next may go. */
  state() {
    const s = this._load();
    const now = this.now();
    const free = this.endpoints.map(u => Math.max(s.rest[hostOf(u)] ?? 0, (s.lastAt ?? 0) + this.policy.minGapMs));
    return {
      count: s.count, cap: this.policy.dailyCap, lastError: s.lastError ?? null, good: s.good ?? null,
      nextAt: Math.max(now, Math.min(...free)),
      resting: Object.fromEntries(Object.entries(s.rest).filter(([, t]) => t > now)),
    };
  }

  /** Forget the waits (tests, or a developer's reset). */
  reset() { this._save({}); }

  /**
   * Ask a question about the circle `area` ({ lat, lon, radius }). Resolves
   * to { json, source }; throws a BusyError (with retryAt) when no server may
   * be asked now or none answered, or an AbortError when `signal` aborts.
   */
  ask(query, { signal, area = null } = {}) {
    const turn = this.queue.then(() => this._ask(query, signal, area));
    this.queue = turn.catch(() => {});
    return turn;
  }

  async _ask(query, signal, area) {
    const P = this.policy;
    let s = this._load();
    if (s.count >= P.dailyCap) {
      const tomorrow = new Date(`${dayOf(this.now())}T00:00:00Z`).getTime() + 86400000;
      throw new BusyError(`today’s ${P.dailyCap} questions to the name servers are used up`, tomorrow, { kind: 'cap' });
    }
    const timeoutMs = declaredTimeoutMs(query) + P.answerMarginMs;
    const failures = [];
    let asked = 0;
    const order = this._order(s, area);
    if (!order.length) throw new BusyError('no name server holds this area', this.now() + 3600000, { kind: 'failed' });

    for (const url of order) {
      const host = hostOf(url);
      s = this._load();
      const until = s.rest[host] ?? 0;
      if (until > this.now()) { failures.push(`${host}: resting until ${new Date(until).toISOString().slice(11, 19)}Z`); continue; }
      const gap = (s.lastAt ?? 0) + P.minGapMs - this.now();
      if (gap > 0) await this.sleep(gap, signal);
      if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');

      s = this._load();
      s.count += 1;
      s.lastAt = this.now();
      this._save(s);
      asked++;
      try {
        const json = await this._post(url, query, signal, timeoutMs);
        s = this._load();
        s.fails[host] = 0;
        delete s.rest[host];
        s.good = host;
        s.lastError = null;
        this._save(s);
        return { json, source: host };
      } catch (e) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError');
        const rest = await this._restFor(url, e, (this._load().fails[host] ?? 0));
        s = this._load();
        s.fails[host] = (s.fails[host] ?? 0) + 1;
        s.rest[host] = Math.round(this.now() + rest);
        s.lastError = `${host}: ${e.message}`;
        this._save(s);
        failures.push(`${host}: ${e.message}`);
      }
    }

    const st = this.state();
    if (!asked) throw new BusyError('waiting, as the name servers asked', st.nextAt, { failures, kind: 'resting' });
    throw new BusyError(failures.join('; '), st.nextAt, { failures, kind: 'failed', asked });
  }

  async _post(url, query, signal, timeoutMs) {
    const ac = new AbortController();
    const onAbort = () => ac.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(Object.assign(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`), { kind: 'timeout' })), timeoutMs);
    try {
      let res;
      try {
        res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
          // The page's address as Referer: the operators require it of
          // browsers. (This is the browsers' default; said here so that a
          // stricter policy added to the page later cannot drop it.)
          referrerPolicy: 'strict-origin-when-cross-origin',
          signal: ac.signal,
        });
      } catch (e) {
        if (ac.signal.reason?.kind === 'timeout') throw ac.signal.reason;
        throw Object.assign(new Error(e?.message ?? 'no connection'), { kind: 'network' });
      }
      if (!res.ok) {
        const msg = res.status === 429 ? 'busy (HTTP 429)' : res.status === 504 ? 'overloaded (HTTP 504)'
          : res.status === 502 ? 'at capacity (HTTP 502)' : (res.status === 403 || res.status === 406) ? `refuses this app (HTTP ${res.status})` : `HTTP ${res.status}`;
        throw Object.assign(new Error(msg), { status: res.status });
      }
      let json;
      try { json = await res.json(); } catch (e) {
        if (ac.signal.reason?.kind === 'timeout') throw ac.signal.reason;
        throw Object.assign(new Error('an unreadable answer'), { kind: 'remark' });
      }
      // Overpass sends what it had gathered when it ran out of time or
      // memory, with a remark: a partial list would quietly lose names.
      if (typeof json?.remark === 'string' && /error|timed out|memory|too many|abort/i.test(json.remark)) {
        throw Object.assign(new Error(json.remark.replace(/\s+/g, ' ').trim().slice(0, 140)), { kind: 'remark' });
      }
      return json;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** How long to leave a server alone after this failure (ms). */
  async _restFor(url, e, inARow) {
    const P = this.policy;
    const jitter = 1 + 0.1 * Math.random();
    if (e.status === 403 || e.status === 406) return P.restAfterBlockMs;
    const grow = (base) => Math.min(P.restMaxMs, base * 2 ** Math.min(inARow, 8) * jitter);
    if (e.status === 429) {
      // Ask the server itself when a slot frees up (this costs it nothing).
      let told = null;
      try {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), P.statusTimeoutMs);
        const res = await this.fetchImpl(url.replace(/\/interpreter$/, '/status'), { signal: ac.signal, referrerPolicy: 'strict-origin-when-cross-origin' });
        clearTimeout(t);
        if (res.ok) told = parseStatus(await res.text());
      } catch { told = null; }
      return Math.max(grow(P.restAfter429Ms), (told ?? 0) + 3000);
    }
    return grow(P.restAfterFailMs);
  }
}
