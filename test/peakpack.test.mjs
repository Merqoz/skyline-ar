// SkylineAR summit pack tests — reading our own static summit tiles: the
// index and its bitmap, which tiles a circle needs, gzip, the summits as the
// app's peaks, and what happens when the pack is missing, stale or broken.
// The fixture in test/fixtures/summit-pack was written by the real builder
// (summit-pack/test_build_pack.py --fixture …).
// Run from the project root:  node test/peakpack.test.mjs
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const P = await import('../js/peakpack.js');
const { SummitPack, PackError, readIndex, hasCell, cellsForCircle, tileText, tilePeaks, PACK_FORMAT } = P;
const { haversine } = await import('../js/geo.js');

let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓', msg); };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`);
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };

const ROOT = new URL('./fixtures/summit-pack/', import.meta.url);
const BASE = 'https://me.example/summits/peaks/v1/';

/** A stand-in for fetch that serves the fixture (and anything `extra` says), and counts what was asked. */
function server({ extra = {}, down = false } = {}) {
  const asked = [];
  const fetchImpl = async (url, opts = {}) => {
    asked.push(url.replace(BASE, ''));
    if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('aborted', 'AbortError');
    if (down) throw new TypeError('Failed to fetch');
    const rel = url.replace(BASE, '');
    if (rel in extra) {
      const x = typeof extra[rel] === 'function' ? await extra[rel](opts) : extra[rel];
      return x;
    }
    try {
      const bytes = await readFile(new URL(`peaks/v1/${rel}`, ROOT));
      return { ok: true, status: 200, json: async () => JSON.parse(bytes.toString('utf8')), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
    } catch {
      return { ok: false, status: 404, json: async () => { throw new SyntaxError('not json'); }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
  };
  return { fetchImpl, asked };
}
const resp = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  arrayBuffer: async () => { const b = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
const gzResp = (obj) => { const b = gzipSync(Buffer.from(JSON.stringify(obj))); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };

const ixJson = JSON.parse(await readFile(new URL('peaks/v1/index.json', ROOT), 'utf8'));

console.log('readIndex — is it a pack this app reads?');
{
  const ix = readIndex(ixJson);
  eq([ix.format, ix.v, ix.cell, ix.rows, ix.cols, ix.count], [PACK_FORMAT, 1, 1, 180, 360, 10], 'the fixture’s index reads');
  ok(hasCell(ix, 152, 187) && hasCell(ix, 73, 359) && !hasCell(ix, 152, 186), 'its bitmap says which tiles exist');
  const err = (j) => { try { readIndex(j); return null; } catch (e) { return e; } };
  eq(err({ hello: 'world' })?.kind, 'absent', 'something else at the address: no pack there');
  eq(err({ ...ixJson, v: 2 })?.kind, 'failed', 'a newer version: not read');
  eq(err({ ...ixJson, rows: 7 })?.kind, 'failed', 'a grid that does not add up: not read');
  eq(err({ ...ixJson, cells: 'AAAA' })?.kind, 'failed', 'a bitmap cut short: not read');
}

console.log('cellsForCircle — which tiles a circle needs');
{
  const full = { cell: 1, rows: 180, cols: 360, bits: new Uint8Array(180 * 360 / 8).fill(255) };
  const cells = cellsForCircle(full, 62.5, 7.95, 90000);
  const rows = [...new Set(cells.map(c => c[0]))].sort((a, b) => a - b);
  eq(rows, [151, 152, 153], '90 km around 62.5°N: three rows of 1° cells');
  ok(cells.length >= 9 && cells.length <= 15, `about a dozen tiles (${cells.length})`);
  // every cell taken has a point within the radius; the corners that do not are left out
  const nearest = ([r, c]) => {
    const s = -90 + r, w = -180 + c, la = Math.min(s + 1, Math.max(s, 62.5)), lo = Math.min(w + 1, Math.max(w, 7.95));
    return haversine(62.5, 7.95, la, lo);
  };
  ok(cells.every(c => nearest(c) <= 91000), 'every tile taken reaches into the circle');
  const all = [];
  for (let r = 150; r <= 154; r++) for (let c = 183; c <= 193; c++) all.push([r, c]);
  const missed = all.filter(c => nearest(c) < 89000 && !cells.some(x => x[0] === c[0] && x[1] === c[1]));
  eq(missed, [], 'and none that reaches into it is missed');
  ok(!cells.some(([r, c]) => r === 153 && (c === 185 || c === 190)), 'far corners left out');

  const dl = cellsForCircle(full, -16.5, 179.8, 40000);
  ok(dl.some(c => c[1] === 359) && dl.some(c => c[1] === 0), 'across the date line: tiles from both ends of the row');
  const pole = cellsForCircle(full, 89.8, 10, 50000);
  eq(pole.filter(c => c[0] === 179).length, 360, 'at the pole: every tile of the top row');
  ok(pole.every(c => c[0] >= 179 - 1), 'and nothing further south than the circle');

  const ix = readIndex(ixJson);
  eq(cellsForCircle(ix, 62.5, 7.95, 90000), [[151, 187], [152, 187], [152, 188]], 'only tiles that exist are asked for');
}

console.log('tileText — gzip, or already unpacked by the server');
{
  const obj = { v: 1, peaks: [[1, 62, 7, { name: 'Å' }]] };
  eq(JSON.parse(await tileText(gzipSync(Buffer.from(JSON.stringify(obj))))), obj, 'gzip is undone');
  eq(JSON.parse(await tileText(Buffer.from(JSON.stringify(obj)))), obj, 'plain JSON is read as it is (a server that sent it unpacked)');
}

console.log('tilePeaks — rows into the app’s summits');
{
  const json = { v: 1, peaks: [
    [101, 62.5532, 7.7458, { name: 'Romsdalshornet', ele: '1550', wikidata: 'Q1636440', 'name:en': 'Romsdal Horn', prominence: '657' }],
    [102, 62.5001, 7.7069, { name: 'Trolltindene', ele: '1 788 m' }],
    [103, 62.5668, 7.95, { natural: 'hill', name: 'Nebbenes' }],
    [104, 62.25, 7.4, { natural: 'volcano', 'name:en': 'Smoky Top', 'name:de': 'Rauchgipfel' }],
    [109, -16.5, 179.99, { name: 'Far away' }],
    ['bad'], [110, 'x', 7, {}], [111, 62.5, 7.8, null],
  ] };
  const got = tilePeaks(json, { lat: 62.5, lon: 7.8, radius: 60000 });
  eq(got.map(p => [p.id, p.kind, p.name]), [[101, 'peak', 'Romsdalshornet'], [102, 'peak', 'Trolltindene'], [103, 'hill', 'Nebbenes'], [104, 'peak', 'Smoky Top']],
    'kinds and names as from Overpass; far and broken rows left out');
  eq([got[0].ele, got[1].ele], [1550, 1788], 'heights parsed as from Overpass');
  eq(got[0].tags, { wikidata: 'Q1636440', 'name:en': 'Romsdal Horn', prominence: 657 }, 'the card’s tags');
}

console.log('SummitPack — an area’s summits');
{
  const S = server();
  const pack = new SummitPack({ base: BASE, fetchImpl: S.fetchImpl });
  ok(pack.enabled, 'with an address, the pack is on');
  const ans = await pack.summits({ lat: 62.5, lon: 7.8, radius: 60000 });
  eq(ans.peaks.map(p => p.id), [101, 102, 103, 104, 107, 108, 114], 'the fixture’s summits around Åndalsnes, from three tiles');
  ok(ans.peaks.every(p => haversine(62.5, 7.8, p.lat, p.lon) <= 60000), 'all within the radius');
  eq([ans.packed, ans.withPlaces, ans.unnamed, ans.places.length, ans.radius], [true, false, false, 0, 60000], 'an answer like the servers’, without places');
  eq(ans.source, 'your summit pack (built 1 Dec 2026)', 'says where it came from, and how old it is');
  eq(S.asked, ['index.json', 't/151/187.json.gz', 't/152/187.json.gz', 't/152/188.json.gz'], 'the index, then only the tiles that exist');
  await pack.summits({ lat: 62.52, lon: 7.81, radius: 60000 });
  eq(S.asked.filter(u => u === 'index.json').length, 1, 'the index is read once, not per area');
  eq((await pack.summits({ lat: 62.5, lon: 7.8, radius: 250000 })).radius, 100000, 'the circle is capped at 100 km');
  eq(pack.state().status, 'ready', 'state: ready');
}

console.log('SummitPack — off, missing, broken');
{
  const off = new SummitPack({ base: '' });
  ok(!off.enabled, 'no address: off');
  eq((await caught(off.summits({ lat: 62, lon: 7, radius: 1000 })))?.kind, 'off', 'and says so');

  let t = 1e12;
  const S = server({ extra: { 'index.json': resp('<html>Not found</html>', 404) } });
  const missing = new SummitPack({ base: BASE, fetchImpl: S.fetchImpl, now: () => t });
  const e = await caught(missing.summits({ lat: 62.5, lon: 7.8, radius: 60000 }));
  ok(e instanceof PackError && e.kind === 'absent', `no pack at the address: absent (${e?.message})`);
  await caught(missing.summits({ lat: 62.5, lon: 7.8, radius: 60000 }));
  eq(S.asked.length, 1, 'not looked for again at once');
  t += 3600 * 1000 + 1;
  await caught(missing.summits({ lat: 62.5, lon: 7.8, radius: 60000 }));
  eq(S.asked.length, 2, 'looked for again after an hour');
  eq(missing.state().status, 'absent', 'state: absent');

  const html = new SummitPack({ base: BASE, fetchImpl: server({ extra: { 'index.json': resp('<!doctype html><p>app</p>') } }).fetchImpl });
  eq((await caught(html.summits({ lat: 62.5, lon: 7.8, radius: 60000 })))?.kind, 'absent', 'a web page where the index should be (a site that answers every path): absent');

  const down = new SummitPack({ base: BASE, fetchImpl: server({ down: true }).fetchImpl });
  const d = await caught(down.summits({ lat: 62.5, lon: 7.8, radius: 60000 }));
  ok(d?.kind === 'failed' && /could not be reached/.test(d.message), `offline: failed (${d?.message})`);

  const bad = new SummitPack({ base: BASE, fetchImpl: server({ extra: { 't/152/187.json.gz': resp('oops', 500) } }).fetchImpl });
  eq((await caught(bad.summits({ lat: 62.5, lon: 7.8, radius: 60000 })))?.kind, 'failed', 'a tile that fails: the area fails (the servers are asked instead)');

  const v2 = new SummitPack({ base: BASE, fetchImpl: server({ extra: { 't/152/187.json.gz': gzResp({ v: 2, peaks: [] }) } }).fetchImpl });
  eq((await caught(v2.summits({ lat: 62.5, lon: 7.8, radius: 60000 })))?.kind, 'failed', 'a tile of another version: failed');

  const plain = new SummitPack({ base: BASE, fetchImpl: server({ extra: { 't/152/187.json.gz': resp({ v: 1, cell: [152, 187], peaks: [[9, 62.5, 7.8, { name: 'Midt' }]] }) } }).fetchImpl });
  ok((await plain.summits({ lat: 62.5, lon: 7.8, radius: 60000 })).peaks.some(p => p.name === 'Midt'), 'a tile the server already unpacked is read too');
}

console.log('SummitPack — a new month’s pack while the old index is in hand');
{
  // The index (read earlier) promises 152/188; the new pack dropped it.
  const newIx = { ...ixJson, cells: (() => { const b = Buffer.from(ixJson.cells, 'base64'); const i = 152 * 360 + 188; b[i >> 3] &= ~(1 << (i & 7)); return b.toString('base64'); })() };
  let served = ixJson;
  const S = server({ extra: { 'index.json': () => resp(served), 't/152/188.json.gz': resp('gone', 404) } });
  const pack = new SummitPack({ base: BASE, fetchImpl: S.fetchImpl });
  await pack.index();
  served = newIx;
  const ans = await pack.summits({ lat: 62.5, lon: 7.8, radius: 60000 });
  ok(!ans.peaks.some(p => p.id === 108), 'a tile gone from the new pack: the index is read again, and the tile counted as empty');
  eq(S.asked.filter(u => u === 'index.json').length, 2, 'the index read once more');
  served = ixJson;
  const S2 = server({ extra: { 't/152/188.json.gz': resp('gone', 404) } });
  const pack2 = new SummitPack({ base: BASE, fetchImpl: S2.fetchImpl });
  eq((await caught(pack2.summits({ lat: 62.5, lon: 7.8, radius: 60000 })))?.kind, 'failed', 'a tile the fresh index still promises but is missing: failed');
}

console.log('SummitPack — cancelling');
{
  const ac = new AbortController();
  const S = server({ extra: { 't/151/187.json.gz': (opts) => new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(opts.signal.reason))) } });
  const pack = new SummitPack({ base: BASE, fetchImpl: S.fetchImpl });
  setTimeout(() => ac.abort(new DOMException('stop', 'AbortError')), 30);
  const e = await caught(pack.summits({ lat: 62.5, lon: 7.8, radius: 60000 }, { signal: ac.signal }));
  eq(e?.name, 'AbortError', 'a cancelled read ends with an AbortError');
}

console.log(`\nSUMMIT PACK READER: ${pass} checks passed`);
