// ---------------------------------------------------------------------------
// The toposcope — a plan of where you are standing.
//
// Drawn like the engraved orientation plate on a summit cairn: a round face
// with the relief on it, a bearing ring around the edge, north at the top,
// and a pointer for the way you are facing. Its range rings are tinted with
// the same distance colours as the skyline, so the map doubles as the
// legend: a ridge drawn in the colour of the 20 km ring is 20 km away.
//
// (Originally a rectangular minimap; the geometry below — project, unproject,
// planDist — is shape-agnostic and unchanged, so dragging still lands
// exactly where it points.)
//
// The elevation tiles are already decoded in memory, so the map needs no
// network of its own: it shades the DEM directly. Three layers, cheapest
// last so panning stays smooth:
//
//   terrain   hillshaded relief, drawn once per position into an offscreen
//             buffer (the expensive part — a few tens of milliseconds)
//   viewshed  how far you can see in each direction, straight from the
//             horizon's own per-azimuth distances: the lobes point down the
//             valleys, and the notches are where mountains cut the view off
//   overlay   the view cone, visible peaks, you, and the drag crosshair
//
// Dragging inside the map moves the viewpoint, which is what makes "walk
// over there and look again" possible.
// ---------------------------------------------------------------------------

import { DEG, clamp, fmtDist } from './geo.js';
import { distColor } from './palette.js';
import { zoomForDistance } from './config.js';
import { drawTrafficGlyph, strokeTrail, trafficRGB } from './mapmarks.js';

const SHADE_LIGHT = { az: 315 * DEG, el: 45 * DEG };

