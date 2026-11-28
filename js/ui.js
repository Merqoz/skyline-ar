// ---------------------------------------------------------------------------
// DOM glue. No app logic here — main.js drives everything through callbacks.
// ---------------------------------------------------------------------------

import { cardinal, fmtDist, fmtElev } from './geo.js';
import { settings, saveSettings } from './config.js';

const $ = (id) => document.getElementById(id);

export class UI {
  constructor() {
    this.el = {
      start: $('startPanel'), progress: $('progressPanel'),
      progText: $('progText'), progFill: $('progFill'), progSub: $('progSub'),
      hud: $('hud'), pill: $('statusPill'), hint: $('hint'), card: $('card'),
      settings: $('settingsPanel'), toasts: $('toasts'),
      inLat: $('inLat'), inLon: $('inLon'), locStatus: $('locStatus'),
      selDist: $('selDist'), selDist2: $('selDist2'),
      rngFov: $('rngFov'), fovVal: $('fovVal'), calVal: $('calVal'),
      chkLabels: $('chkLabels'), chkRidges: $('chkRidges'), chkUnnamed: $('chkUnnamed'),
      chkInstruments: $('chkInstruments'), chkMap: $('chkMap'),
      rngEye: $('rngEye'), eyeVal: $('eyeVal'),
    };
    this.onSettingsChanged = null;
    this.onViewDistChanged = null;
    this.onClearCache = null;
    this.onCancelLoad = null;
    this.onEyeChanged = null;
    this.onMapToggled = null;
    this.onSettingsOpened = null;
    this._cardTimer = null;
    this._bindSettings();
  }

  // ---- start / progress / hud visibility ----
  showStart() {
    this.el.start.classList.remove('hidden');
    this.el.hud.classList.add('hidden');
    this.el.progress.classList.add('hidden');
    this.setCancelVisible(false);
  }
  showProgress(text) {
    this.el.start.classList.add('hidden');
    this.el.progress.classList.remove('hidden');
    this.progress(text, 0, '');
  }

  /** Flying and walking apply to the virtual panorama only. */
  setExploreEnabled(on) {
    this.el.rngEye.disabled = !on;
    this.el.rngEye.closest('.row').classList.toggle('disabled', !on);
    $('mapHint').textContent = on
      ? 'drag to move your viewpoint'
      : 'your position · from GPS';
  }

  setCancelVisible(show) {
    $('btnCancelLoad').classList.toggle('hidden', !show);
  }
  progress(text, frac, sub) {
    if (text != null) this.el.progText.textContent = text;
    if (frac != null) this.el.progFill.style.width = `${Math.round(frac * 100)}%`;
    if (sub != null) this.el.progSub.textContent = sub;
  }
  showHUD() {
    this.el.progress.classList.add('hidden');
    this.el.start.classList.add('hidden');
    this.el.hud.classList.remove('hidden');
  }

  hint(show) { this.el.hint.classList.toggle('hidden', !show); }

  setLocStatus(text, ok = false) {
    this.el.locStatus.textContent = text;
    this.el.locStatus.classList.toggle('ok', ok);
  }

  pill(text) { this.el.pill.textContent = text; }

  // ---- toasts ----
  toast(msg, { error = false, action = null, actionLabel = 'OK', ttl = 4500 } = {}) {
    const t = document.createElement('div');
    t.className = 'toast' + (error ? ' err' : '');
    const span = document.createElement('span');
    span.textContent = msg;
    t.appendChild(span);
    if (action) {
      const b = document.createElement('button');
      b.textContent = actionLabel;
      b.onclick = () => { t.remove(); action(); };
      t.appendChild(b);
    }
    this.el.toasts.appendChild(t);
    setTimeout(() => t.remove(), ttl);
  }

  // ---- info card ----
  showPeakCard(p) {
    this.el.card.innerHTML = '';
    const name = document.createElement('div');
    name.className = 'c-name';
    name.textContent = p.name ?? 'Unnamed peak';
    if (p.onSkyline) {
      const f = document.createElement('span');
      f.className = 'c-flag';
      f.textContent = 'on skyline';
      name.appendChild(f);
    }
    const sub = document.createElement('div');
    sub.className = 'c-sub';
    sub.textContent =
      `${p.ele != null ? fmtElev(p.ele) : 'height unknown'} · ${fmtDist(p.dist)} away · ` +
      `${cardinal(p.az)} ${Math.round(p.az)}°`;
    this.el.card.append(name, sub);
    this._revealCard();
  }

