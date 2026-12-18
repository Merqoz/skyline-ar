// ---------------------------------------------------------------------------
// The compass at the top of the screen: a heading tape in one of four
// styles, drawn on its own small canvas (app/compassui.js sizes and feeds
// it). Each style shows where you are looking in figures, with its point of
// the compass; the line underneath (ground, height, tilt) stays text in the
// page (ui.readout).
//
//   tape   figures every 30° under a ▼, ticks hanging from a dashed line
//   glass  the same on a frosted bar, the heading in a window at its centre
//   big    the heading in large figures over a fine run of ticks
//   arc    the top of a compass dial, turning under a ▼
// ---------------------------------------------------------------------------

import { cardinal } from './geo.js';

export const COMPASS_STYLES = [
  { id: 'tape', name: 'Tape' },
  { id: 'glass', name: 'Glass' },
  { id: 'big', name: 'Large' },
  { id: 'arc', name: 'Dial' },
];

/** Canvas height (CSS px) each style draws in. */
export const TAPE_HEIGHT = { tape: 56, glass: 38, big: 56, arc: 62 };

export const styleOf = (id) => (TAPE_HEIGHT[id] ? id : 'tape');

const SNOW = 'rgba(244,241,234,';
const ALPEN = 'rgba(255,143,163,';
const HALO = 'rgba(10,12,14,';
const BASALT = '#121518';
const F_UI = 'Archivo, system-ui, -apple-system, "Segoe UI", sans-serif';
const F_MONO = '"Martian Mono", ui-monospace, Menlo, monospace';

const norm = (a) => ((a % 360) + 360) % 360;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** What the tape says at a multiple of 30°: N, E, S, W, or the figure. */
export function tapeLabel(az) {
  const a = Math.round(norm(az)) % 360;
  return a === 0 ? 'N' : a === 90 ? 'E' : a === 180 ? 'S' : a === 270 ? 'W' : String(a);
}

/** The heading the way the readout writes it: 317°, 004°. */
export const fmtHeading = (h) => `${String(Math.round(norm(h)) % 360).padStart(3, '0')}°`;

/** Full strength in the middle, fading out toward the ends. */
const fade = (off, half) => clamp(1 - (Math.abs(off) / half - 0.6) / 0.4, 0, 1);

/** A soft shadow under what follows, so it reads over a bright sky (off with 0). */
function shade(ctx, blur = 3.5) {
  ctx.shadowColor = blur ? HALO + '0.9)' : 'transparent';
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = blur ? 0.6 : 0;
}

function halo(ctx, s, x, y, fill, width = 3.5) {
  shade(ctx, width);
  ctx.fillStyle = fill;
  ctx.fillText(s, x, y);
  shade(ctx, 0);
}

/** ▼ (or ▲) with its tip at (x, tipY). */
function marker(ctx, x, tipY, size, down = true, color = SNOW + '1)') {
  const s = down ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(x - size, tipY - s * size * 1.2);
  ctx.lineTo(x + size, tipY - s * size * 1.2);
  ctx.lineTo(x, tipY);
  ctx.closePath();
  shade(ctx, 3);
  ctx.fillStyle = color;
  ctx.fill();
  shade(ctx, 0);
}

/** The label's look: N in alpenglow, the other quarters bold, figures in mono. */
function labelFont(ctx, label, size) {
  const letter = /^[NESW]$/.test(label);
  ctx.font = letter ? `700 ${size + 0.5}px ${F_UI}` : `600 ${size}px ${F_MONO}`;
  return label === 'N' ? ALPEN : SNOW;
}

/**
 * "317° NW", centred on cx, baseline y. Returns its width.
 * `measureOnly` answers the width without drawing.
 */
function headingText(ctx, cx, y, hd, { size = 15, card = 11, gap = 5, fig = SNOW + '1)', cardFill = ALPEN + '1)', width = 3.4, measureOnly = false } = {}) {
  const f = hd == null ? '—' : fmtHeading(hd);
  const c = hd == null ? '' : cardinal(hd);
  ctx.font = `600 ${size}px ${F_MONO}`;
  const wf = ctx.measureText(f).width;
  ctx.font = `700 ${card}px ${F_UI}`;
  const wc = c ? ctx.measureText(c).width : 0;
  const total = wf + (c ? gap + wc : 0);
  if (measureOnly) return total;
  const x0 = cx - total / 2;
  ctx.textAlign = 'left';
  ctx.font = `600 ${size}px ${F_MONO}`;
  halo(ctx, f, x0, y, fig, width);
  if (c) {
    ctx.font = `700 ${card}px ${F_UI}`;
    halo(ctx, c, x0 + wf + gap, y, cardFill, width);
  }
  ctx.textAlign = 'center';
  return total;
}

