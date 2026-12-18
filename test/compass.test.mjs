// Tests for the compass at the top (js/compasstape.js): every style draws
// cleanly at every heading, names sit where their directions are, the tape
// wraps through north, and the heading reads as the old card did.
import assert from 'node:assert/strict';
import { COMPASS_STYLES, TAPE_HEIGHT, drawCompassTape, fmtHeading, styleOf, tapeLabel } from '../js/compasstape.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${a.toFixed(2)}, want ${b.toFixed(2)})`);

/** A context that refuses bad numbers and remembers every text it was asked to write. */
function recorder() {
  const texts = [];
  const shifts = [];
  const num = (where, ...v) => {
    for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`${where}: ${x}`);
  };
  let tx = 0, ty = 0;
  const grad = { addColorStop: (o, c) => { num('stop', o); if (o < 0 || o > 1 || !/^rgba?\(|^#/.test(c)) throw new Error(`stop ${o} ${c}`); } };
  return {
    texts, shifts,
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '', textAlign: '', textBaseline: '',
    clearRect: (...a) => num('clearRect', ...a),
    save() {}, restore() { tx = 0; ty = 0; },
    translate(x, y) { num('translate', x, y); tx += x; ty += y; shifts.push({ x, y }); },
    rotate: (a) => num('rotate', a),
    beginPath() {}, closePath() {}, stroke() {}, fill() {}, setLineDash() {},
    moveTo: (...a) => num('moveTo', ...a), lineTo: (...a) => num('lineTo', ...a),
    arc: (...a) => num('arc', ...a.filter(v => typeof v !== 'boolean')),
    rect: (...a) => num('rect', ...a), roundRect: (...a) => num('roundRect', ...a.filter(v => typeof v === 'number')),
    createLinearGradient: (...a) => { num('gradient', ...a); return grad; },
    measureText: (t) => ({ width: String(t).length * 7 }),
    strokeText: (t, x, y) => num('strokeText', x, y),
    fillText(t, x, y) { num('fillText', x, y); texts.push({ t: String(t), x: x + tx, y: y + ty, style: this.fillStyle }); },
  };
}

const W = 258;

console.log('compasstape.js — what the tape says');
{
  ok(['N', 'E', 'S', 'W'].join() === [0, 90, 180, 270].map(tapeLabel).join(), 'the quarters are lettered');
  ok(tapeLabel(330) === '330' && tapeLabel(30) === '30' && tapeLabel(360) === 'N' && tapeLabel(-90) === 'W', 'the rest in figures, and round the clock either way');
  ok(fmtHeading(317.2) === '317°' && fmtHeading(4) === '004°' && fmtHeading(359.6) === '000°', 'the heading reads as the old card did: three figures');
  ok(styleOf('arc') === 'arc' && styleOf('nonsense') === 'tape' && styleOf(undefined) === 'tape', 'an unknown style falls back to the tape');
  ok(COMPASS_STYLES.length === 4 && COMPASS_STYLES.every(s => TAPE_HEIGHT[s.id] > 30 && TAPE_HEIGHT[s.id] <= 62), 'four styles, none taller than 62 px');
}

console.log('compasstape.js — every style, every heading');
for (const { id } of COMPASS_STYLES) {
  for (const hd of [0, 0.4, 44.9, 90, 179.5, 270, 317, 359.7, -12, 725, null]) {
    const c = recorder();
    drawCompassTape(c, W, TAPE_HEIGHT[id], hd, id);
    const fig = hd == null ? '—' : fmtHeading(hd);
    assert.ok(c.texts.some(t => t.t === fig), `${id} at ${hd}: the heading ${fig} is written`);
  }
  ok(true, `${id}: draws cleanly from north round to north, and before the sensors wake (—)`);
}

console.log('compasstape.js — names sit where their directions are');
{
  const c = recorder();
  drawCompassTape(c, W, TAPE_HEIGHT.tape, 0, 'tape');
  const ppd = (W / 2) / 60;
  const at = (t) => c.texts.find(x => x.t === t);
  near(at('N').x, W / 2, 0.01, 'looking north, N stands at the centre, under the ▼');
  near(at('30').x, W / 2 + 30 * ppd, 0.01, '30° to its right');
  near(at('330').x, W / 2 - 30 * ppd, 0.01, '330° to its left');
  ok(/255,143,163/.test(at('N').style), 'N in alpenglow');

  const d = recorder();
  drawCompassTape(d, W, TAPE_HEIGHT.tape, 359, 'tape');
  near(d.texts.find(x => x.t === 'N').x, W / 2 + ppd, 0.01, 'at 359°, N is a degree to the right: the tape runs on through north');
  ok(d.texts.every(x => x.x > -1 && x.x < W + 1), 'and nothing is written off the ends');

  const e = recorder();
  drawCompassTape(e, W, TAPE_HEIGHT.tape, 90, 'tape');
  near(e.texts.find(x => x.t === 'E').x, W / 2, 0.01, 'looking east, E at the centre');
}

console.log('compasstape.js — glass: the heading in its window, the names round it');
{
  const c = recorder();
  drawCompassTape(c, W, TAPE_HEIGHT.glass, 2, 'glass');
  ok(!c.texts.some(x => x.t === 'N' && /255,143,163/.test(x.style)), 'the tape’s N, two degrees off, is under the window and not written over it');
  ok(c.texts.some(x => x.t === 'N' && x.style === '#c2475f'), 'the window names the point of the compass itself');
  ok(c.texts.some(x => x.t === '002°') && c.texts.some(x => x.t === '30'), 'the window says 002°, and 30° is out beside it');
}

console.log('compasstape.js — large figures: the quarters under a fine tape');
{
  const c = recorder();
  drawCompassTape(c, W, TAPE_HEIGHT.big, 315, 'big');
  ok(c.texts.some(x => x.t === 'NW') && c.texts.some(x => x.t === 'N') && !c.texts.some(x => x.t === '330'), 'NW and N, no figures on the tape');
}

console.log('compasstape.js — the dial');
{
  const c = recorder();
  drawCompassTape(c, W, TAPE_HEIGHT.arc, 0, 'arc');
  const n = c.texts.find(x => x.t === 'N');
  near(n.x, W / 2, 0.01, 'looking north, N at the top of the dial');
  const thirty = c.texts.find(x => x.t === '30');
  ok(thirty.x > W / 2 && thirty.y > n.y, '30° round to the right and lower, on the curve');
  ok(c.texts.every(x => x.y < TAPE_HEIGHT.arc), 'everything within the canvas');
}

console.log(`\nCOMPASS: ${pass} checks passed`);
