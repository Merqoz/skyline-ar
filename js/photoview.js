// ---------------------------------------------------------------------------
// The photo-like 3D view.
//
// The 3D view without the camera, drawn the way a photograph of the place
// would look: sunlit rock and grass, snow on the tops, cast shadows when the
// sun is low, far ridges fading into the haze, water that takes the sky's
// light. It runs on the GPU (WebGL2) on its own canvas, under the 2D layer
// that draws the contour, the names and the instruments.
//
// It is drawn from the very rays the contour comes from: horizon.js keeps
// the height at every step of every ray (rayH), so for each pixel the
// shader finds the first step at which the terrain reaches that line of
// sight — the same test that made the contour. The silhouette in the
// picture is the contour line, to the pixel.
//
//   rays texture   width = steps along a ray, height = rays; (height, the
//                  highest apparent angle reached so far along the ray)
//   shadow pass    once per view position and sun position: for every ray
//                  step, is the sun hidden behind terrain on the way to it?
//   view pass      every frame the view moves: one full-screen triangle
//
// Without WebGL2 (or after the GPU drops the context) `ready` is false and
// the app keeps its drawn look.
//
// Over the camera (overlay: true) the same terrain is drawn see-through on a
// canvas of its own above the camera picture: no sky (transparent), the far
// ridges less hazed so their shapes stay, for the eye to set against the
// real mountains (Settings → Experimental).
//
// The northern lights (aurora.js) come as a picture of the sky — azimuth by
// elevation, green and red — laid into the sky behind the terrain, with
// faint rays along it, as bright as the dark allows (never over the camera:
// that view has no sky).
// ---------------------------------------------------------------------------

import { EFFECTIVE_EARTH_RADIUS } from './config.js';
import { RAY } from './horizon.js';

const DEG = Math.PI / 180;

// ---- pure helpers (tested in Node) -------------------------------------------

/**
 * Where snow lies, roughly, in metres: the summer snow line by latitude
 * (the tropics ~4900 m, the Alps ~2900 m, Norway's mountains ~1300 m,
 * Svalbard ~400 m), several hundred metres lower in the hemisphere's
 * winter. A look, not a forecast.
 */
export function snowLine(lat, date = new Date()) {
  const a = Math.min(90, Math.abs(lat));
  const T = [[0, 4900], [30, 4900], [46, 2900], [55, 2000], [62, 1300], [70, 800], [78, 400], [90, 0]];
  let base = 0;
  for (let k = 0; k < T.length - 1; k++) {
    if (a >= T[k][0] && a <= T[k + 1][0]) {
      const t = (a - T[k][0]) / (T[k + 1][0] - T[k][0]);
      base = T[k][1] + t * (T[k + 1][1] - T[k][1]);
      break;
    }
  }
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const doy = (date.getTime() - start) / 86400000;
  const peak = lat >= 0 ? 210 : 27;                    // late summer
  const winter = (1 - Math.cos((2 * Math.PI * (doy - peak)) / 365.25)) / 2;   // 0 summer … 1 winter
  const drop = a > 40 ? 600 : a > 25 ? 300 : 0;
  return { snow: Math.max(0, base - drop * winter), green: Math.max(0, base - 700) };
}

/**
 * The step index for a distance along a ray, in closed form (the inverse
 * of horizon.js's schedule): 26 m steps, then 1.4% longer each step, then
 * 260 m steps. Fractional between steps.
 */
export function scheduleOf(rayD) {
  const g = Math.log(1 + RAY.growth);
  let j1 = rayD.findIndex(d => d * RAY.growth >= RAY.minStep);
  if (j1 < 0) j1 = rayD.length;
  let j2 = rayD.findIndex(d => d * RAY.growth >= RAY.maxStep);
  if (j2 < 0) j2 = rayD.length;
  return { start: RAY.start, minStep: RAY.minStep, g, maxStep: RAY.maxStep,
    j1, d1: rayD[Math.min(j1, rayD.length - 1)], j2, d2: rayD[Math.min(j2, rayD.length - 1)] };
}

