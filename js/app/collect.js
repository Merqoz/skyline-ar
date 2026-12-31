// ---------------------------------------------------------------------------
// Collect frames for the sky model (Settings → Experimental): while on, the
// camera view keeps a picture every few seconds — the whole camera picture,
// 640 wide — with where the phone pointed and stood, the drawn skyline, the
// hold and what Align made of the view (autoalign.frameRecord). Kept in
// memory, up to MAX; shared as one zip (frames/0001.jpg + frames/0001.json …
// + manifest.json) through the share sheet, or downloaded where there is none.
// The next sky model learns from them: views where Align went wrong most.
// ---------------------------------------------------------------------------

import { zipStore } from '../zip.js';
import { frameRecord } from './autoalign.js';
import { app, mapCovers } from './state.js';

const EVERY_MS = 3000;
const MAX = 200;
const QUALITY = 0.85;

const frames = [];              // { at, jpeg (Uint8Array), doc }
let timer = 0, lastAt = -1e9, busy = false, on = false, full = false;
const listeners = new Set();
const tell = () => { for (const fn of listeners) { try { fn(state()); } catch (e) { console.warn(e); } } };

export const onCollect = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function state() {
  return { on, count: frames.length, max: MAX, full, bytes: frames.reduce((a, f) => a + f.jpeg.length, 0) };
}

export function startCollecting() {
  if (on) return;
  on = true; full = frames.length >= MAX;
  clearInterval(timer);
  timer = setInterval(step, 500);
  tell();
}

export function stopCollecting() {
  on = false;
  clearInterval(timer);
  timer = 0;
  tell();
}

export function clearFrames() {
  frames.length = 0;
  full = false;
  tell();
}

/** One more frame, if it is time and the camera view is up (also for tests: force skips the wait). */
export async function step(force = false) {
  const now = performance.now();
  if (busy || (!force && (!on || now - lastAt < EVERY_MS))) return false;
  if (frames.length >= MAX) { full = true; tell(); return false; }
  if (app.mode !== 'ar' || mapCovers()) return false;      // (under the big map the camera is not looked at)
  busy = true;
  try {
    const rec = frameRecord({ look: false });
    if (!rec) return false;
    lastAt = now;
    const blob = await new Promise((res) => rec.canvas.toBlob(res, 'image/jpeg', QUALITY));
    if (!blob) return false;
    frames.push({ at: rec.doc.at, jpeg: new Uint8Array(await blob.arrayBuffer()), doc: rec.doc });
    tell();
    return true;
  } catch (e) {
    console.warn('[SkylineAR] collect', e);
    return false;
  } finally {
    busy = false;
  }
}

/** The collected frames as one zip (Uint8Array), or null when there are none. */
export function framesZip() {
  if (!frames.length) return null;
  const files = [];
  frames.forEach((f, i) => {
    const n = String(i + 1).padStart(4, '0');
    files.push({ name: `frames/${n}.jpg`, data: f.jpeg });
    files.push({ name: `frames/${n}.json`, data: JSON.stringify({ ...f.doc, image: `${n}.jpg` }) });
  });
  files.unshift({ name: 'manifest.json', data: JSON.stringify({
    kind: 'skylinear-frames', version: 1, count: frames.length, first: frames[0].at, last: frames[frames.length - 1].at,
    note: 'Camera pictures from SkylineAR, each with its pose and the drawn skyline, for training the sky model.',
  }, null, 1) });
  return zipStore(files);
}

/** Hand the zip on: the share sheet where there is one (iPhone: Save to Files, Mail, AirDrop…), else a download. */
export async function shareFrames() {
  const bytes = framesZip();
  if (!bytes) return 'none';
  const name = `skylinear-frames-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`;
  const file = new File([bytes], name, { type: 'application/zip' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'SkylineAR frames' });
      return 'shared';
    } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return 'downloaded';
}
