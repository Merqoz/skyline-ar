// ---------------------------------------------------------------------------
// The day at the bottom: a strip of the whole local day, with the time shown
// in the view under its handle. Four looks (DAY_STYLES), chosen in Settings
// or with the button on the bar:
//
//   Sky     the sky's colour hour by hour from the sun's height where you
//           stand — night, the twilights, dawn, day, dusk — with stars, the
//           moon, sunrise, the sun at its highest and sunset at their real
//           times, and a glass track lit gold where the sun clears the
//           terrain and reaches you
//   Ridges  a graph: the skyline in the sun's direction through the day as a
//           dark silhouette, the sun's height as a line over it — gold while
//           it clears the ridges, faint behind them — and the sun itself
//           riding the handle
//   Light   the photographer's light: night, the twilights, the blue and the
//           golden hour and day as named bands, with their times
//   Slim    a thin ribbon of the day's sky, gold where the sun reaches you,
//           and the hours; the bar is lower and lets the view through
//
// On a phone the strip is wider than the bar: it scrolls under a handle
// fixed in the middle, like a dial. On a wide screen the whole day is laid
// across and the handle moves along it. Either way the time snaps to 5 min.
// (app/sunbar.js computes the sun; ui.js hands it here.)
// ---------------------------------------------------------------------------

export const STRIP_H = 74;                  // CSS px: the bar's height
export const HOUR_PX = 26;                  // a phone's strip: 26 px an hour
export const FULL_MIN_W = 520;              // wider than this, the whole day fits

/** The looks, in the order the button goes through them. */
export const DAY_STYLES = [
  { id: 'sky', name: 'Sky', blurb: 'the sky’s colours through the day' },
  { id: 'ridges', name: 'Ridges', blurb: 'the sun’s height against the mountains in its way' },
  { id: 'light', name: 'Light', blurb: 'the blue and the golden hours' },
  { id: 'slim', name: 'Slim', blurb: 'a small bar that leaves the view clear' },
];
/** A known look's id, or Sky's. */
export const dayStyleOf = (id) => (DAY_STYLES.some(s => s.id === id) ? id : 'sky');
/** The bar's height in each look, CSS px (css/style.css agrees). */
export const STRIP_HEIGHT = { sky: STRIP_H, ridges: STRIP_H, light: STRIP_H, slim: 48 };

const ROW = { icon: 33, trackY: 47, trackH: 6, tick: 57, label: 70 };      // Sky; the others' hours too
const LIGHT_ROW = { label: 35, trackY: 46, trackH: 6 };
const SLIM = { trackY: 26, trackH: 5, tick: 34, label: 46 };
/** Ridges: the graph's rows, and the handle's (a hairline the sun rides; css/style.css agrees). */
export const RIDGE = { top: 22, bottom: 58, handleTop: 22, handleH: 38 };

