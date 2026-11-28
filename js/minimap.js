// ---------------------------------------------------------------------------
// Minimap — a top-down plan of where you are standing.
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
import { zoomForDistance } from './config.js';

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
        if (z0 <= 0.5) { r = 32; g = 52; b = 78; }
        else if (t < 0.45) { const u = t / 0.45; r = 62 + 54 * u; g = 92 + 44 * u; b = 64 + 30 * u; }
        else if (t < 0.8) { const u = (t - 0.45) / 0.35; r = 116 + 46 * u; g = 136 + 20 * u; b = 94 + 10 * u; }
        else { const u = (t - 0.8) / 0.2; r = 162 + 68 * u; g = 156 + 76 * u; b = 104 + 96 * u; }

        const s = 0.42 + 0.78 * lam;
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
  render({ store, horizon, peaks, heading, hfov, pos, eyeHeight }) {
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

    // Keep the whole visible range on the map, with a little air.
    this.range = Math.max(3000, (horizon?.maxDist ?? 12000) * 0.62);

    if (store && pos) {
      // Cap the relief buffer: hillshading is per-pixel, and past ~480 px
      // wide the extra detail costs more than it shows at this size.
      const bw = Math.min(Math.round(w * dpr), 480);
      this._relief(store, pos.lat, pos.lon, bw, Math.round(bw * h / w));
      ctx.drawImage(this.buf, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#17202e';
      ctx.fillRect(0, 0, w, h);
    }

    // --- viewshed: how far the eye reaches, azimuth by azimuth ---
    if (horizon) {
      const k = w / (this.range * 2);
      ctx.beginPath();
      for (let i = 0; i <= horizon.n; i++) {
        const j = i % horizon.n;
        const a = j * horizon.azStep * DEG;
        const d = Math.min(horizon.skyDist[j] || 0, this.range * 1.5);
        const x = w / 2 + Math.sin(a) * d * k, y = h / 2 - Math.cos(a) * d * k;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(245,163,83,0.13)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(245,163,83,0.5)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // --- the slice of it you are looking at right now ---
    if (heading != null) {
      const half = (hfov ?? 60) / 2;
      const rad = Math.min(w, h) * 0.52;
      ctx.beginPath();
      ctx.moveTo(w / 2, h / 2);
      ctx.arc(w / 2, h / 2, rad, (heading - half - 90) * DEG, (heading + half - 90) * DEG);
      ctx.closePath();
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, rad);
      g.addColorStop(0, 'rgba(255,255,255,0.34)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fill();
    }

    // --- visible peaks ---
    if (peaks?.length) {
      for (const p of peaks.slice(0, 40)) {
        const s = this.project(p.lat, p.lon, w, h);
        if (s.x < 2 || s.x > w - 2 || s.y < 2 || s.y > h - 2) continue;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.strokeStyle = 'rgba(9,14,23,0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - 3.4);
        ctx.lineTo(s.x + 3, s.y + 2.6);
        ctx.lineTo(s.x - 3, s.y + 2.6);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // --- drag target, then you ---
    if (this.pin) {
      const s = this.project(this.pin.lat, this.pin.lon, w, h);
      ctx.strokeStyle = 'rgba(245,163,83,0.95)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(w / 2, h / 2);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s.x - 10, s.y); ctx.lineTo(s.x - 3, s.y);
      ctx.moveTo(s.x + 3, s.y); ctx.lineTo(s.x + 10, s.y);
      ctx.moveTo(s.x, s.y - 10); ctx.lineTo(s.x, s.y - 3);
      ctx.moveTo(s.x, s.y + 3); ctx.lineTo(s.x, s.y + 10);
      ctx.stroke();

      const d = this.planDist(this.centre, this.pin, w);
      ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(245,163,83,0.95)';
      ctx.textAlign = 'center';
      ctx.fillText(fmtDist(d), s.x, s.y - 13);
    }

    ctx.fillStyle = '#f5a353';
    ctx.strokeStyle = 'rgba(9,14,23,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // --- scale bar + altitude ---
    const barM = niceRound(this.range * 0.5);
    const barPx = barM * (w / (this.range * 2));
    const bx = 10, by = h - 12;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bx, by); ctx.lineTo(bx + barPx, by);
    ctx.moveTo(bx, by - 3); ctx.lineTo(bx, by + 3);
    ctx.moveTo(bx + barPx, by - 3); ctx.lineTo(bx + barPx, by + 3);
    ctx.stroke();
    ctx.font = '600 10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = 'rgba(9,14,23,0.8)';
    ctx.lineWidth = 2.5;
    ctx.strokeText(fmtDist(barM), bx, by - 6);
    ctx.fillText(fmtDist(barM), bx, by - 6);

    if (eyeHeight > 5) {
      const t = `▲ ${Math.round(eyeHeight)} m up`;
      ctx.textAlign = 'right';
      ctx.strokeText(t, w - 10, by - 6);
      ctx.fillText(t, w - 10, by - 6);
    }

    // north marker
    ctx.textAlign = 'center';
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.strokeText('N', w / 2, 13);
    ctx.fillText('N', w / 2, 13);
  }
}

function niceRound(m) {
  const steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  for (const s of steps) if (m <= s) return s;
  return 50000;
}
