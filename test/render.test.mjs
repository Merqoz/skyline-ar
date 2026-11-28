// Renderer smoke test: runs the full draw path headlessly against a stub
// 2D context that rejects any non-finite coordinate. Catches projection NaNs,
// missing methods and typos in code that otherwise only runs on a phone.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };
globalThis.devicePixelRatio = 2;

const { dirFromAzEl } = await import('../js/geo.js');
const { Renderer } = await import('../js/renderer.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };

// --- strict stub canvas ------------------------------------------------------
let calls = 0;
const num = (where, ...vals) => {
  for (const v of vals) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`${where} received a non-finite coordinate: ${v}`);
    }
  }
  calls++;
};

function stubCtx() {
  const noop = () => {};
  return {
    lineWidth: 1, strokeStyle: '', fillStyle: '', font: '', textAlign: '',
    lineCap: '', lineJoin: '',
    clearRect: (...a) => num('clearRect', ...a),
    fillRect: (...a) => num('fillRect', ...a),
    setTransform: (...a) => num('setTransform', ...a),
    beginPath: noop, closePath: noop, stroke: noop, fill: noop,
    save: noop, restore: noop, setLineDash: noop,
    moveTo: (...a) => num('moveTo', ...a),
    lineTo: (...a) => num('lineTo', ...a),
    quadraticCurveTo: (...a) => num('quadraticCurveTo', ...a),
    arc: (...a) => num('arc', ...a),
    arcTo: (...a) => num('arcTo', ...a),
    rect: (...a) => num('rect', ...a),
    roundRect: (...a) => num('roundRect', ...a.filter(v => typeof v === 'number')),
    translate: (...a) => num('translate', ...a),
    rotate: (...a) => num('rotate', ...a),
    measureText: (t) => ({ width: String(t).length * 6 }),
    fillText: (t, x, y) => num('fillText', x, y),
    strokeText: (t, x, y) => num('strokeText', x, y),
    createLinearGradient: (...a) => {
      num('createLinearGradient', ...a);
      return {
        addColorStop: (o, c) => {
          num('addColorStop', o);
          if (o < 0 || o > 1) throw new Error(`gradient stop out of range: ${o}`);
          if (!/^(#|rgba?\()/.test(String(c))) throw new Error(`bad colour: ${c}`);
        },
      };
    },
  };
}

const canvas = { clientWidth: 390, clientHeight: 780, width: 0, height: 0, getContext: () => ctx };
const ctx = stubCtx();

// --- synthetic horizon --------------------------------------------------------
const n = 720, azStep = 0.5, maxDist = 50000;
const skyline = new Float32Array(n), skyDist = new Float32Array(n), skyElev = new Float32Array(n);
for (let i = 0; i < n; i++) {
  skyline[i] = 3 + 6 * Math.sin(i / 23) + 2 * Math.sin(i / 5);
  skyDist[i] = 6000 + 30000 * (0.5 + 0.5 * Math.sin(i / 40));
  skyElev[i] = 800 + 600 * Math.sin(i / 23);
}
const bandEdges = [5000, 15000, 30000, 50000];
const bands = bandEdges.map((_, b) => {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = skyline[i] - (bands_gap(b) * (1 + 0.4 * Math.sin(i / 11)));
  return a;
});
function bands_gap(b) { return [3.2, 2.1, 1.0, 0][b]; }
const horizon = { n, azStep, skyline, skyDist, skyElev, bands, bandEdges, obsElev: 420, maxDist, lat: 62.5, lon: 7.7 };

const peaks = [];
for (let k = 0; k < 40; k++) {
  const az = k * 9;
  peaks.push({
    id: k, name: k % 3 ? `Peak ${k}` : null, az,
    angle: skyline[Math.round(az / azStep) % n],
    ele: 900 + k * 17, dist: 4000 + k * 900,
    onSkyline: k % 2 === 0, score: 10 - k * 0.2, visible: true,
  });
}

// --- basis with arbitrary roll -------------------------------------------------
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
function basisFor(az, el, rollDeg) {
  const f = dirFromAzEl(az, el);
  const u0 = dirFromAzEl(az, el + 90);
  const r0 = cross(f, u0);
  const c = Math.cos(rollDeg * Math.PI / 180), s = Math.sin(rollDeg * Math.PI / 180);
  const u = { x: u0.x * c - r0.x * s, y: u0.y * c - r0.y * s, z: u0.z * c - r0.z * s };
  return { f, u, r: cross(f, u) };
}

// --- run ------------------------------------------------------------------------
const settings = { showLabels: true, showRidges: true, showInstruments: true, maxDist };
const renderer = new Renderer(canvas);
renderer.setHorizon(horizon);
renderer.setPeaks(peaks);

const aims = [
  ['level, facing north', 0, 0, 0],
  ['level, facing 137°', 137, 0, 0],
  ['tilted up at a summit', 42, 28, 0],
  ['steeply up (compass must pin)', 42, 72, 0],
  ['straight up', 42, 89.9, 0],
  ['steeply down', 210, -70, 0],
  ['rolled 35°', 95, 10, 35],
  ['rolled 90° (landscape)', 95, 5, 90],
  ['rolled 180° (upside down)', 95, 5, 180],
];

console.log('renderer.js — draws without NaN at every aim');
for (const [label, az, el, roll] of aims) {
  for (const mode of ['ar', 'virtual']) {
    for (const focal of [220, 680, 1400]) {   // wide, normal, pinched-in
      const before = calls;
      const out = renderer.render({ basis: basisFor(az, el, roll), focal, mode, settings });
      assert(calls > before, `${label} / ${mode} produced no drawing calls`);
      assert(Number.isFinite(out.heading) && Number.isFinite(out.pitch), `${label}: bad aim readout`);
      for (const hit of out.peakHits) {
        assert(Number.isFinite(hit.x) && Number.isFinite(hit.y), `${label}: bad peak hit position`);
      }
    }
  }
  ok(true, `${label} — ar + virtual, three zoom levels`);
}

console.log('renderer.js — instruments can be switched off');
{
  renderer.render({ basis: basisFor(0, 0, 0), focal: 680, mode: 'ar',
    settings: { showLabels: false, showRidges: false, showInstruments: false, maxDist } });
  ok(true, 'labels/ridges/instruments off still renders');
}

console.log('renderer.js — survives an empty horizon');
{
  const r2 = new Renderer(canvas);
  r2.setPeaks([]);
  const out = r2.render({ basis: basisFor(0, 0, 0), focal: 680, mode: 'ar', settings });
  ok(out.center === null, 'no horizon yet → no centre target, no crash');
}

console.log('renderer.js — compass geometry (the bug that was fixed)');
{
  const { projectDir } = await import('../js/renderer.js');
  const W = 390, Hh = 780, focal = 680;
  const basis = basisFor(0, 0, 0);            // level, facing north, no roll

  // A tick for azimuth az must sit on that azimuth's meridian: same screen x
  // at any elevation. The old code drew at a fixed y and ignored this.
  for (const az of [-30, -10, 5, 25, 40]) {
    const a = projectDir(dirFromAzEl(az, 0), basis, focal, W, Hh);
    const b = projectDir(dirFromAzEl(az, 18), basis, focal, W, Hh);
    assert(Math.abs(a.x - b.x) < 0.01, `azimuth ${az}° meridian is not vertical`);
    assert(b.y < a.y, `azimuth ${az}°: higher elevation must draw higher`);
  }
  ok(true, 'ticks stay on their azimuth meridian at any elevation');

  // Placement is the true tangent projection, not the small-angle line.
  const az = 40;
  const p = projectDir(dirFromAzEl(az, 0), basis, focal, W, Hh);
  const exact = W / 2 + focal * Math.tan(az * Math.PI / 180);
  const linear = W / 2 + focal * (az * Math.PI / 180);
  assert(Math.abs(p.x - exact) < 0.5, 'tick is not at the exact tangent position');
  ok(Math.abs(p.x - linear) > 80,
    `linear approximation would have been ${Math.round(Math.abs(exact - linear))} px off at 40°`);
}

console.log(`\nRENDER SMOKE: ${pass} scenarios OK, ${calls} draw calls checked`);
