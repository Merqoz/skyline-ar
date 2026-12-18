// ---------------------------------------------------------------------------
// The day at the bottom: a strip of the whole local day, coloured hour by
// hour like the sky from the sun's height where you stand — night, the
// twilights, dawn, day, dusk — with stars in the night, the moon, sunrise,
// the sun at its highest and sunset at their real times, a glass track lit
// gold where the sun clears the terrain and reaches you, and the hours under
// it. The handle is the time shown in the view.
//
// On a phone the strip is wider than the bar: it scrolls under a handle
// fixed in the middle, like a dial. On a wide screen the whole day is laid
// across and the handle moves along it. Either way the time snaps to 5 min.
// (app/sunbar.js computes the sun; ui.js hands it here.)
// ---------------------------------------------------------------------------

export const STRIP_H = 74;                  // CSS px: the bar's height
export const HOUR_PX = 26;                  // a phone's strip: 26 px an hour
export const FULL_MIN_W = 520;              // wider than this, the whole day fits
const ROW = { icon: 33, trackY: 47, trackH: 6, tick: 57, label: 70 };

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
 * The moon stands in the middle of each night long enough to hold it.
 */
export function dayMarks(path = [], events = null) {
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
  for (const [a, b] of nights) if (b - a >= 150) marks.push({ kind: 'moon', at: (a + b) / 2 });
  return marks.sort((a, b) => a.at - b.at);
}

const clockOf = (d) => d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;

// --- icons, drawn in white line like the reference ---------------------------

function moon(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, Math.PI * 0.32, Math.PI * 1.68, false);
  ctx.arc(x + r * 0.62, y - r * 0.2, r * 0.82, Math.PI * 1.5, Math.PI * 0.62, true);
  ctx.closePath();
  ctx.stroke();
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

/**
 * Draw the whole day, 0:00 at x = 0 to 24:00 at x = w, on a context already
 * scaled to CSS px. `path`: the sun every few minutes ({ minutes, apparent });
 * `events`: its rise and set over the terrain; `lit`: the stretches it
 * reaches you ({ fromMin, toMin }).
 */
