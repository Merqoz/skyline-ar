# SkylineAR summit pack

Every named summit, small top and volcano in OpenStreetMap, cut into 1° tiles
that the SkylineAR app reads as plain static files. The app reads summits from
the pack first, and asks the public Overpass servers only for what the pack
does not hold (town and island names, and unnamed tops if you switch them on).
Static files have no rate limits and no busy hours.

This folder is meant to be its own GitHub repository. A workflow in it rebuilds
the pack once a month from the OpenStreetMap planet file and publishes it with
GitHub Pages, free.

## What it costs

| | |
|---|---|
| The pack | Roughly 20–40 MB for the whole world, in 10 000–20 000 small files. The first run reports the exact numbers. |
| One area in the app | The 10–15 tiles around you: usually 0.2–1 MB, once. The app saves the area's names for two months, as before. |
| The monthly build | About an hour on GitHub's runners. Public repositories run Actions free. |

The planet file (about 86 GB) is streamed through the builder and never
stored. Only named summits are kept: towns, villages and islands would take
several times the space, and those are still asked from Overpass.

## Setting it up

1. **Make a repository.** Create a new public repository on GitHub, for
   example `skyline-ar-summits`, and copy everything in this folder into it,
   including the hidden `.github` folder.
2. **Turn on Pages.** In the repository, go to Settings → Pages → Build and
   deployment, and set Source to **GitHub Actions**.
3. **Try a small build first.** Go to Actions → *Build the summit pack* →
   *Run workflow*. In the *OSM file to read* box, enter a small extract, such
   as `https://download.geofabrik.de/europe/norway-latest.osm.pbf`. This takes
   a few minutes. When it finishes, the repository's Pages address shows how
   many summits the pack holds.
4. **Build the world.** Run the workflow again with the box left as it is (the
   planet). This takes about an hour. After that, it runs by itself on the 4th
   of every month.
5. **Point the app at it.** In the app, set `PEAK_PACK_URL` in `js/config.js`
   to the pack's address, `https://<your-name>.github.io/<repository>/peaks/v1/`,
   and publish the app. Settings → Names in the app then says
   "via the summit pack".

If a monthly build fails, for example because of a broken download, nothing is
published and the previous pack stays online.

## How it works

`build_pack.py` reads an OSM file once, front to back, keeping nodes tagged
`natural=peak`, `natural=volcano` or `natural=hill` that have a name. It writes:

```
peaks/v1/index.json              what the pack holds, and a bitmap of the tiles that exist
peaks/v1/t/<row>/<col>.json.gz   the summits of one 1° cell, gzip-compressed JSON
```

Row 0 is the cell from 90°S to 89°S. Column 0 is the cell from 180°W to 179°W.
Each summit is stored as `[id, lat, lon, {tags}]` and keeps only the tags the
app uses: names, `ele`, `prominence`, `wikipedia`, `wikidata`, and `natural`
when it is not `peak`. The app reads it exactly as it reads an answer from
Overpass.

Run it by hand:

```
pip install -r requirements.txt
python3 build_pack.py --input norway-latest.osm.pbf --out site/peaks/v1
curl -fsSL https://planet.openstreetmap.org/pbf/planet-latest.osm.pbf \
  | python3 build_pack.py --input - --out site/peaks/v1
python3 test_build_pack.py        # the builder's own checks
```

## Licence

The pack is a database derived from OpenStreetMap, © OpenStreetMap
contributors, and is available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Publishing it, as this workflow does, meets the licence's share-alike terms.
`index.json` and the Pages front page carry the attribution.
