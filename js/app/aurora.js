// ---------------------------------------------------------------------------
// The northern lights in the 3D view (Settings → On screen → Northern
// lights): NOAA's 30-minute aurora forecast (aurora.js), fetched while the
// 3D view is open, the switch is on and it is dark at the time shown — every
// 10 minutes, NOAA makes a new one every five — and turned into the sky for
// where you stand and the time the timeline shows. Not in the camera view.
//
// Through your traffic relay when one is set (a few kilobytes: the stretch
// of the forecast round you, relay/worker.js /aurora), else straight from
// NOAA (about 0.9 MB for the whole Earth).
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { auroraSky, darkFor, forecastFade, parseOvation, shiftFor } from '../aurora.js';
import { sampleHorizon } from '../horizon.js';
import { cardinal } from '../geo.js';
import { relayBase } from '../traffic.js';
import { $, app, renderer } from './state.js';
import { invalidate } from './loop.js';

export const NOAA_OVATION = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const REFRESH_MS = 10 * 60000;
const RETRY_MS = [60000, 3 * 60000, 10 * 60000];
const FETCH_TIMEOUT_MS = 20000;

const A = {
  data: null,        // { observed, forecast, grid, version, from: 'relay' | 'noaa' }
  fetching: false,
  nextAt: 0,         // when to ask again
  fails: 0,
  error: null,       // why the last ask failed
  key: '',           // what the sky was last worked out for
  timer: 0,
  shown: 0,          // the version of the sky handed to the renderer
};

const active = () => !!settings.showAurora && app.running && app.mode === 'virtual' && !!app.pos;

/**
 * Keep the northern lights up to date: ask for a forecast when one is due, work
 * the sky out again when the place, the time shown or the forecast changed.
 * Called with the sun layer (each change of time or place) and by its own timer.
 */
export function updateAurora({ force = false } = {}) {
  clearTimeout(A.timer);
  if (!active()) {
    if (renderer.aurora) { renderer.setAurora(null); invalidate(); }
    A.key = '';
    showStatus();
    return;
  }
  const now = Date.now();
  // in daylight there is nothing to see: no need to fetch (renderer.skySun: the sun at the time shown)
  const dark = renderer.skySun ? darkFor(renderer.skySun.elevation) > 0 : true;
  if (!A.fetching && (force || (dark && now >= A.nextAt))) fetchForecast();
  if (A.data) workOutSky();
  A.timer = setTimeout(() => updateAurora(), Math.max(15000, A.nextAt - now));
  showStatus();
}

async function fetchForecast() {
  A.fetching = true;
  const pos = app.pos;
  try {
    let json = null, from = null;
    const relay = relayBase(settings.trafficRelay);
    if (relay && pos) {
      try {
        const res = await fetch(`${relay}/aurora?lat=${pos.lat.toFixed(2)}&lon=${pos.lon.toFixed(2)}`, { signal: timeout(FETCH_TIMEOUT_MS) });
        if (res.ok) { json = await res.json(); from = 'relay'; }
      } catch { /* an older relay, or none answering: NOAA itself */ }
    }
    if (!json) {
      const res = await fetch(NOAA_OVATION, { signal: timeout(FETCH_TIMEOUT_MS), cache: 'no-cache' });
      if (!res.ok) throw new Error(`NOAA answered HTTP ${res.status}`);
      json = await res.json();
      from = 'noaa';
    }
    const f = parseOvation(json);
    A.data = { ...f, version: (A.data?.version ?? 0) + 1, from };
    A.fails = 0;
    A.error = null;
    A.nextAt = Date.now() + REFRESH_MS;
  } catch (e) {
    A.fails++;
    A.error = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'NOAA took too long to answer'
      : e instanceof TypeError ? 'NOAA could not be reached' : (e?.message ?? String(e));
    A.nextAt = Date.now() + RETRY_MS[Math.min(A.fails - 1, RETRY_MS.length - 1)];
    console.warn('[SkylineAR] northern lights:', A.error);
  } finally {
    A.fetching = false;
    updateAurora();
  }
}

