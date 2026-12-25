// ---------------------------------------------------------------------------
// Renderer.
//
// One 2D canvas draws everything through a single pinhole camera model, so
// every mark on screen is anchored to a real world direction: the terrain
// contour, the peak labels, the compass ribbon and the pitch ladder all
// share the same projection and therefore stay glued to the landscape when
// you pitch, yaw or roll the phone.
//
// Contour design: the skyline is colour-graded by distance — alpenglow rose
// for the ridges close to you fading to glacier blue far away, the way real
// mountains go at dusk — drawn as a smoothed curve with a soft depth wash
// beneath it, so the line reads as the edge of a landform rather than a
// squiggle floating over the camera image.
//
// Lettering follows map convention: summit names in tracked capitals, water
// in italic, figures in a narrow monospace. Text gets a soft dark halo rather
// than a hard outline, so it stays readable on snow and sky without looking
// like a sticker.
// ---------------------------------------------------------------------------

import { RAD, bearing, clamp, destPoint, dirFromAzEl, fmtDist, fmtElev,
         haversine, headingFromBasis, pitchFromBasis, wrap360 } from './geo.js';
import { apparentAngle, sampleHorizon } from './horizon.js';
import { kindOf } from './poi.js';
import { PLACE_KINDS, placeShown } from './placenames.js';
import { trafficTitle } from './traffic.js';
import { darkFor } from './aurora.js';
import { mixRGB, distColor } from './palette.js';
import { strokeTrail, trafficRGB } from './mapmarks.js';

// Traffic silhouettes, all pointing along +x and centred on the target.
// An aircraft as seen from below — the shape on every airport sign.
const PLANE_PTS = (() => {
  const top = [[11, 0], [8.6, -1.5], [2.2, -1.5], [-4.6, -10], [-7.2, -10], [-3, -1.5],
    [-8.6, -1.5], [-11.2, -5], [-12.8, -5], [-11.6, 0]];
  const all = [...top, ...top.slice(1, -1).reverse().map(([x, y]) => [x, -y])];
  return all.map(([x, y]) => [x * 0.74, y * 0.74]);
})();
function tracePlane(ctx) {
  ctx.beginPath();
  PLANE_PTS.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}
/** A helicopter: cabin, tail boom and the cross of its rotor. */
function traceHeli(ctx) {
  ctx.beginPath();
  ctx.ellipse(1.5, 0, 4.4, 3.1, 0, 0, Math.PI * 2);
  ctx.rect(-9.5, -0.8, 7.5, 1.6);
  ctx.rect(-10.6, -2.8, 1.5, 5.6);
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const c = Math.cos(a), s = Math.sin(a), L = 8.6, W = 0.8;
    ctx.moveTo(1.5 + c * L - s * W, s * L + c * W);
    ctx.lineTo(1.5 + c * L + s * W, s * L - c * W);
    ctx.lineTo(1.5 - c * L + s * W, -s * L - c * W);
    ctx.lineTo(1.5 - c * L - s * W, -s * L + c * W);
    ctx.closePath();
  }
}
/** A ship from the side: hull, wheelhouse and funnel, sitting on its waterline. */
function traceShip(ctx) {
  ctx.beginPath();
  for (const poly of [
    [[-8, -0.6], [9, -0.6], [6.4, 3.4], [-7.2, 3.4]],
    [[-4.6, -0.6], [-4.6, -4.6], [1.6, -4.6], [2.4, -0.6]],
    [[-3.2, -4.6], [-3.2, -7], [-1.6, -7], [-1.6, -4.6]],
  ]) {
    poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
}

/** Skyline angle at an azimuth, or 0 when no terrain is loaded yet. */
const horizonAngleOf = (h, az) => (h ? sampleHorizon(h, az).angle : 0);

const SUN_GOLD = 'rgba(255, 212, 122,';
const SUN_DIM = 'rgba(255, 212, 122, 0.38)';
const MOON_INK = 'rgba(226, 232, 245,';         // the moon and its track: a cool silver beside the sun's gold
const POI = 'rgba(205, 220, 106,';     // map lichen: your own marks, not the terrain's
const ALPEN = 'rgba(255, 143, 163,';
const GLACIER = 'rgba(143, 198, 230,';
const LAMP = 'rgba(252, 226, 190,';     // towns: the warm white of lit windows
const AURORA_INK = 'rgba(122, 240, 170,';  // the northern lights' green

const SNOW = 'rgba(244,241,234,';
const INK = 'rgba(8,10,13,';

const F_UI = 'Archivo, system-ui, -apple-system, "Segoe UI", sans-serif';
const F_MONO = '"Martian Mono", ui-monospace, Menlo, monospace';

/** Set a canvas font, with variable-font width where the browser supports it. */
function setFont(ctx, weight, size, family, stretch = 'normal', style = '') {
  ctx.font = `${style ? style + ' ' : ''}${weight} ${size}px ${family}`;
  if ('fontStretch' in ctx) ctx.fontStretch = stretch;
}
function setTracking(ctx, em) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = em ? `${em}em` : '0px';
}

/**
 * Text with a soft dark halo. Drawn twice so the halo builds to a useful
 * density; the glyphs themselves land on the same pixels both times.
 */
/**
 * The moon's disc, r px, lit as much as it is (`fraction`) on the side the sun lights: `limbDeg` from the sky's up
 * (on screen the way `upAng` points, a canvas angle), counter-clockwise as you look (moon.js). Behind the terrain,
 * only its dashed outline.
 */
function drawMoonDisc(ctx, x, y, r, fraction, upAng, limbDeg, hidden) {
  ctx.save();
  ctx.translate(x, y);
  if (!hidden) {
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 3.2);
    g.addColorStop(0, MOON_INK + (0.18 + 0.3 * fraction).toFixed(2) + ')');
    g.addColorStop(1, MOON_INK + '0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r * 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = hidden ? 'rgba(16,20,32,0.2)' : 'rgba(16,20,32,0.6)';
  ctx.fill();
  ctx.strokeStyle = MOON_INK + (hidden ? '0.4)' : '0.75)');
  ctx.lineWidth = 1.2;
  if (hidden) ctx.setLineDash([2, 2]);
  ctx.stroke();
  ctx.setLineDash([]);
  if (!hidden && fraction > 0.01) {
    // turned so the lit side faces +x: the lit limb a half circle, the terminator a half ellipse
    ctx.rotate(upAng - (limbDeg * Math.PI) / 180);
    const rx = Math.max(0.01, r * Math.abs(1 - 2 * fraction));
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    if (fraction >= 0.5) ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, (3 * Math.PI) / 2, false);
    else ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, -Math.PI / 2, true);
    ctx.closePath();
    ctx.fillStyle = MOON_INK + '0.96)';
    ctx.fill();
  }
  ctx.restore();
}