// The sky's colour for a sun this far above (or below) the horizon, in degrees.
const STOPS = [
  [-90, [22, 24, 48]],
  [-18, [27, 28, 58]],
  [-12, [48, 40, 84]],
  [-7, [92, 62, 108]],
  [-3, [150, 92, 104]],
  [0, [190, 118, 86]],
  [3, [198, 140, 92]],
  [7, [160, 150, 146]],
  [14, [122, 158, 192]],
  [30, [112, 158, 206]],
  [90, [104, 154, 210]],
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** [r, g, b] of the sky for a sun at elevation `el` (degrees). */
export function skyColor(el) {
  const e = clamp(Number.isFinite(el) ? el : -90, -90, 90);
  let i = 1;
  while (i < STOPS.length - 1 && STOPS[i][0] < e) i++;
  const [e0, c0] = STOPS[i - 1], [e1, c1] = STOPS[i];
  const t = e1 === e0 ? 0 : clamp((e - e0) / (e1 - e0), 0, 1);
  return c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
}

/** The time a fraction of the day stands for, as the strip labels it. */
export const fmtMinutes = (m) => {
  const t = Math.round(m);
  return `${String(Math.floor(t / 60) % 25).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/** Minutes (0–1435, in 5) under a point `x` px along a day `width` px wide. */
export function minutesAt(x, width) {
  if (!(width > 0)) return 0;
  return clamp(Math.round((x / width) * 1440 / 5) * 5, 0, 1435);
}

/**
 * Where the icons go along the day (minutes), from the sun's path (one
 * sample every few minutes: { minutes, apparent }) and its terrain events.
 * With the real moon (moon.js: { fraction, waxing, highest: { minutes } }),
 * it stands where it is highest over the terrain that day, lit as it is — and
 * not at all on a day it stays behind the terrain; without it, a moon stands
 * in the middle of each night long enough to hold it.
 */
export function dayMarks(path = [], events = null, moon = null) {
  const marks = [];
  if (events?.rise) marks.push({ kind: 'rise', at: clockOf(events.rise), label: fmtMinutes(clockOf(events.rise)) });
  if (events?.set) marks.push({ kind: 'set', at: clockOf(events.set), label: fmtMinutes(clockOf(events.set)) });
  let top = null;
  for (const p of path) if (!top || p.apparent > top.apparent) top = p;
  // the sun at its highest — unless it rises or sets so near then that the icons would meet
  if (top && top.apparent > -2 && !marks.some(m => Math.abs(m.at - top.minutes) < 45)) {
    marks.push({ kind: 'sun', at: top.minutes, dim: !!events?.alwaysDown || top.apparent < 0,
      label: events?.alwaysDown ? 'no sun here today' : events?.alwaysUp ? 'sun all day' : null });
  }
  // nights: stretches with the sun more than 6° down
  let from = null;
  const nights = [];
  for (const p of path) {
    const dark = p.apparent < -6;
    if (dark && from === null) from = p.minutes;
    if (!dark && from !== null) { nights.push([from, p.minutes]); from = null; }
  }
  if (from !== null) nights.push([from, path.at(-1)?.minutes ?? 1440]);
  if (moon) {
    if (moon.highest) {
      const at = moon.highest.minutes, crowded = marks.some(m => Math.abs(m.at - at) < 45);
      marks.push({ kind: 'moon', at, fraction: moon.fraction, waxing: moon.waxing, label: crowded ? null : `${Math.round(moon.fraction * 100)}%` });
    }
  } else for (const [a, b] of nights) if (b - a >= 150) marks.push({ kind: 'moon', at: (a + b) / 2 });
  return marks.sort((a, b) => a.at - b.at);
}

const clockOf = (d) => d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;

// --- the photographer's light ------------------------------------------------

/**
 * The light by the sun's height: night below −18°, the astronomical and the
 * nautical twilight, the blue hour (−6° to −4°), the golden hour (−4° to
 * +6°) and day — photographers' usual bounds. Colours for the Light look;
 * `ink` is the colour of a name written on a light band.
 */
export const LIGHT = {
  night: { color: [18, 20, 44], label: 'Night' },
  astro: { color: [30, 32, 72] },
  nautical: { color: [42, 52, 110] },
  blue: { color: [44, 88, 176], label: 'Blue hour', short: 'Blue', timed: true },
  golden: { color: [216, 150, 66], label: 'Golden hour', short: 'Golden', timed: true, ink: 'rgba(52,32,6,0.92)' },
  day: { color: [122, 168, 212], label: 'Day', ink: 'rgba(16,30,52,0.9)' },
};
const LIGHT_EDGES = [-18, -12, -6, -4, 6];

/** The light for a sun `el` degrees up (or down). */
export function lightKind(el) {
  if (!(el >= -18)) return 'night';
  if (el < -12) return 'astro';
  if (el < -6) return 'nautical';
  if (el < -4) return 'blue';
  if (el < 6) return 'golden';
  return 'day';
}

/**
 * The day as stretches of one light each, in order and without gaps, from
 * the sun's path: [{ kind, from, to }] in minutes, the edges found between
 * samples where the sun crosses each bound.
 */
export function lightPhases(path = []) {
  if (!path.length) return [];
  const out = [];
  let cur = { kind: lightKind(path[0].apparent), from: path[0].minutes };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (lightKind(a.apparent) === lightKind(b.apparent)) continue;
    const rising = b.apparent > a.apparent;
    const crossed = LIGHT_EDGES.filter(e => (a.apparent < e) !== (b.apparent < e)).sort((p, q) => (rising ? p - q : q - p));
    for (const e of crossed) {
      const m = a.minutes + ((e - a.apparent) / (b.apparent - a.apparent)) * (b.minutes - a.minutes);
      out.push({ ...cur, to: m });
      cur = { kind: lightKind(rising ? e : e - 1e-9), from: m };
    }
  }
  out.push({ ...cur, to: path.at(-1).minutes });
  return out.filter(p => p.to - p.from > 1e-6);
}

// --- the sun against the ridges ------------------------------------------------

/** The sun at a time of day (minutes), between the two samples around it. */
export function sunAt(path, minutes) {
  if (!path?.length) return null;
  const step = (path.length > 1 ? path[1].minutes - path[0].minutes : 10) || 10;
  const f = clamp((minutes - path[0].minutes) / step, 0, path.length - 1);
  const i = Math.floor(f), j = Math.min(path.length - 1, i + 1), t = f - i;
  const a = path[i], b = path[j];
  return {
    minutes,
    apparent: a.apparent + (b.apparent - a.apparent) * t,
    terrain: (a.terrain ?? 0) + ((b.terrain ?? 0) - (a.terrain ?? 0)) * t,
  };
}

/**
 * The Ridges look's height scale: from 5° below the horizon to a little
 * over the highest ridge in the sun's way (and the sun's own top, unless it
 * climbs far above them — then its line leaves the top of the strip, which
 * keeps the crossings, the part that matters, large). y(angle) → row.
 */
export function ridgeScale(path = [], { top = RIDGE.top, bottom = RIDGE.bottom } = {}) {
  let maxT = 0, maxS = -90;
  for (const p of path) {
    if ((p.terrain ?? 0) > maxT) maxT = p.terrain;
    if (p.apparent > maxS) maxS = p.apparent;
  }
  const lo = -5;
  const hi = Math.max(10, Math.ceil(maxT + 6), Math.min(Math.ceil(maxS + 2), Math.ceil(maxT + 16)));
  return { lo, hi, top, bottom, y: (a) => bottom - ((a - lo) / (hi - lo)) * (bottom - top) };
}

/**
 * The sun's path cut where it passes behind the ridges and comes out again:
 * [{ up, pts }], `up` while it clears them, each piece starting where the
 * last ended (the crossing, found between samples).
 */
export function clearancePieces(path = []) {
  if (!path.length) return [];
  const d = (p) => p.apparent - (p.terrain ?? 0);
  const pieces = [];
  let cur = { up: d(path[0]) > 0, pts: [path[0]] };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], up = d(b) > 0;
    if (up !== cur.up) {
      const t = d(a) / (d(a) - d(b));
      const q = {
        minutes: a.minutes + t * (b.minutes - a.minutes),
        apparent: a.apparent + t * (b.apparent - a.apparent),
        terrain: (a.terrain ?? 0) + t * ((b.terrain ?? 0) - (a.terrain ?? 0)),
      };
      cur.pts.push(q);
      pieces.push(cur);
      cur = { up, pts: [q] };
    }
    cur.pts.push(b);
  }
  pieces.push(cur);
  return pieces;
}

// --- icons, drawn in white line like the reference ---------------------------

function moon(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, Math.PI * 0.32, Math.PI * 1.68, false);
  ctx.arc(x + r * 0.62, y - r * 0.2, r * 0.82, Math.PI * 1.5, Math.PI * 0.62, true);
  ctx.closePath();
  ctx.stroke();
}
/** The real moon: its outline, and lit as much as it is — on the right while waxing, the left while waning, as seen from the north. */
function moonPhase(ctx, x, y, r, fraction, waxing) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  if (fraction < 0.02) return;
  const rx = Math.max(0.01, r * Math.abs(1 - 2 * fraction)), s = waxing ? 1 : -1;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, 1);
  ctx.beginPath();
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
  if (fraction >= 0.5) ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, (3 * Math.PI) / 2, false);
  else ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, -Math.PI / 2, true);
  ctx.closePath();
  ctx.fillStyle = 'rgba(236,240,250,0.92)';
  ctx.fill();
  ctx.restore();
}
function sun(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r * 0.48, 0, Math.PI * 2);
  ctx.stroke();
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * 0.72, y + Math.sin(a) * r * 0.72);
    ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.stroke();
  }
}
function horizonSun(ctx, x, y, r, rising) {
  const base = y + r * 0.45;
  ctx.beginPath();
  ctx.arc(x, base, r * 0.55, Math.PI, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - r * 1.1, base);
  ctx.lineTo(x + r * 1.1, base);
  ctx.stroke();
  if (rising) {
    for (const a of [-0.25, -0.5, -0.75]) {
      const t = a * Math.PI;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(t) * r * 0.78, base + Math.sin(t) * r * 0.78);
      ctx.lineTo(x + Math.cos(t) * r * 1.02, base + Math.sin(t) * r * 1.02);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.moveTo(x - r * 0.6, base + r * 0.42);
    ctx.lineTo(x + r * 0.6, base + r * 0.42);
    ctx.stroke();
  }
}
function sparkle(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y - s);
  ctx.quadraticCurveTo(x, y, x + s, y);
  ctx.quadraticCurveTo(x, y, x, y + s);
  ctx.quadraticCurveTo(x, y, x - s, y);
  ctx.quadraticCurveTo(x, y, x, y - s);
  ctx.fill();
}
// a steady scatter, the same every time it is drawn
const rnd = (k) => { const v = Math.sin(k * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };

// --- the four looks ---------------------------------------------------------

/** One stroke of a path through points [{x, y}], or nothing for fewer than two. */
function trace(ctx, pts) {
  ctx.beginPath();
  pts.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
}

/** A rounded bar (a plain one where roundRect is missing), as a path. */
function pill(ctx, x, y, w, h) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, h / 2); else ctx.rect(x, y, w, h);
}

/** The sky's colour through the day, left to right. */
function skyGradient(ctx, w, path) {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  if (path.length > 1) {
    for (const p of path) {
      const [r, gg, b] = skyColor(p.apparent);
      g.addColorStop(clamp(p.minutes / 1440, 0, 1), `rgb(${r},${gg},${b})`);
    }
  } else {
    g.addColorStop(0, 'rgb(27,28,58)');
    g.addColorStop(1, 'rgb(27,28,58)');
  }
  return g;
}

/** Darker toward the top and the hours, so what is written there reads. */
function shade(ctx, w, h, top = 0.12, foot = 0.42) {
  const v = ctx.createLinearGradient(0, 0, 0, h);
  v.addColorStop(0, `rgba(0,0,0,${top})`);
  v.addColorStop(0.45, 'rgba(0,0,0,0)');
  v.addColorStop(0.72, 'rgba(0,0,0,0.1)');
  v.addColorStop(1, `rgba(0,0,0,${foot})`);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);
}

/** Stars where the night is deep, between rows y0 and y1 (and above `floor(minutes)` if given). */
function stars(ctx, w, path, y0, y1, floor = null) {
  const step = (path[1]?.minutes ?? 10) || 10;
  const deep = (m) => {
    const p = path[Math.round(m / step)];
    return p ? p.apparent < -11 : path.length === 0;
  };
  for (let k = 0; k < 96; k++) {
    const m = (k + rnd(k)) * 15;
    if (!deep(m)) continue;
    const x = (m / 1440) * w, y = y0 + rnd(k + 0.5) * (y1 - y0);
    if (floor && y > floor(m)) continue;
    const big = rnd(k + 0.25) > 0.84;
    ctx.fillStyle = `rgba(255,255,255,${(0.35 + rnd(k + 0.75) * 0.45).toFixed(2)})`;
    if (big) sparkle(ctx, x, y, 2.6);
    else { ctx.beginPath(); ctx.arc(x, y, 0.55 + rnd(k + 0.1) * 0.6, 0, Math.PI * 2); ctx.fill(); }
  }
}

/** The hours: a tick for each, a label every `every`. */
function hours(ctx, w, every, tickY, labelY, { size = 9, ink = 'rgba(255,255,255,0.78)', major = 5, minor = 3 } = {}) {
  ctx.font = `500 ${size}px "Martian Mono", ui-monospace, Menlo, monospace`;
  ctx.textBaseline = 'alphabetic';
  for (let hr = 0; hr <= 24; hr++) {
    const x = clamp((hr * 60 / 1440) * w, 1, w - 1);
    const big = hr % every === 0;
    ctx.strokeStyle = `rgba(255,255,255,${big ? 0.72 : 0.38})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, tickY - (big ? 1 : 0));
    ctx.lineTo(x, tickY + (big ? major : minor));
    ctx.stroke();
    if (!big) continue;
    ctx.textAlign = hr === 0 ? 'left' : hr === 24 ? 'right' : 'center';
    ctx.fillStyle = ink;
    ctx.fillText(fmtMinutes(hr * 60), hr === 0 ? 3 : hr === 24 ? w - 3 : x, labelY);
  }
  ctx.textAlign = 'center';
}

