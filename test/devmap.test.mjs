// Developer map tests: the projection, zooming about a point, which tiles
// cover the screen, the shading, and the gestures (with a fake canvas).
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;

const M = await import('../js/devmap.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (got ${typeof a === 'number' ? a.toFixed(4) : a}, want ${b}±${tol})`);
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)})`);

const W = 390, H = 760;

console.log('devmap.js — projection');
{
  for (const [lat, lon] of [[62.5675, 7.687], [-33.86, 151.21], [69.65, -179.9], [0, 0]]) {
    for (const z of [3, 9.4, 13, 16]) {
      const p = M.worldPx(lat, lon, z);
      const q = M.fromWorldPx(p.x, p.y, z);
      ok(Math.abs(q.lat - lat) < 1e-9 && Math.abs(q.lon - lon) < 1e-9, `round trip ${lat}, ${lon} at zoom ${z}`);
    }
  }
  const view = { center: { lat: 62.5, lon: 7.7 }, zoom: 10.3 };
  const c = M.toScreen(view, 62.5, 7.7, W, H);
  ok(Math.abs(c.x - W / 2) < 1e-6 && Math.abs(c.y - H / 2) < 1e-6, 'the centre of the view is the middle of the screen');
  const g = M.fromScreen(view, 40, 610, W, H);
  const s = M.toScreen(view, g.lat, g.lon, W, H);
  ok(Math.abs(s.x - 40) < 1e-6 && Math.abs(s.y - 610) < 1e-6, 'screen → ground → screen lands on the same pixel');
  const north = M.toScreen(view, 62.6, 7.7, W, H), east = M.toScreen(view, 62.5, 7.8, W, H);
  ok(north.y < H / 2 && Math.abs(north.x - W / 2) < 1e-6 && east.x > W / 2, 'north is up, east is right');
  const wrap = M.toScreen({ center: { lat: 65, lon: 179.95 }, zoom: 8 }, 65, -179.95, W, H);
  ok(wrap.x > W / 2 && wrap.x < W, 'across the date line the map wraps instead of jumping round the world');
  near(M.metresPerPx(0, 0), 156543.03, 0.01, 'zoom 0 on the equator: 156.5 km a pixel');
  near(M.metresPerPx(60, 10), 156543.03392 * 0.5 / 1024, 1e-6, 'and half that per pixel at 60° north, divided by 2^zoom');
}

console.log('devmap.js — moving and zooming');
{
  const view = { center: { lat: 62.5, lon: 7.7 }, zoom: 9 };
  const under = M.fromScreen(view, 100, 200, W, H);
  const panned = M.panBy(view, 60, -25);
  const s = M.toScreen(panned, under.lat, under.lon, W, H);
  ok(Math.abs(s.x - 160) < 1e-6 && Math.abs(s.y - 175) < 1e-6, 'a drag carries the ground with the finger');
  eq(panned.zoom, 9, 'and leaves the zoom alone');

  const anchor = M.fromScreen(view, 300, 120, W, H);
  for (const z of [5.5, 12.25, 15]) {
    const v = M.zoomAbout(view, z, 300, 120, W, H);
    const a = M.toScreen(v, anchor.lat, anchor.lon, W, H);
    ok(Math.abs(a.x - 300) < 1e-6 && Math.abs(a.y - 120) < 1e-6, `zooming to ${z} keeps the ground under the fingers in place`);
  }
  eq(M.zoomAbout(view, 40, 0, 0, W, H).zoom, M.MAX_ZOOM, `zoom stops at ${M.MAX_ZOOM}`);
  eq(M.zoomAbout(view, -4, 0, 0, W, H).zoom, M.MIN_ZOOM, `and at ${M.MIN_ZOOM} going out`);

  const z = M.zoomToFit(62.5, 50000, 390);
  near((2 * 50000) / M.metresPerPx(62.5, z), 390, 1e-6, 'zoom-to-fit puts a 50 km radius across the screen');
}

console.log('devmap.js — framing you and an aircraft together');
{
  const you = { lat: 62.5671, lon: 7.6866 }, plane = { lat: 62.95, lon: 8.55 };
  const pad = { top: 110, right: 96, bottom: 260, left: 46 };
  const v = M.frameView([you, plane], W, H, { pad, maxZoom: 13 });
  const a = M.toScreen(v, you.lat, you.lon, W, H), b = M.toScreen(v, plane.lat, plane.lon, W, H);
  const inside = (p) => p.x >= pad.left - 1e-6 && p.x <= W - pad.right + 1e-6 && p.y >= pad.top - 1e-6 && p.y <= H - pad.bottom + 1e-6;
  ok(inside(a) && inside(b), 'both land in the part of the map nothing covers');
  ok(Math.abs(a.x - pad.left) < 1e-6 || Math.abs(b.x - (W - pad.right)) < 1e-6 || Math.abs(a.y - (H - pad.bottom)) < 1e-6 || Math.abs(b.y - pad.top) < 1e-6,
    'as close as that allows: the pair touches the edge of that part');
  const close = M.frameView([you, { lat: you.lat + 0.001, lon: you.lon }], W, H, { pad, maxZoom: 12 });
  eq(close.zoom, 12, 'a ship a hundred metres off does not zoom in past the cap');
  const one = M.frameView([you, you], W, H, { pad, maxZoom: 11 });
  const c = M.toScreen(one, you.lat, you.lon, W, H);
  ok(Math.abs(c.x - (pad.left + (W - pad.left - pad.right) / 2)) < 1e-6 && Math.abs(c.y - (pad.top + (H - pad.top - pad.bottom) / 2)) < 1e-6,
    'a single point sits in the middle of the uncovered part, not of the screen');
  const dl = M.frameView([{ lat: 10, lon: 179.5 }, { lat: 10, lon: -179.5 }], W, H, { pad });
  ok(dl.zoom > 5, `across the dateline it takes the short way round (zoom ${dl.zoom.toFixed(1)})`);
}

console.log('devmap.js — following: frame again only when it reaches an edge');
{
  const pad = { top: 110, right: 96, bottom: 260, left: 46 };
  ok(!M.outsideBox({ x: 200, y: 300 }, W, H, pad), 'inside the clear part: nothing to do');
  ok(M.outsideBox({ x: 200, y: H - pad.bottom + 1 }, W, H, pad), 'under the card: outside');
  ok(M.outsideBox({ x: pad.left - 1, y: 300 }, W, H, pad) && M.outsideBox({ x: 200, y: pad.top - 1 }, W, H, pad), 'past the left or under the search bar: outside');
  const you = { lat: 62.5671, lon: 7.6866 }, plane = { lat: 62.95, lon: 8.55 };
  const tight = M.frameView([you, plane], W, H, { pad });
  const loose = M.frameView([you, plane], W, H, { pad, slack: 0.35 });
  near(tight.zoom - loose.zoom, 0.35, 1e-9, 'slack frames a little wider, leaving room to move into');
  const a = M.toScreen(loose, plane.lat, plane.lon, W, H), b = M.toScreen(loose, you.lat, you.lon, W, H);
  ok(!M.outsideBox(a, W, H, pad) && !M.outsideBox(b, W, H, pad), 'with both still inside');
  const capped = M.frameView([you, { lat: you.lat + 0.05, lon: you.lon }], W, H, { pad, maxZoom: 9 });
  eq(capped.zoom, 9, 'following never zooms in past the zoom in use');
}

console.log('devmap.js — tiles on screen');
{
  const view = { center: { lat: 62.5, lon: 7.7 }, zoom: 9.4 };
  const { z, tiles, scale } = M.visibleTiles(view, W, H);
  eq(z, 9, 'tiles come from the nearest whole zoom');
  near(scale, 2 ** 0.4, 1e-9, 'drawn a little larger to make up the fraction');
  const left = Math.min(...tiles.map(t => t.sx)), top = Math.min(...tiles.map(t => t.sy));
  const right = Math.max(...tiles.map(t => t.sx + t.size)), bottom = Math.max(...tiles.map(t => t.sy + t.size));
  ok(left <= 0 && top <= 0 && right >= W && bottom >= H, `${tiles.length} tiles cover the whole screen`);
  ok(tiles.every(t => t.x >= 0 && t.x < 2 ** z && t.y >= 0 && t.y < 2 ** z), 'every tile exists at that zoom');
  const deep = M.visibleTiles({ center: { lat: 62.5, lon: 7.7 }, zoom: 15.8 }, W, H);
  eq(deep.z, 13, 'past zoom 13 the finest tiles are enlarged instead');
  const wrap = M.visibleTiles({ center: { lat: 60, lon: 179.99 }, zoom: 4 }, W, H);
  ok(wrap.tiles.some(t => t.x === 0) && wrap.tiles.some(t => t.x === 15), 'at the date line tiles come from both ends of the world');
  const pole = M.visibleTiles({ center: { lat: 84.9, lon: 0 }, zoom: 3 }, W, H);
  ok(pole.tiles.every(t => t.y >= 0), 'no rows above the top of the world are asked for');
}

console.log('devmap.js — shading');
{
  eq(M.tintFor(0).join(), M.tintFor(-20).join(), 'sea level and below is water');
  const bright = (c) => c[0] + c[1] + c[2];
  ok(bright(M.tintFor(2200)) > bright(M.tintFor(1200)) && bright(M.tintFor(1200)) > bright(M.tintFor(150)),
    'higher ground is paler');
  const a = M.tintFor(999.9), b = M.tintFor(1000.1);
  ok(Math.abs(bright(a) - bright(b)) < 1, 'the tint has no steps between bands');

  // Above 2 300 m the tint is constant, so these compare shading alone.
  const N = M.TILE, mid = (128 * N + 128) * 4;
  const rowAt = (z) => Math.floor(M.worldPx(62, 8, z).y / N);
  const field = (fn) => { const e = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) e[y * N + x] = fn(x, y); return e; };
  const z12 = rowAt(12), rise = 0.25 * M.metresPerPx(62, 12);      // a 1-in-4 slope
  const flat = M.shadeTile(field(() => 3000), 12, z12);
  ok(flat[0] === flat[(N * N - 1) * 4] && flat[3] === 255, 'flat ground shades evenly, opaque');
  // Rising to the south-east, a slope faces north-west, into the light.
  const nw = M.shadeTile(field((x, y) => 3000 + (x + y) * rise), 12, z12);
  const se = M.shadeTile(field((x, y) => 3000 + (510 - x - y) * rise), 12, z12);
  ok(nw[mid] > flat[mid] + 10 && flat[mid] > se[mid] + 10, `slopes facing the north-west light are bright, the others dark (${se[mid]} < ${flat[mid]} < ${nw[mid]})`);
  ok(nw[(10 * N) * 4] === nw[(10 * N + 1) * 4] && nw[(10 * N + 255) * 4] === nw[(10 * N + 254) * 4] &&
     nw[10 * 4] === nw[(N + 10) * 4] && nw[((N - 1) * N + 10) * 4] === nw[((N - 2) * N + 10) * 4],
    'a slope shades the same right up to every tile edge, so tiles meet without a seam');
  const water = M.shadeTile(field(() => 0), 12, z12);
  eq(`${water[0]},${water[1]},${water[2]}`, M.tintFor(0).join(), 'water is water, unshaded');
  const nodata = M.shadeTile(field(() => NaN), 12, z12);
  ok(nodata[0] !== water[0] || nodata[2] !== water[2], 'and missing data is told apart from the sea');
  // A gentle 1-in-20 slope reads faintly close up. Zoomed far out, where a
  // pixel spans a kilometre, the relief is exaggerated so it still reads.
  const contrast = (z) => {
    const row = rowAt(z), r = 0.05 * M.metresPerPx(62, z);
    const lit = M.shadeTile(field((x, y) => 3000 + (x + y) * r), z, row);
    const dark = M.shadeTile(field((x, y) => 3000 + (510 - x - y) * r), z, row);
    return lit[mid] - dark[mid];
  };
  const near12 = contrast(12), far6 = contrast(6);
  ok(far6 > near12 * 3, `zoomed out, relief is exaggerated so mountains still read (${near12} → ${far6} levels of light and shade)`);

  const px = new Uint8ClampedArray([128, 0, 0, 255, 0, 0, 0, 255, 128, 100, 128, 255]);
  const m = M.decodeTerrarium(px, new Float32Array(3));
  near(m[0], 0, 1e-9, 'Terrarium 128,0,0 is sea level');
  eq(m[1], 0, 'the sea floor is lifted to the surface');
  near(m[2], 100.5, 1e-9, 'and 128,100,128 is 100.5 m');

  eq([0.7, 3, 1400, 2600, 76000].map(M.niceDistance).join(), '1,2,1000,2000,50000', 'scale bars land on 1, 2 and 5');
}

console.log('devmap.js — gestures (fake canvas)');
{
  const listeners = {};
  const classes = new Set();
  const canvas = {
    clientWidth: W, clientHeight: H, width: 0, height: 0,
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }),
    addEventListener: (type, f) => { listeners[type] = f; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
  };
  let clock = 1000;
  globalThis.performance = { now: () => clock };
  const raf = [];
  globalThis.requestAnimationFrame = (f) => { raf.push(f); return raf.length; };
  globalThis.cancelAnimationFrame = () => {};
  const flush = () => { const q = raf.splice(0); for (const f of q) f(clock); };
  const asked = [];
  const map = new M.DevMap(canvas, {
    tileUrl: (z, x, y) => `tile/${z}/${x}/${y}`,
    fetchImpl: async (url) => { asked.push(url); return { ok: false, status: 404 }; },
  });
  const markers = [];
  map.onMarker = (m) => markers.push(m);
  map.open({ center: { lat: 62.5, lon: 7.7 }, fitRadius: 50000 });
  ok(map.isOpen && map.view.zoom > 7 && map.view.zoom < 9, `opens on the viewpoint at a zoom that shows the view distance (${map.view.zoom.toFixed(2)})`);
  flush();                                       // the first frame asks for tiles
  ok(asked.length > 0 && asked.length <= 6, `tiles are asked for a few at a time (${asked.length})`);
  const mid = M.visibleTiles(map.view, W, H).tiles
    .sort((a, b) => Math.hypot(a.sx + a.size / 2 - W / 2, a.sy + a.size / 2 - H / 2) - Math.hypot(b.sx + b.size / 2 - W / 2, b.sy + b.size / 2 - H / 2))[0];
  eq(asked[0], `tile/${mid.z}/${mid.x}/${mid.y}`, 'the tile in the middle comes first');

  const ev = (id, x, y, extra = {}) => ({ pointerId: id, clientX: x, clientY: y, type: extra.type, preventDefault() {}, stopPropagation() {}, ...extra });
  const start = { ...map.view.center };
  const before = M.fromScreen(map.view, 200, 300, W, H);
  listeners.pointerdown(ev(1, 200, 300));
  listeners.pointermove(ev(1, 260, 340));
  listeners.pointerup(ev(1, 260, 340, { type: 'pointerup' }));
  const after = M.toScreen(map.view, before.lat, before.lon, W, H);
  ok(Math.abs(after.x - 260) < 1e-6 && Math.abs(after.y - 340) < 1e-6, 'one finger drags the map');
  eq(markers.length, 0, 'a drag drops no marker');
  ok(map.view.center.lat !== start.lat, 'the view moved');

  const z0 = map.view.zoom;
  const pinchAt = M.fromScreen(map.view, 195, 380, W, H);
  listeners.pointerdown(ev(1, 145, 380));
  listeners.pointerdown(ev(2, 245, 380));
  listeners.pointermove(ev(2, 245, 380));        // settle the pinch
  listeners.pointermove(ev(1, 95, 380));
  listeners.pointermove(ev(2, 295, 380));        // fingers twice as far apart
  near(map.view.zoom - z0, 1, 0.02, 'spreading two fingers to twice the distance zooms in one level');
  const still = M.toScreen(map.view, pinchAt.lat, pinchAt.lon, W, H);
  ok(Math.abs(still.x - 195) < 1 && Math.abs(still.y - 380) < 1, 'on the spot between the fingers');
  listeners.pointerup(ev(2, 295, 380, { type: 'pointerup' }));
  listeners.pointerup(ev(1, 95, 380, { type: 'pointerup' }));
  eq(markers.length, 0, 'and a pinch drops no marker');

  const z1 = map.view.zoom;
  const wheelAt = M.fromScreen(map.view, 80, 500, W, H);
  listeners.wheel(ev(0, 80, 500, { deltaY: 300, deltaMode: 0 }));
  ok(map.view.zoom < z1, 'scrolling down zooms out');
  const w2 = M.toScreen(map.view, wheelAt.lat, wheelAt.lon, W, H);
  ok(Math.abs(w2.x - 80) < 1e-6 && Math.abs(w2.y - 500) < 1e-6, 'about the pointer');

  clock += 1000;
  listeners.pointerdown(ev(1, 120, 220));
  clock += 80;
  listeners.pointerup(ev(1, 121, 221, { type: 'pointerup' }));
  eq(markers.length, 1, 'a tap drops the marker');
  const tapped = M.fromScreen(map.view, 121, 221, W, H);
  ok(Math.abs(markers[0].lat - tapped.lat) < 1e-9 && Math.abs(markers[0].lon - tapped.lon) < 1e-9, 'exactly where the finger lifted');

  const z2 = map.view.zoom;
  clock += 150;
  listeners.pointerdown(ev(1, 122, 222));
  clock += 60;
  listeners.pointerup(ev(1, 122, 222, { type: 'pointerup' }));
  clock += 400; flush(); clock += 400; flush();
  near(map.view.zoom - z2, 1, 1e-6, 'a double tap zooms in a level');

  const z3 = map.view.zoom;
  map.zoomBy(-1);
  clock += 300; flush(); flush();
  near(z3 - map.view.zoom, 1, 1e-6, 'the − button zooms out a level');
  const keyed = { key: '+', preventDefault() {} };
  ok(map.handleKey(keyed), '+ on the keyboard belongs to the map while it is open');
  ok(!map.handleKey({ key: 'w', preventDefault() {} }), 'other keys are left alone');

  let userMoves = 0;
  map.onUserMove = () => userMoves++;
  listeners.pointerdown(ev(1, 200, 300));
  listeners.pointermove(ev(1, 203, 301));
  eq(userMoves, 0, 'a finger resting on the map is not a move yet');
  listeners.pointermove(ev(1, 240, 330));
  ok(userMoves > 0, 'dragging tells the app (so it stops following)');
  listeners.pointerup(ev(1, 240, 330, { type: 'pointerup' }));
  const n0 = userMoves;
  map.zoomBy(1); clock += 300; flush(); flush();
  eq(userMoves, n0, 'zooming with the buttons does not');
  map.handleKey({ key: 'ArrowUp', preventDefault() {} });
  ok(userMoves > n0, 'arrow keys do');
  const sp = map.screenOf(map.view.center.lat, map.view.center.lon);
  ok(Math.abs(sp.x - W / 2) < 1e-6 && Math.abs(sp.y - H / 2) < 1e-6, 'screenOf puts the centre in the middle');
  eq(JSON.stringify(map.size()), JSON.stringify({ w: W, h: H }), 'and size() is the canvas');

  map.close();
  ok(!map.isOpen, 'closes');
  const zKept = map.view.zoom;
  map.open({ center: { lat: 62.5, lon: 7.7 }, fitRadius: 50000 });
  eq(map.view.zoom, zKept, 'and opens again at the zoom it was left at');
  ok(Math.abs(map.view.center.lat - markers[0].lat) < 1e-9, 'centred on the marker');
  map.placeMarker(null);
  eq(markers.at(-1), null, 'clearing the marker is announced too');
  map.close();
  const pts = [{ lat: 62.56, lon: 7.69 }, { lat: 62.40, lon: 8.20 }];
  map.open({ center: pts[0], fitRadius: 50000, frame: { points: pts, pad: { top: 100, right: 90, bottom: 240, left: 40 } } });
  const f = pts.map(p => map.screenOf(p.lat, p.lon));
  ok(f.every(p => p.x >= 39 && p.x <= W - 89 && p.y >= 99 && p.y <= H - 239), 'opened with a frame, it shows you and the aircraft together');
  const far = [pts[0], { lat: 63.2, lon: 9.4 }];
  map.frameTo(far, { pad: { top: 100, right: 90, bottom: 240, left: 40 }, maxZoom: map.view.zoom });
  const g = far.map(p => map.screenOf(p.lat, p.lon));
  ok(g.every(p => p.x >= 39 && p.x <= W - 89 && p.y >= 99 && p.y <= H - 239), 'framing again after it flew off keeps both in view');
  map.close();
}

console.log('devmap-gl.js — the detailed map (fake MapLibre)');
{
  const G = await import('../js/devmap-gl.js');
  const { zoomFor } = await import('../js/places.js');
  const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`);
  class FakeMap {
    constructor(opts) {
      Object.assign(this, { opts, handlers: {}, styles: [opts.style], calls: [], rotationOff: false });
      this.center = { lng: opts.center[0], lat: opts.center[1] };
      this.zoom = opts.zoom;
      this.touchZoomRotate = { disableRotation: () => { this.rotationOff = true; } };
      FakeMap.last = this;
    }
    on(t, f) { (this.handlers[t] ??= []).push(f); }
    fire(t, e) { for (const f of this.handlers[t] ?? []) f(e); }
    setStyle(st) { this.styles.push(st); }
    getCenter() { return this.center; }
    getZoom() { return this.zoom; }
    jumpTo({ center, zoom }) { this.center = { lng: center[0], lat: center[1] }; this.zoom = zoom; this.calls.push(['jumpTo']); }
    easeTo(o) { this.calls.push(['easeTo', o]); if (o.zoom != null) this.zoom = o.zoom; }
    flyTo(o) { this.calls.push(['flyTo', o]); }
    fitBounds(b, o) { this.calls.push(['fitBounds', b, o]); }
    panBy(d) { this.calls.push(['panBy', d]); }
    unproject([x, y]) { return { lng: x, lat: y }; }
    project([lon, lat]) { return { x: lon, y: lat }; }
    resize() { this.calls.push(['resize']); }
  }
  const liberty = { version: 8, sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    layers: [{ id: 'background', type: 'background' }, { id: 'water', type: 'fill' }, { id: 'landcover_ice', type: 'fill' },
      { id: 'tunnel_motorway', type: 'line' }, { id: 'road_primary', type: 'line' },
      { id: 'building', type: 'fill', source: 'openmaptiles', 'source-layer': 'building', minzoom: 13, maxzoom: 14,
        paint: { 'fill-color': 'hsl(35,8%,85%)', 'fill-outline-color': ['interpolate', ['linear'], ['zoom'], 13, 'hsla(35,6%,79%,0.32)', 14, 'hsl(35,6%,79%)'] } },
      { id: 'building-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14, filter: ['!=', ['get', 'hide_3d'], true],
        paint: { 'fill-extrusion-base': ['get', 'render_min_height'], 'fill-extrusion-color': 'hsl(35,8%,85%)', 'fill-extrusion-height': ['get', 'render_height'], 'fill-extrusion-opacity': 0.8 } },
      { id: 'place_town', type: 'symbol' }] };
  let styleMode = 'ok';
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    if (styleMode === 'down') throw new TypeError('Failed to fetch');
    return { ok: true, json: async () => liberty };
  };
  const container = { clientWidth: 390, clientHeight: 760 };
  const overlay = { clientWidth: 390, clientHeight: 760, width: 0, height: 0,
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }) };
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  const notices = [], marks = [];
  const map = new G.GlDevMap(container, overlay, {
    demTiles: () => 'https://dem.example/terrarium/{z}/{x}/{y}.png', maplibre: { Map: FakeMap }, fetchImpl,
  });
  map.onNotice = (t) => notices.push(t);
  map.onMarker = (m) => marks.push(m);
  map.open({ center: { lat: 62.5, lon: 7.9 }, fitRadius: 50000 });
  const fm = FakeMap.last;
  ok(fm.styles[0].layers.some(l => l.type === 'color-relief') && fm.styles[0].layers.some(l => l.type === 'hillshade'),
    'it starts on terrain of its own, so something shows at once');
  ok(fm.rotationOff && fm.opts.dragRotate === false && fm.opts.keyboard === false, 'north stays up; keys come from the app');
  near(map.view.zoom, M.zoomToFit(62.5, 57500, 390), 1e-9, 'opens at the zoom that shows the view distance, in the app’s scale');
  near(fm.zoom, map.view.zoom - 1, 1e-9, '…which is one more than MapLibre counts');
  await new Promise(r => setTimeout(r, 0));
  eq(fetched[0], G.BASEMAPS.map.style, 'then it fetches the open vector style');
  const st = fm.styles.at(-1);
  const ids = st.layers.map(l => l.id);
  ok(ids.indexOf('skyline-hillshade') === ids.indexOf('tunnel_motorway') - 1 && ids.indexOf('skyline-hillshade') > ids.indexOf('water'),
    'with hill shading slid in over land and water, under roads and names');
  eq([st.sources['skyline-dem'].encoding, st.sources['skyline-dem'].tiles[0]], ['terrarium', 'https://dem.example/terrarium/{z}/{x}/{y}.png'],
    'shaded from the same elevation tiles as the skyline');
  // The map is never tilted: its 3D buildings are laid flat — from above alike, and much lighter zoomed in close.
  const flat = st.layers.find(l => l.id === 'building-3d');
  ok(!st.layers.some(l => l.type === 'fill-extrusion') && flat.type === 'fill' && ids.indexOf('building-3d') === ids.indexOf('building') + 1,
    'its 3D buildings are laid flat, in their place');
  eq([flat.minzoom, flat.filter, flat.paint['fill-color'], flat.paint['fill-opacity'], flat.paint['fill-outline-color']],
    [14, ['!=', ['get', 'hide_3d'], true], 'hsl(35,8%,85%)', 0.8, liberty.layers.find(l => l.id === 'building').paint['fill-outline-color']],
    'from the same zoom, the same buildings, in the same colour, outlined as the flat ones');
  const noBlocks = { version: 8, layers: [{ id: 'water', type: 'fill' }] };
  eq(G.withFlatBuildings(noBlocks) === noBlocks, true, 'a style without 3D buildings is left alone');
  eq(fm.opts.pixelRatio, 1, 'drawn at the screen’s own pixel ratio where it is 1 or 2');

  fm.fire('click', { lngLat: { lat: 62.6, lng: 7.7 } });
  eq(marks.at(-1), { lat: 62.6, lon: 7.7 }, 'a click drops the marker');
  map.zoomBy(1);
  eq(fm.calls.at(-1)[0], 'easeTo', 'the + button eases in');
  map.flyTo({ name: 'Åndalsnes', kind: 'town', lat: 62.5675, lon: 7.6866, bbox: [7.65, 62.55, 7.72, 62.58], source: 'photon' });
  eq(fm.calls.at(-1)[1], [[7.65, 62.55], [7.72, 62.58]], 'a place with an extent is fitted to the screen');
  const peak = { name: 'Romsdalshorn', kind: 'peak', lat: 62.49, lon: 7.82, bbox: null, source: 'photon' };
  map.flyTo(peak);
  eq([fm.calls.at(-1)[0], fm.calls.at(-1)[1].zoom], ['flyTo', zoomFor(peak, 390) - 1], 'a summit is flown to at a summit’s zoom');
  map.handleKey({ key: 'ArrowLeft', preventDefault() {} });
  eq(fm.calls.at(-1), ['panBy', [-90, 0]], 'arrow keys pan');

  map.setBase('topo');
  const topo = fm.styles.at(-1);
  eq([topo.sources.topo.type, topo.sources.topo.tiles[0]], ['raster', G.BASEMAPS.topo.tiles], 'Norway topo comes from Kartverket');
  ok(/Kartverket/.test(topo.sources.topo.attribution), 'credited');
  fm.fire('sourcedata', { sourceId: 'topo', tile: {} });
  for (let i = 0; i < 6; i++) fm.fire('error', { sourceId: 'topo' });
  eq(map.base, 'topo', 'a few failed tiles among good ones change nothing');
  map.setBase('map');
  await new Promise(r => setTimeout(r, 0));
  map.setBase('topo');
  for (let i = 0; i < 4; i++) fm.fire('error', { sourceId: 'topo' });
  await new Promise(r => setTimeout(r, 0));
  ok(map.base === 'map' && /Kartverket/.test(notices.at(-1)), 'but if no topo tile loads at all, the open map comes back, with a word why');
  eq(fetched.length, 1, 'the vector style is fetched once and kept');

  map.close();
  const z = map.view.zoom;
  map.open({ center: { lat: 62.5, lon: 7.9 }, fitRadius: 50000 });
  near(fm.zoom + 1, z, 1e-9, 'it opens again at the zoom it was left at');
  ok(fm.calls.some(c => c[0] === 'resize'), 'after fitting itself to the screen');

  styleMode = 'down';
  const map2 = new G.GlDevMap(container, overlay, { demTiles: () => 'x/{z}/{x}/{y}', maplibre: { Map: FakeMap }, fetchImpl });
  map2.onNotice = (t) => notices.push(t);
  map2.open({ center: { lat: 62.5, lon: 7.9 }, fitRadius: 50000 });
  await new Promise(r => setTimeout(r, 0));
  ok(FakeMap.last.styles.at(-1).layers.some(l => l.type === 'color-relief') && /terrain only/.test(notices.at(-1)),
    'offline, it stays on its own terrain style and says so');

  // An iPhone's screen has three pixels to one: the map is drawn at two.
  globalThis.devicePixelRatio = 3;
  new G.GlDevMap(container, overlay, { demTiles: () => 'x/{z}/{x}/{y}', maplibre: { Map: FakeMap }, fetchImpl })
    .open({ center: { lat: 62.5, lon: 7.9 }, fitRadius: 50000 });
  globalThis.devicePixelRatio = 1;
  eq(FakeMap.last.opts.pixelRatio, 2, 'on a screen of three pixels to one, it is drawn at two — less than half the work');

  // Opened on an aircraft: framed, and a drag says so.
  const map3 = new G.GlDevMap(container, overlay, { demTiles: () => 'x/{z}/{x}/{y}', maplibre: { Map: FakeMap }, fetchImpl });
  const pts = [{ lat: 62.56, lon: 7.69 }, { lat: 62.40, lon: 8.20 }];
  const pad = { top: 100, right: 90, bottom: 240, left: 40 };
  map3.open({ center: pts[0], fitRadius: 50000, frame: { points: pts, pad } });
  const want = M.frameView(pts, 390, 760, { pad });
  near(FakeMap.last.zoom, want.zoom - 1, 1e-9, 'the detailed map frames the same view (one zoom less in its count)');
  near(FakeMap.last.center.lat, want.center.lat, 1e-9, 'on the same centre');
  let moved = 0;
  map3.onUserMove = () => moved++;
  FakeMap.last.fire('dragstart', {});
  eq(moved, 1, 'a drag on the detailed map is reported');
  map3.handleKey({ key: 'ArrowDown', preventDefault() {} });
  eq(moved, 2, 'and so are arrow keys');
  map3.handleKey({ key: '+', preventDefault() {} });
  eq(moved, 2, 'but not zooming');
  map3.frameTo(pts, { pad, slack: 0.35 });
  const ease = FakeMap.last.calls.at(-1);
  near(ease[1].zoom, M.frameView(pts, 390, 760, { pad, slack: 0.35 }).zoom - 1, 1e-9, 'framing again eases there');

  const shaded = G.withShading({ layers: [{ id: 'a', type: 'fill' }, { id: 'labels', type: 'symbol' }], sources: {} }, { type: 'raster-dem' });
  eq(shaded.layers.map(l => l.id), ['a', 'skyline-hillshade', 'labels'], 'shading always goes under the names');
}

