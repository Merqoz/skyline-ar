#!/usr/bin/env python3
"""
SkylineAR summit pack — every named summit, small top and volcano in an
OpenStreetMap file, cut into 1° tiles the app reads as static files.

    curl -fsSL https://planet.openstreetmap.org/pbf/planet-latest.osm.pbf \\
      | python3 build_pack.py --input - --out site/peaks/v1

Reads the file once, front to back (so it can come straight from a
download: the planet, about 86 GB, is never stored), keeping only nodes
tagged natural=peak, natural=volcano or natural=hill that carry a name.
Writes

    OUT/index.json             what the pack holds, and a bitmap of the tiles that exist
    OUT/t/<row>/<col>.json.gz  the summits of one 1° cell, gzip-compressed JSON

Each summit is a row  [id, lat, lon, {tags}]  with only the tags the app
uses (name and other names, ele, prominence, wikipedia, wikidata; natural
when it is not "peak"), so the app reads it exactly as it reads an answer
from the Overpass servers.

The pack is a database derived from OpenStreetMap, © OpenStreetMap
contributors, and is available under the Open Database License (ODbL 1.0).
"""

import argparse
import base64
import datetime as dt
import gzip
import json
import math
import os
import re
import sys
import time

import osmium

FORMAT = 'skylinear-summits'
VERSION = 1
CELL = 1.0                                   # degrees: about a dozen tiles for a 90 km circle, 10–20 thousand for the world
ROWS, COLS = int(180 / CELL), int(360 / CELL)
SUMMITS = ('peak', 'volcano', 'hill')
NAME_KEY = re.compile(r'^name(:[A-Za-z_-]+)?$')   # as js/peaks.js NAME_KEY
KEEP = ('name', 'name:en', 'alt_name', 'ele', 'prominence', 'wikipedia', 'wikidata')
MAX_VALUE = 255
MAX_OTHER_NAMES = 12


def cell_of(lat, lon):
    """(row, col) of the cell holding a point; row 0 is the southernmost, col 0 starts at −180°."""
    row = min(ROWS - 1, max(0, int(math.floor((lat + 90) / CELL))))
    col = min(COLS - 1, max(0, int(math.floor((lon + 180) / CELL))))
    return row, col


def summit_tags(tags):
    """The tags kept for one summit, or None if it has no name at all."""
    names = {k: v.strip() for k, v in tags.items() if NAME_KEY.match(k) and v.strip()}
    if not names:
        return None
    out = {}
    natural = tags.get('natural')
    if natural and natural != 'peak':
        out['natural'] = natural
    for k in KEEP:
        v = tags.get(k)
        if v is not None and v.strip():
            out[k] = v.strip()[:MAX_VALUE]
    if 'name' not in out:
        # No plain name: keep the others, so the app can pick one in the reader's language.
        for k in sorted(names)[:MAX_OTHER_NAMES]:
            out[k] = names[k][:MAX_VALUE]
    return out


def read_summits(path, fmt=None):
    """Yield (id, lat, lon, tags) for every named summit node in an OSM file ('-' = stdin)."""
    src = osmium.io.File(path, fmt) if fmt else osmium.io.File(path)
    flt = osmium.filter.TagFilter(*(('natural', v) for v in SUMMITS))
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(flt):
        loc = n.location
        if not loc.valid():
            continue
        tags = summit_tags({t.k: t.v for t in n.tags})
        if tags is None:
            continue
        yield n.id, round(loc.lat, 5), round(loc.lon, 5), tags


def build(summits, out_dir, source, built=None, log=print):
    """Write the tiles and the index; return the index."""
    cells = {}
    count = 0
    kinds = {k: 0 for k in SUMMITS}
    for sid, lat, lon, tags in summits:
        cells.setdefault(cell_of(lat, lon), []).append([sid, lat, lon, tags])
        kinds[tags.get('natural', 'peak')] = kinds.get(tags.get('natural', 'peak'), 0) + 1
        count += 1

    bits = bytearray((ROWS * COLS + 7) // 8)
    total = biggest = 0
    os.makedirs(out_dir, exist_ok=True)
    for (row, col), rows in sorted(cells.items()):
        rows.sort(key=lambda r: r[0])
        body = json.dumps({'v': VERSION, 'cell': [row, col], 'peaks': rows},
                          ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        data = gzip.compress(body, compresslevel=9, mtime=0)
        d = os.path.join(out_dir, 't', str(row))
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f'{col}.json.gz'), 'wb') as f:
            f.write(data)
        i = row * COLS + col
        bits[i >> 3] |= 1 << (i & 7)
        total += len(data)
        biggest = max(biggest, len(data))

    index = {
        'format': FORMAT,
        'v': VERSION,
        'cell': CELL,
        'rows': ROWS,
        'cols': COLS,
        'cells': base64.b64encode(bytes(bits)).decode('ascii'),
        'tiles': len(cells),
        'count': count,
        'kinds': kinds,
        'bytes': total,
        'built': built or dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'source': source,
        'attribution': '© OpenStreetMap contributors',
        'license': 'ODbL-1.0',
        'licenseUrl': 'https://opendatacommons.org/licenses/odbl/1-0/',
    }
    with open(os.path.join(out_dir, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, separators=(',', ':'))
    log(f'{count:,} named summits ({kinds.get("peak", 0):,} peaks, {kinds.get("hill", 0):,} small tops, '
        f'{kinds.get("volcano", 0):,} volcanoes) in {len(cells):,} tiles; '
        f'{total / 1e6:.1f} MB compressed, biggest tile {biggest / 1e3:.0f} kB')
    return index


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--input', required=True, help="OSM file (.osm.pbf), or '-' to read from stdin")
    ap.add_argument('--format', default=None, help="file format when reading stdin (default for '-': pbf)")
    ap.add_argument('--out', required=True, help='output folder, e.g. site/peaks/v1')
    ap.add_argument('--source', default=None, help='name of the OSM file, recorded in the index')
    ap.add_argument('--min-count', type=int, default=0,
                    help='fail (exit 2) when fewer summits than this were found: a broken download')
    args = ap.parse_args(argv)
    fmt = args.format or ('pbf' if args.input == '-' else None)
    source = args.source or os.path.basename(args.input if args.input != '-' else 'stdin')
    t0 = time.time()
    index = build(read_summits(args.input, fmt), args.out, source)
    print(f'read and written in {time.time() - t0:.0f} s', file=sys.stderr)
    if index['count'] < args.min_count:
        print(f'only {index["count"]} summits (expected at least {args.min_count}): not publishing', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
