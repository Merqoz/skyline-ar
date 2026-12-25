// Tests for js/app/sees.js — what the camera sees, from the sky model's
// answer: where the sky meets the land in each column, how sure the model
// is, and whether that is a mountain, low land, or over any terrain (a
// cloud's edge the model took for land); and the line of text about it.
// Run from the project root:  node test/sees.test.mjs
import assert from 'node:assert/strict';
import { SEES, readSees, seesText, skylineRow } from '../js/app/sees.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const DEG = Math.PI / 180;

/**
 * A made-up answer: a level camera looking north; per column the skyline's elevation (null: all sky) and what lies
 * around it — nearEdge: degrees of something near just under the edge (the model's "near"), seaBelow: the sea under
 * that (sky-like, unsure), bar: [top, bottom] elevations of a bar across the sky, strip: a window's frame along the
 * top with light on its edge.
 */
function answer(cols, { focal = 300, vw = 150, vh = 300, h = 120, pitchCorr = 0, heading = 0 } = {}) {
  const w = cols.length, n = w * h;
  const sky = new Float32Array(n), land = new Float32Array(n), near = new Float32Array(n);
  const a = heading * DEG;
  const basis = { f: { x: Math.sin(a), y: Math.cos(a), z: 0 }, u: { x: 0, y: 0, z: 1 }, r: { x: Math.cos(a), y: -Math.sin(a), z: 0 } };
  for (let x = 0; x < w; x++) {
    const c = cols[x];
    for (let y = 0; y < h; y++) {
      const i = y * w + x, el = Math.atan((vh / 2 - ((y + 0.5) / h) * vh) / focal) / DEG;
      const above = c.el == null || el > c.el;
      if (c.unsure) { sky[i] = above ? 0.55 : 0.35; land[i] = 1 - sky[i]; continue; }
      sky[i] = above ? 0.95 : 0.03; land[i] = above ? 0.04 : 0.9; near[i] = above ? 0.01 : 0.07;
      if (c.nearEdge && !above && el > c.el - c.nearEdge) { sky[i] = 0.03; near[i] = 0.7; land[i] = 0.27; }
      else if (c.seaBelow && !above && el <= c.el - (c.nearEdge ?? 0)) { sky[i] = 0.6; land[i] = 0.3; near[i] = 0.1; }
      if (c.bar && el <= c.bar[0] && el > c.bar[1]) { sky[i] = 0.03; near[i] = 0.9; land[i] = 0.07; }
      if (c.strip && y < 3) { sky[i] = 0.9; land[i] = 0.05; near[i] = 0.05; } else if (c.strip && y < 12) { sky[i] = 0.05; land[i] = 0.25; near[i] = 0.7; }
    }
  }
  return { at: 1000, w, h, sky, land, near, basis, focal, vw, vh, pitchCorr };
}
const run = (k, el, extra = {}) => Array.from({ length: k }, () => ({ el, ...extra }));

