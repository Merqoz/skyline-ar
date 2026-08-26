// ---------------------------------------------------------------------------
// Named summits from OpenStreetMap (natural=peak / natural=volcano) via the
// Overpass API. Peaks are annotated with distance, bearing and apparent
// elevation angle from the observer, then tested for line-of-sight against
// the DEM so hidden summits don't get labelled onto the ridge in front.
// ---------------------------------------------------------------------------

import { OVERPASS_ENDPOINTS } from './config.js';
import { bearing, haversine } from './geo.js';
import { apparentAngle, horizonAngleAt, isPeakVisible } from './horizon.js';

export async function fetchPeaks(lat, lon, radiusM) {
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
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return (json.elements || []).map(el => ({
        id: el.id,
        lat: el.lat,
        lon: el.lon,
        name: el.tags?.name || el.tags?.['name:en'] || null,
        ele: parseEle(el.tags?.ele),
      }));
    } catch (e) {
      lastErr = e; // try the next mirror
    }
  }
  throw lastErr ?? new Error('No Overpass endpoint reachable');
}

function parseEle(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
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

    let ele = p.ele;
    if (ele == null) ele = await store.sample(p.lat, p.lon, dist);

    peaks.push({
      ...p,
      ele,
      dist,
      az: bearing(lat, lon, p.lat, p.lon),
      angle: apparentAngle(ele, obsElev, dist),
    });
  }

  // Biggest first; cap the candidate set before the (pricier) LOS tests.
  peaks.sort((a, b) => (b.ele ?? 0) - (a.ele ?? 0));
  const candidates = peaks.slice(0, 140);

  for (const p of candidates) {
    const hAng = horizonAngleAt(horizon, p.az);
    if (p.angle >= hAng - 0.12) {
      // At (or above) the computed skyline → it *is* the skyline here.
      p.visible = true;
      p.onSkyline = true;
    } else {
      // Below the skyline: could still be a visible foreground summit.
      p.onSkyline = false;
      p.visible = await isPeakVisible(store, lat, lon, obsElev, p);
    }
  }

  return candidates.filter(p => p.visible);
}