export function stepIndex(S, d) {
  if (d < S.d1) return (d - S.start) / S.minStep;
  if (d < S.d2) return S.j1 + Math.log(d / S.d1) / S.g;
  return S.j2 + (d - S.d2) / S.maxStep;
}

/**
 * What the shader does for one pixel, in plain JS: the first step at which
 * the terrain reaches the line of sight (az, el), between the two rays
 * either side. Returns null for sky, else { d, h, j }.
 */
export function rayHit(H, az, el) {
  const n = H.n, nd = H.nd;
  const R2 = 2 * EFFECTIVE_EARTH_RADIUS;
  const fi = (((az % 360) + 360) % 360) / H.azStep;
  const fl = Math.floor(fi), t = fi - fl;
  const i0 = ((fl % n) + n) % n, i1 = (i0 + 1) % n;
  const h = (i, j) => H.rayH[i * nd + j];
  const ang = (hh, d) => Math.atan2(hh - H.obsElev - (d * d) / R2, d) / DEG;
  // the highest angle reached so far, along the blended ray
  let m0 = -90, m1 = -90;
  for (let j = 0; j < nd; j++) {
    const d = H.rayD[j];
    m0 = Math.max(m0, ang(h(i0, j), d));
    m1 = Math.max(m1, ang(h(i1, j), d));
    const m = m0 + (m1 - m0) * t;
    if (m >= el) {
      const hj = h(i0, j) + (h(i1, j) - h(i0, j)) * t;
      if (j === 0) return { d, h: hj, j };
      const dm = H.rayD[j - 1], hm = h(i0, j - 1) + (h(i1, j - 1) - h(i0, j - 1)) * t;
      const aj = ang(hj, d), am = ang(hm, dm);
      const s = Math.min(1, Math.max(0, (el - am) / Math.max(aj - am, 1e-6)));
      return { d: dm + (d - dm) * s, h: hm + (hj - hm) * s, j };
    }
  }
  return null;
}

