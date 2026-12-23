// ---------------------------------------------------------------------------
// What the camera sees, from the sky model's latest answer: along the
// picture, where the sky meets the land below it, how sure the model is
// there, and whether that is a mountain — standing clearly over the sea's
// horizon — or low land: the sea's edge, a far shore, the forest on it.
//
// Show what Align sees draws it as a line that stays on the land as the
// phone moves (green on mountains, amber dashes on low land, pink dots over
// any terrain within reach — a cloud's edge — and nothing where the model is
// unsure) with a line of text that sums it up; and Align by itself looks
// wide — the puzzle that matches the camera's skyline to the terrain's —
// only while the model sees mountains: forest tops and cloud edges alone are
// not for matching to ridges.
// ---------------------------------------------------------------------------

import { RAD, clamp } from '../geo.js';

// sure: the model's certainty, at least, for a column to count (the lesser of
// the sky's chance just above and the chance of no sky just below, less the
// chance that the edge itself is something near); riseDeg: how far over the
// sea's horizon a skyline stands to be a mountain; overDeg: how far over the
// highest terrain within reach it may stand (the phone's own sense of level is
// out by a degree or so) — higher is a cloud's edge or something near, which
// under heavy overcast the model can take for land; minShare: the share of the
// picture's columns on mountains for "sees mountains".
export const SEES = { sure: 0.6, riseDeg: 0.6, overDeg: 1.5, minShare: 0.08 };

/**
 * Read an answer of the sky model (skymask.js: { at, w, h, sky, land, near,
 * basis, focal, vw, vh, pitchCorr }): for each of its columns, the first
 * place down from the top where two rows or more of sky give way to land,
 * set between the rows where the chance of sky crosses ½. `pitchCorr` is
 * the tilt Align had put on the view then (its own guess, which can be out):
 * the horizon is found from the phone's own sense of level. `eyeM`: the
 * eye's height over the sea, for the horizon's dip; `top(az)`: the highest
 * the terrain stands within reach of that bearing (degrees; within the
 * compass's doubt when Align has not locked, a little either way when it
 * has) — over it by more than overDeg is no land.
 *
 * Returns { at, dirs (per column: { az, el, sure, kind: 'mountain' | 'low' |
 * 'high' | 'near' | 'unsure' } or null where no sky meets anything), mountains,
 * low, high, near (sky giving way to something in front: a window's bar, a
 * lamp, a tree close by), unsure, none (shares of the columns), sure (the
 * mean certainty on mountains), sees }.
 */
export function readSees(m, { eyeM = 2, top = null } = {}) {
  const { w, h, sky, land, near, basis, focal, vw, vh } = m;
  const corr = m.pitchCorr ?? 0;
  const horizon = -0.0293 * Math.sqrt(Math.max(0, eyeM));      // the sea's horizon dips with the eye's height
  const { f, r, u } = basis;
  const dirs = new Array(w).fill(null);
  let nM = 0, nL = 0, nH = 0, nN = 0, nU = 0, sumSure = 0;
  for (let x = 0; x < w; x++) {
    let run = 0, ty = -1, isNear = false;
    for (let y = 0; y < h; y++) {
      const i = y * w + x, s = sky[i];
      if (s >= 0.5) { run++; continue; }
      if (run >= 2) { ty = y; isNear = near[i] > land[i]; break; }
      run = 0;
    }
    if (ty < 1) continue;
    const at = (yy) => Math.min(h - 1, Math.max(0, yy)) * w + x;
    const a = sky[at(ty - 1)], b = sky[at(ty)];
    const yy = ty - 0.5 + clamp((a - 0.5) / Math.max(1e-6, a - b), 0, 1);
    // sky just above, none just below (land, or something in front of it lower down), and the edge itself not near
    const up = (sky[at(ty - 1)] + sky[at(ty - 2)]) / 2, dn = 1 - (sky[at(ty)] + sky[at(ty + 1)]) / 2;
    const sure = Math.max(0, Math.min(up, dn) * (1 - near[at(ty)]));
    // its direction: the answer's column and row → the view → the world, the way the phone pointed then
    const X = ((x + 0.5) / w) * vw - vw / 2, Y = vh / 2 - (yy / h) * vh;      // yy counts from the top edge (rows' middles at +½)
    const dx = f.x * focal + r.x * X + u.x * Y, dy = f.y * focal + r.y * X + u.y * Y, dz = f.z * focal + r.z * X + u.z * Y;
    const az = ((Math.atan2(dx, dy) * RAD) + 360) % 360, el = Math.asin(dz / Math.hypot(dx, dy, dz)) * RAD;
    const raw = el - corr, hi = top ? top(az) : Infinity;
    const kind = isNear ? 'near' : sure < SEES.sure ? 'unsure' : raw > hi + SEES.overDeg ? 'high' : raw >= horizon + SEES.riseDeg ? 'mountain' : 'low';
    if (kind === 'mountain') { nM++; sumSure += sure; } else if (kind === 'low') nL++; else if (kind === 'high') nH++; else if (kind === 'near') nN++; else nU++;
    dirs[x] = { az, el, sure, kind };
  }
  return {
    at: m.at, dirs,
    mountains: nM / w, low: nL / w, high: nH / w, near: nN / w, unsure: nU / w, none: (w - nM - nL - nH - nN - nU) / w,
    sure: nM ? sumSure / nM : 0, sees: nM / w >= SEES.minShare,
  };
}

