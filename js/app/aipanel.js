// ---------------------------------------------------------------------------
// The sky model's rows in Settings → Experimental (its state, collecting
// frames for the next one) and its tint in "Show what Align sees".
// ---------------------------------------------------------------------------

import { APP_VERSION, settings } from '../config.js';
import { cleanTest } from './testsetup.js';
import { $, renderer, ui } from './state.js';
import { invalidate } from './loop.js';
import { maskState, onMask, stopMask } from './skymask.js';
import { clearSees } from './sees.js';
import { clearFrames, onCollect, shareFrames, startCollecting, state as collectState, stopCollecting } from './collect.js';

/** The model's answer as a picture to lay over the view: near red, land green, sky a faint blue. */
export function maskTint(m) {
  const cv = document.createElement('canvas');
  cv.width = m.w; cv.height = m.h;
  const ctx = cv.getContext('2d');
  const im = ctx.createImageData(m.w, m.h);
  for (let i = 0; i < m.w * m.h; i++) {
    const s = m.sky[i], l = m.land[i], n = m.near[i];
    im.data[i * 4] = 110 * s + 90 * l + 255 * n;
    im.data[i * 4 + 1] = 170 * s + 220 * l + 90 * n;
    im.data[i * 4 + 2] = 255 * s + 120 * l + 70 * n;
    im.data[i * 4 + 3] = 255 * (0.08 * s + 0.2 * l + 0.5 * n);
  }
  ctx.putImageData(im, 0, 0);
  return cv;
}

function showAiStatus() {
  const el = $('aiSkyStatus');
  if (!el) return;
  const st = maskState();
  el.textContent = !settings.aiSky ? ''
    : st.failed ? `It could not start: ${st.failed}.`
    : !st.on ? 'It starts in the camera view.'
    : !st.ready ? 'Loading the model…'
    : `Ready: ${st.info?.weights?.toLocaleString?.() ?? '?'} weights${st.ms != null ? `, ${st.ms} ms a picture` : ''}.`;
}

function showCollect(st) {
  $('collectInfo').textContent = st.count ? `${st.count}/${st.max} · ${(st.bytes / 1e6).toFixed(1)} MB` : '';
  const b = $('btnCollect');
  b.textContent = st.on ? 'Stop' : 'Start';
  b.setAttribute('aria-pressed', String(st.on));
  $('btnCollectShare').disabled = !st.count;
  $('btnCollectClear').disabled = !st.count;
}

export function bindAiPanel() {
  onMask((m) => {
    showAiStatus();                  // ready, and how long a picture takes, as soon as it answers (not up to a second on)
    if (!settings.showAlignSeen) return;
    renderer.alignMask = { at: m.at, focal: m.focal, basis: m.basis, image: maskTint(m) };
    invalidate();
  });
  $('btnCollect').onclick = () => {
    if (collectState().on) stopCollecting();
    else {
      startCollecting();
      ui.toast('Collecting: a frame every 3 seconds in the camera view.', { ttl: 3000 });
    }
  };
  $('btnCollectShare').onclick = async () => {
    const how = await shareFrames();
    if (how === 'downloaded') ui.toast('Frames saved as a zip file.', { ttl: 3000 });
  };
  let armed = 0;
  $('btnCollectClear').onclick = () => {
    const b = $('btnCollectClear');
    if (!armed) {
      b.classList.add('armed');
      b.textContent = 'Clear all?';
      armed = setTimeout(() => { armed = 0; b.classList.remove('armed'); b.textContent = 'Clear'; }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = 0;
    b.classList.remove('armed');
    b.textContent = 'Clear';
    clearFrames();
  };
  // Testing: the version running, and a clean test (two taps: the frames collected so far are dropped)
  $('appVersion').textContent = APP_VERSION;
  let cleanArmed = 0;
  $('btnCleanTest').onclick = () => {
    const b = $('btnCleanTest');
    if (!cleanArmed) {
      b.classList.add('armed');
      b.textContent = collectState().count ? `Drop ${collectState().count} frames and start?` : 'Start it?';
      cleanArmed = setTimeout(() => { cleanArmed = 0; b.classList.remove('armed'); b.textContent = 'Start a clean test'; }, 4000);
      return;
    }
    clearTimeout(cleanArmed);
    b.textContent = 'Loading…';
    b.disabled = true;
    cleanTest();
  };
  onCollect(showCollect);
  showCollect(collectState());
  setInterval(showAiStatus, 1000);
  showAiStatus();
}

/** Settings → Sky model switched. */
export function aiSettingChanged() {
  if (!settings.aiSky) { stopMask(); clearSees(); renderer.alignMask = null; renderer.alignSees = null; }
  showAiStatus();
  invalidate();
}
