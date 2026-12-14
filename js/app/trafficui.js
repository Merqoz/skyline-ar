// ---------------------------------------------------------------------------
// Live aircraft and ships on screen: their settings and status line, and the
// side notes, the pointers at the screen's edges to traffic out of view.
// ---------------------------------------------------------------------------

import { saveSettings, settings } from '../config.js';
import { $, app, traffic, ui } from './state.js';
import { invalidate } from './loop.js';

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
  const a = traffic.state.aircraft, v = traffic.state.vessels;
  if (!settings.showAircraft && !settings.showVessels) { ui.setTrafficStatus('Both switched off.'); return; }
  if (!traffic.relay) {
    ui.setTrafficStatus(settings.trafficRelay
      ? 'That does not look like a web address — it should start with https://.'
      : 'Add your relay’s address to see aircraft and ships.', settings.trafficRelay ? 'warn' : '');
    return;
  }
  const have = [], problems = [];
  if (settings.showAircraft) {
    if (a.status === 'ok') have.push(`${a.count} aircraft`);
    else if (a.status === 'error') problems.push(`Aircraft: ${a.error}`);
  }
  if (settings.showVessels) {
    if (v.status === 'ok') have.push(`${v.count} ${v.count === 1 ? 'ship' : 'ships'}`);
    else if (v.status === 'unconfigured') problems.push('Ships need a BarentsWatch client on your relay — see the README.');
    // The same relay answering for aircraft but not at all for ships is, on
    // Cloudflare's free plan, almost always its CPU limit: the ship list is
    // the heavy job. Say so rather than "check the address".
    else if (v.status === 'error') {
      problems.push(v.unreachable && settings.showAircraft && a.status === 'ok'
        ? 'Ships: the relay works for aircraft but failed on the ship list — on Cloudflare’s free plan that is usually its CPU limit (see the README).'
        : `Ships: ${v.error}`);
    }
  }
  const from = [
    settings.showAircraft && a.status === 'ok' && a.source ? `aircraft from ${a.source}` : null,
    settings.showVessels && v.status === 'ok' ? 'ships from BarentsWatch' : null,
  ].filter(Boolean);
  let text;
  if (have.length) {
    text = `${have.join(' and ')} in range.${from.length ? ` ${from.join(', ').replace(/^./, c => c.toUpperCase())}.` : ''}`;
  } else if (!problems.length) {
    text = app.running ? 'Asking the relay…' : 'Ready. Traffic appears once a view is open.';
  } else {
    text = '';
  }
  text = [text, ...problems].filter(Boolean).join(' ');
  const total = (a.status === 'ok' ? a.count : 0) + (v.status === 'ok' ? v.count : 0);
  ui.setTrafficStatus(text, problems.length ? 'warn' : have.length ? 'ok' : '', have.length ? String(total) : '');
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
