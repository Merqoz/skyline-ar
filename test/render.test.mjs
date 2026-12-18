// Renderer smoke test: runs the full draw path headlessly against a stub
// 2D context that rejects any non-finite coordinate. Catches projection NaNs,
// missing methods and typos in code that otherwise only runs on a phone.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };
globalThis.devicePixelRatio = 2;
// Node has no Path2D; record that the kind icons really are built and drawn.
let pathsDrawn = 0;
globalThis.Path2D = class Path2D {
  constructor(d) { if (typeof d !== 'string' || !/^M/.test(d)) throw new Error(`bad path data: ${d}`); this.d = d; }
};

const { dirFromAzEl } = await import('../js/geo.js');
const { Renderer } = await import('../js/renderer.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(a === b, `${msg} (got ${JSON.stringify(a)})`);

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
    beginPath: noop, closePath: noop, stroke: (p) => { if (p instanceof Path2D) pathsDrawn++; }, fill: (p) => { if (p instanceof Path2D) pathsDrawn++; },
    save: noop, restore: noop, setLineDash: noop,
    moveTo: (...a) => num('moveTo', ...a),
    lineTo: (...a) => num('lineTo', ...a),
    quadraticCurveTo: (...a) => num('quadraticCurveTo', ...a),
    arc: (...a) => num('arc', ...a.filter(v => typeof v !== 'boolean')),   // last arg: anticlockwise flag
    arcTo: (...a) => num('arcTo', ...a),
    ellipse: (...a) => num('ellipse', ...a.filter(v => typeof v !== 'boolean')),
    rect: (...a) => num('rect', ...a),
    roundRect: (...a) => num('roundRect', ...a.filter(v => typeof v === 'number')),
    translate: (...a) => num('translate', ...a),
    scale: (...a) => num('scale', ...a),
    rotate: (...a) => num('rotate', ...a),
    measureText: (t) => ({ width: String(t).length * 6 }),
    fillText: (t, x, y) => num('fillText', x, y),
    strokeText: (t, x, y) => num('strokeText', x, y),
    createRadialGradient: (...a) => {
      num('createRadialGradient', ...a);
      return { addColorStop: (o, c) => { num('addColorStop', o); if (!/^(#|rgba?\()/.test(String(c))) throw new Error(`bad colour: ${c}`); } };
    },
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

// --- real horizon from a synthetic DEM (exercises the true data shape) ---
const { computeHorizon } = await import('../js/horizon.js');
const geo = await import('../js/geo.js');
const LAT = 62.5, LON = 7.7, maxDist = 50000;
const demStore = {
  trySample: (lat, lon) => 600
    + 900 * Math.sin(lat * 190) * Math.cos(lon * 150)
    + 350 * Math.sin(lat * 520 + lon * 400),
  ensure: async () => {},
  sample: async (la, lo) => demStore.trySample(la, lo),
};
const horizon = await computeHorizon(demStore, LAT, LON, maxDist, { fast: true });
assert(horizon.ridges.length > 0, 'synthetic terrain produced no ridge contours');
assert(horizon.profStart[horizon.n] > horizon.n, 'profiles are suspiciously empty');

const peaks = [];
for (let k = 0; k < 40; k++) {
  const az = k * 9;
  peaks.push({
    id: k, name: k % 3 ? `Peak ${k}` : null, az,
    angle: horizon.skyline[Math.round(az / horizon.azStep) % horizon.n],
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
const settings = { showLabels: true, showRidges: true, showInstruments: true, showSun: true, maxDist };

// A real sun layer for the same day and place, so its drawing path is
// exercised: track, hour ticks, horizon crossings and the disc.
const { sunPath, terrainSunEvents, sunPosition } = await import('../js/sun.js');
const SUN_DAY = new Date('2026-09-15T12:00:00Z');
const sun = {
  day: SUN_DAY,
  path: sunPath(SUN_DAY, LAT, LON, horizon, 10),
  events: terrainSunEvents(SUN_DAY, LAT, LON, horizon),
  position: sunPosition(SUN_DAY, LAT, LON),
};
const renderer = new Renderer(canvas);
renderer.setHorizon(horizon);
renderer.setPeaks(peaks);
renderer.setSun(sun);

// A handful of the user's own points, at a mix of distances and kinds.
const { POI_KINDS } = await import('../js/poi.js');
const pois = [];
for (let k = 0; k < 14; k++) {
  const az = 150 + k * 7;
  pois.push({
    id: 'poi_' + k,
    lat: LAT + 0.01 * Math.cos(k), lon: LON + 0.01 * Math.sin(k),
    elev: 900 + k * 40,
    title: k % 4 === 0 ? 'A rather long point name here' : `Point ${k}`,
    note: k % 3 === 0 ? 'Something worth remembering' : '',
    kind: POI_KINDS[k % POI_KINDS.length].id,
    az, angle: horizon.skyline[Math.round(az / horizon.azStep) % horizon.n] * 0.8,
    dist: 2000 + k * 1500, visible: true,
  });
}
renderer.setPois(pois);

// Towns and names on the water, one of every kind, some on top of each other.
const { PLACE_KINDS } = await import('../js/placenames.js');
const places = Object.keys(PLACE_KINDS).flatMap((kind, k) => [0, 1].map(j => ({
  id: `n${k}_${j}`, kind, name: j ? `${kind} ${k} with a longer name` : `${kind[0].toUpperCase()}${kind.slice(1)} ${k}`,
  group: PLACE_KINDS[kind].group, rank: PLACE_KINDS[kind].rank, water: !!PLACE_KINDS[kind].water,
  lat: LAT + 0.02 * Math.cos(k + j), lon: LON + 0.02 * Math.sin(k + j),
  az: 120 + k * 11 + j * 2, angle: -1.5 + j * 0.2, dist: 2500 + k * 3000, visible: true,
})));
renderer.setPlaces(places);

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
        // A name stands straight above (or, up in a corner, below) its summit: its leader is vertical.
        if (hit.box) assert(Math.abs(hit.box.x + hit.box.w / 2 - hit.x) < 1e-6, `${label}: a summit's name pushed aside`);
      }
      for (const hit of out.placeHits ?? []) {
        if (hit.box) assert(Math.abs(hit.box.x + hit.box.w / 2 - hit.x) < 1e-6, `${label}: a place's name pushed aside`);
      }
      for (const hit of out.poiHits ?? []) {
        assert(Number.isFinite(hit.x) && Number.isFinite(hit.y), `${label}: bad point hit position`);
      }
    }
  }
  ok(true, `${label} — ar + virtual, three zoom levels, every name straight over its summit or place`);
}

console.log('renderer.js — the sun layer at every hour of the day');
{
  for (let hour = 0; hour < 24; hour += 3) {
    const t = new Date(SUN_DAY); t.setHours(hour, 0, 0, 0);
    renderer.setSun({ ...sun, position: sunPosition(t, LAT, LON) });
    for (const mode of ['ar', 'virtual']) {
      const out = renderer.render({ basis: basisFor(190, 12, 0), focal: 680, mode, settings });
      assert(Number.isFinite(out.heading), `sun hour ${hour}: bad readout`);
    }
  }
  ok(true, 'sun track, crossings and disc drew cleanly at every hour, lit and unlit');
  renderer.setSun(sun);

// A handful of the user's own points, at a mix of distances and kinds.
const { POI_KINDS } = await import('../js/poi.js');
const pois = [];
for (let k = 0; k < 14; k++) {
  const az = 150 + k * 7;
  pois.push({
    id: 'poi_' + k,
    lat: LAT + 0.01 * Math.cos(k), lon: LON + 0.01 * Math.sin(k),
    elev: 900 + k * 40,
    title: k % 4 === 0 ? 'A rather long point name here' : `Point ${k}`,
    note: k % 3 === 0 ? 'Something worth remembering' : '',
    kind: POI_KINDS[k % POI_KINDS.length].id,
    az, angle: horizon.skyline[Math.round(az / horizon.azStep) % horizon.n] * 0.8,
    dist: 2000 + k * 1500, visible: true,
  });
}
renderer.setPois(pois);
}

console.log('renderer.js — the user\'s own points');
{
  const out = renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'ar', settings });
  ok(out.poiHits.length > 0, `points are hit-testable on screen (${out.poiHits.length} in view)`);

  renderer.selectedPoiId = pois[3].id;
  renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'ar', settings });
  ok(true, 'a selected point draws its filled chip');
  renderer.selectedPoiId = null;

  renderer.placing = true;
  renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'virtual', settings });
  ok(true, 'the armed placing reticle draws');
  renderer.placing = false;

  // Live traffic: aircraft of every kind, ships moving both ways, one
  // emergency, one hidden — all must draw, with hit targets for the visible.
  {
    const { placeTraffic } = await import('../js/traffic.js');
    const mk = (kind, dist, az, alt, extra = {}) => {
      const p = geo.destPoint(LAT, LON, dist, az);
      return { kind, id: `${kind}:${dist}:${az}`, lat: p.lat, lon: p.lon, alt, speed: 120, track: (az + 90) % 360,
        at: Date.now(), callsign: 'TEST1', name: 'MS TEST', mmsi: 1, hex: 'abc123', ...extra };
    };
    const items = [
      mk('aircraft', 20000, 175, 9000),
      mk('aircraft', 15000, 185, 4000, { category: 'A7', speed: 0 }),
      mk('aircraft', 9000, 180, 2500, { emergency: 'general' }),
      mk('aircraft', 9000, 182, null, { ground: true, speed: 4 }),
      mk('vessel', 6000, 178, 0, { track: 270 }),
      mk('vessel', 7000, 186, 0, { speed: 0 }),
      mk('aircraft', 30000, 180, 50),                       // low and far: behind the hills
    ];
    renderer.traffic = placeTraffic(items, horizon, Date.now(), () => 0);
    renderer.selectedTrafficId = renderer.traffic[0]?.id;
    for (const mode of ['virtual', 'ar']) {
      const r = renderer.render({ basis: basisFor(180, 12, 0), focal: 680, mode, settings });
      ok(Array.isArray(r.trafficHits) && r.trafficHits.length >= 4, `${mode}: ${r.trafficHits.length} traffic targets drawn and hittable`);
    }
    ok(renderer.traffic.some(t => t.hidden), 'one of them is behind the terrain, and still draws (as an outline)');

    // "Hide those out of sight": the one behind the terrain leaves the view —
    // no target, no side note — unless it is the one you chose.
    const placedTraffic = renderer.traffic;
    renderer.traffic = placedTraffic.map((t, i) => ({ ...t, hidden: i === 1 }));
    renderer.selectedTrafficId = null;
    const lost = renderer.traffic[1];
    const view = (extra, az = 180) => renderer.render({ basis: basisFor(az, 12, 0), focal: 680, mode: 'ar', settings: { ...settings, showTrafficEdges: true, ...extra } });
    const shown = view({}), hid = view({ hideTrafficOutOfSight: true });
    ok(shown.trafficHits.some(t => t.item.id === lost.id) && !hid.trafficHits.some(t => t.item.id === lost.id) &&
       hid.trafficHits.length === shown.trafficHits.length - 1, `hide those out of sight: the hidden one leaves the view, the other ${hid.trafficHits.length} stay`);
    renderer.traffic = renderer.traffic.slice(0, 3);          // few enough that all get a side note
    const behind = view({ hideTrafficOutOfSight: true }, 0), behindAll = view({}, 0);
    ok(behindAll.trafficEdgeHits.some(t => t.item.id === lost.id) && !behind.trafficEdgeHits.some(t => t.item.id === lost.id),
      'and gets no side note when out of the frame');
    renderer.selectedTrafficId = lost.id;
    ok(view({ hideTrafficOutOfSight: true }).trafficHits.some(t => t.item.id === lost.id), 'unless it is the one you chose');
    renderer.traffic = [];
    renderer.selectedTrafficId = null;
  }

  // Trails: a plane that swept round from behind the viewer, so part of its
  // line is behind the camera, and a ship whose wake ran in behind a hill.
  {
    const { placeTraffic } = await import('../js/traffic.js');
    const now = Date.now();
    const p0 = geo.destPoint(LAT, LON, 20000, 175);
    const plane = { kind: 'aircraft', id: 'a:trail', lat: p0.lat, lon: p0.lon, alt: 9000, speed: 230, track: 90, at: now, hex: 'abc' };
    const sweep = [20, 90, 140, 160, 170].map(az => ({ ...geo.destPoint(LAT, LON, 20000, az), alt: 9000, at: now - 60000 }));
    const s0 = geo.destPoint(LAT, LON, 30000, 180);
    const ship = { kind: 'vessel', id: 'v:trail', lat: s0.lat, lon: s0.lon, alt: 0, speed: 6, track: 270, at: now, mmsi: 2 };
    const wake = [190, 186, 183].map(az => ({ ...geo.destPoint(LAT, LON, 30000, az), alt: null, at: now - 300000 }));
    renderer.traffic = placeTraffic([plane, ship], horizon, now, () => 0, (id) => (id === 'a:trail' ? sweep : wake));
    renderer.selectedTrafficId = 'a:trail';
    ok(renderer.traffic.every(t => t.trail?.length), 'both carry their trails into the renderer');
    for (const mode of ['virtual', 'ar']) {
      const before = calls;
      renderer.render({ basis: basisFor(180, 10, 0), focal: 680, mode, settings });
      ok(calls > before, `${mode}: trails draw, broken where they pass behind the camera`);
    }
    renderer.traffic = [];
    renderer.selectedTrafficId = null;
  }

  // Pointers at the edge to traffic out of the frame.
  {
    const { placeTraffic } = await import('../js/traffic.js');
    const { edgeSpot } = await import('../js/renderer.js');
    const box = { left: 12, right: 324, top: 96, bottom: 638 }, W = 390, H = 844;
    let e = edgeSpot(1, 0, 0.5, box, W, H);
    ok(Math.abs(e.x - box.right) < 1e-9 && e.dx > 0.99, 'something off to the right is pointed at from the right edge');
    e = edgeSpot(-1, 0.2, 0.5, box, W, H);
    ok(Math.abs(e.x - box.left) < 1e-9 && e.dy < 0, 'up and to the left: left edge, pointing a little up');
    e = edgeSpot(0.05, 1, 0.3, box, W, H);
    ok(Math.abs(e.y - box.top) < 1e-9, 'high above: the top edge');
    e = edgeSpot(0.2, 0.1, -0.9, box, W, H);
    ok(Math.abs(e.x - box.right) < 1e-9, 'behind and a little to the right: turn right, so the right edge');
    e = edgeSpot(0, 0, -1, box, W, H);
    ok(Math.abs(e.x - box.right) < 1e-9 || Math.abs(e.x - box.left) < 1e-9, 'straight behind still picks a side');

    const now = Date.now();
    const at = (az, dist, alt, id, kind = 'aircraft') => {
      const p = geo.destPoint(LAT, LON, dist, az);
      return { kind, id, lat: p.lat, lon: p.lon, alt, speed: kind === 'vessel' ? 5 : 200, track: 90, at: now,
        hex: id.slice(2), callsign: id.slice(2).toUpperCase(), name: kind === 'vessel' ? 'MS TEST' : undefined, mmsi: 1 };
    };
    const items = [
      at(180, 20000, 6000, 'a:front'),                 // in the frame (looking south)
      at(250, 15000, 3000, 'a:west'), at(110, 18000, 4000, 'a:east'), at(10, 8000, 9000, 'a:behind'),
      at(300, 9000, 2000, 'a:nw'), at(60, 12000, 2500, 'a:ne'), at(330, 25000, 8000, 'a:far'),
      at(200, 4000, 0, 'v:ship', 'vessel'), at(90, 40000, 10000, 'a:seven'),
    ];
    renderer.traffic = placeTraffic(items, horizon, now, () => 0);
    const settingsOn = { ...settings, showTrafficEdges: true };
    const r = renderer.render({ basis: basisFor(180, 12, 0), focal: 680, mode: 'ar', settings: settingsOn });
    const ids = r.trafficEdgeHits.map(h => h.item.id);
    ok(!ids.includes('a:front'), 'what is in the frame gets its icon, not a pointer');
    ok(r.trafficEdgeHits.length > 0 && r.trafficEdgeHits.length <= 6, `a handful of pointers at most (${r.trafficEdgeHits.length})`);
    ok(ids.includes('a:behind'), 'even something behind you is pointed at');
    const rects = r.trafficEdgeHits.map(h => h.rect);
    ok(rects.every(q => q.x >= 0 && q.y >= 90 && q.x + q.w <= W - 60 && q.y + q.h <= H - 200),
      'all clear of the readout, the buttons, the compass map and the dock');
    ok(rects.every((a, i) => rects.every((b, j) => i === j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)),
      'and never on top of each other');
    const near = [...r.trafficEdgeHits].map(h => h.item.dist);
    ok(near.length < 2 || near[0] <= Math.max(...near.slice(1)), 'nearest first');
    renderer.selectedTrafficId = 'a:far';
    const r2 = renderer.render({ basis: basisFor(180, 12, 0), focal: 680, mode: 'ar', settings: settingsOn });
    eq(r2.trafficEdgeHits[0]?.item.id, 'a:far', 'the chosen one is always pointed at, first');
    const r3 = renderer.render({ basis: basisFor(180, 12, 0), focal: 680, mode: 'ar', settings: { ...settings, showTrafficEdges: false } });
    eq(r3.trafficEdgeHits.length, 0, 'switched off, there are none');

    // Side notes give way to names already on screen; the chosen one does not.
    renderer.selectedTrafficId = null;
    const basis = basisFor(180, 12, 0);
    const free = renderer._drawTrafficEdges(renderer.ctx, basis, 680, W, H, []);
    const leftIds = free.filter(h => h.rect.x < W / 2).map(h => h.item.id);
    ok(leftIds.length > 0, `with nothing in the way, some notes sit on the left edge (${leftIds.join(', ')})`);
    const column = { x: 0, y: 0, w: W / 2 - 10, h: H };          // say a column of summit names
    const giving = renderer._drawTrafficEdges(renderer.ctx, basis, 680, W, H, [column]);
    ok(giving.every(h => h.rect.x >= column.x + column.w), 'with names down the left, no note covers them');
    ok(giving.length > 0, `the notes on the right are untouched (${giving.length})`);
    renderer.selectedTrafficId = leftIds[0];
    const chosen = renderer._drawTrafficEdges(renderer.ctx, basis, 680, W, H, [column]);
    eq(chosen[0]?.item.id, leftIds[0], 'the chosen one is still pointed at, over the names');
    renderer.selectedTrafficId = null;

    // Side notes for names: summits, islands, towns and your points out of view.
    const named = (az, dist, extra) => ({ az, angle: 1.5, dist, ...extra });
    const savedPeaks = renderer.peaks, savedPlaces = renderer.places, savedPois = renderer.pois;
    renderer.peaks = [
      named(170, 9000, { id: 'p:front', name: 'Framfjellet', kind: 'peak', ele: 1200 }),       // in the frame
      named(20, 12000, { id: 'p:high', name: 'Høgtind', kind: 'peak', ele: 1900 }),
      named(80, 6000, { id: 'p:low', name: 'Lågfjellet', kind: 'peak', ele: 900 }),
      named(300, 3000, { id: 'p:hill', name: 'Haugen', kind: 'hill', ele: 300 }),
    ];
    renderer.places = [
      named(250, 14000, { id: 'l:isle', name: 'Storøya', kind: 'island', isle: { main: true } }),
      named(120, 22000, { id: 'l:town', name: 'Fjordvik', kind: 'town' }),
      named(330, 5000, { id: 'l:fjord', name: 'Langfjorden', kind: 'fjord' }),
    ];
    renderer.pois = [named(45, 2000, { id: 'o:hut', title: 'The hut', visible: true })];
    const names = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showTrafficEdges: false, showNameEdges: true } });
    const nids = names.nameEdgeHits.map(n => n.id);
    ok(!nids.includes('p:front'), 'a summit in the frame has its name, not a side note');
    eq(nids[0], 'o:hut', 'your own point first');
    // Best first: your points, summits highest first, the main islands and towns, the water, small tops.
    // One that finds no room on its edge is left out; the order of the rest holds.
    const best = ['o:hut', 'p:high', 'p:low', 'l:isle', 'l:town', 'l:fjord', 'p:hill'];
    ok(nids.length >= 5 && nids.every((id, i) => i === 0 || best.indexOf(id) > best.indexOf(nids[i - 1])),
      `then the summits, the highest first, the main islands and towns, the water, small tops last (${nids.join(', ')})`);
    ok(names.nameEdgeHits.every(n => n.kind && n.item && n.rect), 'each a tap target that knows what it points at');
    const offNames = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showNameEdges: false } });
    eq(offNames.nameEdgeHits.length, 0, 'switched off, there are none');
    const noPeaks = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showNameEdges: true, showLabels: false } });
    ok(!noPeaks.nameEdgeHits.some(n => n.kind === 'peak'), 'with the peaks switched off, no summit is pointed at');
    renderer.selectedPlaceId = 'l:fjord';
    const chosenName = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showNameEdges: true } });
    eq(chosenName.nameEdgeHits[0]?.id, 'l:fjord', 'the chosen one first');
    renderer.selectedPlaceId = null;
    // Both kinds at once share the edges: never on top of each other.
    const both = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showTrafficEdges: true, showNameEdges: true } });
    const all = [...both.trafficEdgeHits, ...both.nameEdgeHits].map(h => h.rect);
    ok(both.trafficEdgeHits.length > 0 && both.nameEdgeHits.length > 0, `aircraft and names both (${both.trafficEdgeHits.length} + ${both.nameEdgeHits.length})`);
    ok(all.every((a, i) => all.every((b, j) => i === j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)),
      'sharing the edges, none on top of another');
    // None covers the crosshair; with the tag on, none covers the room beside it where the tag stands.
    const { aimZone } = await import('../js/renderer.js');
    const CW = canvas.clientWidth, CH = canvas.clientHeight;
    const clearOf = (rs, z) => rs.every(a => a.x + a.w <= z.x || z.x + z.w <= a.x || a.y + a.h <= z.y || z.y + z.h <= a.y);
    for (const showTag of [false, true]) {
      const rr = renderer.render({ basis, focal: 680, mode: 'ar', settings: { ...settings, showTrafficEdges: true, showNameEdges: true, showTag } });
      const rs = [...rr.trafficEdgeHits, ...rr.nameEdgeHits].map(h => h.rect);
      ok(rs.length >= 6 && clearOf(rs, aimZone(CW, CH, showTag)),
        `${showTag ? 'the tag on: none where the tag stands, beside the crosshair' : 'none over the crosshair'} (${rs.length} notes)`);
    }
    const ring = aimZone(CW, CH, false), wide = aimZone(CW, CH, true);
    ok(wide.x <= ring.x && wide.y <= ring.y && wide.x + wide.w >= ring.x + ring.w && wide.y + wide.h >= ring.y + ring.h,
      'the room for the tag takes in the crosshair');
    ok(wide.y <= CH / 2 - 15 && wide.y + wide.h >= CH / 2 - 15 + 52 && wide.x <= CW / 2 - 22 - 120 && wide.x + wide.w >= CW / 2 + 22 + 120,
      'and a two-line tag on either side of it');
    renderer.peaks = savedPeaks; renderer.places = savedPlaces; renderer.pois = savedPois;
    renderer.traffic = [];

    // Names stand straight over what they name, even out by the buttons:
    // never pushed aside onto a slanting leader.
    {
      const saved = [renderer.peaks, renderer.places];
      renderer.peaks = [
        { id: 'e:right', name: 'Kanttind', kind: 'peak', ele: 1500, az: 194, angle: 1.5, dist: 8000 },   // under the buttons
        { id: 'e:left', name: 'Venstrefjellet', kind: 'peak', ele: 1400, az: 167, angle: 1.5, dist: 9000 },
        { id: 'e:mid', name: 'Midtre', kind: 'peak', ele: 1300, az: 180, angle: 1.5, dist: 7000 },
        { id: 'e:off', name: 'Utafor', kind: 'peak', ele: 1200, az: 199, angle: 1.5, dist: 7000 },       // just out of the frame
      ];
      renderer.places = [{ id: 'e:town', name: 'Kantvika', kind: 'town', az: 193.5, angle: -0.6, dist: 9000 }];
      const rr = renderer.render({ basis: basisFor(180, 0, 0), focal: 680, mode: 'ar', settings: { ...settings, showNameEdges: false } });
      const byId = Object.fromEntries(rr.peakHits.map(hh => [hh.peak.id, hh]));
      const right = byId['e:right'], left = byId['e:left'];
      ok(right?.box && right.x > canvas.clientWidth - 66 && Math.abs(right.box.x + right.box.w / 2 - right.x) < 1e-6 && right.box.y + right.box.h < right.y,
        `a summit out under the buttons keeps its name straight above it (at ${right?.x.toFixed(0)} px)`);
      ok(left?.box && left.box.x < 8 && Math.abs(left.box.x + left.box.w / 2 - left.x) < 1e-6,
        'one by the left edge too, its name running off the edge rather than aside');
      ok(!byId['e:off'], 'a summit just out of the frame gets no name in the view');
      const town = rr.placeHits.find(hh => hh.place.id === 'e:town');
      ok(town?.box && Math.abs(town.box.x + town.box.w / 2 - town.x) < 1e-6, 'a town out by the buttons: its name straight over its dot');
      renderer.peaks = saved[0]; renderer.places = saved[1];
    }
  }

  // The line itself: breaks, dashes, halos under lines, fading to the tail.
  {
    const { strokeTrail } = await import('../js/mapmarks.js');
    const log = [];
    const colour = (st) => (typeof st === 'string' ? st : st.stops.at(-1));   // a gradient: its head end
    const rec = {
      beginPath() {}, moveTo() {}, lineTo() {}, save() {}, restore() {},
      createLinearGradient() { const g = { stops: [], addColorStop(_, c) { g.stops.push(c); } }; return g; },
      setLineDash(d) { log.push(['dash', d.length > 0]); },
      stroke() { log.push(['stroke', colour(this.strokeStyle), this.lineWidth, this.strokeStyle]); },
    };
    const P = (x, y, hidden = false) => ({ x, y, hidden });
    const runs = strokeTrail(rec, [P(0, 0), P(10, 0), null, P(30, 0), P(40, 0), P(50, 0, true), P(60, 0, true)],
      { rgb: '1,2,3', top: 1, width: 1.5, maxJump: 100 });
    eq(runs, 3, 'a gap behind the camera and a hidden stretch split the line into three runs');
    const strokes = log.filter(l => l[0] === 'stroke');
    const firstLine = strokes.findIndex(l => l[1].startsWith('rgba(1,2,3'));
    ok(firstLine > 0 && strokes.slice(0, firstLine).every(l => l[1].startsWith('rgba(8,10,13')),
      'every dark halo goes down before any line, so runs join without a seam');
    ok(log.some(l => l[0] === 'dash' && l[1]), 'the hidden stretch is dashed');
    const alpha = (c) => parseFloat(c.split(',')[3]);
    const lines = strokes.filter(l => l[1].startsWith('rgba(1,2,3'));
    const alphas = lines.map(l => alpha(l[1]));
    ok(alphas[0] < alphas[1], `faint at the tail, firmer towards the head (${alphas.map(a => a.toFixed(2)).join(' → ')})`);
    const g = lines[0][3];
    ok(g.stops && alpha(g.stops[0]) < alpha(g.stops[1]), 'and smoothly along each stretch, not in steps');
    eq(strokeTrail(rec, [P(0, 0), P(500, 0)], { rgb: '1,2,3', maxJump: 100 }), 0, 'a jump across the screen is not drawn');
    eq(strokeTrail(rec, [P(0, 0)], { rgb: '1,2,3' }), 0, 'one point is not a line');
  }

  // A card open on bare skyline rings the spot it is about.
  const at = out.center;
  renderer.focus = { az: at.az, angle: at.angle, kind: 'ridge' };
  renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'virtual', settings });
  renderer.focus = { az: 0, angle: -80, kind: 'ridge' };      // far out of view: nothing to draw
  renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'ar', settings });
  ok(true, 'the focus ring for an open skyline card draws, in and out of view');
  renderer.focus = null;

  renderer.setPois([]);
  const none = renderer.render({ basis: basisFor(180, 8, 0), focal: 680, mode: 'ar', settings });
  ok(none.poiHits.length === 0, 'and with no points there is nothing to hit');
  renderer.setPois(pois);
}

