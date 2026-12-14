// ---------------------------------------------------------------------------
// Which summits get a name in the view: true peaks, and one name per crowd
// of small tops.
//
// Peaks stand on the line you see. A summit is named when it is on the
// skyline, or on the top edge of a ridge in front of it — where ground well
// behind it disappears over it, the edge the ridge lines are drawn from —
// within LINE_M (30 m) at its distance. A name in the middle of a mountain
// face is visible, but it tops nothing you see, so it is left out (the big
// map still letters it among the summits around, more quietly).
//
// Small tops and hills are named area by area. Where CROWD_MIN (6) or more
// stand close together — within CROWD_R of the highest, none more than
// CROWD_DH below it — the crowd gets one name: its highest top you can see.
// A coast of low islands, each with its knolls and rises, then reads as a
// few names instead of a scatter. "Every small top" in Settings names them
// all.
// ---------------------------------------------------------------------------

import { apparentAngle, horizonAngleAt } from './horizon.js';
import { DEG, RAD, wrap360 } from './geo.js';

export const LINE_M = 30;
/** Ground behind an edge must be this much further away (the horizon march's own measure of a ridge). */
const EDGE_RATIO = 1.3;
/** An edge is the summit's own when it lies within this factor of the summit's distance. */
const OWN_RATIO = 1.3;

export const CROWD_MIN = 6;
export const CROWD_R = 2000;
export const CROWD_DH = 40;

/**
 * Does the summit `p` ({ az, dist, angle, eleDem? }) stand on the line you
 * see from the horizon `h`: the skyline, or the top edge of a ridge in front
 * of it, within `tolM` metres at its distance? Against the ridges it is
 * measured by the terrain model's height (`eleDem`) when it has one, as the
 * ridges are: a mapped height tens of metres above the model's smoothed top
 * would otherwise float the summit off its own edge.
 */
export function onTheLine(h, p, tolM = LINE_M) {
  const tol = Math.max(0.12, Math.atan2(tolM, Math.max(1, p.dist)) * RAD);
  if (p.angle >= horizonAngleAt(h, p.az) - tol) return true;
  const q = Number.isFinite(p.eleDem) ? { ...p, angle: apparentAngle(p.eleDem, h.obsElev, p.dist) } : p;
  const a = wrap360(p.az) / h.azStep;
  const i0 = Math.floor(a) % h.n;
  return edgeAt(h, i0, q, tol) || edgeAt(h, (i0 + 1) % h.n, q, tol);
}

/**
 * Walk ray `i` of the horizon as its march did and look for a top edge —
 * the last ground seen before nearer ground hides what follows — near the
 * summit's distance, with the next ground seen at least EDGE_RATIO further
 * off, and the summit within `tol` degrees of it.
 */
function edgeAt(h, i, p, tol) {
  const lo = p.dist / OWN_RATIO, hi = p.dist * OWN_RATIO;
  const limit = hi * EDGE_RATIO;
  const fits = (c, behind) => c.d >= lo && c.d <= hi && behind >= c.d * EDGE_RATIO &&
    p.angle >= c.ang - tol && p.angle <= c.ang + 1.5 * tol;
  let max = -91, seen = false, lastAng = -91, lastD = 0, edge = null;
  for (let j = 0; j < h.nd; j++) {
    const d = h.rayD[j];
    // Past this, an edge still waiting has its ground far enough behind;
    // and any edge found later is not the summit's own.
    if (d > limit) return !!edge && fits(edge, d);
    const ang = apparentAngle(h.rayH[i * h.nd + j], h.obsElev, d);
    if (ang > max) {
      if (edge) { if (fits(edge, d)) return true; edge = null; }
      max = ang;
      seen = true;
      lastAng = ang;
      lastD = d;
    } else if (seen) {
      edge = { ang: lastAng, d: lastD };
      seen = false;
    }
  }
  return !!edge && fits(edge, Infinity);
}

/**
 * The crowds of small tops among `summits` (all those in range, seen or
 * not: { id, kind, lat, lon, eleGeom }). Taking the highest first, a top
 * heads a crowd when at least `min` − 1 small tops and hills (kind 'hill')
 * not yet in one stand within `radius` of it, none more than `dh` lower.
 * Returns a Map from each member's id to its head.
 */
export function crowdsOf(summits, { min = CROWD_MIN, radius = CROWD_R, dh = CROWD_DH } = {}) {
  const list = (summits ?? []).filter(s => Number.isFinite(s.eleGeom) && Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const member = new Map();
  if (list.length < min) return member;
  // Flat metres around the first: within a view's reach that is close enough.
  const kx = 111320 * Math.cos(list[0].lat * DEG), ky = 110540;
  const at = new Map(list.map(s => [s, [s.lon * kx, s.lat * ky]]));
  const cellOf = ([x, y]) => [Math.floor(x / radius), Math.floor(y / radius)];
  const grid = new Map();
  for (const s of list) {
    if (s.kind !== 'hill') continue;
    const k = cellOf(at.get(s)).join(',');
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(s);
  }
  for (const s of [...list].sort((a, b) => b.eleGeom - a.eleGeom)) {
    if (member.has(s.id)) continue;
    const [sx, sy] = at.get(s);
    const [cx, cy] = cellOf([sx, sy]);
    const near = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (q === s || member.has(q.id) || q.eleGeom > s.eleGeom || q.eleGeom < s.eleGeom - dh) continue;
          const [qx, qy] = at.get(q);
          if (Math.hypot(qx - sx, qy - sy) <= radius) near.push(q);
        }
      }
    }
    if (near.length + 1 < min) continue;
    for (const q of near) member.set(q.id, s);
  }
  return member;
}

/**
 * Of the summits to be named (`shown`), one per crowd (`member`, from
 * crowdsOf): its head when the head is among them, else its highest member
 * that is. Summits in no crowd all stay. Returns { kept, dropped }.
 */
export function thinCrowds(shown, member) {
  if (!member?.size) return { kept: shown, dropped: [] };
  const heads = new Set([...member.values()].map(s => s.id));
  const best = new Map();
  const crowdOf = (p) => member.get(p.id)?.id ?? (heads.has(p.id) ? p.id : null);
  for (const p of shown) {
    const c = crowdOf(p);
    if (c == null) continue;
    const b = best.get(c);
    if (!b || (p.id === c) || (b.id !== c && (p.eleGeom ?? 0) > (b.eleGeom ?? 0))) best.set(c, p);
  }
  const kept = [], dropped = [];
  for (const p of shown) {
    const c = crowdOf(p);
    (c == null || best.get(c) === p ? kept : dropped).push(p);
  }
  return { kept, dropped };
}
