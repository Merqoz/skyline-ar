// ---------------------------------------------------------------------------
// The big map with real map detail: towns, roads, paths, water and
// their names, from OpenStreetMap as an open vector map (OpenFreeMap),
// drawn by MapLibre GL — with the skyline's own elevation tiles as hill
// shading. Kartverket's topographic map of Norway is the alternative base.
//
// MapLibre is vendored (vendor/maplibre) and loaded only when the map first
// opens. Without WebGL, or if it will not load, main.js keeps the terrain-
// only canvas map (devmap.js). If the vector style cannot be fetched
// (offline), this map shows a style of its own instead: elevation tint and
// shading from the tiles the skyline already caches.
//
// It has the same surface as DevMap — open, close, marker, zoomBy, centreOn,
// bringTo, handleKey, getScene, onMarker, onPick — plus flyTo for search
// results and setBase.
//
// Summit names come from the app (seen from the viewpoint, and the others
// around), so the open map's own peak labels are hidden while the map looks
// at the area the app has names for. Kartverket's topo map letters its own
// names into the picture, so there the app draws the marks alone.
//
// Hiking trails, when switched on, are drawn into the open map from its own
// tiles — red and dashed, over its paths, everywhere the tiles hold them
// (the marked ones from zoom 12, every path from 14). Kartverket's topo map
// draws its own; the terrain-only map gets the app's ways (ways.js) around
// the viewpoint instead, on the overlay.
// Zoom figures outside this file use the 256-px scale DevMap uses; MapLibre
// counts one less (its tiles are 512 px), converted at the edges here.
// ---------------------------------------------------------------------------

import { drawOverlay, drawScaleBar, frameView, metresPerPx, namesAt, pickAt, zoomToFit, MIN_ZOOM } from './devmap.js';
import { haversine } from './geo.js';
import { zoomFor } from './places.js';

export const BASEMAPS = {
  map: {
    name: 'Map',
    style: 'https://tiles.openfreemap.org/styles/liberty',
  },
  topo: {
    name: 'Norway topo',
    tiles: 'https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png',
    attribution: '© <a href="https://www.kartverket.no/" target="_blank" rel="noopener">Kartverket</a> (CC BY 4.0)',
    bounds: [4.0, 57.8, 31.6, 71.4],                      // mainland Norway
  },
};

const DEM = 'skyline-dem';
const STYLE_TIMEOUT_MS = 9000;
const GL_MAX_ZOOM = 17;
const MAX_PIXEL_RATIO = 2;

// Elevation colours pinned to metres, the same ramp the canvas map uses.
const RELIEF = ['interpolate', ['linear'], ['elevation'],
  0, '#16263c', 0.5, '#2c3e34', 250, '#3c4e3c', 600, '#54604c', 1000, '#6c6e5e',
  1400, '#868474', 1800, '#a8a89e', 2300, '#dadcd6'];

const HILLSHADE = {
  id: 'skyline-hillshade', type: 'hillshade', source: DEM,
  paint: {
    'hillshade-exaggeration': 0.45,
    'hillshade-illumination-direction': 315,
    'hillshade-shadow-color': 'rgba(36, 44, 56, 0.62)',
    'hillshade-highlight-color': 'rgba(255, 255, 255, 0.24)',
    'hillshade-accent-color': 'rgba(36, 44, 56, 0.22)',
  },
};

/** The open map's trail layers: a pale edge, then the trail itself. */
export const TRAIL_LAYERS = ['skyline-trail-edge', 'skyline-trail'];
// The same ways ways.js calls trails: paths and tracks, but no tunnels, and
// footways and cycleways only unpaved (paved, they are a town's pavements).
const TRAIL_FILTER = ['all',
  ['!=', ['get', 'brunnel'], 'tunnel'],
  ['any',
    ['==', ['get', 'class'], 'track'],
    ['all',
      ['==', ['get', 'class'], 'path'],
      ['!', ['in', ['get', 'subclass'], ['literal', ['corridor', 'platform', 'pedestrian']]]],
      ['any',
        ['!', ['in', ['get', 'subclass'], ['literal', ['footway', 'cycleway', 'steps']]]],
        ['==', ['get', 'surface'], 'unpaved'],
        ['all', ['==', ['get', 'subclass'], 'steps'], ['!=', ['get', 'surface'], 'paved']],
      ],
    ],
  ],
];

