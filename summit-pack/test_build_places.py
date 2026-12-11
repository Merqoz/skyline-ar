#!/usr/bin/env python3
"""
Tests for build_places.py, on a small GeoNames file written here.

    python3 test_build_places.py                 # run the checks
    python3 test_build_places.py --fixture DIR   # also write the pack to DIR (the app's tests read it)
"""

import base64
import gzip
import io
import json
import os
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_places as B  # noqa: E402

passed = 0


def ok(cond, msg):
    global passed
    if not cond:
        raise AssertionError(msg)
    passed += 1
    print('  ✓', msg)


def eq(a, b, msg):
    ok(a == b, f'{msg} (got {a!r})')


def row(gid, name, lat, lon, fclass, fcode, pop=0, cc='NO'):
    """One GeoNames line: the 19 tab-separated columns of allCountries.txt."""
    return '\t'.join([str(gid), name, name, '', str(lat), str(lon), fclass, fcode, cc, '', '15', '1539', '', '',
                      str(pop), '', '50', 'Europe/Oslo', '2026-11-30']) + '\n'


ROWS = [
    row(3162955, 'Åndalsnes', 62.5675, 7.6870, 'P', 'PPLA2', 2300),        # a municipality's seat: town
    row(3143244, 'Oslo', 59.9127, 10.7461, 'P', 'PPLC', 709037),            # the capital: city
    row(3145614, 'Molde', 62.7375, 7.1591, 'P', 'PPLA', 27000),             # a county's seat: town
    row(3150000, 'Isfjorden', 62.5833, 7.8000, 'P', 'PPL', 1300),           # 1 300 people: village
    row(3150001, 'Innfjorden', 62.4900, 7.5200, 'P', 'PPL', 0),             # size unknown: hamlet
    row(3150002, 'Øverbø', 62.5200, 7.9000, 'P', 'PPLF', 0),                # a farm village: hamlet
    row(3150003, 'Sentrum', 62.5680, 7.6880, 'P', 'PPLX', 0),               # a part of a town: left out
    row(3150004, 'Gamlebyen', 62.5600, 7.6000, 'P', 'PPLH', 0),             # gone: left out
    row(3150005, 'Storby', 62.3000, 7.3000, 'P', 'PPL', 150000),            # 150 000 people: city
    row(3150006, 'Mellomby', 62.3100, 7.3100, 'P', 'PPL', 12000),           # 12 000 people: town
    row(3150007, 'Grend', 62.3200, 7.3200, 'P', 'PPL', 150),                # 150 people: hamlet
    row(3150008, 'Sekken', 62.7200, 7.0700, 'T', 'ISL'),                    # island
    row(3150009, 'Litleholmen', 62.5550, 7.6500, 'T', 'ISLET'),             # islet
    row(3150010, 'Kvitneset', 62.5900, 7.7200, 'T', 'PT'),                  # a point: headland
    row(3150011, 'Stadlandet', 62.1900, 5.1000, 'T', 'PEN'),                # a peninsula: not named
    row(3150012, 'Romsdalshornet', 62.5532, 7.7458, 'T', 'PK'),             # a peak: the summit pack has it
    row(3150013, 'Romsdalsfjorden', 62.6200, 7.4000, 'H', 'FJD'),           # fjord
    row(3150014, 'Vågen', 62.5700, 7.6900, 'H', 'BAY'),                     # bay
    row(3150015, 'Midsundet', 62.6800, 6.6700, 'H', 'SD'),                  # a sound
    row(3150016, 'Eikesdalsvatnet', 62.5500, 8.1000, 'H', 'LK'),            # a lake: not named
    row(3150017, 'Rauma', 62.5600, 7.7000, 'H', 'STM'),                    # a river: not named
    row(3150018, 'Dateline Isle', -16.5, 179.99, 'T', 'ISL', cc='FJ'),
    row(3150019, 'North Pole Camp', 90.0, 12.0, 'P', 'PPL', 0, cc=''),
    'not\ta\tgeonames\tline\n',                                              # malformed
    row(3150020, 'Nowhere', 95.0, 7.0, 'P', 'PPL'),                         # impossible latitude
    row(3150021, '   ', 62.5, 7.5, 'P', 'PPL'),                             # no name
]


