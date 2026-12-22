// ---------------------------------------------------------------------------
// The sky model's worker: loads the weights once, then answers each picture
// it is sent with chances of sky, land and near at half the network's size —
// off the main thread, so the view never stutters while it thinks.
//
//   → { type: 'load', url }                       ← { type: 'ready', weights, version } | { type: 'error', message }
//   → { type: 'mask', id, w, h, data (RGBA) }     ← { type: 'mask', id, w, h, scale, sky, land, near, ms }
// ---------------------------------------------------------------------------

import { loadSkyNet, skyMaps } from './skynet.js';

let net = null, loading = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      loading = loading ?? loadSkyNet(m.url);
      net = await loading;
      const weights = Object.values(net.t).reduce((a, t) => a + t.length, 0);
      self.postMessage({ type: 'ready', weights, version: net.version, trained: net.trained ?? null });
    } else if (m.type === 'mask') {
      if (!net) net = await loading;
      if (!net) throw new Error('sky model not loaded');
      const t = performance.now();
      const r = skyMaps(net, new Uint8ClampedArray(m.data), m.w, m.h);
      self.postMessage({ type: 'mask', id: m.id, w: r.w, h: r.h, scale: r.scale, sky: r.sky, land: r.land, near: r.near,
        ms: Math.round(performance.now() - t) }, [r.sky.buffer, r.land.buffer, r.near.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err?.message ?? err) });
  }
};
