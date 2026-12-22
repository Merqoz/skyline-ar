// Tests for js/app/remember.js — the compass correction kept where you stand:
// found again within 50 m (more when the fix is poor), not further, not after
// 30 days; one kept per place (a new one replaces it); forgotten on Reset;
// a poor fix keeps nothing; storage that fails or holds rubbish is shrugged off.
// Run from the project root:  node test/remember.test.mjs
import assert from 'node:assert/strict';
import { KEY, forgetCorrection, recallCorrection, rememberCorrection } from '../js/app/remember.js';
import { destPoint } from '../js/geo.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const window = { lat: 65.9601, lon: 12.3102 };      // by a window on Herøy
const at = (m, bearing = 45) => destPoint(window.lat, window.lon, m, bearing);
const DAY = 864e5, t0 = Date.UTC(2026, 11, 22, 12);

console.log('remember.js — the correction kept where you stand');
{
  const storage = memory();
  ok(rememberCorrection({ ...window, yaw: -95.3, src: 'hand', accuracy: 8 }, { storage, now: t0 }), 'a correction is kept where the view was put right by hand');
  const back = recallCorrection(window.lat, window.lon, { storage, now: t0 + DAY });
  ok(back && back.yaw === -95.3 && back.src === 'hand' && back.d < 1, `found again there the next day (${back?.yaw}°)`);
  const near = at(40);
  ok(recallCorrection(near.lat, near.lon, { storage, now: t0 + DAY })?.yaw === -95.3, 'and 40 m away (the same window, a poor indoor fix)');
  const far = at(80);
  ok(recallCorrection(far.lat, far.lon, { storage, now: t0 + DAY }) === null, 'not 80 m away (another place, where the compass may be right)');
  ok(recallCorrection(far.lat, far.lon, { storage, now: t0 + DAY, accuracy: 40 })?.yaw === -95.3, 'unless the fix itself is that unsure (±40 m)');
  ok(recallCorrection(window.lat, window.lon, { storage, now: t0 + 31 * DAY }) === null, 'not after 30 days');
}
{
  const storage = memory();
  rememberCorrection({ ...window, yaw: -95, src: 'hand' }, { storage, now: t0 });
  rememberCorrection({ ...at(10), yaw: -91, src: 'auto' }, { storage, now: t0 + 60000 });
  const list = JSON.parse(storage.getItem(KEY));
  ok(list.length === 1 && list[0].yaw === -91, 'a newer one at the same place replaces it (one kept per place)');
  const away = at(5000);
  rememberCorrection({ ...away, yaw: 3, src: 'auto' }, { storage, now: t0 + 120000 });
  ok(JSON.parse(storage.getItem(KEY)).length === 2 && recallCorrection(away.lat, away.lon, { storage, now: t0 + 2e5 }).yaw === 3,
    'another place 5 km off keeps its own');
  forgetCorrection(window.lat, window.lon, { storage });
  ok(recallCorrection(window.lat, window.lon, { storage, now: t0 + 2e5 }) === null && JSON.parse(storage.getItem(KEY)).length === 1,
    'Reset forgets the one here, and only that one');
  for (let i = 0; i < 20; i++) rememberCorrection({ ...at(1000 * (i + 1), 180), yaw: i, src: 'auto' }, { storage, now: t0 + 3e5 + i });
  ok(JSON.parse(storage.getItem(KEY)).length === 12, 'at most 12 places are kept (the newest)');
}
{
  const storage = memory();
  ok(!rememberCorrection({ ...window, yaw: 10, accuracy: 300 }, { storage, now: t0 }) && storage.getItem(KEY) === null, 'a fix worse than 100 m keeps nothing');
  ok(!rememberCorrection({ lat: NaN, lon: 1, yaw: 2 }, { storage }), 'nor does a position that is not one');
  storage.setItem(KEY, '{not json');
  ok(recallCorrection(window.lat, window.lon, { storage }) === null, 'rubbish in storage: nothing found, nothing thrown');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };
  let threw = false;
  try { rememberCorrection({ ...window, yaw: 1 }, { storage: broken }); } catch { threw = true; }
  ok(!threw, 'storage that refuses (private browsing): no error');
  ok(recallCorrection(window.lat, window.lon, { storage: broken }) === null, 'and nothing found');
}

console.log(`\nREMEMBER: ${pass} checks passed`);
