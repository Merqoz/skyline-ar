# MapLibre GL JS 6.21.0

Unmodified copies of `dist/maplibre-gl.mjs`, `dist/maplibre-gl-worker.mjs`
and `dist/maplibre-gl.css` from the `maplibre-gl` npm package, version
6.21.0, under the BSD 3-Clause licence in `LICENSE.txt`. The two modules are
renamed to `.js`, because some simple web servers send `.mjs` files with a
type browsers refuse to run as modules; `js/devmap-gl.js` tells MapLibre
where its worker is (`setWorkerUrl`).

Kept here so the developer map works without a CDN and, once loaded, offline.
Only loaded when the developer map first opens. To update: `npm pack
maplibre-gl@<version>`, copy the same three files and rename the
modules to `.js` again.
