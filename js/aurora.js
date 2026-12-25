// ---------------------------------------------------------------------------
// The northern lights: where NOAA's 30-minute aurora forecast puts them, as
// seen from where you stand.
//
// NOAA's Space Weather Prediction Center runs the OVATION model every five
// minutes and publishes, for the whole Earth on a 1° grid, the chance of
// seeing aurora overhead there in about half an hour (0–100 %):
// services.swpc.noaa.gov/json/ovation_aurora_latest.json —
// { "Observation Time", "Forecast Time", "coordinates": [[lon, lat, %], …] },
// longitude 0–359, latitude −90–90. (US government work: free to use; not
// endorsed by NOAA.)
//
// The aurora glows 90–400 km up: the green of oxygen strongest near 115 km,
// with a sharp lower edge near 100 km; its red, fainter, near 230 km and only
// in a strong display. Seen from the ground it stands in the sky where the
// lines of sight cross that layer above the oval: overhead when it is over
// you, low over the horizon when it is far off (1000 km away its foot is at
// the horizon). auroraSky() adds up, for every direction of the sky (1° of
// azimuth by 1° of elevation), the glow along the line of sight through the
// layer, with the forecast's chance at each point beneath it as the
// brightness — a picture of the sky the 3D view lays its sky colours under.
//
// The forecast is for one moment. For a little before or after it the
// oval's pattern is turned with the Earth (it keeps its place towards the
// sun, 15° of longitude an hour); further off, nothing is shown.
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;
const R = 6371;                    // km

export const AURORA = {
  hBottom: 90, hTop: 400,          // km: the glowing layer
  greenPeak: 115, greenWidth: 28,  // km: oxygen's green
  greenFoot: 100,                  // km: the curtain's sharp lower edge
  redPeak: 230, redWidth: 60,      // km: oxygen's red, high up
  floor: 4,                        // % below which the forecast is taken as nothing
  kGreen: 0.028, kRed: 0.003,      // how the glow along a line of sight turns into brightness (red: by the chance cubed —
                                   // it shows in a strong display, hardly in a moderate one)
  stepKm: 20, maxGroundKm: 2600,   // along the ground, outwards, in each direction
  steps: 32,                       // along each line of sight through the layer
  texW: 360, texH: 91,             // the sky's picture: azimuth 0–359, elevation 0–90 (1° each)
  shownDeg: 0.06,                  // a glow fainter than this is not called a display
  fullMin: 60, goneMin: 120,       // minutes from the forecast's time: shown in full, then fading to nothing
};

const LAT_N = 181, LON_N = 360;

/**
 * NOAA's OVATION answer — or the relay's crop of it ({ ovation: 1,
 * observed, forecast, lat0, lon0, nLat, nLon, p: [...] }, rows from lat0
 * up, columns from lon0 east) — as { observed, forecast (Dates), grid
 * (Uint8Array, 181 × 360: latitude −90… up, longitude 0… east) }. Points the
 * answer leaves out count as 0. Throws on something else.
 */
export function parseOvation(json) {
  const grid = new Uint8Array(LAT_N * LON_N);
  const put = (lon, lat, p) => {
    const y = Math.round(lat) + 90, x = ((Math.round(lon) % 360) + 360) % 360;
    if (y >= 0 && y < LAT_N && Number.isFinite(p)) grid[y * LON_N + x] = Math.max(0, Math.min(100, Math.round(p)));
  };
  let observed, forecast;
  if (json && Array.isArray(json.coordinates)) {
    for (const c of json.coordinates) if (Array.isArray(c) && c.length >= 3) put(+c[0], +c[1], +c[2]);
    observed = json['Observation Time']; forecast = json['Forecast Time'];
  } else if (json && json.ovation === 1 && Array.isArray(json.p)) {
    const { lat0, lon0, nLat, nLon, p } = json;
    if (!(nLat > 0 && nLon > 0 && p.length === nLat * nLon)) throw new Error('aurora: a crop of the wrong size');
    for (let i = 0; i < nLat; i++) for (let j = 0; j < nLon; j++) put(lon0 + j, lat0 + i, p[i * nLon + j]);
    observed = json.observed; forecast = json.forecast;
  } else {
    throw new Error('aurora: not an OVATION forecast');
  }
  const f = new Date(forecast), o = new Date(observed);
  if (!Number.isFinite(f.getTime())) throw new Error('aurora: the forecast has no time');
  return { observed: Number.isFinite(o.getTime()) ? o : f, forecast: f, grid };
}

/**
 * The forecast's chance (%) at lat, lon — between the grid's points, the
 * nearest four weighed. `shiftDeg`: the pattern turned with the Earth, so
 * many degrees of longitude (15 an hour after the forecast's time).
 */
