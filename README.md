# SkylineAR

A free, browser-based PeakVisor-style mountain identifier. Point your phone at
the horizon and the app draws the **terrain contour** (skyline + inner ridge
lines) over the live camera image, computed from real elevation data for
exactly where you stand — with **peak names, heights and distances** from
OpenStreetMap.

No installs, no API keys, no backend, no build step. Plain HTML + ES modules.

```
skyline-ar/
├── index.html              entry point + all UI markup
├── manifest.webmanifest    add-to-home-screen support
├── sw.js                   service worker: offline terrain tile cache
├── package.json            npm test / npm start
├── css/
│   └── style.css           alpine-instrument HUD styling
├── js/
│   ├── main.js             app state machine, gestures, render loop
│   ├── config.js           data sources, constants, persisted settings
│   ├── geo.js              geodesy: bearings, mercator, formatting
│   ├── elevation.js        DEM tile store (fetch, decode, LRU, sampling)
│   ├── horizon.js          360° ray-marcher → skyline + ridge bands
│   ├── peaks.js            Overpass peak fetch + line-of-sight tests
│   ├── sensors.js          device orientation → camera basis, GPS
│   ├── camera.js           rear camera stream
│   ├── align.js            auto-align: skyline detection + matching
│   ├── renderer.js         canvas: contour, 3D terrain, labels, instruments
│   ├── minimap.js          plan view: hillshade, viewshed, drag-to-move
│   └── ui.js               DOM panels, toasts, settings bindings
└── test/
    ├── engine.test.mjs      76 checks on the pure math
    ├── render.test.mjs      headless draw test, 13 scenarios
    ├── minimap.test.mjs     map projection + relief, 16 checks
    └── integration.test.mjs mocked-network data flow (npm test)
```

## Run it (2 minutes)

The camera, GPS and compass APIs only work on **HTTPS** (or `localhost`), so
the app must be hosted — any static host works:

**Option A — GitHub Pages (recommended, free, permanent)**
1. Create a repository and upload this folder's contents (drag & drop works
   on github.com — upload `index.html`, `manifest.webmanifest`, and the
   `css/` and `js/` folders).
2. Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / root.
3. Open `https://<you>.github.io/<repo>/` on your phone. Done.

**Option B — Netlify Drop**
Go to https://app.netlify.com/drop and drag the `skyline-ar` folder in.
You get an HTTPS URL immediately.

**Option C — local development**
```bash
cd skyline-ar
npx http-server -S -C cert.pem -K key.pem   # HTTPS with a self-signed cert
# or plain HTTP for desktop-only testing (virtual mode works, sensors don't):
npx http-server
```
For a self-signed cert your phone will show a warning once — accept it.
Easier: use one of the hosted options above.

## Using it

**Try it indoors first.** On the start screen tap **Try an example** (a
viewpoint in Romsdalen) then **Virtual panorama** — you'll see the whole
pipeline work on any device, no GPS or camera needed. Drag to look around,
scroll or pinch to zoom.

Then, for real:

1. Open the URL on your phone, **outdoors with a view**.
2. Tap **Start camera view**, grant motion, camera and location permissions.
3. Wait a few seconds: tiles download in parallel with a `23 / 99 tiles`
   counter, then the skyline is traced. **Cancel** backs out if anything stalls.
4. Point at the mountains. The orange-to-blue contour is the computed
   terrain silhouette; labels mark visible summits.

The screen is kept awake while the camera view is running, and the app stops
drawing when you switch away, so it survives a while in your hand.

**You only ever see what is actually visible from where you stand.** The
engine records a point of terrain only when nothing nearer along the same
line of sight rises above it. If a mountain stands in front of a taller one,
the taller one leaves no trace at all — no contour, no label, nothing. The
faint inner lines are the top edges of the landforms in front of the
skyline: the near ridge, then whatever shows above it, and so on.

**Color = distance.** Amber parts of the contour are nearby ridges; glacial
blue parts are far away — the legend at the bottom left gives the scale.

**The instruments are world-anchored.** The compass ribbon rides the true
horizon and tilts with the phone, so a tick sits exactly above the terrain
bearing that direction. Aim steeply up and the ribbon slides to the edge of
the view and goes dashed — still exact in azimuth, just no longer on the
horizon. The pitch ladder down the left side reads your aim in degrees above
or below horizontal, with 0° marked in amber. Both can be turned off in
Settings.