/**
 * A straight run of tape centred on `at`: a tick every 5° (longer at 15°
 * and 30°) hanging from tickY, and the names every 30° on labelsY. Within
 * `clearHalf` px of the centre the names give way (to a window over them).
 */
function straightTape(ctx, w, at, { tickY, lens = [3, 5, 8], labelsY = null, size = 12, span = 60, clearHalf = 0, quarters = false, every = 5 }) {
  const cx = w / 2, half = w / 2, ppd = half / span;
  const ticks = [];
  for (let a = Math.ceil((at - span - 5) / 5) * 5; a <= at + span + 5; a += 5) {
    const off = (a - at) * ppd;
    const alpha = fade(off, half);
    if (alpha <= 0.01) continue;
    const n = Math.round(norm(a)) % 360;
    const len = n % 30 === 0 ? lens[2] : n % 15 === 0 ? lens[1] : lens[0];
    ticks.push({ x: cx + off, len, alpha, n, off, show: n % every === 0 || n % 30 === 0 });
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.3;
  shade(ctx, 2.5);
  for (const t of ticks) {
    if (!t.show) continue;
    ctx.strokeStyle = SNOW + (0.95 * t.alpha).toFixed(3) + ')';
    ctx.beginPath();
    ctx.moveTo(t.x, tickY);
    ctx.lineTo(t.x, tickY + t.len);
    ctx.stroke();
  }
  shade(ctx, 0);
  if (labelsY == null) return;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (const t of ticks) {
    // every 30°; with `quarters` only N E S W, and the half-quarters small
    const label = quarters
      ? (t.n % 90 === 0 ? tapeLabel(t.n) : t.n % 45 === 0 ? ['NE', 'SE', 'SW', 'NW'][(t.n - 45) / 90] : null)
      : (t.n % 30 === 0 ? tapeLabel(t.n) : null);
    if (!label) continue;
    const small = label.length === 2;
    const tone = labelFont(ctx, label, small ? size - 2.5 : size);
    const halfW = ctx.measureText(label).width / 2;
    const away = clearHalf ? clamp((Math.abs(t.off) - halfW - clearHalf - 3) / 8, 0, 1) : 1;
    const alpha = t.alpha * away;
    if (alpha <= 0.01) continue;
    halo(ctx, label, t.x, labelsY, tone + (alpha * (small ? 0.8 : 1)).toFixed(3) + ')');
  }
}

/** The dashed line the ticks hang from, fading toward the ends. */
function dashedLine(ctx, w, y) {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, SNOW + '0)');
  g.addColorStop(0.22, SNOW + '0.75)');
  g.addColorStop(0.78, SNOW + '0.75)');
  g.addColorStop(1, SNOW + '0)');
  ctx.setLineDash([3, 3]);
  ctx.lineCap = 'butt';
  shade(ctx, 2.5);
  ctx.strokeStyle = g;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(w, y);
  ctx.stroke();
  shade(ctx, 0);
  ctx.setLineDash([]);
}

// tape: the example — figures under a ▼, ticks on a dashed line, the heading below
function drawTape(ctx, w, h, at, hd) {
  marker(ctx, w / 2, 9, 5);
  straightTape(ctx, w, at, { tickY: 29, lens: [3, 4, 7], labelsY: 23, size: 12.5, every: 10 });
  dashedLine(ctx, w, 29);
  headingText(ctx, w / 2, h - 3, hd);
}