function haloText(ctx, text, x, y, fill, blur = 4, halo = 'rgba(6,8,11,0.82)') {
  ctx.save();
  ctx.shadowColor = halo;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.fillText(text, x, y);
  ctx.restore();
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * How each kind of place is lettered (placenames.js has the kinds).
 * Settlements: upright, warm, sized by importance, over a solid dot. The
 * names on the water — islands, headlands, fjords, sounds — italic and
 * blue, as maps have always done it; open water has no dot, an island a
 * small open ring, a headland a small dot.
 */
const PLACE_STYLE = {
  city:    { size: 14.5, weight: 700, track: 0.02, dot: 4,   alpha: 1 },
  town:    { size: 13,   weight: 600, track: 0.02, dot: 3.4, alpha: 0.97 },
  village: { size: 12,   weight: 600, track: 0.01, dot: 2.7, alpha: 0.94 },
  hamlet:  { size: 11,   weight: 500, track: 0,    dot: 2.1, alpha: 0.9 },
  island:  { size: 12.5, weight: 600, track: 0.03, dot: 2.6, ring: true, italic: true, sea: true, alpha: 0.98 },
  islet:   { size: 11,   weight: 500, track: 0.02, dot: 2,   ring: true, italic: true, sea: true, alpha: 0.92 },
  fjord:   { size: 13,   weight: 600, track: 0.16, dot: 0,   italic: true, sea: true, alpha: 0.98 },
  strait:  { size: 12,   weight: 500, track: 0.12, dot: 0,   italic: true, sea: true, alpha: 0.95 },
  bay:     { size: 12,   weight: 500, track: 0.12, dot: 0,   italic: true, sea: true, alpha: 0.95 },
  cape:    { size: 11.5, weight: 500, track: 0.02, dot: 2.2, italic: true, sea: true, alpha: 0.92 },
  lake:    { size: 11.5, weight: 500, track: 0.1,  dot: 0,   italic: true, sea: true, alpha: 0.93 },
};

// Trails and roads on the ground (ways.js): colour, width at hand, dashes,
// and which goes on top (z). Narrower and fainter by distance band.
const WAY_STYLE = {
  road0: { rgb: '255,211,77', width: 3, alpha: 0.95, z: 3 },
  road1: { rgb: '250,236,190', width: 2.3, alpha: 0.9, z: 2 },
  road2: { rgb: '240,236,226', width: 1.6, alpha: 0.8, z: 1 },
  track: { rgb: '214,140,70', width: 1.7, alpha: 0.9, dash: [4, 3], z: 4 },
  trail: { rgb: '236,70,56', width: 2.2, alpha: 0.98, dash: [7, 4], z: 5 },
};
const WAY_BAND = [{ w: 1, a: 1 }, { w: 0.75, a: 0.85 }, { w: 0.55, a: 0.7 }];

// Icons for kinds of point, from the same path data as the interface's.
const KIND_P2D = new Map();
function kindPaths(id) {
  if (typeof Path2D === 'undefined') return null;
  if (!KIND_P2D.has(id)) {
    KIND_P2D.set(id, kindOf(id).paths.map(part => ({ path: new Path2D(part.d), fill: !!part.fill })));
  }
  return KIND_P2D.get(id);
}
function drawKind(ctx, id, cx, cy, size, color) {
  const parts = kindPaths(id);
  if (!parts) return;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  for (const part of parts) part.fill ? ctx.fill(part.path) : ctx.stroke(part.path);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// The sky follows the sun
//
// Keyframes of the sky's top, middle and horizon colour against the sun's
// apparent elevation, from full night through civil twilight and the rose
// minutes either side of sunset, to a clear midday. Interpolating between
// them gives a sky that is right for whatever time the slider says — and
// the same horizon colour becomes the haze the far ridges fade into, so the
// terrain sits in the same light as the sky above it.
// ---------------------------------------------------------------------------
const SKY_KEYS = [
  [-18, [7, 10, 24],    [11, 17, 37],    [20, 27, 51]],
  [-10, [11, 18, 44],   [24, 31, 64],    [54, 58, 98]],
  [-5,  [25, 34, 68],   [70, 66, 112],   [181, 108, 134]],
  [-1,  [48, 66, 117],  [158, 120, 150], [255, 156, 132]],
  [3,   [72, 107, 164], [178, 165, 186], [255, 196, 156]],
  [10,  [71, 126, 190], [154, 192, 224], [238, 229, 212]],
  [25,  [60, 123, 192], [138, 184, 226], [222, 233, 240]],
];

export function atmosphereFor(sunPos) {
  const el = sunPos ? sunPos.elevation + (sunPos.refraction ?? 0) : 30;
  let a = SKY_KEYS[0], b = SKY_KEYS[SKY_KEYS.length - 1];
  if (el <= a[0]) b = a;
  else if (el >= b[0]) a = b;
  else {
    for (let i = 0; i < SKY_KEYS.length - 1; i++) {
      if (el >= SKY_KEYS[i][0] && el <= SKY_KEYS[i + 1][0]) { a = SKY_KEYS[i]; b = SKY_KEYS[i + 1]; break; }
    }
  }
  const t = a === b ? 0 : (el - a[0]) / (b[0] - a[0]);
  const top = mixRGB(a[1], b[1], t), mid = mixRGB(a[2], b[2], t), horizon = mixRGB(a[3], b[3], t);
  return {
    el, top, mid, horizon,
    haze: mixRGB(horizon, mid, 0.35),
    // how much daylight reaches the ground
    light: clamp((el + 6) / 16, 0.16, 1),
    // a glow toward the sun, strongest in the minutes around sunset
    glow: 0.5 * Math.exp(-(((el - 1) / 6.5) ** 2)) + (el > 0 ? 0.1 : 0),
    glowColor: mixRGB(horizon, [255, 214, 168], 0.45),
    // stars come out once civil twilight is over
    stars: clamp((-6 - el) / 8, 0, 1),
  };
}

/** A fixed field of stars: directions on the sky, so they turn with the view. */
function makeStars(n = 240) {
  let seed = 0x5eed1e5;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (let i = 0; i < n; i++) {
    const m = rnd();
    out.push({
      az: rnd() * 360,
      el: Math.asin(0.015 + rnd() * 0.985) * RAD,   // uniform over the dome
      r: 0.45 + m * m * 1.25,
      a: 0.3 + m * 0.7,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Projection helpers (shared with align.js)
// ---------------------------------------------------------------------------

/** World direction → screen point, or null if behind the camera / far outside. */
export function projectDir(d, basis, focal, w, h) {
  const cz = d.x * basis.f.x + d.y * basis.f.y + d.z * basis.f.z;
  if (cz <= 0.05) return null;
  const cx = d.x * basis.r.x + d.y * basis.r.y + d.z * basis.r.z;
  const cy = d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z;
  const x = w / 2 + (cx / cz) * focal;
  const y = h / 2 - (cy / cz) * focal;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x - w / 2) > w * 3 || Math.abs(y - h / 2) > h * 3) return null;
  return { x, y, z: cz };
}

/**
 * Where on the screen's edge to point at something outside the frame, from
 * its direction in camera space (cx right, cy up, cz forward). In front, the
 * pointer sits where the line from the middle of the screen towards it
 * leaves `box`; behind, it goes to the side you would turn to, nudged up or
 * down by how high it is. Gives the spot on the box and the unit direction.
 */
/**
 * The middle of the view, kept clear of side notes: the crosshair ring, and
 * with the tag switched on the room on either side of it where the tag
 * stands (ui.placePeek: from 22 px beside the ring's centre, its top 15 px
 * above it, up to min(66vw, 280px) wide and some 50 px tall).
 */
export function aimZone(w, h, withTag) {
  const cx = w / 2, cy = h / 2;
  if (!withTag) return { x: cx - 26, y: cy - 26, w: 52, h: 52 };
  const reach = 22 + Math.min(0.66 * w, 280);
  return { x: cx - reach, y: cy - 26, w: 2 * reach, h: 84 };
}

export function edgeSpot(cx, cy, cz, box, w, h) {
  let vx = cx, vy = -cy;
  if (cz <= 0.05) {
    vx = Math.sign(cx) || 1;
    vy = clamp(-cy, -0.6, 0.6);
  }
  const n = Math.hypot(vx, vy) || 1;
  vx /= n; vy /= n;
  const ox = clamp(w / 2, box.left, box.right), oy = clamp(h / 2, box.top, box.bottom);
  let t = Infinity;
  if (vx > 1e-9) t = Math.min(t, (box.right - ox) / vx);
  if (vx < -1e-9) t = Math.min(t, (box.left - ox) / vx);
  if (vy > 1e-9) t = Math.min(t, (box.bottom - oy) / vy);
  if (vy < -1e-9) t = Math.min(t, (box.top - oy) / vy);
  return { x: ox + vx * t, y: oy + vy * t, dx: vx, dy: vy };
}

/** Azimuth span to draw: the view diagonal, so a rolled phone still fills. */
function viewSpan(horizon, focal, w, h) {
  const halfDiag = Math.atan(Math.hypot(w, h) / 2 / focal) * RAD;
  const half = Math.min(179, halfDiag + 6);
  const step = clamp((2 * half) / 700, 0.05, horizon.azStep);
  return { half, step };
}

/**
 * Project the skyline into screen space. Points are sampled finely enough
 * that the curve stays smooth when pinched in, and interpolated with a
 * clamped spline so no fake summits appear between DEM samples.
 * Used by the render loop and by auto-align (align.js), which asks for
 * `extraDeg` more either side — the skyline it slides by the compass's error.
 */
export function projectSkylinePoints(horizon, basis, focal, w, h, extraDeg = 0) {
  const heading = headingFromBasis(basis.f, basis.u);
  const span = viewSpan(horizon, focal, w, h);
  const half = Math.min(179, span.half + extraDeg), step = span.step;
  const pts = [];
  for (let a = -half; a <= half; a += step) {
    const az = heading + a;
    const s = sampleHorizon(horizon, az);
    const p = projectDir(dirFromAzEl(az, s.angle), basis, focal, w, h);
    pts.push(p ? { x: p.x, y: p.y, dist: s.dist, az, el: s.angle } : null);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/** Split a point list into unbroken runs, dropping fragments shorter than n. */
function runsOf(pts, minLen) {
  const runs = [];
  let cur = [];
  for (const p of pts) {
    if (p) cur.push(p);
    else { if (cur.length >= minLen) runs.push(cur); cur = []; }
  }
  if (cur.length >= minLen) runs.push(cur);
  return runs;
}

/** Trace a run as a quadratic-smoothed curve (kills polyline faceting). */
function tracePath(ctx, run) {
  ctx.beginPath();
  ctx.moveTo(run[0].x, run[0].y);
  for (let i = 1; i < run.length - 1; i++) {
    const a = run[i], b = run[i + 1];
    ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  const last = run[run.length - 1];
  ctx.lineTo(last.x, last.y);
}

/** Stroke style that grades along the run by each point's distance. */
function runGradient(ctx, run, maxDist, alpha) {
  const a = run[0], b = run[run.length - 1];
  if (Math.hypot(b.x - a.x, b.y - a.y) < 2) return distColor(a.dist ?? 0, maxDist, alpha);
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  const N = Math.min(14, run.length);
  for (let i = 0; i < N; i++) {
    const p = run[Math.round(i * (run.length - 1) / (N - 1))];
    g.addColorStop(i / (N - 1), distColor(p.dist ?? 0, maxDist, alpha));
  }
  return g;
}

const meanDist = (run) => run.reduce((s, p) => s + (p.dist ?? 0), 0) / run.length;

// ---------------------------------------------------------------------------

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.horizon = null;
    this.peaks = [];
    this.selectedId = null;
    this.sun = null;          // { position, path, events } from main.js
    this.moon = null;         // { position, day: { path, rise, set, … } } from app/sunbar.js (moon.js)
    this.aurora = null;       // the northern lights for the 3D view (app/aurora.js)
    this.auroraSpot = null;   // where they were named, and the side note pointing to them, in the last frame
    this.auroraEdge = null;
    this.pois = [];
    this.selectedPoiId = null;
    this.places = [];
    this.selectedPlaceId = null;
    this.ways = [];             // trails and roads on the ground, draped (ways.js)
    this.viewLayer = null;      // fn(ctx, P, w, h, mode), drawn over the contour
    this.photo = null;          // PhotoView (photoview.js), set by the app when it can draw
    this.overTerrain = null;    // the same, over the camera (overlay), when switched on
    this.skyDate = null;        // the moment the sky shows (the sun slider's)
    this.traffic = [];            // placed aircraft and ships (traffic.js)
    this.selectedTrafficId = null;
    this.placing = false;     // crosshair is armed to drop a new point
    this.aimTone = null;      // what the crosshair is locked on to: 'peak' | 'poi' | 'ridge' | 'water' | 'place' | 'aircraft' | 'vessel'
    this.focus = null;        // { az, angle, kind }: the subject of an open card
    // How much of the bottom of the screen the map and sun bar cover, so
    // labels are never written underneath them.
    this.insets = { bottom: 0 };
    this.skySun = null;       // sun position for the sky, even with the sun layer off
    this.atmo = atmosphereFor(null);
    this._stars = makeStars();
  }

  setSun(sun) { this.sun = sun; }
  setMoon(moon) { this.moon = moon; }
  /**
   * The northern lights for the 3D view (app/aurora.js): aurora.js auroraSky's { tex, w, h, summary } with
   * { version, forecast, from, fade (0–1: how near the time shown is to the forecast's) } — or null.
   */
  setAurora(a) { this.aurora = a ?? null; }

  /** How bright the northern lights show now: as near as the forecast is and as dark as it is (0–1). */
  auroraGain() {
    const a = this.aurora, sun = this.skySun ?? this.sun?.position ?? null;
    return a ? a.fade * (sun ? darkFor(sun.elevation) : 1) : 0;
  }
  setPois(list) { this.pois = list ?? []; }

  setHorizon(h) { this.horizon = h; }
  setPeaks(p) { this.peaks = p; }
  /** Towns and names on the water, best first (placenames.js). */
  setPlaces(list) { this.places = list ?? []; }
  /** Trails and roads, draped on the terrain and tested for sight (ways.js drapeWays). */
  setWays(list) { this.ways = list ?? []; }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  /** Draw one frame. Returns aim info + on-screen peak positions for hit-testing. */
  render({ basis, focal, mode, settings }) {
    const { w, h } = this._resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const heading = headingFromBasis(basis.f, basis.u);
    const pitch = pitchFromBasis(basis.f);
    const hfov = 2 * Math.atan((w / 2) / focal) * RAD;
    const P = (d) => projectDir(d, basis, focal, w, h);
    this.atmo = atmosphereFor(this.skySun ?? this.sun?.position ?? null);

    // The 3D view is photo-like: the GPU layer underneath (photoview.js)
    // draws the sky and the terrain, and this layer keeps only the stars,
    // lines and names. (On a GPU that cannot draw it, the lines and names
    // stand on the dark page.)
    this._drawPhoto(mode, basis, focal, w, h);
    this._drawOverTerrain(mode === 'ar' && !!settings.terrainOver, basis, focal, w, h);
    if (mode === 'virtual' && this.atmo.stars > 0.01) this._drawStars(ctx, P, w, h, this.atmo.stars);

    let center = null;
    if (this.horizon) {
      if (settings.showRidges) this._drawRidges(ctx, basis, focal, w, h, mode);
      this._drawSkyline(ctx, projectSkylinePoints(this.horizon, basis, focal, w, h), mode, h);
      center = { type: 'ridge', az: heading, ...sampleHorizon(this.horizon, heading) };
      // A layer that belongs over the contour (Track without GPS draws the
      // skyline the camera sees there, to compare with the computed one).
      if (this.viewLayer) {
        try { this.viewLayer(ctx, P, w, h, mode); } catch (e) { console.warn('[SkylineAR] view layer', e); }
      }
      if (mode === 'ar' && settings.showAlignSeen && (this.alignSeen || this.alignMask || this.alignSees || this.alignOutlines || this.alignSky)) this._drawAlignSeen(ctx, basis, focal, w, h);
      // a sun or moon Align was not sure of: offered to tap, whether or not Show what Align sees is on
      this.skyAskHits = mode === 'ar' && this.skyAsk ? this._drawSkyAsk(ctx, basis, focal, w, h) : [];
    }

    // Trails and roads lie on the ground, under the sun's path and every name.
    if (this.ways.length) this._drawWays(ctx, basis, focal, w, h);
    if (this.moon && settings.showSun) this._drawMoon(ctx, P, w, h);
    if (this.sun && settings.showSun) this._drawSun(ctx, P, w, h);
    // Aircraft and ships out of sight behind the terrain are drawn dotted;
    // with "Hide those out of sight" on they are left out of the view
    // altogether — icon, trail, label and side note — all but the one you
    // chose (the maps still show every one).
    const traffic = settings.hideTrafficOutOfSight
      ? this.traffic.filter(t => !t.hidden || t.id === this.selectedTrafficId)
      : this.traffic;
    // Trails lie under every label and instrument; the icons go on top later.
    this._drawTrails(ctx, P, w, traffic);
    const placed = [];
    // the northern lights, named where they are brightest (the 3D view only)
    this.auroraSpot = mode === 'virtual' ? this._drawAuroraName(ctx, P, w, h, placed) : null;
    const peakHits = settings.showLabels ? this._drawPeaks(ctx, P, w, h, placed) : [];
    const poiHits = this._drawPois(ctx, P, w, h, placed);
    // Towns and water names give way to the summits and to your own points.
    const placeHits = this.places.length ? this._drawPlaces(ctx, P, w, h, placed, settings) : [];
    this._drawFocus(ctx, P);

    if (settings.showInstruments !== false) {
      this._drawCompass(ctx, w, h, P, heading, pitch, hfov);
      this._drawLadder(ctx, w, h, P, heading, pitch, hfov, placed);
      // With the toposcope open its range rings are the legend.
      if (this.horizon && !settings.showMap) this._drawLegend(ctx, w, h);
    }
    // Ships sail on the horizon, exactly where the compass ribbon rides:
    // traffic goes on top of the instruments so a hull is never overprinted.
    const trafficHits = this._drawTraffic(ctx, P, w, h, placed, traffic);
    // Side notes come last and give way: they slide along the edge rather
    // than cover a summit's name, the crosshair or the tag beside it, and
    // drop out when there is no room. Each kind is switched on with its own
    // button; they share the edges.
    const taken = [aimZone(w, h, !!settings.showTag)];
    // out of the frame, a side note points the way to them
    this.auroraEdge = mode === 'virtual' ? this._drawAuroraEdge(ctx, basis, focal, w, h, placed, taken) : null;
    const trafficEdgeHits = settings.showTrafficEdges ? this._drawTrafficEdges(ctx, basis, focal, w, h, placed, taken, traffic) : [];
    const nameEdgeHits = settings.showNameEdges ? this._drawNameEdges(ctx, basis, focal, w, h, placed, taken, settings) : [];
    this._drawCrosshair(ctx, w, h);

    return { center, peakHits, poiHits, placeHits, trafficHits, trafficEdgeHits, nameEdgeHits, heading, pitch, hfov };
  }

  // ----- trails and roads on the ground ------------------------------------------

  /**
   * The stretches of trail and road in sight (ways.js), as maps draw them:
   * trails red and dashed, tracks brown and dashed, roads pale and solid, the
   * main ones wider and warmer. Thinner and fainter further off — at 1, 3 and
   * 8 km — over a dark edge that keeps them clear of a bright photo or sky.
   */
  _drawWays(ctx, basis, focal, w, h) {
    const f = basis.f, r = basis.r, u = basis.u;
    const cx0 = w / 2, cy0 = h / 2, lim = Math.max(w, h) * 2;
    // One group per style and distance band, each a list of unbroken lines
    // (so a dash pattern runs on along a line rather than restarting).
    const groups = new Map();
    const groupFor = (key, band) => {
      const k = `${key}|${band}`;
      let g = groups.get(k);
      if (!g) { g = { key, band, lines: [] }; groups.set(k, g); }
      return g;
    };
    for (const way of this.ways) {
      const key = way.kind === 'road' ? `road${way.grade}` : way.kind;
      if (!WAY_STYLE[key]) continue;
      const n = way.dist.length;
      let prev = null, prevBand = -1, line = null, lineGroup = null;
      for (let i = 0; i < n; i++) {
        const dx = way.dir[3 * i], dy = way.dir[3 * i + 1], dz = way.dir[3 * i + 2];
        const cz = dx * f.x + dy * f.y + dz * f.z;
        if (!way.vis[i] || !(cz > 0.05)) { prev = null; continue; }
        const x = cx0 + ((dx * r.x + dy * r.y + dz * r.z) / cz) * focal;
        const y = cy0 - ((dx * u.x + dy * u.y + dz * u.z) / cz) * focal;
        if (Math.abs(x - cx0) > lim || Math.abs(y - cy0) > lim) { prev = null; continue; }
        const d = way.dist[i];
        const band = d < 1000 ? 0 : d < 3000 ? 1 : 2;
        if (prev) {
          const g = groupFor(key, Math.max(band, prevBand));
          if (line && lineGroup === g && line.end === prev) line.pts.push(x, y);
          else { line = { pts: [prev.x, prev.y, x, y] }; lineGroup = g; g.lines.push(line); }
          line.end = { x, y };
          prev = line.end;
        } else {
          prev = { x, y };
        }
        prevBand = band;
      }
    }
    if (!groups.size) return;
    const list = [...groups.values()].sort((a, b) => b.band - a.band || WAY_STYLE[a.key].z - WAY_STYLE[b.key].z);
    const trace = (lines) => {
      ctx.beginPath();
      for (const { pts } of lines) {
        ctx.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      }
    };
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { key, band, lines } of list) {
      const st = WAY_STYLE[key], k = WAY_BAND[band];
      ctx.setLineDash([]);
      ctx.lineWidth = st.width * k.w + 2;
      ctx.strokeStyle = `rgba(14,12,10,${(0.42 * k.a).toFixed(3)})`;
      trace(lines);
      ctx.stroke();
    }
    for (const { key, band, lines } of list) {
      const st = WAY_STYLE[key], k = WAY_BAND[band];
      ctx.setLineDash(st.dash ? st.dash.map(v => v * k.w) : []);
      ctx.lineWidth = st.width * k.w;
      ctx.strokeStyle = `rgba(${st.rgb},${(st.alpha * k.a).toFixed(3)})`;
      trace(lines);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ----- terrain contour -------------------------------------------------------

  _drawSkyline(ctx, pts, mode, h) {
    const H = this.horizon;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const run of runsOf(pts, 2)) {
      if (mode === 'ar') this._wash(ctx, run, H.maxDist, h);

      // Contact shadow just below the line: separates it from bright sky.
      ctx.save();
      ctx.translate(0, 1.5);
      ctx.strokeStyle = INK + '0.45)';
      ctx.lineWidth = 3.4;
      tracePath(ctx, run);
      ctx.stroke();
      ctx.restore();

      // A faint glow, then the crisp graded line. Over a camera picture the
      // glow helps the line hold its own; over the drawn terrain the edge is
      // already there, so it stays a whisper.
      ctx.strokeStyle = runGradient(ctx, run, H.maxDist, mode === 'ar' ? 0.16 : 0.1);
      ctx.lineWidth = mode === 'ar' ? 5 : 4;
      tracePath(ctx, run);
      ctx.stroke();

      ctx.strokeStyle = runGradient(ctx, run, H.maxDist, 1);
      ctx.lineWidth = mode === 'ar' ? 2.3 : 1.8;
      tracePath(ctx, run);
      ctx.stroke();
    }
  }

  /** Fading tint under the ridge so the contour reads as a landform edge. */
  _wash(ctx, run, maxDist, h) {
    let top = Infinity, bot = -Infinity;
    for (const p of run) { if (p.y < top) top = p.y; if (p.y > bot) bot = p.y; }
    top = clamp(top, -40, h); bot = clamp(bot, -40, h);
    const depth = 130;
    const g = ctx.createLinearGradient(0, top, 0, bot + depth);
    const base = distColor(meanDist(run), maxDist, 1).replace(/rgba\(([^)]+),[^,]+\)/, 'rgba($1,');
    g.addColorStop(0, base + '0.15)');
    g.addColorStop(0.55, base + '0.05)');
    g.addColorStop(1, base + '0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    tracePath(ctx, run);
    ctx.lineTo(run[run.length - 1].x, bot + depth);
    ctx.lineTo(run[0].x, bot + depth);
    ctx.closePath();
    ctx.fill();
  }

  /**
   * Contours of the landforms standing in front of the skyline.
   *
   * These come from horizon.ridges: points where visibility flips from
   * visible to hidden, linked across azimuths. Each polyline is the top edge
   * of one mountain or ridge you can actually see — terrain hidden behind it
   * was never recorded, so it cannot be drawn.
   */
  _drawRidges(ctx, basis, focal, w, h, mode = 'ar') {
    const H = this.horizon;
    if (!H.ridges?.length) return;
    const quiet = mode === 'virtual';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const ridge of H.ridges) {
      const pts = [];
      for (const q of ridge.pts) {
        const p = projectDir(dirFromAzEl(q.az, q.angle), basis, focal, w, h);
        pts.push(p ? { x: p.x, y: p.y, dist: q.dist } : null);
      }
      for (const run of runsOf(pts, 4)) {
        if (!quiet) {
          ctx.strokeStyle = INK + '0.32)';
          ctx.lineWidth = 2.8;
          ctx.save(); ctx.translate(0, 1); tracePath(ctx, run); ctx.stroke(); ctx.restore();
        }
        ctx.strokeStyle = runGradient(ctx, run, H.maxDist, quiet ? 0.34 : 0.62);
        ctx.lineWidth = quiet ? 1.1 : 1.5;
        tracePath(ctx, run);
        ctx.stroke();
      }
    }
  }

  // ----- virtual panorama --------------------------------------------------------

  /**
   * The photo-like layer (photoview.js), when it applies: the 3D view and a
   * GPU that can draw it. Shows or hides its canvas and says whether it drew.
   */
  _drawPhoto(mode, basis, focal, w, h) {
    const pv = this.photo;
    if (!pv) return false;
    let drew = false;
    if (mode === 'virtual' && pv.ready && this.horizon) {
      pv.setHorizon(this.horizon);
      pv.setAurora(this.aurora);
      drew = pv.draw({ basis, focal, w, h, dpr: Math.min(2, globalThis.devicePixelRatio || 1),
        sun: this.skySun ?? this.sun?.position ?? null, atmo: this.atmo, date: this.skyDate ?? new Date(), auroraGain: this.auroraGain() });
    }
    pv.canvas.classList.toggle('on', drew);
    return drew;
  }

  /**
   * The terrain over the camera (Settings → Experimental): the photo-like layer drawn see-through, with the
   * same pointing and scale as the lines, on its own canvas above the camera picture. Says whether it drew.
   */
  _drawOverTerrain(on, basis, focal, w, h) {
    const pv = this.overTerrain;
    if (!pv) return false;
    let drew = false;
    if (on && pv.ready && this.horizon) {
      pv.setHorizon(this.horizon);
      drew = pv.draw({ basis, focal, w, h, dpr: Math.min(2, globalThis.devicePixelRatio || 1),
        sun: this.skySun ?? this.sun?.position ?? null, atmo: this.atmo, date: this.skyDate ?? new Date() });
    }
    pv.canvas.classList.toggle('on', drew);
    return drew;
  }

  /** The northern lights' summary, while they show: what to name and where (null when nothing is to see). */
  _auroraShown() {
    const a = this.aurora, p = a?.summary?.peak;
    if (!p || !a.summary.shown) return null;
    const gain = this.auroraGain();
    if (gain < 0.12) return null;                // daylight, or far from the forecast's time
    const over = a.summary.overhead >= 10 && a.summary.overhead >= 0.6 * a.summary.maxP;
    return { p, gain, over, pct: over ? Math.round(a.summary.overhead) : p.p, word: 'Aurora' };
  }

  /**
   * In the 3D view, a name on the northern lights where the forecast puts them (the middle of the oval's
   * strongest stretch in reach): "Aurora 45 %", with NOAA's forecast time under it. Placed before the summits'
   * names, which give way to it. Returns where it was drawn, or null.
   */
  _drawAuroraName(ctx, P, w, h, placed) {
    const s = this._auroraShown();
    if (!s) return null;
    const el = s.over ? 62 : Math.max(s.p.el + 3, (this.horizon ? sampleHorizon(this.horizon, s.p.az).angle : 0) + 4);
    const q = P(dirFromAzEl(s.p.az, el));
    if (!q || q.x < 40 || q.x > w - 40 || q.y < 90 || q.y > h - 120) return null;
    const t1 = `${s.word} ${s.pct} %`, t2 = `NOAA ${this.aurora.forecast.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.45 + s.gain);
    ctx.textAlign = 'center';
    setFont(ctx, 650, 13, F_UI);
    const tw = Math.max(ctx.measureText(t1).width, 60);
    // white on the glow, over a dark halo, with a green tick before it
    haloText(ctx, t1, q.x + 5, q.y, `${SNOW}0.98)`, 6, 'rgba(4,14,10,0.95)');
    ctx.fillStyle = `${AURORA_INK}1)`;
    ctx.beginPath();
    ctx.arc(q.x - tw / 2 - 3, q.y - 4.5, 3.2, 0, Math.PI * 2);
    ctx.fill();
    setFont(ctx, 500, 9.5, F_MONO);
    haloText(ctx, t2, q.x, q.y + 13, `${SNOW}0.8)`, 5, 'rgba(4,14,10,0.95)');
    ctx.restore();
    const rect = { x: q.x - tw / 2 - 4, y: q.y - 14, w: tw + 8, h: 32 };
    placed.push(rect);
    return { x: q.x, y: q.y, az: s.p.az, el, rect };
  }

  /** Out of the frame: a side note pointing the way to the northern lights. Returns its tap target, or null. */
  _drawAuroraEdge(ctx, basis, focal, w, h, placed, taken) {
    const s = this._auroraShown();
    if (!s) return null;
    const note = {
      kind: 'aurora', az: s.p.az, angle: s.over ? 62 : s.p.el, title: s.word, distText: `${s.pct} %`, dist: s.p.dKm * 1000,
      tone: AURORA_INK,
      icon: (c, spot, tone) => {
        // a little curtain: three rays rising from a glowing foot
        c.strokeStyle = `${tone}0.95)`;
        c.lineWidth = 1.6;
        c.lineCap = 'round';
        for (const dx of [-4, 0, 4]) {
          c.beginPath();
          c.moveTo(dx, 5);
          c.quadraticCurveTo(dx + 2, 0, dx, -5 + Math.abs(dx) * 0.4);
          c.stroke();
        }
      },
    };
    return this._drawEdgeNotes(ctx, basis, focal, w, h, placed, [note], { max: 1, taken })[0] ?? null;
  }

  _drawStars(ctx, P, w, h, strength) {
    ctx.fillStyle = SNOW + '1)';
    for (const st of this._stars) {
      // Stars below the skyline are behind the mountains.
      if (this.horizon && st.el < horizonAngleOf(this.horizon, st.az) + 0.2) continue;
      const p = P(dirFromAzEl(st.az, st.el));
      if (!p || p.x < -4 || p.x > w + 4 || p.y < -4 || p.y > h + 4) continue;
      ctx.globalAlpha = st.a * strength;
      ctx.beginPath();
      ctx.arc(p.x, p.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // ----- peaks -------------------------------------------------------------------

  _drawPeaks(ctx, P, w, h, placed) {
    const hits = [];

    // Label priority: how far a summit stands clear of its surroundings
    // (set in peaks.js) beats raw height — a lone 900 m horn matters more
    // than a bump on a 1400 m plateau. The leading few get larger names,
    // which gives the view the hierarchy a printed panorama has.
    const ordered = [...this.peaks].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    // Each name stands straight above its summit, on a vertical leader, and
    // is never pushed aside — so it is plain which summit it names. Near an
    // edge it leaves the screen with its summit as the view turns. Only up
    // in the corners, under the readout or the buttons, does it hang
    // straight below its summit instead.
    const CHROME = 66, CHROME_TOP = 150;
    let rank = 0;
    for (const p of ordered) {
      const s = P(dirFromAzEl(p.az, p.angle));
      if (!s || s.x < 0 || s.x > w || s.y < -20 || s.y > h + 20) continue;

      // Small tops (natural=hill) are lettered smaller under an open mark,
      // the way a map sets a knoll below a summit.
      const small = p.kind === 'hill';
      const big = !small && rank < 3;
      const nameSize = big ? 15 : small ? 11 : 12.5;
      const subSize = small ? 9 : 10;
      const name = (p.name ?? 'Unnamed peak').toLocaleUpperCase('nb');
      const sub = `${p.ele != null ? fmtElev(p.ele) : '—'} · ${fmtDist(p.dist)}`;

      setFont(ctx, 700, nameSize, F_UI, 'semi-condensed');
      setTracking(ctx, 0.07);
      const wName = ctx.measureText(name).width;
      setFont(ctx, 500, subSize, F_MONO, 'condensed');
      setTracking(ctx, 0);
      const wSub = ctx.measureText(sub).width;
      const bw = Math.max(wName, wSub) + 10;
      const bh = nameSize + subSize + 5;

      const isSel = this.selectedId === p.id;
      // Up to three heights above the summit: a name that would land on
      // another one's takes a longer leader rather than drop out, as on a
      // printed panorama.
      let box = null;
      for (let tier = 0; tier < 3 && !box; tier++) {
        const lift = tier * (bh + 6);
        let ly = s.y - 16 - bh - lift;                // top of the label block
        if (ly < CHROME_TOP && (s.x + bw / 2 > w - CHROME || s.x - bw / 2 < CHROME)) ly = s.y + 16 + lift;
        if (ly < 8) ly = s.y + 16 + lift;
        ly = Math.min(ly, h - this.insets.bottom - bh - 6);
        const b = { x: s.x - bw / 2, y: ly, w: bw, h: bh };
        if (isSel || !placed.some(o => overlaps(b, o))) box = b;
      }
      // No room at any height: the summit is still there to tap.
      if (!box) { hits.push({ peak: p, x: s.x, y: s.y }); continue; }
      placed.push(box);
      hits.push({ peak: p, x: s.x, y: s.y, box });
      if (!small) rank++;
      const lx = box.x + box.w / 2;

      const accent = isSel ? ALPEN + '1)' : SNOW + (small ? '0.9)' : '0.97)');

      // Leader from the summit to the label, then the summit's own mark:
      // a small solid triangle, the map symbol for a peak (open for a
      // small top). A name standing on a top in front of its hidden summit
      // (falsepeaks.js) hangs on a dotted leader.
      const above = box.y < s.y;
      ctx.strokeStyle = SNOW + (small ? '0.42)' : '0.55)');
      ctx.lineWidth = 1;
      if (p.behind) ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - 3);
      ctx.lineTo(lx, above ? box.y + box.h + 2 : box.y - 2);
      ctx.stroke();
      if (p.behind) ctx.setLineDash([]);

      const tri = big ? 5 : small ? 3.6 : 4.2;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - 1.5);
      ctx.lineTo(s.x + tri, s.y - 1.5 + tri * 1.5);
      ctx.lineTo(s.x - tri, s.y - 1.5 + tri * 1.5);
      ctx.closePath();
      if (small && !isSel) {
        ctx.strokeStyle = INK + '0.55)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else {
        ctx.fillStyle = accent;
        ctx.strokeStyle = INK + '0.6)';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
      }

      const nameY = box.y + nameSize;
      const subY = nameY + subSize + 3;
      setFont(ctx, 700, nameSize, F_UI, 'semi-condensed');
      setTracking(ctx, 0.07);
      haloText(ctx, name, lx, nameY, accent, big ? 5 : 4);
      setTracking(ctx, 0);
      setFont(ctx, 500, subSize, F_MONO, 'condensed');
      haloText(ctx, sub, lx, subY, isSel ? SNOW + '0.95)' : 'rgba(222,226,218,0.88)', 3.5);

      if (isSel) {
        ctx.fillStyle = ALPEN + '0.95)';
        roundRect(ctx, lx - Math.min(wName, bw) / 2, subY + 4, Math.min(wName, bw), 2, 1);
        ctx.fill();
      }
    }
    setTracking(ctx, 0);
    return hits;
  }

  /**
   * Towns and the names on the water. Lettered the way a map letters them:
   * settlements upright over a dot, larger the more important; islands,
   * fjords and sounds in italic, in the colour of water. They come after the
   * summits and your own points and give way to both; the farther ones fade
   * a little, as the land does.
   */
  _drawPlaces(ctx, P, w, h, placed, settings = {}) {
    const hits = [];
    const floor = h - this.insets.bottom;
    const reach = this.horizon?.maxDist ?? 50000;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const p of this.places) {                    // best first
      if (!placeShown(p.kind, settings)) continue;
      const s = P(dirFromAzEl(p.az, p.angle));
      if (!s || s.x < 0 || s.x > w || s.y < -20 || s.y > h + 20) continue;

      const sel = this.selectedPlaceId === p.id;
      const st = PLACE_STYLE[p.kind] ?? PLACE_STYLE.village;
      setFont(ctx, st.weight, st.size, F_UI, 'normal', st.italic ? 'italic' : '');
      setTracking(ctx, st.track);
      const tw = ctx.measureText(p.name).width;
      const cx = s.x;          // straight over its place, never pushed aside, as a summit's
      // Seen from the water everything stands on one line, the horizon: a
      // name that would land on another one's moves up a row (two at most)
      // on a short leader, rather than drop out. Row 0: on a dot the name
      // sits just above it; water has no dot, and its name is centred on
      // the spot itself.
      let box = null, baseY = 0, tier = 0;
      for (; tier < 3 && !box; tier++) {
        const y0 = st.dot ? s.y - st.dot - 4 : tier ? s.y - 6 : s.y + st.size * 0.35;
        const by = y0 - tier * (st.size + 9);
        const b = { x: cx - tw / 2 - 3, y: by - st.size - 1, w: tw + 6, h: st.size + 5 };
        if (b.y < 6 || by > floor - 4) break;
        if (sel || !placed.some(o => overlaps(b, o))) { box = b; baseY = by; }
      }
      if (!box) continue;
      tier--;
      placed.push(box);
      hits.push({ place: p, x: s.x, y: s.y, box });

      const fade = sel ? 1 : 1 - 0.3 * Math.min(1, p.dist / reach);
      const tone = sel ? ALPEN + '1)' : (st.sea ? GLACIER : LAMP) + (fade * st.alpha).toFixed(2) + ')';

      if (tier > 0) {
        // the leader, and for water (which has no dot) a pinpoint to hang it on
        ctx.strokeStyle = (st.sea ? GLACIER : LAMP) + '0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - (st.dot || 1.5) - 1);
        ctx.lineTo(cx, box.y + box.h + 1);
        ctx.stroke();
        if (!st.dot) {
          ctx.fillStyle = tone;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (st.dot) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, st.dot, 0, Math.PI * 2);
        if (st.ring) {
          ctx.strokeStyle = INK + '0.55)';
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.strokeStyle = tone;
          ctx.lineWidth = 1.3;
          ctx.stroke();
        } else {
          ctx.fillStyle = tone;
          ctx.strokeStyle = INK + '0.7)';
          ctx.lineWidth = 1.2;
          ctx.fill();
          ctx.stroke();
        }
      }

      setFont(ctx, st.weight, st.size, F_UI, 'normal', st.italic ? 'italic' : '');
      setTracking(ctx, st.track);
      haloText(ctx, p.name, cx, baseY, tone, 4);
      if (sel) {
        ctx.fillStyle = ALPEN + '0.95)';
        roundRect(ctx, cx - tw / 2, baseY + 3, tw, 2, 1);
        ctx.fill();
      }
    }
    setTracking(ctx, 0);
    return hits;
  }

  /**
   * The sun: today's track across the sky, and where it is now.
   *
   * The arc is drawn solid while the sun is clear of the terrain and faint
   * where the ridges hide it, so you can see at a glance how much of the day
   * reaches the spot you are standing on. The crossing points are marked with
   * the times the sun actually appears and disappears behind the skyline,
   * which in a valley is nothing like the almanac's.
   */
  _drawSun(ctx, P, w, h) {
    const { position, path, events } = this.sun;

    if (path?.length) {
      ctx.lineCap = 'round';
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const pa = P(dirFromAzEl(a.azimuth, a.apparent));
        const pb = P(dirFromAzEl(b.azimuth, b.apparent));
        if (!pa || !pb) continue;
        const lit = (a.apparent > a.terrain) && (b.apparent > b.terrain);
        ctx.strokeStyle = lit ? SUN_GOLD + '0.85)' : SUN_DIM;
        ctx.lineWidth = lit ? 2 : 1.2;
        if (!lit) ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Hour ticks along the track.
      ctx.textAlign = 'center';
      setFont(ctx, 600, 9.5, F_MONO, 'condensed');
      for (const s of path) {
        if (s.minutes % 120 !== 0 || s.apparent < s.terrain - 1) continue;
        const p = P(dirFromAzEl(s.azimuth, s.apparent));
        if (!p || p.x < 10 || p.x > w - 10) continue;
        ctx.fillStyle = SUN_GOLD + '0.8)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        const label = String(s.time.getHours()).padStart(2, '0');
        haloText(ctx, label, p.x, p.y - 7, SUN_GOLD + '0.95)', 3);
      }

      // Where the sun meets the skyline, with the real times.
      for (const [when, az, tag] of [[events?.rise, events?.riseAzimuth, '↑'],
                                     [events?.set, events?.setAzimuth, '↓']]) {
        if (!when || az == null) continue;
        const p = P(dirFromAzEl(az, horizonAngleOf(this.horizon, az)));
        if (!p) continue;
        ctx.strokeStyle = SUN_GOLD + '0.9)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
        ctx.stroke();
        const t = `${tag} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
        setFont(ctx, 600, 11, F_MONO, 'condensed');
        haloText(ctx, t, p.x, p.y - 11, SUN_GOLD + '1)', 4);
      }
    }

    // The disc itself, dimmed when terrain is in the way.
    if (position) {
      const el = position.elevation + position.refraction;
      const p = P(dirFromAzEl(position.azimuth, el));
      if (p) {
        const hidden = this.horizon && el < horizonAngleOf(this.horizon, position.azimuth);
        const r = 9;
        if (!hidden) {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 4);
          g.addColorStop(0, SUN_GOLD + '0.65)');
          g.addColorStop(1, SUN_GOLD + '0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r * 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        if (hidden) {
          ctx.strokeStyle = SUN_DIM;
          ctx.lineWidth = 1.6;
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = SUN_GOLD + '0.95)';
          ctx.fill();
        }
      }
    }
  }

  /**
   * The moon: today's track in silver, faint where the terrain hides it, with
   * the times it clears the skyline and goes behind it; and the disc itself
   * where it is now, lit as much as it is and on the side the sun lights —
   * so the real moon over the camera picture should sit on it.
   */
  _drawMoon(ctx, P, w, h) {
    const { position, day } = this.moon;
    const path = day?.path;
    if (path?.length) {
      ctx.lineCap = 'round';
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const pa = P(dirFromAzEl(a.azimuth, a.apparent)), pb = P(dirFromAzEl(b.azimuth, b.apparent));
        if (!pa || !pb || Math.hypot(pb.x - pa.x, pb.y - pa.y) > w) continue;
        const up = a.apparent > a.terrain && b.apparent > b.terrain;
        ctx.strokeStyle = MOON_INK + (up ? '0.55)' : '0.22)');
        ctx.lineWidth = up ? 1.5 : 1;
        ctx.setLineDash(up ? [1, 4] : [1, 6]);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      setFont(ctx, 600, 10.5, F_MONO, 'condensed');
      ctx.textAlign = 'center';
      for (const [when, az, tag] of [[day.rise, day.riseAzimuth, '↑'], [day.set, day.setAzimuth, '↓']]) {
        if (!when || az == null) continue;
        const p = P(dirFromAzEl(az, horizonAngleOf(this.horizon, az)));
        if (!p) continue;
        ctx.strokeStyle = MOON_INK + '0.8)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        haloText(ctx, `☾${tag} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`, p.x, p.y - 10, MOON_INK + '0.95)', 4);
      }
    }
    if (position) {
      const p = P(dirFromAzEl(position.azimuth, position.apparent));
      if (!p) return;
      const hidden = this.horizon && position.apparent < horizonAngleOf(this.horizon, position.azimuth);
      // the way up the sky at the moon, on screen: toward a point a little higher
      const q = P(dirFromAzEl(position.azimuth, position.apparent + 1));
      const upAng = q ? Math.atan2(q.y - p.y, q.x - p.x) : -Math.PI / 2;
      drawMoonDisc(ctx, p.x, p.y, 8, position.fraction, upAng, position.limbDeg, hidden);
    }
  }

  /**
   * A sun or moon Align saw but did not take by itself (autoalign.js offerSky): a pulsing ring where the camera saw
   * it, kept with its bearing as the phone moves, and "possible moon found — tap to align". Returns where each was
   * drawn ({ x, y, r, i, label: { x, y, hw, hh } }) for the tap.
   */
  _drawSkyAsk(ctx, basis, focal, w, h) {
    const ask = this.skyAsk, now = performance.now(), age = now - ask.at, hits = [];
    ask.drawnAt = now;
    if (age > 8000) return hits;
    // seen with the corrections then; a drag since (dYaw, dPitch, set by the frame loop) moves the drawn world
    // under it — turned and tilted along, it stays on the moon in the picture
    const dYaw = ask.dYaw ?? 0, dPitch = ask.dPitch ?? 0;
    const alpha = age > 6500 ? Math.max(0, (8000 - age) / 1500) : 1, pulse = 0.5 + 0.5 * Math.sin(now / 260);
    ctx.save();
    ctx.globalAlpha = alpha;
    setFont(ctx, 650, 12, F_MONO, 'condensed');
    ctx.textAlign = 'center';
    ask.items.forEach((it, i) => {
      const az = it.az - dYaw, el = it.el + dPitch;
      const p = projectDir(dirFromAzEl(az, el), basis, focal, w, h);
      if (!p || p.x < -40 || p.x > w + 40 || p.y < -40 || p.y > h + 40) return;
      const q = projectDir(dirFromAzEl(az, el + Math.max(0.3, it.r ?? 0.3)), basis, focal, w, h);
      const rr = Math.max(14, q ? Math.hypot(q.x - p.x, q.y - p.y) + 8 : 14);
      ctx.strokeStyle = `rgba(255,236,170,${(0.55 + 0.4 * pulse).toFixed(2)})`;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, rr + 3 * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      const word = ask.kind === 'moon' ? 'moon' : 'sun';
      const l1 = ask.items.length > 1 ? `possible ${word} ${i + 1}` : `possible ${word} found`, l2 = 'tap to align';
      // under the ring, kept on the screen (above it, near the bottom)
      setFont(ctx, 650, 12, F_MONO, 'condensed');
      const half = ctx.measureText(l1).width / 2 + 6;
      const tx = Math.min(Math.max(p.x, half), w - half);
      const below = p.y + rr + 34 < h - 8, ty = below ? p.y + rr + 18 : p.y - rr - 22;
      haloText(ctx, l1, tx, ty, 'rgba(255,240,190,0.98)', 5);
      setFont(ctx, 500, 11, F_MONO, 'condensed');
      haloText(ctx, l2, tx, ty + 14, 'rgba(255,240,190,0.85)', 4);
      // (the words can be tapped too)
      hits.push({ x: p.x, y: p.y, r: rr, i, label: { x: tx, y: ty + 3, hw: half, hh: 16 } });
    });
    ctx.restore();
    return hits;
  }

  /**
   * Points of interest: the marks you put on the landscape yourself.
   *
   * Drawn in mint rather than the terrain's amber or the summits' white, so
   * at a glance it is obvious which labels are measured from data and which
   * are yours. Only points whose ground is visible from here reach this
   * function at all — the filtering happens in poi.js, on the same occlusion
   * rule as everything else.
   */
  _drawPois(ctx, P, w, h, placed) {
    const hits = [];
    if (!this.pois.length) return hits;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const p of this.pois) {
      const s = P(dirFromAzEl(p.az, p.angle));
      if (!s || s.x < -40 || s.x > w + 40 || s.y < -30 || s.y > h + 30) continue;
      hits.push({ poi: p, x: s.x, y: s.y });

      const sel = this.selectedPoiId === p.id;
      const water = p.kind === 'water';
      const title = p.title || 'Untitled';

      // Water is lettered in italic, the way maps have always done it.
      setFont(ctx, 600, 12.5, F_UI, 'normal', water ? 'italic' : '');
      const tw = ctx.measureText(title).width;
      const chipH = 23;
      const chipW = tw + 33 + (p.note ? 9 : 0);

      // The chip sits beside the mark, flipping left near the right edge.
      const CHROME = 66;
      let cx = s.x + 12;
      if (cx + chipW > w - CHROME) cx = s.x - 12 - chipW;
      cx = clamp(cx, 6, Math.max(6, w - CHROME - chipW));
      const floor = h - this.insets.bottom;
      const cy = clamp(s.y - chipH / 2, 6, Math.max(6, floor - chipH - 6));

      const box = { x: cx, y: cy, w: chipW, h: chipH };
      const clash = placed.some(o =>
        box.x < o.x + o.w && box.x + box.w > o.x &&
        box.y < o.y + o.h && box.y + box.h > o.y);
      const showChip = sel || !clash;
      if (showChip) placed.push(box);

      // The mark itself: a small diamond on the exact spot.
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = POI + '1)';
      ctx.strokeStyle = INK + '0.8)';
      ctx.lineWidth = 1.3;
      const r = sel ? 6 : 4.6;
      ctx.beginPath();
      ctx.rect(-r, -r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      if (!showChip) continue;

      // tether from the mark to its chip
      ctx.strokeStyle = POI + '0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x + (cx > s.x ? 6 : -6), s.y);
      ctx.lineTo(cx > s.x ? cx : cx + chipW, clamp(s.y, cy + 4, cy + chipH - 4));
      ctx.stroke();

      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = sel ? POI + '1)' : 'rgba(18,21,24,0.82)';
      roundRect(ctx, box.x, box.y, box.w, box.h, 7);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = POI + (sel ? '1)' : '0.6)');
      ctx.lineWidth = 1;
      roundRect(ctx, box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1, 6.5);
      ctx.stroke();

      const ink = sel ? '#1d2208' : null;
      drawKind(ctx, p.kind, box.x + 12, box.y + chipH / 2, 13, ink ?? POI + '1)');
      setFont(ctx, 600, 12.5, F_UI, 'normal', water ? 'italic' : '');
      ctx.fillStyle = ink ?? SNOW + '0.97)';
      ctx.fillText(title, box.x + 23, box.y + 15.5);

      if (p.note) {
        // A dot on the chip means there is more to read than the title.
        ctx.fillStyle = ink ? 'rgba(29,34,8,0.65)' : POI + '0.85)';
        ctx.beginPath();
        ctx.arc(box.x + box.w - 9, box.y + chipH / 2, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return hits;
  }

  // ----- instruments ---------------------------------------------------------------

  /**
   * Compass ribbon, anchored to the world.
   *
   * Ticks are projected on the meridian of each azimuth, so they sit exactly
   * above the terrain that bears that direction and tilt correctly when the
   * phone is rolled. The ribbon rides the true horizon (elevation 0); when
   * you aim steeply up or down and the horizon leaves the frame, it pins to
   * a fixed angle below/above the aim and goes dashed — still exact in
   * azimuth, just no longer sitting on the horizon.
   */
  _drawCompass(ctx, w, h, P, heading, pitch, hfov) {
    const limit = Math.min(26, hfov * 0.36);
    const eComp = clamp(0, pitch - limit, pitch + limit);
    const pinned = Math.abs(eComp) > 0.05;
    const span = Math.min(90, hfov / 2 + 16);

    const ticks = [];
    const first = Math.ceil((heading - span) / 5) * 5;
    for (let az = first; az <= heading + span; az += 5) {
      const base = P(dirFromAzEl(az, eComp));
      const up = P(dirFromAzEl(az, eComp + 1.2));
      if (!base || !up) continue;
      let ux = up.x - base.x, uy = up.y - base.y;
      const L = Math.hypot(ux, uy) || 1;
      ticks.push({ az: wrap360(az), x: base.x, y: base.y, ux: ux / L, uy: uy / L });
    }
    if (ticks.length < 2) return;

    // The ribbon: solid when it is the true horizon, dashed when it has been
    // pinned to the edge of the view because you are looking steeply.
    ctx.save();
    ctx.setLineDash(pinned ? [4, 6] : []);
    ctx.strokeStyle = INK + '0.28)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ticks[0].x, ticks[0].y);
    for (const t of ticks) ctx.lineTo(t.x, t.y);
    ctx.stroke();
    ctx.strokeStyle = SNOW + (pinned ? '0.32)' : '0.5)');
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    const a0 = ticks[0], a1 = ticks[ticks.length - 1];
    let rot = Math.atan2(a1.y - a0.y, a1.x - a0.x);
    if (Math.cos(rot) < 0) rot += Math.PI;

    const CARD = { 0: 'N', 90: 'E', 180: 'S', 270: 'W', 45: 'NE', 135: 'SE', 225: 'SW', 315: 'NW' };
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (const t of ticks) {
      const d = Math.round(t.az);
      const major = d % 45 === 0, mid = d % 15 === 0;
      const len = major ? 11 : mid ? 7 : 4;
      ctx.strokeStyle = major
        ? (d === 0 ? ALPEN + '1)' : SNOW + '0.92)')
        : SNOW + (mid ? '0.6)' : '0.34)');
      ctx.lineWidth = major ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(t.x, t.y);
      ctx.lineTo(t.x - t.ux * len, t.y - t.uy * len);
      ctx.stroke();

      let label = null, cardinal = false;
      if (major) { label = CARD[d]; cardinal = d % 90 === 0; }
      else if (d % 30 === 0) label = String(d);
      if (!label) continue;

      ctx.save();
      ctx.translate(t.x - t.ux * (len + 6), t.y - t.uy * (len + 6));
      ctx.rotate(rot);
      if (major) {
        setFont(ctx, 700, cardinal ? 13.5 : 11, F_UI, 'semi-condensed');
        setTracking(ctx, 0.06);
        haloText(ctx, label, 0, 0, d === 0 ? ALPEN + '1)' : SNOW + (cardinal ? '0.97)' : '0.85)'), 4);
        setTracking(ctx, 0);
      } else {
        setFont(ctx, 600, 9.5, F_MONO, 'condensed');
        haloText(ctx, label, 0, 0, 'rgba(236,238,232,0.88)', 2.2, 'rgba(6,8,11,0.55)');
      }
      ctx.restore();
    }
  }

  /**
   * Pitch ladder: elevation-angle ticks on a real meridian near the left
   * edge. Because it is projected like everything else, it tilts with roll
   * and tells you how high above the horizontal you are actually aiming.
   */
  _drawLadder(ctx, w, h, P, heading, pitch, hfov, placed = []) {
    const azLad = heading - hfov * 0.39;
    const lo = Math.max(-80, Math.round((pitch - 24) / 5) * 5);
    const hi = Math.min(85, Math.round((pitch + 24) / 5) * 5);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let e = lo; e <= hi; e += 5) {
      const base = P(dirFromAzEl(azLad, e));
      const side = P(dirFromAzEl(azLad + 1.2, e));
      if (!base || !side) continue;
      if (base.x < -40 || base.x > w + 40 || base.y < -20 || base.y > h + 20) continue;
      let sx = side.x - base.x, sy = side.y - base.y;
      const L = Math.hypot(sx, sy) || 1;
      sx /= L; sy /= L;

      const zero = e === 0, major = e % 10 === 0;
      const len = zero ? 24 : major ? 14 : 7;
      ctx.strokeStyle = zero ? ALPEN + '0.95)' : SNOW + (major ? '0.6)' : '0.32)');
      ctx.lineWidth = zero ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(base.x + sx * len, base.y + sy * len);
      ctx.stroke();

      if (!major) continue;
      if (base.y > h - this.insets.bottom - 6) continue;   // under the chrome
      // A summit's name outranks a scale figure: skip the figure under it.
      const tx = base.x + sx * (len + 5), ty = base.y + sy * (len + 5);
      if (placed.some(o => tx < o.x + o.w && tx + 34 > o.x && ty - 7 < o.y + o.h && ty + 7 > o.y)) continue;
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(Math.atan2(sy, sx));
      setFont(ctx, 600, 9.5, F_MONO, 'condensed');
      haloText(ctx, `${e > 0 ? '+' : e < 0 ? '−' : ''}${Math.abs(e)}°`, 0, 0,
        zero ? ALPEN + '1)' : 'rgba(236,238,232,0.9)', 2.2, 'rgba(6,8,11,0.55)');
      ctx.restore();
    }
    ctx.textBaseline = 'alphabetic';
  }

  /** Legend making the distance colour-grading readable. */
  _drawLegend(ctx, w, h) {
    const H = this.horizon;
    const bw = 92, bh = 4;
    const x = 16, y = h - this.insets.bottom - 22;
    const g = ctx.createLinearGradient(x, 0, x + bw, 0);
    for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, distColor((i / 8) * H.maxDist, H.maxDist, 1));
    ctx.fillStyle = INK + '0.5)';
    roundRect(ctx, x - 8, y - 15, bw + 16, bh + 24, 9);
    ctx.fill();
    ctx.fillStyle = g;
    roundRect(ctx, x, y, bw, bh, 2);
    ctx.fill();
    setFont(ctx, 500, 9, F_MONO, 'condensed');
    ctx.fillStyle = 'rgba(222,226,218,0.85)';
    ctx.textAlign = 'left';
    ctx.fillText('near', x, y - 5);
    ctx.textAlign = 'right';
    ctx.fillText(fmtDist(H.maxDist), x + bw, y - 5);
  }

  /**
   * Aircraft and ships, where they are right now.
   *
   * Each gets the silhouette people recognise at a glance — an aircraft seen
   * from below, a ship from the side — turned the way it is moving across
   * the screen, which is worked out by projecting where it will be in half a
   * minute. One that terrain hides is drawn as a faint outline without a
   * label: something is behind that ridge, and will come out from it.
   * Labels give way to summit names and your own points.
   */
  /**
   * The line each aircraft or ship leaves behind: the positions reported
   * since the view opened, joined to where it is now. Each point was placed
   * with the target's own rule (traffic.js), so a stretch that went behind
   * a ridge is dashed exactly as a hidden icon is. The selected one is
   * drawn firmer.
   */
  _drawTrails(ctx, P, w, traffic = this.traffic) {
    for (const it of traffic) {
      if (!it.trail?.length) continue;
      const pts = it.trail.map(q => {
        const s = P(dirFromAzEl(q.az, q.angle));
        return s && { x: s.x, y: s.y, hidden: q.hidden };
      });
      const head = P(dirFromAzEl(it.az, it.angle));
      pts.push(head && { x: head.x, y: head.y, hidden: it.hidden });
      const sel = this.selectedTrafficId === it.id;
      strokeTrail(ctx, pts, {
        rgb: trafficRGB(it), top: sel || it.whole ? 0.95 : 0.8, width: sel || it.whole ? 2.2 : 1.7, maxJump: w * 0.9,
        floor: it.whole ? 0.45 : 0.1,
      });
    }
  }

  /**
   * What Align sees (Settings → Experimental): the line it found between sky
   * and land in its latest picture — green where it took it for land, amber
   * dashes where for trees — and, in light blue, the terrain's inner outlines
   * it matched there. It fades out after a few seconds (the picture
   * was taken with the phone held still; it does not follow a turn).
   */
  _drawAlignSeen(ctx, basis, focal, w, h) {
    // All of it stays on the land as the phone moves: each piece is kept with the way the phone pointed when its
    // picture was taken, and drawn the way it points now.
    const now = performance.now();
    const fade = (age, from, to) => (age > from ? Math.max(0, (to - age) / (to - from)) : 1);
    // the sky model's answer: a tint over the whole picture, turned and moved to where that picture now lies
    const mk = this.alignMask, mAge = mk ? now - mk.at : Infinity;
    if (mAge < 3000 && mk.basis) {
      const f = mk.basis.f, u = mk.basis.u;
      const c = projectDir(f, basis, focal, w, h);
      const up = projectDir({ x: f.x + 0.05 * u.x, y: f.y + 0.05 * u.y, z: f.z + 0.05 * u.z }, basis, focal, w, h);
      if (c && up) {
        const km = mk.focal && focal ? focal / mk.focal : 1;
        ctx.save();
        ctx.globalAlpha = fade(mAge, 2000, 3000);
        ctx.imageSmoothingEnabled = true;
        ctx.translate(c.x, c.y);
        ctx.rotate(Math.atan2(up.x - c.x, c.y - up.y));
        ctx.drawImage(mk.image, -(w * km) / 2, -(h * km) / 2, w * km, h * km);
        ctx.restore();
      }
    }
    const line = (pts, style, dash, jump) => {
      ctx.beginPath();
      let on = false, py = 0;
      for (const p of pts) {
        if (!p) { on = false; continue; }
        if (on && Math.abs(p.y - py) <= jump) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
        on = true; py = p.y;
      }
      ctx.strokeStyle = style;
      ctx.setLineDash(dash);
      ctx.stroke();
    };
    const P = (az, el) => (Number.isFinite(az) && Number.isFinite(el) ? projectDir(dirFromAzEl(az, el), basis, focal, w, h) : null);
    ctx.save();
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // where the sky model sees the sky meet the land (sees.js): green on mountains, amber dashes on low land, pink dots
    // over any terrain (a cloud's edge, something near); nothing where it is unsure
    const sv = this.alignSees, sAge = sv ? now - sv.at : Infinity;
    if (sAge < 3500) {
      ctx.globalAlpha = fade(sAge, 2500, 3500);
      const pts = sv.dirs.map(d => (d ? { ...P(d.az, d.el), kind: d.kind } : null)).map(p => (p && Number.isFinite(p.x) ? p : null));
      for (const [kind, style, dash] of [['mountain', 'rgba(118,232,128,0.95)', []], ['low', 'rgba(255,176,64,0.92)', [4, 4]], ['high', 'rgba(255,120,190,0.9)', [1, 5]]]) {
        line(pts.map(p => (p && p.kind === kind ? p : null)), style, dash, 14);
      }
    } else {
      // with the model off: the line Align read on its last look, trees in amber dashes
      const seen = this.alignSeen, age = seen ? now - seen.at : Infinity;
      if (age < 3000) {
        ctx.globalAlpha = fade(age, 2000, 3000);
        const k = seen.focal && focal ? focal / seen.focal : 1;
        const pts = seen.pts.map(p => (p ? { ...(P(p.az, p.el) ?? { x: w / 2 + (p.x - w / 2) * k, y: h / 2 + (p.y - h / 2) * k }), tree: p.tree } : null));
        for (const tree of [false, true]) {
          line(pts.map(p => (p && p.tree === tree ? p : null)), tree ? 'rgba(255,176,64,0.92)' : 'rgba(118,232,128,0.95)', tree ? [3, 4] : [], 10 * Math.max(1, k));
        }
      }
    }
    // the sun or the moon where Align saw it in its last picture (celestial.js): a white ring as wide as it
    // looked, on the land's frame — on the drawn disc when the view is right
    const sk = this.alignSky, skAge = sk ? now - sk.at : Infinity;
    if (skAge < 3500) {
      const p = P(sk.az, sk.el), q = P(sk.az, sk.el + Math.max(0.3, sk.r));
      if (p && Number.isFinite(p.x)) {
        ctx.globalAlpha = fade(skAge, 2500, 3500);
        const rr = q ? Math.max(6, Math.hypot(q.x - p.x, q.y - p.y)) : 8;
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rr + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        setFont(ctx, 600, 10.5, F_MONO, 'condensed');
        ctx.textAlign = 'center';
        haloText(ctx, `${sk.kind} seen`, p.x, p.y + rr + 16, 'rgba(255,255,255,0.95)', 4);
      }
    }
    // the terrain's inner outlines Align matched in its last picture (outlines.js), in light blue: one stroke
    // along each outline's run of neighbouring columns
    const ol = this.alignOutlines, oAge = ol ? now - ol.at : Infinity;
    if (oAge < 3500) {
      ctx.globalAlpha = fade(oAge, 2500, 3500);
      const pts = [];
      let prev = null;
      for (const q of ol.pts) {
        if (prev && (q.c !== prev.c || q.x - prev.x > 2)) pts.push(null);
        const p = P(q.az, q.el);
        pts.push(p && Number.isFinite(p.x) ? p : null);
        prev = q;
      }
      ctx.lineWidth = 2.5;
      line(pts, 'rgba(120,205,255,0.95)', [], 12);
    }
    ctx.restore();
  }

  /**
   * Side notes: for what lies outside the frame, a pointer on the screen's
   * edge, aimed the way to turn, carrying its icon, name and distance — so
   * what the maps show around you can be found through the camera too.
   * `notes` come best first ({ id, az, angle, dist, title, hidden, sel,
   * tone, icon(ctx, spot) drawn about the origin, ...rest for the tap });
   * at most `max` of them, never two on top of each other (`taken`, shared
   * by every kind of note in a frame), and never over a label already
   * placed — except the chosen one. Kept clear of the readout, the buttons
   * on the right, the compass map and the dock.
   * Returns tap targets: { ...note, x, y, rect }.
   */
  _drawEdgeNotes(ctx, basis, focal, w, h, placed, notes, { max = 6, taken = [] } = {}) {
    const hits = [];
    if (!notes.length) return hits;
    const box = { left: 12, right: w - 66, top: 96, bottom: h - 206 };
    if (box.right - box.left < 140 || box.bottom - box.top < 120) return hits;
    const dot = (d, v) => d.x * v.x + d.y * v.y + d.z * v.z;
    const out = [];
    for (const n of notes) {
      const d = dirFromAzEl(n.az, n.angle);
      const cx = dot(d, basis.r), cy = dot(d, basis.u), cz = dot(d, basis.f);
      if (cz > 0.05) {
        const x = w / 2 + (cx / cz) * focal, y = h / 2 - (cy / cz) * focal;
        if (x >= 0 && x <= w && y >= 0 && y <= h) continue;          // in the frame: it has its own mark
      }
      out.push({ n, cx, cy, cz });
    }

    const hitsAny = (list, r, pad) => list.some(q => r.x < q.x + q.w + pad && q.x < r.x + r.w + pad && r.y < q.y + q.h + pad && q.y < r.y + r.h + pad);
    let mine = false;          // the chosen one may sit over a label
    const overlaps = (r) => hitsAny(taken, r, 4) || (!mine && hitsAny(placed, r, 2));
    ctx.save();
    ctx.textBaseline = 'middle';
    for (const o of out) {
      if (hits.length >= max) break;
      const n = o.n, isSel = !!n.sel;
      mine = isSel;
      const spot = edgeSpot(o.cx, o.cy, o.cz, box, w, h);
      const name = n.title.length > 11 ? `${n.title.slice(0, 10)}…` : n.title;
      const dist = n.distText ?? fmtDist(n.dist);
      ctx.font = `600 11.5px ${F_UI}`;
      const nameW = ctx.measureText(name).width;
      ctx.font = `500 10px ${F_MONO}`;
      const distW = ctx.measureText(dist).width;
      const cw = Math.ceil(8 + 16 + 6 + nameW + 6 + distW + 9), ch = 26;
      // Which edge it sits on decides which side of the chip faces out.
      const side = Math.abs(spot.x - box.right) < 0.5 ? 'r' : Math.abs(spot.x - box.left) < 0.5 ? 'l'
        : Math.abs(spot.y - box.top) < 0.5 ? 't' : 'b';
      const gap = 11;
      let x = side === 'r' ? spot.x - gap - cw : side === 'l' ? spot.x + gap : spot.x - cw / 2;
      let y = side === 't' ? spot.y + gap : side === 'b' ? spot.y - gap - ch : spot.y - ch / 2;
      x = clamp(x, box.left, box.right - cw);
      y = clamp(y, box.top, box.bottom - ch);
      let rect = { x, y, w: cw, h: ch };
      if (overlaps(rect)) {
        // Slide along the edge for room; give up after a few tries.
        const along = side === 'r' || side === 'l';
        let slot = null;
        for (const k of [1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
          const r = along
            ? { ...rect, y: clamp(y + k * (ch + 6), box.top, box.bottom - ch) }
            : { ...rect, x: clamp(x + k * (cw + 6), box.left, box.right - cw) };
          if (!overlaps(r)) { slot = r; break; }
        }
        if (!slot) continue;
        rect = slot;
      }
      taken.push(rect);

      const tone = isSel ? ALPEN : n.tone;
      const fade = n.hidden && !isSel ? 0.62 : 1;
      ctx.globalAlpha = fade;
      // the pointer: a small arrowhead at the edge, aimed the way to turn —
      // beside its own chip, even when the chip has slid along the edge
      // for room, so it is never taken for its neighbour's
      const sideways = side === 'l' || side === 'r';
      const ax = sideways ? clamp(spot.x, rect.x - gap + 2, rect.x + rect.w + gap - 2) : clamp(spot.x, rect.x + 8, rect.x + rect.w - 8);
      const ay = sideways ? clamp(spot.y, rect.y + 7, rect.y + rect.h - 7) : clamp(spot.y, rect.y - gap + 2, rect.y + rect.h + gap - 2);
      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(Math.atan2(spot.dy, spot.dx));
      ctx.beginPath();
      ctx.moveTo(4, 0); ctx.lineTo(-5, -5.5); ctx.lineTo(-2.5, 0); ctx.lineTo(-5, 5.5);
      ctx.closePath();
      ctx.fillStyle = `${tone}0.95)`;
      ctx.strokeStyle = `${INK}0.7)`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fill();
      ctx.restore();
      // the chip
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 13);
      ctx.fillStyle = `${INK}0.74)`;
      ctx.fill();
      ctx.lineWidth = isSel ? 1.6 : 1;
      ctx.strokeStyle = `${tone}${isSel ? 0.9 : 0.5})`;
      if (n.hidden) ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      // its icon
      ctx.save();
      ctx.translate(rect.x + 8 + 8, rect.y + ch / 2);
      n.icon(ctx, spot, tone);
      ctx.restore();
      // name and distance
      ctx.textAlign = 'left';
      ctx.font = `600 11.5px ${F_UI}`;
      ctx.fillStyle = `${SNOW}0.97)`;
      ctx.fillText(name, rect.x + 8 + 16 + 6, rect.y + ch / 2 + 0.5);
      ctx.font = `500 10px ${F_MONO}`;
      ctx.fillStyle = `${SNOW}0.7)`;
      ctx.fillText(dist, rect.x + 8 + 16 + 6 + nameW + 6, rect.y + ch / 2 + 0.5);
      ctx.globalAlpha = 1;
      hits.push({ ...n, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, rect });
    }
    ctx.restore();
    return hits;
  }

  /**
   * Aircraft and ships outside the frame (side notes): the chosen one first,
   * then what can be seen before what is hidden, nearest first. Returns
   * tap targets: { item, x, y, rect }.
   */
  _drawTrafficEdges(ctx, basis, focal, w, h, placed = [], taken = [], traffic = this.traffic) {
    const sel = this.selectedTrafficId;
    const list = [...traffic]
      .sort((a, b) => (b.id === sel) - (a.id === sel) || a.hidden - b.hidden || a.dist - b.dist)
      .map(it => ({
        id: it.id, item: it, az: it.az, angle: it.angle, dist: it.dist, hidden: it.hidden,
        title: trafficTitle(it), sel: it.id === sel,
        tone: it.kind === 'vessel' ? GLACIER : it.emergency ? 'rgba(255,124,110,' : SNOW,
        icon: (c, spot, tone) => {
          // its icon, pointing the way too (a ship stays upright, bow that way)
          c.scale(0.66, 0.66);
          if (it.kind === 'vessel') {
            if (spot.dx < 0) c.scale(-1, 1);
            traceShip(c);
          } else {
            c.rotate(Math.atan2(spot.dy, spot.dx));
            if (it.category === 'A7') traceHeli(c); else tracePlane(c);
          }
          c.fillStyle = `${tone}1)`;
          c.fill();
        },
      }));
    return this._drawEdgeNotes(ctx, basis, focal, w, h, placed, list, { max: 6, taken });
  }

  /**
   * Summits, islands, towns and your own points outside the frame (side
   * notes for names): the chosen one first, then your points, the summits
   * highest first, towns and the main islands, the water, and the rest,
   * nearest first. Each kind only while it is shown. Returns tap targets:
   * { kind: 'peak' | 'place' | 'poi', item, x, y, rect }.
   */
  _drawNameEdges(ctx, basis, focal, w, h, placed = [], taken = [], settings = {}) {
    const notes = [];
    const add = (kind, item, title, tier, order, tone, icon, sel) => {
      if (!title || !Number.isFinite(item.az) || !Number.isFinite(item.angle)) return;
      notes.push({ kind, id: item.id, item, az: item.az, angle: item.angle, dist: item.dist, hidden: item.visible === false || item.status === 'hidden',
        title, tier: sel ? -1 : tier, order, tone, icon, sel });
    };
    const peakIcon = (open) => (c, spot, tone) => {
      c.beginPath(); c.moveTo(0, -6); c.lineTo(6.2, 4.8); c.lineTo(-6.2, 4.8); c.closePath();
      if (open) { c.strokeStyle = `${tone}1)`; c.lineWidth = 1.6; c.stroke(); } else { c.fillStyle = `${tone}1)`; c.fill(); }
    };
    const townIcon = (c, spot, tone) => {
      c.beginPath(); c.arc(0, 0, 4.2, 0, Math.PI * 2);
      c.fillStyle = `${tone}1)`; c.fill();
      c.strokeStyle = `${INK}0.8)`; c.lineWidth = 1.2; c.stroke();
    };
    const islandIcon = (c, spot, tone) => {
      c.beginPath(); c.ellipse(0, 1, 6.5, 3.6, -0.25, 0, Math.PI * 2);
      c.fillStyle = `${tone}0.95)`; c.fill();
    };
    const waterIcon = (c, spot, tone) => {
      c.beginPath();
      for (const dy of [-2.5, 2.5]) {
        c.moveTo(-6, dy);
        c.quadraticCurveTo(-3, dy - 3, 0, dy);
        c.quadraticCurveTo(3, dy + 3, 6, dy);
      }
      c.strokeStyle = `${tone}1)`; c.lineWidth = 1.5; c.stroke();
    };
    const poiIcon = (c, spot, tone) => {
      c.rotate(Math.PI / 4);
      c.fillStyle = `${tone}1)`; c.strokeStyle = `${INK}0.85)`; c.lineWidth = 1;
      c.beginPath(); c.rect(-3.8, -3.8, 7.6, 7.6); c.fill(); c.stroke();
    };
    if (settings.showPois !== false) {
      for (const p of this.pois ?? []) add('poi', p, p.title || 'Your point', 1, p.dist, POI, poiIcon, this.selectedPoiId === p.id);
    }
    if (settings.showLabels !== false) {
      for (const p of this.peaks ?? []) {
        if (!p.name) continue;
        const hill = p.kind === 'hill';
        add('peak', p, p.name, hill ? 5 : 2, hill ? p.dist : -(p.ele ?? 0), SNOW, peakIcon(hill), this.selectedId === p.id);
      }
    }
    for (const p of this.places ?? []) {
      if (!placeShown(p.kind, settings)) continue;
      const k = PLACE_KINDS[p.kind] ?? {};
      const sea = k.group === 'sea';
      const tier = p.kind === 'city' || p.kind === 'town' || (p.kind === 'island' && p.isle?.main) ? 3 : k.water ? 4 : 5;
      add('place', p, p.name, tier, p.dist, sea ? GLACIER : LAMP,
        k.water ? waterIcon : sea ? islandIcon : townIcon, this.selectedPlaceId === p.id);
    }
    notes.sort((a, b) => a.tier - b.tier || a.order - b.order);
    return this._drawEdgeNotes(ctx, basis, focal, w, h, placed, notes, { max: 6, taken });
  }

  _drawTraffic(ctx, P, w, h, placed, traffic = this.traffic) {
    const hits = [];
    const H = this.horizon;
    if (!traffic.length || !H) return hits;
    const floor = h - this.insets.bottom;

    for (const it of traffic) {
      const s = P(dirFromAzEl(it.az, it.angle));
      if (!s || s.x < -30 || s.x > w + 30 || s.y < -30 || s.y > h + 30) continue;
      hits.push({ item: it, x: s.x, y: s.y });

      // Direction of travel on screen: project 30 s ahead.
      let dir = null;
      if (it.speed > 0.5 && it.track !== null && it.track !== undefined) {
        const ahead = destPoint(it.pos.lat, it.pos.lon, Math.max(400, it.speed * 30), it.track);
        const d2 = haversine(H.lat, H.lon, ahead.lat, ahead.lon);
        const s2 = P(dirFromAzEl(bearing(H.lat, H.lon, ahead.lat, ahead.lon),
          apparentAngle(it.pos.alt, H.obsElev, d2)));
        if (s2 && Math.hypot(s2.x - s.x, s2.y - s.y) > 1.5) dir = Math.atan2(s2.y - s.y, s2.x - s.x);
      }

      const sel = this.selectedTrafficId === it.id;
      ctx.save();
      ctx.translate(s.x, s.y);
      if (it.kind === 'vessel') {
        if (dir !== null && Math.cos(dir) < -0.05) ctx.scale(-1, 1);   // sailing leftwards
        traceShip(ctx);
      } else {
        ctx.rotate(dir ?? -Math.PI / 2);
        if (it.category === 'A7') traceHeli(ctx); else tracePlane(ctx);
      }
      if (it.hidden) {
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = SNOW + '0.42)';
        ctx.stroke();
      } else {
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = INK + '0.78)';
        ctx.stroke();
        ctx.fillStyle = it.emergency ? 'rgba(255,124,110,1)' : SNOW + '0.98)';
        ctx.fill();
      }
      ctx.restore();

      if (sel) {
        for (const [c, lw] of [[INK + '0.45)', 4], [SNOW + '0.95)', 1.6]]) {
          ctx.strokeStyle = c;
          ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.arc(s.x, s.y, 15, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (it.hidden && !sel) continue;

      // Label: name over a quiet figure — height for aircraft, speed for ships.
      const title = trafficTitle(it);
      const sub = it.kind === 'aircraft'
        ? (it.ground ? 'on the ground' : fmtElev(it.pos.alt))
        : (it.speed > 0.26 ? `${Math.round(it.speed / 0.514444)} kn` : '');
      setFont(ctx, 600, 11.5, F_UI);
      const tw = ctx.measureText(title).width;
      setFont(ctx, 500, 9.5, F_MONO, 'condensed');
      const sw = sub ? ctx.measureText(sub).width : 0;
      const bw = Math.max(tw, sw) + 4, bh = sub ? 26 : 15;
      const gap = sel ? 21 : 14;                 // clear of the selection ring
      let lx = s.x + gap;
      if (lx + bw > w - 66) lx = s.x - gap - bw;
      const ly = clamp(s.y - bh / 2, 6, Math.max(6, floor - bh - 6));
      const box = { x: lx - 2, y: ly, w: bw, h: bh };
      const clash = placed.some(o =>
        box.x < o.x + o.w && box.x + box.w > o.x && box.y < o.y + o.h && box.y + box.h > o.y);
      if (clash && !sel) continue;
      placed.push(box);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      setFont(ctx, 600, 11.5, F_UI);
      haloText(ctx, title, lx, ly + 11, SNOW + '0.97)');
      if (sub) {
        setFont(ctx, 500, 9.5, F_MONO, 'condensed');
        haloText(ctx, sub, lx, ly + 23, 'rgba(206,212,204,0.92)');
      }
    }
    return hits;
  }

  /**
   * The place an open card is about. Summits and points already light up
   * their own labels; a stretch of skyline has no label, so it gets a ring.
   */
  _drawFocus(ctx, P) {
    const f = this.focus;
    if (!f || f.kind !== 'ridge') return;
    const s = P(dirFromAzEl(f.az, f.angle));
    if (!s) return;
    for (const [c, lw, r] of [[INK + '0.45)', 4, 9], [GLACIER + '1)', 1.8, 9]]) {
      ctx.strokeStyle = c;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = GLACIER + '1)';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawCrosshair(ctx, w, h) {
    const cx = w / 2, cy = h / 2;
    if (this.placing) {
      // Armed to drop a point: a lichen reticle, so it is obvious that the
      // next tap writes something rather than selecting something.
      for (const [col, lw] of [[INK + '0.45)', 3.4], [POI + '1)', 1.6]]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.moveTo(cx - 21, cy); ctx.lineTo(cx - 7, cy);
        ctx.moveTo(cx + 7, cy); ctx.lineTo(cx + 21, cy);
        ctx.moveTo(cx, cy - 21); ctx.lineTo(cx, cy - 7);
        ctx.moveTo(cx, cy + 7); ctx.lineTo(cx, cy + 21);
        ctx.stroke();
      }
      ctx.fillStyle = POI + '1)';
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    // A ring broken at the four points of the compass, like a sighting
    // reticle; it takes the colour of whatever it has locked on to: a summit
    // alpenglow, your own point lichen, the skyline and the sea horizon
    // glacier blue, a town lamplight. (The tag beside it says what it is.)
    const tone = this.aimTone ?? (this.selectedPoiId ? 'poi' : this.selectedId != null ? 'peak' : null);
    const toneCol = { peak: ALPEN, poi: POI, ridge: GLACIER, water: GLACIER, place: LAMP, vessel: GLACIER, aircraft: SNOW }[tone];
    const locked = !!toneCol;
    const col = locked ? toneCol + '1)' : SNOW + '0.9)';
    const r = locked ? 10.5 : 8.5;
    const gap = 0.36;
    if (tone === 'ridge' || tone === 'water') {
      // On bare skyline the ring is the only sign of the lock, so it is filled
      // faintly too: blue reads as blue even against a pale sky.
      ctx.fillStyle = GLACIER + '0.24)';
      ctx.beginPath();
      ctx.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const [c, lw] of [[INK + '0.4)', 3.2], [col, locked ? 1.9 : 1.3]]) {
      ctx.strokeStyle = c;
      ctx.lineWidth = lw;
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, k * Math.PI / 2 + gap, (k + 1) * Math.PI / 2 - gap);
        ctx.stroke();
      }
    }
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