console.log('renderer.js — trails and roads on the ground');
{
  // Ways as ways.js drapes them: a direction, a distance and "in sight" per point.
  const way = (kind, grade, pts) => ({
    kind, grade, name: kind,
    dir: new Float32Array(pts.flatMap(([az, el]) => { const d = dirFromAzEl(az, el); return [d.x, d.y, d.z]; })),
    dist: new Float32Array(pts.map(p => p[2])),
    vis: new Uint8Array(pts.map(p => (p[3] === false ? 0 : 1))),
  });
  const ways = [
    way('trail', 2, [[170, -2, 600], [175, -1.5, 900], [180, -1, 1400], [185, -0.6, 2500], [190, -0.4, 3500]]),
    way('road', 0, [[160, -4, 300], [170, -3, 500], [180, -2.5, 700, false], [190, -2, 800], [200, -1.8, 900]]),
    way('track', 2, [[20, -2, 500], [30, -2, 600]]),                       // behind you
  ];
  renderer.setWays(ways);
  for (const mode of ['ar', 'virtual']) renderer.render({ basis: basisFor(180, 0, 0), focal: 680, mode, settings });
  ok(true, 'they draw in both views, without a NaN');
  const log = [];
  let dash = [];
  const rec = {
    save() {}, restore() {}, beginPath() { log.push(['begin']); },
    moveTo(x, y) { log.push(['move', x, y]); }, lineTo(x, y) { log.push(['line', x, y]); },
    setLineDash(d) { dash = d; },
    stroke() { log.push(['stroke', this.strokeStyle, this.lineWidth, dash.length > 0]); },
  };
  renderer._drawWays(rec, basisFor(180, 0, 0), 680, 390, 780);
  const strokes = log.filter(l => l[0] === 'stroke');
  const firstLine = strokes.findIndex(l => !l[1].startsWith('rgba(14,12,10'));
  ok(firstLine > 0 && strokes.slice(0, firstLine).every(l => l[1].startsWith('rgba(14,12,10')), 'every dark edge goes down before any line');
  const lines = strokes.slice(firstLine);
  const trail = lines.filter(l => l[1].startsWith('rgba(236,70,56')), road = lines.filter(l => l[1].startsWith('rgba(255,211,77'));
  ok(trail.length >= 2 && trail.every(l => l[3]), `the trail red and dashed, in ${trail.length} distance bands`);
  ok(road.length >= 1 && road.every(l => !l[3]), 'the main road yellow and solid');
  const widths = trail.map(l => l[2]);
  ok(Math.max(...widths) > Math.min(...widths), `narrower further off (${widths.join(', ')})`);
  ok(!lines.some(l => l[1].startsWith('rgba(214,140,70')), 'the track behind you is not drawn');
  const moves = log.filter(l => l[0] === 'move').length;
  ok(moves >= 4, `the road breaks where it is out of sight (${moves} starts in all)`);
  renderer.setWays([]);
}

console.log('renderer.js — instruments can be switched off');
{
  renderer.render({ basis: basisFor(0, 0, 0), focal: 680, mode: 'ar',
    settings: { showLabels: false, showRidges: false, showInstruments: false, showSun: false, maxDist } });
  ok(true, 'labels/ridges/instruments/sun off still renders');
}

console.log('renderer.js — survives an empty horizon');
{
  const r2 = new Renderer(canvas);
  r2.setPeaks([]);
  r2.setSun(sun);                 // a sun with no terrain under it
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

ok(pathsDrawn > 0, `kind icons were drawn from shared vector paths (${pathsDrawn} paths)`);

console.log(`\nRENDER SMOKE: ${pass} scenarios OK, ${calls} draw calls checked`);