/** The stretches the sun reaches you, filled along a track at row y, h high. */
function litRuns(ctx, w, lit, tx, tw, y, h) {
  for (const s of lit) {
    const a = clamp((s.fromMin / 1440) * w, tx + 1, tx + tw - 1), b = clamp((s.toMin / 1440) * w, tx + 1, tx + tw - 1);
    if (b - a < 0.5) continue;
    pill(ctx, a, y, b - a, h);
    ctx.fill();
  }
}

/** Sky: the sky's colour hour by hour, stars, the moon, the sun's times, the glass track. */
function drawSky(ctx, w, { path, events, lit, labelEvery, moon: realMoon }) {
  const h = STRIP_H;
  const xAt = (m) => (m / 1440) * w;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = skyGradient(ctx, w, path);
  ctx.fillRect(0, 0, w, h);
  shade(ctx, w, h);
  stars(ctx, w, path, 7, 41);

  // the moon, sunrise, the sun at its highest, sunset
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.font = '600 8.5px "Martian Mono", ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'middle';
  for (const mk of dayMarks(path, events, realMoon)) {
    const x = clamp(xAt(mk.at), 10, w - 10);
    ctx.strokeStyle = `rgba(255,255,255,${mk.dim ? 0.38 : 0.88})`;
    if (mk.kind === 'moon' && mk.fraction != null) moonPhase(ctx, x, ROW.icon - 1, 6, mk.fraction, mk.waxing);
    else if (mk.kind === 'moon') moon(ctx, x, ROW.icon - 1, 6.5);
    else if (mk.kind === 'sun') sun(ctx, x, ROW.icon - 1, 8);
    else horizonSun(ctx, x, ROW.icon - 2, 8, mk.kind === 'rise');
    if (!mk.label) continue;
    // its time beside it: after a sunrise, before a sunset; turned back at the ends
    const before = mk.kind === 'set' ? x - 13 > 40 : x + 13 + 40 > w;
    ctx.textAlign = before ? 'right' : 'left';
    ctx.fillStyle = mk.kind === 'sun' ? 'rgba(255,255,255,0.8)' : mk.kind === 'moon' ? 'rgba(226,232,245,0.9)' : 'rgba(255,226,160,0.95)';
    ctx.fillText(mk.label, before ? x - 13 : x + 13, ROW.icon);
  }
  ctx.textBaseline = 'alphabetic';

  // the glass track, gold where the sun reaches you
  const tx = 3, tw = w - 6, ty = ROW.trackY, th = ROW.trackH;
  pill(ctx, tx, ty, tw, th);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.38)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,212,122,0.78)';
  litRuns(ctx, w, lit, tx, tw, ty + 1, th - 2);
  hours(ctx, w, labelEvery, ROW.tick, ROW.label);
}