export function ovationAt(grid, lat, lon, shiftDeg = 0) {
  const x = ((((lon + shiftDeg) % 360) + 360) % 360);
  const y = Math.max(0, Math.min(LAT_N - 1.000001, lat + 90));
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const x1 = (x0 + 1) % LON_N, y1 = Math.min(LAT_N - 1, y0 + 1);
  const a = grid[y0 * LON_N + (x0 % LON_N)], b = grid[y0 * LON_N + x1];
  const c = grid[y1 * LON_N + (x0 % LON_N)], d = grid[y1 * LON_N + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Elevation (°) at which a point `hKm` up shows, `dKm` away along the ground (90 overhead, 0 at the horizon). */
export function elevationOf(hKm, dKm) {
  const th = dKm / R;
  return Math.atan2((R + hKm) * Math.cos(th) - R, (R + hKm) * Math.sin(th)) / DEG;
}

/** Where you get to going `dKm` along the ground from lat, lon towards bearing `azDeg`. */
export function destination(lat, lon, azDeg, dKm) {
  const p1 = lat * DEG, l1 = lon * DEG, th = azDeg * DEG, d = dKm / R;
  const s = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(th);
  const p2 = Math.asin(Math.max(-1, Math.min(1, s)));
  const l2 = l1 + Math.atan2(Math.sin(th) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 / DEG, lon: ((l2 / DEG + 540) % 360) - 180 };
}

/** How brightly each height glows, green and red (0–1 at the peak). */
const greenAt = (h) => {
  if (h < AURORA.greenFoot - 8) return 0;
  const foot = Math.min(1, Math.max(0, (h - (AURORA.greenFoot - 8)) / 10));
  return foot * foot * (3 - 2 * foot) * Math.exp(-(((h - AURORA.greenPeak) / AURORA.greenWidth) ** 2));
};
const redAt = (h) => Math.exp(-(((h - AURORA.redPeak) / AURORA.redWidth) ** 2));

// The lines of sight do not depend on the direction: worked out once — for
// each elevation row and each step through the layer, how far out along the
// ground the step is (as a place in the outward profile) and how much green
// and red it adds.
let LOS = null;
function linesOfSight() {
  if (LOS) return LOS;
  const { texH, steps, hBottom, hTop, stepKm, maxGroundKm } = AURORA;
  const n = texH * steps, idx = new Int32Array(n), frac = new Float32Array(n), wg = new Float32Array(n), wr = new Float32Array(n);
  const nD = Math.floor(maxGroundKm / stepKm) + 1;
  const slant = (sinE, H) => -R * sinE + Math.sqrt(R * R * sinE * sinE + 2 * R * H + H * H);
  for (let r = 0; r < texH; r++) {
    const e = r * DEG, sinE = Math.sin(e), cosE = Math.cos(e);
    const s0 = slant(sinE, hBottom), s1 = slant(sinE, hTop), ds = (s1 - s0) / steps;
    for (let k = 0; k < steps; k++) {
      const s = s0 + (k + 0.5) * ds;
      const h = Math.sqrt(R * R + s * s + 2 * R * s * sinE) - R;
      const d = R * Math.atan2(s * cosE, R + s * sinE);
      const f = d / stepKm, i = Math.floor(f), o = r * steps + k;
      if (i >= nD - 1) { idx[o] = -1; continue; }
      idx[o] = i; frac[o] = f - i;
      wg[o] = greenAt(h) * ds; wr[o] = redAt(h) * ds;
    }
  }
  LOS = { idx, frac, wg, wr, nD };
  return LOS;
}

/**
 * The northern (or southern) lights as seen from lat, lon:
 *   tex      Uint8Array, texW × texH × 4 (RGBA): R the green glow, G the red,
 *            for azimuth x° and elevation y° (row y)
 *   summary  { overhead (%), peak: { az, el, p, dKm } | null, shown, glow,
 *            maxP (%) } — where to name it: the direction of the
 *            forecast's highest chance whose glow clears the terrain
 *            (horizonAt(az): its angle there, if given), the nearest of
 *            equals; the middle of that stretch of the oval (dKm) and the
 *            height its green shows at there (el). `glow`: the brightest
 *            place in the sky clear of the terrain (0–1); `shown`: anything
 *            worth calling a display
 * `shiftDeg` turns the forecast's pattern with the Earth (ovationAt).
 */
export function auroraSky(grid, lat, lon, { shiftDeg = 0, horizonAt = null } = {}) {
  const { texW, texH, steps, stepKm, floor, kGreen, kRed } = AURORA;
  const { idx, frac, wg, wr, nD } = linesOfSight();
  // the forecast outwards in every direction: chance (0–1, above the floor) every stepKm
  const prof = new Float32Array(texW * nD), pRaw = new Float32Array(texW * nD);
  for (let a = 0; a < texW; a++) {
    for (let i = 0; i < nD; i++) {
      const q = i === 0 ? { lat, lon } : destination(lat, lon, a, i * stepKm);
      const p = ovationAt(grid, q.lat, q.lon, shiftDeg);
      pRaw[a * nD + i] = p;
      prof[a * nD + i] = Math.max(0, p - floor) / 100;
    }
  }
  const tex = new Uint8Array(texW * texH * 4);
  let glow = 0;
  for (let a = 0; a < texW; a++) {
    const base = a * nD, hz = horizonAt ? horizonAt(a) : 0;
    for (let r = 0; r < texH; r++) {
      let g = 0, rd = 0;
      for (let k = 0; k < steps; k++) {
        const o = r * steps + k, i = idx[o];
        if (i < 0) continue;
        const p = prof[base + i] * (1 - frac[o]) + prof[base + i + 1] * frac[o];
        if (p <= 0) continue;
        g += p * wg[o];
        rd += p * p * p * wr[o];
      }
      // low down the air dims it
      const t = Math.min(1, r / 10), dim = 0.3 + 0.7 * t * t * (3 - 2 * t);
      const G = (1 - Math.exp(-kGreen * g)) * dim, Rd = (1 - Math.exp(-kRed * rd)) * dim;
      const px = (r * texW + a) * 4;
      tex[px] = Math.round(255 * G);
      tex[px + 1] = Math.round(255 * Rd);
      tex[px + 3] = 255;
      if (r >= hz + 1 && G > glow) glow = G;
    }
  }
  const summary = { overhead: ovationAt(grid, lat, lon, shiftDeg), peak: null, shown: glow >= AURORA.shownDeg, glow, maxP: 0 };
  for (const v of pRaw) if (v > summary.maxP) summary.maxP = v;
  summary.maxP = Math.round(summary.maxP);
  if (summary.shown) summary.peak = peakOf(pRaw, nD, horizonAt);
  return { tex, w: texW, h: texH, summary };
}

/**
 * Where to name the display: the direction whose forecast reaches its highest chance where the glow clears the
 * terrain — of equals the nearest (an east–west band to the north is named due north, not where a slanting look
 * crosses more of it) — and the middle of that stretch of the oval: its distance, and the height its green shows at.
 */
function peakOf(pRaw, nD, horizonAt) {
  const { stepKm, greenPeak, texW } = AURORA;
  const clearTo = (a) => {
    const hz = horizonAt ? horizonAt(a) : 0;
    let n = 0;
    while (n < nD && elevationOf(greenPeak, n * stepKm) >= hz) n++;
    return n;
  };
  let best = null;
  for (let a = 0; a < texW; a++) {
    const n = clearTo(a);
    let p = 0, at = -1;
    for (let i = 0; i < n; i++) if (pRaw[a * nD + i] > p + 0.5) { p = pRaw[a * nD + i]; at = i; }
    if (at < 0) continue;
    const score = p - 0.002 * at * stepKm;
    if (!best || score > best.score) best = { az: a, p, at, n, score };
  }
  if (!best || best.p < AURORA.floor) return null;
  // the stretch round it at 60 % of its chance or more, weighed by chance
  const row = best.az * nD, lim = 0.6 * best.p;
  let i0 = best.at, i1 = best.at;
  while (i0 > 0 && pRaw[row + i0 - 1] >= lim) i0--;
  while (i1 < best.n - 1 && pRaw[row + i1 + 1] >= lim) i1++;
  let sw = 0, sd = 0;
  for (let i = i0; i <= i1; i++) { sw += pRaw[row + i]; sd += pRaw[row + i] * i * stepKm; }
  const dKm = sw > 0 ? sd / sw : best.at * stepKm;
  return { az: best.az, el: Math.round(elevationOf(greenPeak, dKm) * 10) / 10, p: Math.round(best.p), dKm: Math.round(dKm) };
}

/**
 * How much of the forecast to show at `when` (0–1): in full within an hour
 * of its time, fading out to nothing two hours off.
 */
export function forecastFade(forecast, when) {
  const min = Math.abs(when.getTime() - forecast.getTime()) / 60000;
  return Math.max(0, Math.min(1, 1 - (min - AURORA.fullMin) / (AURORA.goneMin - AURORA.fullMin)));
}

/** Degrees of longitude to turn the forecast's pattern for `when` (15° an hour, with the Earth). */
export const shiftFor = (forecast, when) => 15 * (when.getTime() - forecast.getTime()) / 3600000;

/** How dark it must be to see them (0 in daylight, 1 once the sun is 10° down). */
export const darkFor = (sunElevation) => Math.max(0, Math.min(1, (-2 - sunElevation) / 8));