def read_tile(out, layer, r, c):
    with open(os.path.join(out, layer, str(r), f'{c}.json.gz'), 'rb') as f:
        raw = f.read()
    ok(raw[:2] == b'\x1f\x8b', f'{layer} tile {r}/{c} is gzip')
    return json.loads(gzip.decompress(raw))


def main():
    fixture = sys.argv[sys.argv.index('--fixture') + 1] if '--fixture' in sys.argv else None
    with tempfile.TemporaryDirectory() as tmp:
        txt = os.path.join(tmp, 'NO.txt')
        with open(txt, 'w', encoding='utf-8') as f:
            f.writelines(ROWS)
        out = fixture or os.path.join(tmp, 'pack')

        print('kinds — GeoNames feature codes as the app’s kinds')
        eq(B.place_kind('P', 'PPLC', 0), 'city', 'a capital is a city, whatever its size')
        eq(B.place_kind('P', 'PPL', 100_000), 'city', '100 000 people: a city')
        eq(B.place_kind('P', 'PPLA2', 300), 'town', 'a municipality’s seat is a town')
        eq(B.place_kind('P', 'PPL', 10_000), 'town', '10 000 people: a town')
        eq(B.place_kind('P', 'PPLA4', 0), 'village', 'a commune’s seat is at least a village')
        eq(B.place_kind('P', 'PPL', 200), 'village', '200 people: a village')
        eq(B.place_kind('P', 'PPL', 0), 'hamlet', 'unknown size: a hamlet, named only close by')
        eq([B.place_kind('P', c, 0) for c in ('PPLX', 'PPLQ', 'PPLW', 'PPLH', 'PPLCH')], [None] * 5, 'parts of towns and places that are gone: not named')
        eq([B.place_kind('T', c, 0) for c in ('ISL', 'ISLS', 'ISLET', 'CAPE', 'PT', 'HDLD', 'PEN', 'PK', 'MT')],
           ['island', 'island', 'islet', 'cape', 'cape', 'cape', None, None, None], 'islands, islets and headlands; not peninsulas or peaks')
        eq([B.place_kind('H', c, 0) for c in ('FJD', 'FJDS', 'BAY', 'COVE', 'GULF', 'STRT', 'SD', 'LK', 'STM')],
           ['fjord', 'fjord', 'bay', 'bay', 'bay', 'strait', 'strait', None, None], 'fjords, bays and sounds; not lakes or rivers')
        eq(B.place_kind('S', 'FRM', 0), None, 'farms and buildings: not named')

        print('build from a country file')
        idx = B.build(B.read_places(open(txt, encoding='utf-8')), out, 'NO.zip (GeoNames)', built='2026-12-10T03:00:00Z',
                      log=lambda m: print('   ', m))
        eq(idx['count'], 17, 'seventeen places (parts of towns, gone places, a peninsula, a peak, a lake, a river and broken lines left out)')
        eq(idx['kinds'], {'city': 2, 'town': 3, 'island': 2, 'fjord': 1, 'village': 1, 'hamlet': 4, 'islet': 1, 'strait': 1, 'bay': 1, 'cape': 1},
           'counted by kind')
        eq([idx['format'], idx['v'], idx['cell'], idx['rows'], idx['cols']], ['skylinear-places', 1, 1.0, 180, 360], 'the index says what it is')
        eq({k: v['kinds'] for k, v in idx['layers'].items()},
           {'far': ['city', 'town', 'island', 'fjord'], 'near': ['village', 'hamlet', 'islet', 'strait', 'bay', 'cape']},
           'two layers: what is named far off, and what only close by')
        ok(idx['attribution'] == 'GeoNames (www.geonames.org)' and idx['license'] == 'CC-BY-4.0', 'attribution and licence')

        for layer in ('far', 'near'):
            bits = base64.b64decode(idx['layers'][layer]['cells'])
            set_cells = sorted((i // 360, i % 360) for i in range(180 * 360) if bits[i >> 3] >> (i & 7) & 1)
            files = sorted((int(r), int(c[:-8])) for r in os.listdir(os.path.join(out, layer))
                           for c in os.listdir(os.path.join(out, layer, r)))
            ok(set_cells == files, f'{layer}: the bitmap names exactly the tiles written ({len(files)})')

        far = read_tile(out, 'far', 152, 187)
        eq([far['v'], far['layer'], far['cell']], [1, 'far', [152, 187]], 'a tile says what it is')
        eq([(r[0], r[3], r[4]) for r in far['places']],
           [(3145614, 'town', 'Molde'), (3150000 + 5, 'city', 'Storby'), (3150006, 'town', 'Mellomby'), (3150008, 'island', 'Sekken'),
            (3150013, 'fjord', 'Romsdalsfjorden'), (3162955, 'town', 'Åndalsnes')],
           'Romsdal’s far layer: towns, a city, an island, a fjord — sorted by id')
        eq(next(r for r in far['places'] if r[0] == 3162955)[1:], [62.5675, 7.687, 'town', 'Åndalsnes', 2300], 'position, kind, name, population')
        near = read_tile(out, 'near', 152, 187)
        eq(sorted(r[3] for r in near['places']), ['bay', 'cape', 'hamlet', 'hamlet', 'hamlet', 'islet', 'village'],
           'its near layer: a village, hamlets, an islet, a bay, a headland')
        eq([r[0] for r in read_tile(out, 'near', 152, 186)['places']], [3150015], 'a sound further west, in its own tile')
        eq([r[0] for r in read_tile(out, 'far', 149, 190)['places']], [3143244], 'Oslo')
        eq([r[0] for r in read_tile(out, 'far', 73, 359)['places']], [3150018], 'the date line')
        eq([r[0] for r in read_tile(out, 'near', 179, 192)['places']], [3150019], 'the pole')

        print('from a zip, from a pipe, as in the workflow')
        country_zip = os.path.join(tmp, 'NO.zip')
        with zipfile.ZipFile(country_zip, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('readme.txt', 'The data format is tab-delimited text in utf8 encoding\n' * 50)
            z.write(txt, 'NO.txt')
        out2 = os.path.join(tmp, 'pack2')
        r = subprocess.run([sys.executable, os.path.join(HERE, 'build_places.py'), '--input', country_zip, '--out', out2,
                            '--source', 'NO.zip', '--min-count', '5'], capture_output=True, text=True)
        eq(r.returncode, 0, f'a country zip: the data file, not its readme ({r.stdout.strip()})')
        a = json.load(open(os.path.join(out, 'index.json')))
        b = json.load(open(os.path.join(out2, 'index.json')))
        ok({k: v for k, v in b.items() if k not in ('built', 'source')} == {k: v for k, v in a.items() if k not in ('built', 'source')},
           'the same pack')
        with open(txt, 'rb') as f:
            r = subprocess.run([sys.executable, os.path.join(HERE, 'build_places.py'), '--input', '-', '--out', os.path.join(tmp, 'pack3')],
                               stdin=f, capture_output=True, text=True)
        eq(r.returncode, 0, 'text on stdin')
        r = subprocess.run([sys.executable, os.path.join(HERE, 'build_places.py'), '--input', country_zip, '--out', os.path.join(tmp, 'pack4'),
                            '--min-count', '1000'], capture_output=True, text=True)
        eq(r.returncode, 2, 'too few places (a broken download): exit 2, nothing to publish')
        cut = os.path.join(tmp, 'cut.zip')
        with open(cut, 'wb') as f:
            f.write(open(country_zip, 'rb').read()[:-60])
        r = subprocess.run([sys.executable, os.path.join(HERE, 'build_places.py'), '--input', cut, '--out', os.path.join(tmp, 'pack5')],
                           capture_output=True, text=True)
        ok(r.returncode != 0, 'a zip cut short fails the build')

    print(f'\nPLACE PACK BUILDER: {passed} checks passed')


if __name__ == '__main__':
    main()
