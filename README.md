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
│   ├── renderer.js         canvas: contour, labels, compass, panorama
│   └── ui.js               DOM panels, toasts, settings bindings
└── test/
    └── engine.test.mjs     39 checks on the pure math (npm test)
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

1. Open the URL on your phone, **outdoors with a view**.
2. Tap **Start camera view**, grant motion, camera and location permissions.
3. Wait ~5–20 s while elevation tiles stream in and the skyline is traced.
4. Point at the mountains. The orange-to-blue contour is the computed
   terrain silhouette; labels mark visible summits.

**Color = distance.** Amber parts of the contour are nearby ridges; glacial
blue parts are far away. Faint inner lines are closer ridges standing in
front of the main skyline.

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
- **Pinch** until the drawn width of a mountain matches the camera image
  (this calibrates the field-of-view for your specific camera; do this once
  before auto-aligning for best results).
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

### Virtual panorama mode

Works on any device, no sensors needed: enter coordinates (or use GPS) and
you get a stylized 360° panorama of the terrain computed from that point —
drag to look around, same peak labels. Great for previewing a summit view
before a hike. Shareable: `index.html?lat=62.5675&lon=7.687&virtual=1`.

## How it works

1. **Elevation** — [Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/)
   (Mapzen "Terrarium" encoding; SRTM/NED/GMTED composites). Tiles are
   fetched lazily, decoded to metres, and cached. Zoom 12 near you,
   coarser far away, capped at ~450 tiles.
2. **Skyline** — from your position (your elevation is read from the DEM,
   +2 m eye height) one ray is cast per 0.5° of azimuth. Marching outward,
   the running maximum of the *apparent elevation angle* — including Earth
   curvature and standard atmospheric refraction (k = 0.13) — is the visible
   horizon. Snapshots at 10/30/60/100% of the view distance give the inner
   ridge bands.
3. **Peaks** — `natural=peak` nodes from OpenStreetMap via Overpass.
   Each candidate gets a line-of-sight ray test against the DEM so summits
   hidden behind a nearer ridge aren't falsely labelled onto it.
4. **Projection** — device orientation (W3C Euler angles → rotation matrix,
   iOS compass correction via `webkitCompassHeading`) yields a true camera
   basis; every terrain point is projected through a pinhole model, so
   pitch, yaw *and roll* behave exactly like the real camera.
5. **Auto-align** — one camera frame is scanned per pixel column for the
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
npm test        # 39 checks, plain Node, no dependencies
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Camera API unavailable" | You're on plain HTTP. Host on HTTPS (see above). |
| Contour rotated vs reality | Normal compass error — tap ⌖, or drag sideways to align. |
| ⌖ says "no confident match" | Point at a well-lit, jagged ridge (not clouds, fog, or a flat horizon); calibrate FOV with a pinch first; or align by hand. |
| Contour wrong shape entirely | GPS fix was bad; tap ⟳ after getting a better fix, or enter coordinates manually. |
| "N elevation tiles didn't load" | Connection dropped mid-load — parts render as sea level. Tap ⟳ to retry the failed tiles. |
| Mountains wider/narrower than the drawing | Pinch to calibrate FOV once. |
| No peak names | Overpass mirror busy — contour still works; retry with ⟳ later. |
| Works at home, blank in the mountains | No signal and the area wasn't cached yet — open the area once while online (virtual mode counts). |
| Blocky far ridges | Expected: far terrain uses ~70 m/pixel data. |
| iOS: nothing moves | The motion permission prompt was dismissed. Settings → Safari → Motion & Orientation Access, or reload and tap Allow. |

## Data credits & licenses

- Elevation: **Terrain Tiles on AWS** — Mapzen/Linux Foundation, containing
  data from NASA SRTM, USGS NED/3DEP, GMTED2010, ETOPO1 and others.
  Attribution appreciated: "Terrain Tiles by Mapzen / AWS Open Data".
- Peaks: **© OpenStreetMap contributors**, ODbL — via the Overpass API
  (please be gentle; it's a community service).
- App code: MIT — do what you like, a link back is appreciated.
