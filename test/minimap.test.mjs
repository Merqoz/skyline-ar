// Minimap test: the projection must round-trip (drag-to-move has to land
// where you point), the relief must shade real DEM data, and nothing may
// reach the canvas as a non-finite coordinate.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };
globalThis.devicePixelRatio = 2;

let calls = 0;
const num = (where, ...vals) => {
  for (const v of vals) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where}: ${v}`);
  }
  calls++;
};
const stubCtx = (w = 480, h = 192) => {
  const noop = () => {};
  return {
    lineWidth: 1, strokeStyle: '', fillStyle: '', font: '', textAlign: '',
    beginPath: noop, closePath: noop, stroke: noop, fill: noop, save: noop, restore: noop, clip: noop,
    setLineDash: noop, scale: noop, translate: noop, rotate: noop,
    setTransform: (...a) => num('setTransform', ...a),
    clearRect: (...a) => num('clearRect', ...a),
    fillRect: (...a) => num('fillRect', ...a),
    moveTo: (...a) => num('moveTo', ...a),
    lineTo: (...a) => num('lineTo', ...a),
    arc: (...a) => num('arc', ...a.filter(v => typeof v !== 'boolean')),   // last arg: anticlockwise flag
    arcTo: (...a) => num('arcTo', ...a),
    roundRect: (...a) => num('roundRect', ...a.filter(v => typeof v === 'number')),
    fillText: (t, x, y) => num('fillText', x, y),
    strokeText: (t, x, y) => num('strokeText', x, y),
    measureText: (t) => ({ width: String(t).length * 6 }),
    drawImage: (img, ...a) => num('drawImage', ...a),
    createImageData: (ww, hh) => ({ width: ww, height: hh, data: new Uint8ClampedArray(ww * hh * 4) }),
    putImageData: noop,
    createRadialGradient: (...a) => { num('createRadialGradient', ...a); return { addColorStop: (o) => num('stop', o) }; },
    createLinearGradient: (...a) => { num('createLinearGradient', ...a); return { addColorStop: (o) => num('stop', o) }; },
  };
};
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => stubCtx() }) };

const geo = await import('../js/geo.js');
const { computeHorizon } = await import('../js/horizon.js');
const { Minimap } = await import('../js/minimap.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${a.toFixed(3)}, want ${b}±${tol})`);

// --- a DEM with real relief, and a horizon from it ---
const LAT = 62.5675, LON = 7.6870;
let sampled = 0;
const store = {
  trySample: (lat, lon) => {
    sampled++;
    return 500 + 900 * Math.sin(lat * 190) * Math.cos(lon * 150);
  },
  sampleBest: (lat, lon) => store.trySample(lat, lon),
  ensure: async () => {},
  sample: async (la, lo) => store.trySample(la, lo),
};
const horizon = await computeHorizon(store, LAT, LON, 50000, { fast: true });

const canvas = { clientWidth: 420, clientHeight: 168, width: 0, height: 0, getContext: () => ctx };
const ctx = stubCtx();
const map = new Minimap(canvas);

console.log('minimap.js — renders from the DEM without bad coordinates');
{
  const before = sampled;
  map.render({ store, horizon, peaks: [], heading: 42, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0 });
  ok(sampled > before + 1000, `hillshade sampled the DEM (${sampled - before} reads)`);
  ok(calls > 50, `drew ${calls} finite-coordinate operations`);

  // A second identical frame must reuse the cached relief.
  const cached = sampled;
  map.render({ store, horizon, peaks: [], heading: 44, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0 });
  ok(sampled === cached, 'turning the view reuses the cached relief (no re-shading)');

  // Moving must invalidate it.
  map.render({ store, horizon, peaks: [], heading: 44, hfov: 62, pos: { lat: LAT + 0.05, lon: LON }, eyeHeight: 0 });
  ok(sampled > cached, 'moving the viewpoint rebuilds the relief');
}

console.log('minimap.js — drag-to-move lands where you point');
{
  map.render({ store, horizon, peaks: [], heading: 0, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0 });
  const w = 420, h = 168;

  // Centre of the map is exactly the observer.
  const c = map.unproject(w / 2, h / 2, w, h);
  near(geo.haversine(c.lat, c.lon, LAT, LON), 0, 1, 'map centre is the observer');

  // Round-trip every quadrant: a pixel → world → back to the same pixel.
  let worst = 0;
  for (const [dx, dy] of [[60, 20], [-80, 45], [25, -60], [-30, -30], [150, 70]]) {
    const p = map.unproject(w / 2 + dx, h / 2 + dy, w, h);
    const s = map.project(p.lat, p.lon, w, h);
    worst = Math.max(worst, Math.hypot(s.x - (w / 2 + dx), s.y - (h / 2 + dy)));
  }
  ok(worst < 0.5, `projection round-trips to within ${worst.toFixed(3)} px`);

  // North is up, east is right.
  const north = map.unproject(w / 2, h / 2 - 50, w, h);
  const east = map.unproject(w / 2 + 50, h / 2, w, h);
  ok(north.lat > LAT && Math.abs(north.lon - LON) < 1e-6, 'up the map is north');
  ok(east.lon > LON && Math.abs(east.lat - LAT) < 1e-6, 'right on the map is east');

  // The scale is honest: 50 px must be the same distance in both directions.
  const dn = geo.haversine(LAT, LON, north.lat, north.lon);
  const de = geo.haversine(LAT, LON, east.lat, east.lon);
  near(dn / de, 1, 0.02, 'the map scale is isotropic');
}

