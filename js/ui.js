// ---------------------------------------------------------------------------
// DOM glue. No app logic here — main.js drives everything through callbacks.
// ---------------------------------------------------------------------------

import { cardinal, fmtElev } from './geo.js';
import { settings, saveSettings } from './config.js';
import { POI_KINDS } from './poi.js';
import { drawProfile, layoutProfile, sampleAt } from './profile.js';
import { DAY_STYLES, DayBar, dayStyleOf } from './daybar.js';

/** The switches for names on the water, and the settings they set (placenames.js PLACE_SWITCHES). */
const WATER_SWITCHES = [
  ['chkIslands', 'showIslands'], ['chkFjords', 'showFjords'], ['chkSounds', 'showSounds'],
  ['chkLakes', 'showLakes'], ['chkCoast', 'showCoast'],
];

const $ = (id) => document.getElementById(id);

/**
 * Following the compass, what leads the view, for the readout: the moon or the sun Align follows, the gyroscope while
 * the phone is tilted ('gyro': the compass waits), or the compass and how far off the phone says it may be. Or null.
 */
function leadText(lead, compassAcc) {
  if (lead === 'moon' || lead === 'sun') return `<b>${lead}</b> leads`;
  if (lead === 'gyro') return 'compass <b>waits</b>';
  return Number.isFinite(compassAcc) && compassAcc > 0 ? `compass ±<b>${Math.round(compassAcc)}°</b>` : null;
}

export class UI {
  constructor() {
    this.el = {
      start: $('startPanel'), progress: $('progressPanel'),
      progText: $('progText'), progSub: $('progSub'), ringArc: $('ringArc'), ringTicks: $('ringTicks'),
      hud: $('hud'), pill: $('statusPill'), hint: $('hint'),
      peek: $('peek'), detail: $('detailSheet'), dtBody: $('dtBody'), dtChart: $('dtChart'),
      roHeading: $('roHeading'), roCard: $('roCard'), roSub: $('roSub'), sunClock: $('sunClock'),
      settings: $('settingsPanel'), toasts: $('toasts'),
      inLat: $('inLat'), inLon: $('inLon'), locStatus: $('locStatus'),
      selDist: $('selDist'), selDist2: $('selDist2'), selNames: $('selNames'),
      rngFov: $('rngFov'), fovVal: $('fovVal'), calVal: $('calVal'),
      chkLabels: $('chkLabels'), chkRidges: $('chkRidges'),
      chkInstruments: $('chkInstruments'), chkMap: $('chkMap'),
      chkTrueNorth: $('chkTrueNorth'), declVal: $('declVal'),
      chkSun: $('chkSun'), chkAurora: $('chkAurora'), rngTime: $('rngTime'), sunTimes: $('sunTimes'),
      chkPois: $('chkPois'), chkPoiHidden: $('chkPoiHidden'), poiCount: $('poiCount'),
      poiSheet: $('poiSheet'), poiTitle: $('poiTitle'), poiNote: $('poiNote'),
      poiKinds: $('poiKinds'), poiWhere: $('poiWhere'),
      rngEye: $('rngEye'), eyeVal: $('eyeVal'),
    };
    this.onSettingsChanged = null;
    this.onViewDistChanged = null;
    this.onClearCache = null;
    this.onCancelLoad = null;
    this.onEyeChanged = null;
    this.onMapToggled = null;
    this.onTrueNorthChanged = null;
    this.onSunToggled = null;
    this.onTimeScrubbed = null;
    this.onSunNow = null;
    this.onPoiSave = null;
    this.onPoiDelete = null;
    this.onPoisToggled = null;
    this.onPoiExport = null;
    this.onPoiClear = null;          // delete every point (after the second tap)
    this.poiCount = null;            // () => how many points there are
    this.onPoiImport = null;
    this._poiDraft = null;
    this._installKindSymbols();
    this._buildRing();
    this._makeSegmented(this.el.selDist);
    this._makeSegmented(this.el.selDist2);
    this._makeSegmented(this.el.selNames);
    this._makeSegmented($('selCompass'));
    this._makeSegmented($('selDayStyle'));
    this.dayBar = new DayBar($('sunBar'), { onScrub: (m) => this.onTimeScrubbed?.(m) });
    this.onCompassStyle = null;      // a compass style chosen in Settings (compassui.js)
    this.onDayStyle = null;          // a timeline look chosen in Settings (app/sunbar.js)
    this.onDayStyleNext = null;      // the button on the timeline: the next look
    this._buildPoiKinds();
    this.onSettingsOpened = null;
    this.onScaleByHand = null;     // app/lens.js: the lines scaled by hand (Auto scale goes off)
    this.onAutoScale = null;       // app/lens.js: Auto scale switched on or off
    this.onPeekOpen = null;        // the peek was tapped
    this.onDetailAction = null;    // (id) — 'mark' | 'edit' | 'go' | 'share' | 'copy'
    this.onDetailClosed = null;
    this._chart = null;            // { prof, opts, layout, scrub }
    this._bindSettings();
    this._wireRangeFills();
    this._bindCards();
  }

  // ---- building blocks ----------------------------------------------------

  /** Kind icons come from poi.js, so the sprite and the canvas share them. */
  _installKindSymbols() {
    const sprite = $('iconSprite');
    if (!sprite) return;
    const NS = 'http://www.w3.org/2000/svg';
    for (const k of POI_KINDS) {
      if (document.getElementById(`k-${k.id}`)) continue;
      const sym = document.createElementNS(NS, 'symbol');
      sym.setAttribute('id', `k-${k.id}`);
      sym.setAttribute('viewBox', '0 0 24 24');
      for (const part of k.paths) {
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', part.d);
        if (part.fill) { path.setAttribute('fill', 'currentColor'); path.setAttribute('stroke', 'none'); }
        sym.appendChild(path);
      }
      sprite.appendChild(sym);
    }
  }

