// ---------------------------------------------------------------------------
// What a card can do: turn the view to its subject, fetch the extras (the
// line of sight, the light, Wikipedia), stand there, copy, share.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { RAD, clamp, haversine, wrap360 } from '../geo.js';
import { VirtualOrientation } from '../sensors.js';
import { startOfLocalDay, sunlitIntervals, terrainSunEvents } from '../sun.js';
import { sampleProfile } from '../profile.js';
import { clockMinutes, fmtHeight, lightAt, lightSummary, shareLink, shareText, sightCaption, trafficLinks } from '../details.js';
import { $, app, canvas, pois, renderer, store, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';
import { startSession, stopSession } from './session.js';
import { recomputeView } from './viewpoint.js';
import { openPoiDraft, openPoiForEdit } from './points.js';
import { sameDay, sunMoment } from './sunbar.js';
import { pointAt, select } from './cards.js';
import { closeDevMap, devMapOpen, showOnMap } from './bigmap.js';
import { toggleWholePath } from './wholepath.js';

ui.onDetailClosed = () => {
  const s = app.detail;
  app.detail = null;
  app.detailAbort?.abort();
  app.detailAbort = null;
  select(null);
  app.aimed = null;              // what the crosshair rests on lights up again on the next frame
  // In 3D, settle the view back so the subject sits under the crosshair —
  // lit up again (and named beside it, if the tag is on).
  if (s && app.mode === 'virtual' && app.tracker instanceof VirtualOrientation &&
      Math.abs(((app.tracker.heading - s.az + 540) % 360) - 180) < 3) {
    swingTo(s.az, clamp(s.angle, -55, 75), 380);
  }
};

/**
 * In the 3D view, turn to the subject and tilt so it sits in the strip of
 * view left above the card — the card should explain the place, not hide it.
 */
export function keepInSight(s) {
  requestAnimationFrame(() => {
    if (app.detail?.key !== s.key) return;
    const h = canvas.clientHeight;
    const top = 84;                                       // below the readout
    const free = Math.max(top + 40, ui.detailTop());
    const y = clamp((top + free) / 2, 70, h / 2);
    const pitch = s.angle - Math.atan((h / 2 - y) / focalPx()) * RAD;
    swingTo(s.az, clamp(pitch, -55, 75), 460);
  });
}

function swingTo(heading, pitch, ms) {
  const t = app.tracker;
  if (!(t instanceof VirtualOrientation)) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ms = 0;
  const h0 = t.heading, p0 = t.pitch;
  const dh = ((heading - h0 + 540) % 360) - 180;
  const t0 = performance.now();
  cancelAnimationFrame(app.swingRaf);
  const step = (now) => {
    const k = ms > 0 ? Math.min(1, (now - t0) / ms) : 1;
    const e = 1 - Math.pow(1 - k, 3);
    t.heading = wrap360(h0 + dh * e);
    t.pitch = p0 + (pitch - p0) * e;
    invalidate();
    if (k < 1) app.swingRaf = requestAnimationFrame(step);
  };
  app.swingRaf = requestAnimationFrame(step);
}

/** The parts of a card that take a moment: the cross-section and the light. */
export async function loadDetailExtras(s) {
  app.detailAbort?.abort();
  const ac = new AbortController();
  app.detailAbort = ac;
  const horizon = app.horizon, pos = app.pos;
  const live = () => !ac.signal.aborted && app.detail?.key === s.key && app.horizon === horizon;

  try {
    // A summit named on the top in front of it: the line to the summit itself.
    const prof = await sampleProfile(store, horizon,
      { dist: s.dist, az: s.sightAz ?? s.az, elev: s.sightElev, visible: s.sightClear ?? s.visible }, { signal: ac.signal });
    if (!live()) return;
    const caption = sightCaption(prof, s);
    ui.setDetailProfile(prof, {
      kind: s.kind === 'place' && s.onWater ? 'water' : s.kind,
      maxDist: settings.maxDist,
      caption,
      // A town is seen by its roofs, so the line of sight ends above the
      // ground: a height there would not be the town's.
      targetLabel: s.ele != null && s.kind !== 'place' ? fmtHeight(s.ele) : null,
      aria: `Cross-section of the ground from you to ${s.title}: ${caption}.`,
    });
  } catch (e) {
    if (e?.name === 'AbortError' || !live()) return;
    ui.setDetailProfile(null, { caption: 'Could not trace the line of sight' });
  }

  try {
    const when = sunMoment();
    const day = startOfLocalDay(when).getTime();
    const key = `${s.kind}:${s.lat.toFixed(4)},${s.lon.toFixed(4)}|${day}`;
    let there = app.lightCache.get(key);
    if (!there) {
      there = await lightAt(store, { lat: s.lat, lon: s.lon, elev: s.sightElev }, when, { signal: ac.signal });
      app.lightCache.set(key, there);
      if (app.lightCache.size > 24) app.lightCache.delete(app.lightCache.keys().next().value);
    }
    if (!live()) return;
    const here = {
      horizon,
      events: (app.sun && sameDay(app.sun.day, when)) ? app.sun.events : terrainSunEvents(when, pos.lat, pos.lon, horizon),
      intervals: sunlitIntervals(when, pos.lat, pos.lon, horizon),
    };
    const sum = lightSummary(s, there, here, when, s);
    ui.setDetailLight({
      title: sum.title,
      lines: sum.lines,
      nowMin: clockMinutes(when),
      rows: [
        { label: s.kind === 'peak' ? 'Summit' : 'There', intervals: there.intervals },
        { label: 'You', intervals: here.intervals, you: true },
      ],
    });
  } catch (e) {
    if (e?.name === 'AbortError' || !live()) return;
    ui.setDetailLight({ error: 'Could not work out the light there — the terrain did not load.' });
  }
}

ui.onDetailAction = (id) => {
  const s = app.detail;
  if (!s) return;
  if (id === 'mark') {
    ui.closeDetail();
    openPoiDraft({ lat: s.lat, lon: s.lon, elev: s.ele ?? s.sightElev, dist: s.dist, az: s.az },
      {
        title: (s.kind === 'peak' && s.named) || s.kind === 'place' ? s.title : '',
        kind: s.kind === 'peak' ? 'summit' : s.kind === 'place' && s.onWater ? 'water' : 'note',
      });
  } else if (id === 'edit' || id === 'editMine') {
    const raw = id === 'edit' ? pois.get(s.id) : pointAt(s);
    if (!raw) return;
    const shown = renderer.pois.find(p => p.id === raw.id);
    ui.closeDetail();
    openPoiForEdit(shown ?? { ...raw, dist: haversine(app.pos.lat, app.pos.lon, raw.lat, raw.lon) });
  } else if (id === 'go') {
    if (devMapOpen()) closeDevMap();               // from a card opened on the big map
    standAt(s);
  } else if (id === 'share') {
    shareSubject(s);
  } else if (id === 'onmap') {
    showOnMap(s);
  } else if (id === 'path') {
    toggleWholePath(s);
  } else if (id === 'tracker') {
    const link = trafficLinks(s)[0];
    if (link) window.open(link.href, '_blank', 'noopener');
  } else if (id === 'copy') {
    copyText(`${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`, 'Coordinates copied');
  }
};

/**
 * See it from the other end. In 3D this walks you there (with a way back);
 * from the camera view it opens the 3D view standing on the spot, since the
 * camera can only ever show where you physically are.
 */
async function standAt(s) {
  ui.closeDetail();
  if (app.mode === 'ar') {
    app.pendingLook = s.az;
    stopSession();
    $('inLat').value = s.lat.toFixed(5);
    $('inLon').value = s.lon.toFixed(5);
    ui.setLocStatus(`on ${s.title}`, true);
    startSession('virtual');
    return;
  }
  const back = { lat: app.pos.lat, lon: app.pos.lon, eye: settings.eyeOffset };
  // A summit's mapped height can stand above the smoothed terrain model;
  // stand on the summit itself rather than in the model's rounded top.
  let lift = 0;
  if (s.kind === 'peak') {
    try { lift = Math.max(0, s.sightElev - await store.sample(s.lat, s.lon, 0)); } catch { /* stay at 0 */ }
  }
  settings.eyeOffset = 0;
  ui.syncEye();
  saveSettings();
  await recomputeView({ lat: s.lat, lon: s.lon, eye: lift, why: 'walk' });
  if (Math.abs(app.pos.lat - s.lat) > 1e-9 || Math.abs(app.pos.lon - s.lon) > 1e-9) return;
  ui.toast(s.kind === 'peak' ? `You’re standing on ${s.title}.` : `You’re standing at ${s.title}.`, {
    actionLabel: 'Go back',
    ttl: 9000,
    action: () => {
      settings.eyeOffset = back.eye;
      ui.syncEye();
      saveSettings();
      recomputeView({ lat: back.lat, lon: back.lon, why: 'walk' });
    },
  });
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    ui.toast(done, { ttl: 2200 });
  } catch {
    ui.toast('This browser would not copy — select the text instead.', { error: true, ttl: 3500 });
  }
}

/** Share what you are looking at: a sentence, and a link that opens this view. */
async function shareSubject(s) {
  const base = `${window.location.origin}${window.location.pathname}`;
  const url = shareLink(base, app.pos, s);
  const text = shareText(s);
  if (navigator.share) {
    try { await navigator.share({ title: s.title, text, url }); return; }
    catch (e) { if (e?.name === 'AbortError') return; }
  }
  copyText(`${text}\n${url}`, 'Copied — paste it anywhere');
}
