#!/usr/bin/env python3
"""
SkylineAR place pack — towns, villages, islands and the names on the water
from GeoNames, cut into 1° tiles the app reads as static files, beside the
summit pack.

    curl -fsSL -o allCountries.zip https://download.geonames.org/export/dump/allCountries.zip
    python3 build_places.py --input allCountries.zip --out site/places/v1

Reads the GeoNames gazetteer (allCountries.zip, a country file such as
NO.zip, the .txt inside them, or text on stdin) and keeps the places the app
names, under the app's own kinds:

    city · town · village · hamlet      populated places (class P)
    island · islet · headland (cape)    from class T
    fjord · bay · sound (strait)        from class H

Writes two layers, because the small kinds are only named close by (a
hamlet 40 km off is noise) and so are fetched for a much smaller circle:

    OUT/index.json                     what the pack holds; a bitmap of the tiles of each layer
    OUT/far/<row>/<col>.json.gz        city, town, island, fjord — named as far as you see
    OUT/near/<row>/<col>.json.gz       village, hamlet, islet, sound, bay, headland

Each place is a row  [id, lat, lon, kind, name, population]  (population 0
when GeoNames has none).

GeoNames data is licensed under a Creative Commons Attribution 4.0 License:
the app credits GeoNames wherever it shows these names.
"""

import argparse
import base64
import datetime as dt
import gzip
import io
import json
import math
import os
import sys
import time
import zipfile

FORMAT = 'skylinear-places'
VERSION = 1
CELL = 1.0
ROWS, COLS = int(180 / CELL), int(360 / CELL)
LAYERS = {
    'far': ('city', 'town', 'island', 'fjord'),
    'near': ('village', 'hamlet', 'islet', 'strait', 'bay', 'cape'),
}
LAYER_OF = {kind: layer for layer, kinds in LAYERS.items() for kind in kinds}
MAX_NAME = 200

# Populated places that are not places to name on a view: parts of a town,
# and places that are gone.
SKIP_P = {'PPLX', 'PPLQ', 'PPLW', 'PPLH', 'PPLCH'}
ISLANDS = {'ISL', 'ISLS', 'ISLF', 'ISLM', 'ISLT', 'ATOL'}
CAPES = {'CAPE', 'PT', 'PTS', 'HDLD'}
FJORDS = {'FJD', 'FJDS'}
BAYS = {'BAY', 'BAYS', 'COVE', 'GULF', 'INLT'}
SOUNDS = {'STRT', 'SD', 'NRWS'}


def cell_of(lat, lon):
    """(row, col) of the cell holding a point; row 0 is the southernmost, col 0 starts at −180°."""
    row = min(ROWS - 1, max(0, int(math.floor((lat + 90) / CELL))))
    col = min(COLS - 1, max(0, int(math.floor((lon + 180) / CELL))))
    return row, col


def place_kind(fclass, fcode, population):
    """The app's kind for a GeoNames feature, or None when the app does not name it.

    GeoNames does not say city, town or village, so the seat of government
    and the population decide, near OpenStreetMap's own sense of the words:
    a capital or 100 000 people is a city; the seat of a region or a
    municipality (PPLA, PPLA2) or 10 000 people a town; a lower seat or 200
    people a village; anything smaller, or of unknown size, a hamlet — named
    only close by.
    """
    if fclass == 'P':
        if fcode in SKIP_P or not (fcode.startswith('PPL') or fcode == 'STLMT'):
            return None
        if fcode == 'PPLC' or population >= 100_000:
            return 'city'
        if fcode in ('PPLA', 'PPLA2', 'PPLG', 'PPLCD') or population >= 10_000:
            return 'town'
        if fcode in ('PPLA3', 'PPLA4', 'PPLA5') or population >= 200:
            return 'village'
        return 'hamlet'
    if fclass == 'T':
        if fcode in ISLANDS:
            return 'island'
        if fcode == 'ISLET':
            return 'islet'
        if fcode in CAPES:
            return 'cape'
        return None
    if fclass == 'H':
        if fcode in FJORDS:
            return 'fjord'
        if fcode in BAYS:
            return 'bay'
        if fcode in SOUNDS:
            return 'strait'
    return None


def open_text(path):
    """A text stream of GeoNames rows: from a .zip (its data file), a .txt, or '-' (stdin)."""
    if path == '-':
        return io.TextIOWrapper(sys.stdin.buffer, encoding='utf-8', errors='replace', newline='\n')
    if path.lower().endswith('.zip'):
        z = zipfile.ZipFile(path)
        names = [i for i in z.infolist() if i.filename.lower().endswith('.txt')
                 and os.path.basename(i.filename).lower() != 'readme.txt']
        if not names:
            raise SystemExit(f'{path}: no GeoNames .txt file inside')
        member = max(names, key=lambda i: i.file_size)
        return io.TextIOWrapper(z.open(member), encoding='utf-8', errors='replace', newline='\n')
    return open(path, encoding='utf-8', errors='replace', newline='\n')


