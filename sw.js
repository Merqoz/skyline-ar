// ---------------------------------------------------------------------------
// SkylineAR service worker.
//
// Two caches, two strategies:
//  * Terrain tiles (immutable PNGs from AWS) — cache-first, trimmed to a cap.
//    Second visit to the same valley loads instantly and works offline.
//  * App shell (same-origin html/css/js) — network-first so code updates land
//    immediately, with the cached copy as the offline fallback. Asked of the
//    site each time past the browser's own cache (no-cache: an unchanged file
//    is a short 304), so a release shows on the next load, not ten minutes on.
//  * Everything else (Overpass POSTs, the summit pack's tiles etc.) —
//    untouched, straight to network. (The page keeps its own saved peak and
//    place answers in 'skylinear-peaks-v2'; this worker never touches that
//    cache. Summit and place packs published on this same site are passed
//    through too, so their tiles never pile up in the shell cache.)
//  * Anything the page fetched with cache: 'no-store' — live aircraft and
//    ships, even from a relay on this same site — is never cached: a stale
//    copy would draw a plane where it was, not where it is.
//
// Classic (non-module) worker for maximum browser reach; cache names are
// duplicated from js/config.js — keep them in sync.
// ---------------------------------------------------------------------------

const SHELL_CACHE = 'skylinear-shell-v41';  // bumped for the inner outlines, the 3D terrain over the camera, no jump to a near twin (1.43.0)
const TILE_CACHE = 'skylinear-tiles-v1';   // = TILE_CACHE_NAME in js/config.js
const TILE_LIMIT = 1200;                   // ≈ 60–90 MB of terrain on disk

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Drop stale shell caches from older versions; keep terrain.
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(k => k.startsWith('skylinear-shell-') && k !== SHELL_CACHE)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                      // Overpass POSTs pass through
  if (req.cache === 'no-store') return;                  // live data: never from a cache

  const url = new URL(req.url);
  // Terrain tiles from either regional mirror (see TILE_HOSTS in config.js).
  if (url.pathname.includes('/terrarium/') &&
      (url.hostname.includes('elevation-tiles-prod') || url.hostname.endsWith('amazonaws.com'))) {
    e.respondWith(tileCacheFirst(req));
  } else if (url.origin === self.location.origin && !/\/(peaks|places)\/v\d/.test(url.pathname)) {
    e.respondWith(shellNetworkFirst(req));
  }
});

async function tileCacheFirst(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    cache.put(req, res.clone());
    trimTiles(cache);                                    // fire and forget
  }
  return res;
}

async function trimTiles(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= TILE_LIMIT) return;
    // Cache API keys come back in insertion order → the front is the oldest.
    const drop = keys.slice(0, keys.length - TILE_LIMIT);
    await Promise.all(drop.map(k => cache.delete(k)));
  } catch (_) { /* trimming is best-effort */ }
}

async function shellNetworkFirst(req) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    // by its address (a page's own request cannot be copied with other options), checked with the site; a
    // page's redirect handed back as it is (the browser follows it), as the page's own request would
    const res = await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: req.mode === 'navigate' ? 'manual' : 'follow' });
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
