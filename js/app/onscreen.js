// ---------------------------------------------------------------------------
// Two buttons on the right, and their switches in Settings → On screen:
//   - the tag beside the crosshair: on, what you look at is named there at
//     once; off, no tag, and a tap opens the card straight away;
//   - side notes for names: pointers at the screen's edge to the summits,
//     islands, towns and your points out of the frame (the aircraft and ships
//     have their own button, trafficui.js).
// Both start off.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { $, app, ui } from './state.js';
import { invalidate } from './loop.js';
import { askPeek, dismissPeek } from './cards.js';

function setRail(b, on, title, icon) {
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('off', !on);
  b.title = title;
  b.querySelector('use').setAttribute('href', icon);
}

/** The buttons and switches say which way each is set. */
export function syncOnScreen() {
  const tag = !!settings.showTag, notes = !!settings.showNameEdges;
  setRail($('btnTag'), tag, tag ? 'Tag on: what you look at is named beside the crosshair' : 'Tag off: a tap opens the card',
    tag ? '#i-tag' : '#i-tag-off');
  setRail($('btnNameNotes'), notes, notes ? 'Side notes on: summits, islands and towns out of view are pointed out' : 'Side notes for names off',
    notes ? '#i-namenotes' : '#i-namenotes-off');
  $('chkTag').checked = tag;
  $('chkNameEdges').checked = notes;
}

/** The tag switched: on, what the crosshair rests on is named at once; off, its tag goes. */
export function applyTag() {
  if (settings.showTag) {
    if (app.aimed && !ui.detailOpen) askPeek();
  } else {
    dismissPeek();
  }
  syncOnScreen();
  invalidate();
}

$('btnTag').onclick = () => {
  settings.showTag = !settings.showTag;
  saveSettings();
  applyTag();
  ui.toast(settings.showTag ? 'Tag on: what you look at is named' : 'Tag off: tap the screen for the card', { ttl: 2200 });
};

$('btnNameNotes').onclick = () => {
  settings.showNameEdges = !settings.showNameEdges;
  saveSettings();
  syncOnScreen();
  invalidate();
  ui.toast(settings.showNameEdges ? 'Side notes for names on' : 'Side notes for names off', { ttl: 1800 });
};
