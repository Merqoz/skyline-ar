// ---------------------------------------------------------------------------
// Drawing the tracked position on the maps.
//
//   glacier blue  — the track so far and where the boat is now, with its
//                   uncertainty: the solid ellipse is 1σ (about two chances
//                   in three), the dashed one 2σ
//   lichen        — each fix from the skyline
//   white, dotted — GPS, only while comparing (the answer key)
//
// `S(lat, lon)` gives screen pixels; the same functions serve the big map
// and the compass map, which pass a smaller `scale`.
// ---------------------------------------------------------------------------

const GLACIER = '143,198,230', LICHEN = '205,220,106', INK = '8,10,13';

/** Points around an ellipse (semi-axes a, b metres; a's direction ° from north) about (lat, lon). */
export function ellipsePoints(lat, lon, { a, b, angle }, k = 1, n = 48) {
  const out = [];
  const th = angle * Math.PI / 180;
  const ax = Math.sin(th), ay = Math.cos(th);          // along a (east, north)
  const bx = Math.cos(th), by = -Math.sin(th);         // along b
  const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    const e = k * (a * Math.cos(t) * ax + b * Math.sin(t) * bx);
    const no = k * (a * Math.cos(t) * ay + b * Math.sin(t) * by);
    out.push({ lat: lat + no / ky, lon: lon + e / kx });
  }
  return out;
}

function path(ctx, S, pts) {
  ctx.beginPath();
  let first = true;
  for (const p of pts) {
    const s = S(p.lat, p.lon);
    if (first) { ctx.moveTo(s.x, s.y); first = false; } else ctx.lineTo(s.x, s.y);
  }
}

/**
 * Draw `data` (NoGpsTracker.overlay()). scale: 1 on the big map, smaller on
 * the compass map; light: the base map is light (inks get a dark halo).
 */
export function drawTracking(ctx, S, data, { scale = 1, light = false } = {}) {
  if (!data?.here) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // GPS, the answer key.
  if (data.gpsTrack?.length > 1) {
    path(ctx, S, data.gpsTrack);
    ctx.setLineDash([1.5 * scale, 4 * scale]);
    ctx.lineWidth = 3 * scale; ctx.strokeStyle = `rgba(${INK},0.55)`; ctx.stroke();
    ctx.lineWidth = 1.6 * scale; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke();
    ctx.setLineDash([]);
  }
  if (data.gps) {
    const g = S(data.gps.lat, data.gps.lon);
    ctx.beginPath(); ctx.arc(g.x, g.y, 3.5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,1)'; ctx.strokeStyle = `rgba(${INK},0.8)`; ctx.lineWidth = 1.2 * scale;
    ctx.fill(); ctx.stroke();
  }

  // The track so far.
  if (data.track?.length > 1) {
    path(ctx, S, [...data.track, data.here]);
    // A dark edge keeps the blue line readable on water as well as on land.
    ctx.lineWidth = 5.2 * scale; ctx.strokeStyle = `rgba(${INK},${light ? 0.55 : 0.65})`; ctx.stroke();
    ctx.lineWidth = 2.4 * scale; ctx.strokeStyle = `rgba(${GLACIER},1)`; ctx.stroke();
  }
  if (data.origin) {
    const o = S(data.origin.lat, data.origin.lon);
    ctx.beginPath(); ctx.arc(o.x, o.y, 4.5 * scale, 0, Math.PI * 2);
    ctx.lineWidth = 2 * scale; ctx.strokeStyle = `rgba(${GLACIER},1)`; ctx.stroke();
  }

  // Fixes.
  for (const f of data.fixes ?? []) {
    const s = S(f.lat, f.lon);
    ctx.beginPath();
    ctx.moveTo(s.x, s.y - 4.5 * scale); ctx.lineTo(s.x + 4.5 * scale, s.y);
    ctx.lineTo(s.x, s.y + 4.5 * scale); ctx.lineTo(s.x - 4.5 * scale, s.y); ctx.closePath();
    ctx.fillStyle = `rgba(${LICHEN},1)`; ctx.strokeStyle = `rgba(${INK},0.75)`; ctx.lineWidth = 1.1 * scale;
    ctx.fill(); ctx.stroke();
  }

  // Where it is now, and how sure.
  const { here, ellipse } = data;
  if (ellipse) {
    path(ctx, S, ellipsePoints(here.lat, here.lon, ellipse, 2));
    ctx.setLineDash([4 * scale, 5 * scale]);
    ctx.lineWidth = 3 * scale; ctx.strokeStyle = `rgba(${INK},0.35)`; ctx.stroke();
    ctx.lineWidth = 1.4 * scale; ctx.strokeStyle = `rgba(${GLACIER},0.9)`; ctx.stroke();
    ctx.setLineDash([]);
    path(ctx, S, ellipsePoints(here.lat, here.lon, ellipse, 1));
    ctx.fillStyle = `rgba(${GLACIER},0.22)`; ctx.fill();
    ctx.lineWidth = 3.4 * scale; ctx.strokeStyle = `rgba(${INK},0.4)`; ctx.stroke();
    ctx.lineWidth = 1.6 * scale; ctx.strokeStyle = `rgba(${GLACIER},1)`; ctx.stroke();
  }
  const h = S(here.lat, here.lon);
  ctx.beginPath(); ctx.arc(h.x, h.y, 5.5 * scale, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(${GLACIER},1)`; ctx.fill();
  ctx.lineWidth = 2 * scale; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke();
  ctx.restore();
}
