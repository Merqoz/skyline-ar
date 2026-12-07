# Track without GPS

An experimental part of SkylineAR, kept in this folder so it can be
switched off, swapped out or improved without touching the rest of the app.

**Settings → Experimental → Track without GPS.** Off, nothing in this folder
is even loaded. On, a chip appears under the readout (tap it for the
panel), and the camera view gets a second line: the **camera contour**.

## What you see

Two lines on the camera view:

- **Pink** — the computed contour, as before: the skyline the terrain model
  says you should see from where the app thinks you are.
- **Green** — the camera contour: the skyline found in the camera picture
  itself, a few times a second.

On top of each other: you are where the app thinks you are. The green line
shifted sideways as a whole: the compass is off. Near ridges and far ones
out of step with each other: the *position* is off — and that is what the
tracker measures and corrects. The green line has its own button on the
tool rail (and a switch in the panel) to hide and show it.

## What it does

Nothing to type. **Start from here** takes the known starting point (your GPS
position, or the spot the view stands on) and from then on:

1. **The motion sensor** (the phone's accelerometer) is read 50–100 times a
   second, turned into the world with the phone's orientation, and averaged
   over each second. It feels the boat speed up, slow down and turn, and
   carries the speed on between fixes.
2. **Fixes from the skyline**, by themselves: whenever the camera sees
   enough of it — every 8 s, or every 14 s once the lines agree and the
   position is tight — the green line is matched against the skyline from
   every place nearby (and every compass error up to ±15°). Where it fits is
   a fix; how fast the fit worsens around it says how good the fix is.
3. **The filter** (a Kalman filter) folds both together. Two fixes a few
   seconds apart are a speed and a course; every further fix sharpens them,
   and teaches it the sensor's own offset.

The panel shows how sure the position is, the speed and course it has
worked out, whether the two lines agree, and whether the motion sensor is
feeding it. **Compare with GPS** keeps GPS running in the background as an
answer key: the panel says how far off the estimate is, the maps draw the
GPS track, and **Save the log** writes the whole session (every fix, motion
reading and position, with GPS) to a JSON file for later study.

### What the motion sensor can and cannot do

An accelerometer measures *changes* of speed, never speed itself: a boat at a
steady 8 kn and one tied to the quay feel exactly the same. And it reads
slightly off — every degree the phone's sense of "down" is wrong lets a
sixtieth of gravity leak into "sideways", which is more than a boat's own
acceleration. Integrated alone, it would be hundreds of metres out within a
minute.

So the speed itself comes from the fixes; the sensor carries it between them
and catches a change the moment it happens, and the fixes keep correcting
its offset. Without a motion sensor (a laptop, or permission refused) the
same filter runs on the fixes alone and assumes the boat keeps its speed and
course until they say otherwise.

On a synthetic fjord (`test/nogps.test.mjs`): from rest, at 5 kn with a
sensor that reads off and noisy, after two minutes and 15 fixes it is about
8 m from the boat, has the speed to about ±1 kn and the course to a few
degrees. With fixes good to ±20 m every 8 s the speed settles to about
±1 kn; better fixes (near ridges) halve that.

## The files

| File | What it is | Pure? |
|---|---|---|
| `index.js` | The one door: `mount(api)` / `unmount()`. Lists everything the app hands over. | — |
| `config.js` | **Every tunable number**, with what it does. Start here. | yes |
| `filter.js` | The Kalman filter: position, velocity, the sensor's offset; refusing wild fixes. | yes |
| `motion.js` | The motion sensor: readings into the world, averaged per tick; the iOS permission. | yes |
| `contour.js` | The camera contour: reading it, comparing it with the computed one, drawing the green line. | canvas |
| `terrain.js` | Reads the terrain once per fix; the skyline from any point near it. | yes |
| `skyline.js` | Finds the skyline in a picture — **the detector plug-in** — and turns pixels into directions. | yes |
| `match.js` | Finds the place (and the compass, pitch and roll errors) where the skyline fits. | yes |
| `track.js` | The tracker: session, tick, automatic fixes, GPS answer key, log. No DOM. | no DOM |
| `panel.js` | The chip, the panel and the rail button. Built in code, so switching off leaves no trace. | DOM |
| `overlay.js` | Drawing the track, fixes, uncertainty and GPS on both maps. | canvas |
| `nogps.css` | The panel's look, with the app's own colours. Loaded with the feature. | — |

The pure files run in Node: `node test/nogps.test.mjs` exercises them on a
synthetic fjord — the filter finding a speed it was never told, learning the
sensor's offset, the sensor's readings turned the right way round on either
platform, the terrain read against a full ray march, a painted camera
picture (with snow on the tops), a fix from 600 m off with the compass 7°
wrong, clouds over part of the ridge, refusing a featureless horizon, and a
two-minute run where the tracker finds the boat by itself.

## How a fix works

1. **Picture.** One frame from the camera, as displayed (`captureFrame` in
   `../align.js`), and how the phone thinks it is held — the same reading
   the green line is drawn from, so a fix costs no extra picture.
2. **Skyline in the picture.** The detector finds where the sky ends in each
   column, within a band drawn from the computed contour; `measureSkyline`
   turns it into azimuths and elevation angles.
3. **Terrain.** The elevation tiles are read once along rays from the
   current estimate, out to 30 km (`terrain.js`). Every candidate's skyline
   then comes from those points in a few milliseconds.
4. **Search.** A coarse grid over the area the filter says the boat could be
   in (3σ, between 150 m and 3 km), then finer grids around the best few.
   For each place the heading (±15°), pitch and a slight roll are solved
   freely, so what decides the place is the *shape* of the skyline — how
   near ridges and far ones line up — not where the phone thinks it points.
5. **Judgement.** Refused when the fit is poor, when the skyline covers too
   little of the picture, when a second, separate place fits nearly as well,
   or when the answer lies improbably far (4σ) from the prediction.
6. **Update.** The match is where the boat was when the picture was taken;
   it is carried to now at the filter's speed and folded in with its
   uncertainty. The compass error it measured turns the view (and the green
   line with it).

On a phone a fix takes a few seconds; it yields to the view while it works.

## Where to improve it

- **The detector (the best place for AI).** `skyline.js` has a registry and
  two hand-made detectors: `sky` (the default) walks down each column from
  clear sky and stops where it ends — snow caps included — and `classic`,
  the edge finder behind the snap button, which slips down to the snow line
  on white summits. A learned one plugs in the same way:
  ```js
  import { registerDetector } from './skyline.js';
  registerDetector('segformer', async (imageData, band) => {
    // return a Float32Array: for each column, the row where sky meets
    // terrain (r + 0.5 between rows r and r + 1), or -1 for none
  });
  ```
  then set `tracker.contour.detector = 'segformer'`. A semantic segmentation
  model that knows *sky*, *mountain*, *water* and *tree* (SegFormer trained
  on ADE20K, for instance, runs in the browser through Transformers.js)
  would cope with haze, cloud edges and white skies far better. Nothing else
  needs to change.
- **Your own training data.** With Compare with GPS on, each good fix is a
  camera picture whose true skyline is known exactly (from GPS and the
  terrain). Saving those pictures with their computed skyline would build a
  labelled set from your own trips, to fine-tune a detector on.
- **Inner ridges.** Only the outer skyline is matched. The edges of nearer
  ridges in front of farther ones carry even more about the position;
  `terrain.js` can predict them the same way.
- **Speed from the boat.** A boat's own log or plotter (NMEA over Wi-Fi)
  knows the speed through the water; fed to the filter as a measurement it
  would pin the speed between fixes far better than the motion sensor can.
- **Tuning.** `config.js`. If fixes are refused too often, raise
  `maxCostDeg` or lower `ambiguityRatio`; if the speed jumps about between
  fixes, lower `accelNoise` (a steadily held phone) or `manoeuvre` (no
  sensor); if it is slow to see a turn, raise them.

## Limits worth knowing

- **It needs a skyline, on a clear day.** Fog, low cloud, night or a white
  sky: no fix, and the position carries on with a growing uncertainty.
- **The terrain model is bare ground.** Trees and buildings in front of the
  ridge confuse the detector; a forest edge close by is the worst case.
- **Precision follows the nearest ridges.** Walls 1–3 km away pin the boat
  to tens of metres; with only distant mountains, a fix is good to hundreds.
- **The phone's own sense of the platform.** iOS and Android have reported
  the motion sensor's readings with opposite signs; `motion.js` lets gravity
  decide which way round each phone reports. It is the least field-tested
  part.
- **Battery.** The camera, the green line and the fixes cost more power than
  GPS does. Switch the feature off when it is not needed: off, none of it
  runs.
