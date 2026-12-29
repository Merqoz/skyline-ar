// ---------------------------------------------------------------------------
// What every part of the app shares: the page's own pieces (the screen, the
// renderer, the small map, the terrain store, the camera, GPS), your points and
// live traffic, and `app`, the running state. Created once, as the page loads;
// this file depends on none of the others in js/app/.
// ---------------------------------------------------------------------------

import { zoomForDistance } from '../config.js';
import { TileStore } from '../elevation.js';
import { LocationTracker } from '../sensors.js';
import { Camera } from '../camera.js';
import { Renderer } from '../renderer.js';
import { PoiStore } from '../poi.js';
import { TrafficFeed } from '../traffic.js';
import { Minimap } from '../minimap.js';
import { UI } from '../ui.js';

export const $ = (id) => document.getElementById(id);

/**
 * Is the big map open over the view (bigmap.js marks the page as it opens)? Then none of the view can be seen, and
 * the map wants the phone's time: the view is not drawn and Align does not look at the camera meanwhile (zooming
 * in on the map from the camera view stuttered while they went on underneath).
 */
export const mapCovers = () => document.body.classList.contains('devmap-open');

/**
 * For a promise whose failure must not stop the app but must not vanish
 * without a trace either: `.catch(logFailure('drawing your points'))` writes
 * a labelled warning to the console and resolves to `value`.
 */
export const logFailure = (what, value) => (e) => {
  console.warn(`[SkylineAR] ${what} failed:`, e?.message ?? e);
  return value;
};

export const ui = new UI();
export const canvas = $('view');
export const renderer = new Renderer(canvas);
export const minimap = new Minimap($('map'));
export const pois = new PoiStore();
export const store = new TileStore();

// Live aircraft and ships, through the user's own relay (traffic.js).
export const traffic = new TrafficFeed();
export const TRAFFIC_FRAME_MS = 250;     // moving targets redraw at 4 fps when nothing else does

/** Terrain height for placing a ship on a lake or a plane on its airfield. */
export const groundAt = (lat, lon, dist) => store.trySample(lat, lon, zoomForDistance(dist));
export const camera = new Camera($('cam'));
export const location = new LocationTracker();

export const app = {
  mode: null,            // 'ar' | 'virtual'
  running: false,
  tracker: null,         // OrientationTracker | VirtualOrientation
  dragLook: false,       // true when drags steer the view (virtual / no sensors)
  zoom: 1,               // pinch zoom: the camera picture enlarged (camera view, 1–4×) or the 3D view's lens (0.5–4×)
  horizon: null,
  rawPeaks: null,
  hiddenPeaks: [],       // named summits in range that cannot be seen (for the big map)
  pos: null,             // { lat, lon }
  gpsAccuracy: null,
  raf: 0,
  cardArmedAt: 0,         // no peeks until the view has settled after start
  lastResult: null,
  hintShown: false,
  starting: false,
  epoch: 0,              // bumped whenever a load is superseded or cancelled
  abort: null,           // AbortController for the in-flight terrain load
  wakeLock: null,
  peakArea: null,        // { lat, lon, radius, unnamed } the peak list covers
  peakInfo: null,        // where the names came from, for Settings
  namesAttempts: 0,      // requests the name servers turned away since names last came (or ⟳)
  namesNext: null,       // the area to ask about next (one waits; the newest wins)
  namesAsking: null,     // the area being asked about now
  namesTrouble: null,    // { error, kind, retryAt, saved, missing } when they did not answer
  packTrouble: null,     // { error, kind } when the summit pack could not be read
  placePackTrouble: null, // … and the place pack
  kvTrouble: null,       // { error } when Kartverket's register could not be asked
  namesTold: false,      // a toast about it has been shown (once per round)
  namesRetryTimer: 0,
  rawPlaces: null,       // towns and water names for the circle in placeArea
  rawWays: null,         // trails and roads around { lat, lon } (ways.js), when switched on
  waysAsking: null,      // { lat, lon } being fetched now
  waysAbort: null,
  waysTrouble: null,     // { error } when they could not be had
  placeGen: 0,           // newest place re-test; older ones give way
  noGpsHold: false,      // tracking without GPS: GPS positions no longer move the view
  busy: false,           // a recompute is running
  moveKeys: new Set(),
  sunTime: null,         // null = follow the clock; otherwise a chosen moment
  sunTimer: 0,
  placing: false,
  peek: null,            // subject of the tag beside the crosshair (details.js), while it is shown
  aimed: null,           // subject the crosshair rests on, lit up
  peekAsked: null,       // key of the subject a tap asked the tag for
  peekTimer: 0,
  detail: null,          // subject of the open card
  lastPick: null,        // { s, at }: the subject whose card opened last, for the big map to show
  wholePath: null,       // { id, kind, points, source }: one aircraft's or ship's whole path, shown (wholepath.js)
  islands: null,         // the view's islands found as land (islands.js), for the crosshair
  wholePathAsk: null,    // { id, busy } while it is asked for, { id, error } when that failed
  detailAbort: null,
  lightCache: new Map(), // subject + day → sunlight worked out from there
  pendingLook: null,     // face this bearing when the next 3D view opens
  trafficAt: 0,          // when moving traffic was last redrawn
  peekAt: 0,             // when the peek's figures were last refreshed
  swingRaf: 0,
  devPos: false,         // camera view standing at a map marker instead of the GPS fix
  gpsFix: null,          // the last GPS position heard, for "Back to GPS"
};

// Track without GPS (js/nogps/): the loaded module, its map layers, and who
// wants GPS positions while it holds them back. Wired further down.
export const noGps = { handle: null, loading: null, layers: null, gpsListeners: new Set() };
