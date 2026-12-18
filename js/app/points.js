// ---------------------------------------------------------------------------
// Your own points: drawing them, dropping a new one with the crosshair or a
// tap, editing, deleting, export and import.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { RAD, cardinal, clamp, fmtDist, fmtElev, wrap360 } from '../geo.js';
import { pickPoint } from '../horizon.js';
import { annotatePois } from '../poi.js';
import { $, app, canvas, pois, renderer, store, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';
import { clearPeek } from './cards.js';

// ===========================================================================
// Points of interest
// ===========================================================================

/** Re-test every saved point against the view from where we now stand. */
export async function refreshPois(epoch = app.epoch) {
  ui.setPoiCount(pois.size);
  if (!app.horizon || !settings.showPois) { renderer.setPois([]); invalidate(); return; }
  const list = await annotatePois(pois.list(), store, app.horizon,
    { showHidden: settings.showHiddenPois });
  if (epoch !== app.epoch || !app.running) return;
  renderer.setPois(list);
  invalidate();
}

/** Arm or disarm the crosshair for dropping a new point. */
export function setPlacing(on) {
  app.placing = on;
  renderer.placing = on;
  if (on) { ui.closeDetail(); clearPeek(); }
  $('btnAddPoi').classList.toggle('armed', on);
  ui.hint(on);
  if (on) {
    $('hint').textContent = app.mode === 'ar'
      ? 'Aim at the spot on the mountain and tap to mark it'
      : 'Tap the spot you want to mark — on the view or on the map';
  }
  invalidate();
}

/** Turn a point on screen into a place on the ground, and open the editor. */
export function placeFromScreen(x, y) {
  if (!app.horizon || !app.lastResult) return false;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const focal = focalPx();
  const basis = app.tracker.getBasis();

  // Screen point → a direction in the world, through the same pinhole model
  // everything else is drawn with.
  const cx = (x - w / 2) / focal, cy = -(y - h / 2) / focal;
  const d = {
    x: basis.f.x + cx * basis.r.x + cy * basis.u.x,
    y: basis.f.y + cx * basis.r.y + cy * basis.u.y,
    z: basis.f.z + cx * basis.r.z + cy * basis.u.z,
  };
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const az = wrap360(Math.atan2(d.x / len, d.y / len) * RAD);
  const el = Math.asin(clamp(d.z / len, -1, 1)) * RAD;

  const hit = pickPoint(app.horizon, az, el);
  if (!hit) {
    ui.toast('That is sky — aim at the ground or a ridge.', { ttl: 3000 });
    return false;
  }
  openPoiDraft(hit);
  return true;
}

export function openPoiDraft(hit, { title = '', kind = 'note' } = {}) {
  setPlacing(false);
  clearPeek();
  ui.openPoiEditor({
    lat: hit.lat, lon: hit.lon, elev: hit.elev, kind, title,
    where: `${fmtElev(hit.elev)} · ${fmtDist(hit.dist)} away · ${cardinal(hit.az)} ${Math.round(hit.az)}° · ${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)}`,
  });
}

export function openPoiForEdit(p) {
  clearPeek();
  ui.openPoiEditor({
    id: p.id, lat: p.lat, lon: p.lon, elev: p.elev,
    title: p.title, note: p.note, kind: p.kind,
    where: `${p.elev != null ? fmtElev(p.elev) : '—'} · ${fmtDist(p.dist ?? 0)} away · ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`,
  }, { existing: true });
}

ui.onPoiSave = async (draft) => {
  const title = draft.title || 'Untitled';
  if (draft.id) pois.update(draft.id, { ...draft, title });
  else pois.add({ ...draft, title });
  if (pois.lastError) ui.toast(pois.lastError, { error: true, ttl: 7000 });
  ui.closePoiEditor();
  await refreshPois();
  ui.toast(draft.id ? 'Point updated' : `Marked “${title}”`, { ttl: 2500 });
};

ui.onPoiDelete = async (id) => {
  const p = pois.get(id);
  pois.remove(id);
  ui.closePoiEditor();
  renderer.selectedPoiId = null;
  await refreshPois();
  ui.toast(`Deleted “${p?.title ?? 'point'}”`, {
    actionLabel: 'Undo',
    action: async () => { if (p) { pois.add(p); await refreshPois(); } },
    ttl: 7000,
  });
};

ui.onPoisToggled = () => refreshPois();

ui.onPoiExport = () => {
  if (!pois.size) { ui.toast('Nothing to export yet.', { ttl: 2500 }); return; }
  const blob = new Blob([pois.exportJson()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `skylinear-points-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  ui.toast(`Exported ${pois.size} point${pois.size === 1 ? '' : 's'}.`, { ttl: 3000 });
};

ui.poiCount = () => pois.size;

ui.onPoiClear = async () => {
  const gone = pois.list();
  pois.clear();
  renderer.selectedPoiId = null;
  ui.closePoiEditor();
  await refreshPois();
  ui.toast(`Deleted all ${gone.length} point${gone.length === 1 ? '' : 's'}`, {
    actionLabel: 'Undo',
    action: async () => { pois.restore(gone); await refreshPois(); },
    ttl: 9000,
  });
};

ui.onPoiImport = async (file) => {
  try {
    const res = pois.importJson(await file.text());
    if (!res.ok) { ui.toast(res.error, { error: true, ttl: 5000 }); return; }
    await refreshPois();
    ui.toast(`Imported ${res.added} point${res.added === 1 ? '' : 's'}` +
      (res.skipped ? `, skipped ${res.skipped} already here` : ''), { ttl: 4000 });
  } catch (_) {
    ui.toast('Could not read that file.', { error: true, ttl: 4000 });
  }
};

$('btnAddPoi').onclick = () => {
  if (!app.horizon) { ui.toast('Wait for the terrain to load first.', { ttl: 2500 }); return; }
  if (app.placing) { setPlacing(false); return; }
  setPlacing(true);
};
