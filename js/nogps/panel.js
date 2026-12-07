// ---------------------------------------------------------------------------
// The panel: a chip under the readout that opens into the controls, and a
// button on the tool rail for the camera contour (the green line).
//
// Built here rather than in index.html, so switching the feature off takes
// every trace of it off the page. Nothing to type: one button starts it,
// the rest it works out by itself.
// ---------------------------------------------------------------------------

import { NM } from './config.js';
import { REASONS } from './track.js';

const fmtM = (m) => (m >= 9500 ? `${(m / 1000).toFixed(0)} km` : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const fmtNm = (m) => (m < 0.1 * NM ? `${Math.round(m)} m` : `${(m / NM).toFixed(m < 10 * NM ? 2 : 1)} NM`);
const fmtAgo = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const pad3 = (d) => String(Math.round(d) % 360).padStart(3, '0');
const fmtLL = (p) => `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(4)}° ${p.lon >= 0 ? 'E' : 'W'}`;
const fmtKn = (kn) => `${kn < 10 ? kn.toFixed(1) : Math.round(kn)} kn`;

const TEMPLATE = `
  <button class="ng-chip" type="button" aria-expanded="false" aria-controls="ngBody">
    <span class="ng-dot" aria-hidden="true"></span>
    <span class="ng-chip-t">Without GPS</span>
    <span class="ng-chip-v" data-k="chip">not started</span>
    <svg class="ng-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>
  </button>
  <div class="ng-body" id="ngBody" hidden>
    <div data-show="idle">
      <p class="ng-p">Carries your position on from here with the phone’s motion sensor, and fixes it by itself from the skyline the camera sees. Nothing to enter.</p>
      <p class="ng-p ng-dim" data-k="startAt"></p>
    </div>
    <div class="ng-figs" data-show="running">
      <div class="ng-fig"><b data-k="sigma">—</b><span>how sure</span></div>
      <div class="ng-fig"><b data-k="speed">—</b><span data-k="speedLbl">speed</span></div>
      <div class="ng-fig"><b data-k="course">—</b><span>course</span></div>
    </div>
    <div class="ng-lines">
      <p class="ng-line"><i class="ng-sw-cam" aria-hidden="true"></i><span data-k="agree">—</span></p>
      <p class="ng-line"><i class="ng-sw-motion" aria-hidden="true"></i><span data-k="motion">—</span></p>
    </div>
    <div class="ng-actions" data-show="idle">
      <button class="btn primary" type="button" data-act="start">Start from here</button>
    </div>
    <label class="ng-sw"><span><i class="ng-key" aria-hidden="true"></i>Camera contour (green line)</span><input type="checkbox" role="switch" data-k="contour" /></label>
    <label class="ng-sw"><span>Compare with GPS</span><input type="checkbox" role="switch" data-k="compare" /></label>
    <p class="ng-note" data-k="note" role="status" aria-live="polite"></p>
    <div class="ng-foot" data-show="running">
      <button class="ng-link" type="button" data-act="fix">Fix now</button>
      <button class="ng-link" type="button" data-act="restart">Start again here</button>
      <button class="ng-link" type="button" data-act="save">Save the log</button>
      <button class="ng-link" type="button" data-act="stop">Back to GPS</button>
    </div>
  </div>`;

const RAIL_ICON = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M2.5 14.6 7 8.8l3.4 3.9 3-3.4 3.1 2.9 4.9-5.2"/>
  <path d="M2.5 19 7 13.2l3.4 3.9 3-3.4 3.1 2.9 4.9-5.2" stroke-dasharray="2.2 2.4" opacity=".6"/>
</svg>`;

export class Panel {
  constructor(host, tracker, api) {
    this.tracker = tracker;
    this.api = api;
    this.el = document.createElement('section');
    this.el.className = 'ng';
    this.el.id = 'ngPanel';
    this.el.setAttribute('aria-label', 'Tracking without GPS');
    this.el.innerHTML = TEMPLATE;
    host.appendChild(this.el);
    this.k = (name) => this.el.querySelector(`[data-k="${name}"]`);
    this.body = this.el.querySelector('.ng-body');
    this.chip = this.el.querySelector('.ng-chip');
    document.body.classList.add('nogps');

    // The green line's own button, on the tool rail with the others.
    this.rail = api.rail ?? null;
    if (this.rail) {
      this.railBtn = document.createElement('button');
      this.railBtn.className = 'rb ng-rail';
      this.railBtn.type = 'button';
      this.railBtn.title = 'Camera contour: the skyline the camera sees, in green';
      this.railBtn.setAttribute('aria-label', 'Camera contour');
      this.railBtn.innerHTML = RAIL_ICON;
      this.railBtn.addEventListener('click', () => tracker.setContourVisible(!tracker.contour.visible));
      this.rail.appendChild(this.railBtn);
    }

    this.chip.addEventListener('click', () => this.setOpen(this.body.hidden));
    this.el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act) this.act(act);
    });
    this.k('contour').addEventListener('change', (e) => tracker.setContourVisible(e.target.checked));
    this.k('compare').addEventListener('change', (e) => tracker.setCompare(e.target.checked));
    this.off = tracker.on(() => this.render());
    this.render();
  }

  setOpen(open) {
    this.body.hidden = !open;
    this.chip.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('nogps-open', open);
    this.render();
  }

  async act(act) {
    const t = this.tracker;
    switch (act) {
      case 'start':
      case 'restart': {
        // From the tap itself: iOS asks for the motion sensor only then.
        const motion = t.motion.listening ? 'granted' : await t.enableMotion();
        if (t.start(this.api.position())) {
          const sensor = motion === 'granted' ? '' : ' No motion sensor here, so the speed comes from the skyline alone.';
          this.api.toast?.(act === 'start'
            ? `Tracking without GPS from here. Point the camera at the mountains now and then; it fixes itself.${sensor}`
            : 'Started again from here.', { ttl: 5000 });
        }
        break;
      }
      case 'fix': {
        const r = await t.fix();
        if (!r.ok && r.reason !== 'busy') this.api.toast?.(REASONS[r.reason] ?? 'No fix.', { error: true, ttl: 4500 });
        else if (r.ok) this.api.toast?.(`Fixed from the skyline: moved ${fmtM(r.moved)}, good to ±${fmtM(r.sigma)}.`, { ttl: 4000 });
        break;
      }
      case 'save': this.save(); break;
      case 'stop':
        t.stop();
        this.api.backToGps?.();
        break;
    }
  }

  save() {
    const blob = new Blob([this.tracker.exportLog()], { type: 'application/json' });
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    a.href = URL.createObjectURL(blob);
    a.download = `skylinear-track-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /** One line on how the green line and the computed contour compare. */
  agreeWords(s) {
    if (!s.contourOn && !s.running) return 'Camera contour off.';
    if (!s.cameraReady) return 'The camera contour needs the camera view.';
    if (s.seesSkyline == null) return 'Looking for the skyline in the picture…';
    if (!s.seesSkyline) return 'Too little skyline in the picture — point at the mountains.';
    const a = s.agree;
    if (!a) return 'The skyline is outside the terrain the app has.';
    const off = Math.abs(a.offset);
    if (a.shape < 0.25 && off < 0.5) return `The lines agree, within ${Math.max(0.1, a.shape).toFixed(1)}°.`;
    if (a.shape < 0.25) return `Same shape, turned ${off.toFixed(1)}°: the compass is off — a fix sets it.`;
    return `The lines differ by ${a.shape.toFixed(1)}° in shape${s.running ? ' — the next fix moves you' : ''}.`;
  }

  motionWords(s) {
    switch (s.motion) {
      case 'on': return 'Motion sensor on: speed changes are felt between fixes.';
      case 'waiting': return 'Motion sensor: waiting for readings.';
      case 'denied': return 'Motion sensor not allowed — speed from the skyline alone.';
      case 'unavailable': return 'No motion sensor here — speed from the skyline alone.';
      default: return s.running ? 'Speed from the skyline alone.' : 'The motion sensor is asked for when you start.';
    }
  }

  render() {
    const s = this.tracker.status();
    const state = !s.running ? 'idle' : s.busy ? 'busy' : (s.sinceFix != null && s.sinceFix < 60) ? 'fixed' : 'dr';
    this.el.dataset.state = state;
    for (const el of this.el.querySelectorAll('[data-show]')) {
      el.hidden = el.dataset.show === 'idle' ? s.running : !s.running;
    }
    const speed = s.running && s.speedKnown ? ` · ${fmtKn(s.speedKn)}` : '';
    this.k('chip').textContent = !s.running ? 'not started'
      : s.busy ? 'fixing…'
      : `±${fmtM(s.sigma)}${speed}`;

    this.k('contour').checked = s.contourOn;
    this.k('compare').checked = s.compare;
    if (this.railBtn) {
      this.railBtn.setAttribute('aria-pressed', String(s.contourOn));
      this.railBtn.hidden = !this.api.inCamera?.();
    }

    if (!s.running) {
      const p = this.api.position();
      this.k('startAt').textContent = p
        ? `Starts at ${fmtLL(p)} — ${this.api.startWords?.() ?? 'where the view is now'}.`
        : 'Starts where the view is.';
    } else {
      this.k('sigma').textContent = `±${fmtM(s.sigma)}`;
      this.k('speed').textContent = s.speedKnown ? fmtKn(s.speedKn) : '…';
      this.k('speedLbl').textContent = s.speedKnown ? `speed ±${s.speedSigmaKn.toFixed(1)}` : 'speed: learning';
      this.k('course').textContent = s.speedKnown && s.speedKn >= 0.3 ? `${pad3(s.courseDeg)}°` : '—';
    }
    this.k('agree').textContent = this.agreeWords(s);
    this.k('motion').textContent = this.motionWords(s);

    // What happened last, and how it compares.
    const lines = [];
    const lf = s.lastFix;
    if (lf) {
      const ago = fmtAgo(this.api.now() - lf.t);
      lines.push(lf.ok
        ? `Last fix ${ago} ago: moved ${fmtM(lf.moved)}, good to ±${fmtM(lf.sigma)}${Math.abs(lf.headingOffset) >= 0.5 ? `; compass was ${Math.abs(lf.headingOffset).toFixed(1)}° ${lf.headingOffset > 0 ? 'low' : 'high'}` : ''}.`
        : `No fix ${ago} ago: ${REASONS[lf.reason] ?? lf.reason}`);
    }
    if (s.running) lines.push(`${fmtNm(s.fromStart)} from the start, ${s.fixes} ${s.fixes === 1 ? 'fix' : 'fixes'}.`);
    if (s.compare) {
      lines.push(s.gpsError == null ? 'GPS: no recent position to compare with.' : `GPS says the estimate is ${fmtM(s.gpsError)} off.`);
    }
    this.k('note').textContent = lines.join(' ');
  }

  destroy() {
    this.off?.();
    this.el.remove();
    this.railBtn?.remove();
    document.body.classList.remove('nogps', 'nogps-open');
  }
}
