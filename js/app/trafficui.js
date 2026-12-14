// ---------------------------------------------------------------------------
// Live aircraft and ships on screen: their settings and status line, and the
// side notes, the pointers at the screen's edges to traffic out of view.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { $, app, traffic, ui } from './state.js';
import { invalidate } from './loop.js';
import { trafficStatus } from '../status.js';

traffic.onChange = () => { showTrafficStatus(); invalidate(); };

// ---- live traffic: settings and status ---------------------------------------

export function configureTraffic() {
  traffic.configure({
    relay: settings.trafficRelay,
    aircraft: settings.showAircraft,
    vessels: settings.showVessels,
  });
  showTrafficStatus();
  syncSideNotes();
}

/** One sentence on what the traffic layer is doing, for the Settings sheet. */
function showTrafficStatus() {
  const line = trafficStatus({
    show: { aircraft: settings.showAircraft, vessels: settings.showVessels },
    relay: traffic.relay,
    typed: settings.trafficRelay,
    aircraft: traffic.state.aircraft,
    vessels: traffic.state.vessels,
    running: app.running,
  });
  ui.setTrafficStatus(line.text, line.tone, line.count);
}

// ---- side notes: the pointers at the screen's edges to traffic out of view ----

/** The rail button shows only with live traffic on, and says which way it is set. */
export function syncSideNotes() {
  const on = settings.showTrafficEdges !== false;
  const live = !!traffic.relay && (settings.showAircraft || settings.showVessels);
  const b = $('btnSideNotes');
  b.classList.toggle('hidden', !live);
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('off', !on);
  b.title = on ? 'Side notes on: planes and ships out of view are pointed out' : 'Side notes off';
  b.querySelector('use').setAttribute('href', on ? '#i-sidenotes' : '#i-sidenotes-off');
  $('chkTrafficEdges').checked = on;
}

$('btnSideNotes').onclick = () => {
  settings.showTrafficEdges = settings.showTrafficEdges === false;
  saveSettings();
  syncSideNotes();
  invalidate();
  ui.toast(settings.showTrafficEdges ? 'Side notes on' : 'Side notes off', { ttl: 1800 });
};

ui.onTrafficSettings = () => {
  configureTraffic();
  if (app.running && app.pos) traffic.setArea(app.pos.lat, app.pos.lon, settings.maxDist / 1000);
  invalidate();
};

ui.onRelayTest = async (address) => {
  ui.setTrafficStatus('Testing the relay…');
  const r = await traffic.test(address);
  if (!r.ok) { ui.setTrafficStatus(r.error, 'warn'); return; }
  traffic.retry();
  ui.setTrafficStatus(r.vessels
    ? 'The relay works: aircraft and ships are ready.'
    : 'The relay works for aircraft. Ships need a BarentsWatch client on it — see the README.', 'ok');
};
