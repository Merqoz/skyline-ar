// ---------------------------------------------------------------------------
// The sun: where it is at the chosen time, its path and when it reaches you
// over the terrain, the time slider and its clock.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { DAY_STYLES, dayStyleOf } from '../daybar.js';
import { startOfLocalDay, sunPath, sunPosition, sunlitIntervals, terrainSunEvents } from '../sun.js';
import { moonDay, moonPosition } from '../moon.js';
import { app, renderer, ui } from './state.js';
import { invalidate } from './loop.js';
import { updateAurora } from './aurora.js';

ui.onSunToggled = () => updateSun({ full: true });
ui.onSunNow = () => { app.sunTime = null; updateSun(); };
ui.onTimeScrubbed = (minutes) => {
  const d = startOfLocalDay(sunMoment());
  d.setMinutes(minutes);
  app.sunTime = d;
  updateSun();
};

// The timeline's look: chosen in Settings, or the next with the button on it.
ui.onDayStyle = (id) => setDayStyle(id);
ui.onDayStyleNext = () => {
  const i = DAY_STYLES.findIndex(s => s.id === dayStyleOf(settings.dayStyle));
  setDayStyle(DAY_STYLES[(i + 1) % DAY_STYLES.length].id, { announce: true });
};

/** Change the timeline's look; with `announce`, a toast says which one this is. */
export function setDayStyle(id, { announce = false } = {}) {
  settings.dayStyle = dayStyleOf(id);
  saveSettings();
  ui.setDayStyle(settings.dayStyle);
  if (announce) {
    const i = DAY_STYLES.findIndex(s => s.id === settings.dayStyle), st = DAY_STYLES[i];
    ui.toast(`Timeline ${i + 1} of ${DAY_STYLES.length}: ${st.name} — ${st.blurb}.`, { ttl: 2600 });
  }
}
ui.setDayStyle(dayStyleOf(settings.dayStyle));

// ===========================================================================
// The sun
// ===========================================================================

/** The moment the sun layer is showing: the real clock, or a scrubbed time. */
export function sunMoment() {
  return app.sunTime ?? new Date();
}

/**
 * Recompute the sun layer. The track and the terrain crossings only change
 * when the day or the viewpoint does; the disc moves with the clock, so the
 * two are refreshed on different schedules.
 */
export function updateSun({ full = false } = {}) {
  sunLayer(full);
  // the northern lights follow the same time and place (and need the sky's sun for how dark it is)
  updateAurora();
}

function sunLayer(full) {
  if (!app.pos) {
    renderer.setSun(null);
    renderer.setMoon(null);
    renderer.skySun = null;
    ui.setSunState({ visible: false });
    return;
  }
  const when = sunMoment();
  const { lat, lon } = app.pos;
  // The sky takes its colour from the sun whether or not the sun's track is
  // being drawn — switching the layer off should not turn dusk into noon.
  renderer.skySun = sunPosition(when, lat, lon);
  renderer.skyDate = when;
  if (!settings.showSun) {
    renderer.setSun(null);
    renderer.setMoon(null);
    ui.setSunState({ visible: false });
    invalidate();
    return;
  }

  if (full || !app.sun || !sameDay(app.sun.day, when)) {
    const path = sunPath(when, lat, lon, app.horizon, 10);
    const events = terrainSunEvents(when, lat, lon, app.horizon);
    // the stretches the sun reaches you over the terrain: lit gold on the day bar
    const lit = sunlitIntervals(when, lat, lon, app.horizon);
    app.sun = { day: startOfLocalDay(when), path, events, lit };
    // the moon's day too: its track, and when it clears the skyline and goes behind it
    app.moon = { day: moonDay(when, lat, lon, app.horizon, { stepMin: 10 }) };
  }
  app.sun.position = sunPosition(when, lat, lon);
  app.moon.position = moonPosition(when, lat, lon);
  renderer.setSun(app.sun);
  renderer.setMoon(app.moon);
  const mp = app.moon.position, md = app.moon.day;

  ui.setSunState({
    visible: true,
    minutes: when.getHours() * 60 + when.getMinutes(),
    following: app.sunTime === null,
    events: app.sun.events,
    path: app.sun.path,
    lit: app.sun.lit,
    day: app.sun.day,
    moon: { fraction: mp.fraction, waxing: mp.waxing, highest: md.highest ? { minutes: md.highest.minutes } : null },
  });
  invalidate();
}

export const sameDay = (a, b) => a && b && startOfLocalDay(a).getTime() === startOfLocalDay(b).getTime();

/** Keep the disc honest while the clock runs. */
export function startSunClock() {
  clearInterval(app.sunTimer);
  app.sunTimer = setInterval(() => {
    if (app.running && app.sunTime === null) updateSun();
  }, 30000);
}
