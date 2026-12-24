// Tests for the sun and the moon as Align's compass (js/celestial.js), on
// made-up pictures: the moon at night found to a fraction of a pixel; a lamp
// at another height left out, one as bright beside it making it doubtful;
// the moon under the skyline, a sky as bright as the moon, a bright cloud
// where the sun should be and a sun cut by the picture's edge not taken; the
// compass's error worked out from where it is seen; and the glow of a low
// sun telling along which line the view points, toward the sun or away.
import assert from 'node:assert/strict';
import { BODY, findDisc, fromPicture, glowAgrees, glowCue, skyFix, toPicture } from '../js/celestial.js';
import { turnBasis } from '../js/align.js';
import { dirFromAzEl } from '../js/geo.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const W = 320, H = 620, PPD = 6.7;
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A picture from a colour for each pixel, with a little noise. */
function picture(fill, seed = 1) {
  const r = rng(seed), data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = fill(x + 0.5, y + 0.5), i = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = c[k] + (r() - 0.5) * 4;
    data[i + 3] = 255;
  }
  return { width: W, height: H, data };
}
/** A bright disc (r px, clipped inside) with a bloom falling off round it, over a colour `under`. */
const disc = (cx, cy, r, under, bloom = 0.6) => (x, y) => {
  const d = Math.hypot(x - cx, y - cy), inside = Math.max(0, Math.min(1, r + 0.5 - d));
  const glow = bloom * 255 * Math.exp(-Math.max(0, d - r) / (0.9 * r));
  return under.map(v => Math.min(255, v * (1 - inside) + 255 * inside + glow * (1 - inside)));
};
const NIGHT = [18, 20, 34], LAND = [8, 9, 8];
const night = (extra = []) => (x, y) => {
  if (y > 400) return LAND;
  for (const f of extra) { const c = f(x, y); if (c) return c; }
  return NIGHT;
};
const lineAt = (row) => ({ y: new Float32Array(W).fill(row) });
const moonAt = (cx, cy) => (x, y) => (Math.hypot(x - cx, y - cy) < 14 ? disc(cx, cy, 2.2, NIGHT)(x, y) : null);