console.log('minimap.js — survives the states it will actually hit');
{
  map.render({ store, horizon: null, peaks: [], heading: 0, hfov: 62, pos: null, eyeHeight: 0 });
  ok(true, 'no horizon and no position yet');
  const empty = { trySample: () => undefined, sampleBest: () => undefined, ensure: async () => {}, sample: async () => 0 };
  map.key = null;
  map.render({ store: empty, horizon, peaks: [], heading: 0, hfov: 62, pos: { lat: 10, lon: 10 }, eyeHeight: 0 });
  ok(true, 'tiles not loaded yet (no-data relief)');
  map.pin = { lat: LAT + 0.02, lon: LON + 0.02 };
  map.render({ store, horizon, peaks: [{ lat: LAT + 0.01, lon: LON, id: 1 }], heading: 0, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 1800 });
  ok(true, 'drag pin, peaks and an altitude readout');
  map.pin = null;
  const traffic = [
    { kind: 'aircraft', pos: { lat: LAT + 0.03, lon: LON }, speed: 200, track: 45, hidden: false,
      trail: [{ lat: LAT + 0.01, lon: LON - 0.04 }, { lat: LAT + 0.02, lon: LON - 0.02 }] },
    { kind: 'vessel', pos: { lat: LAT - 0.02, lon: LON + 0.02 }, speed: 4, track: 90, emergency: false,
      trail: [{ lat: LAT - 0.02, lon: LON - 0.01 }] },
    { kind: 'aircraft', pos: { lat: LAT - 0.03, lon: LON }, speed: 0, track: null, hidden: true },
    { kind: 'vessel', pos: { lat: LAT, lon: LON + 0.05 }, speed: 6, track: 270 },
    { kind: 'vessel', pos: { lat: LAT, lon: LON - 0.05 }, speed: 0, track: null },
    { kind: 'vessel', pos: { lat: LAT + 3, lon: LON }, speed: 6, track: 0 },     // far off the face
  ];
  map.render({ store, horizon, peaks: [], heading: 0, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0, traffic });
  ok(true, 'aircraft and ships, moving and still, on and off the face, with their trails');

  // The one whose card is open: ringed on the face, or a pip on the rim.
  const withIds = traffic.map((t, i) => ({ ...t, id: `t${i}` }));
  const arcs = [];
  const fills = [];
  const origArc = ctx.arc, origFill = ctx.fill, origStroke = ctx.strokeStyle;
  ctx.arc = (x, y, r, ...rest) => { arcs.push({ x, y, r }); return origArc(x, y, r, ...rest); };
  ctx.fill = () => fills.push(ctx.fillStyle);
  map.render({ store, horizon, peaks: [], heading: 0, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0, traffic: withIds, selectedTrafficId: 't0' });
  const at = map.project(withIds[0].pos.lat, withIds[0].pos.lon, canvas.clientWidth, canvas.clientHeight);
  ok(arcs.some(a => Math.abs(a.x - at.x) < 1e-6 && Math.abs(a.y - at.y) < 1e-6 && a.r > 7), 'the chosen aircraft is ringed where it is');
  fills.length = 0;
  map.render({ store, horizon, peaks: [], heading: 0, hfov: 62, pos: { lat: LAT, lon: LON }, eyeHeight: 0, traffic: withIds, selectedTrafficId: 't5' });
  ok(fills.includes('rgba(255,143,163,1)'), 'one beyond the face gets a pip on the rim, in alpenglow');
  ctx.arc = origArc; ctx.fill = origFill; ctx.strokeStyle = origStroke;
}

console.log('elevation.js — a map pixel finds data at whatever zoom is loaded');
{
  const { TileStore } = await import('../js/elevation.js');
  const ts = new TileStore();
  // Only a coarse z10 tile is in memory, as happens far from the observer.
  const flat = new Int16Array(256 * 256).fill(750);
  const { lonLatToGlobalPx } = geo;
  const put = (z, lat, lon, data) => {
    const { px, py } = lonLatToGlobalPx(lon, lat, z);
    ts.tiles.set(`${z}/${Math.floor(px / 256)}/${Math.floor(py / 256)}`, { status: 'ok', data, used: 1 });
  };
  put(10, LAT, LON, flat);

  ok(ts.trySample(LAT, LON, 12) === undefined, 'asking at z12 alone finds nothing');
  near(ts.sampleBest(LAT, LON, 12), 750, 0.01, 'sampleBest falls back to the loaded z10 tile');

  // A finer tile, when present, wins over the coarse one.
  const fine = new Int16Array(256 * 256).fill(1310);
  put(12, LAT, LON, fine);
  near(ts.sampleBest(LAT, LON, 12), 1310, 0.01, 'and prefers the finer tile when it exists');
  ok(ts.sampleBest(-40, 170, 12) === undefined, 'nowhere near a loaded tile stays undefined');
}

console.log(`\nMINIMAP: ${pass} checks passed, ${calls} draw calls checked`);
