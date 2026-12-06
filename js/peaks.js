// ---------------------------------------------------------------------------
// Named summits from OpenStreetMap (natural=peak / natural=volcano) via the
// Overpass API. Peaks are annotated with distance, bearing and apparent
// elevation angle from the observer, then tested for line-of-sight against
// the DEM so hidden summits don't get labelled onto the ridge in front.
// ---------------------------------------------------------------------------

import { OVERPASS_ENDPOINTS, OVERPASS_TIMEOUT_MS } from './config.js';
import { bearing, haversine } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';

export async function fetchPeaks(lat, lon, radiusM, signal) {
  const r = Math.min(Math.round(radiusM), 80000);
  const q = `[out:json][timeout:25];
(
  node["natural"="peak"](around:${r},${lat},${lon});
  node["natural"="volcano"](around:${r},${lat},${lon});
);
out body 800;`;

  let lastErr = null;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new Error('timeout')), OVERPASS_TIMEOUT_MS);
      signal?.addEventListener('abort', () => ac.abort(signal.reason), { once: true });
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(q),
          signal: ac.signal,
        });
      } finally { clearTimeout(timer); }
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return (json.elements || []).map(el => ({
        id: el.id,
        lat: el.lat,
        lon: el.lon,
        name: el.tags?.name || el.tags?.['name:en'] || null,
        ele: parseEle(el.tags?.ele),
        tags: pickTags(el.tags),
      }));
    } catch (e) {
      lastErr = e; // try the next mirror
    }
  }
  throw lastErr ?? new Error('No Overpass endpoint reachable');
}

/**
 * The few extra tags the information card uses: links out, other names, and
 * prominence where a mapper has recorded it. Everything else is dropped so a
 * few hundred peaks stay small in memory.
 */
function pickTags(t = {}) {
  const out = {};
  const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  if (str(t.wikipedia)) out.wikipedia = str(t.wikipedia);
  if (str(t.wikidata, 40)) out.wikidata = str(t.wikidata, 40);
  if (str(t['name:en'], 120)) out['name:en'] = str(t['name:en'], 120);
  if (str(t.alt_name, 240)) out.alt_name = str(t.alt_name, 240);
  const prom = parseEle(t.prominence);
  if (prom != null && prom > 0) out.prominence = prom;
  return out;
}

/**
 * OSM `ele` is free text in practice: "1234", "1234 m", "1.234,5", "4,007 ft".
 * Parse the leading number, honour an explicit feet unit, and reject values
 * outside anything on Earth so a typo can't put a summit in the stratosphere.
 */
function parseEle(v) {
  if (v == null) return null;
  let t = String(v).trim().toLowerCase();
  const feet = /(ft|feet|')\s*$/.test(t);
  t = t.replace(/(\d)[\s\u00a0]+(?=\d)/g, '$1');   // "1 200" → "1200"
  t = t.replace(/[^0-9.,+-].*$/, '').trim();
  // "1.234,5" is European decimal notation; "1,234.5" is thousands-separated.
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  const n = parseFloat(t);
  if (!Number.isFinite(n)) return null;
  const m = feet ? n * 0.3048 : n;
  return (m > -500 && m < 9000) ? m : null;
}

/**
 * Enrich raw peaks with geometry relative to the observer, fill missing
 * elevations from the DEM, run visibility tests, and keep a sane, sorted set.
 */
export async function annotatePeaks(rawPeaks, store, horizon, { includeUnnamed }) {
  const { lat, lon, obsElev, maxDist } = horizon;
  const peaks = [];

  for (const p of rawPeaks) {
    if (!includeUnnamed && !p.name) continue;

    const dist = haversine(lat, lon, p.lat, p.lon);
    if (dist < 150 || dist > maxDist) continue;

    // Two heights, deliberately. The OSM `ele` tag is the authoritative
    // number to SHOW. But the visibility test marches through the DEM, and
    // the two disagree by tens of metres all the time — if the tag is the
    // lower of the pair, the terrain at the summit rises above the peak's
    // own computed angle and a plainly visible mountain gets culled as
    // "hidden behind something". So geometry uses whichever is higher.
    const demEle = await store.sample(p.lat, p.lon, dist);
    const ele = p.ele ?? demEle;
    const eleGeom = Math.max(ele, demEle);

    peaks.push({
      ...p,
      ele,
      eleSource: p.ele != null ? 'map' : 'dem',
      eleGeom,
      dist,
      az: bearing(lat, lon, p.lat, p.lon),
      angle: apparentAngle(eleGeom, obsElev, dist),
    });
  }

  // Biggest first; cap the candidate set before the (pricier) LOS tests.
  peaks.sort((a, b) => (b.eleGeom ?? 0) - (a.eleGeom ?? 0));

  // Drop duplicate nodes for the same summit (OSM often has several).
  const deduped = [];
  for (const p of peaks) {
    if (!deduped.some(q => haversine(p.lat, p.lon, q.lat, q.lon) < 150)) deduped.push(p);
  }
  const candidates = deduped.slice(0, 140);

  let since = performance.now();
  for (const p of candidates) {
    // Line-of-sight tests are pure maths once tiles are cached; breathe
    // every few milliseconds so the view keeps rendering while they run.
    if (performance.now() - since > 12) {
      await new Promise(r => setTimeout(r, 0));
      since = performance.now();
    }
    const hAng = horizonAngleAt(horizon, p.az);
    if (p.angle >= hAng - 0.12) {
      // At (or above) the computed skyline → it *is* the skyline here.
      p.visible = true;
      p.onSkyline = true;
    } else {
      // Below the skyline: could still be a visible foreground summit.
      p.onSkyline = false;
      p.visible = await isPeakVisible(store, lat, lon, obsElev, { ...p, ele: p.eleGeom });
    }

    // Label priority. "Relief" is how far the summit stands clear of the
    // horizon a couple of degrees to either side — a cheap prominence proxy.
    // A lone horn outranks a high point on a long plateau, which is what the
    // eye actually looks for.
    const relief = p.angle - Math.max(
      horizonAngleAt(horizon, p.az - 2.5),
      horizonAngleAt(horizon, p.az + 2.5));
    p.relief = relief;
    p.score = relief * 2.5 + p.angle + (p.onSkyline ? 1.5 : 0);
  }

  return candidates.filter(p => p.visible);
}