  /** An inline icon from the sprite. */
  _icon(id) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'ic');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }

  /**
   * The loading ring: an engraved bearing scale. The horizon is traced one
   * azimuth at a time, so filling the ring clockwise from north is not a
   * metaphor for progress — it is the progress.
   */
  _buildRing() {
    const g = this.el.ringTicks;
    if (!g) return;
    const NS = 'http://www.w3.org/2000/svg';
    this._ticks = [];
    for (let deg = 0; deg < 360; deg += 5) {
      const major = deg % 45 === 0;
      const r1 = 94, r2 = major ? 102 : 98;
      const a = (deg - 90) * Math.PI / 180;
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', (Math.cos(a) * r1).toFixed(2));
      line.setAttribute('y1', (Math.sin(a) * r1).toFixed(2));
      line.setAttribute('x2', (Math.cos(a) * r2).toFixed(2));
      line.setAttribute('y2', (Math.sin(a) * r2).toFixed(2));
      if (major) line.setAttribute('class', 'major');
      g.appendChild(line);
      this._ticks.push({ line, frac: deg / 360, major });
    }
  }

  /**
   * Turn a div of radio buttons into something the rest of the code can treat
   * like a <select>: it has a .value, and assigning .onchange gets called.
   */
  _makeSegmented(el) {
    if (!el) return;
    const buttons = [...el.querySelectorAll('button[data-v]')];
    let current = buttons[0]?.dataset.v ?? '';
    const paint = () => {
      for (const b of buttons) {
        const on = b.dataset.v === current;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
    };
    Object.defineProperty(el, 'value', {
      get: () => current,
      set: (v) => { current = String(v); paint(); },
      configurable: true,
    });
    const choose = (b) => {
      if (b.dataset.v === current) return;
      current = b.dataset.v;
      paint();
      el.onchange?.();
    };
    for (const b of buttons) b.addEventListener('click', () => choose(b));
    // Arrow keys move along the group, as in any radio group.
    el.addEventListener('keydown', (e) => {
      const i = buttons.findIndex(b => b.dataset.v === current);
      const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1
                 : (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = buttons[(i + step + buttons.length) % buttons.length];
      choose(next);
      next.focus();
    });
    paint();
  }

  /** Range sliders paint their filled part from a CSS variable. */
  _wireRangeFills() {
    const fill = (r) => {
      const min = Number(r.min || 0), max = Number(r.max || 100);
      const pct = ((Number(r.value) - min) / (max - min || 1)) * 100;
      r.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
    };
    this._fillRange = fill;
    for (const r of document.querySelectorAll('input[type="range"]')) {
      fill(r);
      r.addEventListener('input', () => fill(r));
    }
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
    // The tip is an invitation to drag, which only applies when exploring;
    // in camera view the position is your GPS fix and there is nothing to do.
    const tip = $('mapHint');
    tip.textContent = 'drag to move';
    tip.classList.toggle('hidden', !on);
    tip.classList.remove('gone');
    clearTimeout(this._tipTimer);
    if (on) this._tipTimer = setTimeout(() => tip.classList.add('gone'), 6500);
  }

  setCancelVisible(show) {
    $('btnCancelLoad').classList.toggle('hidden', !show);
  }
  progress(text, frac, sub) {
    if (text != null) this.el.progText.textContent = text;
    if (frac != null) {
      const f = Math.max(0, Math.min(1, frac));
      // a style, not an attribute: the stylesheet's own value would win over an attribute
      if (this.el.ringArc) this.el.ringArc.style.strokeDashoffset = String(1 - f);
      for (const t of this._ticks ?? []) t.line.classList.toggle('lit', t.frac <= f && f > 0);
    }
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

  /** A transient message in the readout's second line. */
  pill(text) { this.el.roSub.textContent = text; }

  /**
   * The instrument readout, top left: where you are aiming in large figures,
   * and the circumstances underneath.
   */
  readout({ heading, pitch, ground, altitude, gps, busy, marks = 0, compassAcc = null, lead = null }) {
    if (heading != null) {
      this.el.roHeading.textContent = `${String(Math.round(heading) % 360).padStart(3, '0')}°`;
      this.el.roCard.textContent = cardinal(heading);
    }
    const bits = [];
    if (busy) bits.push('tracing…');
    if (ground != null) bits.push(`ground <b>${fmtElev(ground)}</b>`);
    if (altitude > 5) bits.push(`up <b>${Math.round(altitude)} m</b>`);
    if (pitch != null) bits.push(`tilt <b>${pitch >= 0 ? '+' : '−'}${Math.abs(pitch).toFixed(0)}°</b>`);
    // held to known markers (the compass no longer moves the view): how many — or, following the compass, what leads
    // the view (leadText) — in place of a good GPS fix's accuracy (there is room for one of them on a phone; a poor
    // fix still shows)
    const led = leadText(lead, compassAcc);
    if (gps != null && !((marks > 0 || led) && gps <= 15)) bits.push(`gps ±${Math.round(gps)} m`);
    if (marks > 0) bits.push(`<b>${marks}</b> mark${marks > 1 ? 's' : ''}`);
    else if (led) bits.push(led);
    this.el.roSub.innerHTML = bits.join(' · ');
  }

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

  // ---- information cards ----------------------------------------------------
  //
  // Two sizes. The peek is a tag beside the crosshair: what it is, how high,
  // how far. Tapping it (or a label in the view) opens the full card as a
  // sheet. main.js decides what the cards say (details.js); this only puts
  // it on the page.

  _bindCards() {
    this.el.peek.onclick = () => this.onPeekOpen?.();
    this._bindPeekDrag();
    window.addEventListener('resize', () => this.placePeek());
    $('btnDetailClose').onclick = () => this.closeDetail();
    $('btnDtPrimary').onclick = () => this.onDetailAction?.(this._primaryId);
    $('btnDtGo').onclick = () => this.onDetailAction?.(this._goId ?? 'go');
    $('btnDtPath').onclick = () => this.onDetailAction?.('path');
    $('btnDtShare').onclick = () => this.onDetailAction?.('share');
    $('btnCopyCoords').onclick = () => this.onDetailAction?.('copy');

    // The back gesture closes the card instead of leaving the app.
    window.addEventListener('popstate', () => {
      if (this.detailOpen) { this._history = false; this.closeDetail(); }
    });
    window.addEventListener('resize', () => { if (this.detailOpen) this._drawChart(); });

    this._bindChartScrub();
    this._bindSheetDrag();
  }

  /**
   * The main figure: "1 430 m", with ≈ when it comes from the terrain model.
   * A string value is already formatted (a ship's "12 kn"), shown as given.
   */
  _fillEle(el, ele, approx, unit = 'm') {
    el.textContent = '';
    if (ele == null) { el.textContent = '—'; return; }
    if (approx) {
      const a = document.createElement('span');
      a.className = 'approx';
      a.textContent = '≈';
      a.title = 'From the terrain model; no surveyed height is mapped';
      el.append(a);
    }
    el.append(document.createTextNode(typeof ele === 'string' ? ele : groupDigits(ele)));
    const m = document.createElement('small');
    m.textContent = unit;
    el.append(m);
  }

  _setButton(btn, a) {
    btn.querySelector('use').setAttribute('href', `#${a.icon}`);
    btn.querySelector('span').textContent = a.label;
  }

  /**
   * Show what the crosshair is on. `v` is built by main.js (peekView).
   * `refresh` updates the figures of the same subject (moving traffic)
   * without replaying the entrance.
   */
  showPeek(v, { refresh = false } = {}) {
    const e = this.el.peek;
    // A new subject replays the entrance, so a change of target is visible —
    // but not while sweeping along bare skyline, where it would flicker.
    const replay = !refresh &&
      (e.classList.contains('hidden') || v.kind !== 'ridge' || this._peekKind !== 'ridge');
    this._peekKind = v.kind;
    e.className = `peek k-${v.kind}${v.water ? ' water' : ''}`;
    e.querySelector('.pk-kind use').setAttribute('href', `#${v.icon}`);
    e.querySelector('.pk-name').textContent = v.title;
    e.querySelector('.pk-line').textContent = v.figures ?? v.line;
    e.querySelector('.pk-note').textContent = v.note ?? '';
    const fig = v.ele == null ? '' : typeof v.ele === 'string' ? `, ${v.ele} ${v.unit}` : `, ${fmtElev(v.ele)}`;
    e.setAttribute('aria-label', `${v.title}${fig}, ${v.line}. Open the full card.`);
    this.placePeek();
    if (replay) {
      e.style.animation = 'none';
      void e.offsetWidth;
      e.style.animation = '';
    }
  }

  hidePeek() {
    this.el.peek.classList.add('hidden');
  }

  /**
   * Put the peek beside the crosshair — the middle of the view — on the
   * side of the ring with room for it: the right, unless a rail or the edge
   * is in the way there, then the left; failing both, the roomier side, with
   * the tag narrowed to fit. Called whenever it changes and on resize.
   */
  placePeek() {
    const e = this.el.peek;
    if (e.classList.contains('hidden')) return;
    const view = document.getElementById('view');
    const vr = view?.getBoundingClientRect();
    if (!vr?.width) return;
    const cx = vr.left + vr.width / 2, cy = vr.top + vr.height / 2;
    // GAP: the ring (10.5 px) and the leader; LEAD: from the tag's top to the
    // leader, which meets the ring level with the name, so the tag hangs
    // below the ring's level and clear of the summit's own label above it.
    const GAP = 22, LEAD = 15, EDGE = 6, MIN = 120;
    const name = e.querySelector('.pk-name');
    e.style.maxWidth = '';
    name.style.fontSize = '';
    const box = e.getBoundingClientRect();
    const w = box.width, h = box.height;
    const top = cy - LEAD;
    let rightLimit = innerWidth - EDGE, leftLimit = EDGE;
    for (const el of document.querySelectorAll('.rail, .readout, .rb.solo, .dock > *')) {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.bottom < top || b.top > top + h) continue;
      if (b.left >= cx) rightLimit = Math.min(rightLimit, b.left - EDGE);
      else if (b.right <= cx) leftLimit = Math.max(leftLimit, b.right + EDGE);
    }
    const roomR = rightLimit - (cx + GAP), roomL = (cx - GAP) - leftLimit;
    const side = w <= roomR ? 'r' : w <= roomL ? 'l' : roomR >= roomL ? 'r' : 'l';
    const room = side === 'r' ? roomR : roomL;
    const width = Math.min(w, Math.max(MIN, room));
    if (width < w) e.style.maxWidth = `${Math.floor(width)}px`;
    // A single long word that still does not fit is set smaller, not cut.
    for (let px = 14; px >= 12 && name.scrollWidth > name.clientWidth + 1; px -= 1) name.style.fontSize = `${px}px`;
    const fw = e.getBoundingClientRect().width;
    e.dataset.side = side;
    e.style.left = `${Math.round(side === 'r' ? cx + GAP : cx - GAP - fw)}px`;
    e.style.top = `${Math.round(top)}px`;
  }

  /**
   * The peek sits where drags start, in the middle of the view. A drag that
   * begins on it still moves the view (it is handed on to the view, from
   * where the finger went down); only a tap opens the card.
   */
  _bindPeekDrag() {
    const e = this.el.peek;
    let press = null;
    const hand = (type, ev) => document.getElementById('view')?.dispatchEvent(new PointerEvent(type, {
      pointerId: ev.pointerId, pointerType: ev.pointerType, isPrimary: ev.isPrimary,
      clientX: ev.clientX, clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY,
      button: ev.button, buttons: ev.buttons, bubbles: true, cancelable: true,
    }));
    e.addEventListener('pointerdown', (ev) => {
      this._peekDragged = false;
      press = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, down: ev, handed: false };
      try { e.setPointerCapture(ev.pointerId); } catch { /* pointer already gone */ }
    });
    e.addEventListener('pointermove', (ev) => {
      if (!press || ev.pointerId !== press.id) return;
      if (!press.handed) {
        if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) < 8) return;
        press.handed = true;
        this._peekDragged = true;
        hand('pointerdown', press.down);   // the view may take the pointer over from here
      }
      hand('pointermove', ev);
    });
    const end = (ev) => {
      if (!press || ev.pointerId !== press.id) return;
      if (press.handed) hand(ev.type, ev);
      press = null;
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('lostpointercapture', (ev) => { if (press && ev.pointerId === press.id && !press.handed) press = null; });
    // a drag is not a tap: no card at the end of it
    e.addEventListener('click', (ev) => {
      if (!this._peekDragged) return;
      this._peekDragged = false;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }, true);
  }

  get detailOpen() { return !this.el.detail.classList.contains('hidden'); }

  /** Top edge of the open card, so the 3D view can keep its subject in sight. */
  detailTop() { return this.el.detail.getBoundingClientRect().top; }

  /** Open (or switch) the full card. `v` is built by main.js (detailView). */
  openDetail(v) {
    const d = this.el.detail;
    const wasOpen = this.detailOpen;
    this.toggleSettings(false);
    this.closePoiEditor();
    this.hidePeek();

    d.className = `sheet detail k-${v.kind}${v.water ? ' water' : ''}${v.traffic ? ' traffic' : ''}`;
    d.style.transform = '';
    d.querySelector('.dt-kind use').setAttribute('href', `#${v.icon}`);
    $('dtName').textContent = v.title;
    this._fillDetail(v);

    const aka = $('dtAka');
    aka.textContent = v.aka?.length ? `Also called ${v.aka.join(' or ')}` : '';
    aka.classList.toggle('hidden', !v.aka?.length);

    $('dtNote').classList.toggle('hidden', !v.note);
    $('dtNoteHead').textContent = v.note?.head ?? '';
    $('dtNoteText').textContent = v.note?.text ?? '';

    const links = $('dtLinks');
    links.textContent = '';
    for (const l of v.links ?? []) {
      const a = document.createElement('a');
      a.href = l.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = l.label;
      links.append(a);
    }
    this._primaryId = v.actions.primary.id;
    this._setButton($('btnDtPrimary'), v.actions.primary);
    $('btnDtGo').classList.toggle('hidden', !v.actions.go);
    this._goId = v.actions.go?.id ?? 'go';
    if (v.actions.go) this._setButton($('btnDtGo'), v.actions.go);

    // The slower parts arrive by themselves (setDetailProfile/Light).
    this._chart = null;
    this._clearChart();
    $('dtLos').textContent = 'Tracing the line of sight…';
    $('dtLosKey').className = 'los-key none';
    $('dtEx').textContent = '';
    $('dtLightTitle').textContent = v.lightTitle;
    $('dtStrip').textContent = '';
    this._lightText([{ text: 'Working out the light there…', muted: true }]);
    this.el.dtBody.scrollTop = 0;

    if (!wasOpen) {
      if (!this._history) {
        try { history.pushState({ skylinearCard: 1 }, ''); this._history = true; } catch { /* sandboxed */ }
      }
      setTimeout(() => $('dtName').focus({ preventScroll: true }), 40);
    }
  }

  /**
   * The parts of a card that change while it is open — for aircraft and
   * ships, every second. Leaves scroll position, focus and buttons alone.
   */
  refreshDetail(v) {
    if (!this.detailOpen) return;
    this._fillDetail(v);
  }

  /** The row on an aircraft's or ship's card that shows its whole path (null: no row). */
  setDetailPath(p) {
    $('dtPath').classList.toggle('hidden', !p);
    if (!p) return;
    const b = $('btnDtPath');
    b.querySelector('span').textContent = p.label;
    b.disabled = !!p.busy;
    b.setAttribute('aria-pressed', String(!!p.shown));
    const t = $('dtPathText');
    t.textContent = p.text ?? '';
    t.classList.toggle('warn', !!p.error);
  }

  _fillDetail(v) {
    this.setDetailPath(v.path ?? null);
    $('dtSituation').textContent = nb(v.situation);
    this._fillEle($('dtEle'), v.ele, v.approx, v.unit);
    $('dtRel').textContent = nb(v.rel ?? '');
    $('dtProm').textContent = nb(v.prominence ?? '');

    const dl = $('dtFacts');
    dl.textContent = '';
    for (const f of v.facts) {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = f.label;
      const dd = document.createElement('dd');
      if (f.mono) dd.className = 'mono';
      dd.textContent = f.value;
      if (f.unit) {
        const u = document.createElement('small');
        u.textContent = f.unit;
        dd.append(u);
      }
      row.append(dt, dd);
      dl.append(row);
    }
    $('dtCoords').textContent = v.coords;
    $('dtSource').textContent = v.source ?? '';
  }

  closeDetail() {
    if (!this.detailOpen) return;
    this.el.detail.classList.add('hidden');
    this.el.detail.style.transform = '';
    this._chart = null;
    if (this._history) {
      this._history = false;
      if (history.state?.skylinearCard) history.back();
    }
    this.onDetailClosed?.();
  }

  /** The cross-section, once sampled. `prof` null means it could not be. */
  setDetailProfile(prof, opts = {}) {
    $('dtLos').textContent = nb(opts.caption ?? '');
    $('dtLosKey').className = `los-key${!prof ? ' none' : prof.blocker ? ' blocked' : ''}`;
    if (opts.aria) this.el.dtChart.setAttribute('aria-label', opts.aria);
    if (!prof) { this._chart = null; this._clearChart(); return; }
    this._chart = { prof, opts, scrub: -1, layout: null };
    this._drawChart();
  }

  _clearChart() {
    const cv = this.el.dtChart;
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
  }

  _drawChart() {
    const c = this._chart;
    if (!c) return;
    const cv = this.el.dtChart;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    c.layout = layoutProfile(c.prof, w, h, { padL: 2, padR: 4, padT: 4, padB: 17 });
    drawProfile(ctx, c.prof, c.layout, {
      kind: c.opts.kind, maxDist: c.opts.maxDist, scrub: c.scrub, targetLabel: c.opts.targetLabel,
    });
    // Say how much the heights are stretched; a profile that hides its
    // exaggeration makes every slope look like a wall.
    const ex = c.layout.ex;
    $('dtEx').textContent = ex > 1.05 ? `heights ×${ex < 10 ? ex.toFixed(1) : Math.round(ex)}` : 'true scale';
  }

  /** Run a finger (or the arrow keys) along the profile to read it. */
  _bindChartScrub() {
    const cv = this.el.dtChart;
    let active = false, fade = 0;
    const at = (ev) => {
      const c = this._chart;
      if (!c?.layout) return;
      const r = cv.getBoundingClientRect();
      c.scrub = sampleAt(c.prof, c.layout, ev.clientX - r.left);
      this._drawChart();
    };
    const clear = (delay) => {
      clearTimeout(fade);
      fade = setTimeout(() => { if (this._chart) { this._chart.scrub = -1; this._drawChart(); } }, delay);
    };
    cv.addEventListener('pointerdown', (ev) => {
      active = true;
      clearTimeout(fade);
      try { cv.setPointerCapture(ev.pointerId); } catch { /* fine */ }
      at(ev);
    });
    cv.addEventListener('pointermove', (ev) => {
      if (!active && ev.pointerType !== 'mouse') return;
      clearTimeout(fade);
      at(ev);
    });
    cv.addEventListener('pointerup', () => { active = false; clear(1600); });
    cv.addEventListener('pointercancel', () => { active = false; clear(0); });
    cv.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse' && !active) clear(250); });
    cv.addEventListener('blur', () => clear(0));
    cv.addEventListener('keydown', (ev) => {
      const c = this._chart;
      if (!c || (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft')) return;
      ev.preventDefault();
      const step = Math.max(1, Math.round(c.prof.n / 40)) * (ev.key === 'ArrowRight' ? 1 : -1);
      c.scrub = Math.max(0, Math.min(c.prof.n - 1, (c.scrub < 0 ? 0 : c.scrub) + step));
      this._drawChart();
    });
  }

  /** Pull the card down by its head to put it away. */
  _bindSheetDrag() {
    const d = this.el.detail;
    let y0 = null, dy = 0, pid = null;
    const down = (ev) => {
      if (ev.target.closest('button')) return;
      y0 = ev.clientY; dy = 0; pid = ev.pointerId;
      try { ev.currentTarget.setPointerCapture(pid); } catch { /* fine */ }
      d.classList.add('dragging');
    };
    const move = (ev) => {
      if (y0 === null || ev.pointerId !== pid) return;
      dy = Math.max(0, ev.clientY - y0);
      d.style.transform = `translate(-50%, ${dy}px)`;
    };
    const up = () => {
      if (y0 === null) return;
      y0 = null;
      d.classList.remove('dragging');
      if (dy > 90) { this.closeDetail(); return; }
      d.classList.add('settle');
      d.style.transform = '';
      setTimeout(() => d.classList.remove('settle'), 240);
    };
    for (const h of [d.querySelector('.sheet-grip'), d.querySelector('.dt-head')]) {
      h.addEventListener('pointerdown', down);
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
      h.addEventListener('pointercancel', up);
    }
  }

  _lightText(lines) {
    const text = $('dtLightText');
    text.textContent = '';
    for (const l of lines) {
      const s = document.createElement('span');
      s.textContent = l.text;
      if (l.muted) s.className = 'muted';
      text.append(s);
    }
  }

  /**
   * The light block: a 24-hour strip for the place and one for you, then the
   * same thing in words (the strip is a picture of the sentences, so screen
   * readers get the sentences).
   */
  setDetailLight(m) {
    const strip = $('dtStrip');
    strip.textContent = '';
    if (m.title) $('dtLightTitle').textContent = m.title;
    if (m.error) { this._lightText([{ text: m.error, muted: true }]); return; }
    const pct = (min) => `${(Math.max(0, Math.min(1440, min)) / 14.4).toFixed(3)}%`;
    for (const row of m.rows) {
      const label = document.createElement('span');
      label.className = 'strip-label';
      label.textContent = row.label;
      const track = document.createElement('div');
      track.className = `strip-track${row.you ? ' you' : ''}`;
      for (const iv of row.intervals) {
        const i = document.createElement('i');
        i.style.left = pct(iv.fromMin);
        i.style.width = pct(iv.toMin - iv.fromMin);
        track.append(i);
      }
      if (m.nowMin != null) {
        const now = document.createElement('b');
        now.className = 'strip-now';
        now.style.left = pct(m.nowMin);
        track.append(now);
      }
      strip.append(label, track);
    }
    const axis = document.createElement('div');
    axis.className = 'strip-axis';
    for (const hr of [0, 6, 12, 18, 24]) {
      const s = document.createElement('span');
      s.textContent = String(hr).padStart(2, '0');
      s.style.left = pct(hr * 60);
      axis.append(s);
    }
    strip.append(document.createElement('span'), axis);
    this._lightText(m.lines.map(text => ({ text: nb(text) })));
  }

  /**
   * Small tops are kinds of peak: no peaks, no say — and every small top,
   * none without small tops. Every island and islet: none without islands.
   */
  _syncNameSwitches() {
    const on = {
      chkHills: settings.showLabels, chkEveryTop: settings.showLabels && settings.showHills !== false,
      chkAllIslands: settings.showIslands !== false,
    };
    for (const [id, enabled] of Object.entries(on)) {
      const el = $(id);
      if (!el) continue;
      el.disabled = !enabled;
      el.closest('.row')?.classList.toggle('disabled', !enabled);
    }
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
    e.chkTrueNorth.checked = settings.trueNorth;
    e.chkSun.checked = settings.showSun;
    e.chkAurora.checked = settings.showAurora !== false;
    e.chkPois.checked = settings.showPois;
    e.chkPoiHidden.checked = settings.showHiddenPois;
    e.rngEye.value = settings.eyeOffset;
    this.syncEye();
    $('chkHills').checked = settings.showHills !== false;
    $('chkEveryTop').checked = !!settings.everySmallTop;
    $('chkAllIslands').checked = !!settings.allIslands;
    e.selNames.value = settings.namesSource === 'osm' ? 'osm' : 'kartverket';
    $('selCompass').value = settings.compassStyle || 'tape';
    $('selDayStyle').value = dayStyleOf(settings.dayStyle);
    $('chkTowns').checked = settings.showTowns !== false;
    $('chkPaths').checked = !!settings.showPaths;
    $('chkRoads').checked = !!settings.showRoads;
    for (const [id, key] of WATER_SWITCHES) $(id).checked = settings[key] !== false;
    this._syncNameSwitches();
    $('chkAircraft').checked = settings.showAircraft;
    $('chkVessels').checked = settings.showVessels;
    $('chkTrails').checked = settings.showTrails;
    $('chkTrafficEdges').checked = !!settings.showTrafficEdges;
    $('chkTrafficHidden').checked = !!settings.hideTrafficOutOfSight;
    $('chkAutoAlign').checked = settings.autoAlign !== false;
    $('chkCompassLeads').checked = settings.compassLeads !== false;
    $('chkAlignSeen').checked = !!settings.showAlignSeen;
    $('chkTerrainOver').checked = !!settings.terrainOver;
    $('chkOutlines').checked = settings.outlines !== false;
    $('chkSunMoon').checked = settings.sunMoon !== false;
    $('chkAiSky').checked = !!settings.aiSky;
    $('chkTag').checked = !!settings.showTag;
    $('chkNameEdges').checked = !!settings.showNameEdges;
    $('chkNoGps').checked = !!settings.noGps;
    $('inRelay').value = settings.trafficRelay ?? '';
    e.selDist.value = String(settings.maxDist);
    e.selDist2.value = String(settings.maxDist);

    // the lines' scale by hand: Auto scale goes off (app/lens.js scaleByHand); the switch is Auto scale itself
    e.rngFov.oninput = () => this.onScaleByHand?.(Number(e.rngFov.value));
    $('chkAutoScale').checked = settings.autoScale !== false;
    $('chkAutoScale').onchange = () => this.onAutoScale?.($('chkAutoScale').checked);
    e.chkLabels.onchange = () => {
      settings.showLabels = e.chkLabels.checked;
      saveSettings();
      this._syncNameSwitches();
      this.onSettingsChanged?.();
    };
    $('chkHills').onchange = () => {
      settings.showHills = $('chkHills').checked;
      saveSettings();
      this._syncNameSwitches();
      this.onSettingsChanged?.('peaks');
    };
    $('chkEveryTop').onchange = () => {
      settings.everySmallTop = $('chkEveryTop').checked;
      saveSettings();
      this.onSettingsChanged?.('peaks');
    };
    $('chkAllIslands').onchange = () => {
      settings.allIslands = $('chkAllIslands').checked;
      saveSettings();
      this.onSettingsChanged?.('places');
    };
    $('selCompass').onchange = () => this.onCompassStyle?.($('selCompass').value);
    $('selDayStyle').onchange = () => this.onDayStyle?.($('selDayStyle').value);
    $('btnDayStyle').onclick = () => this.onDayStyleNext?.();
    e.selNames.onchange = () => {
      settings.namesSource = e.selNames.value === 'osm' ? 'osm' : 'kartverket';
      saveSettings();
      this.onSettingsChanged?.('namesSource');
    };
    $('chkPaths').onchange = () => {
      settings.showPaths = $('chkPaths').checked;
      saveSettings();
      this.onSettingsChanged?.('ways');
    };
    $('chkRoads').onchange = () => {
      settings.showRoads = $('chkRoads').checked;
      saveSettings();
      this.onSettingsChanged?.('ways');
    };
    $('chkTowns').onchange = () => {
      settings.showTowns = $('chkTowns').checked;
      saveSettings();
      this.onSettingsChanged?.('places');
    };
    for (const [id, key] of WATER_SWITCHES) {
      $(id).onchange = () => {
        settings[key] = $(id).checked;
        saveSettings();
        this._syncNameSwitches();
        this.onSettingsChanged?.('places');
      };
    }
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
    e.chkSun.onchange = () => {
      settings.showSun = e.chkSun.checked;
      saveSettings();
      this.onSunToggled?.();
    };
    e.chkAurora.onchange = () => {
      settings.showAurora = e.chkAurora.checked;
      saveSettings();
      this.onSettingsChanged?.('showAurora');
    };
    e.rngTime.oninput = () => this.onTimeScrubbed?.(Number(e.rngTime.value));
    e.chkPois.onchange = () => {
      settings.showPois = e.chkPois.checked;
      saveSettings();
      this.onPoisToggled?.();
    };
    e.chkPoiHidden.onchange = () => {
      settings.showHiddenPois = e.chkPoiHidden.checked;
      saveSettings();
      this.onPoisToggled?.();
    };
    $('chkAircraft').onchange = () => {
      settings.showAircraft = $('chkAircraft').checked;
      saveSettings();
      this.onTrafficSettings?.();
    };
    $('chkVessels').onchange = () => {
      settings.showVessels = $('chkVessels').checked;
      saveSettings();
      this.onTrafficSettings?.();
    };
    $('chkTrails').onchange = () => {
      settings.showTrails = $('chkTrails').checked;
      saveSettings();
      this.onTrafficSettings?.();
      this.onSettingsChanged?.();
    };
    $('chkTag').onchange = () => {
      settings.showTag = $('chkTag').checked;
      saveSettings();
      this.onSettingsChanged?.('tag');
    };
    $('chkNameEdges').onchange = () => {
      settings.showNameEdges = $('chkNameEdges').checked;
      saveSettings();
      this.onSettingsChanged?.();
    };
    $('chkTrafficEdges').onchange = () => {
      settings.showTrafficEdges = $('chkTrafficEdges').checked;
      saveSettings();
      this.onSettingsChanged?.();
    };
    $('chkAutoAlign').onchange = () => {
      settings.autoAlign = $('chkAutoAlign').checked;
      saveSettings();
      this.onSettingsChanged?.('autoAlign');
    };
    $('chkCompassLeads').onchange = () => {
      settings.compassLeads = $('chkCompassLeads').checked;
      saveSettings();
      this.onSettingsChanged?.('compassLeads');
    };
    $('chkAlignSeen').onchange = () => {
      settings.showAlignSeen = $('chkAlignSeen').checked;
      saveSettings();
      this.onSettingsChanged?.('showAlignSeen');
    };
    $('chkTerrainOver').onchange = () => {
      settings.terrainOver = $('chkTerrainOver').checked;
      saveSettings();
      this.onSettingsChanged?.('terrainOver');
    };
    $('chkSunMoon').onchange = () => {
      settings.sunMoon = $('chkSunMoon').checked;
      saveSettings();
      this.onSettingsChanged?.('sunMoon');
    };
    $('chkOutlines').onchange = () => {
      settings.outlines = $('chkOutlines').checked;
      saveSettings();
      this.onSettingsChanged?.('outlines');
    };
    $('chkAiSky').onchange = () => {
      settings.aiSky = $('chkAiSky').checked;
      saveSettings();
      this.onSettingsChanged?.('aiSky');
    };
    $('chkTrafficHidden').onchange = () => {
      settings.hideTrafficOutOfSight = $('chkTrafficHidden').checked;
      saveSettings();
      this.onSettingsChanged?.();
    };
    $('chkNoGps').onchange = () => {
      settings.noGps = $('chkNoGps').checked;
      saveSettings();
      this.onNoGpsChanged?.(settings.noGps);
    };
    const relayIn = $('inRelay');
    const commitRelay = () => {
      const v = relayIn.value.trim();
      if (v === (settings.trafficRelay ?? '')) return;
      settings.trafficRelay = v;
      saveSettings();
      this.onTrafficSettings?.();
    };
    relayIn.onchange = commitRelay;
    relayIn.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitRelay(); relayIn.blur(); } };
    $('btnRelayTest').onclick = () => { commitRelay(); this.onRelayTest?.(relayIn.value.trim()); };
    $('btnPoiExport').onclick = () => this.onPoiExport?.();
    // Delete all: the first tap only arms the button; a second within four
    // seconds deletes (and the toast can still undo it).
    let clearArmed = 0, clearTimer = 0;
    const disarmClear = () => {
      clearArmed = 0;
      clearTimeout(clearTimer);
      $('btnPoiClear').classList.remove('armed');
      $('btnPoiClear').querySelector('span').textContent = 'Delete all';
    };
    $('btnPoiClear').onclick = () => {
      const n = this.poiCount?.() ?? 0;
      if (!n) { disarmClear(); this.toast('No points to delete.', { ttl: 2500 }); return; }
      if (!clearArmed) {
        clearArmed = performance.now();
        $('btnPoiClear').classList.add('armed');
        $('btnPoiClear').querySelector('span').textContent = `Tap again to delete ${n}`;
        clearTimer = setTimeout(disarmClear, 4000);
        return;
      }
      disarmClear();
      this.onPoiClear?.();
    };
    $('btnPoiImport').onclick = () => $('poiFile').click();
    $('poiFile').onchange = (ev) => {
      const file = ev.target.files?.[0];
      if (file) this.onPoiImport?.(file);
      ev.target.value = '';
    };
    $('btnPoiClose').onclick = () => this.closePoiEditor();
    $('btnPoiSave').onclick = () => {
      if (!this._poiDraft) return;
      this.onPoiSave?.({
        ...this._poiDraft,
        title: e.poiTitle.value.trim(),
        note: e.poiNote.value.trim(),
      });
    };
    $('btnPoiDelete').onclick = () => {
      if (this._poiDraft?.id) this.onPoiDelete?.(this._poiDraft.id);
    };
    $('btnSunNow').onclick = () => { this.dayBar.release(); this.onSunNow?.(); };
    e.chkTrueNorth.onchange = () => {
      settings.trueNorth = e.chkTrueNorth.checked;
      saveSettings();
      this.onTrueNorthChanged?.();
    };
    e.rngEye.oninput = () => {
      settings.eyeOffset = Number(e.rngEye.value);
      this.syncEye();
      this.onEyeChanged?.();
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
  setPeakStatus(text) { $('peakStatus').textContent = text; }
  setWaysStatus(text) { $('waysStatus').textContent = text; }

  /** Show the correction actually being applied, so it can be checked. */
  setDeclination(deg, note) {
    if (note) { this.el.declVal.textContent = `· ${note}`; return; }
    this.el.declVal.textContent = deg == null
      ? ''
      : `· ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}° ${deg >= 0 ? 'E' : 'W'}`;
  }

  /** Show the sun bar, its slider position and the real rise/set times. */
  /** Show the timeline in a look: the bar, the Settings choice and the button's name follow. */
  setDayStyle(id) {
    const st = DAY_STYLES.find(s => s.id === dayStyleOf(id));
    this.dayBar.setStyle(st.id);
    $('selDayStyle').value = st.id;
    const b = $('btnDayStyle'), say = `Timeline: ${st.name}. Tap for the next look.`;
    b.title = say;
    b.setAttribute('aria-label', say);
  }

  setSunState({ visible, minutes, following, events, path, lit, day, moon }) {
    $('sunBar').classList.toggle('hidden', !visible);
    if (!visible) return;
    if (day) $('sunDate').textContent = day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    this.dayBar.set({ minutes, path, events, lit, moon });
    const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (minutes != null) {
      this.el.rngTime.value = minutes;
      this._fillRange?.(this.el.rngTime);
      this.el.sunClock.textContent =
        `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    }
    $('btnSunNow').classList.toggle('active', !!following);
    if (!events) this.el.sunTimes.textContent = '—';
    else if (events.alwaysUp) this.el.sunTimes.textContent = 'up all day';
    else if (events.alwaysDown) this.el.sunTimes.textContent = 'no sun today';
    else this.el.sunTimes.innerHTML =
      `↑<b>${events.rise ? hhmm(events.rise) : '—'}</b> ↓<b>${events.set ? hhmm(events.set) : '—'}</b>`;
  }

  _buildPoiKinds() {
    const wrap = this.el.poiKinds;
    wrap.innerHTML = '';
    for (const k of POI_KINDS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'poi-kind';
      b.dataset.kind = k.id;
      b.setAttribute('aria-pressed', 'false');
      const label = document.createElement('span');
      label.textContent = k.label;
      b.append(this._icon(`k-${k.id}`), label);
      b.onclick = () => this._selectKind(k.id);
      wrap.appendChild(b);
    }
  }

  _selectKind(id) {
    if (this._poiDraft) this._poiDraft.kind = id;
    for (const b of this.el.poiKinds.children) {
      b.setAttribute('aria-pressed', String(b.dataset.kind === id));
    }
  }

  /**
   * Open the editor on a point. `draft` carries the place; an existing point
   * also carries its id, which turns this into an edit rather than a create.
   */
  openPoiEditor(draft, { existing = false } = {}) {
    this._poiDraft = { ...draft };
    $('poiSheetTitle').textContent = existing ? 'Edit point' : 'New point';
    $('btnPoiDelete').classList.toggle('hidden', !existing);
    this.el.poiTitle.value = draft.title ?? '';
    this.el.poiNote.value = draft.note ?? '';
    this._selectKind(draft.kind ?? 'note');
    this.el.poiWhere.textContent = draft.where ?? '';
    this.toggleSettings(false);
    this.closeDetail();
    this.el.poiSheet.classList.remove('hidden');
    setTimeout(() => this.el.poiTitle.focus(), 30);
  }

  closePoiEditor() {
    this._poiDraft = null;
    this.el.poiSheet.classList.add('hidden');
  }

  get poiEditorOpen() { return !this.el.poiSheet.classList.contains('hidden'); }

  setPoiCount(n) { this.el.poiCount.textContent = n ? `· ${n}` : ''; }

  syncEye() {
    const v = settings.eyeOffset;
    this.el.rngEye.value = v;
    this._fillRange?.(this.el.rngEye);
    this.el.eyeVal.textContent = v < 5 ? 'ground' : `${Math.round(v)} m`;
  }

  syncFov() {
    this.el.rngFov.value = settings.vFovDeg;
    this._fillRange?.(this.el.rngFov);
    this.el.fovVal.textContent = `${Math.round(settings.vFovDeg * 10) / 10}°`;
    $('chkAutoScale').checked = settings.autoScale !== false;
  }

  /** This phone and its camera, in Settings: [[label, text], …]. */
  setDeviceInfo(rows) {
    const dl = $('deviceInfo');
    dl.replaceChildren(...rows.flatMap(([k, v]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k; dd.textContent = v;
      return [dt, dd];
    }));
  }

  setCalReadout(yawDeg) {
    this.el.calVal.textContent = `${yawDeg >= 0 ? '+' : ''}${yawDeg.toFixed(1)}°`;
  }

  /** The Live traffic section's status line, and the count in its heading. */
  setTrafficStatus(text, tone = '', count = '') {
    const el = $('trafficStatus');
    el.textContent = text ?? '';
    el.className = `group-note traffic-status${tone ? ` ${tone}` : ''}`;
    $('trafficCount').textContent = count;
  }

  toggleSettings(force) {
    const el = this.el.settings;
    const show = force ?? el.classList.contains('hidden');
    if (show) this.closeDetail();
    el.classList.toggle('hidden', !show);
    if (show) this.onSettingsOpened?.();
  }
}

/** Keep a number with its unit when a line wraps: "13.7 km", never "13.7 / km". */
function nb(text) {
  return String(text).replace(/(\d) (k?m|min|h)\b/g, '$1\u00a0$2');
}

/** 1430 → "1 430", grouped with a thin space as on the labels. */
function groupDigits(m) {
  return Math.round(m).toLocaleString('en-US').replace(/,/g, '\u2009');
}