/**
 * A vector style with the app's trail layers slid in under its labels,
 * shown or not as `trails` says. They read the style's own vector source;
 * a style without one is left as it is.
 */
export function withTrails(style, { trails = false } = {}) {
  const source = Object.keys(style.sources ?? {}).find(k => style.sources[k]?.type === 'vector');
  if (!source) return style;
  const layers = [...(style.layers ?? [])];
  const at = layers.findIndex(l => l.type === 'symbol');
  const visibility = trails ? 'visible' : 'none';
  const base = { type: 'line', source, 'source-layer': 'transportation', minzoom: 11, filter: TRAIL_FILTER };
  layers.splice(at < 0 ? layers.length : at, 0,
    { ...base, id: TRAIL_LAYERS[0], layout: { visibility, 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': 'rgba(255,255,255,0.85)', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.2, 16, 5.5] } },
    { ...base, id: TRAIL_LAYERS[1], layout: { visibility, 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'class'], 'track', '#b0652e', '#d8322a'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.1, 16, 2.8],
        'line-dasharray': [2.2, 1.4],
      } });
  return { ...style, layers };
}

/**
 * A vector style with its 3D buildings laid flat: each fill-extrusion layer becomes a plain fill of the same colour
 * and opacity, in its place, outlined as the style's own flat buildings are. The map is never tilted, so from
 * straight above the two look alike — but the extrusions (from zoom 14 in the open map, translucent, drawn apart and
 * laid over) were much of what made zooming in close heavy on a phone.
 */
export function withFlatBuildings(style) {
  const layers = style.layers ?? [];
  if (!layers.some(l => l.type === 'fill-extrusion')) return style;
  return {
    ...style,
    layers: layers.map((l) => {
      if (l.type !== 'fill-extrusion') return l;
      const p = l.paint ?? {};
      const flat = layers.find(f => f.type === 'fill' && f.source === l.source && f['source-layer'] === l['source-layer']);
      const paint = { 'fill-color': p['fill-extrusion-color'] ?? '#cccccc' };
      if (p['fill-extrusion-opacity'] != null) paint['fill-opacity'] = p['fill-extrusion-opacity'];
      if (flat?.paint?.['fill-outline-color'] != null) paint['fill-outline-color'] = flat.paint['fill-outline-color'];
      return { ...l, type: 'fill', layout: { visibility: l.layout?.visibility ?? 'visible' }, paint };
    }),
  };
}

/** Can this browser draw WebGL 2 at all? MapLibre needs it. */
export function hasWebGL() {
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}