/** Ridges, behind everything: the sky through the day, a little darker. */
function ridgeBackdrop(ctx, w, h, path) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = skyGradient(ctx, w, path);
  ctx.fillRect(0, 0, w, h);
  const veil = ctx.createLinearGradient(0, 0, 0, h);
  veil.addColorStop(0, 'rgba(6,8,18,0.2)');
  veil.addColorStop(1, 'rgba(6,8,18,0.5)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, w, h);
}

/** Ridges: clip to the graph (and a little round it) until ctx.restore(). */
function clipGraph(ctx, w, S) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, S.top - 6, w, S.bottom - S.top + 10);
  ctx.clip();
}

/** Ridges: the light between the sun and the ridges while it clears them. */
function ridgeGlow(ctx, w, S, pieces, P) {
  clipGraph(ctx, w, S);
  const glow = ctx.createLinearGradient(0, S.top, 0, S.bottom);
  glow.addColorStop(0, 'rgba(255,196,96,0.58)');
  glow.addColorStop(1, 'rgba(255,196,96,0.14)');
  ctx.fillStyle = glow;
  for (const pc of pieces) {
    if (!pc.up || pc.pts.length < 2) continue;
    trace(ctx, [...pc.pts.map(q => P(q, 'apparent')), ...pc.pts.slice().reverse().map(q => P(q, 'terrain'))]);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Ridges: the skyline in the sun's way, down to the foot of the strip (the hours stand on it). */
function ridgeSilhouette(ctx, w, h, S, path, P) {
  trace(ctx, [{ x: 0, y: h }, ...path.map(q => P(q, 'terrain')), { x: w, y: h }]);
  ctx.closePath();
  const rock = ctx.createLinearGradient(0, S.top, 0, h);
  rock.addColorStop(0, 'rgba(24,27,44,0.95)');
  rock.addColorStop(1, 'rgba(9,10,18,0.98)');
  ctx.fillStyle = rock;
  ctx.fill();
  trace(ctx, path.map(q => P(q, 'terrain')));
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** Ridges: the sun's height, gold over the ridges, faint and dotted behind them. */
function ridgeSunLine(ctx, w, S, pieces, P) {
  clipGraph(ctx, w, S);
  ctx.lineCap = 'round';
  for (const pc of pieces) {
    if (pc.pts.length < 2) continue;
    trace(ctx, pc.pts.map(q => P(q, 'apparent')));
    ctx.strokeStyle = pc.up ? 'rgba(255,212,122,1)' : 'rgba(255,226,170,0.5)';
    ctx.lineWidth = pc.up ? 2 : 1.2;
    ctx.setLineDash?.(pc.up ? [] : [2, 3]);
    ctx.stroke();
  }
  ctx.setLineDash?.([]);
  ctx.restore();
}

/** Ridges: where the sun rises and sets over them, and when. */
function ridgeCrossings(ctx, w, S, path, events) {
  const xAt = (m) => (m / 1440) * w;
  ctx.font = '600 8.5px "Martian Mono", ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'middle';
  for (const [when, rising] of [[events?.rise, true], [events?.set, false]]) {
    if (!when) continue;
    const m = clockOf(when), x = xAt(m), y = S.y(sunAt(path, m).terrain);
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14,16,28,0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,212,122,1)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    // under the crossing, on the dark of the ridges and clear of the sun's
    // line: a sunrise's time after it, a sunset's before; turned back at the ends
    const before = rising ? x + 6 + 44 > w : x - 6 > 44;
    ctx.textAlign = before ? 'right' : 'left';
    ctx.fillStyle = 'rgba(255,226,160,0.98)';
    ctx.fillText(`${rising ? '↑' : '↓'} ${fmtMinutes(m)}`, before ? x - 6 : x + 6, clamp(y + 8, S.top + 6, S.bottom - 3));
  }
  ctx.textBaseline = 'alphabetic';
}

/** Ridges: a day with no crossing says so, by the sun's highest. */
function ridgeNote(ctx, w, S, path, events) {
  if (!events?.alwaysDown && !events?.alwaysUp) return;
  let top = path[0];
  for (const q of path) if (q.apparent > top.apparent) top = q;
  ctx.font = '600 8.5px "Martian Mono", ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.fillText(events.alwaysDown ? 'no sun over the ridges today' : 'sun all day', clamp((top.minutes / 1440) * w, 70, w - 70), S.top + 11);
  ctx.textBaseline = 'alphabetic';
}

/**
 * Ridges: a graph of the day. The dark silhouette is the skyline in the
 * sun's direction hour by hour — the mountains it moves behind — and the
 * line is the sun's height: gold, with a glow under it, while it clears them
 * and so reaches you; faint while they hide it. Where they cross are the
 * real sunrise and sunset, with their times.
 */
function drawRidges(ctx, w, { path, events, labelEvery }) {
  const h = STRIP_H, S = ridgeScale(path);
  ridgeBackdrop(ctx, w, h, path);
  if (path.length >= 2) {
    const P = (q, key) => ({ x: (q.minutes / 1440) * w, y: S.y(q[key]) });
    const pieces = clearancePieces(path);
    stars(ctx, w, path, 5, S.bottom - 4, (m) => S.y(sunAt(path, m).terrain) - 4);
    ridgeGlow(ctx, w, S, pieces, P);
    ridgeSilhouette(ctx, w, h, S, path, P);
    ridgeSunLine(ctx, w, S, pieces, P);
    ridgeCrossings(ctx, w, S, path, events);
    ridgeNote(ctx, w, S, path, events);
  }
  hours(ctx, w, labelEvery, ROW.tick, ROW.label);
}

/**
 * Light: the day in the photographer's light — night, the twilights, the
 * blue hour, the golden hour, day — named, with the times of the blue and
 * golden hours where there is room; the track gold where the sun reaches you.
 */
function drawLight(ctx, w, { path, lit, labelEvery }) {
  const h = STRIP_H;
  const xAt = (m) => (m / 1440) * w;
  ctx.clearRect(0, 0, w, h);
  const phases = lightPhases(path);
  if (!phases.length) phases.push({ kind: 'night', from: 0, to: 1440 });
  // flat bands, eased into each other over a few pixels
  const g = ctx.createLinearGradient(0, 0, w, 0);
  for (const ph of phases) {
    const c = `rgb(${LIGHT[ph.kind].color.join(',')})`;
    const a = ph.from / 1440, b = ph.to / 1440, soft = Math.min(3 / w, (b - a) / 4);
    g.addColorStop(clamp(a + soft, 0, 1), c);
    g.addColorStop(clamp(b - soft, 0, 1), c);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  shade(ctx, w, h, 0.1, 0.4);
  stars(ctx, w, path, 6, 26);

  // the names of the light, where they fit
  ctx.font = '600 10px Archivo, system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const ph of phases) {
    const L = LIGHT[ph.kind];
    if (!L.label) continue;
    const a = xAt(ph.from), b = xAt(ph.to), room = b - a - 10;
    const tries = L.timed ? [`${L.label} ${fmtMinutes(ph.from)}–${fmtMinutes(ph.to)}`, L.label, L.short] : [L.label, L.short];
    const text = tries.find(t => t && ctx.measureText(t).width <= room);
    if (!text) continue;
    ctx.fillStyle = L.ink ?? 'rgba(255,255,255,0.92)';
    ctx.fillText(text, (a + b) / 2, LIGHT_ROW.label);
  }
  ctx.textBaseline = 'alphabetic';

  // where the sun reaches you: a groove, lit gold
  const tx = 3, tw = w - 6, ty = LIGHT_ROW.trackY, th = LIGHT_ROW.trackH;
  pill(ctx, tx, ty, tw, th);
  ctx.fillStyle = 'rgba(10,12,24,0.38)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,230,168,1)';
  litRuns(ctx, w, lit, tx, tw, ty + 1, th - 2);
  hours(ctx, w, labelEvery, ROW.tick, ROW.label);
}

/** Slim: the day as one thin ribbon of its sky, gold where the sun reaches you, and the hours. */
function drawSlim(ctx, w, { path, lit, labelEvery }) {
  const h = STRIP_HEIGHT.slim, tx = 4, tw = w - 8, ty = SLIM.trackY, th = SLIM.trackH;
  ctx.clearRect(0, 0, w, h);
  pill(ctx, tx, ty, tw, th);
  ctx.fillStyle = skyGradient(ctx, w, path);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.32)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,212,122,1)';
  ctx.shadowColor = 'rgba(255,212,122,0.85)';
  ctx.shadowBlur = 6;
  litRuns(ctx, w, lit, tx, tw, ty, th);
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'rgba(0,0,0,0)';
  hours(ctx, w, labelEvery, SLIM.tick, SLIM.label, { size: 8.5, ink: 'rgba(255,255,255,0.74)', major: 4, minor: 2 });
}

