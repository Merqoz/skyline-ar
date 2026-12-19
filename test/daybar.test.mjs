// Tests for the day at the bottom (js/daybar.js): the sky's colours by the
// sun's height, where the icons go on an ordinary day, in the polar night and
// under the midnight sun, the time under a point, a clean drawing — and the
// other three looks: the photographer's light, the sun against the ridges,
// and Slim.
import assert from 'node:assert/strict';
import { DAY_STYLES, FULL_MIN_W, HOUR_PX, STRIP_H, STRIP_HEIGHT, clearancePieces, dayMarks, dayStyleOf, drawDayStrip,
  fmtMinutes, lightKind, lightPhases, minutesAt, ridgeScale, skyColor, sunAt } from '../js/daybar.js';
import { sunPath, sunlitIntervals, terrainSunEvents } from '../js/sun.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

console.log('daybar.js — the sky through the day');
{
  ok(lum(skyColor(-30)) < lum(skyColor(-8)) && lum(skyColor(-8)) < lum(skyColor(0)) && lum(skyColor(0)) < lum(skyColor(20)),
    'darkest in the night, lighter through the twilights, lightest by day');
  const dusk = skyColor(1), day = skyColor(25), night = skyColor(-25);
  ok(dusk[0] > dusk[2] && day[2] > day[0] && night[2] > night[0], 'warm at the horizon, blue by day, deep blue at night');
  ok(skyColor(NaN).every(Number.isFinite) && skyColor(120).every(v => v >= 0 && v <= 255), 'any figure gives a colour');
}

console.log('daybar.js — the time under a point');
{
  ok(minutesAt(0, 624) === 0 && minutesAt(624, 624) === 1435 && minutesAt(312, 624) === 720, 'midnight at the start, noon in the middle, 23:55 at the end');
  ok(minutesAt(100, 624) % 5 === 0 && minutesAt(-40, 624) === 0 && minutesAt(5, 0) === 0, 'in 5-minute steps, and never off the day');
  ok(fmtMinutes(0) === '00:00' && fmtMinutes(1440) === '24:00' && fmtMinutes(14 * 60 + 30) === '14:30', 'hours as the strip writes them');
  ok(24 * HOUR_PX > 520 && FULL_MIN_W >= 24 * 20, 'a phone’s strip is wider than its bar; the whole day needs a wide one');
}

const day = (y, m, d) => new Date(y, m - 1, d, 12, 0, 0);

console.log('daybar.js — the icons at their real times');
{
  // Oslo, midsummer-ish: a short night, sunrise, a high sun, sunset
  const [lat, lon] = [59.91, 10.75];
  const when = day(2026, 6, 1);
  const path = sunPath(when, lat, lon, null, 10), ev = terrainSunEvents(when, lat, lon, null);
  const marks = dayMarks(path, ev);
  const kinds = marks.map(m => m.kind);
  ok(kinds.includes('rise') && kinds.includes('set') && kinds.includes('sun'), `Oslo in June: ${kinds.join(', ')}`);
  const rise = marks.find(m => m.kind === 'rise').at, noon = marks.find(m => m.kind === 'sun').at, set = marks.find(m => m.kind === 'set').at;
  ok(rise < noon && noon < set && rise > 3 * 60 && set < 23.5 * 60, 'sunrise before the sun at its highest, before sunset');
  ok(marks.find(m => m.kind === 'rise').label === fmtMinutes(rise) && /^\d\d:\d\d$/.test(marks.find(m => m.kind === 'set').label), 'each written with its time');

  // Tromsø in December: the polar night — no sunrise or sunset, the moon, a faint sun
  const tromso = [69.65, 18.96];
  const w = day(2026, 12, 18);
  const p2 = sunPath(w, ...tromso, null, 10), e2 = terrainSunEvents(w, ...tromso, null);
  const m2 = dayMarks(p2, e2);
  ok(!m2.some(m => m.kind === 'rise' || m.kind === 'set') && m2.some(m => m.kind === 'moon'), `Tromsø in December: ${m2.map(m => m.kind).join(', ')} — no sunrise, no sunset`);
  ok(m2.filter(m => m.kind === 'sun').every(m => m.dim), 'and the sun, if marked at all, faint: it stays down');
  // behind the mountains all day though up in the sky: a faint sun at noon, saying so
  const valley = dayMarks(sunPath(day(2026, 12, 18), 62.5, 7.7, null, 10), { alwaysDown: true });
  ok(valley.some(m => m.kind === 'sun' && m.dim && m.label === 'no sun here today'), 'a valley the sun never reaches: a faint sun at noon, “no sun here today”');
  const near = dayMarks([{ minutes: 700, apparent: 3 }, { minutes: 710, apparent: 3.1 }], { rise: new Date(2026, 11, 18, 11, 30), set: new Date(2026, 11, 18, 12, 40) });
  ok(!near.some(m => m.kind === 'sun'), 'up for an hour round noon: sunrise and sunset, no sun icon crowding them');

  // Svalbard in June: the midnight sun — no night, so no moon and no stars
  const sval = [78.22, 15.65];
  const s = day(2026, 6, 21);
  const p3 = sunPath(s, ...sval, null, 10), e3 = terrainSunEvents(s, ...sval, null);
  const m3 = dayMarks(p3, e3);
  ok(!m3.some(m => m.kind === 'moon') && m3.some(m => m.kind === 'sun' && !m.dim), `Svalbard at midsummer: ${m3.map(m => m.kind).join(', ')}`);
}