let lib = null;
/** MapLibre's module and stylesheet, fetched once, on first use. */
export function loadMapLibre(base = new URL('../vendor/maplibre/', import.meta.url)) {
  if (!lib) {
    if (!document.querySelector('link[data-maplibre]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL('maplibre-gl.css', base).href;
      link.dataset.maplibre = '';
      document.head.append(link);
    }
    // Shipped as .js (see vendor/maplibre/README.md), so MapLibre is told
    // where its worker is rather than guessing the .mjs name.
    lib = import(new URL('maplibre-gl.js', base).href).then((m) => {
      m.setWorkerUrl(new URL('maplibre-gl-worker.js', base).href);
      return m;
    });
    lib.catch(() => { lib = null; });                    // a failed load may be retried later
  }
  return lib;
}

/** A vector style with the skyline's hill shading slid in under roads and labels. */
export function withShading(style, dem) {
  const layers = [...(style.layers ?? [])];
  const at = layers.findIndex(l => l.type === 'symbol' || /^(tunnel|road|bridge|building|highway|aeroway)/.test(l.id));
  layers.splice(at < 0 ? layers.length : at, 0, HILLSHADE);
  return { ...style, sources: { ...style.sources, [DEM]: dem }, layers };
}

export class GlDevMap {
  /**
   * `container` holds the GL map; `overlay` is a canvas laid over it (with
   * pointer-events off) for the viewpoint, viewshed, traffic and marker.
   * `demTiles()` gives the elevation tile template; `maplibre` is the module.
   */
  constructor(container, overlay, { demTiles, maplibre, fetchImpl }) {
    this.container = container;
    this.overlay = overlay;
    this.octx = overlay.getContext('2d');
    this.demTiles = demTiles;
    this.lib = maplibre;
    this.fetch = fetchImpl ?? ((u, o) => fetch(u, o));
    this.map = null;
    this.isOpen = false;
    this.marker = null;
    this.base = 'map';
    this.styleCache = null;
    this.lastView = null;
    this.getScene = () => ({});
    this.onMarker = null;
    this.onPick = null;            // (hit) a summit, aircraft, ship or point was tapped
    this.hits = [];                // what the overlay drew that a tap can pick
    this.ownPeakLabels = null;     // the open map's own peak label layers: shown or not
    this.onNotice = null;          // (text) when a base map could not be had
    this.onUserMove = null;        // the person dragged the map (stops following)
    this.coveredBelow = () => 0;   // px of the map's bottom hidden under the card
    this.dirty = true;
    this.raf = 0;
    this.lastDraw = 0;
    this.topo = { errors: 0, ok: false };
    this.light = false;            // is the base map light (overlay drawn darker)?
    this.trails = false;           // the open map's trail layers shown
    this.ownWays = false;          // the style draws ways itself (the open map, Kartverket's topo)
  }

  /**
   * Trails switched on or off: the open map shows them from its own tiles;
   * other base maps get the app's ways on the overlay (getScene().ways).
   */
  setTrails(on) {
    this.trails = !!on;
    const map = this.map;
    if (map?.isStyleLoaded?.()) {
      for (const id of TRAIL_LAYERS) {
        try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); } catch { /* the style changed under us */ }
      }
    }
    this.invalidate();
  }

  /** The view in the 256-px scale: { center: { lat, lon }, zoom }. */
  get view() {
    if (!this.map) return this.lastView;
    const c = this.map.getCenter();
    return { center: { lat: c.lat, lon: c.lng }, zoom: this.map.getZoom() + 1 };
  }

  open({ center, fitRadius, frame }) {
    const w = this.container.clientWidth || 390, h = this.container.clientHeight || 700;
    let zoom = this.lastView?.zoom ?? zoomToFit(center.lat, (fitRadius ?? 50000) * 1.15, Math.min(w, h));
    let at = this.marker ?? center;
    if (frame?.points?.length) {
      const v = frameView(frame.points, w, h, { pad: frame.pad, maxZoom: frame.maxZoom, slack: frame.slack });
      at = v.center;
      zoom = v.zoom;
    }
    this.isOpen = true;
    if (!this.map) this._create(at, zoom);
    else {
      this.map.resize();
      this.map.jumpTo({ center: [at.lon, at.lat], zoom: zoom - 1 });
    }
    this.invalidate();
    this._loop();
  }

  close() {
    if (this.map) this.lastView = this.view;
    this.isOpen = false;
    cancelAnimationFrame(this.raf);
  }

  invalidate() { this.dirty = true; }

  // ---- building the map ----

  _create(at, zoom) {
    const { Map } = this.lib;
    // Terrain first (local, instant); the detailed style replaces it once fetched.
    this.map = new Map({
      container: this.container,
      style: this._terrainStyle(),
      center: [at.lon, at.lat],
      zoom: zoom - 1,
      minZoom: MIN_ZOOM - 1,
      maxZoom: GL_MAX_ZOOM,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      keyboard: false,
      attributionControl: { compact: true },
      fadeDuration: 120,
      // no sharper than twice the CSS pixels: an iPhone's screen has three to one, and drawing every layer at that
      // is more than twice the work for a map that looks no different held in the hand
      pixelRatio: Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1),
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.on('move', () => this.invalidate());
    this.map.on('dragstart', () => this.onUserMove?.());
    this.map.on('resize', () => this.invalidate());
    this.map.on('click', (e) => {
      const hit = e.point ? pickAt(this.hits, e.point.x, e.point.y) : null;
      if (hit && this.onPick) this.onPick(hit);
      else this.placeMarker({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });
    this.map.on('styledata', () => { this.ownPeakLabels = null; });
    this.map.on('error', (e) => this._onError(e));
    this.map.on('sourcedata', (e) => { if (e.sourceId === 'topo' && e.tile) this.topo.ok = true; });
    this._applyBase(this.base);
  }

  _dem() {
    return {
      type: 'raster-dem', tiles: [this.demTiles()], tileSize: 256, maxzoom: 14, encoding: 'terrarium',
      attribution: 'Terrain Tiles by Mapzen / AWS Open Data',
    };
  }

  _terrainStyle() {
    return {
      version: 8,
      sources: { [DEM]: this._dem() },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#161b22' } },
        { id: 'skyline-relief', type: 'color-relief', source: DEM, paint: { 'color-relief-color': RELIEF } },
        { ...HILLSHADE, paint: { ...HILLSHADE.paint, 'hillshade-exaggeration': 0.6, 'hillshade-highlight-color': 'rgba(255,255,255,0.3)' } },
      ],
    };
  }

  _topoStyle() {
    const t = BASEMAPS.topo;
    return {
      version: 8,
      sources: {
        [DEM]: this._dem(),
        topo: { type: 'raster', tiles: [t.tiles], tileSize: 256, maxzoom: 17, bounds: t.bounds, attribution: t.attribution },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#e4e7e1' } },
        { ...HILLSHADE, paint: { ...HILLSHADE.paint, 'hillshade-exaggeration': 0.5 } },   // shows outside Norway
        { id: 'topo', type: 'raster', source: 'topo', paint: { 'raster-fade-duration': 120 } },
      ],
    };
  }

  async _detailStyle() {
    if (this.styleCache) return this.styleCache;
    const res = await this.fetch(BASEMAPS.map.style, { signal: AbortSignal.timeout(STYLE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const style = await res.json();
    if (!style?.layers?.length) throw new Error('not a map style');
    this.styleCache = style;
    return style;
  }

  async _applyBase(base) {
    this.base = base;
    if (base === 'topo') {
      this.topo = { errors: 0, ok: false };
      this._setStyle(this._topoStyle(), true);
      this.ownWays = true;                               // Kartverket's map draws its paths and roads
      return;
    }
    try {
      const style = await this._detailStyle();
      if (this.base !== base || !this.map) return;        // switched meanwhile
      this._setStyle(withTrails(withShading(withFlatBuildings(style), this._dem()), { trails: this.trails }), true);
      this.ownWays = true;
    } catch {
      if (this.base !== base || !this.map) return;
      this._setStyle(this._terrainStyle(), false);
      this.ownWays = false;
      this.onNotice?.('No connection for map details, so this is terrain only.');
    }
  }

  _setStyle(style, light) {
    this.map.setStyle(style, { diff: false });
    this.light = light;
    this.invalidate();
  }

  _onError(e) {
    // A topo tile that will not load (no CORS, no network): after a few with
    // none at all succeeding, go back to the open map rather than a blank.
    if (this.base === 'topo' && e?.sourceId === 'topo' && !this.topo.ok && ++this.topo.errors >= 4) {
      this.onNotice?.('Kartverket’s topo map would not load here, so the open map is back.');
      this.setBase('map');
    }
  }

  /** 'map' (OpenFreeMap, worldwide) or 'topo' (Kartverket, Norway). */
  setBase(base) {
    if (!BASEMAPS[base] || base === this.base || !this.map) return;
    this._applyBase(base);
  }

  // ---- moving ----

  placeMarker(m) {
    this.marker = m ? { lat: m.lat, lon: m.lon, ...(m.name ? { name: m.name } : {}) } : null;
    this.invalidate();
    this.onMarker?.(this.marker);
  }

  zoomBy(dz, sx, sy) {
    const around = sx != null ? this.map.unproject([sx, sy]) : undefined;
    this.map.easeTo({ zoom: this.map.getZoom() + dz, duration: 220, around });
  }

  centreOn(lat, lon) {
    this.map.easeTo({ center: [lon, lat], duration: 350 });
  }

  /** Ease the map (not the zoom) so that (lat, lon) lands at screen point (x, y). */
  bringTo(lat, lon, x, y) {
    const s = this.map.project([lon, lat]);
    this.map.panBy([s.x - x, s.y - y], { duration: 350 });
  }

  /** Go to a search result: its whole extent when it has one. */
  flyTo(r) {
    const z = zoomFor(r, Math.min(this.container.clientWidth, this.container.clientHeight)) - 1;
    const padding = { top: 96, bottom: 200, left: 36, right: 72 };
    if (r.bbox) {
      const [w, s, e, n] = r.bbox;
      this.map.fitBounds([[w, s], [e, n]], { padding, maxZoom: Math.max(z, 3), duration: 900 });
    } else {
      this.map.flyTo({ center: [r.lon, r.lat], zoom: z, speed: 1.5, padding });
    }
  }

  handleKey(e) {
    if (!this.isOpen || !this.map) return false;
    const k = e.key, step = 90;
    if (k === '+' || k === '=') this.zoomBy(1);
    else if (k === '-' || k === '_') this.zoomBy(-1);
    else if (k === 'ArrowUp') this.map.panBy([0, -step], { duration: 120 });
    else if (k === 'ArrowDown') this.map.panBy([0, step], { duration: 120 });
    else if (k === 'ArrowLeft') this.map.panBy([-step, 0], { duration: 120 });
    else if (k === 'ArrowRight') this.map.panBy([step, 0], { duration: 120 });
    else return false;
    if (k.startsWith('Arrow')) this.onUserMove?.();
    e.preventDefault();
    return true;
  }

  /** Where (lat, lon) is on screen now, in CSS px. */
  screenOf(lat, lon) {
    const p = this.map.project([lon, lat]);
    return { x: p.x, y: p.y };
  }

  size() { return { w: this.container.clientWidth, h: this.container.clientHeight }; }

  /** Show all of `points` (see frameView), easing there. */
  frameTo(points, opts = {}) {
    const v = frameView(points, this.container.clientWidth, this.container.clientHeight, opts);
    this.map.easeTo({ center: [v.center.lon, v.center.lat], zoom: v.zoom - 1, duration: 700 });
  }

  // ---- the overlay ----

  _loop() {
    const frame = (t) => {
      if (!this.isOpen) return;
      if (this.dirty || t - this.lastDraw > 400) {            // traffic moves on its own
        this.dirty = false;
        this.lastDraw = t;
        this.render();
      }
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  render() {
    const cv = this.overlay, ctx = this.octx, map = this.map;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h || !map) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const z = map.getZoom() + 1;
    let scene = this.getScene() ?? {};
    this._showOwnPeakLabels(!coversCentre(scene.namesArea, map.getCenter()));
    // A base map with paths and roads of its own needs none of the app's.
    if (this.ownWays && scene.ways) scene = { ...scene, ways: null };
    this.hits = drawOverlay(ctx, w, h, scene, {
      project: (lat, lon) => { const p = map.project([lon, lat]); return { x: p.x, y: p.y }; },
      metresPerPx: (lat) => metresPerPx(lat, z),
      marker: this.marker,
      // The topo map letters its own names into the picture.
      names: this.base === 'topo' ? { seen: false, hidden: false } : namesAt(z),
      light: this.light,
    });
    drawScaleBar(ctx, w, h, metresPerPx(map.getCenter().lat, z), this.light, this.coveredBelow());
  }

  /** Show or hide the open map's own summit labels (its mountain_peak layers). */
  _showOwnPeakLabels(show) {
    const map = this.map;
    if (!map?.isStyleLoaded?.()) return;
    if (!this.ownPeakLabels) {
      const ids = (map.getStyle()?.layers ?? []).filter(l => l.type === 'symbol' && l['source-layer'] === 'mountain_peak').map(l => l.id);
      this.ownPeakLabels = { ids, shown: null };
    }
    if (this.ownPeakLabels.shown === show) return;
    this.ownPeakLabels.shown = show;
    for (const id of this.ownPeakLabels.ids) {
      try { map.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none'); } catch { /* the style changed under us */ }
    }
  }
}

/** Is the map's centre ({ lat, lng }) inside the circle the app has summit names for? */
function coversCentre(area, c) {
  return !!area && haversine(area.lat, area.lon, c.lat, c.lng) < area.radius;
}