let latest = null;

/** Keep what the latest answer shows (called for each answer). */
export function noteSees(m, opts) { latest = readSees(m, opts); return latest; }

/** What the camera sees, if the model said so lately (within maxAgeMs); else null. */
export const seesNow = (maxAgeMs = 2500, now = performance.now()) => (latest && now - latest.at <= maxAgeMs ? latest : null);

/** Forget it (the model off). */
export function clearSees() { latest = null; }

/**
 * The line of text under Show what Align sees: what the model sees, and what
 * Align made of it lately (`align`: { state, last, waiting }).
 */
export function seesText(s, align = {}) {
  const pc = (v) => `${Math.round(v * 100)}%`;
  const rest = (x) => [['low land', x.low], ['over any terrain (clouds?)', x.high], ['something near', x.near ?? 0], ['unsure', x.unsure]]
    .filter(([, v]) => v >= 0.05).map(([k, v]) => `; ${k} ${pc(v)}`).join('');
  const sees = align.model === false ? 'Sky model off (Settings → Experimental)'
    : !s ? 'Sky model: no answer yet'
    : s.sees ? `Mountains seen: ${pc(s.mountains)} of the view, sure ${s.sure.toFixed(2)}`
    : s.mountains > 0 ? `Too little mountain seen to match (${pc(s.mountains)}${rest(s)})`
    : s.low + s.high + s.unsure > 0 ? `No mountains seen (${rest(s).slice(2)})`
    : 'No skyline seen';
  const l = align.last;
  const how = align.state === 'off' ? 'Align by itself: off'
    : align.waiting === 'no-mountains' ? 'Align: waiting for mountains'
    : align.state === 'paused' ? 'Align: waiting after your drag'
    : align.state === 'locked' ? `Align: aligned${Number.isFinite(l?.rmsDeg) && l?.yawOk ? `, fits to ${l.rmsDeg.toFixed(2)}°` : ''}`
    : !l ? 'Align: looking'
    : l.reason === 'ambiguous' ? `Align: two places fit alike (${(l.verified?.distinct ?? l.puzzle?.distinct ?? 1).toFixed(2)})`
    : l.reason === 'weak' ? `Align: no good match (${(l.puzzle?.score ?? 0).toFixed(2)})`
    : l.reason === 'covered' ? 'Align: too little skyline'
    : l.yawOk ? `Align: a match, checking (${(l.rmsDeg ?? 0).toFixed(2)}°)`
    : `Align: looking (${l.reason ?? 'no fit'})`;
  return `${sees}\n${how}`;
}
