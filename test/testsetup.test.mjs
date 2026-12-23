// Tests for Settings → Testing → Start a clean test (js/app/testsetup.js):
// the settings a test of Align runs with, the kept compass corrections
// forgotten, the app's saved copy cleared (terrain kept), the worker asked
// to update, the page loaded again — and, once back, the note that says
// which version runs.
// Run from the project root:  node test/testsetup.test.mjs
import assert from 'node:assert/strict';
import { APP_VERSION, TEST_SETUP, settings } from '../js/config.js';
import { CLEAN_KEY, afterCleanTest, cleanTest, cleanTestNote } from '../js/app/testsetup.js';
import { KEY } from '../js/app/remember.js';
import { readFile } from 'node:fs/promises';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };

/** A Storage stand-in. */
const store = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), has: (k) => m.has(k) };
};

console.log('testsetup.js — a clean test');
{
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  ok(APP_VERSION === pkg.version, `the version shown (${APP_VERSION}) is package.json's`);
  const storage = store(), session = store();
  storage.setItem(KEY, JSON.stringify([{ lat: 65.9, lon: 12.2, yaw: -24.7, at: Date.now(), src: 'hand' }]));
  const cacheNames = ['skylinear-shell-v37', 'skylinear-shell-v36', 'skylinear-tiles-v1', 'skylinear-peaks-v2'];
  const cachesApi = { keys: async () => [...cacheNames], delete: async (k) => { cacheNames.splice(cacheNames.indexOf(k), 1); return true; } };
  let updated = 0, reloaded = 0;
  const sw = { getRegistration: async () => ({ update: async () => { updated++; } }) };
  Object.assign(settings, { aiSky: false, showAlignSeen: false, autoScale: false, autoAlign: false, noGps: true, showLabels: false });
  await cleanTest({ storage, session, cachesApi, sw, reload: () => { reloaded++; } });
  ok(Object.entries(TEST_SETUP).every(([k, v]) => settings[k] === v) && settings.showLabels === false,
    `the settings a test of Align runs with (${Object.entries(TEST_SETUP).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ')}), the rest left as they were`);
  ok(!storage.has(KEY), 'the compass corrections kept for places are forgotten: Align starts from the compass alone');
  ok(cacheNames.join(',') === 'skylinear-tiles-v1,skylinear-peaks-v2', `the app's saved copies cleared, terrain and names kept (${cacheNames.join(', ')})`);
  ok(updated === 1 && reloaded === 1, 'the worker asked to fetch its newest self, then the page loaded again');
  const was = afterCleanTest({ session });
  ok(was?.from === APP_VERSION && Number.isFinite(was.at) && afterCleanTest({ session }) === null, 'once back: told it was a clean test, once');
  ok(/^Clean test, version \d+\.\d+\.\d+: /.test(cleanTestNote(was)) && !/it was/.test(cleanTestNote(was)) && /\(it was 1\.0\.0\)/.test(cleanTestNote({ from: '1.0.0' })),
    `the note says which version runs, and which it came from when that changed: “${cleanTestNote({ from: '1.0.0' })}”`);
  // where storage, caches or the worker are missing or refuse, it still loads the page again
  let again = 0;
  await cleanTest({ storage: { removeItem() { throw new Error('denied'); } }, session: null, cachesApi: undefined, sw: undefined, reload: () => { again++; } });
  ok(again === 1, 'with no Cache Storage, no worker and storage that refuses, the page still loads again');
  ok(afterCleanTest({ session: null }) === null && afterCleanTest({ session: { getItem() { throw new Error('x'); } } }) === null, 'and no note where the session store is missing');
  void CLEAN_KEY;
}

console.log(`\nTESTSETUP: ${pass} checks passed`);