console.log('sees.js — mountains, low land, clouds’ edges');
{
  // 60 columns: 6 unsure, 21 on a ridge 2° up, 16 on low land 0.2° up, 6 on a cloud's edge 8° up, 7 with something
  // near in front of the edge (a lamp: 6° of it), 4 all sky
  const cols = [...run(6, 1, { unsure: true }), ...run(21, 2), ...run(16, 0.2), ...run(6, 8), ...run(7, 2, { nearEdge: 6 }), ...run(4, null)];
  const m = answer(cols);
  const s = readSees(m, { eyeM: 5, top: () => 3 });
  const share = (k) => Math.round(s[k] * 60);
  ok(share('mountains') === 21 && share('low') === 16 && share('high') === 6 && share('near') === 7 && share('unsure') === 6 && share('none') === 4,
    `each column told: ${share('mountains')} on mountains, ${share('low')} low land, ${share('high')} over any terrain (a cloud's edge), ${share('near')} something near at the edge, ${share('unsure')} unsure, ${share('none')} all sky`);
  ok(s.sees && s.sure > 0.8 && SEES.minShare <= s.mountains, `it sees mountains (${Math.round(s.mountains * 100)}% of the view, sure ${s.sure.toFixed(2)})`);
  const d = s.dirs[16], X = ((16 + 0.5) / 60) * 150 - 75;
  const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
  ok(Math.abs(d.el - 2) < 0.25 && Math.abs(wrap(d.az - Math.atan(X / 300) / DEG)) < 0.05 && d.kind === 'mountain',
    `each point keeps the bearing and height it was seen at (${d.az.toFixed(2)}°, ${d.el.toFixed(2)}°), to stay on the land as the phone moves`);
  const turned = readSees(answer(cols, { heading: 80 }), { eyeM: 5, top: () => 3 });
  ok(Math.abs(wrap(turned.dirs[16].az - (80 + Math.atan(X / 300) / DEG))) < 0.05, 'looking east, the bearings turn with it');
  const noTop = readSees(m, { eyeM: 5 });
  ok(Math.round(noTop.mountains * 60) === 27 && noTop.high === 0, 'with no terrain to go by, a cloud’s edge high up passes for a mountain: why the terrain is asked');
  // the far land the model takes for something near: a thin dark band between the sky and the sea (a coast, hills far
  // off), with mountains in it — taken for land, where land can be
  const coast = readSees(answer([...run(20, 1.5, { nearEdge: 1.2, seaBelow: true }), ...run(20, 0.1, { nearEdge: 1, seaBelow: true })]), { eyeM: 5, top: () => 2 });
  ok(Math.round(coast.mountains * 40) === 20 && Math.round(coast.low * 40) === 20 && coast.near === 0 && coast.sure >= SEES.sure,
    `a thin band the model calls near, between the sky and the sea, is the far land: ${Math.round(coast.mountains * 40)} on mountains, ${Math.round(coast.low * 40)} low, none near (sure ${coast.sure.toFixed(2)})`);
  const toohigh = readSees(answer(run(20, 9, { nearEdge: 1.2, seaBelow: true })), { eyeM: 5, top: () => 2 });
  ok(toohigh.near === 1, 'the same band far over any terrain within reach is no land: something near');
  // a bar across the sky (clear sky under it) and a window's frame along the top with light on its edge: read on
  // past both to the ridge
  const barred = readSees(answer(run(20, 2, { bar: [7, 5] })), { eyeM: 5, top: () => 3 });
  ok(barred.mountains === 1, 'a bar across the sky, clear sky under it: read on below it, to the ridge');
  const framed = answer(run(20, 2, { strip: true }));
  ok(readSees(framed, { eyeM: 5, top: () => 3 }).mountains === 1 && skylineRow(framed, 3).ty > 50,
    `a window's frame along the top, light on its edge (sky to the model): read on past it, to the ridge (row ${skylineRow(framed, 3).ty})`);
  ok(s.dirs[0].kind === 'unsure' && s.dirs[52] === null && s.dirs[59] === null, 'unsure where the sky is only half sure; nothing kept where something stands in front, or where it is all sky');
  // Align had tilted the view 1.5° up (its own guess): the horizon is the phone's own, so a skyline 2° up is 0.5° up — low land
  const tilted = readSees(answer(run(20, 2), { pitchCorr: 1.5 }), { eyeM: 5, top: () => 3 });
  ok(tilted.low === 1 && !tilted.sees, 'the horizon comes from the phone’s own sense of level, not Align’s tilt (a skyline 2° up, with 1.5° of that Align’s, is low land)');
  const flat = readSees(answer(run(40, 0.2)), { eyeM: 5, top: () => 0.5 });
  ok(!flat.sees && flat.low === 1 && flat.sure === 0, 'a flat horizon only: no mountains seen');
  const few = readSees(answer([...run(3, 2), ...run(37, 0.2)]), { eyeM: 5, top: () => 3 });
  ok(!few.sees && few.mountains > 0, `a sliver of mountain (${Math.round(few.mountains * 100)}%) is too little to match`);
}
{
  const s = { mountains: 0.31, low: 0.02, high: 0.33, unsure: 0.3, none: 0.04, sure: 0.77, sees: true };
  ok(seesText(s, { state: 'searching', last: { reason: 'ambiguous', verified: { distinct: 0.81 } } }) === 'Mountains seen: 31% of the view, sure 0.77\nAlign: two places fit alike (0.81)',
    `the line of text: “${seesText(s, { state: 'searching', last: { reason: 'ambiguous', verified: { distinct: 0.81 } } }).replace('\n', ' / ')}”`);
  const none = { ...s, mountains: 0, sees: false, low: 0.4, high: 0.3, near: 0 };
  ok(/^No mountains seen \(low land 40%; over any terrain \(clouds\?\) 30%; unsure 30%\)\nAlign: waiting for mountains$/.test(seesText(none, { state: 'searching', waiting: 'no-mountains' })),
    `with none: “${seesText(none, { state: 'searching', waiting: 'no-mountains' }).replace('\n', ' / ')}”`);
  ok(seesText(s, { state: 'locked', last: { yawOk: true, rmsDeg: 0.134 } }).endsWith('Align: aligned, fits to 0.13°') &&
     seesText(null, { model: false, state: 'off' }) === 'Sky model off (Settings → Experimental)\nAlign by itself: off',
    'locked, it says how closely it fits; with the model off, it says so');
  const far = seesText(s, { state: 'searching', last: { yawOk: true, rmsDeg: 0.12, outsideDeg: -24.6, bandDeg: 10 } });
  ok(far.endsWith('Align: the skyline fits 25° from the compass — more than it moves by itself (±10°): tap ⌖'),
    `following the compass, a fit beyond the band is told, not taken: “${far.split('\n')[1]}”`);
}

console.log(`\nSEES: ${pass} checks passed`);
