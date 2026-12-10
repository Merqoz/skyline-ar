#!/usr/bin/env python3
"""
Tests for build_pack.py, on a small OSM file written here.

    python3 test_build_pack.py                 # run the checks
    python3 test_build_pack.py --fixture DIR   # also write the pack to DIR (the app's tests read it)
"""

import base64
import gzip
import json
import os
import subprocess
import sys
import tempfile

import osmium

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_pack as B  # noqa: E402

passed = 0


def ok(cond, msg):
    global passed
    if not cond:
        raise AssertionError(msg)
    passed += 1
    print('  ✓', msg)


def eq(a, b, msg):
    ok(a == b, f'{msg} (got {a!r})')


def node(w, nid, lon, lat, **tags):
    w.add_node(osmium.osm.mutable.Node(id=nid, location=(lon, lat), tags={k.replace('__', ':'): v for k, v in tags.items()}))


def write_osm(path):
    """Summits around Åndalsnes, across cell edges, the date line and a pole; and things that are not summits."""
    w = osmium.SimpleWriter(path, overwrite=True)
    node(w, 101, 7.7458, 62.5532, natural='peak', name='Romsdalshornet', ele='1550', wikidata='Q1636440',
         wikipedia='no:Romsdalshornet', prominence='657', name__en='Romsdal Horn', alt_name='Hornet')
    node(w, 102, 7.7069, 62.5001, natural='peak', name='Trolltindene', ele='1 788 m')
    node(w, 103, 7.95, 62.5668, natural='hill', name='Nebbenes')
    node(w, 104, 7.4, 62.25, natural='volcano', name__en='Smoky Top', name__de='Rauchgipfel')   # no plain name
    node(w, 105, 7.8, 62.6, natural='peak')                                                     # unnamed: left out
    node(w, 106, 7.81, 62.61, natural='peak', name='   ')                                         # blank: left out
    node(w, 107, 7.9999, 61.9999, natural='peak', name='Hjørnet', ele='812')                     # cell corner
    node(w, 108, 8.0, 62.0, natural='peak', name='Kanten', ele='900')                             # on the edge
    node(w, 109, 179.99, -16.5, natural='peak', name='Datolinja')                                 # date line
    node(w, 110, -180.0, 10.0, natural='peak', name='Vestkanten')
    node(w, 111, 12.0, 90.0, natural='peak', name='Polen')                                       # the pole
    node(w, 112, 7.9, 62.55, place='town', name='Åndalsnes')                                     # not a summit
    node(w, 113, 7.91, 62.56, natural='tree', name='Eika')
    node(w, 114, 7.92, 62.57, natural='peak', name='Lang' * 100, ele='1' * 300)                  # long values cut
    node(w, 120, 7.93, 62.58)
    node(w, 121, 7.94, 62.59)
    w.add_way(osmium.osm.mutable.Way(id=500, nodes=[120, 121], tags={'natural': 'peak', 'name': 'A way, not a node'}))
    w.close()


def read_tile(out, row, col):
    with open(os.path.join(out, 't', str(row), f'{col}.json.gz'), 'rb') as f:
        raw = f.read()
    ok(raw[:2] == b'\x1f\x8b', f'tile {row}/{col} is gzip')
    return json.loads(gzip.decompress(raw))