  showRidgeCard(info) {
    this.el.card.innerHTML = '';
    const name = document.createElement('div');
    name.className = 'c-name';
    name.textContent = 'Ridge line';
    const sub = document.createElement('div');
    sub.className = 'c-sub';
    sub.textContent = `terrain ${fmtElev(info.elev)} · ${fmtDist(info.dist)} away · ${cardinal(info.az)} ${Math.round(info.az)}°`;
    this.el.card.append(name, sub);
    this._revealCard();
  }

  hideCard() {
    clearTimeout(this._cardTimer);
    this.el.card.classList.add('hidden');
  }

  _revealCard() {
    this.el.card.classList.remove('hidden');
    clearTimeout(this._cardTimer);
    this._cardTimer = setTimeout(() => this.el.card.classList.add('hidden'), 3500);
  }

  // ---- settings ----
  _bindSettings() {
    const e = this.el;
    e.rngFov.value = settings.vFovDeg;
    e.fovVal.textContent = `${settings.vFovDeg}°`;
    e.chkLabels.checked = settings.showLabels;
    e.chkRidges.checked = settings.showRidges;
    e.chkInstruments.checked = settings.showInstruments;
    e.chkMap.checked = settings.showMap;
    e.rngEye.value = settings.eyeOffset;
    this.syncEye();
    e.chkUnnamed.checked = settings.includeUnnamed;
    e.selDist.value = String(settings.maxDist);
    e.selDist2.value = String(settings.maxDist);

    e.rngFov.oninput = () => {
      settings.vFovDeg = Number(e.rngFov.value);
      e.fovVal.textContent = `${settings.vFovDeg}°`;
      saveSettings();
      this.onSettingsChanged?.();
    };
    e.chkLabels.onchange = () => { settings.showLabels = e.chkLabels.checked; saveSettings(); this.onSettingsChanged?.(); };
    e.chkRidges.onchange = () => { settings.showRidges = e.chkRidges.checked; saveSettings(); this.onSettingsChanged?.(); };
    e.chkInstruments.onchange = () => {
      settings.showInstruments = e.chkInstruments.checked;
      saveSettings();
      this.onSettingsChanged?.();
    };
    e.chkMap.onchange = () => {
      settings.showMap = e.chkMap.checked;
      saveSettings();
      this.onMapToggled?.();
    };
    e.rngEye.oninput = () => {
      settings.eyeOffset = Number(e.rngEye.value);
      this.syncEye();
      this.onEyeChanged?.();
    };
    e.chkUnnamed.onchange = () => {
      settings.includeUnnamed = e.chkUnnamed.checked;
      saveSettings();
      this.onSettingsChanged?.('peaks');
    };
    const distChange = (v) => {
      settings.maxDist = Number(v);
      e.selDist.value = String(settings.maxDist);
      e.selDist2.value = String(settings.maxDist);
      saveSettings();
      this.onViewDistChanged?.();
    };
    e.selDist.onchange = () => distChange(e.selDist.value);
    e.selDist2.onchange = () => distChange(e.selDist2.value);

    $('btnClearCache').onclick = () => this.onClearCache?.();
    $('btnCancelLoad').onclick = () => this.onCancelLoad?.();
    $('btnCloseSettings').onclick = () => this.toggleSettings(false);
  }

  setCacheInfo(text) { $('cacheInfo').textContent = text; }

  syncEye() {
    const v = settings.eyeOffset;
    this.el.rngEye.value = v;
    this.el.eyeVal.textContent = v < 5 ? 'ground' : `${Math.round(v)} m`;
  }

  syncFov() {
    this.el.rngFov.value = settings.vFovDeg;
    this.el.fovVal.textContent = `${Math.round(settings.vFovDeg)}°`;
  }

  setCalReadout(yawDeg) {
    this.el.calVal.textContent = `${yawDeg >= 0 ? '+' : ''}${yawDeg.toFixed(1)}°`;
  }

  toggleSettings(force) {
    const el = this.el.settings;
    const show = force ?? el.classList.contains('hidden');
    el.classList.toggle('hidden', !show);
    if (show) this.onSettingsOpened?.();
  }
}
