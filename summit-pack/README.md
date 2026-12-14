# SkylineAR summit and place packs

The names the SkylineAR app shows, as plain static files that the app reads
before it asks the public Overpass servers:

- **Summits** (`peaks/v1/`): every named summit, small top and volcano in
  OpenStreetMap.
- **Places** (`places/v1/`): towns, villages, islands, fjords, bays, sounds and
  headlands from the GeoNames gazetteer.

With both packs online, the app does not ask Overpass at all. The one
exception is unnamed tops, if you switch them on. Static files have no rate
limits and no busy hours.

**If the app itself is published with GitHub Pages, you don't need this
folder as a repository of its own.** The workflow at the app's root
(`.github/workflows/publish.yml`) builds these packs and publishes them
beside the app, where the app finds them with nothing to set: see *Run it*
in the app's README.

Use this folder on its own when the app is hosted somewhere else (Netlify,
your own server). It is then its own GitHub repository: a workflow in it
rebuilds both packs once a month and publishes them with GitHub Pages, free.
Both workflows run the same build, `build.sh`.

## What it costs

| | |
|---|---|
| The summit pack | Roughly 20–40 MB for the whole world, in 10 000–20 000 small files. |
| The place pack | Roughly 100–150 MB for the whole world, in 30 000–60 000 small files. |
| One area in the app | Usually 0.5–1.5 MB for both, once. The app saves each area's names for two months. |
| The monthly build | About an hour on GitHub's runners. Public repositories run Actions free. |

The sizes are estimates; the first run reports the exact numbers. Both packs
together stay well inside GitHub Pages' 1 GB limit.

The OpenStreetMap planet file (about 86 GB) is streamed through the builder
and never stored. The GeoNames file (a few hundred MB) is downloaded, read and
deleted.

## Setting it up

1. **Make a repository.** Create a new public repository on GitHub, for
   example `skyline-ar-summits`. Copy everything in this folder into it,
   including the hidden `.github` folder.
2. **Turn on Pages.** In the repository, go to Settings → Pages → Build and
   deployment, and set Source to **GitHub Actions**.
3. **Try Norway first.** Go to Actions → *Build the summit and place packs* →
   *Run workflow*, set *scope* to **norway** and run it. This takes a few
   minutes. When it finishes, the repository's Pages address shows how many
   summits and places each pack holds.
4. **Build the world.** Run the workflow again with *scope* left at **world**.
   This takes about an hour. After that, it runs by itself on the 4th of every
   month.
5. **Point the app at it.** In the app's `js/config.js`, set `PEAK_PACK_URL` to
   `https://<your-name>.github.io/<repository>/peaks/v1/` and publish the app.
   (Without an address, the app looks for packs beside itself, which is right
   only for the one-repository setup.)
   The app finds the place pack beside it (`places/v1/`) by itself;
   `PLACE_PACK_URL` is only needed if you host it somewhere else. Settings →
   Names in the app then says "via your summit pack" and "from GeoNames".

If a monthly build fails, for example because of a broken download, nothing is
published and the previous packs stay online.

## How it works

### Summits

`build_pack.py` reads an OSM file once, front to back. It keeps nodes tagged
`natural=peak`, `natural=volcano` or `natural=hill` that have a name.

```
peaks/v1/index.json              what the pack holds, and a bitmap of the tiles that exist
peaks/v1/t/<row>/<col>.json.gz   the summits of one 1° cell, gzip-compressed JSON
```

Each summit is stored as `[id, lat, lon, {tags}]`. It keeps only the tags the
app uses: names, `ele`, `prominence`, `wikipedia`, `wikidata`, and `natural`
when it is not `peak`. The app reads it exactly as it reads an answer from
Overpass.

### Places

`build_places.py` reads the GeoNames gazetteer (`allCountries.zip`, or a country
file such as `NO.zip`). It sorts the places into the app's own kinds:

| App kind | GeoNames feature codes |
|---|---|
| city | `PPLC` (a capital), or 100 000 people or more |
| town | `PPLA`, `PPLA2` (seat of a region or a municipality), or 10 000 people |
| village | `PPLA3`–`PPLA5`, or 200 people |
| hamlet | any other populated place, including those of unknown size |
| island · islet | `ISL`, `ISLS`, `ISLF`, `ISLM`, `ISLT`, `ATOL` · `ISLET` |
| fjord · bay · sound | `FJD`, `FJDS` · `BAY`, `BAYS`, `COVE`, `GULF`, `INLT` · `STRT`, `SD`, `NRWS` |
| headland | `CAPE`, `PT`, `PTS`, `HDLD` |

Parts of towns (`PPLX`) and places that are gone (`PPLH`, `PPLQ`, `PPLW`,
`PPLCH`) are left out. So are peaks, which come from OpenStreetMap.

The places are written in two layers, because the small kinds are only named
close by (a hamlet within 8 km, a village within 25 km), so the app reads that
layer for a much smaller circle:

```
places/v1/index.json                    what the pack holds, a bitmap per layer
places/v1/far/<row>/<col>.json.gz       city, town, island, fjord
places/v1/near/<row>/<col>.json.gz      village, hamlet, islet, sound, bay, headland
```

Each place is stored as `[id, lat, lon, kind, name, population]`.

In both packs, row 0 is the cell from 90°S to 89°S and column 0 is the cell
from 180°W to 179°W.

### Run it by hand

```
pip install -r requirements.txt
bash build.sh norway site       # both packs into site/, from Geofabrik and GeoNames
# or one at a time, from files you already have:
python3 build_pack.py --input norway-latest.osm.pbf --out site/peaks/v1
python3 build_places.py --input NO.zip --out site/places/v1
python3 test_build_pack.py && python3 test_build_places.py   # the builders' own checks
```

`build.sh` takes `OSM_SOURCE` and `GEONAMES_SOURCE` from the environment for
other files, as the workflow's *osm_source* and *geonames_source* do. A
download that stalls (under 50 KB/s for five minutes) fails and is tried
again, up to three times for the OpenStreetMap file, and the log says what
it is doing, with the time, at each stage.

## Licences

- **The summit pack** is a database derived from OpenStreetMap, © OpenStreetMap
  contributors, and is available under the
  [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  Publishing it, as this workflow does, meets the licence's share-alike terms.
- **The place pack** is from [GeoNames](https://www.geonames.org/), under a
  [Creative Commons Attribution 4.0 License](https://creativecommons.org/licenses/by/4.0/).
  Commercial use is allowed as long as GeoNames is credited. The app does this
  in its credits line, and on every place card with a link to the place's
  GeoNames page.

Each pack's `index.json` and the Pages front page carry the attribution.