def read_places(lines):
    """Yield (id, lat, lon, kind, name, population) for every place the app names."""
    for line in lines:
        cols = line.rstrip('\n').split('\t')
        if len(cols) < 15:
            continue
        try:
            gid = int(cols[0])
            lat, lon = float(cols[4]), float(cols[5])
        except ValueError:
            continue
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        name = cols[1].strip()[:MAX_NAME]
        if not name:
            continue
        try:
            pop = max(0, int(cols[14] or 0))
        except ValueError:
            pop = 0
        kind = place_kind(cols[6], cols[7], pop)
        if kind is None:
            continue
        yield gid, round(lat, 5), round(lon, 5), kind, name, pop


def build(places, out_dir, source, built=None, log=print):
    """Write both layers' tiles and the index; return the index."""
    cells = {layer: {} for layer in LAYERS}
    kinds = {k: 0 for kinds_ in LAYERS.values() for k in kinds_}
    for gid, lat, lon, kind, name, pop in places:
        layer = LAYER_OF[kind]
        cells[layer].setdefault(cell_of(lat, lon), []).append([gid, lat, lon, kind, name, pop])
        kinds[kind] += 1

    os.makedirs(out_dir, exist_ok=True)
    index_layers, total, biggest = {}, 0, 0
    for layer, by_cell in cells.items():
        bits = bytearray((ROWS * COLS + 7) // 8)
        count = 0
        for (row, col), rows in sorted(by_cell.items()):
            rows.sort(key=lambda r: r[0])
            body = json.dumps({'v': VERSION, 'layer': layer, 'cell': [row, col], 'places': rows},
                              ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            data = gzip.compress(body, compresslevel=9, mtime=0)
            d = os.path.join(out_dir, layer, str(row))
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, f'{col}.json.gz'), 'wb') as f:
                f.write(data)
            i = row * COLS + col
            bits[i >> 3] |= 1 << (i & 7)
            count += len(rows)
            total += len(data)
            biggest = max(biggest, len(data))
        index_layers[layer] = {
            'kinds': list(LAYERS[layer]),
            'cells': base64.b64encode(bytes(bits)).decode('ascii'),
            'tiles': len(by_cell),
            'count': count,
        }

    count = sum(kinds.values())
    index = {
        'format': FORMAT,
        'v': VERSION,
        'cell': CELL,
        'rows': ROWS,
        'cols': COLS,
        'layers': index_layers,
        'kinds': kinds,
        'count': count,
        'tiles': sum(l['tiles'] for l in index_layers.values()),
        'bytes': total,
        'built': built or dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'source': source,
        'attribution': 'GeoNames (www.geonames.org)',
        'license': 'CC-BY-4.0',
        'licenseUrl': 'https://creativecommons.org/licenses/by/4.0/',
    }
    with open(os.path.join(out_dir, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump(index, f, ensure_ascii=False, separators=(',', ':'))
    town_kinds = sum(kinds[k] for k in ('city', 'town', 'village', 'hamlet'))
    log(f'{count:,} places ({town_kinds:,} towns, villages and hamlets; {kinds["island"] + kinds["islet"]:,} islands and islets; '
        f'{kinds["fjord"] + kinds["bay"] + kinds["strait"]:,} fjords, bays and sounds; {kinds["cape"]:,} headlands and points) '
        f'in {index["tiles"]:,} tiles; {total / 1e6:.1f} MB compressed, biggest tile {biggest / 1e3:.0f} kB')
    return index


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--input', required=True, help="allCountries.zip, a country .zip, the .txt inside, or '-' for stdin")
    ap.add_argument('--out', required=True, help='output folder, e.g. site/places/v1')
    ap.add_argument('--source', default=None, help='what was read, recorded in the index')
    ap.add_argument('--min-count', type=int, default=0,
                    help='fail (exit 2) when fewer places than this were found: a broken download')
    args = ap.parse_args(argv)
    source = args.source or os.path.basename(args.input if args.input != '-' else 'stdin')
    t0 = time.time()
    with open_text(args.input) as lines:
        index = build(read_places(lines), args.out, source)
    print(f'read and written in {time.time() - t0:.0f} s', file=sys.stderr)
    if index['count'] < args.min_count:
        print(f'only {index["count"]} places (expected at least {args.min_count}): not publishing', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
