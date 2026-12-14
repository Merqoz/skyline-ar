// ---------------------------------------------------------------------------
// The whole path of one aircraft or ship, asked for from its card: a ship's
// last 24 hours, an aircraft's whole flight. While it is shown it is the
// line behind that one — in the view and on the big map, where the times
// along it are marked — until it is hidden again, another one's is asked
// for, or the view closes.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { fmtKm, pathLength, sinceWords } from '../details.js';
import { WHOLE_HOURS } from '../traffic.js';
import { app, traffic, ui } from './state.js';
import { invalidate } from './loop.js';
import { showPathOnMap } from './bigmap.js';

/** The line behind a target this frame: its whole path when shown, else its trail (if trails are on). */
export function lineBehind(id) {
  const w = app.wholePath;
  if (w?.id === id) return wholeLine(w);
  return settings.showTrails ? traffic.trailOf(id) : null;
}

/** The whole path, joined to what has been heard live since it was asked for. */
function wholeLine(w) {
  const live = traffic.trailOf(w.id) ?? [];
  const lastLive = live[live.length - 1]?.at ?? 0;
  if (w.line && w.lineAt === lastLive) return w.line;
  const end = w.points[w.points.length - 1]?.at ?? -Infinity;
  const line = w.points.concat(live.filter(p => p.at > end && !p.past));
  line.from = w.source;
  line.whole = true;
  w.line = line;
  w.lineAt = lastLive;
  return line;
}


/**
 * What the card's path row says for `s`: { label, text, busy, shown, error }.
 * Null for anything but an aircraft or ship.
 */
export function wholePathView(s) {
  if (!s?.traffic) return null;
  const air = s.kind === 'aircraft';
  const w = app.wholePath, ask = app.wholePathAsk;
  if (w?.id === s.id) {
    const pts = wholeLine(w);
    return {
      label: 'Hide whole path', shown: true,
      text: `Since ${sinceWords(pts[0].at)}, ${fmtKm(pathLength(pts))}. The big map marks the time along it.`,
    };
  }
  if (ask?.id === s.id && ask.busy) return { label: 'Whole path', busy: true, text: 'Asking where it has been…' };
  if (ask?.id === s.id && ask.error) return { label: 'Whole path', error: true, text: ask.error };
  return {
    label: 'Whole path',
    text: air ? 'Its whole flight, from take-off, in the view and on the big map.'
      : `Where it has been the last ${WHOLE_HOURS} hours, in the view and on the big map.`,
  };
}

/** The card's button: ask for the whole path and show it — or hide it again. */
export async function toggleWholePath(s) {
  if (!s?.traffic) return;
  if (app.wholePath?.id === s.id) {
    clearWholePath();
    return;
  }
  const kind = s.kind === 'aircraft' ? 'aircraft' : 'vessels';
  const it = traffic.data[kind].find(x => x.id === s.id);
  if (!it) {
    app.wholePathAsk = { id: s.id, error: 'It has dropped out of the live feed.' };
    refreshCard();
    return;
  }
  const ask = { id: s.id, busy: true };
  app.wholePathAsk = ask;
  refreshCard();
  try {
    const { points, source } = await traffic.wholePath(it);
    if (app.wholePathAsk !== ask) return;                 // asked again, or the view closed
    if (points.length < 2) throw new Error('No path to show: the trackers have heard nothing more of it.');
    app.wholePath = { id: s.id, kind: s.kind, points, source, at: Date.now() };
    app.wholePathAsk = null;
    invalidate();
    showPathOnMap(s, points);
  } catch (e) {
    if (app.wholePathAsk !== ask) return;
    app.wholePathAsk = { id: s.id, error: e?.message ?? String(e) };
  }
  refreshCard();
}

export function clearWholePath() {
  app.wholePath = null;
  app.wholePathAsk = null;
  invalidate();
  refreshCard();
}

/** The open card, if it is about traffic, says where its path stands. */
function refreshCard() {
  const s = app.detail;
  if (!s?.traffic || !ui.detailOpen) return;
  ui.setDetailPath(wholePathView(s));
}