console.log('devmap.js and devmap-gl.js — hiking trails and roads on the map');
{
  const G = await import('../js/devmap-gl.js');
  const eq = (x, y, m) => ok(JSON.stringify(x) === JSON.stringify(y), `${m} (got ${JSON.stringify(x)})`);
  // The open map: trail layers from its own tiles, under its names.
  const style = { version: 8, sources: { dem: { type: 'raster-dem' }, openmaptiles: { type: 'vector', url: 'x' } },
    layers: [{ id: 'water', type: 'fill' }, { id: 'road_path', type: 'line' }, { id: 'place_town', type: 'symbol' }] };
  const off = G.withTrails(style, { trails: false });
  eq(off.layers.map(l => l.id), ['water', 'road_path', ...G.TRAIL_LAYERS, 'place_town'], 'the trail layers go over the map’s own paths, under its names');
  const trail = off.layers.find(l => l.id === G.TRAIL_LAYERS[1]);
  eq([trail.source, trail['source-layer'], trail.layout.visibility], ['openmaptiles', 'transportation', 'none'], 'drawn from its vector tiles; hidden while switched off');
  const f = JSON.stringify(trail.filter);
  ok(f.includes('"track"') && f.includes('"path"') && f.includes('tunnel') && f.includes('"unpaved"'), 'paths and tracks, no tunnels, footways only unpaved');
  ok(trail.paint['line-dasharray'] && /d8322a/.test(JSON.stringify(trail.paint['line-color'])), 'red and dashed, as maps draw trails');
  eq(G.withTrails(style, { trails: true }).layers.find(l => l.id === G.TRAIL_LAYERS[0]).layout.visibility, 'visible', 'shown when switched on');
  const plain = { version: 8, sources: { dem: { type: 'raster-dem' } }, layers: [{ id: 'bg', type: 'background' }] };
  eq(G.withTrails(plain, { trails: true }), plain, 'a style without vector tiles is left alone');

  // Switching them on and off, and which base map gets the app's own ways.
  class FakeMap {
    constructor(opts) {
      Object.assign(this, { handlers: {}, layout: {}, layers: new Set() });
      this.center = { lng: opts.center[0], lat: opts.center[1] };
      this.zoom = opts.zoom;
      this.touchZoomRotate = { disableRotation() {} };
      FakeMap.last = this;
    }
    on(t, f) { (this.handlers[t] ??= []).push(f); }
    setStyle(st) { this.style = st; this.layers = new Set(st.layers.map(l => l.id)); }
    getStyle() { return this.style; }
    getLayer(id) { return this.layers.has(id) ? { id } : undefined; }
    isStyleLoaded() { return true; }
    setLayoutProperty(id, k, v) { this.layout[id] = v; }
    getCenter() { return this.center; }
    getZoom() { return this.zoom; }
    project([lon, lat]) { return { x: (lon - 7) * 400, y: (63 - lat) * 800 }; }
    resize() {}
    jumpTo() {}
  }
  const overlay = { clientWidth: 390, clientHeight: 760, width: 0, height: 0,
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? (q) => ({ width: q.length * 6 }) : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }) };
  let online = true;
  const gl = new G.GlDevMap({ clientWidth: 390, clientHeight: 760 }, overlay, { demTiles: () => 'x', maplibre: { Map: FakeMap },
    fetchImpl: async () => { if (!online) throw new TypeError('offline'); return { ok: true, json: async () => style }; } });
  globalThis.requestAnimationFrame = () => 0;
  const ways = [{ kind: 'trail', grade: 2, name: 'Romsdalseggen', pts: new Float64Array([7.6, 62.55, 7.65, 62.6, 7.7, 62.62]) }];
  gl.getScene = () => ({ pos: { lat: 62.56, lon: 7.69 }, maxDist: 50000, peaks: [], pois: [], traffic: [], ways });
  gl.setTrails(true);
  gl.open({ center: { lat: 62.56, lon: 7.69 }, fitRadius: 50000 });
  await new Promise(r => setTimeout(r, 0));
  const fm = FakeMap.last;
  eq(fm.style.layers.find(l => l.id === G.TRAIL_LAYERS[1])?.layout.visibility, 'visible', 'switched on before the map opened: its trails are shown');
  gl.setTrails(false);
  eq([fm.layout[G.TRAIL_LAYERS[0]], fm.layout[G.TRAIL_LAYERS[1]]], ['none', 'none'], 'switched off: hidden at once');
  gl.setTrails(true);
  eq(fm.layout[G.TRAIL_LAYERS[1]], 'visible', 'and on again');
  ok(gl.ownWays, 'the open map has paths and roads of its own…');
  gl.render();
  gl.setBase('topo');
  ok(gl.ownWays, '…and so has Kartverket’s topo map');
  online = false;
  const gl2 = new G.GlDevMap({ clientWidth: 390, clientHeight: 760 }, overlay, { demTiles: () => 'x', maplibre: { Map: FakeMap },
    fetchImpl: async () => { throw new TypeError('offline'); } });
  gl2.open({ center: { lat: 62.56, lon: 7.69 }, fitRadius: 50000 });
  await new Promise(r => setTimeout(r, 0));
  ok(!gl2.ownWays, 'the terrain-only map has none, so the app’s ways are drawn on it');

  // Drawn onto a map: grouped by kind, a pale or dark edge first, trails dashed.
  const log = [];
  let dash = [];
  const rec = {
    save() {}, restore() {}, beginPath() {}, moveTo(x, y) { log.push(['move', x, y]); }, lineTo(x, y) { log.push(['line', x, y]); },
    setLineDash(d) { dash = d; }, stroke() { log.push(['stroke', this.strokeStyle, this.lineWidth, dash.length > 0]); },
  };
  const S = (lat, lon) => ({ x: (lon - 7) * 400, y: (63 - lat) * 800 });
  M.drawMapWays(rec, 390, 760, [
    ...ways,
    { kind: 'road', grade: 0, name: 'E136', pts: new Float64Array([7.5, 62.5, 7.7, 62.56]) },
    { kind: 'road', grade: 2, name: 'far', pts: new Float64Array([20, 70, 20.1, 70.1]) },
  ], S, false);
  const strokes = log.filter(l => l[0] === 'stroke');
  eq(strokes.length, 4, 'two kinds on screen, each with its edge: four strokes (the road off screen is skipped)');
  ok(strokes[2][1].startsWith('rgba(10,12,14') && strokes[3][1].startsWith('rgba(222,58,46') && strokes[3][3], 'the trail last, red and dashed, over its dark edge');
  ok(strokes[1][1].startsWith('rgba(255,205,64') && !strokes[1][3], 'the main road yellow and solid');
  ok(log.filter(l => l[0] === 'move').every(l => Number.isFinite(l[1]) && Number.isFinite(l[2])), 'every point on the map');
  const light = [];
  M.drawMapWays({ ...rec, stroke() { light.push(this.strokeStyle); } }, 390, 760, ways, S, true);
  ok(light[0].startsWith('rgba(255,255,255'), 'on a light map the edge is pale');
}