console.log('celestial.js — finding the moon and the sun');
{
  const img = picture(night([moonAt(171.3, 140.7)]));
  const d = findDisc(img, { kind: 'moon', pred: { x: 165, y: 143 }, winX: 60 * PPD, winY: 2.5 * PPD, ppd: PPD, line: lineAt(400) });
  ok(d.found && Math.abs(d.x - 171.3) < 0.15 && Math.abs(d.y - 140.7) < 0.15,
    `the moon at night, looked for 6 px off where it should be: found at (${d.x?.toFixed(2)}, ${d.y?.toFixed(2)}), truly (171.30, 140.70), ${d.dDeg?.toFixed(2)}° wide`);
  // a lamp's reflection in the window, 4.5° lower: outside the phone's sense of level, never looked at
  const lamp = picture(night([moonAt(171.3, 140.7), moonAt(120, 170.9)]), 2);
  const dl = findDisc(lamp, { kind: 'moon', pred: { x: 165, y: 143 }, winX: 60 * PPD, winY: 2.5 * PPD, ppd: PPD, line: lineAt(400) });
  ok(dl.found && Math.abs(dl.x - 171.3) < 0.15, 'a lamp as bright 4.5° lower (a reflection in the window): left out, the moon found');
  // one as bright at the same height, 12° along: which is the moon? Not taken
  const two = picture(night([moonAt(171.3, 140.7), moonAt(251.3, 141.2)]), 3);
  const d2 = findDisc(two, { kind: 'moon', pred: { x: 165, y: 143 }, winX: 60 * PPD, winY: 2.5 * PPD, ppd: PPD, line: lineAt(400) });
  ok(!d2.found && d2.why === 'ambiguous' && d2.alts?.length === 2 && d2.alts.some(a => Math.abs(a.x - 171.3) < 0.3) && d2.alts.some(a => Math.abs(a.x - 251.3) < 0.3),
    `two alike at the moon's height: not taken by itself (${d2.why}), both handed back to choose from — at x ${d2.alts?.map(a => a.x.toFixed(1)).join(' and ')}`);
  // searched across the whole picture with each blob's height checked (a phone held at a slant): the lamp is not at
  // the moon's height, the moon is
  const dh = findDisc(lamp, { kind: 'moon', pred: { x: 160, y: 150 }, winX: W, winY: 10 * PPD, ppd: PPD, line: lineAt(400), accept: (x, y) => Math.abs(y - 140.7) < 2.5 * PPD });
  ok(dh.found && Math.abs(dh.x - 171.3) < 0.15 && dh.cands.some(c => c.why === 'height'), 'across the whole picture, each blob’s height checked: the lamp left out for its height, the moon found');
  // once Align holds the view, the window is a little either way: the other is not in it
  const d3 = findDisc(two, { kind: 'moon', pred: { x: 170, y: 141 }, winX: 2 * PPD, winY: 1.2 * PPD, ppd: PPD, line: lineAt(400) });
  ok(d3.found && Math.abs(d3.x - 171.3) < 0.15, 'held, looked for 2° either way: the moon alone');
  // the moon under the camera's skyline: a light on the land, not the moon
  const dLand = findDisc(img, { kind: 'moon', pred: { x: 171, y: 141 }, winX: 3 * PPD, winY: 2.5 * PPD, ppd: PPD, line: lineAt(135) });
  ok(!dLand.found && dLand.cands.some(c => c.why === 'land'), 'under the camera’s skyline: a light on the land, not taken');
  // a day sky about as bright as the moon can be
  const day = picture(() => [228, 236, 244], 4);
  ok(findDisc(day, { kind: 'moon', pred: { x: 160, y: 200 }, winX: 40, winY: 17, ppd: PPD }).why === 'bright', 'a day sky nearly as bright as the moon: too bright to tell');
}
{
  // the sun in a pale winter sky, clipped and blooming; a bright cloud where it should be; a sun cut by the edge
  const SKY = (x, y) => [150 + y * 0.08, 175 + y * 0.05, 210];
  const sunAt = (cx, cy, r = 7) => (x, y) => (y > 450 ? LAND : disc(cx, cy, r, SKY(x, y), 0.25)(x, y));
  const img = picture(sunAt(100.4, 200.2), 5);
  const d = findDisc(img, { kind: 'sun', pred: { x: 92, y: 203 }, winX: 60 * PPD, winY: 2.5 * PPD, ppd: PPD, line: lineAt(450) });
  ok(d.found && Math.abs(d.x - 100.4) < 0.2 && Math.abs(d.y - 200.2) < 0.2,
    `the sun: found at (${d.x?.toFixed(2)}, ${d.y?.toFixed(2)}), truly (100.40, 200.20), ${d.dDeg?.toFixed(1)}° wide with its bloom`);
  const cut = picture(sunAt(3, 200.2), 6);
  ok(!findDisc(cut, { kind: 'sun', pred: { x: 6, y: 200 }, winX: 20, winY: 17, ppd: PPD, line: lineAt(450) }).found, 'a sun cut by the picture’s edge: its middle unknown, not taken');
  const cloud = picture((x, y) => (y > 450 ? LAND : x > 60 && x < 150 && y > 170 && y < 230 ? [255, 255, 255] : SKY(x, y)), 7);
  const dc = findDisc(cloud, { kind: 'sun', pred: { x: 100, y: 200 }, winX: 40, winY: 17, ppd: PPD, line: lineAt(450) });
  ok(!dc.found, `a bright cloud where the sun should be: not a sun (${dc.why}${dc.cands ? `; ${dc.cands.map(c => c.why).join(', ')}` : ''})`);
  ok(BODY.sun.clearDeg > BODY.moon.clearDeg, 'the sun must stand clearer of the terrain than the moon: its bloom is wider');
}