// ---- GLSL ---------------------------------------------------------------------

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uRays;     // (height, highest angle so far) per ray step
uniform sampler2D uDist;     // distance of each step
uniform int uN;
uniform int uND;
uniform float uAzStep;
uniform float uObsElev;
uniform float uR2;
uniform float uMaxDist;
uniform vec3 uSun;
const float DEG = 0.017453292519943295;
int wrapI(int i) { return ((i % uN) + uN) % uN; }
vec2 Rr(int i, int j) { return texelFetch(uRays, ivec2(j, i), 0).rg; }
float Hh(int i, int j) { return texelFetch(uRays, ivec2(j, i), 0).r; }
float Dist(int j) { return texelFetch(uDist, ivec2(j, 0), 0).r; }
`;

// For every ray step: does the sun reach it? A march towards the sun over
// the same polar grid, softened near the edge of a shadow.
const FS_SHADOW = COMMON + `
uniform vec4 uSched;    // start, minStep, ln(1 + growth), maxStep
uniform vec4 uSched2;   // j1, d1, j2, d2
out vec4 outColor;
float jOf(float d) {
  if (d < uSched2.y) return (d - uSched.x) / uSched.y;
  if (d < uSched2.w) return uSched2.x + log(d / uSched2.y) / uSched.z;
  return uSched2.z + (d - uSched2.w) / uSched.w;
}
float heightAt(vec2 p) {
  float d = length(p);
  float az = atan(p.x, p.y) / DEG;
  if (az < 0.0) az += 360.0;
  float fi = az / uAzStep;
  float fl = floor(fi);
  float t = fi - fl;
  int i0 = wrapI(int(fl)), i1 = wrapI(int(fl) + 1);
  float fj = clamp(jOf(d), 0.0, float(uND - 1));
  float jl = floor(fj);
  float s = fj - jl;
  int j0 = int(jl), j1 = min(j0 + 1, uND - 1);
  float a = mix(Hh(i0, j0), Hh(i0, j1), s);
  float b = mix(Hh(i1, j0), Hh(i1, j1), s);
  return mix(a, b, t);
}
void main() {
  int j = int(gl_FragCoord.x);
  int i = int(gl_FragCoord.y);
  float d = Dist(j);
  float az = float(i) * uAzStep * DEG;
  vec2 p0 = d * vec2(sin(az), cos(az));
  float h0 = Hh(i, j);
  float lh = length(uSun.xy);
  if (uSun.z < -0.02 || lh < 1e-4) { outColor = vec4(0.0); return; }
  vec2 dirH = uSun.xy / lh;
  float tanEl = uSun.z / lh;
  float res = 1.0;
  float D = 30.0;
  for (int k = 0; k < 60; k++) {
    vec2 p = p0 + D * dirH;
    if (dot(p, p) > uMaxDist * uMaxDist) break;
    float ray = h0 + D * tanEl + D * D / uR2 + 4.0 + 0.006 * D;
    float c = ray - heightAt(p);
    res = min(res, 9.0 * c / D);
    if (res <= 0.0) break;
    D *= 1.11;
  }
  outColor = vec4(clamp(res, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

const FS_VIEW = COMMON + `
uniform sampler2D uShadow;
uniform float uObsGround;
uniform vec3 uF;
uniform vec3 uU;
uniform vec3 uRt;
uniform float uFocal;
uniform vec2 uSize;
uniform float uScale;
uniform float uSunEl;
uniform float uSunUp;
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uHor;
uniform vec3 uHaze;
uniform vec3 uGlowCol;
uniform float uGlow;
uniform float uLight;
uniform vec2 uOrigin;
uniform float uSnow;
uniform float uGreen;
uniform float uShadowOn;
uniform float uOverlay;
uniform sampler2D uAurora;   // the northern lights: azimuth × elevation (R green, G red)
uniform float uAuroraGain;   // 0: none; as bright as the dark and the forecast's time allow
out vec4 outColor;

const vec3 ROCK = vec3(108.0, 104.0, 98.0) / 255.0;
const vec3 MOSS = vec3(70.0, 84.0, 58.0) / 255.0;
const vec3 SNOWC = vec3(238.0, 240.0, 244.0) / 255.0;
const vec3 WATER = vec3(46.0, 66.0, 80.0) / 255.0;
const vec3 NIGHT = vec3(26.0, 32.0, 56.0) / 255.0;

float hashf(ivec2 p) {
  uvec2 v = uvec2(p + ivec2(1048576)) * uvec2(1664525u, 1013904223u) + uvec2(1013904223u, 1664525u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return float((v.x ^ v.y) & 65535u) / 65535.0;
}
// value noise fixed to the ground, so it reads as texture on the slopes
float vnoise(vec2 p, float cell, int seed) {
  vec2 g = p / cell;
  vec2 fl = floor(g);
  vec2 f = g - fl;
  vec2 s = f * f * (3.0 - 2.0 * f);
  ivec2 ii = ivec2(fl) + ivec2(seed * 7919, seed * 3571);
  float a = hashf(ii), b = hashf(ii + ivec2(1, 0)), c = hashf(ii + ivec2(0, 1)), d = hashf(ii + ivec2(1, 1));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}
float angOf(float h, float d) { return atan(h - uObsElev - d * d / uR2, d) / DEG; }
// The northern lights at this direction of the sky: oxygen's green low in the curtain, its red above — with folds
// along the oval every few degrees and rays across them, fixed to the sky so they keep their place as you turn.
vec3 auroraAt(float az, float el) {
  if (uAuroraGain <= 0.0 || el < 0.0) return vec3(0.0);
  vec2 a = texture(uAurora, vec2(az / 360.0, (el + 0.5) / 91.0)).rg;
  float folds = 0.45 + 0.55 * vnoise(vec2(az * 0.3, 0.0), 1.0, 3);
  float rays = 0.6 + 0.4 * vnoise(vec2(az * 1.6, el * 0.07), 1.0, 11);
  float g = pow(a.r, 1.5) * folds * rays;
  float r = a.g * (0.6 + 0.4 * folds);
  return uAuroraGain * (g * vec3(0.20, 0.92, 0.48) * 0.85 + r * vec3(0.85, 0.16, 0.36) * 0.6);
}
vec3 skyAt(float el) {
  float e = clamp(el / 60.0, 0.0, 1.0);
  return e < 0.38 ? mix(uHor, uMid, e / 0.38) : mix(uMid, uTop, (e - 0.38) / 0.62);
}
vec3 glowAt(vec3 dir) {
  float ang = acos(clamp(dot(dir, uSun), -1.0, 1.0)) / DEG;
  return uGlowCol * uGlow * (0.55 * exp(-ang / 9.0) + 0.45 * exp(-ang / 42.0));
}
float shadowAt(int i0, int i1, float t, int j0, int j1, float s) {
  float a = mix(texelFetch(uShadow, ivec2(j0, i0), 0).r, texelFetch(uShadow, ivec2(j1, i0), 0).r, s);
  float b = mix(texelFetch(uShadow, ivec2(j0, i1), 0).r, texelFetch(uShadow, ivec2(j1, i1), 0).r, s);
  return mix(a, b, t);
}

void main() {
  vec2 css = vec2(gl_FragCoord.x / uScale, uSize.y - gl_FragCoord.y / uScale);
  vec3 dir = normalize(uF + ((css.x - 0.5 * uSize.x) / uFocal) * uRt + ((0.5 * uSize.y - css.y) / uFocal) * uU);
  float az = atan(dir.x, dir.y) / DEG;
  if (az < 0.0) az += 360.0;
  float el = asin(clamp(dir.z, -1.0, 1.0)) / DEG;
  vec3 sky = skyAt(el) + glowAt(dir) + auroraAt(az, el);

  float fi = az / uAzStep;
  float fl = floor(fi);
  float t = fi - fl;
  int i0 = wrapI(int(fl)), i1 = wrapI(int(fl) + 1);
  int last = uND - 1;
  float topMax = mix(Rr(i0, last).y, Rr(i1, last).y, t);
  // a pixel's height in degrees, to soften the skyline's edge
  float pxDeg = 1.0 / (uFocal * uScale) / DEG;
  if (el > topMax + 0.5 * pxDeg) { outColor = uOverlay > 0.5 ? vec4(0.0) : vec4(sky, 1.0); return; }

  // the first step at which the terrain reaches this line of sight
  int lo = 0, hi = last;
  for (int k = 0; k < 14; k++) {
    if (lo >= hi) break;
    int mid = (lo + hi) >> 1;
    if (mix(Rr(i0, mid).y, Rr(i1, mid).y, t) >= el) hi = mid; else lo = mid + 1;
  }
  int j = lo;
  float dj = Dist(j);
  float hj = mix(Hh(i0, j), Hh(i1, j), t);
  float d, hgt, s = 1.0;
  int jm = max(j - 1, 0);
  if (j == 0) {
    // the ground at your feet, nearer than the first step
    float below = max(uObsElev - hj, 0.5);
    d = el < 0.0 ? clamp(below / tan(-el * DEG), 1.0, dj) : dj;
    hgt = hj;
    s = 1.0;
  } else {
    float dm = Dist(jm);
    float hm = mix(Hh(i0, jm), Hh(i1, jm), t);
    float aj = angOf(hj, dj), am = angOf(hm, dm);
    s = clamp((el - am) / max(aj - am, 1e-6), 0.0, 1.0);
    d = mix(dm, dj, s);
    hgt = mix(hm, hj, s);
  }

  // The slope, from the grid around the hit: along the ray from the steps
  // either side, across it from rays far enough apart to span about one
  // step. Each is worked out at both neighbouring rays and both
  // neighbouring steps and blended, so the light changes smoothly instead
  // of in stripes one ray wide.
  float azr = az * DEG;
  vec2 along = vec2(sin(azr), cos(azr)), across = vec2(cos(azr), -sin(azr));
  float dhdd = 0.0, dhdl = 0.0;
  for (int q = 0; q < 2; q++) {
    int jq = q == 0 ? jm : j;
    float wq = q == 0 ? 1.0 - s : s;
    int ja = max(jq - 1, 0), jb = min(jq + 1, last);
    float dA = Dist(ja), dB = Dist(jb), dq = Dist(jq);
    float alongA = (Hh(i0, jb) - Hh(i0, ja)) / max(dB - dA, 1.0);
    float alongB = (Hh(i1, jb) - Hh(i1, ja)) / max(dB - dA, 1.0);
    dhdd += wq * mix(alongA, alongB, t);
    float span = max(dB - dA, 26.0) * 0.5;
    float latStep = max(dq * uAzStep * DEG, 0.01);
    int k = int(clamp(floor(span / latStep + 0.5), 1.0, 24.0));
    float lat = dq * float(2 * k) * uAzStep * DEG;
    float acrossA = (Hh(wrapI(i0 + k), jq) - Hh(wrapI(i0 - k), jq)) / lat;
    float acrossB = (Hh(wrapI(i1 + k), jq) - Hh(wrapI(i1 - k), jq)) / lat;
    dhdl += wq * mix(acrossA, acrossB, t);
  }
  vec2 grad = dhdd * along + dhdl * across;
  vec3 n = normalize(vec3(-grad, 1.0));

  vec2 world = uOrigin + d * along;
  float g1 = (vnoise(world, 420.0, 1) - 0.5) * 2.0;
  float grain = 0.5 * vnoise(world, 90.0, 2) + 0.3 * vnoise(world, 26.0, 3) + 0.2 * vnoise(world, 7.0, 4);
  grain = grain * 0.85 + 0.15 * (0.5 + 0.5 * sin(hgt / 37.0 + 3.0 * g1));
  // broken rock rather than a smooth model: tilt the light by the grain,
  // strongly close by, not at all far off (the skyline never moves)
  float near = 1.0 - min(d / 9000.0, 1.0);
  float bx = vnoise(world + vec2(4.0, 0.0), 60.0, 5) - vnoise(world - vec2(4.0, 0.0), 60.0, 5);
  float by = vnoise(world + vec2(0.0, 4.0), 60.0, 5) - vnoise(world - vec2(0.0, 4.0), 60.0, 5);
  vec3 nb = normalize(n + vec3(-bx, -by, 0.0) * 2.2 * near);

  float slope = 1.0 - n.z;
  vec3 col;
  bool water = hgt <= 0.3;
  if (water) {
    // dark water that takes the sky's light, more of it the flatter you look
    float wf = clamp(1.0 - abs(el) / 6.0, 0.0, 1.0);
    float ripple = 0.6 * vnoise(world, 9.0, 9) + 0.4 * vnoise(world * vec2(1.0, 3.0), 4.0, 10);
    vec3 refl = uHor + glowAt(reflect(dir, vec3(0.0, 0.0, 1.0)));
    vec3 deep = WATER * (0.78 + 0.3 * ripple) * mix(0.35, 1.0, uLight);
    col = deep * (1.0 - 0.5 * wf) + refl * 0.5 * wf;
  } else {
    vec3 base = mix(MOSS, ROCK, smoothstep(uGreen - 120.0, uGreen + 120.0, hgt + 80.0 * g1));
    base = mix(base, ROCK, smoothstep(0.38, 0.62, slope));          // cliffs are rock
    base *= 0.62 + 0.75 * grain;
    float snowy = smoothstep(uSnow - 70.0, uSnow + 70.0, hgt + 220.0 * g1) * (1.0 - smoothstep(0.42, 0.6, slope));
    base = mix(base, SNOWC * (0.9 + 0.1 * grain), snowy);
    float lam = max(dot(nb, uSun), 0.0);
    float sh = 1.0;
    if (uShadowOn > 0.5) sh = shadowAt(i0, i1, t, jm, j, s);
    // Low sun: warmer, and weaker through the long path of air — the rose
    // light on the summits at sunset. The beam is the beam: twilight does
    // not dim a peak the sun still reaches.
    vec3 sunCol = mix(vec3(1.0, 0.96, 0.9), vec3(1.0, 0.55, 0.42), smoothstep(14.0, 0.5, uSunEl));
    float beam = mix(0.6, 1.0, smoothstep(2.0, 20.0, uSunEl));
    // The sky's own light, bluish, from above; it fades through twilight.
    float skyLevel = 0.12 + 0.88 * smoothstep(-9.0, 10.0, uSunEl);
    vec3 amb = mix(vec3(0.62, 0.7, 0.82), uMid, 0.3) * (0.55 + 0.45 * n.z);
    col = base * (0.45 * skyLevel * amb + beam * sunCol * lam * sh * uSunUp);
    // A camera opens up when the light is low: a dim scene, not a black one —
    // until night, when it is night.
    col *= mix(1.0, 1.6, smoothstep(25.0, 1.0, uSunEl) * smoothstep(-8.0, -2.0, uSunEl));
    col += NIGHT * (0.8 + 0.4 * grain) * (1.0 - smoothstep(-10.0, -1.0, uSunEl));
  }
  // the air between: far ground fades into the haze, warmer towards the sun
  float hz = (1.0 - exp(-d / 16000.0)) * (uOverlay > 0.5 ? 0.45 : 1.0);
  col = mix(col, uHaze, 0.82 * hz) + glowAt(dir) * hz * 0.5;

  // the skyline's edge, blended over a pixel
  float edge = clamp((topMax - el) / pxDeg + 0.5, 0.0, 1.0);
  outColor = uOverlay > 0.5 ? vec4(col, edge) : vec4(mix(sky, col, edge), 1.0);
}`;

// ---- the GPU side ---------------------------------------------------------------

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`photo view shader: ${log}`);
  }
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`photo view program: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let k = 0; k < n; k++) {
    const info = gl.getActiveUniform(p, k);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

const c3 = (a) => [a[0] / 255, a[1] / 255, a[2] / 255];

export class PhotoView {
  /** Can this browser draw it? */
  static supported() {
    try {
      const c = document.createElement('canvas');
      return !!c.getContext('webgl2');
    } catch { return false; }
  }

  constructor(canvas, { overlay = false } = {}) {
    this.canvas = canvas;
    this.overlay = overlay;      // drawn over the camera: no sky, see-through (the canvas's own opacity)
    this.ready = false;
    this.horizon = null;
    this.anchor = null;          // fixed point for the ground texture
    this.lastSig = '';
    this.shadowSig = '';
    this.frames = 0;
    this.maxScale = null;        // chosen after timing a frame
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ready = false; this.lastSig = ''; });
    canvas.addEventListener('webglcontextrestored', () => this.init());
    this.init();
  }

  init() {
    try {
      const gl = this.canvas.getContext('webgl2', { antialias: false, alpha: this.overlay, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
      if (!gl) return;
      this.gl = gl;
      this.view = program(gl, VS, FS_VIEW);
      this.shadow = program(gl, VS, FS_SHADOW);
      this.vao = gl.createVertexArray();
      this.texRays = gl.createTexture();
      this.texDist = gl.createTexture();
      this.texShadow = gl.createTexture();
      this.fbo = gl.createFramebuffer();
      for (const tex of [this.texRays, this.texDist, this.texShadow]) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      // the northern lights: smooth between degrees, round the full circle of azimuth; none until set
      this.texAurora = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texAurora);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      this.auroraShown = null;     // the version of the northern lights on the GPU
      this.uploaded = null;
      this.ready = true;
    } catch (e) {
      console.warn('[SkylineAR] photo view unavailable:', e?.message ?? e);
      this.ready = false;
    }
  }

  /** The rays to draw from (horizon.js); uploaded on the next frame. */
  setHorizon(h) {
    if (h === this.horizon) return;
    this.horizon = h;
    this.lastSig = '';
    this.shadowSig = '';
  }

  /** Does this horizon carry what the view needs? */
  static usable(h) { return !!h?.rayH && !!h?.rayD && h.nd > 1 && h.n > 1; }

  /**
   * The northern lights to lay into the sky (aurora.js auroraSky: { tex, w, h, version }), or null for none.
   * How bright: draw()'s auroraGain.
   */
  setAurora(a) {
    if ((a?.version ?? null) === (this.aurora?.version ?? null)) return;
    this.aurora = a ?? null;
    this.lastSig = '';
  }

  _upload(H) {
    const gl = this.gl;
    const n = H.n, nd = H.nd;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (n > max || nd > max) throw new Error(`rays ${nd}×${n} exceed the GPU's ${max}`);
    // (height, highest apparent angle so far) for every step of every ray
    const R2 = 2 * EFFECTIVE_EARTH_RADIUS;
    const data = new Float32Array(n * nd * 2);
    for (let i = 0; i < n; i++) {
      let m = -90;
      for (let j = 0; j < nd; j++) {
        const hh = H.rayH[i * nd + j], d = H.rayD[j];
        m = Math.max(m, Math.atan2(hh - H.obsElev - (d * d) / R2, d) / DEG);
        data[(i * nd + j) * 2] = hh;
        data[(i * nd + j) * 2 + 1] = m;
      }
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.texRays);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, nd, n, 0, gl.RG, gl.FLOAT, data);
    gl.bindTexture(gl.TEXTURE_2D, this.texDist);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, nd, 1, 0, gl.RED, gl.FLOAT, H.rayD);
    gl.bindTexture(gl.TEXTURE_2D, this.texShadow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, nd, n, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texShadow, 0);
    this.shadowOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.sched = scheduleOf(H.rayD);
    this.uploaded = H;
    // The ground texture hangs from a fixed point, so it stays put on the
    // ground as you move; a new one only after a long jump.
    const kx = 111320 * Math.cos(H.lat * DEG);
    if (!this.anchor || Math.abs(H.lat - this.anchor.lat) > 3 || Math.abs(H.lon - this.anchor.lon) > 6) {
      this.anchor = { lat: Math.round(H.lat * 2) / 2, lon: Math.round(H.lon * 2) / 2 };
    }
    this.origin = [(H.lon - this.anchor.lon) * kx, (H.lat - this.anchor.lat) * 110540];
  }

  _common(u, H, sunDir) {
    const gl = this.gl;
    gl.uniform1i(u.uRays, 0);
    gl.uniform1i(u.uDist, 1);
    gl.uniform1i(u.uN, H.n);
    gl.uniform1i(u.uND, H.nd);
    gl.uniform1f(u.uAzStep, H.azStep);
    gl.uniform1f(u.uObsElev, H.obsElev);
    gl.uniform1f(u.uR2, 2 * EFFECTIVE_EARTH_RADIUS);
    gl.uniform1f(u.uMaxDist, H.rayD[H.nd - 1]);
    gl.uniform3fv(u.uSun, sunDir);
  }

  /**
   * Draw a frame. Skips the GPU work when nothing it shows has changed (the
   * canvas keeps the last picture). Returns false when it cannot draw.
   *
   * o: { basis, focal, w, h (CSS px), dpr, sun ({azimuth, elevation,
   *      refraction} or null), atmo (renderer.atmosphereFor), date,
   *      auroraGain (0–1: the northern lights set with setAurora, how bright) }
   */
  draw({ basis, focal, w, h, dpr = 1, sun, atmo, date = new Date(), auroraGain = 0 }) {
    const H = this.horizon;
    if (!this.ready || !PhotoView.usable(H)) return false;
    const gl = this.gl;
    try {
      if (this.uploaded !== H) this._upload(H);
    } catch (e) {
      console.warn('[SkylineAR] photo view:', e?.message ?? e);
      return false;
    }

    // Backing store: the screen's pixels, at most twice the CSS size — and
    // less on a GPU that turns out slow (a software one, an old phone): the
    // third frame is timed once, and the size chosen for about 60 frames a
    // second.
    const scale = Math.min(this.maxScale ?? 1, Math.max(1, dpr));
    const bw = Math.round(w * scale), bh = Math.round(h * scale);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
      this.lastSig = '';
    }

    const sEl = sun ? sun.elevation + (sun.refraction ?? 0) : 30;
    const sAz = sun ? sun.azimuth : 200;
    const sunDir = [Math.sin(sAz * DEG) * Math.cos(sEl * DEG), Math.cos(sAz * DEG) * Math.cos(sEl * DEG), Math.sin(sEl * DEG)];
    const lines = snowLine(H.lat, date);

    const r4 = (v) => Math.round(v * 1e4) / 1e4;
    const gain = this.aurora && !this.overlay ? Math.max(0, Math.min(1, auroraGain)) : 0;
    const sig = [basis.f.x, basis.f.y, basis.f.z, basis.u.x, basis.u.y, basis.u.z].map(r4).join(',') +
      `|${focal.toFixed(2)}|${bw}x${bh}|${sAz.toFixed(2)},${sEl.toFixed(2)}|${atmo.light.toFixed(3)}|${lines.snow.toFixed(0)}` +
      `|${gain > 0 ? `${this.aurora.version},${gain.toFixed(2)}` : '-'}`;
    if (sig === this.lastSig) return true;
    this.lastSig = sig;

    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texRays);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texDist);

    // shadows, again only when the sun or the place has moved
    const sunUp = sEl > -0.5;
    const shadowSig = `${sAz.toFixed(1)},${sEl.toFixed(1)}`;
    if (sunUp && this.shadowOk && this.shadowSig !== shadowSig) {
      const { p, u } = this.shadow;
      gl.useProgram(p);
      this._common(u, H, sunDir);
      const S = this.sched;
      gl.uniform4f(u.uSched, S.start, S.minStep, S.g, S.maxStep);
      gl.uniform4f(u.uSched2, S.j1, S.d1, S.j2, S.d2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, H.nd, H.n);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.shadowSig = shadowSig;
    }

    const { p, u } = this.view;
    gl.useProgram(p);
    this._common(u, H, sunDir);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texShadow);
    gl.uniform1i(u.uShadow, 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.texAurora);
    if (gain > 0 && this.auroraShown !== this.aurora.version) {
      const A = this.aurora;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, A.w, A.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, A.tex);
      this.auroraShown = A.version;
    }
    gl.uniform1i(u.uAurora, 3);
    gl.uniform1f(u.uAuroraGain, gain);
    gl.uniform1f(u.uShadowOn, sunUp && this.shadowOk ? 1 : 0);
    gl.uniform1f(u.uOverlay, this.overlay ? 1 : 0);
    gl.uniform1f(u.uObsGround, H.obsGround);
    gl.uniform3f(u.uF, basis.f.x, basis.f.y, basis.f.z);
    gl.uniform3f(u.uU, basis.u.x, basis.u.y, basis.u.z);
    gl.uniform3f(u.uRt, basis.r.x, basis.r.y, basis.r.z);
    gl.uniform1f(u.uFocal, focal);
    gl.uniform2f(u.uSize, w, h);
    gl.uniform1f(u.uScale, bw / w);
    gl.uniform1f(u.uSunEl, sEl);
    gl.uniform1f(u.uSunUp, Math.min(1, Math.max(0, (sEl + 0.5) / 2)));
    gl.uniform3fv(u.uTop, c3(atmo.top));
    gl.uniform3fv(u.uMid, c3(atmo.mid));
    gl.uniform3fv(u.uHor, c3(atmo.horizon));
    gl.uniform3fv(u.uHaze, c3(atmo.haze));
    gl.uniform3fv(u.uGlowCol, c3(atmo.glowColor));
    gl.uniform1f(u.uGlow, Math.min(0.75, atmo.glow));
    gl.uniform1f(u.uLight, atmo.light);
    gl.uniform2fv(u.uOrigin, this.origin);
    gl.uniform1f(u.uSnow, lines.snow);
    gl.uniform1f(u.uGreen, lines.green);
    gl.viewport(0, 0, bw, bh);
    const timing = this.maxScale == null && ++this.frames === 3;
    const t0 = timing ? performance.now() : 0;
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (timing) {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));    // wait for it, once
      const ms = performance.now() - t0;                  // at 1×
      this.frameMs = ms;
      this.maxScale = ms * 4 <= 16 ? 2 : ms * 2.25 <= 16 ? 1.5 : ms * 1.56 <= 16 ? 1.25 : 1;
      this.lastSig = '';                                  // redraw at the chosen size
      if (this.maxScale > 1) setTimeout(() => this.onRedraw?.(), 0);
    }
    return true;
  }

  /** Forget the GPU side (the app switched the look off). */
  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const t of [this.texRays, this.texDist, this.texShadow, this.texAurora]) gl.deleteTexture(t);
    gl.deleteFramebuffer(this.fbo);
    gl.deleteProgram(this.view?.p);
    gl.deleteProgram(this.shadow?.p);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.ready = false;
  }
}