console.log('devmap.js — the aircraft opened from its card, drawn on the map');
{
  const texts = [], arcs = [];
  const ctx = new Proxy({ canvas: { clientWidth: W } }, {
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === 'fillText') return (s, x, y) => texts.push({ s, x, y });
      if (k === 'arc') return (x, y, r) => arcs.push({ x, y, r });
      if (k === 'measureText') return (s) => ({ width: s.length * 6 });
      return () => ({ addColorStop() {} });
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const project = (lat, lon) => ({ x: (lon - 7) * 400, y: (63 - lat) * 800 });
  const plane = { id: 'a:1', kind: 'aircraft', pos: { lat: 62.7, lon: 7.8, alt: 9500 }, speed: 220, track: 45, trail: [] };
  const ship = { id: 'v:1', kind: 'vessel', pos: { lat: 62.5, lon: 7.6, alt: 0 }, speed: 3, track: 90, trail: [] };
  const scene = { pos: { lat: 62.56, lon: 7.69 }, heading: 0, hfov: 60, maxDist: 50000, peaks: [], pois: [], traffic: [plane, ship],
    focus: { id: 'a:1', title: 'NAX741', sub: '9 500 m · 18.2 km' } };
  M.drawOverlay(ctx, W, H, scene, { project, metresPerPx: () => 50 });
  const at = project(62.7, 7.8);
  ok(arcs.some(a => Math.abs(a.x - at.x) < 1e-6 && Math.abs(a.y - at.y) < 1e-6 && a.r >= 14), 'the chosen one is ringed');
  ok(texts.some(t => t.s === 'NAX741') && texts.some(t => t.s === '9 500 m · 18.2 km'), 'and named, with its height and distance');
  const n = texts.length;
  M.drawOverlay(ctx, W, H, { ...scene, focus: { id: 'gone', title: 'X', sub: 'y' } }, { project, metresPerPx: () => 50 });
  ok(!texts.slice(n).some(t => t.s === 'X'), 'nothing is named when it has left the feed');
}

console.log('devmap.js — summit names, and what a tap picks');
{
  const texts = [];
  const mkCtx = () => new Proxy({}, {
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === 'fillText') return (s, x, y) => texts.push({ s, x, y });
      if (k === 'measureText') return (s) => ({ width: s.length * 6 });
      return () => ({ addColorStop() {} });
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const project = (lat, lon) => ({ x: (lon - 7) * 400, y: (63 - lat) * 800 });
  const seen = [
    { id: 1, name: 'Romsdalshornet', lat: 62.6, lon: 7.5, ele: 1550, score: 9 },
    { id: 2, name: 'Bispen', lat: 62.6005, lon: 7.501, ele: 1462, score: 3 },        // lands on Romsdalshornet's name
    { id: 3, name: 'Kongen', lat: 62.5, lon: 7.65, ele: 1614, score: 5 },
  ];
  const hidden = [{ id: 4, name: 'Trollryggen', lat: 62.45, lon: 7.3, ele: 1740, eleGeom: 1740 }];
  const plane = { id: 'a:1', kind: 'aircraft', pos: { lat: 62.6, lon: 7.5, alt: 9500 }, speed: 220, track: 45, trail: [] };
  const scene = { peaks: seen, hiddenPeaks: hidden, pois: [{ id: 'p1', name: 'Camp', lat: 62.55, lon: 7.7 }], traffic: [] };
  const far = M.drawOverlay(mkCtx(), W, H, scene, { project, metresPerPx: () => 50, names: M.namesAt(9) });
  const drawn = texts.map(t => t.s);
  ok(drawn.includes('Romsdalshornet') && drawn.includes('Kongen') && drawn.includes('1550 m'), 'summits seen from the viewpoint are named, with their height');
  ok(!drawn.includes('Bispen'), 'a name that would land on another is left out…');
  texts.length = 0;
  M.drawOverlay(mkCtx(), W, H, { ...scene, selectedId: 2 }, { project, metresPerPx: () => 50, names: M.namesAt(9) });
  ok(texts.some(t => t.s === 'Bispen') && !texts.some(t => t.s === 'Romsdalshornet'), 'unless its card is open: then it wins the place');
  texts.length = 0;
  M.drawOverlay(mkCtx(), W, H, scene, { project, metresPerPx: () => 50, names: M.namesAt(9) });
  ok(far.some(h => h.kind === 'peak' && h.item.id === 2), '…but its summit can still be tapped');
  ok(!drawn.includes('Trollryggen') && !far.some(h => h.item?.id === 4), 'from afar, the summits out of sight are not drawn');
  texts.length = 0;
  const close = M.drawOverlay(mkCtx(), W, H, scene, { project, metresPerPx: () => 50, names: M.namesAt(12) });
  ok(texts.some(t => t.s === 'Trollryggen') && close.some(h => h.item?.id === 4), 'closer in, they are named too, and can be tapped');
  ok(JSON.stringify(M.namesAt(7.5)) === JSON.stringify({ seen: false, hidden: false }), 'a whole region: no names');
  texts.length = 0;
  const arcs = [];
  const ringCtx = new Proxy({}, {
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === 'fillText') return (q, x, y) => texts.push({ s: q, x, y });
      if (k === 'measureText') return (q) => ({ width: q.length * 6 });
      if (k === 'arc') return (x, y, r) => arcs.push({ x, y, r });
      return () => ({ addColorStop() {} });
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  M.drawOverlay(ringCtx, W, H, { ...scene, selectedId: 3 }, { project, metresPerPx: () => 50, names: M.namesAt(7.5) });
  const kongen = project(62.5, 7.65);
  ok(texts.some(t => t.s === 'Kongen' && t.x >= kongen.x + 13) && !texts.some(t => t.s === 'Romsdalshornet'),
    'the summit you picked is named even zoomed out to a region, clear of the marker’s pin');
  ok(arcs.some(c => c.r === 10 && Math.abs(c.x - kongen.x) < 1e-9 && Math.abs(c.y - kongen.y) < 1e-9), 'and ringed');

  const romsdal = project(62.6, 7.5);
  eq(M.pickAt(close, romsdal.x + 1, romsdal.y)?.item.id, 1, 'a tap on a summit picks it');
  const nameBox = close.find(h => h.item?.id === 1).box;
  eq(M.pickAt(close, nameBox.x + nameBox.w - 3, nameBox.y + 4)?.item.id, 1, 'so does a tap on its name');
  eq(M.pickAt(close, 5, 5), null, 'a tap on open ground picks nothing (the marker is dropped there)');
  const under = [{ kind: 'peak', item: { id: 'a' }, x: 100, y: 100, r: 14, box: null },
    { kind: 'peak', item: { id: 'b' }, x: 70, y: 105, r: 14, box: { x: 76, y: 97, w: 60, h: 23 } }];
  eq(M.pickAt(under, 101, 101)?.item.id, 'a', 'a tap right on a mark picks it, even under another summit’s name');
  eq(M.pickAt(under, 120, 116)?.item.id, 'b', 'and a tap on the name, away from the mark, picks the named one');
  const withPlane = M.drawOverlay(mkCtx(), W, H, { ...scene, traffic: [plane] }, { project, metresPerPx: () => 50, names: M.namesAt(12) });
  eq(M.pickAt(withPlane, romsdal.x + 2, romsdal.y + 2)?.kind, 'traffic', 'an aircraft over a summit is picked before it');
  const camp = project(62.55, 7.7);
  eq(M.pickAt(withPlane, camp.x, camp.y + 3)?.item.id, 'p1', 'your own point can be tapped');
}

console.log('devmap.js and devmap-gl.js — a tap on something picks it, elsewhere drops the marker');
{
  const listeners = {};
  const canvas = {
    clientWidth: W, clientHeight: H, width: 0, height: 0,
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }),
    addEventListener: (type, f) => { listeners[type] = f; },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {},
    classList: { add() {}, remove() {} },
  };
  let clock = 5000;
  globalThis.performance = { now: () => clock };
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  const map = new M.DevMap(canvas, { tileUrl: () => 'x', fetchImpl: async () => ({ ok: false, status: 404 }) });
  const picks = [], marks = [];
  map.onPick = (h) => picks.push(h);
  map.onMarker = (m) => marks.push(m);
  map.open({ center: { lat: 62.5, lon: 7.7 }, fitRadius: 50000 });
  map.hits = [{ kind: 'peak', item: { id: 7 }, x: 100, y: 120, r: 14 }];
  const ev = (x, y, type) => ({ pointerId: 1, clientX: x, clientY: y, type, preventDefault() {} });
  listeners.pointerdown(ev(103, 118)); clock += 50; listeners.pointerup(ev(103, 118, 'pointerup'));
  ok(picks.length === 1 && picks[0].item.id === 7 && marks.length === 0, 'on the terrain map, a tap on a summit picks it');
  clock += 1000;
  listeners.pointerdown(ev(300, 500)); clock += 50; listeners.pointerup(ev(300, 500, 'pointerup'));
  ok(picks.length === 1 && marks.length === 1, 'elsewhere it drops the marker, as before');
  const at = M.fromScreen(map.view, 200, 300, W, H);
  map.bringTo(at.lat, at.lon, W / 2, 200);
  const now = map.screenOf(at.lat, at.lon);
  ok(Math.abs(now.x - W / 2) < 1e-6 && Math.abs(now.y - 200) < 1e-6, 'bringTo moves a spot to where it is wanted on screen');
  map.close();

  const G = await import('../js/devmap-gl.js');
  class FakeMap {
    constructor(opts) {
      Object.assign(this, { handlers: {}, layout: {}, calls: [] });
      this.center = { lng: opts.center[0], lat: opts.center[1] };
      this.zoom = opts.zoom;
      this.touchZoomRotate = { disableRotation() {} };
      FakeMap.last = this;
    }
    on(t, f) { (this.handlers[t] ??= []).push(f); }
    fire(t, e) { for (const f of this.handlers[t] ?? []) f(e); }
    setStyle(st) { this.style = st; }
    getStyle() { return { layers: [{ id: 'mountain_peak', type: 'symbol', 'source-layer': 'mountain_peak' }, { id: 'place_town', type: 'symbol', 'source-layer': 'place' }] }; }
    isStyleLoaded() { return true; }
    setLayoutProperty(id, k, v) { this.layout[id] = v; }
    getCenter() { return this.center; }
    getZoom() { return this.zoom; }
    project([lon, lat]) { return { x: (lon - 7) * 400, y: (63 - lat) * 800 }; }
    panBy(d) { this.calls.push(['panBy', d]); }
    resize() {}
    jumpTo() {}
  }
  const overlay = { clientWidth: W, clientHeight: H, width: 0, height: 0,
    getContext: () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? (s) => ({ width: s.length * 6 }) : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } }) };
  const gl = new G.GlDevMap({ clientWidth: W, clientHeight: H }, overlay, { demTiles: () => 'x', maplibre: { Map: FakeMap },
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background' }] }) }) });
  const glPicks = [], glMarks = [];
  gl.onPick = (h) => glPicks.push(h);
  gl.onMarker = (m) => glMarks.push(m);
  gl.getScene = () => ({ peaks: [{ id: 9, name: 'Kongen', lat: 62.5, lon: 7.9, ele: 1614 }], namesArea: { lat: 62.5, lon: 7.7, radius: 60000 } });
  gl.open({ center: { lat: 62.5, lon: 7.7 }, fitRadius: 50000 });
  const fm = FakeMap.last;
  fm.center = { lng: 7.7, lat: 62.5 };
  gl.render();
  const k = fm.project([7.9, 62.5]);
  fm.fire('click', { point: { x: k.x + 2, y: k.y }, lngLat: { lat: 62.5, lng: 7.9 } });
  ok(glPicks.length === 1 && glPicks[0].item.name === 'Kongen' && glMarks.length === 0, 'on the detailed map, a click on a summit picks it');
  fm.fire('click', { point: { x: 5, y: 5 }, lngLat: { lat: 62.9, lng: 7.0 } });
  ok(glMarks.length === 1, 'and a click on open ground drops the marker');
  eq(fm.layout.mountain_peak, 'none', 'while it looks at the area the app names, the open map’s own peak labels are hidden');
  ok(fm.layout.place_town === undefined, 'its other names stay');
  fm.center = { lng: 12.0, lat: 60.0 };
  gl.render();
  eq(fm.layout.mountain_peak, 'visible', 'away from it, they come back');
  gl.bringTo(62.5, 7.9, 195, 200);
  ok(JSON.stringify(fm.calls.at(-1)) === JSON.stringify(['panBy', [k.x - 195, k.y - 200]]), 'bringTo eases the spot to where it is wanted');
}

console.log('devmap.js — the viewing distance, zoomed in close');
{
  // On the canvas, or crossing it: drawn whole — never bigger than the canvas there.
  const whole = M.circleOnCanvas(195, 380, 300, W, H);
  ok(whole.arc && whole.arc[0] === 0 && Math.abs(whole.arc[1] - 2 * Math.PI) < 1e-12, 'you on the map, the circle crossing it: drawn whole');
  near(whole.far, Math.hypot(195 + 8, 380 + 8), 1e-9, 'far: the distance to the farthest corner (with a little to spare)');
  eq(M.circleOnCanvas(195, 380, 600, W, H).arc, null, 'all round the map: no line to draw');
  eq(M.circleOnCanvas(-5000, 380, 900, W, H).arc, null, 'all of it off the map: none either');
  // Zoomed in close, you far off the map's left: the circle crosses it as a near-straight line.
  const r = 108000;
  const cross = M.circleOnCanvas(-r + 195, 380, r, W, H);
  ok(cross.arc && cross.arc[0] < 0 && cross.arc[1] > 0 && cross.arc[1] - cross.arc[0] < 0.01,
    `you ${r / 1000} thousand px off the map's left: only the part over the map, ${((cross.arc[1] - cross.arc[0]) * r).toFixed(0)} px of a ${(2 * Math.PI * r / 1000).toFixed(0)}-thousand-px circle`);
  const ends = cross.arc.map(a => ({ x: -r + 195 + r * Math.cos(a), y: 380 + r * Math.sin(a) }));
  ok(ends.every(p => p.y <= -8 + 1e-6 || p.y >= H + 8 - 1e-6), 'its ends just off the map, top and bottom');
  // Seen from below and to the right, the corners say where.
  const diag = M.circleOnCanvas(W + 500, H + 500, 900, W, H);
  ok(diag.arc[0] > -Math.PI && diag.arc[1] < -Math.PI / 2 && diag.arc[1] - diag.arc[0] < Math.PI / 2, 'and from off a corner, the quarter it is in');

  // Drawn: the dashed line only over the map, the fills cut down to it — the same picture, a frame's time saved.
  const arcs = [];
  let dashes = false;
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k]
      : k === 'arc' ? (x, y, rr, a0, a1) => arcs.push({ r: rr, a0, a1, dashed: dashes })
      : k === 'setLineDash' ? (d) => { dashes = d.length > 0; }
      : k === 'measureText' ? (q) => ({ width: q.length * 6 }) : () => ({ addColorStop() {} })),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const pos = { lat: 62.5, lon: 7.9 };
  const mpp = 0.5;                                     // metres a px: zoomed in close
  const big = 100000 / mpp;                            // the viewing distance, 200 thousand px round you
  const at = (dx) => (lat, lon) => ({ x: 195 + (lon - pos.lon) * 111320 * Math.cos(pos.lat * Math.PI / 180) / mpp + dx, y: 380 - (lat - pos.lat) * 110540 / mpp });
  const viewshed = [{ lat: 62.6, lon: 7.9 }, { lat: 62.5, lon: 8.1 }, { lat: 62.4, lon: 7.9 }, { lat: 62.5, lon: 7.7 }];
  const scene = { pos, heading: 90, hfov: 60, maxDist: 100000, viewshed };
  M.drawOverlay(ctx, W, H, scene, { project: at(-big - 100), metresPerPx: () => mpp, light: true });
  const dashed = arcs.filter(c => c.dashed);
  ok(dashed.length === 1 && dashed[0].r === big && dashed[0].a1 - dashed[0].a0 < 0.01,
    `its edge crossing the map: the dashed line (${big / 1000} thousand px round you) only where it crosses (${((dashed[0]?.a1 - dashed[0]?.a0) * big).toFixed(0)} px)`);
  arcs.length = 0;
  M.drawOverlay(ctx, W, H, scene, { project: at(0), metresPerPx: () => mpp, light: true });
  ok(!arcs.some(c => c.dashed) && arcs.filter(c => c.r > 20).every(c => c.r <= M.circleOnCanvas(195, 380, big, W, H).far + 2) && arcs.some(c => c.a1 - c.a0 > 6),
    'all round the map: no dashed line, and the slice you face and the ground hidden from you filled no farther than the map reaches');
  arcs.length = 0;
  M.drawOverlay(ctx, W, H, { ...scene, maxDist: 2000, viewshed: [] }, { project: (lat, lon) => ({ x: 195 + (lon - pos.lon) * 1e4, y: 380 - (lat - pos.lat) * 2e4 }), metresPerPx: () => 20, light: true });
  ok(arcs.some(c => c.dashed && c.r === 100 && c.a0 === 0 && Math.abs(c.a1 - 2 * Math.PI) < 1e-12), 'zoomed out, you on the map: the whole circle, as before');
}