console.log('celestial.js — the compass from what is seen');
{
  // the camera truly looks at 200° and a little up; the app believes 202°: the moon is seen 2° from where it is drawn
  const vw = 393, vh = 761, focal = 520;
  const lvl = (az, el) => { const f = dirFromAzEl(az, el), up = { x: 0, y: 0, z: 1 }; const d = f.x * up.x + f.y * up.y + f.z * up.z;
    const u0 = { x: up.x - d * f.x, y: up.y - d * f.y, z: up.z - d * f.z }, n = Math.hypot(u0.x, u0.y, u0.z), u = { x: u0.x / n, y: u0.y / n, z: u0.z / n };
    return { f, u, r: { x: f.y * u.z - f.z * u.y, y: f.z * u.x - f.x * u.z, z: f.x * u.y - f.y * u.x } }; };
  const truth = lvl(200, 4), believed = turnBasis(truth, 2, 0);
  const body = { kind: 'moon', az: 207.3, el: 15.2 };
  const p = toPicture(truth, focal, vw, vh, W, body.az, body.el);
  const back = fromPicture(truth, focal, vw, vh, W, p.x, p.y);
  ok(Math.abs(back.az - body.az) < 1e-6 && Math.abs(back.el - body.el) < 1e-6, 'a direction to the picture and back: the same direction');
  const fix = skyFix(body, p.x, p.y, { basis: believed, focal, vw, vh, W });
  ok(Math.abs(fix.turnDeg + 2) < 0.005 && Math.abs(fix.tiltDeg) < 0.05 && fix.sigmaDeg >= BODY.moon.sigmaDeg,
    `believed 2° clockwise of the truth: turn the view ${fix.turnDeg.toFixed(3)}°, tilt ${fix.tiltDeg.toFixed(3)}°, sure to ${fix.sigmaDeg.toFixed(2)}° (off the middle ${fix.off.toFixed(1)}°)`);
  const edge = skyFix(body, 10, 40, { basis: believed, focal, vw, vh, W });
  ok(edge.sigmaDeg > fix.sigmaDeg, `seen near the picture's corner, less sure (${edge.sigmaDeg.toFixed(2)}° against ${fix.sigmaDeg.toFixed(2)}°): lenses bend there`);
}

console.log('celestial.js — the glow');
{
  // a sky band over a skyline at row 300, brightest toward the sun (sun 8° right of the view's true middle)
  const trueHeading = 190, sunAz = 198, cx = W / 2;
  // (a low sun's glow over the horizon: most of its light within twenty-odd degrees of the sun's bearing)
  const glowSky = (sun, base = 110, amp = 100) => (x, y) => {
    if (y > 300) return LAND;
    const az = trueHeading + (x - cx) / PPD, g = Math.exp(-0.5 * (((az - sun + 540) % 360 - 180) / 25) ** 2);
    const L = base + amp * g;
    return [L + 30 * g, L, L - 25 * g];
  };
  const line = lineAt(300);
  const img = picture(glowSky(sunAz), 8);
  const azRight = (x) => trueHeading + (x + 0.5 - cx) / PPD;
  const cue = glowCue(img, line, PPD, azRight, sunAz);
  ok(cue && Math.abs(((cue.headings[0] - trueHeading + 540) % 360) - 180) < 3 && glowAgrees(cue, trueHeading) && glowAgrees(cue, trueHeading + 180) && !glowAgrees(cue, trueHeading + 90),
    `the glow's brightest part in the picture: the view points along the sun's line (${cue?.headings.map(h => h.toFixed(0)).join('° or ')}°, truly ${trueHeading}°), so a view turned a quarter round disagrees`);
  // the compass 60° out: the view believed at 250°, the glow says 190° (or 10°)
  const azWrong = (x) => azRight(x) + 60;
  const cw = glowCue(img, line, PPD, azWrong, sunAz);
  ok(cw && !glowAgrees(cw, trueHeading + 60) && glowAgrees(cw, trueHeading), `believed 60° off: the glow disagrees with the belief and agrees with the truth (${cw?.headings[0].toFixed(0)}°)`);
  // only a slope (the sun 40° off to one side, out of the picture): it could be anywhere past the edge — no cue
  ok(glowCue(picture(glowSky(trueHeading + 45), 9), line, PPD, azRight, trueHeading + 45) === null, 'the glow only rising toward one edge: no cue (the sun could be anywhere past it)');
  ok(glowCue(picture(glowSky(sunAz, 150, 0), 10), line, PPD, azRight, sunAz) === null, 'an even sky: no cue');
}

console.log(`\nCELESTIAL: ${pass} checks passed`);