console.log('daybar.js — the drawing');
{
  const num = (where, ...v) => { for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`${where}: ${x}`); };
  let stops = 0, texts = [];
  const grad = { addColorStop: (o, c) => { num('stop', o); stops++; if (o < 0 || o > 1 || !/^rgba?\(/.test(c)) throw new Error(`stop ${o} ${c}`); } };
  const ctx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '', textAlign: '', textBaseline: '',
    shadowBlur: 0, shadowColor: '',
    clearRect: (...a) => num('clearRect', ...a), fillRect: (...a) => num('fillRect', ...a),
    beginPath() {}, closePath() {}, stroke() {}, fill() {}, save() {}, restore() {}, clip() {}, setLineDash() {},
    measureText: (t) => ({ width: t.length * 5.6 }),
    moveTo: (...a) => num('moveTo', ...a), lineTo: (...a) => num('lineTo', ...a),
    quadraticCurveTo: (...a) => num('quadraticCurveTo', ...a),
    arc: (...a) => num('arc', ...a.filter(v => typeof v !== 'boolean')),
    rect: (...a) => num('rect', ...a), roundRect: (...a) => num('roundRect', ...a),
    createLinearGradient: (...a) => { num('gradient', ...a); return grad; },
    fillText: (t, x, y) => { num('fillText', x, y); texts.push({ t, x, y }); },
  };
  const [lat, lon] = [59.91, 10.75];
  const when = day(2026, 6, 1);
  const path = sunPath(when, lat, lon, null, 10);
  const lit = sunlitIntervals(when, lat, lon, null);
  for (const w of [624, 1100, 300]) {
    stops = 0; texts = [];
    drawDayStrip(ctx, w, { path, events: terrainSunEvents(when, lat, lon, null), lit, labelEvery: 3 });
    assert.ok(stops >= path.length, `${w} px: the sky takes a colour from every sample`);
    const hours = texts.filter(t => t.y === 70);
    assert.ok(hours.length === 9 && hours[0].t === '00:00' && hours.at(-1).t === '24:00', `${w} px: the hours every three`);
    assert.ok(texts.every(t => t.x >= 0 && t.x <= w && t.y < STRIP_H), `${w} px: every hour inside the strip`);
    assert.ok(texts.filter(t => t.y !== 70).length === 2, `${w} px: and the times of sunrise and sunset by their icons`);
  }
  ok(true, 'draws the whole day cleanly at a phone’s and a computer’s widths, the hours every three');
  drawDayStrip(ctx, 624, {});
  ok(true, 'and with nothing known yet: a night with its hours');
  ok(lit.length >= 1 && lit[0].fromMin < lit[0].toMin, 'the sunlit stretch it lights gold is a real stretch of the day');

  // the other looks, at the same widths
  const events = terrainSunEvents(when, lat, lon, null);
  for (const style of ['ridges', 'light', 'slim']) {
    const labelRow = style === 'slim' ? 46 : 70;
    for (const w of [624, 1100, 300]) {
      texts = [];
      drawDayStrip(ctx, w, { path, events, lit, labelEvery: 3, style });
      const hours = texts.filter(t => t.y === labelRow);
      assert.ok(hours.length === 9 && hours[0].t === '00:00' && hours.at(-1).t === '24:00', `${style}, ${w} px: the hours every three`);
      assert.ok(texts.every(t => t.x >= 0 && t.x <= w && t.y > 0 && t.y < STRIP_HEIGHT[style]), `${style}, ${w} px: everything written inside its strip`);
      const words = texts.filter(t => t.y !== labelRow).map(t => t.t);
      if (style === 'ridges') assert.ok(words.some(t => t.startsWith('↑ ')) && words.some(t => t.startsWith('↓ ')), `ridges, ${w} px: the sunrise and sunset over the ridges, with their times (${words.join(', ')})`);
      if (style === 'light' && w >= 624) assert.ok(words.includes('Day') && words.some(t => t.startsWith('Golden')), `light, ${w} px: the light named (${words.join(', ')})`);
      if (style === 'slim') assert.ok(words.length === 0, 'slim: nothing but the hours');
    }
    drawDayStrip(ctx, 624, { style });
  }
  ok(true, 'Ridges, Light and Slim draw cleanly too, at a phone’s and a computer’s widths, and with nothing known yet');
  ok(true, 'Ridges writes the real sunrise and sunset by their crossings; Light names the light; Slim writes only the hours');
}