/**
 * Draw the whole day, 0:00 at x = 0 to 24:00 at x = w, on a context already
 * scaled to CSS px, in one of the four looks (`style`, see DAY_STYLES).
 * `path`: the sun every few minutes ({ minutes, apparent, terrain });
 * `events`: its rise and set over the terrain; `lit`: the stretches it
 * reaches you ({ fromMin, toMin }).
 */
export function drawDayStrip(ctx, w, { path = [], events = null, lit = [], labelEvery = 3, style = 'sky' } = {}) {
  const o = { path, events, lit, labelEvery };
  switch (dayStyleOf(style)) {
    case 'ridges': return drawRidges(ctx, w, o);
    case 'light': return drawLight(ctx, w, o);
    case 'slim': return drawSlim(ctx, w, o);
    default: return drawSky(ctx, w, o);
  }
}

/** What a drawing of the strip depends on: redrawn only when it changes. */
function drawKey(style, w, dpr, { path, events, lit, moon }) {
  const t0 = path[0]?.time?.getTime?.() ?? 0, rise = events?.rise?.getTime?.() ?? '';
  const m = moon ? `${Math.round(moon.fraction * 100)}@${moon.highest?.minutes ?? '-'}` : '';
  return `${style}:${w}@${dpr}:${path.length}:${t0}:${rise}:${lit.length}:${m}`;
}