// glass: on a frosted bar (the page draws the bar); the heading in a window
function drawGlass(ctx, w, h, at, hd) {
  const winW = headingText(ctx, 0, 0, hd, { size: 13, card: 10, measureOnly: true }) + 18;
  straightTape(ctx, w, at, { tickY: 25, lens: [3, 5, 8], labelsY: 17, size: 11.5, clearHalf: winW / 2 });
  // the window, and its caret on the tape
  const x0 = w / 2 - winW / 2;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x0, 2, winW, 20, 10);
  else ctx.rect(x0, 2, winW, 20);
  ctx.fillStyle = SNOW + '0.96)';
  ctx.fill();
  marker(ctx, w / 2, 27, 4);
  headingText(ctx, w / 2, 16.5, hd, { size: 13, card: 10, fig: BASALT, cardFill: '#c2475f', width: 0 });
}

// big: the heading in large figures, a fine run of ticks with the quarters under it
function drawBig(ctx, w, h, at, hd) {
  headingText(ctx, w / 2, 27, hd, { size: 27, card: 14, gap: 7, width: 4 });
  straightTape(ctx, w, at, { tickY: 34, lens: [3, 5, 7], labelsY: 54, size: 10.5, span: 50, quarters: true });
  // the lubber line: where you look
  ctx.lineCap = 'round';
  shade(ctx, 3);
  ctx.strokeStyle = ALPEN + '1)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(w / 2, 31);
  ctx.lineTo(w / 2, 44);
  ctx.stroke();
  shade(ctx, 0);
}

// arc: the top of a compass dial turning under a ▼
function drawArc(ctx, w, h, at, hd) {
  const MAX = 50;                                       // degrees either side
  const R = (w / 2) / Math.sin(MAX * Math.PI / 180);
  const top = 15, cx = w / 2, cy = top + R;
  const pos = (theta, r) => {
    const t = theta * Math.PI / 180;
    return { x: cx + r * Math.sin(t), y: cy - r * Math.cos(t) };
  };
  // the rim, fading toward its ends
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, SNOW + '0)');
  g.addColorStop(0.25, SNOW + '0.55)');
  g.addColorStop(0.75, SNOW + '0.55)');
  g.addColorStop(1, SNOW + '0)');
  shade(ctx, 2.5);
  ctx.strokeStyle = g;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(cx, cy, R, -Math.PI / 2 - MAX * Math.PI / 180, -Math.PI / 2 + MAX * Math.PI / 180);
  ctx.stroke();
  const first = Math.ceil((at - MAX) / 5) * 5;
  ctx.lineCap = 'round';
  const ticks = [];
  for (let a = first; a <= at + MAX; a += 5) {
    const theta = a - at;
    const alpha = fade(theta, MAX);
    if (alpha <= 0.01) continue;
    const n = Math.round(norm(a)) % 360;
    ticks.push({ theta, alpha, n, len: n % 30 === 0 ? 9 : n % 15 === 0 ? 6 : 4 });
  }
  ctx.lineWidth = 1.3;
  for (const t of ticks) {
    const p = pos(t.theta, R), q = pos(t.theta, R - t.len);
    ctx.strokeStyle = SNOW + (0.95 * t.alpha).toFixed(3) + ')';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
  }
  shade(ctx, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of ticks) {
    if (t.n % 30) continue;
    const label = tapeLabel(t.n);
    const p = pos(t.theta, R - 19);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(t.theta * Math.PI / 180);
    const tone = labelFont(ctx, label, 11.5);
    halo(ctx, label, 0, 0, tone + t.alpha.toFixed(3) + ')');
    ctx.restore();
  }
  ctx.textBaseline = 'alphabetic';
  marker(ctx, cx, top - 1, 5);
  headingText(ctx, cx, h - 5, hd, { size: 16, card: 11.5 });
}

/**
 * Draw the compass for `heading` (degrees; null while the sensors wake) in
 * `style`, on a context already scaled to CSS pixels, w × h.
 */
export function drawCompassTape(ctx, w, h, heading, style = 'tape') {
  ctx.clearRect(0, 0, w, h);
  const hd = Number.isFinite(heading) ? norm(heading) : null;
  const at = hd ?? 0;
  const s = styleOf(style);
  if (s === 'arc') drawArc(ctx, w, h, at, hd);
  else if (s === 'big') drawBig(ctx, w, h, at, hd);
  else if (s === 'glass') drawGlass(ctx, w, h, at, hd);
  else drawTape(ctx, w, h, at, hd);
}
