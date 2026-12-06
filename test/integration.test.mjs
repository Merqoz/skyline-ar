// End-to-end data-flow test with a simulated network: proves the tile plan is
// complete and that downloads really happen in parallel, which is what makes
// first load take seconds instead of half a minute.
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const LATENCY = 60;                       // simulated ms per request
let inFlight = 0, maxInFlight = 0, fetchCount = 0, frozen = false;

globalThis.fetch = (url) => {
  if (frozen) throw new Error(`unexpected network call during ray-march: ${url}`);
  fetchCount++;
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  return new Promise((resolve) => setTimeout(() => {
    inFlight--;
    resolve({ ok: true, blob: async () => ({}), arrayBuffer: async () => new ArrayBuffer(8) });
  }, LATENCY));
};

// Minimal canvas + bitmap decoding stubs.
const pixels = new Uint8ClampedArray(256 * 256 * 4);
for (let i = 0; i < pixels.length; i += 4) {
  pixels[i] = 131; pixels[i + 1] = 42; pixels[i + 2] = 64; pixels[i + 3] = 255;  // 810.25 m
}
globalThis.createImageBitmap = async () => ({ close() {} });
globalThis.document = {
  createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: pixels }) }),
  }),
};

const { TileStore } = await import('../js/elevation.js');
const { planTiles, computeHorizon } = await import('../js/horizon.js');
const { TILE_CONCURRENCY } = await import('../js/config.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };

const LAT = 62.5675, LON = 7.6870, DIST = 50000;
const store = new TileStore();
const plan = planTiles(LAT, LON, DIST);

console.log(`integration — ${plan.length} tiles at ${LATENCY} ms simulated latency`);

const t0 = Date.now();
let lastDone = 0, lastTotal = 0;
await store.prefetch(plan, (done, total) => { lastDone = done; lastTotal = total; });
const elapsed = Date.now() - t0;

ok(lastDone === lastTotal && lastTotal === plan.length, `progress reported ${lastDone}/${lastTotal} tiles`);
ok(maxInFlight > 1, `downloads ran in parallel (peak ${maxInFlight} in flight)`);
ok(maxInFlight <= TILE_CONCURRENCY + 1, `concurrency stayed within the ${TILE_CONCURRENCY} limit`);

const serialMs = plan.length * LATENCY;
ok(elapsed < serialMs / 4,
  `took ${elapsed} ms vs ${serialMs} ms if serial — ${(serialMs / elapsed).toFixed(1)}× faster`);

// The whole point of prefetching: the march must touch no network at all.
frozen = true;
const before = fetchCount;
const horizon = await computeHorizon(store, LAT, LON, DIST, { fast: true });
ok(fetchCount === before, 'ray-march completed without a single extra fetch');
ok(horizon.skyline.length === Math.round(360 / horizon.azStep) && Number.isFinite(horizon.obsElev),
   `horizon computed (observer ${horizon.obsElev.toFixed(0)} m)`);
frozen = false;

// Cached second load costs nothing.
const t1 = Date.now();
const n = await store.prefetch(plan, () => {});
ok(n === 0 && Date.now() - t1 < 50, 'second load is instant from cache');

// Cancellation must actually stop a load.
const ac = new AbortController();
const store2 = new TileStore();
store2.host = (z, x, y) => `https://example.invalid/${z}/${x}/${y}.png`;
setTimeout(() => ac.abort(new DOMException('cancelled', 'AbortError')), 30);
await store2.prefetch(plan, () => {}, ac.signal);
ok(store2.tiles.size < plan.length, `cancel stopped the load (${store2.tiles.size}/${plan.length} fetched)`);

// Sea-floor depths are lifted to sea level when a tile is decoded, so a
// fjord is a sheet of water rather than a canyon.
{
  const deep = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < deep.length; i += 4) { deep[i] = 127; deep[i + 1] = 56; deep[i + 2] = 0; deep[i + 3] = 255; }  // −200 m
  const saved = pixels.slice();
  pixels.set(deep);
  const sea = new TileStore();
  sea.host = (z, x, y) => `https://example.org/${z}/${x}/${y}.png`;
  await sea.fetchTile(12, 2135, 1040);
  ok(sea.trySample(...(() => { const lon = (2135.5 / 4096) * 360 - 180; const n = Math.PI - 2 * Math.PI * 1040.5 / 4096; return [Math.atan(Math.sinh(n)) * 180 / Math.PI, lon]; })(), 12) === 0,
     'a sea-floor depth of −200 m reads as sea level');
  pixels.set(saved);
}

console.log(`\nINTEGRATION: ${pass} checks passed`);