/**
 * The bar itself: lays the strip out for the screen, draws it, follows the
 * time, and turns a scroll (phone) or a point-and-drag (wide) into a time.
 * `bar` holds .sun-day (the scroller, with the canvas between two pads) and
 * .sun-handle; `onScrub(minutes)` is told each new time chosen. The look
 * is the bar's data-style, which css/style.css sizes and styles it by.
 */
export class DayBar {
  constructor(bar, { onScrub, style = 'sky' } = {}) {
    this.bar = bar;
    this.day = bar.querySelector('.sun-day');
    this.canvas = bar.querySelector('canvas');
    this.handle = bar.querySelector('.sun-handle');
    this.onScrub = onScrub;
    this.minutes = 0;
    this.data = { path: [], events: null, lit: [] };
    this.full = null;
    this.width = 0;          // the day's width on screen, px
    this.drawn = '';
    this._own = null;        // a scroll position we set ourselves
    this._userAt = -1e9;     // when a person last moved it
    this._drag = null;
    this.style = dayStyleOf(style);
    this.scale = null;       // Ridges: the height scale it was drawn with
    bar.dataset.style = this.style;

    this.day.addEventListener('scroll', () => this._onScroll(), { passive: true });
    this.day.addEventListener('pointerdown', (e) => this._onDown(e));
    this.day.addEventListener('pointermove', (e) => this._onMove(e));
    for (const ev of ['pointerup', 'pointercancel']) this.day.addEventListener(ev, (e) => this._onUp(e));
    // a mouse wheel turns the day too
    this.day.addEventListener('wheel', (e) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      if (this.full) this._choose(this.minutes + Math.sign(d) * 15);
      else { this._userAt = performance.now(); this.day.scrollLeft += d; }
    }, { passive: false });
    if (globalThis.ResizeObserver) new ResizeObserver(() => this.layout()).observe(bar);
  }

  /** Fit the strip to the bar: the whole day when it is wide enough. */
  layout() {
    const W = this.bar.clientWidth;
    if (!W) return;
    const full = W >= FULL_MIN_W;
    if (full !== this.full) { this.full = full; this.bar.classList.toggle('full', full); }
    this.width = full ? W : Math.round(24 * HOUR_PX);
    this._draw();
    this._place(true);
  }

  /** Change the look. */
  setStyle(id) {
    const st = dayStyleOf(id);
    if (st === this.style) return;
    this.style = st;
    this.bar.dataset.style = st;
    this.drawn = '';
    if (this.full !== null) this.layout();
  }

  /** New figures from the app: the time, and (once a day) the sun's day. */
  set({ minutes, path, events, lit, moon }) {
    if (path) this.data = { path, events: events ?? null, lit: lit ?? [], moon: moon ?? null };
    if (Number.isFinite(minutes)) this.minutes = minutes;
    if (this.full === null) this.layout();
    else { this._draw(); this._place(); }
  }

  _draw() {
    const w = this.width, dpr = Math.min(3, globalThis.devicePixelRatio || 1), h = STRIP_HEIGHT[this.style];
    if (!w) return;
    const key = drawKey(this.style, w, dpr, this.data);
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas;
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    this.scale = this.style === 'ridges' ? ridgeScale(this.data.path) : null;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawDayStrip(ctx, w, { ...this.data, labelEvery: this.full && w / 24 < 34 ? 6 : 3, style: this.style });
  }

  /** Let the app place the time again at once ("now" was pressed). */
  release() { this._userAt = -1e9; }

  /** Put the time under the handle — unless a person is moving it right now. */
  _place(force = false) {
    this._placeSun();
    const x = (this.minutes / 1440) * this.width;
    if (this.full) {
      this.handle.style.left = `${x}px`;
      return;
    }
    this.handle.style.left = '';
    if (!force && performance.now() - this._userAt < 700) return;
    if (Math.abs(this.day.scrollLeft - x) < 1) return;
    this.day.scrollLeft = x;
    this._own = this.day.scrollLeft;
  }

  /** Ridges: the sun rides the handle at its height at the time shown, hollow when the ridges hide it. */
  _placeSun() {
    const hd = this.handle, q = this.scale && sunAt(this.data.path, this.minutes);
    hd.classList.toggle('nosun', !q || this.style !== 'ridges');
    if (!q || this.style !== 'ridges') return;
    const y = clamp(this.scale.y(q.apparent), this.scale.top - 4, this.scale.bottom) - RIDGE.handleTop;
    hd.style.setProperty('--sun-y', `${y.toFixed(1)}px`);
    hd.classList.toggle('behind', q.apparent <= q.terrain);
  }

  _choose(m) {
    const v = clamp(Math.round(m / 5) * 5, 0, 1435);
    if (v === this.minutes) return;
    this.minutes = v;
    this._place(true);
    this.onScrub?.(v);
  }

  _onScroll() {
    if (this.full) return;
    const s = this.day.scrollLeft;
    if (this._own !== null && Math.abs(s - this._own) < 1) { this._own = null; return; }
    this._own = null;
    this._userAt = performance.now();
    const v = minutesAt(s, this.width);
    if (v !== this.minutes) { this.minutes = v; this.onScrub?.(v); }
  }

  // wide: point at a time and drag it; a phone's mouse-less scroller needs none
  // of this, but a narrow window on a computer drags the strip with the mouse
  _onDown(e) {
    if (e.button > 0) return;
    if (this.full) {
      this._drag = { id: e.pointerId };
      this.day.setPointerCapture?.(e.pointerId);
      this._chooseAt(e);
    } else if (e.pointerType === 'mouse') {
      this._drag = { id: e.pointerId, x: e.clientX, left: this.day.scrollLeft };
      this.day.setPointerCapture?.(e.pointerId);
    }
  }
  _onMove(e) {
    if (!this._drag || e.pointerId !== this._drag.id) return;
    if (this.full) this._chooseAt(e);
    else { this._userAt = performance.now(); this.day.scrollLeft = this._drag.left - (e.clientX - this._drag.x); }
  }
  _onUp(e) {
    if (this._drag?.id === e.pointerId) this._drag = null;
  }
  _chooseAt(e) {
    const r = this.day.getBoundingClientRect();
    this._choose(minutesAt(e.clientX - r.left, this.width));
  }
}