**Aim the crosshair** at a summit for its info card, or tap a label.
Aiming at an unlabeled part of the ridge shows its distance and height.

### Calibration (important!)

Phone compasses are routinely 5–15° off (metal, magnets, calibration state).
That's why every app like this needs a nudge:

- **Tap ⌖ (auto-align)** while pointing at a clear, well-lit ridge: the app
  detects the real skyline in the camera frame, matches it against the
  computed contour, and snaps the alignment for you. It refuses honestly
  ("no confident match") in clouds, fog or against featureless horizons —
  then fall back to:
- **Drag sideways** until the drawn contour sits exactly on the real ridge.
- **Pinch** (or scroll, on a desktop) until the drawn width of a mountain
  matches the camera image. The app already estimates your camera's field of
  view from the video frame geometry, so this should only need a nudge —
  but doing it once before auto-aligning gives the best result.
- **Drag vertically** a little if the line floats above/below the ridge.
- **Double-tap** to reset alignment. Waving the phone in a figure-8
  recalibrates the magnetometer itself — the app detects the jump and
  re-locks immediately.

Once aligned, it stays aligned as you pan around — the offset is remembered
for the session, and FOV is remembered permanently.

### Offline & repeat visits

A service worker caches every elevation tile you've ever loaded (up to
~1200 tiles ≈ 60–90 MB, oldest evicted first). Practical effects:

- Second visit to the same area: terrain loads near-instantly.
- On the trail with no signal: if you loaded the area before (e.g. on the
  drive in, or via virtual mode at home), the contour still works fully
  offline. Peak *names* need a connection once per area.
- Settings → "Offline terrain cache" shows what's stored and can clear it.

The app itself also works offline after the first visit (add it to your
home screen for a fullscreen experience). The battery-friendly render loop
only redraws when the view actually moves.

### The map

A plan view sits at the bottom of the screen, shaded straight from the same
elevation data (so it needs no extra downloads):

- **you** are the amber dot at the centre, north is up
- the **orange outline** is your viewshed — how far you can see in every
  direction. Its lobes run down the valleys; the notches are where a
  mountain cuts the view short. Rise into the air and watch it balloon.
- the pale wedge is the slice you are looking at right now
- white triangles are the visible summits
- **⌄** collapses it; the toggle is in Settings, or press **M**

### Moving around (virtual panorama)

The whole engine answers "what is visible from this point", so going
somewhere else is just the same computation from new inputs:

- **drag on the map** to walk the viewpoint there — it recomputes in a few
  tenths of a second
- **▲ / ▼** rise and descend (hold to keep going); **⌂** returns to the
  ground. Settings has a slider up to 3000 m.
- on a keyboard: **W A S D** or the arrow keys to walk (hold **shift** to
  stride four times as far), **Q / E** to descend and rise

From a few hundred metres up, ridges that hid everything behind them drop
away and the far ranges come out — the same effect as climbing, computed.

In **camera view** none of this applies: your position is your GPS fix and
your eye height is your own, or the contour would stop matching the
mountains in front of you. Flying is reset when you start the camera.

### Virtual panorama mode

Works on any device, no sensors needed: enter coordinates (or use GPS) and
the terrain is drawn as a shaded 3D landscape from that point — lit from the
north-west, hazed by distance, with the near ridges overlapping the far ones
exactly as they would in life. Drag to look around, scroll or pinch to zoom,
and move around as above. Great for previewing a summit view before a hike.
Shareable: `index.html?lat=62.5675&lon=7.687&virtual=1`.

## How it works

1. **Elevation** — [Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/)
   (Mapzen "Terrarium" encoding; SRTM/NED/GMTED composites), served from
   whichever regional mirror answers a probe first. Every tile the ray-march
   will touch is worked out up front and downloaded 10 at a time, so the
   march itself never waits on the network — about 100 tiles for a 50 km
   view, roughly 8× faster than fetching them as needed. Zoom 12 near you,
   coarser far away.
2. **Visibility** — from your position (your elevation is read from the DEM,
   plus eye height) one ray is cast per 0.3° of azimuth, 1200 in all.
   Marching outward, a sample counts as visible only when its *apparent
   elevation angle* — including Earth curvature and standard atmospheric
   refraction (k = 0.13) — exceeds the running maximum of everything nearer.
   One march then yields three things, none of which can contain hidden
   terrain, because hidden terrain is never recorded:
   the **skyline** (the final maximum), the **crests** (points where
   visibility flips to hidden — the top edge of a landform, linked across
   azimuths into one contour per mountain, and kept only when the next
   visible ground lies meaningfully further behind), and the **visible
   profile** per ray, which is what the 3D view draws.