console.log('devmap.js — the times along a whole path');
{
  // A ship's day: a point a minute from 18:42 yesterday to 18:41 today.
  const start = new Date(2026, 11, 13, 18, 42).getTime();
  const day = Array.from({ length: 24 * 60 }, (_, i) => ({ lat: 63 + i * 1e-4, lon: 10, at: start + i * 60000 }));
  const marks = M.pathMarks(day);
  eq(marks[0].label, '18:42', 'the start is marked with its own time');
  ok(marks[0].start && !marks[1].start, 'and stands out');
  eq(marks.slice(1).map(m => m.label).join(' '), '21:00 00:00 03:00 06:00 09:00 12:00 15:00 18:00', 'then every three hours on the clock’s round numbers');
  const at3 = marks.find(m => m.label === '03:00');
  near(at3.lat, day.find(p => p.at === at3.at).lat, 1e-9, 'each where it was at that time');

  // A 70-minute flight: every ten minutes, between sparse waypoints.
  const t0 = new Date(2026, 11, 14, 16, 7).getTime();
  const flight = [{ lat: 60, lon: 11, at: t0 }, { lat: 61, lon: 11, at: t0 + 40 * 60000 }, { lat: 62, lon: 11, at: t0 + 70 * 60000 }];
  const fm2 = M.pathMarks(flight);
  eq(fm2.map(m => m.label).join(' '), '16:07 16:20 16:30 16:40 16:50 17:00 17:10', 'a short flight every ten minutes — none just after the start, which needs the room');
  near(fm2.find(m => m.label === '16:40').lat, 60 + 33 / 40, 1e-9, 'between waypoints, on the straight line between them');
}

console.log(`\nDEVMAP: ${pass} checks passed`);
