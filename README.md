# SkylineAR

A free, browser-based PeakVisor-style mountain identifier. Point your phone at
the horizon and the app draws the **terrain contour** (skyline + inner ridge
lines) over the live camera image, computed from real elevation data for
exactly where you stand — with **peak names, heights and distances** from
OpenStreetMap.

No installs, no API keys, no backend, no build step. Plain HTML + ES modules.
The one optional extra is **live aircraft and ships** drawn where they are,
which needs a tiny relay you deploy yourself for free — see
[Live aircraft and ships](#live-aircraft-and-ships).

### The idea behind the look

A **toposcope** is the engraved plate you find on a summit cairn that names
every peak around you. This app is a live one, and its design borrows from
it: granite and basalt surfaces, engraved bearing scales, a round plan view
with a bearing ring. Colour is kept for meaning:

| colour | means |
|---|---|
| **alpenglow** rose → **glacier** blue | the terrain, near to far — the colour mountains turn at dusk, fading into distance haze |
| **map lichen** yellow-green | your own points — named for *Rhizocarpon geographicum*, the alpine lichen that looks like a map |
| **sun** gold | the sun, and nothing else |

Peak names are lettered the way maps letter them — tracked capitals for
summits, italics for water — in Archivo, with readouts in Martian Mono. Both
fonts are bundled, so the app looks the same with no signal.

```
skyline-ar/
├── index.html              entry point + all UI markup
├── manifest.webmanifest    add-to-home-screen support
├── sw.js                   service worker: offline terrain tile cache
├── package.json            npm test / npm start
├── css/
│   └── style.css           the toposcope look: tokens, chrome, sheets
├── fonts/                  Archivo + Martian Mono (SIL OFL 1.1, licences inside)
├── js/
│   ├── main.js             the start: start screen, the buttons along the top, auto-align,
│   │                       tracking without GPS, a hidden or turned page
│   ├── app/                the app's parts, wired together (each file says what it holds):
│   │   ├── state.js        what they share: the screen, renderer, maps, terrain store, `app`
│   │   ├── session.js      start to ✕: position, sensors, camera, loading the terrain
│   │   ├── loop.js         the render loop and invalidate()
│   │   ├── nameflow.js     names: Kartverket first in Norway, saved answers, packs, name servers
│   │   ├── viewpoint.js    following GPS, walking and flying, the compass correction
│   │   ├── cards.js        the tag beside the crosshair, its ring, the full card
│   │   ├── cardactions.js  what a card can do: turn to it, extras, stand there, share
│   │   ├── points.js       your own points
│   │   ├── sunbar.js       the sun: where it is, its path, when it reaches you
│   │   ├── aurora.js       the northern lights in the 3D view: NOAA's forecast fetched (or through the relay), the sky worked out
│   │   ├── compassui.js    the compass at the top: its canvas, its style, a tap for the next
│   │   ├── autoalign.js    Align by itself, the Align button, known markers, the search all the way round and over the scale, saving a frame for tuning
│   │   ├── skymask.js      the sky model in the app: pictures to its worker, its latest answer laid onto the picture Align reads
│   │   ├── sees.js         what the camera sees, from each answer of the sky model: mountains, low land, clouds' edges — the readout under the compass, and whether Align looks
│   │   ├── collect.js      collecting frames for the sky model, shared as one zip
│   │   ├── aipanel.js      the sky model's rows in Settings, and its tint in Show what Align sees
│   │   ├── remember.js     the compass correction kept where you stand, for the next time there
│   │   ├── testsetup.js    Settings → Testing → Start a clean test: the newest version, set up for testing Align
│   │   ├── lens.js         pinch zoom, the lines' scale: Auto scale, the hand-scale slider, the pill above the timeline
│   │   ├── trafficui.js    live traffic's settings, status and side notes
│   │   ├── onscreen.js     the tag beside the crosshair and the side notes for names: their buttons and switches
│   │   ├── wholepath.js    an aircraft's or ship's whole path, asked for on its card
│   │   ├── bigmap.js       the small and the big map, search, base maps
│   │   ├── waysflow.js     trails and roads: fetched when switched on, draped with each view
│   │   └── controls.js     touch, the small map's gestures, height buttons, keyboard
│   ├── status.js           what Settings says about names, trails and roads, and traffic, from plain facts
│   ├── config.js           data sources, constants, persisted settings
│   ├── geo.js              geodesy: bearings, mercator, formatting
│   ├── elevation.js        DEM tile store (fetch, decode, LRU, sampling)
│   ├── horizon.js          360° ray-marcher → skyline + ridge bands; the skyline haze leaves
│   ├── packs.js            what your own packs share: the index, the tiles a circle needs, reading them
│   ├── peakpack.js         your own summit pack: every named summit in OpenStreetMap, read first
│   ├── placepack.js        your own place pack: towns, islands and the names on the water, from GeoNames
│   ├── overpass.js         the one door to the name servers: one question at a time, waits, daily cap
│   ├── names.js            the one question for an area's names (summits and places), and its answer
│   ├── kartverket.js       Norway's own names (Kartverket's register): summits, towns, the water, lakes
│   ├── norway.js           Norway's land border: which names are Kartverket's, which OpenStreetMap's
│   ├── peaks.js            named summits and small tops: reading them, saved answers, visibility
│   ├── falsepeaks.js       a summit hidden behind a top of its own mountain, named on that top
│   ├── truepeaks.js        which summits get a name: true peaks on the line you see, one per crowd of small tops
│   ├── placenames.js       towns, islands, fjords, sounds, lakes: reading them, visibility
│   ├── islands.js          islands found as land in the view's own terrain: main ones, what is seen, what you aim at
│   ├── ways.js             trails and roads: the open map's tiles around you, draped on the terrain, in sight
│   ├── mvt.js              reading vector map tiles (just what the trails and roads need)
│   ├── photoview.js        the photo-like 3D view: a WebGL2 shader over the horizon's own ray samples; see-through over the camera too
│   ├── compasstape.js      the compass at the top, in four styles: tape, glass, large figures, dial
│   ├── daybar.js           the day at the bottom in four looks: Sky, Ridges (the sun against the mountains in its way), Light (blue and golden hours), Slim
│   ├── sensors.js          device orientation → camera basis, the iPhone's compass (where the camera looks; followed about level, the gyroscope carrying the view tilted — or held to the gyroscope at known markers), GPS
│   ├── camera.js           rear camera stream; zoom (the picture enlarged); the plain 1× camera preferred
│   ├── device.js           the phone and its cameras as far as a page can tell: model or iPhone guess, lenses, the camera in use
│   ├── align.js            Align: the camera frame, the drawn skyline per column, where each column looks, the filter Align by itself keeps
│   ├── skyfinder.js        the line between sky and land in a camera picture, the puzzle fit over ±45°, the best of several scales, the precise fit
│   ├── outlines.js         the terrain's inner outlines (a nearer ridge in front of farther land) found in the picture and fitted with the skyline
│   ├── renderer.js         canvas: contour, 3D terrain, sky, labels, instruments
│   ├── palette.js          the distance colours, shared by everything that draws
│   ├── minimap.js          the toposcope: relief, range rings, viewshed, drag-to-move
│   ├── geomagnetic.js      World Magnetic Model: magnetic → true north
│   ├── wmm2025.js          WMM2025 coefficients (public domain, NOAA/NGA)
│   ├── sun.js              solar position, sun track, real sunset behind terrain
│   ├── moon.js             the moon from where you stand: position, phase, which side is lit, its day over the terrain
│   ├── aurora.js           the northern lights from NOAA's OVATION forecast: the glow along every line of sight, where to name it
│   ├── celestial.js        the sun and the moon found in a camera picture, the compass's error from them; the glow
│   ├── poi.js              your own points: storage, import/export, visibility
│   ├── details.js          what the information cards say, in words
│   ├── profile.js          line-of-sight cross-section + light on a summit
│   ├── traffic.js          live aircraft and ships: feed, trails, motion, visibility
│   ├── mapmarks.js         trail lines and traffic glyphs, shared by view and maps
│   ├── devmap.js           the big map: shared overlay (only what can show, zoomed in close), maths, terrain-only fallback
│   ├── devmap-gl.js        the big map, detailed: MapLibre + OpenFreeMap / Kartverket (buildings laid flat, drawn at 2× at most)
│   ├── places.js           place search: coordinates, your things, Photon, Nominatim
│   ├── ui.js               DOM panels, toasts, settings bindings
│   ├── zip.js              a zip file from a list of files (stored), for the collected frames
│   ├── ai/                 the sky model, in plain JavaScript:
│   │   ├── skynet.js       the network (about 39 000 weights) run step by step from its weights file
│   │   └── sky-worker.js   the worker it runs in, so the view never waits for it
│   └── nogps/              Track without GPS (experimental, loaded only when on) —
│                           its own README.md; filter, motion sensor, camera
│                           contour, terrain, skyline, match, tracker, panel,
│                           map drawing, tunables
├── models/
│   └── sky-v2.bin          the sky model's weights (156 KB, our own; see tools/skymodel)
├── tools/
│   └── skymodel/           how the sky model is made: synthetic scenes (scenes.py, make_scenes.py),
│                           real photos labelled by two teachers (teach.py, teach2.py), the network (model.py),
│                           training (train.py), the weights file (export.py), the test's reference (ref.py)
├── relay/
│   └── worker.js           the optional traffic relay (one Cloudflare Worker)
├── summit-pack/            optional: your own summit and place packs, built by a monthly
│                           GitHub workflow in a repository of their own; its own README.md
├── vendor/
│   └── maplibre/           MapLibre GL JS 6.21 (BSD-3), loaded with the big map
└── test/
    ├── geomagnetic.test.mjs  official NOAA WMM test values, 21 checks
    ├── sensors.test.mjs      the iPhone's compass made up from known poses as iOS reads it (where the camera looks): across the horizon, either Euler form, rolled, landscape, a wobbling compass; led only about level — tilted up at the moon with the compass 15° out, the gyroscope carries the view; a start tilted or lying flat; a real change, and a car's jump not followed while Align holds the view; known markers holding the view to the gyroscope past a magnet, on iPhone and Android, and letting go; following the compass instead — the gyroscope's drift gone, a magnet shown as the Compass app would, iOS's accuracy kept; where the phone points now, for Align, while the drawing catches up, 56 checks
    ├── sun.test.mjs          solar geometry from first principles, 31 checks
    ├── poi.test.mjs          points of interest, delete all and its undo, 43 checks
    ├── engine.test.mjs       86 checks on the horizon engine
    ├── peaks.test.mjs        summit names: reading them, saved answers, small tops, a Romsdalen-like valley, 60 checks
    ├── falsepeaks.test.mjs   a summit behind its own false peak, the 1 000 m and 30 m rules, Kartverket names moved to their top, 30 checks
    ├── truepeaks.test.mjs    true peaks on the line you see (not mid-face), crowds of small tops named once, 21 checks
    ├── overpass.test.mjs     the polite name-server client: spacing, waits, status page, daily cap, which server holds which region, 108 checks
    ├── names.test.mjs        the one question per area, with and without a summit pack, 48 checks
    ├── kartverket.test.mjs   Kartverket's register: municipality boxes, the questions, summits, towns and water, paging and splitting, failures, the settings, 82 checks
    ├── norway.test.mjs       Norway's border: which side, how far, when a view reaches over it, Kartverket's names joined with OpenStreetMap's, 19 checks
    ├── ways.test.mjs         trails and roads: reading vector tiles, which ways count, the two rings, fetching and keeping tiles, draped and in sight on a fjord, 55 checks
    ├── peakpack.test.mjs     the summit pack: index, tiles a circle needs, gzip, stale and missing packs, 44 checks
    ├── placepack.test.mjs    the place pack: two layers, each kind's reach, GeoNames credit on cards, packs beside the app, 53 checks
    ├── placenames.test.mjs   towns, islands, fjords and lakes: the answer, a boat in a fjord, a lake at its own height, a switch per kind, 40 checks
    ├── islands.test.mjs      islands found as land on a synthetic coast: main ones, a name point behind another island, two names on one mass, the crosshair on a slope, 34 checks
    ├── photoview.test.mjs    the photo-like view without a GPU: snow line, ray schedule, the per-pixel lookup, 23 checks
    ├── cards.test.mjs        every word and figure on the cards and the tag beside the crosshair, an island found by its land, 184 checks
    ├── status.test.mjs       the Settings status lines for names, trails and roads, and live traffic, and what Test found, word for word, 63 checks
    ├── traffic.test.mjs      traffic feed, trails and where each one was before the view opened, the whole path, motion and visibility, 173 checks
    ├── relay.test.mjs        the relay against fake upstreams, ship and aircraft tracks and whole paths too, NOAA's aurora forecast cropped round a point, 104 checks
    ├── render.test.mjs       headless draw test, every name straight over its summit or place, side notes for traffic and names (clear of the crosshair and the tag), traffic out of sight hidden on a switch, trails and roads too, 77 scenarios
    ├── compass.test.mjs      the compass at the top: four styles at every heading, names where their directions are, through north, 23 checks
    ├── daybar.test.mjs       the day at the bottom: the sky's colours, the icons on an ordinary day, in the polar night and under the midnight sun; the four looks, the photographer's light by place and season, the sun against the ridges, 34 checks
    ├── skyfinder.test.mjs    the real skyline in made-up camera pictures (clouds, snow, haze, trees, dusk, a storm, a flat sea), found and fitted the way Align does; Align by itself's filter, its first lock, its anchor and the band round the compass it follows; the drawn skyline per column, 36 checks
    ├── puzzle.test.mjs       the line between sky and land and its candidates under clouds, trees told from land, a sky model plugged in; the puzzle over ±45° with trees, cloud, haze, a flat sea and a skyline that repeats; a near hill drawn out against a far ridge; the precise fit; the fuller fit (zoom and where you stand, and when the zoom cannot be told from a turn and a tilt); the angles each column looks at; the skyline haze leaves; the search all the way round and over the scale on a made-up fjord; two ranges alike at a glance, told apart close up; how much the camera's own line rises and falls, 67 checks
    ├── moon.test.mjs         the moon: Meeus's worked example, eight places and moments against an independent ephemeris (within 0.002°), its phase and lit side, its rise and set over a flat horizon and behind a ridge, up all day in the far north, 10 checks
    ├── aurora.test.mjs       the northern lights: NOAA's forecast and the relay's crop read, the grid wrapped and turned with the Earth, a glow 100–400 km up seen from the ground, a band north of Trondheim low in the north, higher from Bodø, overhead under it, red only in a strong display, behind a ridge, none at 2 %, when and how dark, 24 checks
    ├── celestial.test.mjs    the sun and the moon in pictures: the moon found to a tenth of a pixel, a lamp at another height left out (also searched across the whole picture), two alike not taken but handed back to choose from, under the skyline, a too-bright sky, a cut sun and a bright cloud not taken; the compass's error from where it is seen; the glow along the sun's line, 18 checks
    ├── outlines.test.mjs     the terrain's inner outlines: laid into the picture's columns as drawn, found on the picture's own edges, a turn put right with a nearly flat skyline (zoomed, rolled, outlines drawn too high or low, standing 8 m off), and left out among trees, where they are not there, off to the side or hidden by something near, 13 checks
    ├── device.test.mjs       the phone and its cameras: lenses, the cameras a phone lists, which iPhone a screen and its cameras point to, the lines Settings shows, 20 checks
    ├── remember.test.mjs     the compass correction kept where you stand: found again within 50 m (more on a poor fix), not further or after 30 days, one per place, forgotten on Reset, storage that fails, 15 checks
    ├── testsetup.test.mjs    the clean test: Align's test settings, the app's saved copy cleared (terrain and kept corrections kept), the page loaded again, the note after it, 9 checks
    ├── sees.test.mjs         what the camera sees: mountains, low land, clouds' edges over any terrain, something near, unsure; read on past a window's frame and a bar, the far land the model takes for something near; the line of text under the compass (a fit beyond the band round the compass told, not taken), 17 checks
    ├── skymodel.test.mjs     the sky model: the network in JavaScript against the training code's own numbers, pictures of any size, the line only where sky meets land (not behind a window bar or a lamp) and on the picture's own edge, the far land the model takes for something near, mountains far off in haze as candidates, an answer laid onto a later, turned or zoomed picture, the zip, 27 checks
    ├── minimap.test.mjs      map projection + relief, the chosen aircraft, 19 checks
    ├── devmap.test.mjs       big map maths, shading, gestures, framing and following, names, what a tap picks, trails, the summit you picked, the times along a whole path, the viewing distance zoomed in close, buildings laid flat, the pixel ratio, 183 checks
    ├── places.test.mjs       place search and coordinate parsing, 51 checks
    ├── nogps.test.mjs        tracking without GPS on a synthetic fjord: motion filter, sensor, camera contour, snow, fixes, a run found by itself, 91 checks
    ├── integration.test.mjs  mocked-network data flow (npm test)
    └── browser/              the app itself in headless Chromium, on made-up terrain and names:
                              starting (photo-like 3D), the compass at the top and its styles, names, the
                              crosshair (a tap opens the card; the tag, switched on, names what you look at by
                              itself) and cards, side notes for names, the day strip on a phone and on a wide
                              screen and its four looks, your points and deleting them all, Settings, the big map, keys, leaving and starting again, Kartverket's
                              names first, and standing in when the name servers are busy, trails
                              and roads, the map opening on what you looked at, the name switches,
                              a ship through a relay: its trail from before the view opened, its own page,
                              its whole path; Align by itself in the camera view, on the phone's sensors and a
                              made-up camera picture — first the old way (Follow the phone's compass off): it finds a known compass error, follows a shift, waits
                              after a drag, holds the view to its markers past a magnet, finds a compass 28°
                              out by the puzzle, measures a camera that sees 5% narrower, zooms with a pinch (the
                              lines and Align's picture with it), keeps a scale set by hand until Auto scale is tapped,
                              finds the skyline all the way round (and the scale with it), from the Align button too,
                              keeps a drag against a clear view elsewhere (and says so), follows a small drift
                              from there, reads the whole picture when zoomed (every look), keeps the zoom pill
                              above the timeline and off the crosshair,
                              draws the view from
                              where the fits put you and back again on Reset, shows what it sees, saves a frame
                              for tuning, switches the sky model on (its worker reads the camera picture, Align's
                              line comes from its answer, the view is tinted with it) and collects frames for
                              it, shared as one zip; keeps the compass correction where you stand (Reset forgets
                              it, the next session there starts from it); matches the inner outlines of ridges in
                              front of farther land; draws the 3D terrain see-through over the camera; at night, with
                              no skyline to see and a lamp under it, aligns to the moon and follows it when the compass
                              moves; offers a moon 60° from where the compass puts it, or out of reach of where the hand
                              put the view — «possible moon found» — and a tap on it aligns there; lets it go when turned
                              away and aligns to it again after the gyroscope drifted; then following the phone's compass (the
                              default): nothing held, no kept correction brought back, a compass 6° out fine-tuned by
                              itself, 25° out left with the compass and told about (⌖ aligns there), a magnet's pull
                              shown as the Compass app would; at night, the sky model calling the sky land, the moon
                              taken all the same, followed four times a second («moon leads»), and the view kept on it
                              when the compass wanders 3°; the big map over the camera view: nothing drawn under it,
                              no look at the camera, its slice of view turning with the phone, all going on again once
                              it is closed; the northern lights in the 3D view from a stand-in NOAA
                              forecast — a band low in the north, named and pointed to from the edge, green in the sky
                              behind the terrain, nothing at noon, nothing over the camera; islands on a second coast: main ones, one named where it is
                              seen, the crosshair on its slope, every island on a switch
                              (npm run test:browser). Its camera films a made-up mountain view
                              (browser/camera-picture.mjs) rather than Chromium's green test picture.
```

## Run it (2 minutes)

The camera, GPS and compass APIs only work on **HTTPS** (or `localhost`), so
the app must be hosted — any static host works:

**Option A — GitHub Pages (recommended, free, permanent)**

1. Create a **public** repository and put this folder in it.
2. Repo → Settings → Pages → Build and deployment → Source: **Deploy from a
   branch**, branch `main`, folder `/ (root)`.
3. Open `https://<you>.github.io/<repo>/` on your phone a minute later. Every
   change to `main` is published the same way. (The empty `.nojekyll` file
   tells Pages to publish the files as they are: the app needs no site
   builder, and skipping it makes each deploy quicker and steadier.)

Names come from the public name servers (see
[Asking the name servers](#asking-the-name-servers)). Your own name files
are optional: see [Your own summit and place packs](#your-own-summit-and-place-packs).

**Option B — Netlify Drop**
Go to https://app.netlify.com/drop and drag the `skyline-ar` folder in.
You get an HTTPS URL immediately. Names then come from the public servers
only, unless you publish the packs from a repository of their own
([summit-pack/README.md](summit-pack/README.md)) and set `PEAK_PACK_URL` in
`js/config.js`.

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

**Try it indoors first.** On the start screen tap **Try Romsdalen** (a
viewpoint at Åndalsnes) then **Explore in 3D** — you'll see the whole
pipeline work on any device, no GPS or camera needed. Drag to look around,
scroll or pinch to zoom.

Then, for real:

1. Open the URL on your phone, **outdoors with a view**.
2. Tap **Open the camera**, grant motion, camera and location permissions.
3. Wait a few seconds: tiles download in parallel with a `23 / 99 tiles`
   counter, then the skyline is traced. **Cancel** backs out if anything stalls.
4. Point at the mountains. The pink-to-blue contour is the computed
   terrain silhouette; labels mark visible summits, small tops, towns and
   the names on the water (next section but one).

The screen is kept awake while the camera view is running, and the app stops
drawing when you switch away, so it survives a while in your hand.

**You only ever see what is actually visible from where you stand.** The
engine records a point of terrain only when nothing nearer along the same
line of sight rises above it. If a mountain stands in front of a taller one,
the taller one leaves no trace at all — no contour, no label, nothing. The
faint inner lines are the top edges of the landforms in front of the
skyline: the near ridge, then whatever shows above it, and so on.

**Color = distance.** Alpenglow-pink parts of the contour are nearby ridges; glacial
blue parts are far away — the range rings on the toposcope map use the same
colours, so they double as the scale.

**The instruments are world-anchored.** The compass ribbon rides the true
horizon and tilts with the phone, so a tick sits exactly above the terrain
bearing that direction. Aim steeply up and the ribbon slides to the edge of
the view and goes dashed — still exact in azimuth, just no longer on the
horizon. The pitch ladder down the left side reads your aim in degrees above
or below horizontal, with 0° marked in pink. Both can be turned off in
Settings.

**The compass at the top** shows where you are looking, in the middle at the
top of the screen: a heading tape with the figures every 30° under a ▼,
and underneath it the heading (317° NW) and the line the old card had —
the ground's height, how high you have flown in 3D, your tilt, the GPS's
accuracy, and "loading terrain…" while it loads. It comes in four styles:
**Tape** (figures over a dashed line, like a camera's heading strip),
**Glass** (the same on a frosted bar, the heading in a window at its
centre), **Large** (the heading in big figures over a fine run of ticks)
and **Dial** (the top of a compass dial turning under the ▼). Tap the
compass to try the next one, or choose in **Settings → On screen → Compass
at the top**.

**Aim the crosshair** at anything — a summit, an aircraft or a ship, one of
your points, a town, or bare skyline — and its ring takes that thing's
colour (pink on a summit, green on your own point, **blue on the skyline and
the sea horizon**) and its name lights up. **Tap the screen** and its full
card opens (next section).

**The tag beside the crosshair** is on a button in the column on the right
(a ring with a label beside it), and on **Settings → On screen → Tag beside
the crosshair**. It starts off. Switched on, a small tag beside the ring
says what the crosshair rests on, how high and how far, as soon as you look
at it; tap the tag (or the thing itself) for the full card, or tap open
landscape to put the tag away until the next tap or the next thing you look
at. Either way, a label elsewhere in the view opens its card at a tap, and a
drag that starts on the tag still turns the view. The tag sits right of the
ring, or left of it when the 3D height buttons are in the way.

### Names

Every name is tested for sight from where you stand: a summit hidden behind
a nearer ridge is not named, a town in the next valley is not either. In
Norway the names come from **Kartverket's place-name register** — the
official spelling, with Sami and Kven names beside the Norwegian ones —
and beyond the border from OpenStreetMap (see
[Names in Norway](#names-in-norway-kartverket-first)).
**Settings → Names** has a switch for each kind:

- **Peaks** — true peaks only, the most prominent lettered largest. A
  summit is named when it stands on the line you see: on the skyline, or on
  the top edge of a ridge in front of it (where ground well behind it
  disappears over it — the edges the ridge lines are drawn from), within
  30 m. A name in the middle of a mountain face is left out of the view;
  the big map still letters it among the summits around. Each name stands
  **straight above its summit** on a vertical line, never pushed aside —
  out by the screen's edge it slides off with its summit as you turn, rather
  than leaning in on a slanting line. Where names crowd, a label moves up a
  row on a longer line rather than drop out. Town and water names stand
  straight over their places the same way.
- **Small tops and hills** — knolls, rises and humps on a ridge (Kartverket's
  *haug*, *høyde*, *ås*, *berg*, *hei*; OpenStreetMap's `natural=hill`).
  Smaller, under an open triangle; they give way to the summits. They are
  named area by area: where six or more stand close together — within 2 km
  of the highest, none more than 40 m below it — only the highest you can
  see is named. A coast of low islands with a knoll on every one then reads
  as a few names instead of a scatter.
- **Every small top** — off by default; on, every small top in such a
  crowd is named.
- **Towns and villages** — upright and warm, over a dot sized by
  importance. Cities and towns as far as you look; villages to 25 km,
  hamlets to 8 km.
- **Names in Norway from** — *Kartverket* (the default) or *OpenStreetMap*.
  The one chosen comes first; the other stands in when it cannot answer.

**Settings → Water and islands** has a switch for each kind of name on the
water, all on to begin with: **Islands** (and islets), **Fjords**,
**Sounds**, **Lakes**, and **Bays and headlands**. A sound is a narrow
stretch of sea between two islands, or between an island and the mainland
(Breisundet off Ålesund, say). They are lettered in italic and blue, as maps
letter the water; in Norway the lakes too (to 20 km), each at its own
height. Seen from a boat everything stands on the horizon, so names stack
upwards there.

**Islands: the main ones, or every one.** Out on a coast like Helgeland's,
with thousands of named islands and skerries, only the **main islands** are
named — those with at least 2 km² of their own land in reach (Dønna,
Alsten, Vega, Herøy…). **Every island and islet**, under **Islands**, names
all of them again. An island is named **wherever you see it**: when the spot
its name stands on is out of sight — behind its own mountain, or another
island in front — the name goes on the part of the island you do see, and
the crosshair on any of its slopes says which island it is (a tap opens its
card, like any name's). The app finds each island's land in the
terrain model itself: ground above the sea that hangs together, wholly
within reach, carrying the island's name. Islands in lakes and the
mainland are never named this way, and far out, two islands closer than the
terrain model's step there (a narrow sound 40 km off) run together — each
name then takes the ground nearest its own spot.

**A summit hidden behind its own false peak is still named** — the true-peak
rule above leaves these be. From below, a
mountain's highest point is often out of sight behind its own shoulder: the
top you see is a false peak, and the summit with the name is behind it.
Such a name goes on the top you see — on a dotted leader — when that top is
within 1 000 m of the summit, lower than it, and joined to it without a dip
of more than 30 m (with a deeper dip it is a top of its own, and stays
unnamed). Its card says the summit itself is out of sight, and how far
behind the top it is. A top carries one name, and a summit is named once.

Tap any name for its card (a town's says how many live there, when the map
knows). **Names follow you**: walk, drive or sail, or jump with the big map's
*View from here*, and the list in hand is re-tested from the new spot at
once while the names for the new area are fetched — the old ones never
linger. In the camera view the whole view is worked out again every 50 m
your GPS moves.

**Side notes for names** point the way to what is out of the frame: an
arrow on the screen's edge, aimed the way to turn, with an icon, the name
and the distance — six at most. Your own points come first, then summits
(the highest first), the main islands and towns, the water, and small tops
last, each kind only while its switch is on. Tap one for its card; in the
3D view the view swings round to it. They start off: the **side notes
button for names** in the column on the right (a label with an arrow and a
summit) turns them on and off, as does **Settings → On screen → Side notes
for names out of view**. They give way to names on screen and never cover
the crosshair or the tag beside it; with the side notes for aircraft and
ships on as well, the two kinds share the edges.

### Trails and roads

**Settings → Trails and roads** has two switches, both off until you turn
them on:

- **Hiking trails** — paths and tracks, red and dashed as maps draw them
  (tracks brown), on the ground in the camera and 3D views, and on the big
  map. Paved footways and cycleways are a town's pavements and are left
  out; unpaved ones count.
- **Roads** — pale, the main roads wider and yellow, in the views. (The big
  map shows roads anyway.)

Only the stretches you can see are drawn: each way is laid on the terrain
model and tested for sight like everything else, so a trail that goes over
a ridge stops at the ridge, and one in the next valley is not drawn at all.
Close by they are wider; further off thinner and fainter. Within 3 km
every path is there; out to 8 km, the ones that carry a name, a difficulty
grade or a marked route — the hiking trails — and the roads. Tunnels are
left out.

They come from OpenStreetMap, through the same open vector map the big map
uses (OpenFreeMap): about a hundred small map tiles for a new area,
fetched once and kept while you move about (and asked for again when you
have gone more than about a kilometre). That is why they are off by
default. Settings says how many kilometres are in hand.

### Information cards

The full card answers the question this whole app is built on — *can I see
it from here, and if not, why not?* — and then gives you what you would
want to do about it.

- **Where it is, in words.** "On your skyline, 21.3 km to the
  west-south-west." "In front of the skyline…", "Out of sight from here…".
  Unnamed skyline borrows the nearest named summit ("near Vesletind"); open
  sea reads as the sea horizon.
- **How high**, and how much **above or below you** (measured from your eye,
  so it stays right when you fly up). Heights that come from the terrain
  model rather than a surveyed map value carry a ≈. Prominence is shown where
  OpenStreetMap has it.
- **The line of sight, as a cross-section** from your boots to the target.
  Ground you can see is drawn lit, in the same near-to-far colours as the
  contour in the view; *dead ground* hidden behind crests is drawn dark; the
  sight line bows with the Earth's curve. When something is in the way the
  card says what and where — "Hidden behind a 2 078 m rise 13.7 km out" —
  and the blocked stretch of the line is dashed red; "Just clears a rise…"
  when it is close. Heights are stretched to make the shape readable, and the
  card says by how much. **Run a finger along it** (or use the arrow keys) to
  read the height and visibility of any point on the way.
- **The figures for a map and compass:** distance, true bearing, the bearing
  to set **on a magnetic compass** (declination applied for where you are),
  and how far to look up or down.
- **Sun on the summit.** The app works the horizon out again *from the
  target itself* and shows, on a 24-hour strip next to your own, when the sun
  reaches and leaves it — "The summit keeps the sun 1 h 43 min after it leaves
  you" is alpenglow, and worth staying out for. Valleys in shade all day are
  told what they are missing.
- **Your notes.** A point you marked on a named summit becomes part of that
  summit's card.
- **Actions.** *Mark it* (a new point, pre-filled), *Stand on top* / *Stand
  there* (walks you to it in 3D — with a **Go back** — or, from the camera
  view, opens the 3D view standing on it), *Share* (a sentence plus a link
  that opens this app where you stand, facing the subject), copy coordinates,
  and links to OpenStreetMap and Wikipedia where mapped.

In the 3D view the panorama turns so the subject sits in the strip of view
above the card. Over the camera nothing moves — the drawing stays locked to
the picture. Close the card with ✕, **Esc**, the back gesture, a pull on its
header, or a tap on the landscape.

### True north

Your phone's compass points at **magnetic** north, which is not where north
is. In Norway the difference runs from about 4° in Åndalsnes to over 11° in
Tromsø — enough to rotate the whole contour off the ridges. The app corrects
for it using the World Magnetic Model, computed on the spot from your
position and today's date, and shows the correction it applied in Settings.

That removes the systematic part of the error. What's left is your phone's
own compass hardware, which is what the calibration below is for.

### Calibration (important!)

Phone compasses are still a few degrees off even after that (metal, magnets,
calibration state). That's why every app like this needs a nudge:

- **It follows the phone's compass** (1.46, the default: Settings → Camera
  and compass → Follow the phone's compass). The view turns with the
  phone's own compass all the time — on an iPhone the very heading the
  Compass app shows: Safari and Chrome hand web pages Core Location's
  heading (`webkitCompassHeading`, from magnetic north; with True north on,
  the app turns it to true north as the Compass app does with Use True
  North), and how far off iOS says it may be (`webkitCompassAccuracy`,
  shown under the compass as "compass ±12°"). The gyroscope only carries
  the view between the compass's readings. Nothing is held, so nothing
  drifts, and no correction from an earlier visit is brought back. Align by
  itself then fits the lines to the mountains from there — but only within
  what the phone says its compass may be off (at least 10°, at most 30°),
  round the compass or round a correction you made yourself (a drag, ⌖, a
  tap on a possible moon). A skyline it sees farther off is not taken by
  itself: it says so ("Align sees the skyline 25° from where the compass
  points — more than it moves by itself (±10°). If the names are off, tap ⌖
  to align there"), and a sun or moon farther off is offered as a possible
  moon (above). ⌖ still looks 45° either way, and all the way round when
  nothing fits there. A correction you made rides on top of the compass,
  and Align follows the compass's own wobble round it (within 4°). This came
  from the iPhone's Compass app pointing better than the app: the app had
  been holding the view to the gyroscope after each match (it drifts), had
  started from a correction kept from an earlier wrong match (87°), and
  could move the view 45° or more by itself on a wrong match. Switched off,
  the app works as before (the next two points).
- **Tilted, the gyroscope carries the view** (1.48). On an iPhone the
  compass gives the heading of the direction the camera looks — the back of
  the phone — whenever the phone is more upright than flat: upright,
  sideways, tilted up at the moon. Checked against the moon one night, the
  camera's heading kept one offset to the phone's own reckoning in every
  pose, while the top edge's (what the app had read, with a patch for its
  flip near upright that a few degrees of roll threw out by 10°) swung by a
  hundred degrees and more. And far north the compass is good only about
  level: the field dips 76° on the Helgeland coast, a compass reads only
  the quarter of it that lies level, and tilting the phone makes small
  errors large — that night it was within 2° held level, 2.5–3° low already
  5° up, and 4–14° low tilted 30–42° up at the moon, wandering. So the
  compass now leads while the camera is within 5° of level, less and less
  to 15°; tilted further — up at the sky, down at your feet — the gyroscope
  carries the view from the last level moment and the compass waits (the
  line under the compass says "compass waits"). A correction Align makes
  with the phone tilted up is then a correction to the level compass, and
  still right when you lower the phone: that night the app carried one
  learned tilted up to the level view, 26–30° off. Replayed on that night's
  27 frames, the view would have stayed within 4° of the moon throughout,
  with Align doing nothing. A first reading taken tilted is only a start,
  put right at the first level one; and while Align holds the view to what
  the camera saw, a jump of the compass's own — a car parked beside you, a
  recalibration — no longer moves it: the gyroscope says the phone did not
  turn. (On Android, Android itself combines the compass with the
  gyroscope: unchanged.)
- **Align by itself** (on unless you switch it off: Settings → Camera and
  compass). In the camera view, while you hold the phone still, the app
  reads the camera picture about twice a second, finds the line between sky
  and land in it, and fits the drawn skyline to that line like a puzzle
  piece to its gap — anywhere within 45° of compass error, and when nothing
  fits there, all the way round (below) — and keeps the
  names on their summits. It only moves the view when it is sure, and only
  by what the last few pictures agree on — one cloud, one tree or one bad
  frame cannot pull it off — and eases each correction in so the names
  glide rather than jump. The dot on the ⌖ button says how it is doing: lit
  when it has the skyline, a breathing ring while it looks, a faint ring
  while it waits after you have dragged by hand (the drag is its new
  starting point). If the phone's own compass recalibrates and jumps, it
  follows as soon as three pictures agree on the new error.
- **Known markers: the view is held** (with Follow the phone's compass off). Beside a car, a crash barrier or a
  power line the compass is out by a different amount in every direction,
  so a drag that lines the view up facing north-west is wrong again facing
  south-east. So each sure match, the ⌖ button's and every drag by hand
  that lines the view up, is kept as a known marker, and from the first one
  the view is held: turning follows the phone's gyroscope, which no magnet
  can pull, and the compass is no longer allowed to drag the view about.
  The line under the compass says how many markers there are ("3 marks").
  Reset (or a double-tap) lets the compass lead again; so does a gap in the
  sensor readings, or half an hour without a new marker (a gyroscope drifts
  slowly; while Align by itself sees the skyline it corrects that as it
  goes).
- **The correction is remembered where you stand** (with Follow the phone's compass off; following it, the view starts from the compass). Indoors by a window
  or near steel, a phone's compass can be far out — 95° by one window on
  Herøy — and out by much the same each time you come back. So the
  correction your hand, the ⌖ button or Align by itself last found within
  50 m (more when the GPS fix is unsure, up to 100 m) is kept on the phone
  for 30 days, and the next time the camera view opens there it starts
  from it (a note says so); Align fine-tunes it from there instead of
  searching all the way round. Reset forgets it for that place.
- **Put right by hand, it stays put right.** A drag that lines the view up
  — or a match from the ⌖ button — anchors it there. From then on Align by
  itself only follows the gyroscope's slow drift (following the compass:
  the compass's own wobble, within 4°): with clear fits (most of
  the land on the skyline, closely) within a degree of where the view was
  put (a quarter of a degree more each minute), never by jumping to a fit
  that agrees with itself somewhere else — through a window its bars, a
  lamp's reflection or a cloud bank can make the same wrong fit picture
  after picture. If the camera keeps seeing the skyline clearly somewhere
  else, it says so once ("The camera sees the skyline 1.8° from where the
  lines are put — tap ⌖ to snap them there") and leaves it to you. A first
  lock, with nothing put right yet, wants three clear fits in a row that
  agree, and while the view is held to its markers only clear fits can move
  it to a new place. Since 1.40 fits too partial to be sure of — through a
  window whose frame and a forest hide most of the skyline, under overcast
  that hides a far shoulder — still keep a held view on the skyline when
  they are steady (enough columns closely on it, the turn pinned down), but
  only within reach of where it is held and weighed by how little they
  cover, so it keeps following the gyroscope's drift instead of waiting for
  a clear day. Put right by hand, the near look is only a little wider than
  that reach: seven like tops in a row fit one top over too, 2–3° along.
- **Two places alike at a glance are told apart close up** (1.39). Some
  skylines have a twin within reach: from Herøy the Seven Sisters and a
  range some 43° further north are the same broad hump at a glance, so
  Align used to say "two places fit about as well" and leave it to your
  hand — even though its best guess was right in 8 of 10 pictures. Now,
  when the best guess does not stand out, it and the other places that
  scored well are each fitted precisely (turn, tilt, roll, zoom), and the
  one that lays the line on the skyline to a pixel or so wins, if it
  clearly does (the right one fitted to 0.13°, its twin to 0.22°). Through
  a window, whose frame hides a quarter or more of the skyline, a first
  lock also no longer asks for more of the skyline than a window leaves.
  Once it has locked, the view is held to the gyroscope, so a compass that
  jumps afterwards (34° by a window while the phone stood still) does not
  move it.
- **It says what it sees, and waits for mountains** (1.41). With Show
  what Align sees on (Settings → Experimental) and the sky model on, a line
  of text under the compass says what the model sees in each picture —
  "Mountains seen: 64% of the view, sure 0.82", or "No mountains seen (low
  land 30%; over any terrain (clouds?) 45%)" — and under it what Align made
  of it: "aligned, fits to 0.13°", "two places fit alike", "no good match",
  "waiting for mountains". Where the model sees sky meet land is drawn on
  the view: green on mountains, amber dashes on low land (forest tops, a
  near shore — under the sea horizon or barely above it), pink dots where it
  stands higher than any terrain within reach could (a cloud's edge,
  something near), nothing where the model is unsure. Each column is judged
  against the terrain the elevation model has in that direction (within the
  compass's doubt until Align has locked), not just the nearest line under
  the sky. Align by itself looks wide only while the model sees mountains,
  and leaves out of every match what stands over all the terrain within
  reach: under overcast the model can take the cloud layer for land, and its
  edge is no ridge.
- **What it shows stays on the land** (1.41). The line Align read, the sky
  model's line and its tint used to be drawn where they were on the screen
  when the picture was taken, so turning the phone left them behind, stuck.
  Each is now kept with the bearing it was seen at, and drawn where that
  bearing is as the phone moves (for the few seconds it shows).
- **It finds the mountains far back** (1.42). Through a window at dusk,
  with mountains far off over the sea, 1.41 saw almost nothing: the
  readout said "something near" in four columns of five, and Align waited.
  Three things were in the way, all fixed:
  - **A window's frame with light on its edge.** Going down a column, the
    readout stopped at the first place the sky ended — the frame's edge,
    which the model reads as a thin strip of sky — and called the column
    "something near". It now reads on past anything near to the land below,
    as Align's own line always did.
  - **The far land taken for a window bar.** A distant coast or range is a
    thin dark band between the bright sky and the bright sea, which is just
    what the model learned a window bar looks like. Such a band is now taken
    for land when the sky just above it is clear, the model is sure of
    "near" somewhere in it, it is under 4° tall and no clear sky goes on
    below it (a bar across the sky has sky under it; the far land has the
    sea or more land) — and only where land can be, no higher than any
    terrain within reach.
  - **Mountains in haze, pale against the sky.** The model calls them sky
    and finds only the coast at their foot. Above its line, the edge where
    the picture turns darker and bluer than the sky just over it — the
    colour of haze — and stays darker down to the line is kept as a second
    candidate: each match takes, column by column, whichever fits the
    terrain (a glow low in the sky or a cloud's base over it is brighter or
    yellower, and is not kept).

  On the 19 frames saved through that window, Align's line went from on the
  true skyline in 35% of the columns (and none at all in 34%) to 57%, and
  62% counting the candidates; the readout sees mountains in every frame.
  The two earlier sessions, sunny and overcast, read as well as before.
- **It matches the inner outlines too** (1.43). The skyline is not the only
  outline the terrain has: wherever a nearer ridge stands in front of
  farther land — an island against the mountains behind it, one range in
  front of the next — the elevation model knows that edge, and the camera
  sees most of them as well: the land behind is farther, hazier, paler.
  Once Align has a sure fit of the skyline, it looks for each of these
  outlines in the picture, within half a degree of where the fit puts it,
  and fits turn, tilt and roll to the skyline and the outlines together.
  An outline counts only when most of it is found on a clear edge of the
  picture's own, in the shape the terrain gives it — trees, houses, shadows
  and snow lines make edges too, but not in that shape — and each counts at
  half a skyline column. Each may sit a little higher or lower than drawn (a
  few metres of terrain height move a ridge 2 km off by a fifth of a
  degree), so each gets its own height in the fit: an outline tells the turn
  by its shape, never the tilt. Where you stand is known only to GPS's few
  metres, which moves a near outline sideways more than a far one, so the
  fit may move where you stand too, as far as GPS's accuracy allows: two
  outlines at different distances that moved by different amounts then tell
  where you stand, and only what they agree on turns the view. Nothing
  nearer than 1.2 km is used. If they would move the skyline's fit more than
  half a degree, or spoil it, they are left out and the skyline's own fit
  stands. On made-up pictures with a nearly flat skyline, a turn 0.3° off
  comes back to within 0.01°. Show what Align sees draws the outlines it
  matched in light blue; Settings → Experimental → Align uses inner
  outlines switches it off, to compare.
- **No jump to a near twin** (1.43). By a window under overcast, 1.42 once
  turned the view 47° the wrong way by itself: the search all the way round
  found two candidates 5° apart, the close looks at both "agreed" — one
  place seen twice, not two places alike — and it went there though barely
  a third of the skyline fitted. Two close looks now agree only when their
  candidates are 15° or more apart, and a turn found all the way round must
  fit as clearly as a first lock does (most of the skyline, a clear score,
  no rival close behind), or it is refused: "a possible match, but too
  little of the skyline fits it to turn there". What that session's frames
  recorded of the jump (candidates 5.1° apart, 37% of the skyline fitting)
  fails both rules; replayed on the frames of both of that day's sessions,
  every search that found the right direction before still does. The same
  jump had also scaled the lines 12% narrower — a clean test now puts the
  scale back (below).
- **The sun and the moon count too** (1.44). Where they are is known to a
  hundredth of a degree for every moment and place, so one seen in the
  camera picture is a compass with no terrain needed. In every picture Align
  reads, it looks for each that stands clear of the terrain: a bright,
  round, compact blob at its height (within the phone's sense of level),
  above the camera's skyline, standing out from the sky round it, and the
  only one there — across the whole picture at its height until Align holds
  the view (before 1.45 only a quarter turn either way), a little either way
  once it does. Its
  middle, to a fraction of a pixel, against where it truly is, is one more
  measurement in the same filter the skyline fits go into, counted by how
  surely it is seen (a fifth of a degree for the moon at night, a quarter
  for the blooming sun, less sure toward the picture's corners). Near where
  the view puts it and not yet held, three pictures that agree lock the view
  as skyline fits do — at night the moon alone aligns it (far from there,
  see «possible moon found» below). Held and agreeing, it sharpens the hold.
  Held and disagreeing, the skyline is looked at where the sun or moon puts
  the view: if it fits there clearly, the two agree and the view goes there;
  if there is no skyline to say, the filter weighs it like a fit (three that
  agree move the hold); if the skyline holds where it is, the light is not
  taken — a lamp or a window can shine where the moon should be. A lamp at
  another height is never looked at; one as bright at the same height makes
  it doubtful, and nothing is taken by itself. Put right by hand, the view
  follows the sun or moon only within reach, as it follows clear fits. What
  is not taken is offered to tap (below). The search all
  the way round takes nothing they contradict, and between two far-apart
  look-alikes takes the one they agree with. The Align button aligns to the
  sun or moon when the skyline gives no fit. Show what Align sees rings the
  one it saw, and the readout under the compass says what it made of it.
- **The glow as a direction check** (1.44). With the sun low or just under
  the horizon — on the coast of northern Norway in late December, all the light day — the sky over
  the horizon is brightest toward it: south at midday, south-east in the
  morning, south-west in the afternoon. Where the picture plainly shows the
  brightest part of that glow — the brightness changing by an eighth across
  the picture, the glow's shape explaining 80% of it, its brightest part
  inside the picture — the view points along the sun's line, toward the sun
  or away from it (a narrow picture cannot tell those apart: the pink band
  opposite a setting sun looks alike). A hold that puts the view across
  that line (more than 40° off it) twice in a row is let go and Align looks
  all the way round; and the search takes nothing that puts the glow across
  the view. It speaks rarely, on purpose: on the 117 frames saved on the
  23rd and 24th it spoke once — on a frame the compass had 60° wrong,
  disagreeing with that and agreeing with the truth.
- **«Possible moon found» — tap to align** (1.45). One night at a window
  the moon was in 15 of 26 saved pictures, and Align used it once: the view
  was 115° off (a correction kept from an earlier wrong match, and the
  compass out the other way), and 1.44 looked only a quarter turn either way
  of where the view put the moon. Now, until the hold is sure, Align looks
  across the whole picture at the moon's height (each blob within 2.5° of
  it). Found near where the view puts it — within 30°, about what a house
  does to a compass; since 1.46, following the compass, within the band
  round it — it is taken by itself as before. Farther, it could be
  a lamp at its height: it is taken only if the skyline fits where it puts
  the view; otherwise it is ringed in the picture, pulsing, with «possible
  moon found — tap to align», and said once in a toast. Two alike are both
  ringed, for you to tap the right one; with the view put elsewhere by hand,
  a moon out of reach is always offered, never taken by itself. A tap on the
  ring aligns the view so the drawn moon sits on the real one, and holds it
  there: the moon is the anchor. Turned away from it (or behind a cloud) for
  6 seconds, the hold lets go and the contour lines lead again — the
  gyroscope drifts — and when the moon is back in the picture, seen twice
  alike near where the view puts it, the view is aligned to it again. The
  sun is offered and followed the same way. Replayed on that night's frames,
  the moon is found in the same 15 pictures, within 0.9° of its height, all
  saying the compass was out by 26.8° ± 0.6°: offered from the fifth picture,
  12 seconds in; and after a Reset (without the wrong correction kept) 27°
  is near enough to be taken by itself.
- **The moon leads while it is in the picture** (1.48). A Christmas night
  in complete darkness: the moon was in 11 of the 27 saved pictures, but
  Align saw it in three or four. The sky model, made from daylight
  pictures, called the dark sky just under the moon land in 9 of the 11,
  and the moon was turned down as standing on land. At night (the sun 6° or
  more under the horizon) a moon 5° or more over the terrain is now looked
  for without the camera's line or the sky model having a say. Once it has
  moved the view, or you tapped it, Align follows it: it looks for it four
  times a second a few degrees round where it should be — between the
  slower looks at the skyline, with the phone only roughly still (a
  sighting counts for less the faster the phone turns) — and the line under
  the compass says "moon leads". With the compass waiting while the phone
  is tilted up at it (above), the view stays on the moon; when the compass
  wanders — a magnet, the phone lowered — Align takes the wander out within
  a second or two. Out of the picture for six seconds, the moon is let go
  as before. The sun is followed the same way.
- **Zoomed in, Align still reads the whole picture the camera takes** —
  every look, near or wide. The zoom only blows the same video up: no more
  detail, only softer, and at 4× a blur in which window bars, a lamp and
  reflections out-step the ridge (the zigzag in 1.36); the whole picture is
  as sharp as the camera gives and holds more skyline to match. Settings →
  Experimental → Show what Align sees draws the line at the zoom shown,
  broken where it jumps (a window bar, a post) rather than joined by a wall.
- **Nothing fits near the compass: it looks all the way round.** When
  three wide looks in a row see the skyline but fit it nowhere within 45°
  (the compass far out — below the horizon an iPhone's can flip — or the
  lines' scale; since 1.41 a look that fits only loosely counts too when the
  camera sees a skyline with shape, 1.5° or more of rise and fall), the drawn skyline is turned the whole circle at five
  scales, from 15% narrower to 17% wider, one scale a look, so the view does
  not stutter. The best answer must beat every other direction at every
  scale clearly — when two directions fit about as well at a glance, each
  is looked at closely, and the one that fits to a pixel taken if it
  clearly does (a fjord looks much alike both ways along it: that is still
  refused), or if both close looks end on the same turn (since 1.43 only
  for candidates 15° or more apart: closer, they are one place found twice) —
  and is then checked by the usual close fit, which since 1.43 must fit as
  clearly as a first lock, before the view is
  turned there ("Found the skyline 132° round from where the compass
  pointed — aligned there") and, while Auto scale is on, the lines scaled to
  it. It reads the line with the sky model when that is on, as every other
  look does (before 1.39 it read the old line alone, which takes a cloud's
  edge for the ridge). At most every 15 seconds; tens of milliseconds a look.
- **Tap ⌖ (Align)** to match at once, anywhere within 45° of compass error,
  and when nothing fits there it looks all the way round at once.
  It says honestly when it cannot be sure — in thick cloud, fog or the dark,
  or when two places fit about as well. Against a flat sea horizon it levels
  the view (the tilt is plain to see) but cannot set the compass (a flat line
  looks the same in every direction). Then fall back to:
- **Drag sideways** until the drawn contour sits exactly on the real ridge.
- **Pinch to zoom**, as in the phone's camera app (or scroll, on a
  desktop): 1× to 4×, and the drawn lines stay on the ridges at any zoom.
  The pill just above the timeline says how far (a tap: 2×, and back to
  1×) — out of the middle of the view, where the crosshair is. The
  picture is enlarged about its middle rather than the camera zoomed: Safari
  lets no page zoom an iPhone's camera, and an enlarged picture is exactly a
  quarter of the view at 4×, so the lines and Align's analysis stay true.
- **Auto scale: the skyline sets the lines' scale.** How wide the camera
  sees (the lines' scale) starts from the phone's lens when it is known
  (below), and Align by itself then measures it from the skyline (below).
  To scale by hand, tap the ruler beside **Auto scale**: a slider (with − and
  + for a percent at a time), and while it is open a pinch scales the lines
  instead of zooming. Scaling by hand — there or in Settings (Camera and
  compass → Lines' scale) — turns Auto scale off, so your choice stays; the
  **Auto scale** button (its dot lit while it is on) turns it on again and
  measures at once. Settings → Camera and compass → Scale the lines by
  itself is the same switch.
- **The phone and its camera.** Settings → Camera and compass says what a
  web page can tell: on Android the model (Chrome says it), on an iPhone a
  guess from the screen size and the cameras on the back ("iPhone 15 Pro or
  14 Pro"); the cameras on the back (ultra wide, telephoto); the one in use,
  its picture size and frame rate; the zoom; and where the lines' scale came
  from. A known lens sets the starting scale — the 24 mm of the Pro iPhones
  since the 14 Pro sees about 72° across the long side, the 26 mm of most
  others about 67°. If Safari hands the page one of the lens-switching back
  cameras ("Back Dual Wide Camera", "Back Triple Camera" — they change lens,
  and field of view, by themselves), the plain 1× camera is taken instead
  when its name gives it away. Saved camera frames carry all of it.
- **The field of view and where you stand are measured too.** Each sure
  match also says how much narrower or wider the camera sees than drawn
  (from the far ridges across the picture — only where it can tell a wider
  view from a turn and a tilt: along a smooth wall at one height it cannot,
  and those views are left out), and — when hills close by are in
  view — how many metres east, north and up you stand from where GPS put you
  (a near hill moves with where you stand, a far ridge hardly at all). While
  Auto scale is on, once four views agree closely on a field of view a
  degree or more from the one in use, the lines are scaled to it ("Lines
  scaled to the skyline: field of view 64.5°"). Once six agree that you stand 3 m or more from the GPS
  fix (or your eyes 2 m higher or lower — an upstairs window, say), the view
  is worked out again from there and the hills close by line up too — never
  further than GPS's own accuracy allows (2.5×, at least 15 m), nor more than
  25 m up. Reset goes back to the GPS fix.
- **Drag vertically** a little if the line floats above/below the ridge.
- **Double-tap** to reset alignment (back to the compass alone).
  Waving the phone in a figure-8 recalibrates the magnetometer itself — the
  app detects the jump and re-locks immediately.
- **See what Align sees**: Settings → Experimental → Show what Align sees
  draws the line between sky and land it found in its latest picture —
  green where it took it for land, amber dashes where for trees (they may
  hide the land, and are never matched). With the sky model on it draws the
  model's line instead, in the colours above, with the line of text under
  the compass — and, in light blue, the terrain's inner outlines it matched
  (above). Each stays on the land as you turn.
- **Follow the phone's compass**: Settings → Camera and compass, on by
  default (above). Switched off, each sure match and drag holds the view to
  the gyroscope, a correction is remembered where you stand, and Align by
  itself searches up to 45° out and all the way round, as before 1.46.
- **Align uses inner outlines**: Settings → Experimental, on by default.
  Switched off, Align fits the skyline alone, as before 1.43.
- **Align uses the sun and the moon**: Settings → Experimental, on by
  default. Switched off, they and their glow are left out of Align and none
  is offered to tap (the sun and moon are still drawn, with Settings → On
  screen → Sun and moon).
- **3D terrain over the camera**: Settings → Experimental. Draws the terrain
  the app knows — the photo-like 3D view, from the same heights as the
  contour — see-through over the camera picture, sky left clear. Where its
  mountains, islands and ridges sit on the real ones, the lines are right;
  where they stand apart, you see by how much and which way. It is for
  testing and costs some battery; taps go through it.
- **Sky model (AI)**: Settings → Experimental. Through a window, Align's
  usual way — the first clear step down from the sky, column by column —
  catches a window bar, a hanging lamp or a reflection as often as the
  mountain, and the line zigzags between them. Switched on, a small neural
  network that runs on the phone (offline, in the background) sorts every
  pixel of the camera picture into **sky**, **land** — terrain the
  elevation model knows: mountains, islands, the sea — and **near**: window
  bars, lamps, trees, houses. The line is then only where sky meets land,
  set onto the picture's own edge there; behind a bar or a lamp there is
  simply no line, so nothing to zigzag to. With Show what Align sees on, the
  view is tinted with its answer: land green, near red. It is new, so it is
  off until you switch it on.
- **Collect frames for the sky model**: Settings → Experimental. While on,
  the camera view keeps a picture every 3 seconds with where the phone
  pointed (up to 200); **Share** hands them on as one zip file (on an
  iPhone: Save to Files, Mail, AirDrop…). Pictures from where Align goes
  wrong — through your window, in haze, at dusk — are what the next model
  learns most from. They stay on the phone until you share them.

Once aligned, it stays aligned as you pan around — the offset is remembered
for the session, and the lines' scale permanently.

### Offline & repeat visits

A service worker caches every elevation tile you've ever loaded (up to
~1200 tiles ≈ 60–90 MB, oldest evicted first). Practical effects:

- Second visit to the same area: terrain loads near-instantly.
- On the trail with no signal: if you loaded the area before (e.g. on the
  drive in, or via virtual mode at home), the contour still works fully
  offline. *Names* are kept too — summits, towns and islands: the last 32
  areas you opened are named straight away on the next visit, with or
  without a connection, and are refreshed in the background once they are
  two months old.
- Settings → Offline → "Saved terrain and names" shows what's stored and
  can clear it.

The app itself also works offline after the first visit (add it to your
home screen for a fullscreen experience). Online, each load checks the app's
files with the site (an unchanged file is a short "not modified"), so a new
version shows on the next load rather than up to ten minutes later. The
battery-friendly render loop only redraws when the view actually moves.

**Testing Align: Settings → Testing.** It shows the version running, and
**Start a clean test** (tap twice) loads the newest version from the site —
the app's saved copy is cleared, terrain and names are kept — set up the way
Align is tested: Align by itself, Auto scale, the sky model, the inner
outlines, the sun and the moon, Show what Align sees and the 3D terrain over
the camera on, Track without GPS off — and since 1.43 the lines' scale back to the lens's own,
for Auto scale to measure again from the skyline (a scale measured before
holds otherwise, even one a wrong match set: 1.42's wrong turn by the
window also narrowed the lines from 74.6° to 65.8°). The compass corrections kept for
places stay (until 1.41 they were forgotten too, which left Align starting
from the compass alone, often 20° or more out indoors). Frames are then
collected as soon as the camera view opens (Experimental → Collected frames
→ Share sends them), and a note says which version runs and what was set.

### The sun and the moon

A printed sunset time assumes a flat sea horizon. Under a mountain wall the
sun can go an hour and a half early; on a summit it hangs on long after the
valley is dark. The app already knows the elevation angle of the terrain in
every direction, so it gives you the real answer:

- the sun's **track across the sky** for the day, drawn solid where the sun
  clears the terrain and dashed where the ridges hide it
- a ring with a time where the track crosses the skyline — **the moment the
  sun actually appears and disappears from where you are standing**
- the sun's position right now, dimmed to an outline when terrain is in the
  way, and hour marks along the arc
- in the virtual panorama the terrain is lit from the sun's real direction,
  so the slopes that are bright on screen are the slopes that are bright
  outside
- **the moon** (since 1.44): where it is now, drawn lit as much as it is and
  on the side the sun lights, so the real moon over the camera picture
  should sit on it; its track for the day as a dotted silver line, faint
  where the terrain hides it; and a ring with a time where it clears the
  skyline and goes behind it — moonrise and moonset over the real terrain.
  It is worked out from where you stand on the earth's surface rather than
  from the earth's centre (the moon is near enough that this moves it by
  up to a degree, twice its own width), and agrees with an independent
  ephemeris to a few thousandths of a degree. In a northern winter it is
  the light that matters: around full moon near the solstice it stays up
  through the whole long night.

**The day** sits at the bottom, beside the compass map: a strip of the
whole local day coloured like the sky hour by hour, from the sun's real
height where you stand — deep blue night with stars, violet twilight, the
warm colours of dawn and dusk, blue day. The moon stands at the hour it is
highest over the terrain that day, lit as it is, with how much of it is lit
(none on a day it stays behind the mountains); the sunrise and sunset icons stand at the times the sun clears and leaves the
real skyline, with those times beside them, and the sun stands at its
highest. The glass track under them is lit **gold where the sun reaches
you** over the terrain — in the mountains that can be twice a day, or not
at all. On a phone the strip is wider than the bar: **scroll it left and
right** under the handle in the middle, and the clock over the handle is
the time the view shows. On a wide screen the whole day is laid out at once
with the date beside the clock; click or drag along it. **now** snaps back
to the present. Midnight sun and polar night are handled, and so is their
local equivalent — in a deep enough valley the strip simply says "no sun
here today" by a faint sun at noon, which in a Norwegian winter is the
honest answer.

The day comes in **four looks**. The round button at the right of the bar
tries the next one (a note says which it is), and **Settings → On screen →
Timeline at the bottom** picks one:

- **Sky**: the one described above.
- **Ridges**: a graph of the day that shows *why* the sun reaches you when
  it does. The dark silhouette is the skyline in the sun's direction, hour
  by hour: the mountains it moves behind. The line over it is the sun's
  height. It is gold, with a warm glow under it, while the sun clears the
  ridges, and faint while they hide it. Where the two cross are the real
  sunrise and sunset, with their times. The sun itself rides the handle at
  its height at the time shown, hollow while it is behind the mountains.
- **Light**: the photographer's day. Night, the twilights, the **blue
  hour** (the sun 4–6° down) and the **golden hour** (from 4° down to 6°
  up) and day are named bands, with the times of the blue and golden hours
  where there is room. In a Norwegian December the whole light day is one
  long golden hour; in June the night never gets darker than twilight.
- **Slim**: a lower bar the view shows through. It has one thin ribbon of
  the day's sky, gold where the sun reaches you, and the hours.

### The northern lights

In the 3D view (1.47; Settings → On screen → Northern lights, on by
default) the aurora stands in the sky where **NOAA's 30-minute aurora
forecast** puts it — as it would look from where you stand: a band low over
the northern horizon when the oval is several hundred kilometres north,
higher up the nearer it is, overhead when it is over you, behind the
mountains where they are in the way. It is drawn as bright as the
forecast's chance and the dark allow (nothing in daylight; half as bright
with the sun 6° down, in full once it is 10° down), green with folds and
rays, and red high up only in a strong display. It is named where it is
strongest — **"Aurora 45 %"**, with the forecast's time — and when you look
another way a note at the edge of the screen points to it ("Aurora 45 %").
Settings says it in words too: "NOAA's forecast for 22:10: northern lights
45 % to the north, about 12° up (450 km off)."

The forecast is NOAA's OVATION model, made every five minutes from the solar
wind measured on its way to the Earth: for every degree of the globe, the
chance of seeing aurora overhead there in about half an hour. The app asks
for it every 10 minutes while the 3D view is open — about 0.9 MB straight
from NOAA, or a few tens of kilobytes through your traffic relay (below),
which sends only the stretch round you. It covers about the next half hour:
on the timeline it is shown within an hour of the forecast's time, turned
with the Earth (the oval keeps its place towards the sun, so it moves 15° of
longitude an hour), and fades out two hours off. It is not in the camera
view, and it is a forecast of the chance, not a photograph: clouds are not
taken into account.

### Your own points

Tap **✚**, aim at a spot on the mountain, and tap it. The app works out
exactly which piece of ground you pointed at — position, height and distance
— and opens an editor where you can name it, write whatever you want to
remember, and pick a kind (summit, hut, water, route, camp, hazard,
viewpoint, or a plain note).

After that the point lives on the landscape:

- it appears as a lichen chip wherever that ground is on screen, with a dot
  on the chip when there is a note to read
- aim at it and tap the screen for its full card (note, line of sight,
  light) with an **Edit** button — double-tap still edits; with the tag
  beside the crosshair switched on, its note shows there as soon as you
  look at it
- it shows on the plan view as a small lichen diamond
- **it is only drawn when the ground it marks can actually be seen from where
  you stand.** Walk behind a ridge and the note goes away with the place it
  describes. Settings has a switch to show hidden ones anyway.

You can also tap the map while ✚ is armed, to mark somewhere you are not
looking at. **Esc** cancels.

Points are kept in this browser, on this device — which is convenient and
also fragile, since clearing site data takes them with it. **Export** writes
them to a JSON file; **Import** reads one back, skipping anything already
there, so sending your points to a friend or moving them to a new phone is a
file and two taps. **Delete all** (Settings → Your points) clears every
point — it asks for a second tap first, and its toast can undo it for a few
seconds.

### The toposcope

The round plan view in the bottom corner is shaded straight from the same
elevation data, so it needs no extra downloads:

- **you** are the dot at the centre, north is up, and the rose pointer on the
  bearing ring is the way you are facing
- the **dashed range rings** are tinted in the same distance colours as the
  skyline — so the map is also the legend: a ridge drawn in the colour of the
  20 km ring is 20 km away
- the **pale outline** is your viewshed — how far you can see in every
  direction. Its lobes run down the valleys; the notches are where a
  mountain cuts the view short. Rise into the air and watch it balloon.
- the rose wedge is the slice you are looking at right now
- white triangles are visible summits, lichen diamonds are your points
- **⌄** folds it away to a small button; the toggle is in Settings, or press **M**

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
the terrain is drawn as a 3D landscape from that point — lit by the real
sun, hazed by distance, with the near ridges overlapping the far ones
exactly as they would in life.

**Photo-like.** With WebGL2 (practically every phone and computer of the
last few years), the 3D view is drawn the way a photograph of the place
would look: rock and grass textured on the ground itself, snow
on the tops, cliffs left bare, water that takes the sky's light and
darkens toward you, far ridges fading into the haze. The sun lights it from
where it really stands at the time on the slider, with cast shadows — at a
low sun the valleys fill with shadow while the summits keep the rose light
of evening. The snow line follows the latitude and the season (about
1300 m in a Norwegian late summer, some 600 m lower in late winter; about
2900 m in the Alps). It is drawn from the very terrain samples the contour
comes from, so the picture's skyline and the contour line agree to a
fraction of a pixel. It is the only look the 3D view has (from 1.30 the
older drawn look is gone); a device whose GPU cannot draw it shows the lines
and names on a dark ground. The camera view is unchanged — there, the
picture is the camera's.

**The sky keeps time.** Its colour follows the sun's actual elevation for
your position and the time on the slider: blue at midday, warm toward the
horizon in the evening, rose and violet through twilight, and stars once it
is properly dark — fixed on the sky, so they turn as you look around, and
hidden behind the ridges like everything else. The far ridges fade into the
same haze colour as the horizon above them. In a Norwegian June the sun only
dips a few degrees below the horizon, so you get the white night instead of
stars; in January the dusk comes at lunchtime. Drag to look around, scroll or pinch to zoom,
and move around as above. Great for previewing a summit view before a hike.
Shareable: `index.html?lat=62.5675&lon=7.687&virtual=1`.

### The big map

The compass map in the corner opens into a full-screen map: tap the
**expand** button in its top-left corner (or just tap the compass map; a
drag on it still walks the virtual panorama, as before). It is also a tool
for trying the app anywhere without going there.

**The map** is a real one: towns, roads, paths, lakes, rivers and peak
names from OpenStreetMap, served as an open vector map by
[OpenFreeMap](https://openfreemap.org) — free, open source, no account or
key — and drawn by [MapLibre GL](https://maplibre.org), with the
skyline's own elevation tiles laid in as hill shading. The layers button
switches to **Norway topo**, Kartverket's topographic map with marked
paths, contour lines and every farm, lake and summit name (Norway only).

- **search** at the top: a town ("Åndalsnes"), a peak, a lake, a hut — or
  coordinates, typed any common way: `62.5675, 7.687`, `62,5675 7,687`,
  `62.5675N 7.687E`, `62°34'03"N 7°41'13"E`. Summits in view and your own
  points come first. Choosing a result flies there and drops the marker.
- **drag** to move around, **pinch**, **scroll** or **+ / −** to zoom.
  Zooming here only changes this map: the camera view's zoom and the
  viewing distance stay as they were.
- around the viewpoint: the dashed circle is how far the view reaches, the
  outline is the **viewshed** — the ground you can actually see from there
  (hidden ground is shaded) — the rose wedge is where you face, and aircraft
  and ships are drawn with their trails
- **hiking trails**, when switched on in Settings: red and dashed over the
  map's own paths, wherever its tiles hold them — the marked trails from
  about 10 km across, every path closer in. Kartverket's topo map draws its
  own; on the terrain-only map the app draws the trails and roads it has
  around the viewpoint.
- **what you were looking at**: tap a summit, a town, one of your points,
  an aircraft or a ship in the view, then open the map — it opens on it,
  framed with you. A summit, place or point is marked with the pin and
  named (a summit ringed in rose too, its name shown even zoomed out); an
  aircraft or ship is ringed and followed. It stays the map's until you open
  another card, or put the marker somewhere else.
- **summit names**: those seen from the viewpoint are named with their
  height under a solid mark; zoom in further and the others around appear
  too, quieter, under an open one. A name that would land on another waits
  for more room; the mark stays. (The open map's own peak labels give way
  to these around the viewpoint; the topo map letters its own.)
- **tap a summit, an aircraft, a ship or one of your points** for its card —
  the same card as in the view, over the map, with the line of sight, the
  sun, and **Stand on top**. A summit is marked and moved into the strip
  above the card; an aircraft or ship is ringed and followed. **Esc** or ✕
  closes the card and leaves you on the map.
- **tap** open ground to place a marker; the card tells you what it is, how far and
  which way, and how high the ground is there. **View from here** moves the
  viewpoint to it; **⌖** brings the map back to the viewpoint.
- in **camera view** the marker stands in for your GPS position — handy for
  checking the overlay against somewhere far away — until you open the map
  again and choose **Back to GPS**
- **Show on map** on an aircraft's or ship's card opens the map framed on
  you and it together: it is ringed in rose with its name, height (or
  speed) and distance beside it, and a dotted line of sight runs to it
  from where you stand. The map follows it, zooming out as it flies away;
  drag the map and following stops, and the plane (or ship) button in the
  column on the right picks it up again. Closing the map takes you back to
  its card.
- on a keyboard: arrows pan, **+ / −** zoom, **Esc** closes

**Smooth zoomed in** (1.49). Zooming in close from the camera view used to
stutter, for three reasons, all gone:

- the dashed circle of the viewing distance was drawn whole. Zoomed in
  close it is hundreds of thousands of pixels round: more dashes than a
  frame has time for, redrawn at every step of a pinch — 11 ms a frame at
  the closest zoom in a desktop browser, many times that on a phone. Now only the
  part that crosses the map is drawn (0.1 ms; the picture is the same).
- the camera view went on underneath: drawn afresh every frame as the
  phone moved in the hand, with Align reading the camera and the sky model
  running. While the big map covers it, nothing under it is drawn and Align
  waits; aircraft and ships still move on the map, and its rose slice of
  view still turns with the phone. Closed, all goes on as before.
- the open map's buildings are 3D from zoom 14 — on a map that is never
  tilted. They are laid flat (from above they look the same), and the map
  is drawn at twice the screen's CSS pixels at most rather than an
  iPhone's three.

The map library (about 1.6 MB) is part of the app and only loads the first
time the map opens. The map itself needs a connection; without one you get
terrain shading from the elevation tiles you have already loaded, and
without WebGL the simpler terrain map. Place search needs a connection
too, but coordinates and your own points work offline.

### Track without GPS (experimental)

**Settings → Experimental → Track without GPS** adds a chip under the
readout and a second line on the camera view:

- **Pink** — the computed contour, as always: the skyline the terrain says
  you should see from where the app thinks you are.
- **Green** — the **camera contour**: the skyline found in the camera
  picture itself, a few times a second. Its button on the tool rail (and a
  switch in the panel) hides and shows it.

On top of each other, you are where the app thinks you are. Shifted
sideways as a whole, the compass is off. Near ridges and far ones out of
step with each other, the *position* is off — and that is what it corrects.

Tap **Start from here** (your GPS position, or the spot the view stands on)
and there is nothing more to enter:

- The phone's **motion sensor** is read many times a second and averaged
  over each second; it feels the boat speed up, slow down and turn, and
  carries the speed on between fixes.
- **Fixes by themselves**: whenever the camera sees enough skyline (every
  8 s, or every 14 s once the lines agree), the green line is matched
  against the skyline from every place nearby. The match moves you, and
  measures the compass error too.
- The **speed and course** come from the fixes, sharpened by the motion
  sensor — an accelerometer feels changes of speed, never speed itself, so
  a steady 8 kn reads the same as tied up. After a couple of minutes on a
  clear day the speed is good to about a knot.
- The contour follows the tracked position every 40 m. On the maps: the
  track in glacier blue, fixes as lichen diamonds, the uncertainty ellipses
  and the start.
- **Compare with GPS** keeps GPS running in the background as an answer
  key; **Save the log** writes the whole session to a JSON file.
- It needs a visible skyline on a clear day: in fog, low cloud or at night
  there are no fixes, and the uncertainty keeps growing until there are.

Everything for it lives in `js/nogps/`, with its own README on how it works,
what to tune and where an AI skyline finder would plug in. Switched off,
none of it is loaded.

## Live aircraft and ships

Turn this on and the aircraft and ships around you are drawn where they
actually are — over the camera, in the 3D view and on the map:

- **aircraft** as a small plane seen from below, pointing the way it is
  flying (helicopters have a shape of their own), labelled with the callsign
  or registration and the height
- **ships** side-on and bow first, labelled with the name and speed
- anything **behind a mountain** as a dashed outline: it is there, but you
  will not see it from where you stand. It is the same test the contour uses.
  **Settings → Live traffic → Hide those out of sight (dotted)** leaves them
  out of the view altogether — icon, label, trail and side note — all but
  one you have chosen; the maps still show every one.

Aim at one, or tap it, for its card: what it is ("Airbus Helicopters H135"),
where it is in words ("In the air 26.4 km to the north-east, heading
south-west"), height, speed and climb, or for a ship its speed, course,
status and destination. **Show on map** opens the big map on it (see
above); **Live tracker** follows an aircraft on the feed's own website, and
**MyShipTracking** opens a ship's own page there, found by its MMSI.
**Whole path** shows everywhere it has been — a ship's last 24 hours, an
aircraft's whole flight since take-off — as its line in the view and on
the big map, which opens framed on all of it with the time marked along it
(where it started in bold, then every so often on the clock's round
numbers: every ten minutes on a short flight, every few hours on a day at
sea). The card then says since when and how far; the same button hides it.
It needs the relay's latest code, and for aircraft its OpenSky client. The
card keeps itself up to date while it is open, and
while it is open the compass map rings it in rose — or, if it is further
out than the compass map reaches, puts a rose pip on the rim in its
direction. Between updates — every 10 s for
aircraft, every 30 s for ships — each one is carried along its course, so
the icons glide instead of jumping. Two switches in **Settings → Live
traffic** turn each kind on and off.

**Side notes** can point out anything **out of the frame** on the screen's
edge: an arrow aimed the way to turn, with its icon, name and distance —
six at most, nearest first, so the traffic the map shows around you can be
found through the camera too. Tap one for its card; in the 3D view the view
swings round to it. Side notes give way to summit names: they slide along
the edge rather than cover one, and leave out what will not fit. They start
off (from 1.29, and switched off once for everyone who had them): the
**side notes button for aircraft and ships** at the bottom of the column on
the right (two labels with arrows; it appears while live traffic is on)
turns them on and off in one tap, and **Side notes for those out of view**
in the same settings does the same. Names out of view have side notes of
their own, on their own button (see [Names](#names)).

Behind each one runs a thin **trail**, fading towards its tail: forty
points behind an aircraft, one every ten seconds (about seven minutes, some
90 km behind an airliner), and sixty behind a ship, one every thirty seconds
(half an hour) — on the map as well as in the view. It starts where each
one was **before you opened the view**, whenever the relay can find out:
a ship's track comes from BarentsWatch on the same AIS client, an
aircraft's from the OpenSky Network once the relay has an OpenSky client
(steps 10–11 below). Without them a trail starts short and grows. Where a
trail passes behind a mountain it is dashed, like a hidden icon. **Trails
behind them** in the same settings turns them off, and then nothing is
asked about where they were.

### Why it needs a relay

The data is free, but a web page is not allowed to read it directly:

- the open aircraft feeds (airplanes.live, adsb.fi, adsb.lol, OpenSky) don't
  send the CORS header that lets a page read another site's data
- Norway's open ship data (AIS from the Norwegian Coastal Administration,
  served by BarentsWatch) needs a client secret — and anything inside a web
  page can be read by anyone who opens it

So the app asks through a relay: [`relay/worker.js`](relay/worker.js), one
small Cloudflare Worker you deploy once on the free plan. It asks only for
the area around you (and, for the trails, one ship's or aircraft's track
at a time, by its MMSI or ICAO address), keeps only the fields the app
draws, adds the CORS header, and holds your BarentsWatch and OpenSky
secrets where no page can see them. It has
no database and keeps no logs of its own. The feeds see the relay, not your
phone, and the relay rounds your position to about 100 m before asking for
aircraft (the ship list is fetched whole, so your position is not sent at all).

### Set it up (about five minutes)

**Aircraft** need nothing but the relay:

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Open **Workers & Pages** → **Create application** → start with **Hello
   World**. Name it — say `skyline-traffic` — and **Deploy**.
3. On the Worker's page choose **Edit code**, replace everything in the
   editor with the contents of [`relay/worker.js`](relay/worker.js), and
   **Deploy** again.
4. Copy the Worker's address from its page. It looks like
   `https://skyline-traffic.<your-name>.workers.dev`.
5. In the app open **Settings → Live traffic**, paste the address and tap
   **Test**. "The relay works for aircraft" means you are done: aircraft
   appear within ten seconds of opening a view.

**Ships** (Norwegian waters) also need a free BarentsWatch AIS client:

6. Register at [barentswatch.no](https://www.barentswatch.no) and open
   **My page** ([barentswatch.no/minside](https://www.barentswatch.no/minside)).
   Under **API access (for developers)** choose **New client**, make it an
   **AIS client** (not an API client), and choose a password for it — that
   password is the client secret.
7. Copy the **Client ID** shown on My page. It is your e-mail address, a
   colon and the client's name: `kari@example.com:skyline`.
8. In Cloudflare: your Worker → **Settings** → **Variables and Secrets** →
   **Add**. Type **Secret**, name `BW_CLIENT_ID`, value the client ID. Add a
   second secret, `BW_CLIENT_SECRET`, with the password. **Deploy**.
9. Back in the app, tap **Test** again: "The relay works: aircraft and ships
   are ready." Ships' trails now start where each ship was before you opened
   the view.

**Aircraft trails from before you opened the view** (optional) need a free
OpenSky Network API client:

10. Make an account at [opensky-network.org](https://opensky-network.org),
    open your **Account** page and create an **API client**. Keep its client
    ID and client secret.
11. In Cloudflare add two more secrets the same way, `OPENSKY_CLIENT_ID` and
    `OPENSKY_CLIENT_SECRET`, and **Deploy**. **Test** in the app then says
    "Trails start where each one was before you opened the view."

**Updating the relay.** When the app needs more of the relay than the copy
you deployed (version 2 adds the tracks behind the trails, version 3 the
whole path), open the Worker → **Edit code**, replace everything with the
new [`relay/worker.js`](relay/worker.js) and **Deploy**. Your secrets stay where
they are. Until then everything works as before, trails start when the view
opens, and **Test** says the relay's code is out of date.

**Optional: keep the relay to yourself.** Anyone who learns its address can
use it. The data is public anyway, but they would be spending your free
quota. Under **Variables and Secrets** add one of type **Text** named
`ALLOW_ORIGIN`, holding the address you open the app from — just the scheme
and host, `https://kari.github.io`, not the full page address (separate
several with commas) — and **Deploy**. Other sites are then refused, and
told why.

From a terminal instead of the dashboard:

```bash
npx wrangler deploy relay/worker.js --name skyline-traffic --compatibility-date 2026-12-01
npx wrangler secret put BW_CLIENT_ID --name skyline-traffic       # ships only
npx wrangler secret put BW_CLIENT_SECRET --name skyline-traffic   # ships only
npx wrangler secret put OPENSKY_CLIENT_ID --name skyline-traffic       # aircraft tracks only
npx wrangler secret put OPENSKY_CLIENT_SECRET --name skyline-traffic   # aircraft tracks only
```

### What to expect

- **Aircraft** come from volunteers' ADS-B receivers: airplanes.live first,
  then adsb.fi and adsb.lol if it doesn't answer. High-flying airliners are
  usually covered. Low flyers — a helicopter deep in a valley, a small plane
  among the peaks — only show where some receiver has a line of sight to
  them, so some will be missing, and aircraft that don't broadcast ADS-B
  never appear.
- **Heights** are the aircraft's own GPS height where it sends one, otherwise
  its pressure altitude, which can be out by a hundred metres or more in a
  deep low.
- **Ships** come from the Norwegian Coastal Administration's open AIS data —
  coastal stations in Norway and on Svalbard, offshore stations and Norwegian
  satellites — for the Norwegian economic zone. Elsewhere there are no ships.
  The open data leaves out fishing vessels under 15 m and leisure and sailing
  craft under 45 m.
- **Positions are a few seconds to a few minutes old.** The app carries each
  one forward along its course for a while (aircraft up to 45 s, ships up to
  5 min) and stops drawing anything it has not heard from in a minute
  (aircraft) or half an hour (ships).
- **Where each one was before.** For a ship the relay asks BarentsWatch's
  historic AIS for the last 35 minutes of its track. For an aircraft it asks
  the OpenSky Network for the flight's track: a waypoint wherever it turned
  or changed height, and at least one every 15 minutes in straight and level
  flight, so the trail runs straight between them. OpenSky's heights are
  barometric; the app shifts them by the difference between the GPS and
  pressure heights the aircraft reports now. Each target is asked about
  once, nearest first, two at a time. A free OpenSky account has 4,000
  credits a day and a track costs 4 — about a thousand aircraft a day; when
  they run out, aircraft trails start when the view opens until OpenSky says
  they are back. OpenSky's data is for research and non-commercial use, and
  the card names it as the source of the trail.
- **A whole path** is asked for only when you press the button: a ship's
  day as four questions of six hours each (so no one answer is too long for
  the relay to read in the free plan's CPU time), thinned to a point a
  minute; an aircraft's flight as one question to OpenSky, the same answer
  its trail came from if that was within the minute.
- **Free-plan limits.** Cloudflare's free plan allows 100,000 requests a day
  and 10 ms of CPU time per request. One phone with both kinds switched on
  makes about 480 requests an hour, plus one for each ship or aircraft that
  comes into range, for its track — so even a full day stays far inside it.
  The heaviest job is reading the ship list: BarentsWatch's latest-position
  list is the whole fleet at once, a few thousand vessels, which took 3–6 ms
  in a test with synthetic data.
  The relay does it at most every 20 seconds and shares the result. If ships
  keep failing while aircraft work (the app tells you so), the Worker's logs
  will show requests ending in a CPU-limit error; the $5-a-month Workers
  Paid plan lifts the limit.
- **It is not for navigation.** Positions can be late, missing or wrong.
  Never use this to keep clear of anything.
- **The northern lights** (since 1.47, relay version 4): with a relay set,
  the app asks it for NOAA's aurora forecast — the relay fetches NOAA's
  whole-Earth file at most every four minutes and sends each phone only the
  stretch round it (`/aurora?lat=…&lon=…`, about 40 kB instead of 0.9 MB).
  An older relay, or one that fails (reading NOAA's file is close to the
  free plan's 10 ms of CPU time), and the app asks NOAA itself.

## How it works

1. **Elevation** — [Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/)
   (Mapzen "Terrarium" encoding; SRTM/NED/GMTED composites), served from
   whichever regional mirror answers a probe first. Every tile the ray-march
   will touch is worked out up front and downloaded 10 at a time, so the
   march itself never waits on the network — about 100 tiles for a 50 km
   view, roughly 8× faster than fetching them as needed. Zoom 13 for the
   nearest 2 km (about 8–10 m a pixel in Norway: the tiles carry Kartverket's
   10 m terrain model there, and a hill 300 m away is then drawn from its own
   detail — a 10 m error at that distance is 2°), zoom 12 out to 8 km,
   coarser further away. The tiles include the depth of the sea floor; depths are
   lifted to sea level on load, because from a shore (or a ferry) what you
   see is the water's surface — a fjord is flat water, not a canyon. The cost
   is that dry land below sea level, such as the Dead Sea shore, reads as 0 m.
2. **Visibility** — from your position (your elevation is read from the DEM,
   plus eye height) one ray is cast per 0.3° of azimuth, 1200 in all,
   sampled every 10 m close by (the terrain model's own grid), every 1.4%
   further from 700 m, every 260 m beyond 19 km.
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
3. **Peaks** — every *named* `natural=peak`, `natural=volcano` and
   `natural=hill` node within the view distance plus 10 km, from
   OpenStreetMap: from [your own summit pack](#your-own-summit-and-place-packs) if one
   is set up, else via Overpass in **one question per area** together with
   the places below (see [Asking the name servers](#asking-the-name-servers)).
   There is no cap on the answer: Overpass returns elements in id or tile
   order, not by height or distance, so a capped answer is an arbitrary
   slice of the map — and in Møre og Romsdal a 50 km circle holds well over
   a thousand named tops. An answer that carries a server-side error is
   refused (Overpass sends what it had when it ran out of time). Answers are
   kept in the browser (Cache API, 32 areas, fresh for two months).
   **Every** summit is then tested, not just the highest — from a valley
   floor the tops in view are the near walls' own, often lower than the
   distant giants they hide. Three steps, cheapest first: at the computed
   skyline it *is* the skyline; below it and beyond the ridge that forms the
   skyline on both neighbouring rays it is hidden; anything else (a top in
   front of the skyline) gets a line-of-sight march through the DEM, nearest
   first, so summits behind a nearer ridge aren't labelled onto it. A named
   summit found hidden gets one more look (`falsepeaks.js`): the tops of
   the contour lines on screen — a point of the skyline or of a ridge line
   higher on screen than its line for 120 m to either side — within 1 000 m
   of it are tried, nearest first, and the summit takes the first it owns:
   lower than it, and reached from it by flooding the terrain model over
   ground no more than 30 m below that top.
   **Places** come from [your own place pack](#your-own-summit-and-place-packs)
   (GeoNames) if one is set up, else in the same answer as the summits:
   towns and villages, islands and
   islets, fjords, bays, sounds and headlands, each kind only as far out as
   it is shown (a hamlet is not named 40 km off) plus the 10 km margin.
   Areas — an island's coastline, a fjord's polygon, asked for to 40 km at
   most, as they are the costly part — come as the middle of their
   outline; a fjord whose middle
   lands on a mountainside is left out rather than lettered there. Each is
   anchored on its ground (sea level for water) and counts as seen when a
   line of sight reaches a little above it — a town's roofs, an islet's
   rocks, a mast on the fjord. **Islands** are also found as land
   (`js/islands.js`): the heights the horizon march read along every ray
   (1 200 rays, 26–260 m steps) form a polar grid, and ground above 0.5 m
   that hangs together across it is one land mass — flooded from cell to
   cell along each ray and between neighbouring rays. A mass wholly within
   reach is an island; the island names whose spots lie on it (or within
   250 m of it) name it, an islet's name only where no island's is, and
   where it carries two islands' names each takes the ground nearest its
   spot. A mass that runs out of reach is named only by one island's name,
   and only when it is under 2 500 km² in reach and leaves reach along less
   than 90° of the edge — otherwise it is the mainland. The same sight rule
   as the skyline marks the cells in view; an island whose name spot is out
   of sight is lettered in the middle of the widest stretch of rays it is
   seen on, halfway up what is seen there, and the crosshair's point on the
   ground (the pick behind “tap the mountain”) is looked up in the grid.
   Main islands are those with 2 km² of their own land in reach.
   When you move, the list in hand is re-tested
   from the new spot at once; a new list is asked for when the old circle
   no longer covers the view — once you have stopped for a moment, so
   jumping about the map asks once, for where you stop — and that question
   runs on its own, so the constant recomputes of walking or following GPS
   cannot cancel it.
4. **Projection** — device orientation (W3C Euler angles → rotation matrix,
   iOS compass correction via `webkitCompassHeading`) yields a true camera
   basis; every terrain point is projected through a pinhole model, so
   pitch, yaw *and roll* behave exactly like the real camera. On an iPhone
   alpha starts from an arbitrary zero, and the compass is the heading of
   the phone's top edge — which, held upright, points almost straight up
   and swaps sides as the camera tips across the horizon. The correction is
   therefore solved from that edge's own heading (from all three angles, so
   either of the equivalent Euler forms gives the same edge), never lets a
   half-turn through near upright or while looking up, and takes a real
   change of the compass only once it holds. The compass is Core Location's
   `CLHeading.magneticHeading` — the Compass app's own — with its
   `headingAccuracy`; alpha is Core Motion's attitude in its default frame
   (`XArbitraryZVertical`: gyroscope and accelerometer, no magnetometer),
   smooth but drifting slowly from its zero. Following the compass (the
   default), the offset between them is solved afresh all the time, so the
   drift never shows; with that switch off, a known marker freezes it and
   the view turns with the gyroscope alone.
   The northern lights (`aurora.js`) are a picture of the sky worked out
   once per forecast, place and time shown: for every degree of azimuth and
   of elevation, the glow along the line of sight through the layer 90–400
   km up — oxygen's green strongest near 115 km with a sharp foot near
   100 km, its red near 230 km by the chance cubed — with the forecast's
   chance at the point beneath each step as its brightness (from a profile
   of the forecast along the ground every 20 km out to 2600 km in each
   direction), so a far oval is a bright low band (long slant paths) and a
   near one stands high. The photo-like view's shader lays it into the sky
   behind the terrain, with folds and rays fixed to the sky.
5. **3D terrain** — the march keeps the height it found at every step of
   every ray. The photo-like view (`photoview.js`) uploads them to the GPU
   as one texture — a ray per row, with each step's height and the highest
   angle reached so far along the ray — and for every pixel a fragment
   shader blends the two rays either side of its azimuth and searches for
   the first step whose terrain reaches the pixel's line of sight (a binary
   search: the highest-so-far angles only ever rise). The hit is placed
   between that step and the one before, the slope comes from the grid
   around it (along the ray, and across from rays about a step apart), and
   the colour from height, slope and a value-noise texture fixed to the
   ground. A second pass, run when the sun or the place moves, marches from
   every ray step towards the sun over the same grid for the cast shadows.
   Because the search is the march's own visibility test on the march's own
   samples, the picture's skyline is the contour line; in a browser the two
   agree to a median of 0.2 px. It has no depth buffer and never samples
   the DEM at render time: occlusion was resolved by the march.
6. **Instruments** — compass ticks and ladder rungs are projected through
   the same pinhole camera as the terrain, each on the meridian of its own
   azimuth, so they track the landscape through pitch, yaw and roll. Heading
   is extracted from the camera basis by blending the forward vector with the
   screen-up axis as the aim approaches vertical, which keeps the readout
   steady when you point at a summit overhead (plain `atan2(f.x, f.y)` spins
   on sensor noise there).
7. **True north** — the World Magnetic Model (WMM2025) evaluated directly: a
   spherical-harmonic expansion of the Earth's field to degree 12, carried
   from the 2025 epoch to today by the published secular-variation terms.
   About 3 KB of coefficients, no network. Checked against the official
   NOAA/NGA test values — all 100 points, field components exact to 0.00 nT.
   The model expires in November 2029; past that the app says so and stops
   correcting rather than applying a stale figure.
8. **The sun** — the NOAA solar position algorithm, cross-checked against an
   independent implementation (agreement within 0.02° wherever the sun is
   more than 2° up; nearer the horizon the two differ by up to half a degree
   purely in how they model refraction, which real air varies by more than
   that anyway). Rise and set times come from scanning the sun's track for
   where it crosses the horizon engine's own terrain angles, refined by
   bisection.

   **The moon** (`moon.js`, since 1.44) — Meeus's *Astronomical Algorithms*
   ch. 47: the 60 periodic terms of the ELP-2000/82 theory in longitude and
   distance and 60 in latitude, the main terms of nutation, and terrestrial
   time 69 s ahead of the clock. From the earth's centre to your place on its
   surface as vectors (ch. 40: the moon's horizontal parallax is about a
   degree), then azimuth and elevation, and refraction as for the sun. The lit
   fraction from the phase angle (ch. 48); which way the lit side faces from
   the bright limb's position angle less the parallactic angle. Against
   astronomy-engine 2.1 (MIT; Don Cross), an independent implementation, over
   4000 moments in 2024–2030 at five places from 78°N to 34°S: within 0.003°
   on the sky, 20 km in distance, 0.0001 of the lit fraction; the lit side's
   direction within 2.5°. Rise and set over the terrain as for the sun.

   **The sun and the moon in the picture** (`celestial.js`). A blob is the
   pixels at least as bright as the body's threshold (the sun 245, clipped;
   the moon 140, and 60 over the sky round where it should be), seeded in the
   window and grown as far as it goes; it counts when it is 0.25–8° wide for
   the sun with its bloom (0.2–3.5° for the moon), round (sides at most 2:1,
   filling at least 45% of its box), clear of the picture's edge, above the
   camera's skyline as the line runs either side of it (in a dark sky the line
   finder may take the blob's own edge for the skyline), and standing out from
   the ring round it. Its middle is brightness-weighted. The bearing it is
   seen at (through the same pinhole camera the terrain is drawn with) against
   the bearing it truly has is the compass's error, exactly — a turn about the
   vertical moves every pixel's bearing alike. The sun is looked for only a
   degree or more clear of the terrain, the moon 0.6°. Until Align's hold is
   sure (confirmed in the last 10 s, and not put by hand), the window is the
   whole picture's width in a band round the body's height, and each blob's
   middle must be within 2.5° of that height; once sure, 1.5° (or four times
   the hold's uncertainty) either way and 1.2° of height. Two blobs alike
   (the second at least 0.6 of the best's score, apart) are both handed back
   to be offered.

   **The glow**: the sky's brightness and warmth in a band 0.8–6° over the
   camera's skyline, column by column, fitted by a + b·exp(−½(Δ/50°)²), Δ each
   column's bearing from the sun's, over every turn of the view in 2° steps
   (then ½°); kept only with b > 0, at least 80% of the brightness explained,
   a 12% change across the picture and the best turn putting the brightest
   part inside the picture. Then the view points along the sun's line, toward
   or away, within 40°.
9. **Picking a point** — a tap is turned into a world direction through the
   same pinhole camera the terrain is drawn with, and that direction is
   looked up in the ray's visible profile to get the distance to the ground.
   The height comes back out of the viewing geometry rather than a fresh
   elevation lookup, so a marked point sits exactly on the surface that was
   drawn. Against a synthetic landscape the picked height is within a few
   metres of the real terrain half the time and within 40 m at worst.
10. **Information cards** — the cross-section samples the terrain at 161
   points along the sight line and replays the horizon engine's visibility
   rule along it; the tightest point is then re-examined at 16× the density
   so a sharp ridge's real top is found. Where the app has already judged a
   summit visible or a point hidden, the card agrees with it rather than
   contradicting the label by a hair. A "rise in the way" must be a landform
   of its own — the line has to dip away behind it — so a summit's own
   shoulder never counts. Summit light uses a second, cheap horizon computed
   from the target (one ray per degree, coarse tiles, ~30 downloads at most,
   never lower than the sea's own horizon from that height).
11. **Align, and Align by itself** (`skyfinder.js`, `app/autoalign.js`) —
   the camera picture is read at 320 columns. Only a band around the drawn
   skyline is searched: as wide as the compass and the tilt can be off, and
   no wider, so clouds higher up are never considered. Every place in it is
   scored for "sky above, land below" from several clues at once — a change
   of brightness or colour across it, how sharp it is (a ridge is sharp, a
   cloud's edge soft), which way it goes, smooth sky over textured land —
   and the foot of a snow cap (white over rock, a far stronger edge than the
   skyline itself) is recognised by the sharp step to something brighter
   just above it, and counts for little. The whole drawn skyline is then
   slid over those scores for every turn and tilt within the error, so one
   cloud or tree cannot outvote the shape of the mountains (the silhouette
   matching of Baboud et al., CVPR 2011). Near the best match the skyline is
   traced as one connected line that follows the drawn shape (dynamic
   programming, as Lie et al. 2005 traced skylines), and turn, tilt and roll
   are fitted to it robustly — Huber first, then the columns far out (trees,
   low cloud) drop out. It is only sure when most of the skyline agrees to
   a fraction of a degree, no other turn fits nearly as well, the match is
   not at the end of its search, and the drawn skyline has the shape to tell
   turns apart at all. Near ridges count for less (trees stand on them; the
   terrain grid is coarse). Align by itself keeps the turn and the tilt
   errors in two small Kalman filters: three agreeing clear pictures lock
   them, one far outside their spread is set aside, three such that agree
   start them afresh (while the view is held to its markers, only clear
   ones; once the view is put right by hand, none — it is anchored);
   locked, it looks only a few degrees either side, once a second.
   It skips pictures taken while the phone moves (judged on the camera's own
   directions, not on raw angles, which swing wildly with the phone upright),
   and measures against where the phone points at that moment — not the
   drawing, which after a jump (Reset, a correction) takes a few frames to
   catch up and once made a look right after Reset start several degrees out.
   On made-up camera pictures — clouds behind and in front of the ridge,
   cloud bases just above it, snow on blue and grey skies, haze, trees,
   sunset, dusk, storms, a phone held sideways — it finds the turn to within
   0.4° in nearly every case and is never sure of a wrong one, where the
   earlier single-column edge finder was out by more than a degree under
   snow and failed at dusk. Real pictures are the test that counts: Settings
   → Experimental → **Save a camera frame for tuning Align** writes what Align
   saw (the picture, the drawn skyline, the pose and the known markers, the
   line it found and its candidates, the match and how long it took) to one
   file — since 1.43 with the terrain's inner outlines as drawn there too, and
   what Align made of them.

   **The inner outlines** (`outlines.js`, since 1.43). The horizon's march
   records, along every ray, each crest that hides farther land behind it,
   and links neighbouring crests into ridges (`horizon.ridges`) — the same
   lines the 3D view shades by distance. After a sure fit of the skyline,
   each ridge at least 1.2 km away is laid into the picture's columns the way
   the drawn skyline is, and in every column where it lies clearly under the
   skyline seen (and on land, if the sky model says so) the picture's own
   edge within half a degree is found: the strongest step in brightness and
   colour from three rows above to three below, to a fraction of a row. Then
   one robust fit (Huber, then Tukey) of turn, tilt and roll takes the
   skyline's columns and the outlines' together, each outline with a height
   of its own (its mean misfit taken off), so it constrains the turn only by
   the shape of its misfits along it; where you stand moves with them within
   GPS's accuracy (the parallax of each column by its distance, as in the
   skyline's own fuller fit), with the zoom and your height held. An outline
   counts when eight or more of its columns, most of the edges found near it
   and at least a third of those looked at lie within 0.15° of it after the
   fit; all together need fourteen; the fit may move the skyline's by at most
   half a degree and cost it no more than 3% of its columns. Inner outlines
   as a cue for the camera's pose follow Baboud et al. (CVPR 2011) and
   Brejcha & Čadík (3DV 2018), who matched edges from rendered terrain
   against the photograph's.

   **The sky model** (Settings → Experimental; `ai/skynet.js`,
   `app/skymask.js`, made by `tools/skymodel/`). Steps in brightness and
   colour cannot tell a window bar from a ridge, so through a window the
   first step down from the sky is often the wrong thing, and the line
   jumps between them from one column to the next. The sky model answers the
   question the steps cannot: for each pixel, is this sky, land the
   elevation model knows, or something near — a bar, a lamp, a tree, a
   house? It is a small fully-convolutional network (39 000 weights, 150
   KB): an encoder down to a sixteenth of the picture with dilated
   depthwise-separable convolutions and the picture's mean mixed back in,
   and a decoder back up to half size with skips. It reads the whole camera
   picture at about 160 × 352 every 0.7 s, in a worker
   (`ai/sky-worker.js`), in plain JavaScript (about 0.1–0.3 s a picture on a
   phone); each look Align takes gets the latest answer laid onto its own
   picture — turned by the gyroscope's turn since (up to 2°, and no older
   than 2.5 s) and scaled to the zoom it reads at. The line is then where,
   going down a column, a stretch of sky gives way to land; sky that meets
   something near gives no line there (the column is read on below a bar
   across the sky, given 6 clear rows of sky under it), and land with no sky
   above it ends the column (sky glinting in the window over the ground is
   not sky). A thin band it calls near, with clear sky over it and none
   under it, is the far land instead (a coast between the sky and the sea
   looks like a bar to it; `farLandBelow`), and the edge of mountains in haze
   above its line — darker and bluer than the sky over them — is kept as a
   candidate for the match (`FAINT`). Each point is set onto the strongest change in the picture
   within 3 rows. It was trained on 9 000 scenes `tools/skymodel/scenes.py`
   draws — skies from clear to dusk with sun and clouds, ranges faded by
   haze, snow, sea and islands, houses and trees, window bars at any
   thickness and tilt, hanging lamps, curtains, cables, reflections of a
   room and its lights, smudged glass, roll, digital zoom, noise and JPEG —
   each with its labels exact, and on real photos labelled sky / not sky by
   a far bigger model, Depth Anything V2 Small (it is too big for a phone:
   99 MB, over a second a picture). Seen whole, it calls a far range on the
   horizon sky; so each photo is read whole and in squares of three sizes,
   and only what the reads agree on is kept. Trained for 3 700 steps (about
   an hour on two CPU cores; the last 1 200 with made-up window bars and lamps
   drawn over the real photos, and without the scenes whose ridge cannot be
   seen at all), its sky overlaps the teacher's by 0.966 (intersection over
   union) on three photos it never saw. On 262 held-out made-up scenes whose
   ridge can be seen, its line is on the ridge (within 3 px) in 23% of the
   columns, the old finder's in 13% — but it also lays a line on something
   else more often (51% of the columns against 30%; chiefly dark or sunlit
   clouds it takes for land), where the old finder more often finds nothing.
   On the author's own window photos it does what it was made for: with
   window bars, a lamp and reflections drawn over them, on the two photos
   it never trained on, the first version's line was on the ridge in 76% of
   the columns (the old finder's in 23%) and on something else in 10% (the
   old finder's in 46%), against where the teacher's agreed sky ends.
   Version 2 (`sky-v2.bin`) also learned from a second teacher that knows
   clouds — xiongzhu666's U²-NetP, a sky model trained on real photos (MIT;
   its EGE-UNet sibling is as fast as ours but takes a lamp or a blurred
   window bar for sky, and U²-NetP itself takes half a second a picture,
   so both only label photos here) — and from six more of the author's
   photos, with the land just under each photo's skyline said out loud:
   told only "sky" or "not sky" on real photos, and "near" where window
   bars were drawn over them, the model had slid into calling real ridges
   near, and drew no line there. On the same two window photos, version 2
   is on the ridge in 83% of the columns, on something else in 10%. Heavy
   overcast is still its weak spot: on a photo of a range under thick cloud
   it never saw, most of its line lies on cloud bands. So it stays a switch
   for now — on for a window, off where the old finder does well — and
   frames collected in the field, labelled by the terrain itself where the
   view was put right by hand, are what it learns from next. (Trained harder
   on made-up cloudy scenes — `make_scenes.py … cloudy`, `train.py --data2`
   — it lost far ridges at dusk: a thin dark range on the horizon and a
   dark cloud bank just above it look too much alike at this size. That
   model was not kept.)

   That edge search only reaches 15°, and only near where the skyline is
   drawn. In the field, beside a car, the compass was out by more than that,
   by a different amount in each direction — and haze made the far ridge,
   the one drawn, a faint edge beside strong ones from trees and snow. So
   Align now looks in two steps, like a puzzle. **First the line between sky
   and land**, found across the whole band of the picture where terrain can
   be, without the drawn skyline (`skyLine`): in each column the first clear
   step down from the sky to something that lasts (the colour below differs
   from the sky just above it) — and the next clear steps below it as
   candidates, up to five, because the first can be the top or the base of a
   cloud with the ridge further down. Each step is placed to a fraction of a
   row. Trees are told from land by how far the line strays from a straight
   line through its nine nearest columns (trees zigzag; a ridge, even a
   rugged one, runs smoothly over a few columns) and by being dark below.
   **Then the drawn world is fitted to that line** (`puzzleMatch`): the
   terrain's skyline — all 360° of it, and when it does not fit clearly, the
   nearer skylines that show when haze hides everything beyond 3, 6 or 12 km
   (`skylineWithin`) — is slid over the line for every turn within ±45°, a
   quarter of a degree a step, with the tilt that lays the most land on it
   (where the residuals pile up, then the mean of those near). Each column
   counts by whichever of its candidates lies on the skyline, fully at no
   distance, less further off, nothing beyond 0.4°: a cloud or a mast taken
   for land is simply not counted. Trees count only against a turn: where
   the skyline would stand above a tree top, the terrain would show there.
   The best turn must stand out — the best other one, with a dip of its own
   between them, under 70% of its score — and the skyline must rise and fall
   enough to tell turns apart. When it does not stand out (the other one
   over half its score), it and up to three other peaks are each given the
   precise fit below (`choosePuzzle`), and each counts by its score times
   how closely that fit lays the line on the skyline (`sharp`: each column
   of the line by a bell 0.15° wide, a pixel at the least, as a share of the
   line's land) — a skyline elsewhere can look alike to within 0.4°, not to
   a pixel. Fits that do not hold, or need more roll than a phone leaves,
   count for nothing, and peaks the fit brings to the same turn are one
   answer. The winner must stand out by the same 70%. On ten frames saved
   by a window on Herøy, the Seven Sisters with a look-alike range 43° to
   the north, the puzzle's best was right in 8 but stood out in 3; checked
   closely, the right place won in every frame where a fit held (once from
   second place), fitting to 0.11–0.18° where its twin fitted to 0.20–0.24°,
   and stood out in 7 — never a wrong one. **Last the precise fit** (`fitToLine`): a small
   puzzle of its own, a tenth of a degree a step, within a few degrees of
   that answer; in each column the candidate nearest the skyline placed
   there; turn, tilt and roll fitted robustly to those, then picked and
   fitted again more closely. It is sure when most of the land agrees to a
   fraction of a degree, the turn stands out within reach, and the fit
   needs no more roll than a phone's own sense of level leaves (2.5°), and
   never on a skyline too flat to tell turns by (under a fifth of a degree
   of rise and fall where the land is: a clean picture of a sea horizon
   fits its small wobbles at whatever turn). The edge search of before is
   gone: where the puzzle said it could not be sure, it could still be sure
   of something else. On made-up pictures of the
   terrain's own skyline, with the compass up to 40° out, it finds the turn
   to a few hundredths of a degree; on made-up camera pictures (ten kinds of
   weather, 200 cases with the compass up to 41° out) it was right in 181
   and never sure of a wrong turn, where the line's first step alone was
   right in 147 and sure of a wrong turn in 2 — 24° out, under cloud bases
   floating above the ridge. On screenshots sent from the field, with the
   drawn line put on the ridge by hand (and painted out again), the puzzle
   finds that turn to about a degree from anywhere within ±10°, and the fit
   lays the skyline on the ridge — on two of them within 0.1° of where the
   hand put it, on one 1.7° from it with the phone rolled 1.8° (which a
   drag cannot set right, and the fit does) — and where cloud lies along
   the ridge it refuses rather than guess. Screenshots carry the drawn line
   itself, though; saved camera frames are the better test. A wide look
   takes 25–40 ms on the test machine (in a phone-sized headless browser).

   **Near and far, zoom and standing place.** A few metres of error in
   where you stand (GPS), how high your eyes are or the terrain grid turn a
   hill by metres ÷ distance — 5 m is a degree at 300 m and a thirtieth of
   one at 10 km. So the puzzle and the precise fit weigh each column by how
   far the skyline under it is (`distWeight`: 0.08 at 300 m, half at 1 km,
   0.8 at 2 km, all of it beyond): with a near hill drawn 1.5° out across
   60% of a made-up view, the far ridge beside it sets the turn to 0.04°,
   where counting both alike was 1.5° off (once even sure of it). Then the
   precise fit, in the app, fits more than turn, tilt and roll
   (`fitPoseFull`): the zoom (the camera's own field of view against the one
   drawn with) and where you stand (east, north, up), each held near what is
   known of it — the GPS fix's accuracy, the eyes' usual height, a field of
   view within a few per cent. In two steps, so the hills close by lend no
   zoom or turn to what is their parallax: turn, tilt, roll and zoom from
   the ridges beyond 1.5–3 km; then where you stand, near hills and all,
   the zoom held. On a made-up view seen 5% narrower, from 6 m east, 4 m
   south and 3 m higher, turned 1.2° and tilted 0.5°, it finds the turn to
   0.004°, the zoom to 0.5% and where you stand to a metre or so, and what
   is left over is half of what turning, tilting and rolling alone leave
   (which also got the turn 0.3° wrong). Where only far ridges show, where
   you stand stays as GPS says; where only near hills show, no zoom is
   measured. The fuller fit takes some 5 ms. A clean picture can still give
   a small error estimate for a zoom it cannot really tell: along a smooth
   wall at one height, drawn wider is drawn lower and less steep, which a
   tilt and a turn put right nearly as well. So the fit also says how much
   of what it learns about the zoom it learns about those too (the variance
   inflation factor, `zoomVif`: 4 on a varied skyline, thousands along such
   a wall), and only views where it is under 100 count towards the scale.

   **All the way round, and over the scale.** When three wide looks see the
   skyline but fit it nowhere within ±45°, the puzzle is run over the whole
   circle at five scales of the drawn world (×0.85 to ×1.17), one a look.
   `pickScaled` takes the best only if it beats every other direction at
   every scale clearly — the rival is the best score anywhere else, another
   turn at its own scale or another scale's best at a different turn (a
   scale off moves the best turn a little too, so within half the picture's
   width times the scales' log-ratio it is the same answer) — and fits at
   least two thirds of the land; the scale is refined between the steps from
   the scores either side. The usual look then checks it there (and if the
   picture cannot tell that scale from a turn and a tilt, at the lines'
   scale as it is). On a made-up fjord with the compass anywhere round the
   circle and the field of view up to 14% out, in six kinds of weather, it
   was right in 39 of 60 views, never sure of a wrong one at the bar used,
   and refused the rest — mostly views along the fjord, which look alike
   both ways, and walls so near that no sky shows. A 360° puzzle takes some
   20 ms a scale on the test machine. When the best and the rival elsewhere
   fit about as well at a glance, the usual look is run at each (its puzzle
   round it, its peaks looked at closely), and the one whose answer scores
   clearly more — score times sharpness — is taken.

   **A model can plug in.** `alignHooks.skyModel` takes the picture and
   gives the chance of sky for every pixel; the line is then read from that
   map instead of from the steps (a cloud is sky to such a model, so the
   first step is the ridge). The rest — the puzzle, the fit, the markers —
   stays as it is. A small network trained for this (on pictures with known
   position and direction, whose skyline can be drawn from the terrain and
   so labels itself) would run in a few milliseconds a picture.
12. **Live traffic** — the relay answers `/aircraft` and `/vessels` for a
   point and a radius. Aircraft come from the ADSBExchange-v2-style `point`
   queries of the community feeds, tried in turn and trimmed to the 20
   fields the app uses; ships from BarentsWatch's latest-position list,
   signed in with OAuth client credentials, cached for 20 s, cut to the
   circle and sorted by distance. The app converts feet, knots and ft/min to
   SI and corrects for a phone whose clock is off using the relay's own
   timestamp, then carries each target forward along a great circle. Every
   frame it is projected through the same pinhole camera as the terrain, and
   judged hidden when its line of sight passes below the skyline in its
   direction *and* the ray-march's visible ground along that line ends
   nearer than the target. Ships are judged from 6 m above the water, so a
   hull on the sea horizon behaves like one. **Trails** are the reported
   positions kept per target (deduplicated, aged out, capped at 40 points
   for an aircraft and 60 for a ship, one per report). In front of them goes
   the stretch from before the view opened: the relay's track for that
   target (BarentsWatch's historic AIS, OpenSky's live track) read off at
   the same spacing, interpolated between its reports, so the trail looks
   as if the view had been open all along. Each point is placed by the same
   rule as its target, once per viewpoint — a point on the runway on the
   terrain — and drawn as gradient-faded runs.
13. **The big map** — Web Mercator over the same Terrarium tiles, fetched
   at the whole zoom nearest the view and scaled for the fraction, with
   coarser tiles stretched in while finer ones load. Each tile is decoded
   and hillshaded once (one-sided differences at its edges, so tiles meet
   without seams; relief exaggerated more the further out you zoom) and
   kept in a small cache. Pinch and scroll zoom about the point under the
   fingers; the map's zoom is separate state that never reaches the view.
   That canvas map is now the fallback: where WebGL works, MapLibre draws
   OpenFreeMap's vector style with the same elevation tiles slid in as a
   hillshade layer under roads and labels, and the viewpoint, viewshed,
   traffic and marker are drawn on a canvas laid over it with
   `map.project`. A topo base that loads no tile at all (no network, or no
   CORS from the server) hands back to the open map. Hiking trails are two
   line layers slid into that style under its labels, reading its own
   vector tiles' `transportation` layer.
   **Trails and roads in the view** (`js/ways.js`) come from the same
   tiles: zoom 14 within 3 km (every path and track), zoom 13 out to 8 km
   (named, graded and route-marked paths, and roads) — read by a small
   vector-tile decoder (`js/mvt.js`), cut into the two rings with the
   crossing step kept on both sides so they never gap. Each way is
   resampled every 8–40 m (closer near by), set 2 m above the terrain
   model, and tested against the horizon march's own samples: for each ray
   the highest angle seen so far at each step, so a point is in sight when
   it rises above everything nearer on the rays either side of it. The
   stretches in sight are drawn in three distance bands.
14. **Track without GPS** (`js/nogps/`) — a Kalman filter over position and
   drift, carried on by the entered speed and course. A fix reads the
   terrain once along rays from the estimate, then for a few hundred
   candidate places takes the upper edge of those points as seen from each
   (treating them as a surface: each point spread over the strip to the next
   ray, successive points joined), and compares that with the skyline found
   in the camera picture — solving the compass error, pitch and roll freely
   for each place, so only the skyline's shape decides. Coarse-to-fine
   search over the filter's 3σ area; the fix's uncertainty comes from how
   fast the fit worsens around the best place; second-best places elsewhere
   and improbable jumps are refused.

### Asking the name servers

Without packs, the names come from public Overpass servers, which
volunteers run for everyone. The app asks two whose published rules welcome
apps:

- **ovp.dresel.systems** — free, no key, up to four questions at a time per
  address; it asks apps to identify themselves, which a browser does by
  sending the page's address (the Referer). It keeps one database per
  continent, rebuilt nightly, so the app asks its European one only for an
  area that lies inside Europe; near Russia or North Africa it goes to the
  next server.
- **overpass.private.coffee** — free for any project, with no rate limit;
  the whole world.

**overpass-api.de, the main instance, is not asked any more.** Its usage
policy keeps it for the OpenStreetMap community — one-off manual queries and
regular checking scripts — and discourages its use in apps. Since August
2026 its operators have banned many platforms for quick deployment of
AI-generated apps, such as netlify.app and lovable.app, to make their
authors aware of the load they cause; and it often answers "at capacity".
Their advice for anyone who needs a lot from it is to download an extract
and work with that, which is what the packs are. SkylineAR does not try to
slip past the block (by hiding where it is hosted, or relaying through a
server): that breaks the rules these servers set, and gets an app banned
faster.

Every server meters each IP address and each *app* — an app's use is the
sum of all its users' — and asks for quiet after a "busy" answer. SkylineAR
asks only through `js/overpass.js`, which keeps to that:

- **One question per area**, for summits and places together.
- **One at a time**, and at least 8 s between two questions.
- **Only servers that hold the area** are asked (the regional one only for
  its region).
- **After "busy" (429)**, that server is left alone until its own status
  page says a slot is free — never less than 30 s, doubling with each
  refusal in a row up to 15 min. A server that does not answer, or answers
  with an error or "at capacity" (502), rests 45 s, doubling likewise; one
  that refuses the app outright (403/406) rests six hours. While one server
  rests, the other is asked.
- **No giving up early.** The question declares a 25 s run time (and half
  the default memory, so a busy server admits it sooner); the app waits
  45 s for the answer — the run time, plus the 15 s a server may hold a
  question waiting for a free slot. Giving up sooner would leave the
  question running on the server and the slot taken against the next one.
- **The waits survive a reload**, and two tabs share them: reloading after
  "Names didn't load" does not knock again at once.
- **Six requests on its own** at most (about three to each server), at the
  times the servers allow; after that only a move to a new area, or ⟳,
  asks again.
- **At most 50 questions a day** from one device. Saved answers come first
  and cost nothing: 32 areas, fresh for two months.

Settings → Names shows where the names came from, whether the servers asked
for a pause and when the app will ask again, and how many of the day's 50
questions it has used. The servers are listed in `js/config.js`
(`OVERPASS_ENDPOINTS`).

### Your own summit and place packs

Politeness keeps the app out of trouble, but it cannot make a busy server
answer. The lasting fix is not to need one: two packs of static files, cut
into 1° tiles, rebuilt once a month by a GitHub workflow from the
downloadable extracts — the way Overpass's operators ask apps to work — and
published with GitHub Pages.

- **The summit pack**: every named summit, small top and volcano in
  OpenStreetMap — roughly 20–40 MB for the world.
- **The place pack**: towns, villages, islands, fjords, bays, sounds and
  headlands from [GeoNames](https://www.geonames.org/) — roughly
  100–150 MB for the world, in two layers: what is named far off (cities,
  towns, islands, fjords) and what only close by (villages, hamlets,
  islets, sounds, bays, headlands), which is read for a 40 km circle only.

Set `PEAK_PACK_URL` in `js/config.js` to the summit pack's address (the
place pack is found beside it; `PLACE_PACK_URL` is only for another
address). Without an address the app looks for them beside itself
(`peaks/v1/` and `places/v1/` under its own address); a site without them
answers "not found", and the app says nothing and asks the servers. `'off'`
turns them off. With packs:

- **Both come from your packs**, and Overpass is not asked at all. An area's tiles are usually 0.5–1.5 MB,
  gzip-compressed, once; the app keeps each area's names for two months.
- **If one pack cannot be read**, Overpass is asked for what that pack
  would have given, and Settings → Names says why. The other pack's names
  are on screen meanwhile.
- **GeoNames is credited** in the credits line and on every place card from
  the pack, which links to the place's GeoNames page, as its licence
  (CC BY 4.0) asks.

GeoNames has no "city", "town" or "village", so the place pack sorts its
populated places by seat and size, close to OpenStreetMap's sense of the
words: a capital or 100 000 people is a city; a region's or a
municipality's seat, or 10 000 people, a town; 200 people a village;
anything smaller, or of unknown size, a hamlet, named only within 8 km. The
names on the water are GeoNames' points, so a fjord is lettered where
GeoNames puts it rather than in the middle of its outline.

The folder `summit-pack/` is a ready repository for them: copy it, turn on
Pages, run its workflow for Norway, then for the world, and set
`PEAK_PACK_URL`. Its [README](summit-pack/README.md) has the steps. The
builds download large files (the whole OpenStreetMap planet for the world),
so they take a while, depending on how fast the download sites answer.

The app's tests read packs written by the same builders.

Why not a second live service instead? Each candidate, as of December
2026, has a catch. The Wikidata Query Service is moving to a new backend
right now, with new addresses and query changes. The vector tiles the big
map already uses (OpenFreeMap) hold only summits with a height, at most
five per grid cell below the most detailed zoom, inside megabytes of other
map data per area. Kartverket's place-name register covers only Norway, so
it is the first source there (below) rather than replacing the
servers everywhere. GeoNames' web service needs a
registered account and meters each app as a whole — its downloadable
gazetteer, which the place pack is built from, does not. Packs of your own
avoid all of that.

### Names in Norway: Kartverket first

In Norway the names come first from **Kartverket's place-name register**
(Sentralt stedsnavnregister, SSR): the official spelling of every name, with
Sami and Kven names beside the Norwegian ones. Two open services of
Kartverket's, with no key, called straight from the page
(`js/kartverket.js`):

- the municipality service gives the bounding box of every municipality in
  one call — kept for 90 days;
- the place-name search gives the names of up to 10 municipalities and up
  to 10 kinds of name per call, 500 to a page.

So an area is a handful of calls, one after another: the municipalities
whose box reaches the circle, ten at a time, asked for

- the mountain kinds — *fjell* and *topp* as summits; *høyde*, *berg*, *ås*,
  *hei* and *haug* as small tops. Ridges, shoulders and cliffs (*egg*,
  *rygg*, *fjellkant*, *hammar*) are left out;
- towns, islands in the sea and fjords, as far as you look;
- villages and rural communities, sounds, bays and lakes, to 40 km;
- hamlets, islets, headlands and islands in lakes, to 25 km — so a coast's
  thousands of skerries are asked for only close by.

The summits go up as soon as they are in, the places after. The register
gives a point, not a height: each summit's name is moved uphill on the
terrain model to the top it names (400 m at most), and its height read
there; a lake lies at its own height, not the sea's.

**Its names end at the border.** `js/norway.js` holds Norway's land border
(Natural Earth's, public domain, simplified to within 500 m). When the
circle around a view reaches over it — near Sweden, Finland or Russia — the
names beyond it come from OpenStreetMap (your packs first, then the name
servers), and only those: what OpenStreetMap has on Norway's side is left
to Kartverket, but for a 1.5 km margin by the border, where the line is
only good to a kilometre or so. A view all inside Norway asks the name
servers nothing.

Each source's answer is saved on its own, so a part that could not be had —
the names beyond the border, say — is asked for again (at the times the
servers allow, or on ⟳) without asking Kartverket again. When Kartverket
cannot be reached and nothing of its is saved for the area, the names come
from OpenStreetMap, and Settings → Names says why.

**Settings → Names in Norway from → OpenStreetMap** turns it round:
OpenStreetMap's names first, everywhere, and Kartverket's standing in for
Norway's summits, towns and water when the name servers cannot answer (busy,
refusing, resting, or the day's questions used up). Such a stand-in never
counts as fresh: the next visit asks the name servers again.

## Development

No build step — edit and reload. The pure math (geodesy, ray-marcher,
orientation matrices, the auto-align solver) has a test suite:

```bash
npm test        # ~1930 checks: maths, the iPhone's compass, summit and place names, false peaks, Kartverket's names and Norway's border, trails and roads, the polite name-server client, the summit and place packs, the photo-like view, the compass and the day strip, tracking without GPS, cards, status lines, traffic + trails + relay, big map + search, sun, the northern lights, magnetic model, render and map smoke, the sky model, the kept correction, the clean test, integration
npm run test:pack   # the pack builders (needs Python with pyosmium: pip install osmium)
npm run test:browser   # the app itself in a headless browser, 191 checks (once: npm install, then npx playwright install chromium)
```

### Making the sky model

`tools/skymodel/` makes `models/sky-v2.bin` from scratch on an ordinary
computer (no GPU; about an hour and a half on two cores):

```bash
pip install jax optax opencv-python onnxruntime ncnn
cd tools/skymodel
python3 make_scenes.py /tmp/sky 9000 && python3 visibility.py /tmp/sky     # synthetic scenes with exact labels
# your own photos, labelled sky / not sky by two teachers, kept where they agree
curl -LO https://github.com/fabio-sim/Depth-Anything-ONNX/releases/download/v2.0.0/depth_anything_v2_vits.onnx
python3 teach.py depth_anything_v2_vits.onnx /tmp/sky/da photos/*.jpg
git clone --depth 1 https://github.com/xiongzhu666/Sky-Segmentation-and-Post-processing /tmp/u2
python3 teach2.py /tmp/u2 /tmp/sky/da /tmp/sky/labels photos/*.jpg
# 1: scenes and photos; 2: window bars and lamps drawn over the photos; 3: both teachers, and the land
# under each photo's skyline said out loud (without it the model drifts into calling real ridges near)
python3 train.py --data /tmp/sky --real photos --labels /tmp/sky/da --out /tmp/sky/r1 --steps 2500
python3 train.py --data /tmp/sky --real photos --labels /tmp/sky/da --out /tmp/sky/r2 --init /tmp/sky/r1/ckpt.npz \
  --steps 1200 --lr 1.5e-3 --warmup 50 --overlay 0.5 --minvis 20 --n_syn 5 --n_real 3
python3 train.py --data /tmp/sky --real photos --labels /tmp/sky/labels --out /tmp/sky/r3 --init /tmp/sky/r2/ckpt.npz \
  --steps 1200 --every 400 --lr 1e-3 --warmup 50 --overlay 0.4 --minvis 20 --n_syn 5 --n_real 3 --land_rows 6
cp /tmp/sky/r3/sky.bin ../../models/sky-v2.bin     # (shipped: the checkpoint written at step 400 of the last)
python3 ref.py ../../models/sky-v2.bin ../../test/fixtures/sky-v2-ref.json   # so the JavaScript is checked against it
```

Frames collected in the app (Settings → Experimental) unzip to pictures
that go in with the photos.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Camera API unavailable" | You're on plain HTTP. Host on HTTPS (see above). |
| Contour rotated vs reality | Normal compass error — tap ⌖, or drag sideways to align. |
| On an iPhone, the view turned round (west became east) as the camera crossed the horizon | Fixed in 1.28.1: the compass correction took the phone's top edge for the camera. Update the app (reload it once). |
| Compass ribbon is dashed | You're aiming too far up/down for the horizon to be in frame; it has pinned to the edge of the view. Azimuth is still correct. |
| ⌖ says "no confident match" | Point at a well-lit, jagged ridge (not clouds, fog, or a flat horizon); or align by hand. Scaled by hand? Tap Auto scale so the skyline can set the scale. |
| Contour wrong shape entirely | GPS fix was bad; tap ⟳ after getting a better fix, or enter coordinates manually. |
| "N elevation tiles didn't load" | Connection dropped mid-load — parts render as sea level. Tap ⟳ to retry the failed tiles. |
| Stuck on the loading screen | Tap **Cancel**. Every request has a timeout, so it should never hang, but Cancel always gets you out. |
| Screen dims while I'm using it | Wake lock isn't supported in that browser — add the app to your home screen, or raise the screen timeout. |
| Mountains wider/narrower than the drawing | Leave Auto scale on and hold the phone still at a varied ridge: the lines are scaled to it after a few views. By hand: the ruler beside Auto scale (a pinch scales while its slider is open). |
| It drifts off after I put it right by hand | Since 1.36 a drag (or a ⌖ match) anchors the view: only clear fits within a degree of it move it, so wrong fits through a window or against cloud can no longer pull it away. If it still creeps, that is the phone's gyroscope drifting (slowly) where the camera sees nothing clear: drag it back, or tap ⌖. Settings → Experimental → Show what Align sees shows what it is reading. |
| The crosshair is gone | It is in the middle of the drawing area, which on an iPhone reaches under Safari's toolbars — so a little below the middle of what you see. Before 1.36 the zoom pill could sit on it; the pill is now just above the timeline. |
| A pinch zooms instead of scaling the lines | That is the camera app's way now: pinch zooms 1×–4× and the lines follow. To scale the lines, open the ruler beside Auto scale first. |
| "Looked all the way round: two directions fit about as well" | Along a fjord the skyline looks much alike both ways. Turn towards something that stands out (a peak, a notch) and tap ⌖ again, or drag close by hand. |
| Two green lines on the camera view | One is Settings → Experimental → Show what Align sees (thin and bright: the line Align reads, amber dashes where it takes it for trees); the other, edged in dark, is Track without GPS's own camera contour. With GPS working, Track without GPS has nothing to do with Align: switch it off (Start a clean test does). |
| After I put the lines right, Align seems to stop | Through a window under heavy overcast the sky model can take the cloud layer for land and find only part of the skyline; Align then holds the view where you put it, on the gyroscope (it does not drift off), and since 1.40 keeps it on the skyline with the partial fits it does get, within a degree or so. A clearer view, or a better model for overcast (collect frames there and send them), lets it do more. |
| I am not sure which version I am testing | Settings → Testing shows it; Start a clean test loads the newest one with the test settings. |
| The far mountains get no line; the readout says "something near" | Fixed in 1.42: a window's frame with light on its edge stopped the readout, a distant coast between sky and sea looked like a window bar to the sky model, and mountains in haze looked like sky. Save a few frames if it still happens. |
| The green line stays put on the screen when I turn the phone | Before 1.41 the line Show what Align sees draws (and the sky model's tint) stayed where it was on the screen; now each stays on the land it was seen on. The line that always followed the camera was Track without GPS's own contour, which Start a clean test switches off. |
| What does the camera see? Is it the mountain or the trees? | With Show what Align sees and the sky model on, the line of text under the compass says how much of the view it takes for mountains and how sure it is, and on the view: green on mountains, amber dashes on low land and forest tops, pink dots over any terrain (a cloud's edge). "Align: waiting for mountains" means it sees none, so it does not try to match. |
| By a window I had to drag the lines though Align saw the skyline | Before 1.39 a range that looks like another one within 45° made Align give up ("two places fit about as well"); now it looks at both closely and takes the one that fits. Through a window, keep the Sky model on (Settings → Experimental): the old line takes a cloud's edge for the ridge. If it still will not lock, collect frames (Settings → Experimental → Collect frames) and send them. |
| No peak names | Settings → Names says where names came from, or why they did not. If the name servers are busy the app asks again by itself, at the times they allow (at least 30 s later, then longer), about three times each; after that, ⟳. Names from an earlier visit to the area show at once, even offline. [Your own packs](#your-own-summit-and-place-packs) take the names off the name servers altogether. |
| "The summit pack at … could not be read" | The address in `PEAK_PACK_URL` has no pack yet (run the workflow in the pack's repository, and check Pages is on), or the site is down. Meanwhile the app asks the name servers for the summits too. |
| "Peak names didn't load" on a site hosted on netlify.app (or lovable.app and the like) | overpass-api.de bans apps on those platforms; SkylineAR no longer asks it (1.19), so update the app. |
| Names come from ovp.dresel.systems at home but overpass.private.coffee abroad | Expected: the first holds Europe only, and is asked only for areas inside it. |
| "The place pack at … could not be read" | The packs' repository has no `places/v1/` yet (run the workflow again: builds before 1.18 made summits only), or `PLACE_PACK_URL` points somewhere else. Meanwhile the app asks the name servers for the places too. |
| "Town and island names didn't load" | The summits came from your pack, but there is no place pack, and the name servers are busy. They are asked again at the time shown. |
| "Trails and roads could not be loaded" | The open map's tiles did not arrive (offline, or OpenFreeMap is down for a moment). A move of more than about a kilometre, or switching them off and on, asks again. |
| "Names beyond the border didn't load" | In Norway near the border: Kartverket's names are up, but the name servers, which give the names in Sweden, Finland or Russia, are busy. They are asked again at the time shown, or on ⟳. |
| "Kartverket's place-name register could not be asked" | Kartverket's services did not answer (offline, or down for a moment). Its saved names for the area stay up if there are any; otherwise OpenStreetMap's names stand in. The next visit asks Kartverket again. |
| "Peak names didn't load" | The places came from your place pack, but the summit pack could not be read and the name servers are busy. |
| "Names didn't load — the name servers are busy" | The public Overpass servers are at capacity, and on a mobile network many people share one address, so their limit can be reached by others' apps too. The contour works meanwhile; the app waits as the servers ask and tries again. See [Asking the name servers](#asking-the-name-servers). |
| "Today's questions to the name servers are used up" | This device has asked 50 times today (each new area is one question). Places you have seen keep their names; new places get theirs after midnight UTC. |
| Names are there but off the screen | In camera view on a laptop (no motion sensors) the view now opens level on the skyline; drag to look around. |
| Side notes cover the view | Each kind has its own button in the right-hand column — names, and aircraft and ships — and both start off. They never cover a summit's name, the crosshair, or the tag beside it. |
| Nothing pops up when I look at a summit | The tag beside the crosshair starts off (1.29): tap the screen for the full card, or switch the tag on with its button (a ring with a label) or in Settings → On screen. |
| The side notes for aircraft and ships went away | From 1.29 they start off, and they were switched off once for everyone; the side notes button for aircraft and ships turns them on again. |
| Track without GPS: "No skyline in the picture" | Point the camera at the mountains, clear of cloud; the ridge needs to stand against the sky across at least a third of the picture. |
| Track without GPS: "Two places fit about equally well" | The skyline in that direction looks alike from several places. Face another way (a gap between ridges, a distinctive peak) and fix again. |
| Track without GPS: the speed jumps about | The speed comes from the fixes; it settles after a minute or two of them. Keep the camera on the skyline, and hold the phone steadily — a waving hand is motion too. |
| Track without GPS: the green line sits under a summit | A cloud or a white sky behind the top: the detector needs a clear sky above the ridge. Fixes ignore a stretch like that, but too much of it and there is no fix. |
| Names from where I was a moment ago | They are re-tested from the new spot at once; names for a new area follow when the name servers answer — a few seconds after you stop moving (Settings → Names says if they did not). |
| Works at home, blank in the mountains | No signal and the area wasn't cached yet — open the area once while online (virtual mode counts). |
| Blocky far ridges | Expected: far terrain uses ~70 m/pixel data. |
| Stair-stepping on a slope edge in the 3D view | The view is computed on a 0.3° grid of rays; the step is that grid. The contour line itself is smoothed. |
| Sunset time differs from an almanac | That's the point — the almanac assumes a flat horizon, this uses the ridge in front of you. Compare against the flat figure by flying up. |
| "never clears the ridges" | In winter at these latitudes the sun may genuinely never clear the valley walls. Fly up a few hundred metres and watch it reappear. |
| A point I saved has disappeared | You have moved, and the ground it marks is now behind something. Settings → "Include points hidden behind terrain". |
| "No room left in this browser's storage" | Export your points, then delete a few. Long notes and many points add up. |
| My points vanished after clearing site data | They live in the browser only. Export regularly — that file is the backup. |
| The names drift off their summits in the camera view | Check that Settings → Camera and compass → Align by itself is on, and hold the phone still for a moment pointed at a clear stretch of skyline: the dot on ⌖ lights when it has it. In thick cloud or the dark it cannot see the skyline — drag by hand. If it keeps getting a view wrong, Settings → Experimental → Save a camera frame for tuning Align, and send the file. |
| The view turned a little by itself | That is Align by itself correcting the compass from the skyline the camera sees. Switch it off in Settings → Camera and compass if you prefer to align by hand. |
| The lines' scale changed by itself ("Lines scaled to the skyline") | Auto scale is on: Align by itself measured how wide the camera really sees from the skyline over several views. Scale by hand (the ruler beside Auto scale) to keep your own — that turns Auto scale off until you tap it again. |
| "The hills close by fit best seen from 6 m east of the GPS fix" | GPS (or the terrain under you) was off by a few metres, which turns a hill a few hundred metres away by a degree or more; the view is now drawn from where the hills say you are. Reset (Settings → Alignment, or a double-tap) goes back to the GPS fix; walking 50 m on starts afresh. |
| "compass waits" under the compass | The phone is tilted more than 15° up or down. Far north the compass is out there (the earth's field dips steeply), so the gyroscope carries the view from the last moment the phone was about level; hold it level a moment and the compass leads again. While the moon or the sun is in the picture and Align follows it, it says "moon leads" instead. |
| The view no longer follows the compass ("3 marks" under the compass) | Only with Settings → Camera and compass → Follow the phone's compass off: it is held to known markers — after Align was sure, or you dragged the view into place, turning follows the gyroscope, because the compass beside a car or a crash barrier is out by a different amount in every direction. Double-tap the view (or Reset) to let the compass lead again — after moving far, say. Switch Follow the phone's compass on (the default since 1.46) for the compass to lead all the time. |
| The view and the iPhone's Compass app disagree | They read the same compass. Hold both the same way, about level, to compare (tilted more than 15° up or down, the app lets the gyroscope carry the view: the compass is out there). The app shows true north: in the Compass app turn on Settings → Apps → Compass → Use True North, or the two differ by the declination (the app shows it in Settings → Camera and compass beside True north). Align by itself may turn the view up to the compass's own uncertainty (at least 10°) to fit the lines to the mountains — that turn is on top of the compass. A correction you dragged in stays until Reset (or a double-tap). If the compass itself is off (indoors near steel, "compass ±25°" under the heading), wave the phone in a figure-8 to recalibrate it. |
| The green line zigzags up and down through a window | The usual line finder takes the first clear step down from the sky in each column, and through glass that is often a window bar, a lamp or a reflection. Switch on Settings → Experimental → Sky model (AI): it tells sky, land and things in front apart, and draws no line behind them. |
| Align by itself cannot find the skyline (the dot keeps breathing) | Settings → Experimental → Show what Align sees: green is the line it found between sky and land, amber where it took it for trees. If the green line is on the ridge but the names are still off, save a camera frame and send it; if it is on clouds or trees, point at a clearer stretch of ridge. |
| I deleted all my points by mistake | Tap **Undo** on the toast straight away. After it has gone, only an exported file brings them back. |
| The compass at the top looks different | A tap on it tries the next of its four styles; Settings → On screen → Compass at the top picks one. |
| The timeline at the bottom looks different | The round button at its right tries the next of its four looks; Settings → On screen → Timeline at the bottom picks one (Sky is the one it started with). |
| The 3D view is only lines on dark | This device's GPU cannot draw the photo-like view (WebGL2); since 1.30 there is no other 3D look. The camera view works as before. |
| Aircraft or ships are missing in the view but on the map | Settings → Live traffic → Hide those out of sight is on: those behind the terrain are left out of the view. |
| Map corners look flat/grey | Terrain is downloaded in a circle around you, so the square corners of the map may have no data. |
| iOS: nothing moves | The motion permission prompt was dismissed. Settings → Safari → Motion & Orientation Access, or reload and tap Allow. |
| A card says "Working out the light there…" for a while | It is fetching a few coarse tiles around the target to compute its own horizon. Offline, it says so instead. |
| Share copies text instead of opening a share sheet | That browser has no share sheet (most desktops); paste the copied text anywhere. |
| Live traffic: "Could not reach the relay" | Check the address — copy it from the Worker's page; it starts with `https://` and ends in `.workers.dev`. A typo and a Worker that was never deployed look the same from the app. |
| Live traffic: "…only serves the sites named in its ALLOW_ORIGIN setting" | `ALLOW_ORIGIN` must match the address you open the app from: scheme and host only, e.g. `https://kari.github.io`. |
| Live traffic: "Ships need a BarentsWatch client on your relay" | Add `BW_CLIENT_ID` and `BW_CLIENT_SECRET` to the Worker and deploy — see [Live aircraft and ships](#live-aircraft-and-ships). |
| Live traffic: "BarentsWatch refused the client id or secret" | The client must be an **AIS** client, not an API client, and the id is the whole `email:name` string. |
| "Ships: the relay works for aircraft but failed on the ship list" | It most likely ran out of CPU time reading the ship list — see "Free-plan limits" under [Live aircraft and ships](#live-aircraft-and-ships). If so, the Worker's logs in the Cloudflare dashboard show requests ending in a CPU-limit error. |
| Live traffic: "Paste the new relay code into it for trails that start where each one was before you opened the view" | The Worker runs an older `relay/worker.js`. Open it → **Edit code**, paste in the new file, **Deploy**, then tap **Test**. Everything else works meanwhile. |
| No northern lights in the 3D view | Settings → On screen → Northern lights says why: too light (they show once the sun is a few degrees down), too far from the forecast's time on the timeline (tap **now**), nothing within reach in NOAA's forecast ("at most 3 % within reach"), or NOAA could not be reached (it tries again within minutes). They are never drawn over the camera. With a relay set, paste in the newest `relay/worker.js` to get the forecast as a small crop; an older relay just means the app asks NOAA itself. |
| Aircraft trails start when the view opens, ships' don't | Aircraft tracks need an OpenSky client on the relay (`OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET`); without one, **Test** says so. With one, OpenSky may have no track for a low flyer, or the day's credits may be spent. |
| "Whole path": "The relay's code is older than the app" | The Worker runs a relay from before 1.28. Paste the new `relay/worker.js` into it (**Edit code** → **Deploy**). |
| An island I can see is not named | Only the main islands (2 km² of land in reach and more) are named unless **Every island and islet** is on. Far out, an island separated from the mainland by a very narrow sound can run together with it, and the mainland is never named. |
| The ship button opened a map, not the ship | Builds before 1.27 linked ships to MarineTraffic, which no longer opens a ship from its MMSI. Update the app: **MyShipTracking** opens the ship's own page. |
| An aircraft I can hear isn't drawn | No receiver hears it, or it doesn't broadcast ADS-B; it won't be on globe.airplanes.live either. Low flyers in valleys are often missed. |
| The big map shows terrain only, and says so | It could not fetch the map style: no connection, or OpenFreeMap is down. The shading still works from cached elevation tiles. |
| "Kartverket's topo map would not load here" | Kartverket's tiles did not reach this browser (offline, or their server refused this site). The open map is back; try topo again later. |
| Place search says it "did not answer" | Photon is busy or down; press **Enter** to ask Nominatim instead, or type coordinates. |
| A plane is drawn a little off the real one | Its position is seconds old and carried forward, and its height may be pressure altitude. A degree or two is normal; if the ridges are off too, re-align. |

## Data credits & licenses

- Elevation: **Terrain Tiles on AWS** — Mapzen/Linux Foundation, containing
  data from NASA SRTM, USGS NED/3DEP, GMTED2010, ETOPO1 and others.
  Attribution appreciated: "Terrain Tiles by Mapzen / AWS Open Data".
- Peaks, towns and place names: **© OpenStreetMap contributors**, ODbL —
  via the Overpass API (please be gentle; it's a community service).
- Names in Norway — summits, towns, islands, fjords, lakes: **Kartverket's
  place-name register** (Sentralt stedsnavnregister), © **Kartverket**,
  CC BY 4.0 — named on every card that shows one.
- Norway's land border: **Natural Earth** (public domain), simplified.
- Magnetic declination: **World Magnetic Model 2025**, NOAA NCEI / NGA /
  British Geological Survey. A work of the US Government, in the public
  domain; the coefficients are used unmodified.
- The northern lights: **NOAA Space Weather Prediction Center**, the OVATION
  aurora forecast (services.swpc.noaa.gov) — a work of the US Government,
  free to use. The app turns it into a picture of the sky (and the relay
  crops it); what is drawn is not NOAA's own product, and NOAA does not
  endorse this app.
- Aircraft (optional, through your relay): **airplanes.live**, **adsb.fi**
  and **adsb.lol** — community networks of volunteer ADS-B receivers. Their
  APIs are free for personal, non-commercial use; every card names the
  network its data came from and links to that network's live map. If you
  use this a lot, think about feeding one with a receiver of your own.
- Ships (optional, through your relay): open AIS data from the **Norwegian
  Coastal Administration (Kystverket)**, via **BarentsWatch**, under the
  Norwegian Licence for Open Government Data (NLOD).
- The big map, and the trails and roads in the view: **OpenFreeMap**
  (openfreemap.org) vector tiles and Liberty style, © **OpenMapTiles**, data
  © **OpenStreetMap** contributors (ODbL) — provided as is, free and without
  keys; drawn by **MapLibre GL JS** (BSD
  3-Clause, in `vendor/maplibre`). Norway topo: © **Kartverket**, CC BY 4.0.
  Place search: **Photon** by komoot (photon.komoot.io), falling back to
  **Nominatim** (nominatim.openstreetmap.org), both OpenStreetMap data —
  used lightly: search waits until you pause typing, and Nominatim is only
  asked when you press Enter.
- Fonts: **Archivo** © The Archivo Project Authors and **Martian Mono** ©
  The Martian Mono Project Authors, both under the SIL Open Font License 1.1
  (full licences in `fonts/`).
- The sky model (`models/sky-v2.bin`): our own weights, MIT like the code —
  trained (`tools/skymodel/`) on made-up scenes the tools draw themselves
  and on the author's own photos, labelled sky / not sky by two teachers:
  **Depth Anything V2 Small** (© its authors, Apache-2.0; only the Small
  model is), in the ONNX export of **fabio-sim/Depth-Anything-ONNX**
  (Apache-2.0), and the small sky model **xiongzhu666** trained with
  U²-Net (**Sky-Segmentation-and-Post-processing**, MIT; its author does
  not say what it was trained on). The teachers are used only for
  labelling; neither is part of the app.
- App code: MIT — do what you like, a link back is appreciated.