export function drawDayStrip(ctx, w, { path = [], events = null, lit = [], labelEvery = 3 } = {}) {
  const h = STRIP_H;
  const xAt = (m) => (m / 1440) * w;
  ctx.clearRect(0, 0, w, h);

  // the sky through the day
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
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // a little darker toward the hours, so they read
  const v = ctx.createLinearGradient(0, 0, 0, h);
  v.addColorStop(0, 'rgba(0,0,0,0.12)');
  v.addColorStop(0.45, 'rgba(0,0,0,0)');
  v.addColorStop(0.72, 'rgba(0,0,0,0.1)');
  v.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);

  // stars where the night is deep
  const deep = (m) => {
    const p = path[Math.round(m / ((path[1]?.minutes ?? 10) || 10))];
    return p ? p.apparent < -11 : path.length === 0;
  };
  for (let k = 0; k < 96; k++) {
    const m = (k + rnd(k)) * 15;
    if (!deep(m)) continue;
    const x = xAt(m), y = 7 + rnd(k + 0.5) * 34;
    const big = rnd(k + 0.25) > 0.84;
    ctx.fillStyle = `rgba(255,255,255,${(0.35 + rnd(k + 0.75) * 0.45).toFixed(2)})`;
    if (big) sparkle(ctx, x, y, 2.6);
    else { ctx.beginPath(); ctx.arc(x, y, 0.55 + rnd(k + 0.1) * 0.6, 0, Math.PI * 2); ctx.fill(); }
  }

  // the moon, sunrise, the sun at its highest, sunset
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.font = '600 8.5px "Martian Mono", ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'middle';
  for (const mk of dayMarks(path, events)) {
    const x = clamp(xAt(mk.at), 10, w - 10);
    ctx.strokeStyle = `rgba(255,255,255,${mk.dim ? 0.38 : 0.88})`;
    if (mk.kind === 'moon') moon(ctx, x, ROW.icon - 1, 6.5);
    else if (mk.kind === 'sun') sun(ctx, x, ROW.icon - 1, 8);
    else horizonSun(ctx, x, ROW.icon - 2, 8, mk.kind === 'rise');
    if (!mk.label) continue;
    // its time beside it: after a sunrise, before a sunset; turned back at the ends
    const before = mk.kind === 'set' ? x - 13 > 40 : x + 13 + 40 > w;
    ctx.textAlign = before ? 'right' : 'left';
    ctx.fillStyle = mk.kind === 'sun' ? 'rgba(255,255,255,0.8)' : 'rgba(255,226,160,0.95)';
    ctx.fillText(mk.label, before ? x - 13 : x + 13, ROW.icon);
  }
  ctx.textBaseline = 'alphabetic';

  // the glass track, gold where the sun reaches you
  const tx = 3, tw = w - 6, ty = ROW.trackY, th = ROW.trackH;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(tx, ty, tw, th, th / 2); else ctx.rect(tx, ty, tw, th);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.38)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,212,122,0.78)';
  for (const s of lit) {
    const a = clamp(xAt(s.fromMin), tx + 1, tx + tw - 1), b = clamp(xAt(s.toMin), tx + 1, tx + tw - 1);
    if (b - a < 0.5) continue;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(a, ty + 1, b - a, th - 2, (th - 2) / 2); else ctx.rect(a, ty + 1, b - a, th - 2);
    ctx.fill();
  }

  // the hours
  ctx.font = '500 9px "Martian Mono", ui-monospace, Menlo, monospace';
  ctx.textBaseline = 'alphabetic';
  for (let hr = 0; hr <= 24; hr++) {
    const x = clamp(xAt(hr * 60), 1, w - 1);
    const major = hr % labelEvery === 0;
    ctx.strokeStyle = `rgba(255,255,255,${major ? 0.72 : 0.38})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, ROW.tick - (major ? 1 : 0));
    ctx.lineTo(x, ROW.tick + (major ? 5 : 3));
    ctx.stroke();
    if (!major) continue;
    ctx.textAlign = hr === 0 ? 'left' : hr === 24 ? 'right' : 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fillText(fmtMinutes(hr * 60), hr === 0 ? 3 : hr === 24 ? w - 3 : x, ROW.label);
  }
  ctx.textAlign = 'center';
}

/**
 * The bar itself: lays the strip out for the screen, draws it, follows the
 * time, and turns a scroll (phone) or a point-and-drag (wide) into a time.
 * `bar` holds .sun-day (the scroller, with the canvas between two pads) and
 * .sun-handle; `onScrub(minutes)` is told each new time chosen.
 */
export class DayBar {
  constructor(bar, { onScrub } = {}) {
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

  /** New figures from the app: the time, and (once a day) the sun's day. */
  set({ minutes, path, events, lit }) {
    if (path) this.data = { path, events: events ?? null, lit: lit ?? [] };
    if (Number.isFinite(minutes)) this.minutes = minutes;
    if (this.full === null) this.layout();
    else { this._draw(); this._place(); }
  }

  _draw() {
    const w = this.width, dpr = Math.min(3, globalThis.devicePixelRatio || 1);
    if (!w) return;
    const key = `${w}@${dpr}:${this.data.path.length}:${this.data.path[0]?.time?.getTime?.() ?? 0}:${this.data.events?.rise?.getTime?.() ?? ''}:${this.data.lit.length}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas;
    c.style.width = `${w}px`;
    c.width = Math.round(w * dpr);
    c.height = Math.round(STRIP_H * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawDayStrip(ctx, w, { ...this.data, labelEvery: this.full && w / 24 < 34 ? 6 : 3 });
  }

  /** Let the app place the time again at once ("now" was pressed). */
  release() { this._userAt = -1e9; }

  /** Put the time under the handle — unless a person is moving it right now. */
  _place(force = false) {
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
