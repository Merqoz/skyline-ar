// A made-up fjord world for Align's tests: steep walls, side valleys and
// sixty summits (as in test/nogps.test.mjs), its skyline all the way round
// (horizon.js), and camera pictures of it (skyframes.mjs makeFrame painting
// the skyline a camera would see, with weather).
import { makeFrame } from './skyframes.mjs';
import { computeHorizon } from '../../js/horizon.js';
import { drawnRows } from '../../js/align.js';
import { projectSkylinePoints } from '../../js/renderer.js';
import { DEG, dirFromAzEl } from '../../js/geo.js';

export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

const O = { lat: 62.55, lon: 7.4 };
const ky = 111320, kx = 111320 * Math.cos(O.lat * DEG);
const toXY = (lat, lon) => ({ x: (lon - O.lon) * kx, y: (lat - O.lat) * ky });
export const toLL = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });

const peaks = [];
{
  const rand = rng(11);
  while (peaks.length < 60) {
    const x = (rand() * 2 - 1) * 26000, y = (rand() * 2 - 1) * 26000;
    if (Math.abs(y) < 3500) continue;
    peaks.push({ x, y, h: 1000 + rand() * 900, r: 1200 + rand() * 1800 });
  }
}
function fjordXY(x, y) {
  const w = 1000 + 250 * Math.sin(x / 2600) + 120 * Math.sin(x / 830);
  const ay = Math.abs(y);
  if (ay < w) return 0;
  const side = y > 0 ? 1 : -1;
  let crest = 850 + 350 * Math.sin(x / 1900 + side) + 220 * Math.sin(x / 640 + 2 * side) + 120 * Math.sin(x / 270 + side);
  const g1 = Math.exp(-(((x - 2600 * side) / 450) ** 2)), g2 = Math.exp(-(((x + 5200) / 380) ** 2));
  crest *= (1 - 0.85 * g1) * (1 - 0.7 * g2);
  let h = Math.min(crest, (ay - w) * 0.95);
  for (const p of peaks) {
    const r = Math.hypot(x - p.x, y - p.y);
    if (r < p.r) h = Math.max(h, p.h * (1 - r / p.r) + 300 * (r / p.r));
  }
  return Math.max(0, h);
}
const elev = (lat, lon) => { const p = toXY(lat, lon); return fjordXY(p.x, p.y); };
export const store = { trySample: (la, lo) => elev(la, lo), ensure: async () => {}, sample: async (la, lo) => elev(la, lo) };

/** The skyline all the way round from x, y metres east and north of the fjord's origin. */
export async function horizonAt(x, y) {
  const p = toLL(x, y);
  return computeHorizon(store, p.lat, p.lon, 30000, { fast: true, azStep: 0.1, eyeHeight: 2 });
}

/** A camera basis from heading, pitch and roll (degrees). */
export function basisFor(heading, pitch, roll = 0) {
  const f = dirFromAzEl(heading, pitch);
  let u = { x: -f.x * f.z, y: -f.y * f.z, z: 1 - f.z * f.z };
  const n = Math.hypot(u.x, u.y, u.z);
  u = { x: u.x / n, y: u.y / n, z: u.z / n };
  const r = { x: f.y * u.z - f.z * u.y, y: f.z * u.x - f.x * u.z, z: f.x * u.y - f.y * u.x };
  const c = Math.cos(roll * DEG), s = Math.sin(roll * DEG);
  return { f, u: { x: u.x * c + r.x * s, y: u.y * c + r.y * s, z: u.z * c + r.z * s },
    r: { x: r.x * c - u.x * s, y: r.y * c - u.y * s, z: r.z * c - u.z * s } };
}

/** A phone held upright: the view on screen, and Align's picture of it (320 wide). */
export const VIEW = { vw: 390, vh: 844, W: 320 };
VIEW.H = Math.round(VIEW.W * VIEW.vh / VIEW.vw);
export const focalOf = (vfov) => (VIEW.vh / 2) / Math.tan((vfov / 2) * DEG);

/** The picture a camera with this basis and vertical field of view takes of horizon h, in the weather given. */
export function picture(h, basis, vfov, weather = {}, seed = 1) {
  const { y } = drawnRows(projectSkylinePoints(h, basis, focalOf(vfov), VIEW.vw, VIEW.vh, 2), VIEW.vw, VIEW.W, 0);
  const at = (x) => {
    const i = Math.max(0, Math.min(VIEW.W - 1, x)), j = Math.floor(i), u = i - j;
    const a = y[j], b = y[Math.min(VIEW.W - 1, j + 1)];
    return Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * u : (Number.isFinite(a) ? a : b);
  };
  return makeFrame({ W: VIEW.W, H: VIEW.H, seed, skyline: at, ...weather }).img;
}