/** The sky for the place and time shown, from the forecast held — only when something it depends on changed. */
function workOutSky() {
  const d = A.data, when = app.sunTime ?? new Date(), { lat, lon } = app.pos;
  const fade = forecastFade(d.forecast, when);
  // turned with the Earth for the time shown, to the nearest 2 minutes (half a degree)
  const shift = Math.round(shiftFor(d.forecast, when) * 2) / 2;
  const H = app.horizon;
  // (within 5 km the sky is the same: walking about in the 3D view does not work it out again at every step)
  const key = `${d.version}|${Math.round(lat * 20)}|${Math.round(lon * 20)}|${shift}|${fade > 0}|${H ? 1 : 0}`;
  if (key !== A.key) {
    A.key = key;
    if (fade <= 0) {
      renderer.setAurora(null);
    } else {
      const sky = auroraSky(d.grid, lat, lon, { shiftDeg: shift, horizonAt: H ? (az) => sampleHorizon(H, az).angle : null });
      renderer.setAurora({ ...sky, version: ++A.shown, forecast: d.forecast, from: d.from, fade, south: lat < 0 });
    }
    invalidate();
  } else if (renderer.aurora && renderer.aurora.fade !== fade) {
    renderer.aurora.fade = fade;
    invalidate();
  }
}

/** What Settings says under the switch: the forecast's time and what it shows here, or why there is none. */
function showStatus() {
  const el = $('auroraStatus');
  if (!el) return;
  const name = (app.pos?.lat ?? 1) < 0 ? 'Southern lights' : 'Northern lights';
  let text;
  if (!settings.showAurora) text = 'Off.';
  else if (!app.running || app.mode !== 'virtual') text = 'Shown in the 3D view.';
  else if (!A.data) {
    const sun = renderer.skySun;
    text = A.error ? `No forecast yet: ${A.error}. Trying again shortly.`
      : sun && darkFor(sun.elevation) <= 0 ? 'Too light to see them at the time shown; the forecast is fetched once it is dark.'
      : 'Asking NOAA for the forecast…';
  }
  else {
    const a = renderer.aurora, s = a?.summary, t = A.data.forecast.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sun = renderer.skySun;
    const dark = sun ? darkFor(sun.elevation) : 1;
    text = `NOAA’s forecast for ${t}${A.data.from === 'relay' ? ' (through your relay)' : ''}: `;
    if (!a) text += 'too far from the time shown — nothing drawn.';
    else if (!s.shown) text += `nothing to see from here (at most ${s.maxP} % within reach).`;
    else {
      const p = s.peak;
      text += Math.round(s.overhead) >= 0.6 * s.maxP && s.overhead >= 10
        ? `${name.toLowerCase()} overhead, ${Math.round(s.overhead)} %.`
        : `${name.toLowerCase()} ${p.p} % to the ${dirWords(p.az)}, about ${Math.round(p.el)}° up (${p.dKm} km off).`;
      if (dark < 0.15) text += ' Too light to see them now.';
    }
    if (A.error) text += ` (The last update failed: ${A.error}.)`;
  }
  el.textContent = text;
}

const DIR_WORDS = { N: 'north', NNE: 'north-north-east', NE: 'north-east', ENE: 'east-north-east', E: 'east', ESE: 'east-south-east',
  SE: 'south-east', SSE: 'south-south-east', S: 'south', SSW: 'south-south-west', SW: 'south-west', WSW: 'west-south-west',
  W: 'west', WNW: 'west-north-west', NW: 'north-west', NNW: 'north-north-west' };
/** "north-west" for 315°. */
export const dirWords = (az) => DIR_WORDS[cardinal(az)] ?? cardinal(az);

function timeout(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

/** (for the tests) the state of the forecast held */
export const auroraHooks = { get state() { return { ...A, data: A.data ? { forecast: A.data.forecast, from: A.data.from, version: A.data.version } : null }; } };