3. **Peaks** — `natural=peak` nodes from OpenStreetMap via Overpass.
   Each candidate gets a line-of-sight ray test against the DEM so summits
   hidden behind a nearer ridge aren't falsely labelled onto it.
4. **Projection** — device orientation (W3C Euler angles → rotation matrix,
   iOS compass correction via `webkitCompassHeading`) yields a true camera
   basis; every terrain point is projected through a pinhole model, so
   pitch, yaw *and roll* behave exactly like the real camera.
5. **3D terrain** — the virtual view draws each ray's visible profile as a
   stack of quads shaded by distance and by the slope along the ray. There is
   no depth buffer and no hidden-surface pass: occlusion was already resolved
   by the march, so nothing behind a mountain can be drawn, and nothing is
   sampled from the DEM at render time.
6. **Instruments** — compass ticks and ladder rungs are projected through
   the same pinhole camera as the terrain, each on the meridian of its own
   azimuth, so they track the landscape through pitch, yaw and roll. Heading
   is extracted from the camera basis by blending the forward vector with the
   screen-up axis as the aim approaches vertical, which keeps the readout
   steady when you point at a summit overhead (plain `atan2(f.x, f.y)` spins
   on sensor noise there).
7. **Auto-align** — one camera frame is scanned per pixel column for the
   sky/terrain boundary (luminance + blue-channel step). The computed
   skyline is slid across the detected one; the shift minimizing a trimmed
   mean of vertical residuals is the yaw error, the median residual the
   pitch error. A confidence gate (distinct cost minimum, sub-degree
   residual) rejects clouds, fog and featureless ridges instead of
   guessing.

## Development

No build step — edit and reload. The pure math (geodesy, ray-marcher,
orientation matrices, the auto-align solver) has a test suite:

```bash
npm test        # 63 math checks, 13 render scenarios, 8 integration checks
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Camera API unavailable" | You're on plain HTTP. Host on HTTPS (see above). |
| Contour rotated vs reality | Normal compass error — tap ⌖, or drag sideways to align. |
| Compass ribbon is dashed | You're aiming too far up/down for the horizon to be in frame; it has pinned to the edge of the view. Azimuth is still correct. |
| ⌖ says "no confident match" | Point at a well-lit, jagged ridge (not clouds, fog, or a flat horizon); calibrate FOV with a pinch first; or align by hand. |
| Contour wrong shape entirely | GPS fix was bad; tap ⟳ after getting a better fix, or enter coordinates manually. |
| "N elevation tiles didn't load" | Connection dropped mid-load — parts render as sea level. Tap ⟳ to retry the failed tiles. |
| Stuck on the loading screen | Tap **Cancel**. Every request has a timeout, so it should never hang, but Cancel always gets you out. |
| Screen dims while I'm using it | Wake lock isn't supported in that browser — add the app to your home screen, or raise the screen timeout. |
| Mountains wider/narrower than the drawing | Pinch to calibrate FOV once. |
| No peak names | Overpass mirror busy — contour still works; retry with ⟳ later. |
| Works at home, blank in the mountains | No signal and the area wasn't cached yet — open the area once while online (virtual mode counts). |
| Blocky far ridges | Expected: far terrain uses ~70 m/pixel data. |
| Stair-stepping on a slope edge in the 3D view | The view is computed on a 0.3° grid of rays; the step is that grid. The contour line itself is smoothed. |
| Map corners look flat/grey | Terrain is downloaded in a circle around you, so the square corners of the map may have no data. |
| iOS: nothing moves | The motion permission prompt was dismissed. Settings → Safari → Motion & Orientation Access, or reload and tap Allow. |

## Data credits & licenses

- Elevation: **Terrain Tiles on AWS** — Mapzen/Linux Foundation, containing
  data from NASA SRTM, USGS NED/3DEP, GMTED2010, ETOPO1 and others.
  Attribution appreciated: "Terrain Tiles by Mapzen / AWS Open Data".
- Peaks: **© OpenStreetMap contributors**, ODbL — via the Overpass API
  (please be gentle; it's a community service).
- App code: MIT — do what you like, a link back is appreciated.
