// ---------------------------------------------------------------------------
// The compass at the top centre (compasstape.js): its canvas, sized to the
// page and to the screen's pixels and redrawn whenever the view turns. The
// style is chosen in Settings → On screen, or by tapping the compass, which
// tries the next of the four.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { COMPASS_STYLES, TAPE_HEIGHT, drawCompassTape, styleOf } from '../compasstape.js';
import { $, ui } from './state.js';

const box = $('statusPill');
const canvas = $('compassTape');
const ctx = canvas.getContext('2d');
let size = '', last = null;

/** Draw the compass for this heading (the loop calls it after each redraw). */
export function drawCompass(heading = last) {
  last = heading;
  const style = styleOf(settings.compassStyle);
  if (box.dataset.style !== style) box.dataset.style = style;
  const h = TAPE_HEIGHT[style];
  if (canvas.style.height !== `${h}px`) canvas.style.height = `${h}px`;
  const w = canvas.clientWidth;
  if (!w || !ctx) return;
  const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
  const key = `${w}x${h}@${dpr}`;
  if (key !== size) {
    size = key;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCompassTape(ctx, w, h, heading, style);
}

/** Keep the Settings choice in step with the compass. */
export function syncCompassStyle() {
  $('selCompass').value = styleOf(settings.compassStyle);
}

/** Change the style; with `announce`, a toast says which one this is. */
export function setCompassStyle(id, { announce = false } = {}) {
  settings.compassStyle = styleOf(id);
  saveSettings();
  syncCompassStyle();
  drawCompass();
  if (announce) {
    const i = COMPASS_STYLES.findIndex(s => s.id === settings.compassStyle);
    ui.toast(`Compass ${i + 1} of ${COMPASS_STYLES.length}: ${COMPASS_STYLES[i].name}. Tap it for the next.`, { ttl: 2200 });
  }
}

box.addEventListener('click', () => {
  const i = COMPASS_STYLES.findIndex(s => s.id === styleOf(settings.compassStyle));
  setCompassStyle(COMPASS_STYLES[(i + 1) % COMPASS_STYLES.length].id, { announce: true });
});

ui.onCompassStyle = (id) => setCompassStyle(id);
syncCompassStyle();
drawCompass();
