// ---------------------------------------------------------------------------
// Settings → Testing → Start a clean test: so a test of Align runs the
// newest version with the settings it is meant to run with. The app's own
// saved copy is cleared (terrain and names are kept) and the page loaded
// again from the site; Align by itself, Auto scale, the sky model and Show
// what Align sees go on, Track without GPS off; the compass corrections kept
// for places are forgotten, so Align starts from the compass alone; and
// once the page is back, frames are collected as soon as the camera view
// opens. A note then says which version runs and what was set.
// ---------------------------------------------------------------------------

import { APP_VERSION, TEST_SETUP, saveSettings, settings } from '../config.js';
import { forgetAllCorrections } from './remember.js';

export const CLEAN_KEY = 'skylinear.cleanTest';

const session = () => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };

/**
 * Set up a clean test and load the page again. The pieces are passed in
 * for tests: storage (localStorage), session (sessionStorage), cachesApi
 * (the Cache Storage), sw (navigator.serviceWorker), reload.
 */
export async function cleanTest({ storage, session: ss = session(), cachesApi = globalThis.caches, sw = globalThis.navigator?.serviceWorker,
  reload = () => globalThis.location?.reload() } = {}) {
  Object.assign(settings, TEST_SETUP);
  saveSettings();
  forgetAllCorrections(storage ? { storage } : {});
  try { ss?.setItem(CLEAN_KEY, JSON.stringify({ at: Date.now(), from: APP_VERSION })); } catch { /* the note is lost, nothing else */ }
  // the app's own saved copy: gone, so the page comes from the site again (terrain and names stay)
  try {
    for (const k of await cachesApi.keys()) if (k.startsWith('skylinear-shell-')) await cachesApi.delete(k);
  } catch { /* no Cache Storage here */ }
  // and the worker that serves it, asked to fetch its newest self
  try { await (await sw?.getRegistration?.())?.update?.(); } catch { /* offline, or no worker */ }
  reload();
}

/** Just loaded after a clean test? Then { at, from } (the version it was started from), once; else null. */
export function afterCleanTest({ session: ss = session() } = {}) {
  try {
    const v = ss?.getItem(CLEAN_KEY);
    if (!v) return null;
    ss.removeItem(CLEAN_KEY);
    return JSON.parse(v);
  } catch { return null; }
}

/** The note after a clean test: the version running, and what it runs with. */
export function cleanTestNote(was) {
  const from = was?.from && was.from !== APP_VERSION ? ` (it was ${was.from})` : '';
  return `Clean test, version ${APP_VERSION}${from}: Align by itself, Auto scale, the sky model and Show what Align sees on; ` +
    'Track without GPS off; the compass corrections kept for places forgotten. Frames are collected in the camera view.';
}