def main():
    fixture = sys.argv[sys.argv.index('--fixture') + 1] if '--fixture' in sys.argv else None
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, 'test.osm.pbf')
        write_osm(src)
        out = fixture or os.path.join(tmp, 'pack')

        print('cells')
        eq(B.cell_of(62.5532, 7.7458), (152, 187), 'Romsdalshornet: row 152, col 187')
        eq(B.cell_of(62.0, 8.0), (152, 188), 'a point on an edge belongs to the cell north-east of it')
        eq(B.cell_of(90.0, 12.0), (179, 192), 'the pole: the top row')
        eq(B.cell_of(-90.0, 180.0), (0, 359), 'the south pole and lon 180: the last cells')
        eq(B.cell_of(10.0, -180.0), (100, 0), 'lon −180: the first column')

        print('tags')
        eq(B.summit_tags({'natural': 'peak'}), None, 'no name: not a summit for the pack')
        eq(B.summit_tags({'natural': 'peak', 'name': ' '}), None, 'a blank name is no name')
        eq(B.summit_tags({'natural': 'peak', 'name': 'A', 'ele': '5', 'source': 'x', 'name:de': 'B'}),
           {'name': 'A', 'ele': '5'}, 'only the tags the app uses; other names dropped when there is a plain one')
        eq(B.summit_tags({'natural': 'hill', 'name:en': 'Top', 'name:de': 'Gipfel'}),
           {'natural': 'hill', 'name:en': 'Top', 'name:de': 'Gipfel'}, 'no plain name: every other name kept; natural kept when not peak')

        print('build from a file')
        idx = B.build(B.read_summits(src), out, 'test.osm.pbf', built='2026-12-01T00:00:00Z', log=lambda m: print('   ', m))
        eq(idx['count'], 10, 'ten named summit nodes (unnamed, blank, a town, a tree and a way left out)')
        eq(idx['kinds'], {'peak': 8, 'volcano': 1, 'hill': 1}, 'counted by kind')
        eq([idx['format'], idx['v'], idx['cell'], idx['rows'], idx['cols']], ['skylinear-summits', 1, 1.0, 180, 360], 'the index says what it is')
        ok(idx['attribution'] == '© OpenStreetMap contributors' and idx['license'] == 'ODbL-1.0', 'attribution and licence')

        bits = base64.b64decode(idx['cells'])
        set_cells = sorted((i // 360, i % 360) for i in range(180 * 360) if bits[i >> 3] >> (i & 7) & 1)
        files = sorted((int(r), int(c[:-8])) for r in os.listdir(os.path.join(out, 't'))
                       for c in os.listdir(os.path.join(out, 't', r)))
        ok(set_cells == files, f'the bitmap names exactly the tiles written ({len(files)})')
        eq(idx['tiles'], len(files), 'and counts them')

        t = read_tile(out, 152, 187)
        eq(t['v'], 1, 'tile version')
        eq(t['cell'], [152, 187], 'tile says which cell it is')
        ids = [r[0] for r in t['peaks']]
        eq(ids, sorted(ids), 'rows sorted by id (stable output, small monthly diffs)')
        eq(ids, [101, 102, 103, 104, 114], 'the summits of that cell')
        horn = next(r for r in t['peaks'] if r[0] == 101)
        eq(horn[1:3], [62.5532, 7.7458], 'position, to 5 decimals')
        eq(horn[3], {'name': 'Romsdalshornet', 'name:en': 'Romsdal Horn', 'alt_name': 'Hornet', 'ele': '1550',
                     'prominence': '657', 'wikipedia': 'no:Romsdalshornet', 'wikidata': 'Q1636440'}, 'the card tags kept as mapped')
        eq(next(r for r in t['peaks'] if r[0] == 102)[3]['ele'], '1 788 m', 'ele kept as written (the app parses it)')
        eq(next(r for r in t['peaks'] if r[0] == 103)[3]['natural'], 'hill', 'a small top says so')
        lang = next(r for r in t['peaks'] if r[0] == 114)[3]
        ok(len(lang['name']) == 255 and len(lang['ele']) == 255, 'over-long values are cut')
        eq([r[0] for r in read_tile(out, 151, 187)['peaks']], [107], 'the cell south of it: a summit just below the edge')
        eq([r[0] for r in read_tile(out, 152, 188)['peaks']], [108], 'a summit on the edge, in the next cell')
        eq(next(r for r in t['peaks'] if r[0] == 104)[3], {'natural': 'volcano', 'name:de': 'Rauchgipfel', 'name:en': 'Smoky Top'},
           'a volcano with no plain name keeps its other names')
        eq([r[0] for r in read_tile(out, 73, 359)['peaks']], [109], 'the date line')
        eq([r[0] for r in read_tile(out, 179, 192)['peaks']], [111], 'the pole')

        print('from a pipe, as in the workflow')
        out2 = os.path.join(tmp, 'pack2')
        with open(src, 'rb') as f:
            r = subprocess.run([sys.executable, os.path.join(HERE, 'build_pack.py'), '--input', '-', '--out', out2,
                                '--source', 'test.osm.pbf', '--min-count', '5'], stdin=f, capture_output=True, text=True)
        eq(r.returncode, 0, f'reads the file from stdin ({r.stdout.strip()})')
        a = json.load(open(os.path.join(out, 'index.json')))
        b = json.load(open(os.path.join(out2, 'index.json')))
        ok({k: v for k, v in b.items() if k != 'built'} == {k: v for k, v in a.items() if k != 'built'}, 'the same pack')
        with open(src, 'rb') as f:
            r = subprocess.run([sys.executable, os.path.join(HERE, 'build_pack.py'), '--input', '-', '--out', out2,
                                '--min-count', '1000'], stdin=f, capture_output=True, text=True)
        eq(r.returncode, 2, 'too few summits (a broken download): exit 2, nothing to publish')
        with open(os.path.join(tmp, 'cut.osm.pbf'), 'wb') as f:
            f.write(open(src, 'rb').read()[:-40])
        with open(os.path.join(tmp, 'cut.osm.pbf'), 'rb') as f:
            r = subprocess.run([sys.executable, os.path.join(HERE, 'build_pack.py'), '--input', '-', '--out', os.path.join(tmp, 'pack3')],
                               stdin=f, capture_output=True, text=True)
        ok(r.returncode != 0, 'a file cut short fails the build')

    print(f'\nSUMMIT PACK BUILDER: {passed} checks passed')


if __name__ == '__main__':
    main()
