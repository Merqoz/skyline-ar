// Tests for the day at the bottom (js/daybar.js): the sky's colours by the
// sun's height, where the icons go on an ordinary day, in the polar night and
// under the midnight sun, the time under a point, and a clean drawing.
import assert from 'node:assert/strict';
import { FULL_MIN_W, HOUR_PX, STRIP_H, dayMarks, drawDayStrip, fmtMinutes, minutesAt, skyColor } from '../js/daybar.js';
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
    clearRect: (...a) => num('clearRect', ...a), fillRect: (...a) => num('fillRect', ...a),
    beginPath() {}, closePath() {}, stroke() {}, fill() {},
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
}

console.log(`\nDAYBAR: ${pass} checks passed`);