export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.buf = document.createElement('canvas');
    this.bufCtx = this.buf.getContext('2d');
    this.key = null;            // identity of the cached relief
    this.range = 12000;         // metres from centre to the map edge
    this.centre = null;         // { lat, lon } the relief was drawn for
    this.pin = null;            // { lat, lon } drag target, if any
  }

  /** Metres per device pixel of the relief buffer. */
  _scale() { return (this.range * 2) / Math.max(1, this.buf.width); }

  /**
   * Hillshade the DEM around (lat, lon) into the offscreen buffer.
   * Only redrawn when the position, range or size actually changes.
   */
  _relief(store, lat, lon, w, h) {
    const key = `${lat.toFixed(4)}/${lon.toFixed(4)}/${this.range}/${w}x${h}`;
    if (key === this.key) return;
    this.key = key;
    this.centre = { lat, lon };

    this.buf.width = w; this.buf.height = h;
    const img = this.bufCtx.createImageData(w, h);
    const px = img.data;
    const mpp = (this.range * 2) / w;
    const d = mpp * 1.5;                       // slope sampling distance

    // Local metres → lat/lon, flat approximation (fine over a few tens of km).
    const mLat = 1 / 111320;
    const mLon = 1 / (111320 * Math.cos(lat * DEG));
    // A tile that was never fetched reads as undefined, which is different
    // from sea level: paint it as "no data" rather than inventing ocean.
    const NODATA = -32768;
    // Ask at the zoom the ray-march would have used for that distance, so
    // the near centre reads fine tiles and the far edges read coarse ones.
    const at = (ex, ny) => {
      const v = store.sampleBest(lat + ny * mLat, lon + ex * mLon,
                                 zoomForDistance(Math.hypot(ex, ny)));
      return v === undefined ? NODATA : v;
    };

    let lo = Infinity, hi = -Infinity;
    const hgt = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const ny = (h / 2 - y) * mpp;
      for (let x = 0; x < w; x++) {
        const v = at((x - w / 2) * mpp, ny);
        hgt[y * w + x] = v;
        if (v !== NODATA) { if (v < lo) lo = v; if (v > hi) hi = v; }
      }
    }
    if (lo === Infinity) { lo = 0; hi = 100; }
    const span = Math.max(80, hi - lo);

    const lx = Math.sin(SHADE_LIGHT.az) * Math.cos(SHADE_LIGHT.el);
    const ly = Math.cos(SHADE_LIGHT.az) * Math.cos(SHADE_LIGHT.el);
    const lz = Math.sin(SHADE_LIGHT.el);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const z0 = hgt[i];
        if (z0 === NODATA) {
          const o0 = i * 4;
          px[o0] = 26; px[o0 + 1] = 33; px[o0 + 2] = 46; px[o0 + 3] = 255;
          continue;
        }
        const zx = hgt[y * w + Math.min(w - 1, x + 1)] - hgt[y * w + Math.max(0, x - 1)];
        const zy = hgt[Math.max(0, y - 1) * w + x] - hgt[Math.min(h - 1, y + 1) * w + x];
        // Normal of the surface from the central differences, lit as above.
        const nx = -zx / (2 * d), ny2 = -zy / (2 * d), nl = Math.hypot(nx, ny2, 1);
        const lam = clamp((nx * lx + ny2 * ly + lz) / nl, 0, 1);

        // Hypsometric tint: water, green valleys, brown slopes, pale summits.
        const t = clamp((z0 - lo) / span, 0, 1);
        let r, g, b;
        if (z0 <= 0.5) { r = 22; g = 38; b = 60; }
        else if (t < 0.45) { const u = t / 0.45; r = 44 + 38 * u; g = 62 + 34 * u; b = 52 + 24 * u; }
        else if (t < 0.8) { const u = (t - 0.45) / 0.35; r = 82 + 40 * u; g = 96 + 26 * u; b = 76 + 30 * u; }
        else { const u = (t - 0.8) / 0.2; r = 122 + 74 * u; g = 122 + 76 * u; b = 106 + 84 * u; }

        const s = 0.34 + 0.74 * lam;
        const o = i * 4;
        px[o] = clamp(r * s, 0, 255);
        px[o + 1] = clamp(g * s, 0, 255);
        px[o + 2] = clamp(b * s, 0, 255);
        px[o + 3] = 255;
      }
    }
    this.bufCtx.putImageData(img, 0, 0);
  }

  /**
   * World ↔ map pixel, on a local tangent plane centred on the observer.
   *
   * The same metres-per-degree factors the hillshade uses, so the relief, the
   * viewshed, the peak markers and the drag crosshair all agree to the pixel
   * — and a drag lands exactly where it was pointed. (Mixing an exact
   * great-circle formula one way with a flat approximation the other way
   * leaves a drift of ~100 m, which is visible when you aim at a summit.)
   */
  _frame(w) {
    const c = this.centre ?? { lat: 0, lon: 0 };
    return {
      c,
      mPerLat: 111320,
      mPerLon: 111320 * Math.cos(c.lat * DEG),
      k: w / (this.range * 2),          // pixels per metre
    };
  }

  project(lat, lon, w, h) {
    const f = this._frame(w);
    const east = (lon - f.c.lon) * f.mPerLon;
    const north = (lat - f.c.lat) * f.mPerLat;
    return { x: w / 2 + east * f.k, y: h / 2 - north * f.k };
  }

  unproject(x, y, w, h) {
    const f = this._frame(w);
    const east = (x - w / 2) / f.k;
    const north = (h / 2 - y) / f.k;
    return {
      lat: f.c.lat + north / f.mPerLat,
      lon: f.c.lon + east / (f.mPerLon || 1),
    };
  }

  /** Metres between two positions on this map's tangent plane. */
  planDist(a, b, w) {
    const f = this._frame(w);
    return Math.hypot((b.lon - a.lon) * f.mPerLon, (b.lat - a.lat) * f.mPerLat);
  }

  /**
   * Draw the map. `view` carries the live aim so the cone tracks the phone.
   */
  render({ store, horizon, peaks, pois, heading, hfov, pos, traffic, selectedTrafficId = null, layers = [] }) {
    this.pois = pois;
    const cv = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) / 2 - 0.5;           // outer edge of the plate
    const BEZEL = Math.max(12, R * 0.16);         // engraved bearing ring
    const face = R - BEZEL;                       // the map inside it

    // The face shows about 60% of the view distance; the projection maps the
    // full canvas width across 2·range, so scale range up to suit the face.
    const maxDist = horizon?.maxDist ?? 12000;
    const want = Math.max(3000, maxDist * 0.62);
    this.range = want * (w / 2) / face;
    const k = w / (this.range * 2);               // pixels per metre

    // ---------------- the face ----------------
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, face, 0, Math.PI * 2);
    ctx.clip();

    if (store && pos) {
      // Cap the relief buffer: hillshading is per-pixel, and past ~480 px
      // the extra detail costs more than it shows at this size.
      const bw = Math.min(Math.round(w * dpr), 480);
      this._relief(store, pos.lat, pos.lon, bw, Math.round(bw * h / w));
      ctx.drawImage(this.buf, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, w, h);
    }

    // sink the relief into the ring
    const vg = ctx.createRadialGradient(cx, cy, face * 0.55, cx, cy, face);
    vg.addColorStop(0, 'rgba(12,14,17,0)');
    vg.addColorStop(1, 'rgba(12,14,17,0.6)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);

    // range rings, in the skyline's own distance colours
    const step = niceStep(want / 3);
    ctx.lineWidth = 1;
    for (let d = step, n = 0; d < want * 0.98 && n < 4; d += step, n++) {
      ctx.strokeStyle = distColor(d, maxDist, 0.7);
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.arc(cx, cy, d * k, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      if (d * k > face * 0.84) continue;          // too close to the rim to label
      const a = 135 * DEG;                        // label to the south-east
      const lx = cx + Math.sin(a) * d * k, ly = cy - Math.cos(a) * d * k;
      halo(ctx, `${Math.round(d / 1000)}`, lx + 3, ly - 2, distColor(d, maxDist, 1),
           '500 8.5px "Martian Mono", ui-monospace, monospace', 'left');
    }

    // viewshed: how far the eye reaches, azimuth by azimuth
    if (horizon) {
      ctx.beginPath();
      for (let i = 0; i <= horizon.n; i++) {
        const j = i % horizon.n;
        const a = j * horizon.azStep * DEG;
        const d = Math.min(horizon.skyDist[j] || 0, want * 1.2);
        const x = cx + Math.sin(a) * d * k, y = cy - Math.cos(a) * d * k;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(244,241,234,0.09)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(244,241,234,0.6)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // the slice of it you are looking at right now
    if (heading != null) {
      const half = (hfov ?? 60) / 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, face, (heading - half - 90) * DEG, (heading + half - 90) * DEG);
      ctx.closePath();
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, face);
      g.addColorStop(0, 'rgba(255,143,163,0.42)');
      g.addColorStop(1, 'rgba(255,143,163,0.04)');
      ctx.fillStyle = g;
      ctx.fill();
    }

    // visible summits
    if (peaks?.length) {
      for (const p of peaks.slice(0, 40)) {
        const s = this.project(p.lat, p.lon, w, h);
        if (Math.hypot(s.x - cx, s.y - cy) > face - 3) continue;
        ctx.fillStyle = 'rgba(244,241,234,0.95)';
        ctx.strokeStyle = 'rgba(8,10,13,0.75)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - 3.4);
        ctx.lineTo(s.x + 3, s.y + 2.4);
        ctx.lineTo(s.x - 3, s.y + 2.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // your own points
    if (this.pois?.length) {
      for (const q of this.pois) {
        const t = this.project(q.lat, q.lon, w, h);
        if (Math.hypot(t.x - cx, t.y - cy) > face - 3) continue;
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = 'rgba(205,220,106,1)';
        ctx.strokeStyle = 'rgba(8,10,13,0.85)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.rect(-3, -3, 6, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // live traffic, north up: aircraft in snow, ships in glacier blue, each
    // pointing along its track (a ship lying still is a dot), with the line
    // it has drawn since the view opened trailing behind
    if (traffic?.length) {
      for (const t of traffic) {
        if (!t.trail?.length) continue;
        const pts = t.trail.map(q => this.project(q.lat, q.lon, w, h));
        pts.push(this.project(t.pos.lat, t.pos.lon, w, h));
        strokeTrail(ctx, pts, { rgb: trafficRGB(t), top: 0.8, width: 1.2 });
      }
      let chosen = null;
      for (const t of traffic) {
        const s = this.project(t.pos.lat, t.pos.lon, w, h);
        if (t.id === selectedTrafficId) { chosen = { t, s }; continue; }
        if (Math.hypot(s.x - cx, s.y - cy) > face - 4) continue;
        drawTrafficGlyph(ctx, t, s.x, s.y);
      }
      // The one whose card is open: ringed in alpenglow, or — beyond the
      // face — a pip on the rim, in its direction.
      if (chosen) {
        const { t, s } = chosen;
        const off = Math.hypot(s.x - cx, s.y - cy);
        ctx.save();
        if (off <= face - 4) {
          ctx.lineWidth = 3.2;
          ctx.strokeStyle = 'rgba(8,10,13,0.6)';
          ctx.beginPath(); ctx.arc(s.x, s.y, 8.5, 0, Math.PI * 2); ctx.stroke();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = 'rgba(255,143,163,1)';
          ctx.stroke();
          drawTrafficGlyph(ctx, t, s.x, s.y, 1.15);
        } else {
          const a = Math.atan2(s.y - cy, s.x - cx);
          const r = face - 7;
          ctx.translate(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
          ctx.rotate(a);
          ctx.beginPath();
          ctx.moveTo(5.5, 0); ctx.lineTo(-3.5, -5); ctx.lineTo(-1.5, 0); ctx.lineTo(-3.5, 5);
          ctx.closePath();
          ctx.fillStyle = 'rgba(255,143,163,1)';
          ctx.strokeStyle = 'rgba(8,10,13,0.7)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // Layers from feature folders (js/nogps/ draws the tracked position here).
    for (const layer of layers ?? []) {
      try { layer(ctx, (lat, lon) => this.project(lat, lon, w, h), { light: false, w, h }); }
      catch (e) { console.warn('[compass layer]', e); }
    }

    // where a drag would take you
    if (this.pin) {
      const s = this.project(this.pin.lat, this.pin.lon, w, h);
      ctx.strokeStyle = 'rgba(255,143,163,0.95)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6.5, 0, Math.PI * 2);
      ctx.moveTo(s.x - 10, s.y); ctx.lineTo(s.x - 4, s.y);
      ctx.moveTo(s.x + 4, s.y); ctx.lineTo(s.x + 10, s.y);
      ctx.moveTo(s.x, s.y - 10); ctx.lineTo(s.x, s.y - 4);
      ctx.moveTo(s.x, s.y + 4); ctx.lineTo(s.x, s.y + 10);
      ctx.stroke();
      const d = this.planDist(this.centre, this.pin, w);
      halo(ctx, fmtDist(d), s.x, s.y - 13, 'rgba(255,143,163,1)',
           '600 9.5px "Martian Mono", ui-monospace, monospace', 'center');
    }
    ctx.restore();

    // ---------------- the bezel ----------------
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.arc(cx, cy, face, 0, Math.PI * 2, true);
    const bz = ctx.createRadialGradient(cx, cy - R * 0.3, face * 0.6, cx, cy, R);
    bz.addColorStop(0, '#2a3036');
    bz.addColorStop(1, '#1a1e22');
    ctx.fillStyle = bz;
    ctx.fill('evenodd');
    ctx.restore();

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(244,241,234,0.16)';
    ctx.beginPath(); ctx.arc(cx, cy, face + 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(244,241,234,0.1)';
    ctx.beginPath(); ctx.arc(cx, cy, R - 0.5, 0, Math.PI * 2); ctx.stroke();

    // engraved bearings: every 10°, longer every 30°, letters at the cardinals
    for (let deg = 0; deg < 360; deg += 10) {
      if (deg % 90 === 0) continue;
      const a = deg * DEG;
      const long = deg % 30 === 0;
      const r1 = face + 2, r2 = face + (long ? BEZEL * 0.42 : BEZEL * 0.26);
      ctx.strokeStyle = long ? 'rgba(244,241,234,0.55)' : 'rgba(244,241,234,0.28)';
      ctx.lineWidth = long ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1);
      ctx.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2);
      ctx.stroke();
    }
    const letterR = face + BEZEL / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(BEZEL * 0.62)}px Archivo, system-ui, sans-serif`;
    if ('fontStretch' in ctx) ctx.fontStretch = 'semi-condensed';
    for (const [deg, L] of [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) {
      const a = deg * DEG;
      ctx.fillStyle = deg === 0 ? '#ff8fa3' : 'rgba(244,241,234,0.82)';
      ctx.fillText(L, cx + Math.sin(a) * letterR, cy - Math.cos(a) * letterR + 0.5);
    }
    ctx.textBaseline = 'alphabetic';

    // the way you are facing, marked on the ring
    if (heading != null) {
      const a = heading * DEG;
      const tip = face + 1, back = face + BEZEL * 0.62, half = 0.075;
      ctx.fillStyle = '#ff8fa3';
      ctx.strokeStyle = 'rgba(8,10,13,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * tip, cy - Math.cos(a) * tip);
      ctx.lineTo(cx + Math.sin(a + half) * back, cy - Math.cos(a + half) * back);
      ctx.lineTo(cx + Math.sin(a - half) * back, cy - Math.cos(a - half) * back);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // you, at the centre
    ctx.fillStyle = '#f4f1ea';
    ctx.beginPath(); ctx.arc(cx, cy, 5.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff8fa3';
    ctx.beginPath(); ctx.arc(cx, cy, 3.2, 0, Math.PI * 2); ctx.fill();
  }
}

/** Round down to a 1–2–5 step, for range rings that land on even distances. */
function niceStep(m) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1, m))));
  const f = m / p;
  return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
}

/** Small text with a soft dark halo, readable on any relief. */
function halo(ctx, text, x, y, fill, font, align) {
  ctx.save();
  ctx.font = font;
  if ('fontStretch' in ctx) ctx.fontStretch = 'condensed';
  ctx.textAlign = align;
  ctx.shadowColor = 'rgba(6,8,11,0.9)';
  ctx.shadowBlur = 3;
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.fillText(text, x, y);
  ctx.restore();
}