console.log('daybar.js — the four looks');
{
  ok(DAY_STYLES.length === 4 && new Set(DAY_STYLES.map(s => s.id)).size === 4 && DAY_STYLES[0].id === 'sky',
    `four looks, Sky first: ${DAY_STYLES.map(s => s.name).join(', ')}`);
  ok(dayStyleOf('ridges') === 'ridges' && dayStyleOf('nope') === 'sky' && dayStyleOf(undefined) === 'sky', 'a look it does not know is Sky');
  ok(STRIP_HEIGHT.slim < STRIP_HEIGHT.sky && STRIP_HEIGHT.ridges === STRIP_H && STRIP_HEIGHT.light === STRIP_H, 'Slim is lower; the others keep the size');
}

console.log('daybar.js — the photographer’s light');
{
  ok(lightKind(-30) === 'night' && lightKind(-15) === 'astro' && lightKind(-8) === 'nautical' && lightKind(-5) === 'blue'
    && lightKind(0) === 'golden' && lightKind(20) === 'day' && lightKind(NaN) === 'night', 'the bounds: −18°, −12°, −6°, −4° and +6°');
  const phases = (lat, lon, d) => lightPhases(sunPath(d, lat, lon, null, 10));
  const whole = (ph) => ph[0].from === 0 && ph.at(-1).to === 1440 && ph.every((p, k) => k === 0 || (Math.abs(p.from - ph[k - 1].to) < 1e-9 && p.kind !== ph[k - 1].kind));
  const say = (ph) => ph.map(p => `${p.kind} ${fmtMinutes(p.from)}`).join(', ');
  const oslo = phases(59.91, 10.75, day(2026, 6, 1));
  ok(whole(oslo) && !oslo.some(p => p.kind === 'night') && oslo.filter(p => p.kind === 'golden').length === 2 && oslo.some(p => p.kind === 'day'),
    `Oslo in June: no real night, two golden hours round the day (${say(oslo)})`);
  const roms = phases(62.57, 7.69, day(2026, 12, 19));
  const gold = roms.filter(p => p.kind === 'golden');
  ok(whole(roms) && gold.length === 1 && !roms.some(p => p.kind === 'day') && roms.filter(p => p.kind === 'blue').length === 2,
    `Romsdalen in December: the whole light day one golden hour (${fmtMinutes(gold[0].from)}–${fmtMinutes(gold[0].to)}), a blue hour either side`);
  const sval = phases(78.22, 15.65, day(2026, 6, 21));
  ok(sval.length === 1 && sval[0].kind === 'day', 'Svalbard at midsummer: day all day');
  const ph = lightPhases([{ minutes: 0, apparent: -7 }, { minutes: 10, apparent: -3 }]);
  ok(ph.map(p => p.kind).join() === 'nautical,blue,golden' && Math.abs(ph[1].from - 2.5) < 1e-9 && Math.abs(ph[1].to - 7.5) < 1e-9,
    'bounds crossed between two samples are placed where the sun crosses them (2.5 and 7.5 min)');
  ok(lightPhases([]).length === 0, 'and nothing known: nothing to name');
}

console.log('daybar.js — the sun against the ridges');
{
  // a made-up day: the sun up to 20°, ridges at 8° with a tall one at noon and a gap in the afternoon
  const path = Array.from({ length: 145 }, (_, k) => {
    const m = k * 10;
    return { minutes: m, apparent: -30 + 50 * Math.sin(Math.PI * m / 1440), terrain: m >= 600 && m <= 700 ? 25 : m >= 900 && m <= 1100 ? 2 : 8 };
  });
  const S = ridgeScale(path);
  ok(S.lo < 0 && S.hi >= 25 + 5 && S.y(S.lo) === S.bottom && Math.abs(S.y(S.hi) - S.top) < 1e-9 && S.y(5) < S.y(0),
    `the height scale: ${S.lo}° at the foot of the graph, ${S.hi}° at its top, clear over the tallest ridge`);
  ok(ridgeScale([{ minutes: 0, apparent: 51, terrain: 1 }]).hi < 51, 'a sun far over the ridges leaves the top, so the crossings stay large');
  const pieces = clearancePieces(path);
  ok(pieces.map(p => p.up ? 'clear' : 'behind').join() === 'behind,clear,behind,clear,behind',
    'the sun’s path cut where it goes behind the ridges and comes out: behind, clear, behind the tall one, clear, behind');
  ok(pieces.slice(1).every((p, k) => pieces[k].pts.at(-1) === p.pts[0] && Math.abs(p.pts[0].apparent - p.pts[0].terrain) < 1e-6),
    'each piece starts where the last ended, on the ridge');
  const q = sunAt(path, 725);
  ok(Math.abs(q.apparent - (path[72].apparent + path[73].apparent) / 2) < 1e-9 && sunAt(path, 99999).apparent === path.at(-1).apparent && sunAt([], 5) === null,
    'the sun between two samples, at the ends of the day, and not at all when nothing is known');
}

console.log(`\nDAYBAR: ${pass} checks passed`);
