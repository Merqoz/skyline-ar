// Browser tests: the app itself in headless Chromium, on made-up terrain and
// made-up names, with nothing fetched from the internet. They check what the
// module tests cannot reach: that main.js and the files it starts wire
// everything together — a session starts, names arrive, the crosshair tag
// and the card work, and leaving and starting again leaves the controls as
// they were.
//
//   npm run test:browser
//
// Needs Playwright and its Chromium once: npm install, then
// npx playwright install chromium. PLAYWRIGHT=<path to playwright/index.js>
// uses a copy installed elsewhere.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';
import { terrariumTile, height, COAST, coastAt, coastTile } from './terrain.mjs';
import { writeTile, toTileUnits } from '../mvt-write.mjs';
import { writeCameraPicture } from './camera-picture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pw = await import(process.env.PLAYWRIGHT ?? 'playwright');
const { chromium } = pw.default ?? pw;

let pass = 0;
const ok = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  pass++;
  console.log(`  ✓ ${what}`);
};
const eq = (a, b, what) => ok(a === b, `${what} (got ${JSON.stringify(a)})`);

// Where the tests stand: on the synthetic fjord, at sea level.
const VIEW = { lat: 62.5660, lon: 7.9500 };

// NOAA's aurora forecast, standing in: a band of 70 % between 66° and 70° N, all the way round, for a January night
// (21:10 UTC) long past — so it shows only where a check sets the time shown to then.
const OVATION = (() => {
  const coordinates = [];
  for (let lon = 0; lon < 360; lon++) for (let lat = -90; lat <= 90; lat++) coordinates.push([lon, lat, lat >= 66 && lat <= 70 ? 70 : lat >= 65 && lat <= 71 ? 25 : 0]);
  return { 'Observation Time': '2025-01-15T20:35:00Z', 'Forecast Time': '2025-01-15T21:10:00Z', 'Data Format': '[Longitude, Latitude, Aurora]', coordinates };
})();

/** The pixels of a PNG screenshot (8-bit RGB or RGBA): { w, h, at(x, y) → [r, g, b] }. */
function pngPixels(buf) {
  let p = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; }
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0, b = y > 0 ? out[row - stride + x] : 0, c = x >= bpp && y > 0 ? out[row - stride + x - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      out[row + x] = (src[x] + pred) & 255;
    }
  }
  return { w, h, at: (x, y) => [out[y * stride + x * bpp], out[y * stride + x * bpp + 1], out[y * stride + x * bpp + 2]] };
}

// The point of the skyline seen from VIEW in a direction: a summit put there
// is in plain view, whatever the roughness of the terrain in between.
function skylinePoint(az, maxD = 30000) {
  const R = 6371000, k = Math.PI / 180, eye = height(VIEW.lat, VIEW.lon) + 2;
  let best = null;
  for (let d = 300; d < maxD; d += 40) {
    const dr = d / R, b = az * k, p1 = VIEW.lat * k, l1 = VIEW.lon * k;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
    const lat = p2 / k, lon = l2 / k, h = height(lat, lon);
    const ang = Math.atan2(h - eye - (d * d) / (2 * R), d);
    if (!best || ang > best.ang) best = { lat, lon, h, ang };
  }
  return best;
}

// Four summits on that skyline and a town on the fjord, as a name server
// would send them.
const summit = (id, name, az) => {
  const s = skylinePoint(az);
  return { type: 'node', id, lat: +s.lat.toFixed(6), lon: +s.lon.toFixed(6), tags: { natural: 'peak', name, ele: String(Math.round(s.h + 25)) } };
};
const NAMES = {
  elements: [
    summit(1, 'Storhornet', 80),
    summit(2, 'Vesletind', 160),
    summit(3, 'Kvitnosi', 250),
    summit(4, 'Breakslen', 330),
    { type: 'node', id: 6, lat: 62.567, lon: 7.690, tags: { place: 'town', name: 'Fjordvik', population: '2300' } },
  ],
};

const site = await serve(ROOT);
// A camera, granted without asking (the camera view's tests). It films a
// made-up mountain view (camera-picture.mjs) rather than Chromium's own green
// test picture, so a screenshot of the camera view looks like one.
const cameraFile = await writeCameraPicture(path.join(os.tmpdir(), 'skylinear-test-camera.y4m'));
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  `--use-file-for-fake-video-capture=${cameraFile}`] });
const errors = [];

// Kartverket's two services, standing in: 120 municipalities in a grid
// around the view, and three mountain names on its skyline.
const MUNI_BOXES = [];
for (let r = 0; r < 12; r++) {
  for (let c = 0; c < 10; c++) MUNI_BOXES.push({ knr: String(5000 + r * 10 + c), box: [62.0 + r * 0.1, 7.0 + c * 0.2, 62.1 + r * 0.1, 7.2 + c * 0.2] });
}
// …three mountain names on the skyline, a town on it and a lake in front of it.
const KV_PLACES = [
  ['Kvasstinden', 'fjell', 'Fjell', 80, 801], ['Breidtoppen', 'topp', 'Topp', 160, 802], ['Svartnebba', 'høyde', 'Høyde', 250, 803],
  ['Kvitvik', 'tettsted', 'Tettsted', 40, 804], ['Djupvatnet', 'innsjø', 'Innsjø', 300, 805, 12000],
].map(([name, code, type, az, no, maxD]) => {
  const s = skylinePoint(az, maxD);
  return { code, item: { stedsnummer: no, navneobjekttype: type, stedstatus: 'aktiv', representasjonspunkt: { nord: +s.lat.toFixed(5), 'øst': +s.lon.toFixed(5) },
    stedsnavn: [{ skrivemåte: name, navnestatus: 'hovednavn', skrivemåtestatus: 'godkjent og prioritert', språk: 'Norsk' }] } };
});
// A trail along the crests you see to the east, a road over those to the
// south-west — as the open vector map's tiles carry them: each in the tile
// of its first point, at both zooms the app asks for.
const WAY_FEATURES = [
  { props: { class: 'path', subclass: 'path', name: 'Eggstien' }, pts: [100, 110, 120, 130, 140].map(az => skylinePoint(az, 2500)) },
  { props: { class: 'secondary' }, pts: [200, 210, 220, 230].map(az => skylinePoint(az, 6000)) },
];
const tileOf = ({ lat, lon }, z) => {
  const n = 2 ** z, s = Math.sin((lat * Math.PI) / 180);
  return [Math.floor(((lon + 180) / 360) * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
};
const inBox = (p, [s, w, n, e]) => p.representasjonspunkt.nord >= s && p.representasjonspunkt.nord < n && p.representasjonspunkt['øst'] >= w && p.representasjonspunkt['øst'] < e;
const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

/**
 * A page of the app. names: 'ok' — the name server answers; 'busy' — it
 * says 429. kv: 'ok' — Kartverket's services answer; 'down' — they cannot
 * be reached. `asked` counts what was asked where. `terrain`, `view` and
 * `overpass` put the page somewhere else: its tiles, where it stands, and
 * what the name server says there.
 */
async function openApp({ names = 'ok', kv = 'ok', terrain = terrariumTile, view = VIEW, overpass = NAMES, camera = false } = {}) {
  const asked = { overpass: 0, kommuner: 0, sted: 0, tilejson: 0, tiles: 0, aurora: 0 };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', timezoneId: 'Europe/Oslo',
    ...(camera ? { permissions: ['camera', 'geolocation', 'accelerometer', 'gyroscope', 'magnetometer'], geolocation: { latitude: view.lat, longitude: view.lon, accuracy: 8 } } : {}) });
  // Nothing leaves the machine (routes added later are tried first).
  await ctx.route((url) => !url.href.startsWith(site.url), (r) => r.abort());
  await ctx.route('**/terrarium/**', (r) => {
    const [, z, x, y] = /terrarium\/(\d+)\/(\d+)\/(\d+)/.exec(r.request().url());
    return r.fulfill({ status: 200, contentType: 'image/png', body: terrain(+z, +x, +y) });
  });
  await ctx.route('**/api/interpreter', (r) => {
    asked.overpass++;
    return names === 'busy'
      ? r.fulfill({ status: 429, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'busy' })
      : r.fulfill(json(overpass));
  });
  if (kv === 'ok') await ctx.route('https://api.kartverket.no/kommuneinfo/v1/fylkerkommuner*', (r) => {
    asked.kommuner++;
    return r.fulfill(json([{ fylkesnummer: '15', kommuner: MUNI_BOXES.map(m => ({ kommunenummer: m.knr,
      avgrensningsboks: { type: 'Polygon', coordinates: [[[m.box[1], m.box[0]], [m.box[1], m.box[2]], [m.box[3], m.box[2]], [m.box[3], m.box[0]], [m.box[1], m.box[0]]]] } })) }]));
  });
  if (kv === 'ok') await ctx.route('https://api.kartverket.no/stedsnavn/v1/sted*', (r) => {
    asked.sted++;
    const u = new URL(r.request().url());
    const boxes = u.searchParams.getAll('knr').map(k => MUNI_BOXES.find(m => m.knr === k)?.box).filter(Boolean);
    const kinds = new Set(u.searchParams.getAll('navneobjekttype'));
    const hits = KV_PLACES.filter(p => kinds.has(p.code) && boxes.some(b => inBox(p.item, b))).map(p => p.item);
    return r.fulfill(json({ metadata: { totaltAntallTreff: hits.length, side: 1, treffPerSide: 500 }, navn: hits }));
  });
  await ctx.route('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json', (r) => {
    asked.aurora++;
    return r.fulfill(json(OVATION));
  });
  await ctx.route('https://tiles.openfreemap.org/planet', (r) => {
    asked.tilejson++;
    return r.fulfill(json({ tiles: ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'], maxzoom: 14 }));
  });
  await ctx.route('https://tiles.openfreemap.org/planet/test/**', (r) => {
    asked.tiles++;
    const [z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(r.request().url()).slice(1).map(Number);
    const feats = WAY_FEATURES.filter(f => { const [tx, ty] = tileOf(f.pts[0], z); return tx === x && ty === y; })
      .map(f => ({ props: f.props, parts: [f.pts.map(q => toTileUnits(q.lat, q.lon, { z, x, y }))] }));
    return r.fulfill({ status: 200, contentType: 'application/x-protobuf', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(writeTile({ transportation: feats })) });
  });
  const page = await ctx.newPage();
  page.asked = asked;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${site.url}/?debug=1&lat=${view.lat}&lon=${view.lon}`, { waitUntil: 'load' });
  return page;
}

const inApp = (page, fn, arg) => page.evaluate(fn, arg);
const hudUp = (page) => page.waitForFunction(() => !document.getElementById('hud').classList.contains('hidden'), null, { timeout: 60000 });
const cardOpen = (page) => inApp(page, () => !document.getElementById('detailSheet').classList.contains('hidden'));
const setView = (page, heading, pitch) => inApp(page, ([h, p]) => {
  const t = window.__skylinear.app.tracker; t.heading = h; t.pitch = p;
}, [heading, pitch]);
const tagShown = (page) => inApp(page, () => !document.getElementById('peek').classList.contains('hidden'));
/** A tap on the view, at the crosshair: asks for the tag of what it rests on. */
const tapView = (page) => page.mouse.click(390 / 2, 844 / 2);
const waitTag = (page, text = '') => page.waitForFunction((t) => {
  const e = document.getElementById('peek');
  return !e.classList.contains('hidden') && e.innerText.includes(t);
}, text, { timeout: 10000 });
/**
 * The card of what the crosshair rests on, as you would get it: with the tag
 * switched off a tap opens it; with it on, the tag stands there by itself
 * (naming `name`), and a tap on the tag opens it.
 */
const openAimedCard = async (page, name = '') => {
  if (await inApp(page, () => window.__skylinear.settings.showTag)) {
    await waitTag(page, name);
    const t = await tagBox(page);
    await page.mouse.click(t.x + t.w / 2, t.y + t.h / 2);
  } else {
    await tapView(page);
  }
  await page.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
};
const tagBox = (page) => inApp(page, () => {
  const e = document.getElementById('peek');
  if (e.classList.contains('hidden')) return null;
  const b = e.getBoundingClientRect();
  return { x: b.x, y: b.y, w: b.width, h: b.height, side: e.dataset.side, text: e.innerText.replace(/\s+/g, ' ').trim() };
});

try {
  // Kartverket comes first, but here it cannot be reached: OpenStreetMap's names instead.
  const page = await openApp({ kv: 'down' });

  console.log('starting the 3D view');
  await page.click('#btnVirtual');
  await hudUp(page);
  ok(true, 'the 3D view starts');
  await page.waitForFunction(() => document.getElementById('photo').classList.contains('on'), null, { timeout: 30000 });
  ok(await inApp(page, () => !document.getElementById('chkPhoto')), 'photo-like, with no plain look left to switch to');

  const W = 390, H = 844;                       // the phone the tests hold
  console.log('the compass at the top');
  const cmp = await inApp(page, () => {
    const r = document.getElementById('statusPill').getBoundingClientRect();
    const x = document.getElementById('btnExit').getBoundingClientRect(), t = document.querySelector('.rail.tools').getBoundingClientRect();
    return { mid: r.left + r.width / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right, exitLeft: x.left, toolsLeft: t.left,
      style: document.getElementById('statusPill').dataset.style, drawn: document.getElementById('compassTape').width > 0,
      sub: document.getElementById('roSub').textContent };
  });
  ok(Math.abs(cmp.mid - W / 2) < 1 && cmp.top < 24, `it stands at the top, in the middle (${Math.round(cmp.left)}–${Math.round(cmp.right)} px)`);
  ok(cmp.right < cmp.exitLeft && cmp.right < cmp.toolsLeft && cmp.left > 50, 'clear of ✕ and the buttons on the right');
  ok(cmp.style === 'tape' && cmp.drawn && /ground/.test(cmp.sub) && /tilt/.test(cmp.sub), `the tape, as in the example, with the card’s line under it (“${cmp.sub}”)`);
  const tried = [];
  for (let k = 0; k < 4; k++) {
    await page.click('#statusPill');
    await page.waitForTimeout(150);
    tried.push(await inApp(page, () => document.getElementById('statusPill').dataset.style));
  }
  ok(tried.join() === 'glass,big,arc,tape', `a tap on it tries the next style: ${tried.join(' → ')}`);
  ok(await inApp(page, () => document.getElementById('detailSheet').classList.contains('hidden') && window.__skylinear.settings.compassStyle === 'tape'),
    'and opens no card behind it');
  await page.waitForFunction(() => (window.__skylinear.renderer.peaks?.length ?? 0) > 0, null, { timeout: 30000 });
  ok(true, 'with Kartverket out of reach, summits from the name server are drawn');
  const status = await inApp(page, () => document.getElementById('peakStatus').textContent);
  ok(/named summits/.test(status) && /could not be asked \(.+\), so the names are OpenStreetMap’s/.test(status),
    `Settings → Names says where they came from, and why ("${status.slice(0, 60)}…")`);

  console.log('the northern lights in the 3D view');
  // NOAA's forecast (above: a band 400–800 km north): the time shown set to its January night, the view north
  await setView(page, 0, 7);
  await inApp(page, () => {
    const S = window.__skylinear;
    S.app.sunTime = new Date('2025-01-15T12:00:00Z');
    S.ui.onTimeScrubbed(22 * 60 + 10);          // 22:10 in Oslo, 21:10 UTC
  });
  const aur = await page.waitForFunction(() => {
    const S = window.__skylinear, a = S.renderer.aurora, sp = S.renderer.auroraSpot;
    return a?.summary?.shown && sp ? { az: a.summary.peak.az, el: a.summary.peak.el, p: a.summary.peak.p, dKm: a.summary.peak.dKm, spot: sp, gain: S.renderer.auroraGain(),
      status: document.getElementById('auroraStatus').textContent, from: S.aurora.hooks.state.data?.from } : false;
  }, null, { timeout: 25000 }).then(h => h.jsonValue()).catch(() => null);
  ok(aur && Math.abs(((aur.az + 540) % 360) - 180) <= 2 && aur.el > 2 && aur.el < 20 && aur.p === 70 && aur.gain > 0.9 && aur.from === 'noaa' && page.asked.aurora >= 1,
    `NOAA’s forecast fetched: the band stands low in the northern sky, named “Aurora 70 %” due north (${aur?.az}°), ${aur?.el}° up, ${aur?.dKm} km off — and Settings says “${aur?.status}”`);
  // the glow itself, in the photo-like sky: the same view with the layer on and off, beside its name (clear of it)
  const box = aur ? { x: Math.round(aur.spot.x + 62), y: Math.max(0, Math.round(aur.spot.y - 60)), width: 56, height: 66 } : null;
  const greenIn = async () => {
    const px = pngPixels(await page.screenshot({ clip: box }));
    let g = 0, r = 0, n = 0;
    for (let y = 0; y < px.h; y += 2) for (let x = 0; x < px.w; x += 2) { const c = px.at(x, y); r += c[0]; g += c[1]; n++; }
    return { g: g / n, r: r / n };
  };
  const lit = aur ? await greenIn() : null;
  await inApp(page, () => { const S = window.__skylinear; S.settings.showAurora = false; S.aurora.update(); });
  await page.waitForTimeout(500);
  const unlit = aur ? await greenIn() : null;
  const offState = await inApp(page, () => ({ a: window.__skylinear.renderer.aurora, spot: window.__skylinear.renderer.auroraSpot }));
  ok(lit && unlit && lit.g - unlit.g > 6 && lit.g - unlit.g > 2 * (lit.r - unlit.r) && offState.a === null && offState.spot === null,
    `drawn in the sky behind the terrain, green: the sky round it ${lit?.g.toFixed(0)} green with it, ${unlit?.g.toFixed(0)} without (red ${lit?.r.toFixed(0)}/${unlit?.r.toFixed(0)}); switched off, gone`);
  await inApp(page, () => { const S = window.__skylinear; S.settings.showAurora = true; S.aurora.update({ force: true }); });
  // looking south, a note at the edge points the way
  await setView(page, 180, 7);
  const edge = await page.waitForFunction(() => {
    const S = window.__skylinear;
    return S.renderer.auroraEdge && !S.renderer.auroraSpot ? { x: S.renderer.auroraEdge.x, y: S.renderer.auroraEdge.y, t: S.renderer.auroraEdge.title, d: S.renderer.auroraEdge.distText } : false;
  }, null, { timeout: 10000 }).then(h => h.jsonValue()).catch(() => null);
  ok(edge && edge.t === 'Aurora' && edge.d === '70 %', `looking south, a note at the edge points the way: “${edge?.t} ${edge?.d}” (at ${edge?.x?.toFixed(0)}, ${edge?.y?.toFixed(0)})`);
  // daylight: none (the same forecast, the time shown at noon of that day)
  await inApp(page, () => window.__skylinear.ui.onTimeScrubbed(12 * 60));
  await page.waitForTimeout(400);
  const noon = await inApp(page, () => ({ gain: window.__skylinear.renderer.auroraGain(), edge: window.__skylinear.renderer.auroraEdge }));
  ok(noon.gain === 0 && !noon.edge, 'at noon — ten hours from the forecast, and light — nothing is drawn or named');
  await inApp(page, () => window.__skylinear.ui.onSunNow());

  console.log('the crosshair on the skyline');
  // The tag waits until the view has settled after the start.
  await page.waitForFunction(() => performance.now() > window.__skylinear.app.cardArmedAt + 200, null, { timeout: 10000 });
  await setView(page, 20, 0);
  await page.waitForTimeout(600);
  const sky = await inApp(page, () => window.__skylinear.app.lastResult.center);
  await setView(page, 20, sky.angle);
  await page.waitForFunction(() => ['ridge', 'water'].includes(window.__skylinear.renderer.aimTone), null, { timeout: 10000 });
  await page.waitForTimeout(600);
  ok(!(await tagShown(page)), 'resting on the skyline, the ring turns blue, and no tag shows');
  ok(await inApp(page, () => document.getElementById('btnTag').getAttribute('aria-pressed') === 'false'), 'the tag starts off: its button says so');
  await tapView(page);
  await page.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  ok(/Skyline ridge|Sea horizon/.test(await inApp(page, () => document.getElementById('dtName').textContent)) && !(await tagShown(page)),
    'with the tag off, a tap opens the full card at once');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // The tag switched on: it names what the crosshair rests on by itself.
  await page.click('#btnTag');
  ok(await inApp(page, () => window.__skylinear.settings.showTag && document.getElementById('btnTag').getAttribute('aria-pressed') === 'true'),
    'the tag button switches it on');
  await setView(page, 20, sky.angle + 0.01);
  await waitTag(page);
  const tag = await tagBox(page);
  ok(true, 'and the tag stands beside the crosshair without a tap');
  ok(/Skyline ridge|Sea horizon/.test(tag.text), `a tag says what it is on ("${tag.text}")`);
  const tone = await inApp(page, () => window.__skylinear.renderer.aimTone);
  ok(tone === 'ridge' || tone === 'water', `and the ring turns blue (${tone})`);
  ok(tag.side === 'r' ? tag.x > W / 2 + 10 : tag.x + tag.w < W / 2 - 10, `the tag sits beside the ring, not on it (side ${tag.side})`);
  ok(tag.y < H / 2 && tag.y + tag.h > H / 2, 'level with it');
  const zone = await inApp(page, async () => {
    const v = document.getElementById('view').getBoundingClientRect();
    const z = (await import('./js/renderer.js')).aimZone(v.width, v.height, true);
    return { ...z, x: z.x + v.left, y: z.y + v.top };
  });
  ok(tag.x >= zone.x && tag.x + tag.w <= zone.x + zone.w && tag.y >= zone.y && tag.y + tag.h <= zone.y + zone.h,
    `and inside the room the side notes leave for it (${Math.round(tag.y)}–${Math.round(tag.y + tag.h)} within ${Math.round(zone.y)}–${Math.round(zone.y + zone.h)})`);
  await page.waitForTimeout(500);
  await tapView(page);
  await page.waitForTimeout(300);
  ok(!(await tagShown(page)), 'a tap on open landscape puts it away');
  await page.waitForTimeout(500);
  await tapView(page);
  await waitTag(page);
  ok(true, 'and the next brings it back');

  await page.mouse.click(tag.x + tag.w / 2, tag.y + tag.h / 2);
  await page.waitForTimeout(800);
  ok(await cardOpen(page), 'a tap on the tag opens the full card');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  ok(!(await cardOpen(page)), 'Escape closes it');

  await setView(page, 20, sky.angle);
  await page.waitForTimeout(800);
  await setView(page, 100, sky.angle + 25);                 // look away at the sky…
  await page.waitForTimeout(1600);
  ok(!(await tagShown(page)), 'looking away at the empty sky, the tag goes');
  await setView(page, 20, sky.angle);                       // …and back
  await waitTag(page);
  ok(true, 'looked away and back, the tag comes back by itself');
  const t2 = await tagBox(page);
  const before = await inApp(page, () => window.__skylinear.app.tracker.heading);
  await page.mouse.move(t2.x + t2.w / 2, t2.y + t2.h / 2);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) { await page.mouse.move(t2.x + t2.w / 2 + k * 12, t2.y + t2.h / 2); await page.waitForTimeout(16); }
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after = await inApp(page, () => window.__skylinear.app.tracker.heading);
  ok(Math.abs(after - before) > 2, `a drag that starts on the tag turns the view (${before.toFixed(1)}° → ${after.toFixed(1)}°)`);
  ok(!(await cardOpen(page)), 'and opens no card');

  console.log('a summit under the crosshair');
  const peak = await inApp(page, () => {
    const p = window.__skylinear.renderer.peaks.find((q) => q.name && q.status !== 'hidden');
    return p ? { az: p.az, angle: p.angle, name: p.name } : null;
  });
  ok(!!peak, `a named summit is in view (${peak?.name})`);
  await setView(page, peak.az, peak.angle);
  await page.waitForFunction(() => window.__skylinear.renderer.aimTone === 'peak', null, { timeout: 10000 });
  ok(true, 'the crosshair on it: the ring takes the summit colour');
  await waitTag(page, peak.name);
  ok(true, 'and, the tag on, its tag names it without a tap');
  const pt = await tagBox(page);
  await page.mouse.click(pt.x + pt.w / 2, pt.y + pt.h / 2);
  await page.waitForTimeout(800);
  const card = await inApp(page, () => ({ name: document.getElementById('dtName').textContent, ele: document.getElementById('dtEle').textContent }));
  ok(card.name.includes(peak.name), `its card opens (${card.name})`);
  ok(/\d/.test(card.ele), `with its height (${card.ele.replace(/\s+/g, ' ').trim()})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  console.log('side notes: names out of view, on their own button');
  ok(await inApp(page, () => !window.__skylinear.settings.showNameEdges && !window.__skylinear.settings.showTrafficEdges &&
     document.getElementById('btnNameNotes').getAttribute('aria-pressed') === 'false'), 'side notes start off, for names and for planes and ships alike');
  eq(await inApp(page, () => window.__skylinear.app.lastResult.nameEdgeHits.length), 0, 'none are drawn');
  await page.click('#btnNameNotes');
  await page.waitForFunction(() => (window.__skylinear.app.lastResult?.nameEdgeHits?.length ?? 0) > 0, null, { timeout: 10000 });
  const chips = await inApp(page, () => window.__skylinear.app.lastResult.nameEdgeHits.map(h => ({ kind: h.kind, title: h.title, x: h.x, y: h.y, az: h.az, rect: h.rect })));
  ok(chips.length > 0 && chips.length <= 6, `the button switches them on: ${chips.map(c => c.title).join(', ')}`);
  const tagNow = await tagBox(page);
  ok(!!tagNow && chips.every(({ rect: a }) => a.x + a.w <= tagNow.x || tagNow.x + tagNow.w <= a.x || a.y + a.h <= tagNow.y || tagNow.y + tagNow.h <= a.y),
    `none lies under the tag beside the crosshair (“${tagNow?.text}”)`);
  ok(await inApp(page, () => window.__skylinear.settings.showNameEdges && document.getElementById('chkNameEdges').checked), 'and its switch in Settings follows');
  const chip = chips[0];
  await page.mouse.click(chip.x, chip.y);
  await page.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  const chipCard = await inApp(page, () => document.getElementById('dtName').textContent);
  ok(chipCard.includes(chip.title.replace('…', '')), `a tap on one opens its card (${chip.title}: “${chipCard}”)`);
  await page.waitForTimeout(700);
  const off = await inApp(page, (az) => Math.abs(((window.__skylinear.app.tracker.heading - az + 540) % 360) - 180), chip.az);
  ok(off < 15, `and in 3D the view swings round to it (${off.toFixed(1)}° off)`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.click('#btnNameNotes');
  await page.waitForFunction(() => window.__skylinear.app.lastResult?.nameEdgeHits?.length === 0, null, { timeout: 10000 });
  ok(true, 'a second tap switches them off');

  console.log('the sun');
  const bar = await inApp(page, () => ({ full: document.getElementById('sunBar').classList.contains('full'),
    bar: document.getElementById('sunBar').clientWidth, strip: document.getElementById('sunStrip').getBoundingClientRect().width }));
  ok(!bar.full && bar.strip > bar.bar * 2, `on a phone the day is a strip wider than its bar (${Math.round(bar.strip)} px in ${bar.bar}), to scroll`);
  await inApp(page, () => { document.querySelector('.sun-day').scrollLeft = (13 / 24) * document.getElementById('sunStrip').getBoundingClientRect().width; });
  await page.waitForFunction(() => document.getElementById('sunClock').textContent === '13:00', null, { timeout: 5000 });
  ok(true, 'scrolled along to one o’clock, the clock over the handle says 13:00');
  const clock0 = await inApp(page, () => document.getElementById('sunClock').textContent);
  await inApp(page, () => {
    const r = document.getElementById('rngTime');
    r.value = String((Number(r.value) + 360) % 1440);
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  const clock1 = await inApp(page, () => document.getElementById('sunClock').textContent);
  ok(clock0 !== clock1, `the time slider moves the clock (${clock0} → ${clock1})`);
  await page.click('#btnSunNow');
  await page.waitForTimeout(300);
  ok(await inApp(page, () => window.__skylinear.app.sunTime === null), '"now" goes back to the real time');
  const back = await inApp(page, () => {
    const d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    return Math.abs(document.querySelector('.sun-day').scrollLeft - (m / 1440) * document.getElementById('sunStrip').getBoundingClientRect().width);
  });
  ok(back < 4, `and the strip rolls back to it (${back.toFixed(1)} px off)`);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => document.getElementById('sunBar').classList.contains('full'), null, { timeout: 5000 });
  const wide = await page.locator('#sunBar').boundingBox();
  await page.mouse.click(wide.x + 1 + (wide.width - 2) * 0.75, wide.y + 50);
  await page.waitForFunction(() => /^(17:55|18:00|18:05)$/.test(document.getElementById('sunClock').textContent), null, { timeout: 5000 });
  const hd = await inApp(page, () => ({ left: parseFloat(document.querySelector('.sun-handle').style.left), w: document.getElementById('sunBar').clientWidth,
    date: document.getElementById('sunDate').textContent }));
  ok(Math.abs(hd.left / hd.w - 0.75) < 0.01 && hd.date.length > 6,
    `on a wide screen the whole day is laid out: a click at six in the evening sets it, the handle there, the date beside it (“${hd.date}”)`);
  await page.click('#btnSunNow');
  await page.setViewportSize({ width: W, height: H });
  await page.waitForFunction(() => !document.getElementById('sunBar').classList.contains('full'), null, { timeout: 5000 });
  await page.waitForTimeout(600);

  console.log('the timeline’s four looks');
  const look = () => inApp(page, () => {
    const b = document.getElementById('sunBar'), hd = document.querySelector('.sun-handle');
    const toasts = [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent);
    return { style: b.dataset.style, h: Math.round(b.getBoundingClientRect().height), toast: toasts.at(-1) ?? '',
      sunY: parseFloat(hd.style.getPropertyValue('--sun-y')), dot: getComputedStyle(hd, '::after').display !== 'none' && getComputedStyle(hd, '::after').content !== 'none',
      saved: window.__skylinear.settings.dayStyle, label: document.getElementById('btnDayStyle').getAttribute('aria-label'),
      strip: document.getElementById('sunStrip').getBoundingClientRect().height };
  });
  ok((await look()).style === 'sky', 'it starts as Sky, as before');
  const looks = [];
  for (let k = 0; k < 4; k++) {
    await page.click('#btnDayStyle');
    await page.waitForTimeout(250);
    looks.push(await look());
  }
  ok(looks.map(l => l.style).join() === 'ridges,light,slim,sky' && looks.every(l => l.saved === l.style),
    `the button at its right tries the next look, and it is kept: ${looks.map(l => l.style).join(' → ')}`);
  ok(/^Timeline 2 of 4: Ridges/.test(looks[0].toast) && /^Timeline 4 of 4: Slim/.test(looks[2].toast) && /Light/.test(looks[1].label),
    `each says which it is (“${looks[0].toast}”), and the button’s name follows`);
  const [lkRidges, , lkSlim, lkSky] = looks;
  ok(lkRidges.dot && lkRidges.sunY >= -4 && lkRidges.sunY <= 38 && !lkSky.dot,
    `Ridges: the sun rides the handle at its height now (${lkRidges.sunY}px down it); the other looks keep the plain handle`);
  ok(lkSlim.h < 50 && lkSlim.strip === 48 && lkRidges.h === lkSky.h && lkSky.h >= 74, `Slim is lower (${lkSlim.h} px against ${lkSky.h}); the others keep the size`);
  await page.click('#btnSettings');
  await page.waitForTimeout(300);
  ok(await inApp(page, () => document.getElementById('selDayStyle').value === 'sky'), 'Settings → On screen shows the look in use');
  await page.click('#selDayStyle button[data-v="light"]');
  await page.waitForTimeout(250);
  ok((await look()).style === 'light', 'and choosing Light there changes the timeline');
  await page.click('#btnCloseSettings');
  await page.waitForTimeout(300);
  await inApp(page, () => { document.querySelector('.sun-day').scrollLeft = (20 / 24) * document.getElementById('sunStrip').getBoundingClientRect().width; });
  await page.waitForFunction(() => document.getElementById('sunClock').textContent === '20:00', null, { timeout: 5000 });
  ok(true, 'it scrolls to a time in another look just the same (20:00)');
  await page.click('#btnSunNow');
  await inApp(page, () => window.__skylinear.ui.onDayStyle('sky'));
  await page.waitForTimeout(300);

  console.log('your own point');
  await setView(page, 20, sky.angle - 4);             // the crosshair on the slope below the skyline
  await page.waitForTimeout(600);
  await page.click('#btnAddPoi');
  ok(await inApp(page, () => window.__skylinear.app.placing), '+ arms the crosshair for a new point');
  await page.mouse.click(W / 2, H / 2);
  await page.waitForSelector('#poiSheet:not(.hidden)', { timeout: 10000 });
  ok(true, 'a tap on the terrain opens the new point');
  await page.fill('#poiTitle', 'Test camp');
  await page.click('#btnPoiSave');
  await page.waitForFunction(() => /1/.test(document.getElementById('poiCount').textContent), null, { timeout: 10000 });
  ok(true, 'saving it counts it among your points');

  console.log('Settings');
  await page.click('#btnSettings');
  await page.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  const labels0 = await inApp(page, () => window.__skylinear.settings.showLabels);
  await page.click('#chkLabels');
  ok((await inApp(page, () => window.__skylinear.settings.showLabels)) === !labels0, 'a switch in Settings changes the setting');
  await page.click('#chkLabels');
  const tops = await inApp(page, () => ({
    every: document.getElementById('chkEveryTop')?.checked, unnamed: !!document.getElementById('chkUnnamed'),
    water: ['chkIslands', 'chkFjords', 'chkSounds', 'chkLakes', 'chkCoast'].map(id => document.getElementById(id)?.checked),
  }));
  ok(tops.every === false && !tops.unnamed, '“Every small top” is there, off: crowds of small tops are named once');
  ok(tops.water.every(v => v === true), 'islands, fjords, sounds, lakes, bays and headlands each have a switch of their own, on');
  await page.click('#chkHills');
  ok(await inApp(page, () => document.getElementById('chkEveryTop').disabled), 'with small tops off, “Every small top” has no say');
  await page.click('#chkHills');
  // Delete all points: a second tap to be sure, and an undo
  await page.click('#btnPoiClear');
  ok(await inApp(page, () => window.__skylinear.pois.size === 1 && /Tap again to delete 1/.test(document.getElementById('btnPoiClear').textContent)),
    'Delete all asks for a second tap first');
  await page.click('#btnPoiClear');
  await page.waitForFunction(() => window.__skylinear.pois.size === 0, null, { timeout: 5000 });
  ok(true, 'and the second deletes every point');
  await page.click('#toasts button:has-text("Undo")');
  await page.waitForFunction(() => window.__skylinear.pois.size === 1 && window.__skylinear.pois.list()[0].title === 'Test camp', null, { timeout: 5000 });
  ok(true, 'which Undo puts back, as it was');
  await page.click('#btnPoiClear');
  await page.waitForTimeout(4300);
  ok(await inApp(page, () => window.__skylinear.pois.size === 1 && /Delete all/.test(document.getElementById('btnPoiClear').textContent)),
    'one tap alone, left a while, deletes nothing');

  // Live traffic: those out of sight, hidden on a switch
  ok(await inApp(page, () => !window.__skylinear.settings.hideTrafficOutOfSight && !document.getElementById('chkTrafficHidden').checked), 'aircraft and ships out of sight still show, dotted, to begin with');
  await page.click('#chkTrafficHidden');
  ok(await inApp(page, () => window.__skylinear.settings.hideTrafficOutOfSight && JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => /settings/i.test(k)))).hideTrafficOutOfSight),
    'Live traffic → “Hide those out of sight” hides them, and is remembered');
  await page.click('#chkTrafficHidden');

  // the compass's style, from Settings too
  await page.click('#selCompass button[data-v="arc"]');
  ok(await inApp(page, () => document.getElementById('statusPill').dataset.style === 'arc'), 'Settings → Compass at the top: Dial turns it into a dial');
  await page.click('#selCompass button[data-v="tape"]');

  await page.click('#btnCloseSettings');
  await page.waitForSelector('#settingsPanel.hidden', { state: 'attached', timeout: 5000 });
  ok(true, 'and ✕ closes Settings');

  console.log('the big map');
  // A summit looked at in the view first: its card opened and closed.
  const viewPeak = await inApp(page, () => {
    const p = window.__skylinear.renderer.peaks.find((q) => q.name && !q.behind);
    return { az: p.az, angle: p.angle, name: p.name, id: p.id, lat: p.lat, lon: p.lon };
  });
  await setView(page, viewPeak.az, viewPeak.angle);
  await page.waitForTimeout(600);
  await openAimedCard(page, viewPeak.name);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.click('#map');                            // a tap on the small map
  await page.waitForFunction(() => window.__skylinear.devMap?.isOpen, null, { timeout: 20000 });
  ok(true, 'a tap on the small map opens the big map');
  const shownOnMap = await inApp(page, () => {
    const m = window.__skylinear.devMap;
    return { marker: m.marker, selected: m.getScene().selectedId, place: document.getElementById('dmPlace').textContent };
  });
  ok(shownOnMap.marker?.name === viewPeak.name && Math.abs(shownOnMap.marker.lat - viewPeak.lat) < 1e-9 && shownOnMap.selected === viewPeak.id &&
    shownOnMap.place.startsWith(viewPeak.name), `…on the summit just looked at in the view: marked, ringed and named (“${shownOnMap.place}”)`);
  const inFrame = await inApp(page, ([la, lo]) => {
    const m = window.__skylinear.devMap, { w, h } = m.size(), p = m.screenOf(la, lo);
    return p.x > 0 && p.x < w && p.y > 0 && p.y < h;
  }, [viewPeak.lat, viewPeak.lon]);
  ok(inFrame, 'framed in sight, with you');
  await page.fill('#dmQuery', 'Kvit');
  await page.waitForFunction(() => /Kvitnosi/.test(document.getElementById('dmResults').textContent), null, { timeout: 10000 });
  ok(true, 'its search finds a summit by name');
  await page.fill('#dmQuery', '');
  await page.keyboard.press('Escape');                 // leave the search field
  await page.locator('#dmQuery').blur();

  // A tap on a summit on the map: its card, the same as in the view.
  const onMap = async (lat, lon) => inApp(page, ([la, lo]) => {
    const m = window.__skylinear.devMap;
    const p = m.screenOf(la, lo);
    const r = document.getElementById('devMap').getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, [lat, lon]);
  const target = await inApp(page, () => {
    const p = window.__skylinear.renderer.peaks.find((q) => q.name);
    window.__skylinear.devMap.centreOn(p.lat, p.lon);
    return { lat: p.lat, lon: p.lon, name: p.name };
  });
  await page.waitForTimeout(900);
  const spot = await onMap(target.lat, target.lon);
  await page.mouse.click(spot.x, spot.y);
  await page.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  const mapCard = await inApp(page, () => document.getElementById('dtName').textContent);
  ok(mapCard.includes(target.name), `a tap on a summit on the map opens its card (${mapCard})`);
  ok(await inApp(page, () => {
    const card = document.getElementById('detailSheet'), map = document.getElementById('devMap');
    return Number(getComputedStyle(card).zIndex) > Number(getComputedStyle(map).zIndex);
  }), 'over the map');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  ok(!(await cardOpen(page)) && (await inApp(page, () => window.__skylinear.devMap.isOpen)), 'Escape closes the card, and the map stays');
  ok(/,/.test(await inApp(page, () => document.getElementById('dmPlace').textContent)), 'the summit is marked on the map, its card under it says where');

  // An aircraft over the map: a tap gives its card too.
  const plane = await inApp(page, () => {
    const S = window.__skylinear, c = S.app.pos;
    const it = { kind: 'aircraft', id: 'a:4ca7e1', hex: '4ca7e1', callsign: 'TST123', reg: 'LN-TST', type: 'B738', desc: 'Boeing 737-800',
      category: 'A3', lat: c.lat + 0.05, lon: c.lon - 0.06, alt: 9000, ground: false, speed: 0, track: 90, vrate: 0, squawk: null,
      emergency: null, military: false, at: Date.now() + 600000, source: 'airplanes.live', globe: null };
    S.traffic.data.aircraft = [it];
    S.devMap.centreOn(it.lat, it.lon);
    return { lat: it.lat, lon: it.lon };
  });
  await page.waitForFunction(() => window.__skylinear.renderer.traffic.length > 0, null, { timeout: 10000 });
  await page.waitForTimeout(600);
  const planeAt = await onMap(plane.lat, plane.lon);
  await page.mouse.click(planeAt.x, planeAt.y);
  await page.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  const planeCard = await inApp(page, () => document.getElementById('dtName').textContent);
  ok(/TST123/.test(planeCard), `a tap on an aircraft on the map opens its card (${planeCard})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  ok(/TST123/.test(await inApp(page, () => document.getElementById('dmPlace').textContent)), 'and the map follows it, named in its own card');
  await page.click('#btnDmClose');
  await page.waitForFunction(() => !window.__skylinear.devMap?.isOpen, null, { timeout: 5000 });
  ok(true, '✕ closes it');

  // ✕ went back to the aircraft's card, where the map was opened from: close it.
  if (await cardOpen(page)) { await page.keyboard.press('Escape'); await page.waitForTimeout(400); }

  // The aircraft looked at in the view (lower in the sky now, where the 3D
  // view can look): the map opens ringing it.
  await inApp(page, () => {
    const S = window.__skylinear, c = S.app.pos, it = S.traffic.data.aircraft[0];
    S.traffic.data.aircraft = [{ ...it, lat: c.lat + 0.12, lon: c.lon - 0.15, alt: 2500, at: Date.now() + 600000 }];
  });
  await page.waitForFunction(() => window.__skylinear.renderer.traffic.some(t => t.id === 'a:4ca7e1' && t.angle < 30), null, { timeout: 10000 });
  const planeView = await inApp(page, () => { const t = window.__skylinear.renderer.traffic.find(q => q.id === 'a:4ca7e1'); return { az: t.az, angle: t.angle }; });
  await setView(page, planeView.az, planeView.angle);
  await page.waitForTimeout(600);
  await openAimedCard(page, 'TST123');
  ok(/TST123/.test(await inApp(page, () => document.getElementById('dtName').textContent)), 'looked at in the view, the aircraft’s card opens');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.click('#map');
  await page.waitForFunction(() => window.__skylinear.devMap?.isOpen, null, { timeout: 20000 });
  const planeFocus = await inApp(page, () => ({ focus: window.__skylinear.devMap.getScene().focus?.id, place: document.getElementById('dmPlace').textContent }));
  ok(planeFocus.focus === 'a:4ca7e1' && /TST123/.test(planeFocus.place), `the aircraft looked at in the view: the map opens ringing and following it (“${planeFocus.place.slice(0, 40)}…”)`);
  await inApp(page, () => { window.__skylinear.traffic.data.aircraft = []; });
  // ✕ goes back to the card the map came from, while the aircraft is still drawn: let it go first.
  await page.waitForFunction(() => window.__skylinear.renderer.traffic.length === 0, null, { timeout: 5000 }).catch(() => {});
  await page.click('#btnDmClose');
  await page.waitForFunction(() => !window.__skylinear.devMap?.isOpen, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  if (await cardOpen(page)) { await page.keyboard.press('Escape'); await page.waitForTimeout(400); }

  console.log('keys in camera view');
  await inApp(page, () => { window.__skylinear.app.mode = 'ar'; });   // as the camera view would be
  const here = await inApp(page, () => ({ ...window.__skylinear.app.pos }));
  for (const key of ['ArrowUp', 'w', 'ArrowLeft', 'e']) await page.keyboard.press(key);
  await page.waitForTimeout(1500);
  const still = await inApp(page, () => ({ ...window.__skylinear.app.pos }));
  ok(still.lat === here.lat && still.lon === here.lon, 'arrows and W A S D Q E do not move you where you stand');
  await inApp(page, () => { window.__skylinear.app.mode = 'virtual'; });
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction((h) => window.__skylinear.app.pos.lat !== h.lat || window.__skylinear.app.pos.lon !== h.lon, here, { timeout: 30000 });
  ok(true, 'in the 3D view the arrows walk');

  console.log('leaving and starting again');
  for (const round of ['the second session', 'the third session']) {
    await page.click('#btnExit');
    await page.waitForSelector('#btnVirtual', { state: 'visible' });
    await page.click('#btnVirtual');
    await hudUp(page);
    await page.waitForTimeout(1200);
    const map0 = await inApp(page, () => window.__skylinear.settings.showMap);
    await page.keyboard.press('m');
    await page.waitForTimeout(200);
    const map1 = await inApp(page, () => window.__skylinear.settings.showMap);
    ok(map0 !== map1, `in ${round}, M switches the map once`);
    const eye0 = await inApp(page, () => window.__skylinear.settings.eyeOffset);
    await page.dispatchEvent('#btnUp', 'pointerdown');
    await page.dispatchEvent('#btnUp', 'pointerup');
    await page.waitForTimeout(200);
    const eye1 = await inApp(page, () => window.__skylinear.settings.eyeOffset);
    ok(eye1 - eye0 === 25, `and one tap on ↑ climbs one step (${eye0} → ${eye1} m)`);
  }

  console.log('Kartverket first: its names, and nothing asked of the name servers');
  const kvPage = await openApp({ names: 'busy' });
  await kvPage.click('#btnVirtual');
  await hudUp(kvPage);
  await kvPage.waitForFunction(() => window.__skylinear.renderer.peaks?.some(p => p.source === 'kartverket'), null, { timeout: 60000 });
  const kvNames = await inApp(kvPage, () => window.__skylinear.renderer.peaks.filter(p => p.source === 'kartverket').map(p => p.name));
  ok(kvNames.length >= 2, `the summits come from Kartverket’s register (${kvNames.join(', ')})`);
  await kvPage.waitForFunction(() => window.__skylinear.renderer.places?.some(p => p.source === 'kartverket'), null, { timeout: 30000 });
  const kvPlaces = await inApp(kvPage, () => window.__skylinear.renderer.places.filter(p => p.source === 'kartverket').map(p => `${p.name} (${p.kind})`));
  ok(kvPlaces.length >= 2, `and so do the town and the lake (${kvPlaces.join(', ')})`);
  ok(kvPage.asked.overpass === 0 && kvPage.asked.kommuner === 1 && kvPage.asked.sted >= 2,
    `the name servers are not asked at all — the view is all in Norway (Kartverket: ${kvPage.asked.kommuner} + ${kvPage.asked.sted} questions)`);
  const kvStatus = await inApp(kvPage, () => document.getElementById('peakStatus').textContent);
  ok(/from Kartverket’s place-name register at/.test(kvStatus) && /around, from Kartverket\./.test(kvStatus) && !/missing|did not answer|border/.test(kvStatus),
    `Settings says where they came from (“${kvStatus.slice(0, 90)}…”)`);
  await kvPage.waitForFunction(() => performance.now() > window.__skylinear.app.cardArmedAt + 200, null, { timeout: 10000 });
  const kvPeak = await inApp(kvPage, () => {
    const p = window.__skylinear.renderer.peaks.find((q) => q.source === 'kartverket');
    return { az: p.az, angle: p.angle, name: p.name };
  });
  await setView(kvPage, kvPeak.az, kvPeak.angle);
  await kvPage.waitForTimeout(600);
  await openAimedCard(kvPage, kvPeak.name);
  const kvSource = await inApp(kvPage, () => document.getElementById('dtSource').textContent);
  ok(/Kartverket’s place-name register/.test(kvSource), `its card credits Kartverket (“${kvSource.slice(0, 70)}…”)`);
  await kvPage.keyboard.press('Escape');
  await kvPage.waitForTimeout(400);

  console.log('OpenStreetMap first, from Settings: busy, so Kartverket’s names stand in');
  await kvPage.click('#btnSettings');
  await kvPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  const chosen = await inApp(kvPage, () => document.querySelector('#selNames [aria-checked="true"]')?.textContent);
  ok(chosen === 'Kartverket', `Settings → Names in Norway from: ${chosen}`);
  await kvPage.click('#chkLakes');
  await kvPage.waitForFunction(() => !window.__skylinear.renderer.places.some(p => p.kind === 'lake'), null, { timeout: 10000 });
  ok(await inApp(kvPage, () => window.__skylinear.renderer.places.some(p => p.kind === 'town')), 'Lakes off: the lake’s name goes, the town’s stays');
  await kvPage.click('#chkLakes');
  await kvPage.waitForFunction(() => window.__skylinear.renderer.places.some(p => p.kind === 'lake'), null, { timeout: 10000 });
  ok(true, 'and on again, it is back');
  const stedBefore = kvPage.asked.sted;
  await kvPage.click('#selNames button[data-v="osm"]');
  ok((await inApp(kvPage, () => window.__skylinear.settings.namesSource)) === 'osm', 'a tap makes OpenStreetMap first');
  await kvPage.waitForFunction(() => /The OpenStreetMap name servers did not answer/.test(document.getElementById('peakStatus').textContent), null, { timeout: 30000 });
  ok(kvPage.asked.overpass >= 1, `the name servers are asked (${kvPage.asked.overpass} questions), and say they are busy`);
  const standIn = await inApp(kvPage, () => window.__skylinear.renderer.peaks.filter(p => p.source === 'kartverket').length);
  ok(standIn >= 2 && kvPage.asked.sted === stedBefore, `Kartverket’s saved names stand in, without asking it again (${standIn} summits)`);

  console.log('trails and roads');
  ok(!(await inApp(kvPage, () => document.getElementById('chkPaths').checked || document.getElementById('chkRoads').checked)) && kvPage.asked.tiles === 0,
    'both off by default, and no map tile fetched for them');
  await kvPage.click('#chkPaths');
  await kvPage.waitForFunction(() => window.__skylinear.renderer.ways?.some(w => w.kind === 'trail' && w.vis.some(Boolean)), null, { timeout: 30000 });
  const trailSeen = await inApp(kvPage, () => {
    const w = window.__skylinear.renderer.ways.find(q => q.kind === 'trail');
    return Math.round(100 * w.vis.reduce((a, b) => a + b, 0) / w.vis.length);
  });
  ok(trailSeen > 50, `Hiking trails on: the trail is draped on the terrain, ${trailSeen} % of it in sight`);
  ok(kvPage.asked.tilejson === 1 && kvPage.asked.tiles > 50, `from the open map’s tiles (${kvPage.asked.tiles}, and its description once)`);
  const waysText = await inApp(kvPage, () => document.getElementById('waysStatus').textContent);
  ok(/km of trails and tracks within 8 km/.test(waysText) && /big map shows them too/.test(waysText), `Settings says how much, and from where (“${waysText.slice(0, 60)}…”)`);
  const tilesBefore = kvPage.asked.tiles;
  await kvPage.click('#chkRoads');
  await kvPage.waitForFunction(() => window.__skylinear.renderer.ways?.some(w => w.kind === 'road'), null, { timeout: 10000 });
  ok(kvPage.asked.tiles === tilesBefore, 'Roads on: from the same tiles, nothing more fetched');
  const waysOnMap = await inApp(kvPage, () => [...new Set((window.__skylinear.devMap.getScene().ways ?? []).map(w => w.kind))].sort().join(', '));
  ok(waysOnMap === 'road, trail', `the big map is handed both (${waysOnMap})`);
  await kvPage.click('#chkPaths');
  await kvPage.click('#chkRoads');
  ok((await inApp(kvPage, () => window.__skylinear.renderer.ways.length)) === 0, 'switched off, they are gone from the view');

  console.log('live traffic: a ship’s trail from before the view opened, and its own page');
  const tPage = await openApp();
  const relayAsked = [];
  // A ferry 5 km west steaming east at 12 kn; its AIS track, every 10 s for 35 minutes.
  const SHIP = { mmsi: 257123450, lat: VIEW.lat + 0.01, lon: VIEW.lon - 0.1 };
  await tPage.context().route('https://relay.test/**', (r) => {
    const u = new URL(r.request().url());
    relayAsked.push(u.pathname + u.search);
    const now = Date.now();
    if (u.pathname === '/') return r.fulfill(json({ ok: true, relay: 'skylinear-traffic', version: 3, aircraft: true, vessels: true, tracks: { aircraft: false, vessels: true } }));
    if (u.pathname === '/aircraft') return r.fulfill(json({ source: 'airplanes.live', globe: 'https://globe.airplanes.live/', now, served: now, ac: [] }));
    if (u.pathname === '/vessels') {
      return r.fulfill(json({ source: 'BarentsWatch', served: now, vessels: [{ mmsi: SHIP.mmsi, name: 'MS TESTFJORD', lat: SHIP.lat, lon: SHIP.lon,
        sog: 12, cog: 80, hdg: 80, type: 60, nav: 0, len: 95, dest: 'MOLDE', msgtime: new Date(now - 5000).toISOString() }] }));
    }
    if (u.pathname === '/vessels/track') {
      const points = [];
      if (u.searchParams.has('from')) {
        // A span of its day: a point a minute, steaming east all along.
        const from = Number(u.searchParams.get('from')), to = Math.min(Number(u.searchParams.get('to')), now - 5000);
        for (let t = from; t <= to; t += 60000) {
          const k = (now - 5000 - t) / 10000;
          points.push([t, SHIP.lat - k * 0.00002, SHIP.lon - k * 0.0012]);
        }
      } else {
        for (let k = 210; k >= 1; k--) points.push([now - 5000 - k * 10000, SHIP.lat - k * 0.00002, SHIP.lon - k * 0.0012]);
      }
      const span = u.searchParams.has('from') ? { from: Number(u.searchParams.get('from')), to: Number(u.searchParams.get('to')) } : undefined;
      return r.fulfill(json({ source: 'BarentsWatch', mmsi: SHIP.mmsi, served: now, points, span }));
    }
    if (u.pathname === '/aircraft/track') return r.fulfill({ ...json({ error: 'Aircraft tracks need an OpenSky API client on the relay.', configured: false }), status: 501 });
    return r.fulfill({ ...json({ error: 'Not found.' }), status: 404 });
  });
  await tPage.click('#btnVirtual');
  await hudUp(tPage);
  await tPage.click('#btnSettings');
  await tPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  await tPage.fill('#inRelay', 'https://relay.test');
  await tPage.click('#btnRelayTest');
  await tPage.waitForFunction(() => /Ships’ trails start where they were before you opened the view/.test(document.getElementById('trafficStatus').textContent), null, { timeout: 10000 });
  ok(true, 'Test says ships’ trails start where they were before the view opened, and what aircraft trails take');
  await tPage.click('#btnCloseSettings');
  await tPage.waitForSelector('#settingsPanel.hidden', { state: 'attached', timeout: 5000 });
  const opened = Date.now();
  await tPage.waitForFunction((id) => (window.__skylinear.renderer.traffic.find(t => t.id === id)?.trail?.length ?? 0) >= 50, `v:${SHIP.mmsi}`, { timeout: 20000 });
  const wake = await inApp(tPage, (id) => {
    const S = window.__skylinear, t = S.renderer.traffic.find(q => q.id === id), tr = S.traffic.trailOf(id);
    return { drawn: t.trail.length, from: t.trailFrom, first: tr[0].at, past: tr.filter(p => p.past).length };
  }, `v:${SHIP.mmsi}`);
  ok(wake.drawn === 60 && wake.past === 59, `the ship’s trail is full at once: ${wake.past} points from before the view opened, and the live one`);
  ok(Math.abs(opened - wake.first - 30 * 60000) < 90000, `reaching back half an hour (${Math.round((opened - wake.first) / 60000)} min)`);
  eq(wake.from, 'BarentsWatch', 'told by BarentsWatch');
  eq(relayAsked.filter(q => q.startsWith('/vessels/track')).join(), `/vessels/track?mmsi=${SHIP.mmsi}`, 'the relay is asked about the ship once');
  ok(relayAsked.filter(q => q.startsWith('/aircraft/track')).length === 0, 'and about no aircraft, none being in range');

  await tPage.click('#map');
  await tPage.waitForFunction(() => window.__skylinear.devMap?.isOpen, null, { timeout: 20000 });
  const shipPos = await inApp(tPage, (id) => {
    const S = window.__skylinear, t = S.renderer.traffic.find(q => q.id === id);
    S.devMap.centreOn(t.pos.lat, t.pos.lon);
    return t.pos;
  }, `v:${SHIP.mmsi}`);
  await tPage.waitForTimeout(900);
  const shipSpot = await inApp(tPage, ([la, lo]) => {
    const m = window.__skylinear.devMap, p = m.screenOf(la, lo), r = document.getElementById('devMap').getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, [shipPos.lat, shipPos.lon]);
  await tPage.mouse.click(shipSpot.x, shipSpot.y);
  await tPage.waitForFunction(() => /Testfjord/i.test(document.getElementById('dtName').textContent) && !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  const goLabel = await inApp(tPage, () => document.querySelector('#btnDtGo span').textContent);
  eq(goLabel, 'MyShipTracking', 'the ship’s card offers MyShipTracking');
  await inApp(tPage, () => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });
  await tPage.click('#btnDtGo');
  eq((await inApp(tPage, () => window.__opened.join())), `https://www.myshiptracking.com/vessels/mmsi-${SHIP.mmsi}`, 'which opens the ship’s own page, found by its MMSI');

  // Its whole path: the last 24 hours, on the big map with the times along it.
  ok(/last 24 hours/.test(await inApp(tPage, () => document.getElementById('dtPathText').textContent)) &&
     (await inApp(tPage, () => document.querySelector('#btnDtPath span').textContent)) === 'Whole path', 'the card offers its whole path');
  await tPage.click('#btnDtPath');
  await tPage.waitForFunction(() => (window.__skylinear.app.wholePath?.points.length ?? 0) > 1000, null, { timeout: 20000 });
  const whole = await inApp(tPage, (id) => {
    const S = window.__skylinear, w = S.app.wholePath, t = S.renderer.traffic.find(q => q.id === id);
    return { n: w.points.length, first: w.points[0].at, drawn: t?.trail?.length ?? 0, whole: !!t?.whole,
      onMap: S.devMap.isOpen && S.devMap.getScene().wholePath?.points.length, card: !document.getElementById('detailSheet').classList.contains('hidden') };
  }, `v:${SHIP.mmsi}`);
  const spansAsked = relayAsked.filter(q => q.startsWith('/vessels/track') && q.includes('from='));
  ok(spansAsked.length === 4, `asked for as four six-hour spans (${spansAsked.length})`);
  ok(Date.now() - whole.first > 23.9 * 3600000, `reaching back a day (${((Date.now() - whole.first) / 3600000).toFixed(1)} h)`);
  ok(whole.whole && whole.drawn >= whole.n, `drawn as the ship’s line, all ${whole.drawn} points of it`);
  ok(whole.onMap > 1000 && !whole.card, 'the big map shows it, with the times along it, framed on the whole path');
  await tPage.waitForTimeout(1500);                       // the map settles on its new frame
  const shipNow = await inApp(tPage, (id) => {
    const S = window.__skylinear, t = S.renderer.traffic.find(q => q.id === id);
    const p = S.devMap.screenOf(t.pos.lat, t.pos.lon), r = document.getElementById('devMap').getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, `v:${SHIP.mmsi}`);
  await tPage.mouse.click(shipNow.x, shipNow.y);
  await tPage.waitForFunction(() => !document.getElementById('detailSheet').classList.contains('hidden'), null, { timeout: 10000 });
  await tPage.waitForTimeout(300);
  const pathRow = await inApp(tPage, () => ({ label: document.querySelector('#btnDtPath span').textContent, text: document.getElementById('dtPathText').textContent }));
  ok(pathRow.label === 'Hide whole path' && /^Since \d\d:\d\d( yesterday)?, [\d.]+ km\./.test(pathRow.text), `the card says so: “${pathRow.text}”`);
  await tPage.click('#btnDtPath');
  ok(await inApp(tPage, () => window.__skylinear.app.wholePath === null), 'and hides it again');

  console.log('islands: the main ones, named where you see them; every one on a switch');
  const isleNames = { elements: [
    { type: 'node', id: 101, ...coastAt(0, 12000), tags: { place: 'island', name: 'Storøya' } },
    { type: 'node', id: 102, ...coastAt(0, 7000), tags: { place: 'island', name: 'Framøya' } },
    { type: 'node', id: 103, ...coastAt(4000, 3000), tags: { place: 'islet', name: 'Skjæret' } },
  ] };
  const iPage = await openApp({ kv: 'down', terrain: coastTile, view: COAST, overpass: isleNames });
  await iPage.click('#btnVirtual');
  await hudUp(iPage);
  await iPage.waitForFunction(() => window.__skylinear.renderer.places?.some(p => p.name === 'Storøya'), null, { timeout: 60000 });
  const isles = await inApp(iPage, () => window.__skylinear.renderer.places.map(p => ({ name: p.name, byLand: !!p.byLand, az: p.az, angle: p.angle })));
  const stor = isles.find(p => p.name === 'Storøya');
  ok(stor.byLand, `Storøya, its name point hidden behind Framøya, is named on the part of it in sight (${stor.az.toFixed(1)}°)`);
  ok(isles.some(p => p.name === 'Framøya' && !p.byLand), 'Framøya, its point in sight, where its name stands');
  ok(!isles.some(p => p.name === 'Skjæret'), 'the skerry is left out: main islands only, unless asked');
  // Its other flank, well away from its name: the crosshair on its land names it
  // (once the view has settled: the crosshair waits two seconds after it opens).
  await iPage.waitForFunction(() => performance.now() > window.__skylinear.app.cardArmedAt, null, { timeout: 10000 });
  const other = 360 - stor.az;
  await setView(iPage, other, stor.angle);
  await iPage.waitForTimeout(700);
  await openAimedCard(iPage, 'Storøya');
  ok(await inApp(iPage, () => window.__skylinear.app.detail?.byLand === true && /Storøya/.test(document.getElementById('dtName').textContent)),
    `aimed at its other flank (${other.toFixed(1)}°), away from its name, a tap opens Storøya’s card — found by its land`);
  await iPage.keyboard.press('Escape');
  await iPage.waitForTimeout(400);
  await iPage.click('#btnSettings');
  await iPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  ok(!(await inApp(iPage, () => document.getElementById('chkAllIslands').checked)), 'Settings: “Every island and islet” is there, off');
  await iPage.click('#chkAllIslands');
  await iPage.waitForFunction(() => window.__skylinear.renderer.places?.some(p => p.name === 'Skjæret'), null, { timeout: 20000 });
  ok(true, 'switched on, the skerry is named too');
  await iPage.click('#chkIslands');
  ok(await inApp(iPage, () => document.getElementById('chkAllIslands').disabled), 'with islands off, “Every island and islet” has no say');
  await iPage.click('#chkIslands');
  await iPage.click('#btnCloseSettings');

  console.log('align by itself, in the camera view');
  const arPage = await openApp({ camera: true });
  // Align by itself reads the test's own picture of this skyline (below), never the camera's made-up mountains.
  await inApp(arPage, () => { window.__skylinear.align.frameSource = () => null; });
  // The phone's motion sensors: held upright and still, facing wherever __pose says. As on
  // Android: the compass-backed stream (absolute), which a magnet beside it can pull
  // (__pull degrees), and the gyroscope-only one (relative, from its own arbitrary zero).
  await inApp(arPage, () => {
    window.__pose = { alpha: 0, beta: 90.5, gamma: 0 };
    window.__pull = 0;
    setInterval(() => {
      const p = window.__pose;
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { ...p, alpha: (p.alpha + window.__pull + 360) % 360, absolute: true }));
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { ...p, alpha: (p.alpha + 40) % 360, absolute: false }));
    }, 50);
    // The checks up to the kept correction test Align's own reach and the hold: Follow the phone's compass off (the
    // way before 1.46). Following the compass — the default — is checked after them.
    window.__skylinear.settings.compassLeads = false;
  });
  await arPage.click('#btnAR');
  await hudUp(arPage);
  await arPage.waitForFunction(() => window.__skylinear.app.mode === 'ar' && window.__skylinear.app.horizon && window.__skylinear.app.lastResult, null, { timeout: 60000 });
  // the northern lights are the 3D view's: at the forecast's night, the camera view neither asks for them nor draws them
  await inApp(arPage, () => {
    const S = window.__skylinear;
    S.app.sunTime = new Date('2025-01-15T12:00:00Z');
    S.ui.onTimeScrubbed(22 * 60 + 10);
  });
  await arPage.waitForTimeout(800);
  const arAurora = await inApp(arPage, () => ({ a: window.__skylinear.renderer.aurora, spot: window.__skylinear.renderer.auroraSpot, edge: window.__skylinear.renderer.auroraEdge }));
  ok(arAurora.a == null && !arAurora.spot && !arAurora.edge && arPage.asked.aurora === 0,
    `the northern lights are not drawn in the camera view (nor asked for there: ${arPage.asked.aurora} asks)`);
  await inApp(arPage, () => window.__skylinear.ui.onSunNow());
  // face the highest stretch of the skyline (the heading runs opposite to alpha)
  const aim = await inApp(arPage, () => {
    const h = window.__skylinear.app.horizon;
    let best = 0;
    for (let i = 0; i < h.n; i++) if (h.skyline[i] > h.skyline[best]) best = i;
    return best * h.azStep;
  });
  await inApp(arPage, (az) => { window.__pose.alpha = (360 - az + 360) % 360; }, aim);
  await arPage.waitForTimeout(600);
  const off1 = await inApp(arPage, (az) => ((window.__skylinear.app.lastResult.heading - az + 540) % 360) - 180, aim);
  await inApp(arPage, (d) => { window.__pose.alpha = (window.__pose.alpha + d + 360) % 360; }, off1);
  await arPage.waitForTimeout(600);
  ok(await inApp(arPage, () => window.__skylinear.app.tracker.constructor.name === 'OrientationTracker' && window.__skylinear.settings.autoAlign !== false),
    'the camera view runs on the motion sensors, with Align by itself on');
  // What the real camera sees: the skyline as it would be drawn with the compass 5° off and the tilt 0.8° off.
  await inApp(arPage, async () => {
    const { projectSkylinePoints } = await import('./js/renderer.js');
    const { drawnRows } = await import('./js/align.js');
    const { OrientationTracker } = await import('./js/sensors.js');
    const { outlineCurves } = await import('./js/outlines.js');
    const { bodyNow, toPicture } = await import('./js/celestial.js');
    const S = window.__skylinear, app = S.app;
    window.__truth = { yaw: 5, pitch: 0.8 };
    // (Align reads the whole picture, zoom 1; asked for a zoom, the part on screen)
    S.align.frameSource = ({ zoom = app.zoom || 1, width = 320 } = {}) => {
      const cv = document.getElementById('view'), vw = cv.clientWidth, vh = cv.clientHeight;
      const W = width, H = Math.round(W * vh / vw);
      // the real world: where the phone truly faces (no magnet pulls it), as the compass would draw it __truth off
      const t = app.tracker, real = new OrientationTracker();
      Object.assign(real, { alpha: window.__pose.alpha, beta: t.beta, gamma: t.gamma, alphaOffset: 0, declination: t.declination,
        manualYaw: window.__truth.yaw, manualPitch: window.__truth.pitch });
      // the camera's own field of view (__fovTrue, once set; until then the app's is right), enlarged by the pinch zoom
      const focal = (vh / 2) / Math.tan((window.__fovTrue ?? S.settings.vFovDeg) / 2 * Math.PI / 180) * zoom;
      const { y, geo } = drawnRows(projectSkylinePoints(app.horizon, real.getBasis(), focal, vw, vh, 1), vw, W, 0);
      // (__shade: the land shaded by distance, as haze does — farther paler and bluer — so each ridge in front of
      // farther land shows its outline; far ones first, each nearer one over them)
      const curves = window.__shade ? outlineCurves(app.horizon.ridges, real.getBasis(), focal, vw, vh, W, 0, { minDistM: 300 })
        .map(c => ({ c, d: c.geo.d.reduce((a, v) => (Number.isFinite(v) ? Math.max(a, v) : a), 0) })).sort((a, b) => b.d - a.d) : [];
      const hazed = (g, d) => { const h = 1 - Math.exp(-d / 9000); return [g[0] + (172 - g[0]) * h, g[1] + (182 - g[1]) * h, g[2] + (198 - g[2]) * h]; };
      // (__night: a dark night, the land as dark as the sky, and the moon where it truly is at the app's moment for
      // the sky — a bright disc blooming a little; lampDeg: a light as bright, that many degrees under it)
      const night = window.__night;
      let moonPx = null, lampPx = null;
      if (night) {
        const m = bodyNow('moon', S.align.now ? S.align.now() : new Date(), app.pos.lat, app.pos.lon);
        const p = toPicture(real.getBasis(), focal, vw, vh, W, m.az, m.el);
        if (p) moonPx = { x: p.x, y: p.y, r: Math.max(1.6, (m.diameter / 2) * focal * (Math.PI / 180) * (W / vw)) };
        const q = night.lampDeg ? toPicture(real.getBasis(), focal, vw, vh, W, m.az + 3, m.el - night.lampDeg) : null;
        if (q) lampPx = { x: q.x, y: q.y, r: moonPx?.r ?? 2 };
      }
      const blob = (b, x, y) => { if (!b) return 0; const d = Math.hypot(x + 0.5 - b.x, y + 0.5 - b.y); return d < b.r + 0.5 ? Math.min(1, b.r + 0.5 - d) : 0.55 * Math.exp(-(d - b.r) / (0.9 * b.r)); };
      const img = new ImageData(W, H);
      for (let r = 0; r < H; r++) for (let x = 0; x < W; x++) {
        const i = (r * W + x) * 4, yt = y[x];
        const land = Number.isFinite(yt) ? Math.min(1, Math.max(0, r + 1 - yt)) : 0;
        const n = ((x * 7919 + r * 104729) % 29) - 14;
        const sky = [118 + r * 0.12, 158 + r * 0.08, 226];
        let g = [72 + n, 84 + n, 60 + n];
        if (curves.length) {
          g = hazed(g, geo.d[x] || 20000);
          for (const { c } of curves) {
            const yc = c.y[x], f = Number.isFinite(yc) ? Math.min(1, Math.max(0, r + 1 - yc)) : 0;
            if (f > 0) { const v = hazed([72 + n, 84 + n, 60 + n], c.geo.d[x]); for (let k = 0; k < 3; k++) g[k] = g[k] * (1 - f) + v[k] * f; }
          }
        }
        if (night) {
          const lit = Math.max(blob(moonPx, x, r), blob(lampPx, x, r));
          const base = [17, 19, 32];          // the land as dark as the sky: no skyline to see
          for (let k = 0; k < 3; k++) img.data[i + k] = base[k] + (255 - base[k]) * (land > 0.5 ? 0 : lit);
        } else for (let k = 0; k < 3; k++) img.data[i + k] = sky[k] * (1 - land) + g[k] * land;
        img.data[i + 3] = 255;
      }
      return img;
    };
  });
  await arPage.waitForFunction(() => {
    const t = window.__skylinear.app.tracker;
    return Math.abs(t.manualYaw - 5) < 0.3 && Math.abs(t.manualPitch - 0.8) < 0.3;
  }, null, { timeout: 20000 });
  ok(true, 'held still, it finds the compass 5° and the tilt 0.8° off, and turns the drawn skyline onto the real one');
  ok(await inApp(arPage, () => document.getElementById('btnAlign').dataset.auto === 'locked'), 'the Align button’s dot says it has the skyline');
  // the compass shifts (it recalibrated): three pictures agreeing, and it follows
  await inApp(arPage, () => { window.__truth.yaw = 7.5; });
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 7.5) < 0.3, null, { timeout: 20000 });
  ok(true, 'the compass shifts by 2.5°: once three pictures agree, it follows');
  // a drag by hand: it waits, and the Align button puts it right at once
  await arPage.mouse.move(195, 520);
  await arPage.mouse.down();
  await arPage.mouse.move(215, 520, { steps: 4 });
  await arPage.mouse.move(245, 520, { steps: 4 });
  await arPage.mouse.up();
  await arPage.waitForTimeout(300);
  const dragged = await inApp(arPage, () => ({ yaw: window.__skylinear.app.tracker.manualYaw, auto: document.getElementById('btnAlign').dataset.auto }));
  ok(Math.abs(dragged.yaw - 7.5) > 1 && dragged.auto === 'paused', `a drag by hand moves it (${dragged.yaw.toFixed(1)}°) and Align by itself waits`);
  await arPage.waitForTimeout(1200);
  ok(Math.abs(await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw) - dragged.yaw) < 0.01, 'and leaves the drag alone while it waits');
  // put right by hand, it stays put right: the camera sees the skyline clearly 4° away, and Align by itself
  // does not take it there — it says so once, and the Align button would snap it
  const told = await arPage.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).find(t => /tap ⌖ to snap them there/.test(t)) ?? false,
    null, { timeout: 30000 }).then(h => h.jsonValue()).catch(() => null);
  const afterHand = await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw);
  ok(told && Math.abs(afterHand - dragged.yaw) < 0.01,
    `after the drag the view stays where the hand put it (${afterHand.toFixed(2)}°), though the camera sees the skyline clearly elsewhere: “${told}”`);
  await arPage.click('#btnAlign');
  await arPage.waitForTimeout(200);
  ok(Math.abs(await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw) - 7.5) < 0.3, 'the Align button matches at once and puts it right');
  // Known markers: the drag and the matches hold the view; a magnet pulling the compass no longer moves it
  // (first the view settles after the snap: the sensors' smoothing carries a turn over a few frames — until the
  // drawing has caught up with where the phone points, as Align measures it)
  await arPage.waitForFunction(() => {
    const S = window.__skylinear, b = S.app.tracker.getBasis({ smooth: false });
    const hd = ((Math.atan2(b.f.x, b.f.y) * 180) / Math.PI + 360) % 360;
    return Math.abs(((S.app.lastResult.heading - hd + 540) % 360) - 180) < 0.05;
  }, null, { polling: 100, timeout: 6000 }).catch(() => {});
  const heldNow = await inApp(arPage, () => {
    const t = window.__skylinear.app.tracker;
    return { held: t.held, marks: t.markers.length, srcs: t.markers.map(m => m.src), sub: document.getElementById('roSub').textContent, heading: window.__skylinear.app.lastResult.heading, yaw: t.manualYaw };
  });
  ok(heldNow.held && heldNow.srcs.includes('hand') && heldNow.srcs.includes('align') && /\d+ marks?/.test(heldNow.sub),
    `the drag and the matches are known markers, and the view is held to them (${heldNow.marks}: ${[...new Set(heldNow.srcs)].join(', ')}; “${heldNow.sub.split('·').pop().trim()}”)`);
  await inApp(arPage, () => { window.__pull = 12; });
  await arPage.waitForTimeout(1500);
  const pulled = await inApp(arPage, () => ({ heading: window.__skylinear.app.lastResult.heading, off: window.__skylinear.app.tracker.compassDisagreement(), yaw: window.__skylinear.app.tracker.manualYaw }));
  // (Align by itself may still refine its last match by a tenth or two meanwhile: that turn is its own, not the magnet's)
  const turned = ((pulled.heading - heldNow.heading + 540) % 360) - 180, byAlign = -(pulled.yaw - heldNow.yaw);
  ok(Math.abs(turned - byAlign) < 0.3 && Math.abs(byAlign) < 1 && Math.abs(Math.abs(pulled.off) - 12) < 1,
    `held, a magnet pulling the compass 12° does not move the view (it turned ${turned.toFixed(2)}°, Align by itself ${byAlign.toFixed(2)}° of that; the gyroscope turns it; the compass now disagrees by ${Math.abs(pulled.off).toFixed(1)}°)`);
  // held where the Align button put it, the gyroscope's slow drift is followed: the real world 0.4° further,
  // and clear fits within reach bring the view after it
  await inApp(arPage, () => { window.__truth.yaw = 7.9; });
  const drifted = await arPage.waitForFunction(() => {
    const y = window.__skylinear.app.tracker.manualYaw;
    return Math.abs(y - 7.9) < 0.12 ? y : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  ok(drifted != null, `held where the Align button put it, a drift of 0.4° is followed by clear fits within reach (${drifted?.toFixed(2)}°)`);
  // the terrain's inner outlines: turned to where the terrain has some (west-south-west: ridges 3 and 5 km off in
  // front of farther land), the camera's land shaded by distance — each ridge darker than the land behind it, as
  // haze makes it. Align matches them along with the skyline, keeps them to draw in light blue, and the turn stays right
  const facing = await inApp(arPage, () => window.__pose.alpha);
  for (let k = 0; k < 2; k++) {
    await inApp(arPage, (az) => {
      const S = window.__skylinear;
      window.__pose.alpha = (window.__pose.alpha - (((az - S.app.lastResult.heading + 540) % 360) - 180) + 720) % 360;
    }, 252);
    await arPage.waitForTimeout(700);
  }
  await inApp(arPage, () => { window.__shade = true; window.__skylinear.align.outlines = null; });
  const outl = await arPage.waitForFunction(() => {
    const S = window.__skylinear, l = S.align.last, o = S.align.outlines;
    return l?.outlines?.on > 0 && o?.pts?.length ? { ...l.outlines, pts: o.pts.length, ridges: S.app.horizon.ridges.length } : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  await arPage.waitForTimeout(1500);
  const afterOutl = await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw);
  ok(outl && outl.on >= 14 && outl.pts === outl.on && Math.abs(outl.turnDeg) < 0.1 && Math.abs(afterOutl - 7.9) < 0.15,
    `turned to ridges in front of farther land, shaded by distance: Align matches ${outl?.on} columns on ${outl?.curves} of the ${outl?.of} inner outlines in view (of ${outl?.ridges} the terrain has), which agree with the skyline to ${outl?.turnDeg}°; it keeps them to draw, and the view stays right (${afterOutl.toFixed(2)}°)`);
  // (and back as it was: facing the highest skyline, the land plain, the view settled there again)
  await inApp(arPage, (a) => { window.__shade = false; window.__pose.alpha = a; }, facing);
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 7.9) < 0.12, null, { timeout: 15000 }).catch(() => {});
  // Settings → Experimental → 3D terrain over the camera: the terrain drawn see-through over the picture, and gone again
  const overTerrain = async () => {
    await arPage.click('#btnSettings');
    await arPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
    await arPage.click('#chkTerrainOver');
    await arPage.click('#btnCloseSettings');
    await arPage.waitForTimeout(600);
    return inApp(arPage, () => {
      const S = window.__skylinear, el = document.getElementById('terrainOver');
      return { on: el.classList.contains('on'), ready: !!S.renderer.overTerrain?.ready, w: el.width, h: el.height, saved: S.settings.terrainOver,
        opacity: getComputedStyle(el).opacity, pointer: getComputedStyle(el).pointerEvents };
    });
  };
  const overOn = await overTerrain(), overOff = await overTerrain();
  ok(overOn.on && overOn.ready && overOn.saved && overOn.w > 0 && +overOn.opacity < 1 && overOn.pointer === 'none' && !overOff.on && !overOff.saved,
    `Settings → Experimental → 3D terrain over the camera: drawn see-through (opacity ${overOn.opacity}, ${overOn.w}×${overOn.h}) over the camera picture, taps go through it, and switched off it is gone`);
  // The moon as a compass. Reset (no hand-put view to keep), a night — the moment for the sky set to one with the
  // moon 19° up in the west — the phone turned to it, nothing of the skyline to see, the compass 13.9° out, and a
  // light as bright 4.5° under the moon (a lamp in the window). Align finds the moon where it should be and aligns
  // to it by itself; the moon is drawn in its phase where it is, and ringed where it was seen. Then the compass moves
  // 4° more (a magnet, a recalibration): the moon, still in the picture, takes the hold along.
  const facing2 = await inApp(arPage, () => window.__pose.alpha);
  const faceMoon = async (out) => {
    for (let k = 0; k < 2; k++) {
      await inApp(arPage, (az) => {
        const S = window.__skylinear;
        window.__pose.alpha = (window.__pose.alpha - (((az - S.app.lastResult.heading + 540) % 360) - 180) + 720) % 360;
      }, 268.5 + out);        // (as the compass draws it, that many degrees out: truly facing the moon)
      await arPage.waitForTimeout(400);
    }
  };
  // First the moon far from where the compass puts it — 60° (a compass beside a steel beam; one night a correction
  // kept from a wrong match put it 115° off): a light at its height there could be a lamp, so it is not taken by
  // itself. It is offered at once, “possible moon found”; a tap on it aligns the view there, held on the moon.
  await inApp(arPage, () => { window.__pull = 0; window.__skylinear.resetAlignment(); window.__skylinear.align.now = () => new Date('2026-12-20T00:45:00Z'); window.__night = { lampDeg: 4.5 }; window.__truth.yaw = 60; });
  await faceMoon(60);
  const farOffer = await arPage.waitForFunction(() => {
    const S = window.__skylinear, h = S.renderer.skyAskHits?.[0];
    const toast = [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).find(t => /^Possible moon found/.test(t));
    return S.align.skyAsk?.kind === 'moon' && h && toast ? { x: h.x, y: h.y, toast } : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  await arPage.waitForTimeout(3000);
  const farLeft = await inApp(arPage, () => ({ yaw: window.__skylinear.app.tracker.manualYaw, by: window.__skylinear.align.held.by, hit: window.__skylinear.renderer.skyAskHits?.[0] ?? null }));
  if (farLeft.hit) await arPage.mouse.click(farLeft.hit.x, farLeft.hit.y);
  const farTapped = await arPage.waitForFunction(() => {
    const S = window.__skylinear, t = S.app.tracker;
    return Math.abs(t.manualYaw - 60) < 0.35 && S.align.held.by === 'moon' ? t.manualYaw : false;
  }, null, { timeout: 8000 }).then(h => h.jsonValue()).catch(() => null);
  ok(farOffer && Math.abs(farLeft.yaw) < 1 && !farLeft.by && farTapped != null,
    `the moon 60° from where the compass puts it: not taken by itself (the view left at ${farLeft.yaw.toFixed(1)}°), offered at once — “${farOffer?.toast ?? 'not offered'}”; a tap on it aligns the view there (${farTapped?.toFixed(2)}°, truly 60°), held on the moon`);
  await inApp(arPage, () => { window.__pull = 0; window.__skylinear.resetAlignment(); window.__skylinear.align.now = () => new Date('2026-12-20T00:45:00Z'); window.__night = { lampDeg: 4.5 }; window.__truth.yaw = 13.9; });
  await faceMoon(13.9);
  const moonLock = async (yaw) => arPage.waitForFunction((y) => {
    const S = window.__skylinear, t = S.app.tracker, f = S.align.sky?.fix;
    return Math.abs(t.manualYaw - y) < 0.3 && f?.kind === 'moon' && document.getElementById('btnAlign').dataset.auto === 'locked'
      ? { yaw: t.manualYaw, sigma: f.sigmaDeg, moon: S.renderer.moon?.position ? { fraction: S.renderer.moon.position.fraction, az: S.renderer.moon.position.azimuth } : null, ring: !!S.renderer.alignSky } : false;
  }, yaw, { timeout: 30000 }).then(h => h.jsonValue()).catch(() => null);
  const byMoon = await moonLock(13.9);
  // (the moon drawn is the moon of the time the sun layer shows — now, or the time picked on the timeline; Align
  // always reads the sky of the moment the picture is taken)
  ok(byMoon && byMoon.ring && byMoon.moon && byMoon.moon.fraction > 0 && byMoon.moon.fraction <= 1,
    `at night, no skyline to see, the compass 13.9° out and a lamp under the moon: Align aligns to the moon by itself (seen to ${byMoon?.sigma?.toFixed(2)}°) at ${byMoon?.yaw?.toFixed(2)}°, rings it under Show what Align sees; the moon of the time shown is drawn ${Math.round((byMoon?.moon?.fraction ?? 0) * 100)}% lit at ${byMoon?.moon?.az?.toFixed(1)}°`);
  await inApp(arPage, () => { window.__truth.yaw = 17.9; });
  const moved = await moonLock(17.9);
  ok(moved, `the compass 4° further out: the moon, still in the picture, takes the hold along (${moved?.yaw?.toFixed(2)}°, truly 17.9°)`);
  // Put by hand somewhere else (a drag across the view): the moon, far from where the hand put it, is not taken by
  // itself — it is offered, "possible moon found — tap to align"; a tap on it aligns there, held on the moon.
  const mid = await arPage.evaluate(() => ({ x: innerWidth / 2, y: innerHeight * 0.62 }));
  await arPage.mouse.move(mid.x, mid.y);
  await arPage.mouse.down();
  for (let k = 1; k <= 8; k++) await arPage.mouse.move(mid.x + 15 * k, mid.y);
  await arPage.mouse.up();
  const handYaw = await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw);
  const offered = await arPage.waitForFunction(() => {
    const S = window.__skylinear, h = S.renderer.skyAskHits?.[0];
    return S.align.skyAsk && h ? { x: h.x, y: h.y, kind: S.align.skyAsk.kind, toast: [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).find(t => /^Possible moon found/.test(t)) ?? '' } : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  if (offered) await arPage.mouse.click(offered.x, offered.y);
  const tapped = await arPage.waitForFunction(() => {
    const t = window.__skylinear.app.tracker;
    return Math.abs(t.manualYaw - 17.9) < 0.35 && !window.__skylinear.align.skyAsk ? t.manualYaw : false;
  }, null, { timeout: 8000 }).then(h => h.jsonValue()).catch(() => null);
  const heldBy = await inApp(arPage, () => window.__skylinear.align.held.by);
  ok(offered?.kind === 'moon' && offered.toast && Math.abs(handYaw - 17.9) > 5 && tapped != null && heldBy === 'moon',
    `dragged by hand to ${handYaw.toFixed(1)}°: the moon is offered — ringed in the picture, “possible moon found — tap to align” (${offered ? `at ${offered.x.toFixed(0)}, ${offered.y.toFixed(0)}; “${offered.toast}”` : 'not offered'}); a tap on it aligns the view there (${tapped?.toFixed(2)}°, truly 17.9°), held by the ${heldBy}`);
  // Turned away from the moon, it is let go of (the contour lines lead while it is out of the picture); meanwhile the
  // gyroscope drifts 2°; turned back, the moon is seen 2° from where the view had drifted: aligned to it again.
  const facingMoon = await inApp(arPage, () => window.__pose.alpha);
  await inApp(arPage, (a) => { window.__pose.alpha = (a + 70) % 360; }, facingMoon);
  const letGo = await arPage.waitForFunction(() => {
    const h = window.__skylinear.align.held;
    return !h.by && h.sky === 'moon';
  }, null, { timeout: 15000 }).then(() => true).catch(() => false);
  await inApp(arPage, (a) => { window.__truth.yaw = 19.9; window.__pose.alpha = a; }, facingMoon);
  const again = await arPage.waitForFunction(() => {
    const S = window.__skylinear, t = S.app.tracker;
    return Math.abs(t.manualYaw - 19.9) < 0.3 && S.align.held.by === 'moon' ? t.manualYaw : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  ok(letGo && again != null, `turned away from the moon it is let go of (the contour lines lead${letGo ? '' : ' — NOT let go'}); back to it after the gyroscope drifted 2°: aligned to the moon again (${again?.toFixed(2)}°, truly 19.9°), held by it`);
  // back as it was: day, the compass as before, facing the highest skyline, the view settled there again
  await inApp(arPage, (a) => { window.__night = null; window.__truth.yaw = 7.9; window.__skylinear.align.now = null; window.__pose.alpha = a; }, facing2);
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 7.9) < 0.12, null, { timeout: 30000 }).catch(() => {});
  ok(Math.abs(await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw) - 7.9) < 0.15, 'day again, the compass as before: back on the skyline at 7.9°');
  // Reset lets go of the anchor and the hold; from there, a compass 35° out — beyond any near look — the puzzle finds by itself
  // (in one step: a look between the Reset and the move would find the old skyline, 7.9° round, and start there)
  await inApp(arPage, () => {
    window.__sawPuzzle = null;
    window.__pollPuzzle = setInterval(() => {
      const l = window.__skylinear.align.last;
      if (!window.__sawPuzzle && l?.yawOk && l.wide && !l.edge && Math.abs(l.yawDeg) > 15) {
        window.__sawPuzzle = { yaw: l.yawDeg, skyline: l.skyline, score: l.puzzle?.score, distinct: l.puzzle?.distinct, ms: l.ms, timing: l.timing, h: l.img?.height };
      }
    }, 50);
    window.__pull = 0; window.__truth.yaw = 35.5;
    window.__skylinear.resetAlignment();
  });
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 35.5) < 0.3, null, { timeout: 30000 });
  const far = await inApp(arPage, () => { clearInterval(window.__pollPuzzle); return window.__sawPuzzle; });
  ok(far && Math.abs(far.yaw - 35.5) < 0.5,
    `after Reset, the real skyline 35.5° round from where the compass says: the puzzle fits it (${far?.yaw.toFixed(2)}°, on the ${far?.skyline} skyline, score ${far?.score?.toFixed(2)}, rival ${far?.distinct?.toFixed(2)}; ${far?.ms} ms a look: ${JSON.stringify(far?.timing)})`);
  // what Align sees, drawn on request
  const seen = await inApp(arPage, () => {
    const s = window.__skylinear.align.seen;
    return { pts: s?.pts.filter(Boolean).length ?? 0, land: s?.pts.filter(p => p && !p.tree).length ?? 0, w: document.getElementById('view').clientWidth };
  });
  ok(seen.pts > 200 && seen.land > 150, `it keeps the line it found between sky and land (${seen.land} of ${seen.pts} points taken for land), to draw on request`);
  // the camera's own field of view is 5% narrower than the one drawn with: measured from the skyline, and taken
  const fovApp = await inApp(arPage, () => {
    const f = window.__skylinear.settings.vFovDeg;
    window.__fovTrue = 2 * Math.atan(Math.tan(f / 2 * Math.PI / 180) / 1.05) * 180 / Math.PI;
    return f;
  });
  const fovGot = await arPage.waitForFunction(() => {
    const S = window.__skylinear;
    return Math.abs(S.settings.vFovDeg - window.__fovTrue) < 0.8 && S.settings.vFovDeg !== undefined ? { now: S.settings.vFovDeg, truth: window.__fovTrue, hand: S.settings.fovCalibrated } : false;
  }, null, { timeout: 45000 }).then(h => h.jsonValue()).catch(() => null);
  const fovEnd = fovGot ?? await inApp(arPage, () => ({ now: window.__skylinear.settings.vFovDeg, truth: window.__fovTrue, last: window.__skylinear.align.last }));
  ok(fovGot && fovGot.hand === true,
    `the camera sees 5% narrower than drawn: the field of view is measured from the skyline and taken (${fovApp.toFixed(1)}° → ${fovEnd.now}°, truly ${fovEnd.truth.toFixed(1)}°)`);
  const kept = await inApp(arPage, () => ({ yaw: window.__skylinear.app.tracker.manualYaw, truth: window.__truth.yaw, place: window.__skylinear.align.learned.place ?? null, eye: window.__skylinear.app.eyeNudge ?? 0 }));
  ok(Math.abs(kept.yaw - kept.truth) < 0.5 && !kept.place && kept.eye === 0,
    `and the compass correction stays (${kept.yaw.toFixed(2)}°); standing where GPS says, the viewpoint is left where it is`);
  // The zoom pill sits just above the timeline, centred on it — clear of the crosshair in the middle of the view
  const pillAt = await inApp(arPage, () => {
    const p = document.getElementById('lensBar').getBoundingClientRect(), b = document.getElementById('sunBar').getBoundingClientRect();
    const v = document.getElementById('view'), cx = v.clientWidth / 2, cy = v.clientHeight / 2;
    return { gap: b.top - p.bottom, dx: (p.left + p.right) / 2 - (b.left + b.right) / 2, overCross: cx >= p.left - 12 && cx <= p.right + 12 && cy >= p.top - 12 && cy <= p.bottom + 12 };
  });
  ok(pillAt.gap >= 4 && pillAt.gap <= 14 && Math.abs(pillAt.dx) < 3 && !pillAt.overCross,
    `the zoom pill sits just above the timeline (${pillAt.gap.toFixed(0)} px over it, centred on it), clear of the crosshair`);
  // Zoom: a pinch enlarges the camera picture about its middle, and the drawn world with it
  const unzoomed = await inApp(arPage, () => ({ focal: window.__skylinear.focalPx(), zoom: window.__skylinear.app.zoom }));
  await inApp(arPage, () => {
    const cv = document.getElementById('view'), r = cv.getBoundingClientRect();
    const ev = (type, id, x) => cv.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: r.left + x, clientY: r.top + 420, bubbles: true, isPrimary: id === 1 }));
    ev('pointerdown', 1, 150); ev('pointerdown', 2, 240);
    for (let k = 1; k <= 6; k++) ev('pointermove', 2, 240 + 15 * k);    // 90 px apart → 180
    ev('pointerup', 2, 330); ev('pointerup', 1, 150);
  });
  const zoomed = await inApp(arPage, () => ({ zoom: window.__skylinear.app.zoom, focal: window.__skylinear.focalPx(), tf: document.getElementById('cam').style.transform,
    pill: document.getElementById('zoomVal').textContent, fov: window.__skylinear.settings.vFovDeg, auto: window.__skylinear.settings.autoScale }));
  ok(Math.abs(zoomed.zoom - 2) < 0.01 && /scale\(2/.test(zoomed.tf) && Math.abs(zoomed.focal / unzoomed.focal - 2) < 0.01 && zoomed.pill === '2×' && zoomed.auto !== false,
    `a pinch zooms the camera view 2× (the picture “${zoomed.tf}”, the drawn world with it, the pill says ${zoomed.pill}) and leaves the lines’ scale alone (${zoomed.fov}°, Auto scale on)`);
  // Align's picture is the part on screen: zoomed 2×, a pixel shows what the unzoomed picture shows half as far from the middle
  const crop = await inApp(arPage, async () => {
    const { captureFrame } = await import('./js/align.js');
    const v = document.getElementById('cam'), cv = document.getElementById('view');
    const a = captureFrame(v, cv.clientWidth, cv.clientHeight, 160, 1), A = new Uint8ClampedArray(a.data), w = a.width, hh = a.height;
    const b = captureFrame(v, cv.clientWidth, cv.clientHeight, 160, 2);
    let same = 0, other = 0, n = 0;
    for (let y = 8; y < hh - 8; y += 2) for (let x = 8; x < w - 8; x += 2) {
      const i = (y * w + x) * 4, j = (Math.round(hh / 2 + (y - hh / 2) / 2) * w + Math.round(w / 2 + (x - w / 2) / 2)) * 4;
      for (let c = 0; c < 3; c++) { same += Math.abs(b.data[i + c] - A[j + c]); other += Math.abs(b.data[i + c] - A[i + c]); }
      n += 3;
    }
    return { same: same / n, other: other / n };
  });
  ok(crop.same < 0.5 * crop.other, `zoomed, Align reads the part on screen: each pixel matches the unzoomed picture half as far from the middle (${crop.same.toFixed(1)} apart, against ${crop.other.toFixed(1)} uncropped)`);
  // zoomed in, Align by itself reads the whole camera picture (the zoom is only the video blown up): the compass shifts by 3°, and it follows
  await inApp(arPage, () => { window.__truth.yaw = 38.5; });
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 38.5) < 0.3, null, { timeout: 20000 });
  const nearZoomed = await inApp(arPage, () => window.__skylinear.align.seen.focal / window.__skylinear.focalPx());
  ok(Math.abs(nearZoomed - 0.5) < 0.01, `zoomed in 2×, Align by itself still matches (the compass 3° further out: followed), reading the whole, sharper picture rather than the part blown up on screen (its focal length ${nearZoomed.toFixed(2)} of the view's)`);
  // zoomed in, the Align button's wide look reads the whole camera picture, not just the part on screen
  const wideZoomed = await inApp(arPage, () => {
    document.getElementById('btnAlign').click();                      // (it matches at once: read what it saw before the next look)
    return { ratio: window.__skylinear.align.seen.focal / window.__skylinear.focalPx(), yaw: window.__skylinear.app.tracker.manualYaw };
  });
  ok(Math.abs(wideZoomed.ratio - 0.5) < 0.01 && Math.abs(wideZoomed.yaw - 38.5) < 0.3,
    `zoomed in 2×, the Align button reads the whole picture the camera takes (more skyline to match), and matches (${wideZoomed.yaw.toFixed(2)}°)`);
  await inApp(arPage, () => window.__skylinear.resetAlignment());     // (it held the view there: let go again)
  await arPage.click('#btnZoom');
  ok(await inApp(arPage, () => window.__skylinear.app.zoom === 1 && document.getElementById('cam').style.transform === ''), 'a tap on the pill: back to 1×');
  // Scaled by hand: the ruler opens a slider; using it turns Auto scale off, and the skyline then leaves the scale alone
  const fovSky = await inApp(arPage, () => window.__skylinear.settings.vFovDeg);
  await arPage.click('#btnScaleHand');
  await inApp(arPage, () => { const r = document.getElementById('rngScale'); r.value = String(Number(r.value) - 60); r.dispatchEvent(new Event('input', { bubbles: true })); });
  const hand = await inApp(arPage, () => ({ fov: window.__skylinear.settings.vFovDeg, auto: window.__skylinear.settings.autoScale, pressed: document.getElementById('btnAutoScale').getAttribute('aria-pressed'), toast: document.getElementById('toast')?.textContent ?? '' }));
  ok(hand.auto === false && hand.pressed === 'false' && hand.fov > fovSky + 2,
    `the slider makes the lines smaller (${fovSky}° → ${hand.fov}°) and turns Auto scale off (the button’s dot goes out)`);
  await arPage.waitForTimeout(4500);
  ok(Math.abs(await inApp(arPage, () => window.__skylinear.settings.vFovDeg) - hand.fov) < 0.01, 'scaled by hand, it stays as the hand put it while the skyline keeps matching');
  await arPage.click('#btnScaleHand');
  await arPage.click('#btnAutoScale');
  const autoBack = await arPage.waitForFunction((t) => {
    const S = window.__skylinear;
    return S.settings.autoScale === true && Math.abs(S.settings.vFovDeg - window.__fovTrue) < 0.8 ? { fov: S.settings.vFovDeg, truth: window.__fovTrue } : false;
  }, null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  ok(autoBack, `the Auto scale button turns it on again and scales the lines to the skyline at once (${hand.fov}° → ${autoBack?.fov}°, truly ${autoBack?.truth.toFixed(1)}°)`);
  // The compass far out — beyond the puzzle's ±45° and the old ±90° limit: the skyline is searched all the way round
  await inApp(arPage, () => {
    window.__sawCircle = null;
    window.__pollCircle = setInterval(() => { const l = window.__skylinear.align.last; if (!window.__sawCircle && l?.search?.why === 'auto' && l.yawOk) window.__sawCircle = { ms: l.ms, pick: l.search.pick, s: l.s }; }, 50);
    window.__truth.yaw = 150;
  });
  const round = await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 150) < 0.3 && window.__sawCircle, null, { timeout: 45000 })
    .then(() => inApp(arPage, () => { clearInterval(window.__pollCircle); return { yaw: window.__skylinear.app.tracker.manualYaw, saw: window.__sawCircle }; })).catch(() => null);
  ok(round, `the real skyline 111° further round: three wide looks miss, the search all the way round finds it and turns the view there (${round?.yaw.toFixed(2)}°; score ${round?.saw.pick.score.toFixed(2)}, rival ${round?.saw.pick.distinct.toFixed(2)}, ${round?.saw.ms} ms over five looks)`);
  // … and the lines' scale with it: the camera 10% wider than drawn, the compass the other way round
  await inApp(arPage, () => {
    const S = window.__skylinear;
    window.__fovTrue = 2 * Math.atan(Math.tan(S.settings.vFovDeg / 2 * Math.PI / 180) * 1.1) * 180 / Math.PI;
    window.__truth.yaw = -100;
  });
  const round2 = await arPage.waitForFunction(() => {
    const S = window.__skylinear;
    return Math.abs(S.app.tracker.manualYaw + 100) < 0.3 && Math.abs(S.settings.vFovDeg - window.__fovTrue) < 1 ? { yaw: S.app.tracker.manualYaw, fov: S.settings.vFovDeg, truth: window.__fovTrue } : false;
  }, null, { timeout: 60000 }).then(h => h.jsonValue()).catch(() => null);
  const r2end = round2 ?? await inApp(arPage, () => ({ yaw: window.__skylinear.app.tracker.manualYaw, fov: window.__skylinear.settings.vFovDeg, truth: window.__fovTrue, last: window.__skylinear.align.last?.search }));
  ok(round2, `the compass 110° out the other way and the camera 10% wider: found all the way round, and the lines scaled to it (${r2end.yaw.toFixed(2)}°, ${r2end.fov}°, truly ${r2end.truth.toFixed(1)}°)`);
  // the Align button does the same at once — and the search all round asks the sky model too (here a stand-in
  // that has no answer, so the line is found the old way): it used to read the old line alone
  await inApp(arPage, () => {
    window.__modelAsked = [];
    window.__skylinear.align.skyModel = (img, ctx) => { window.__modelAsked.push(ctx && Number.isFinite(ctx.r0) && Number.isFinite(ctx.r1) && !!ctx.basis); return null; };
    // (caught as it comes: Align by itself's next look, near the view the button held, soon takes its place)
    window.__sawBtn = null;
    window.__pollBtn = setInterval(() => { const l = window.__skylinear.align.last; if (!window.__sawBtn && l?.search?.why === 'button') window.__sawBtn = l.search.why; }, 20);
    window.__truth.yaw = 60;
  });
  await arPage.click('#btnAlign');
  const btnRound = await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 60) < 0.3, null, { timeout: 8000 }).then(() => true).catch(() => false);
  const asked = await inApp(arPage, () => { window.__skylinear.align.skyModel = null; clearInterval(window.__pollBtn); return { n: window.__modelAsked.length, all: window.__modelAsked.every(Boolean), search: window.__sawBtn }; });
  ok(btnRound, `the Align button with the compass 160° out: no fit near, so it looks all the way round at once and turns the view there (${(await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw)).toFixed(2)}°)`);
  ok(asked.n >= 2 && asked.all && asked.search === 'button', `the search all the way round asks the sky model for the picture, with the rows to read (${asked.n} times, the wide look first; ${asked.all ? 'all with' : 'NOT all with'} the rows, the search “${asked.search}”)`);
  // the button holds the view where it put it; let go, and with the world back within the puzzle's reach it finds it again
  await inApp(arPage, () => { window.__skylinear.resetAlignment(); window.__truth.yaw = 35.5; });
  await arPage.waitForFunction(() => Math.abs(window.__skylinear.app.tracker.manualYaw - 35.5) < 0.3, null, { timeout: 30000 });
  // Where you stand: this terrain has no hills close by to show parallax, so six sure fits are handed in as if
  // near hills had put you 8 m east of the fix and your eyes 3 m higher — the view is worked out again from there.
  const fix0 = await inApp(arPage, () => {
    const S = window.__skylinear, app = S.app;
    app.gpsAccuracy = 8;
    const at = { ...app.pos };
    for (let k = 0; k < 6; k++) {
      S.align.learn({ yawOk: true, coverage: 0.9, z: 1, sigmaZoom: Infinity, farCols: 0, onGps: true, nearCols: 120,
        sigmaPosM: 1.5, sigmaUpM: 0.8, E: 8 + (k % 2 ? 0.4 : -0.4), N: 0.2, U: 3, pos0: at, eye0: 0, fov0: S.settings.vFovDeg });
    }
    return { pos: at, fix: app.gpsFix };
  });
  const nudged = await arPage.waitForFunction((b) => {
    const a = window.__skylinear.app;
    if (!(a.eyeNudge > 2) || a.pos.lon === b.pos.lon) return false;
    return { east: (a.pos.lon - b.pos.lon) * 111320 * Math.cos(b.pos.lat * Math.PI / 180), north: (a.pos.lat - b.pos.lat) * 111320, eye: a.eyeNudge };
  }, fix0, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  ok(nudged && Math.abs(nudged.east - 8) < 0.5 && Math.abs(nudged.north - 0.2) < 0.5 && Math.abs(nudged.eye - 3) < 0.2,
    `six fits that agree you stand 8 m east and 3 m higher: the view is drawn from there (${nudged ? `${nudged.east.toFixed(1)} m east, eyes ${nudged.eye.toFixed(1)} m higher` : 'not moved'})`);
  // switched off, it leaves the view alone
  await arPage.click('#btnSettings');
  await arPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  ok(await inApp(arPage, () => document.getElementById('chkAutoAlign').checked), 'Settings → Camera and compass: “Align by itself”, on');
  const dev = await inApp(arPage, () => ({ rows: [...document.querySelectorAll('#deviceInfo dt')].map(d => [d.textContent, d.nextElementSibling.textContent]),
    auto: document.getElementById('chkAutoScale').checked }));
  ok(dev.auto && dev.rows.some(([k]) => k === 'In use') && dev.rows.some(([k, v]) => k === 'Zoom' && /1×–4×/.test(v)) && dev.rows.some(([k, v]) => k === 'Lines’ scale' && /measured from the skyline/.test(v)),
    `Settings → Camera and compass: “Scale the lines by itself” on, and the phone and its camera (${dev.rows.map(r => r.join(': ')).join('; ')})`);
  await arPage.click('#chkAlignSeen');
  ok(await inApp(arPage, () => window.__skylinear.settings.showAlignSeen === true), 'Settings → Experimental: “Show what Align sees” switches the line on');
  // the sky model: switched on, it loads in a worker, reads the whole camera picture, and Align's line comes from its answer
  await arPage.click('#chkAiSky');
  const ai = await arPage.waitForFunction(() => {
    const S = window.__skylinear, st = S.skyMask.maskState(), m = S.skyMask.latestMask(), seen = S.align.seen;
    if (!st.ready || !m || !seen?.model) return false;
    const at = (map, fx, fy) => map[Math.floor(fy * m.h) * m.w + Math.floor(fx * m.w)];
    return { weights: st.info.weights, ms: m.ms, w: m.w, h: m.h, skyTop: at(m.sky, 0.5, 0.04), landLow: at(m.land, 0.5, 0.97),
      cols: seen.pts.filter(Boolean).length, of: seen.pts.length, tint: !!S.renderer.alignMask, status: document.getElementById('aiSkyStatus').textContent };
  }, null, { timeout: 40000 }).then(h => h.jsonValue()).catch(() => null);
  const sees = await arPage.waitForFunction(() => {
    const S = window.__skylinear, s = S.renderer.alignSees, el = document.getElementById('seesInfo'), seen = S.align.seen;
    if (!s || el.classList.contains('hidden') || !el.textContent) return false;
    const pts = s.dirs.filter(Boolean);
    return { text: el.textContent, mountains: s.mountains, kinds: [...new Set(pts.map(d => d.kind))], world: pts.every(d => Number.isFinite(d.az) && Number.isFinite(d.el)),
      seenWorld: seen.pts.filter(Boolean).every(p => Number.isFinite(p.az) && Number.isFinite(p.el)), tintPose: !!S.renderer.alignMask?.basis };
  }, null, { timeout: 15000 }).then(h => h.jsonValue()).catch(() => null);
  ok(sees && /^(Mountains seen|Too little mountain|No mountains seen|No skyline seen)/.test(sees.text) && /\nAlign/.test(sees.text) && sees.world && sees.seenWorld && sees.tintPose,
    `under the compass, what the sky model sees and what Align made of it (“${sees?.text.replace('\n', ' / ')}”); its line, Align's and the tint are kept with the bearing they were seen at, so they stay on the land as the phone moves`);
  ok(ai && ai.skyTop > 0.5 && ai.landLow > 0.5 && ai.cols > 0.6 * ai.of && ai.tint && /^Ready: [\d,]+ weights/.test(ai.status),
    `Settings → Experimental: “Sky model (AI)” loads the model in a worker (“${ai?.status}”); it calls the top of the camera picture sky (${ai?.skyTop?.toFixed(2)}) and the bottom land (${ai?.landLow?.toFixed(2)}), Align’s line comes from it in ${ai?.cols} of ${ai?.of} columns, and “Show what Align sees” tints the view with it`);
  // frames collected for the next model: kept, handed on as one zip, cleared with two taps
  await arPage.click('#btnCollect');
  const got = await inApp(arPage, async () => {
    const C = window.__skylinear.collect;
    await C.step(true);
    await C.step(true);
    const z = C.framesZip();
    return { st: C.state(), sig: String.fromCharCode(z[0], z[1]), info: document.getElementById('collectInfo').textContent };
  });
  ok(got.st.on && got.st.count === 2 && got.sig === 'PK' && /^2\/200/.test(got.info),
    `“Collect frames for the sky model” keeps a camera frame every few seconds (${got.info})`);
  const [zdl] = await Promise.all([arPage.waitForEvent('download', { timeout: 10000 }), arPage.click('#btnCollectShare')]);
  const zbytes = await readFile(await zdl.path());
  // the zip's directory: each entry's name, size and where its data starts
  const endAt = zbytes.length - 22, entries = {};
  for (let i = zbytes.readUInt32LE(endAt + 16), k = 0; k < zbytes.readUInt16LE(endAt + 10); k++) {
    const n = zbytes.readUInt16LE(i + 28), size = zbytes.readUInt32LE(i + 20), at = zbytes.readUInt32LE(i + 42);
    const name = zbytes.subarray(i + 46, i + 46 + n).toString('utf8');
    const start = at + 30 + zbytes.readUInt16LE(at + 26) + zbytes.readUInt16LE(at + 28);
    entries[name] = zbytes.subarray(start, start + size);
    i += 46 + n;
  }
  const names = Object.keys(entries);
  const frame1 = JSON.parse(entries['frames/0001.json']?.toString('utf8') ?? '{}');
  ok(/^skylinear-frames-.*\.zip$/.test(zdl.suggestedFilename()) && names.join(',') === 'manifest.json,frames/0001.jpg,frames/0001.json,frames/0002.jpg,frames/0002.json' &&
     frame1.analysis?.drawn.length > 320 && frame1.pose && frame1.skyModel?.setting === true && frame1.skyModel.ready === true && entries['frames/0001.jpg'][0] === 0xff,
    `with no share sheet, “Share” saves them as one zip (${zdl.suggestedFilename()}: ${names.length} files, each frame with its pose and the drawn skyline)`);
  await arPage.click('#btnCollectClear');
  await arPage.click('#btnCollectClear');
  await arPage.click('#btnCollect');
  ok(await inApp(arPage, () => { const st = window.__skylinear.collect.state(); return st.count === 0 && !st.on; }), '“Clear”, tapped twice, drops them; “Stop” stops');
  await arPage.click('#chkAiSky');
  ok(await inApp(arPage, () => !window.__skylinear.skyMask.maskState().on && !window.__skylinear.settings.aiSky), 'the sky model switched off: its worker is gone');
  await arPage.click('#btnResetCal');
  const backToFix = await arPage.waitForFunction((b) => {
    const a = window.__skylinear.app;
    return a.eyeNudge === 0 && Math.abs(a.pos.lat - b.fix.lat) < 1e-7 && Math.abs(a.pos.lon - b.fix.lon) < 1e-7;
  }, fix0, { timeout: 15000 }).then(() => true).catch(() => false);
  ok(backToFix, 'Reset (Settings → Alignment) draws the view from the GPS fix again, at the usual eye height');
  await arPage.click('#chkAutoAlign');
  // and a camera frame saved for tuning, from the same Settings
  const [dl] = await Promise.all([arPage.waitForEvent('download', { timeout: 10000 }), arPage.click('#btnSaveFrame')]);
  const saved = JSON.parse(await readFile(await dl.path(), 'utf8'));
  ok(/^skylinear-frame-.*\.json$/.test(dl.suggestedFilename()) && saved.kind === 'skylinear-align-frame' && /^data:image\/jpeg/.test(saved.image) &&
     saved.analysis.drawn.length > 320 && typeof saved.match.yawOk === 'boolean' && saved.position?.lat && 'zoom' in saved.match && saved.pose.learned,
    `“Save a camera frame for tuning Align” saves the picture, the drawn skyline, the pose and the match (${dl.suggestedFilename()}; the fit saw ${saved.match.nearCols} columns of hills within 1.5 km, ${saved.match.farCols} of far ridge, zoom ${saved.match.zoom?.toFixed(4)})`);
  await arPage.click('#btnCloseSettings');
  const yawOff = await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw);
  await inApp(arPage, () => { window.__truth.yaw = 2; });
  await arPage.waitForTimeout(2500);
  const offAfter = await inApp(arPage, () => ({ yaw: window.__skylinear.app.tracker.manualYaw, auto: document.getElementById('btnAlign').dataset.auto }));
  ok(Math.abs(offAfter.yaw - yawOff) < 0.01 && offAfter.auto === 'off',
    `switched off, it leaves the view alone, though the compass error changes (${yawOff.toFixed(2)}° → ${offAfter.yaw.toFixed(2)}°)`);
  // the compass correction kept for where you stand: Reset forgot it; one kept here yesterday is where the next session starts
  ok(await inApp(arPage, () => JSON.parse(localStorage.getItem('skylinear.corrections') ?? '[]').length === 0), 'Reset forgot the compass correction kept for where you stand');
  await inApp(arPage, () => {
    const S = window.__skylinear, fix = S.app.gpsFix;
    localStorage.setItem('skylinear.corrections', JSON.stringify([{ lat: fix.lat + 0.0002, lon: fix.lon, yaw: 20, at: Date.now() - 864e5 - 60000, src: 'hand' }]));
    S.align.newSession();
  });
  const recalled = await arPage.waitForFunction(() => {
    const y = window.__skylinear.app.tracker.manualYaw;
    const toast = [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).find(t => /correction here last time/.test(t));
    return Math.abs(y - 20) < 0.01 && toast ? toast : false;
  }, null, { timeout: 5000 }).then(h => h.jsonValue()).catch(() => null);
  ok(recalled, `a session that starts 22 m from where a correction was kept yesterday starts from it: “${recalled}”`);

  // Follow the phone's compass — the default since 1.46. Switched on (Align by itself on again), after a Reset: the
  // view turns with the compass all the time, as the iPhone's Compass app, and nothing is held.
  await inApp(arPage, () => {
    // (the switches as Settings shows them: switched on, each tells the app)
    for (const id of ['chkAutoAlign', 'chkCompassLeads']) {
      const c = document.getElementById(id);
      c.checked = true;
      c.dispatchEvent(new Event('change'));
    }
    // (the camera's scale as drawn, the compass right: nothing for Align to put right but what it finds itself)
    window.__pull = 0; window.__truth.yaw = 0; window.__fovTrue = window.__skylinear.settings.vFovDeg;
    window.__skylinear.resetAlignment();
  });
  const leadsOn = await inApp(arPage, () => {
    const S = window.__skylinear, t = S.app.tracker;
    return { leads: S.settings.compassLeads, follows: t.followCompass, held: t.held, yaw: t.manualYaw };
  });
  // a correction kept here yesterday is not brought back: the view starts from the compass
  await inApp(arPage, () => {
    const S = window.__skylinear, fix = S.app.gpsFix;
    localStorage.setItem('skylinear.corrections', JSON.stringify([{ lat: fix.lat + 0.0002, lon: fix.lon, yaw: 20, at: Date.now() - 864e5 - 60000, src: 'hand' }]));
    S.align.newSession();
  });
  const settled0 = await arPage.waitForFunction(() => document.getElementById('btnAlign').dataset.auto === 'locked' ? { y: window.__skylinear.app.tracker.manualYaw } : false,
    null, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => null);
  await arPage.waitForTimeout(1500);
  const y0 = await inApp(arPage, () => window.__skylinear.app.tracker.manualYaw);
  ok(leadsOn.leads && leadsOn.follows && !leadsOn.held && settled0 != null && Math.abs(y0 - 20) > 10 && Math.abs(y0) < 3,
    `Settings → Follow the phone’s compass, on: the view turns with the phone’s compass, nothing held; a correction kept here yesterday (20°) is not brought back — the view starts from the compass, and Align fine-tunes it (${y0.toFixed(1)}°)${settled0 == null ? ' — not locked' : ''}`);
  // the compass 6° out: within the band (the phone gives no accuracy here: ±10°), Align fine-tunes it by itself
  await inApp(arPage, () => { window.__truth.yaw = 6; });
  const fine6 = await arPage.waitForFunction((b) => {
    const y = window.__skylinear.app.tracker.manualYaw;
    return Math.abs(y - (b + 6)) < 0.4 ? { y } : false;
  }, y0, { timeout: 25000 }).then(h => h.jsonValue()).then(v => v.y).catch(() => null);
  ok(fine6 != null, `the compass 6° out: within the ±10° Align moves by itself, it fits the lines to the mountains (${fine6?.toFixed(2)}°, truly ${(y0 + 6).toFixed(2)}°)`);
  // 25° out: not taken by itself — it says where it sees the skyline; ⌖ aligns there
  await inApp(arPage, () => { window.__truth.yaw = 25; });
  const toldFar = await arPage.waitForFunction(() => {
    const t = [...document.querySelectorAll('#toasts .toast')].map(x => x.textContent).find(x => /^Align sees the skyline \d+° from where the compass points/.test(x));
    return t ? { t, yaw: window.__skylinear.app.tracker.manualYaw } : false;
  }, null, { timeout: 45000 }).then(h => h.jsonValue()).catch(() => null);
  await arPage.click('#btnAlign');
  const tapped25 = await arPage.waitForFunction((b) => {
    const y = window.__skylinear.app.tracker.manualYaw;
    return Math.abs(y - (b + 25)) < 0.5 ? { y } : false;
  }, y0, { timeout: 8000 }).then(h => h.jsonValue()).then(v => v.y).catch(() => null);
  ok(toldFar && Math.abs(toldFar.yaw - (y0 + 6)) < 1 && tapped25 != null,
    `25° out, beyond the band: the view is left with the compass (${toldFar ? toldFar.yaw.toFixed(1) : '?'}°), and Align says so — “${toldFar?.t ?? 'not told'}”; ⌖ aligns there (${tapped25?.toFixed(2)}°)`);
  // the compass moving 6° (a magnet, a recalibration): nothing held, the view turns with it, as the Compass app would
  await arPage.waitForTimeout(1000);          // (the drawing caught up with ⌖'s turn)
  const snap = () => inApp(arPage, () => { const S = window.__skylinear, t = S.app.tracker; return { heading: S.app.lastResult.heading, held: t.held, follows: t.followCompass, yaw: t.manualYaw, alpha: t.alpha }; });
  const viewBefore = await snap(), headingBefore = viewBefore.heading;
  await inApp(arPage, () => { window.__pull = 6; });
  await arPage.waitForTimeout(1500);
  const pulledView = await snap();
  const turnedBy = ((pulledView.heading - headingBefore + 540) % 360) - 180;
  ok(!pulledView.held && Math.abs(Math.abs(turnedBy) - 6) < 1,
    `the compass pulled 6° by a magnet: nothing is held, the view turns with the compass (${turnedBy.toFixed(1)}°) — as the iPhone’s Compass app would show it${Math.abs(Math.abs(turnedBy) - 6) < 1 ? '' : ` ${JSON.stringify({ viewBefore, pulledView })}`}`);
  await inApp(arPage, () => { window.__pull = 0; window.__truth.yaw = 0; window.__skylinear.resetAlignment(); });

  // Following the compass at night, the moon in the picture. The sky model calls the whole sky land, as it nearly did
  // one dark night (just under the moon in 9 of 11 pictures): a moon well over the terrain is taken all the same.
  // Align aligns to it by itself — 4° from the compass, within the band — looks for it several times a second while
  // it is followed, and the readout says the moon leads. The compass then wandering 3° (a magnet; tilted, the
  // compass's own error) does not take the view off the moon: Align takes the wander out at once.
  const facing3 = await inApp(arPage, () => window.__pose.alpha);
  await inApp(arPage, () => {
    const S = window.__skylinear;
    S.align.now = () => new Date('2026-12-20T00:45:00Z');
    window.__night = { lampDeg: 0 };
    window.__truth.yaw = 4;
    S.align.skyModel = (img) => new Float32Array(img.width * img.height).fill(0.08);   // land, surely, everywhere
    S.resetAlignment();
  });
  await faceMoon(4);
  const moonLed = await arPage.waitForFunction(() => {
    const S = window.__skylinear, t = S.app.tracker, f = S.align.sky?.fix, sub = document.getElementById('roSub').textContent;
    return Math.abs(t.manualYaw - 4) < 0.3 && f?.kind === 'moon' && /moon leads/.test(sub) ? { yaw: t.manualYaw, by: S.align.held.by, sub } : false;
  }, null, { timeout: 30000 }).then(h => h.jsonValue()).catch(() => null);
  const looks0 = await inApp(arPage, () => window.__skylinear.align.skyLooks ?? 0);
  await arPage.waitForTimeout(2000);
  const looksPerS = ((await inApp(arPage, () => window.__skylinear.align.skyLooks ?? 0)) - looks0) / 2;
  ok(moonLed && !moonLed.by && looksPerS >= 3,
    `at night, following the compass, the sky model calling the sky land: Align aligns to the moon by itself (${moonLed?.yaw?.toFixed(2)}°, truly 4°), looks for it ${looksPerS.toFixed(1)} times a second, and the readout says so — “${moonLed?.sub?.split('·').pop().trim() ?? 'not aligned'}”`);
  await arPage.waitForTimeout(800);
  const onMoon = await inApp(arPage, () => ({ heading: window.__skylinear.app.lastResult.heading, yaw: window.__skylinear.app.tracker.manualYaw }));
  const pulledAt = Date.now();
  await inApp(arPage, () => { window.__pull = 3; });
  const keptOn = await arPage.waitForFunction((v) => {
    const S = window.__skylinear, d = ((S.app.lastResult.heading - v.heading + 540) % 360) - 180, dy = S.app.tracker.manualYaw - v.yaw;
    return Math.abs(d) < 0.25 && Math.abs(Math.abs(dy) - 3) < 0.3 ? { d, dy } : false;
  }, onMoon, { polling: 50, timeout: 8000 }).then(h => h.jsonValue()).catch(() => null);
  const keptMs = Date.now() - pulledAt;
  if (!keptOn) {
    console.log(await inApp(arPage, () => {
      const S = window.__skylinear, t = S.app.tracker;
      return JSON.stringify({ heading: S.app.lastResult.heading, yaw: t.manualYaw, held: S.align.held, fix: S.align.sky?.fix ? { turn: S.align.sky.fix.turnDeg, sigma: S.align.sky.fix.sigmaDeg } : null,
        bodies: S.align.sky?.bodies?.map(b => ({ kind: b.kind, why: b.why, clear: b.clearDeg })), ask: !!S.align.skyAsk, last: S.align.last?.reason, wide: S.align.last?.wide,
        auto: document.getElementById('btnAlign').dataset.auto, sub: document.getElementById('roSub').textContent,
        toasts: [...document.querySelectorAll('#toasts .toast')].map(x => x.textContent) });
    }));
  }
  ok(keptOn, `the compass wandering 3° then: the moon leads — Align takes the wander out (${keptOn ? keptOn.dy.toFixed(2) : '?'}°) and the view is back on the moon within ${(keptMs / 1000).toFixed(1)} s (${keptOn ? keptOn.d.toFixed(2) : '?'}° from where it was)`);
  await inApp(arPage, (a) => {
    const S = window.__skylinear;
    window.__pull = 0; window.__night = null; window.__truth.yaw = 0; window.__pose.alpha = a;
    S.align.skyModel = null; S.align.now = null;
    S.resetAlignment();
  }, facing3);

  // The big map over the camera view: nothing under it is drawn, and Align does not look at the camera meanwhile —
  // the map has the phone to itself (zooming in close stuttered while both went on underneath). The map's slice of
  // view still turns with the phone. Closed, the view is drawn and Align looks again.
  await inApp(arPage, () => {
    const S = window.__skylinear, render = S.renderer.render, source = S.align.frameSource;
    window.__count = { renders: 0, looks: 0, ms: 0 };
    window.__source = source;
    S.renderer.render = function (...a) {
      const t0 = performance.now();
      try { return render.apply(this, a); } finally { window.__count.renders++; window.__count.ms += performance.now() - t0; }
    };
    S.align.frameSource = (...a) => { window.__count.looks++; return source(...a); };
    window.__jiggle = setInterval(() => { window.__pose.alpha = (window.__pose.alpha + 0.3) % 360; }, 100);   // held in the hand
  });
  await arPage.click('#map');
  await arPage.waitForFunction(() => window.__skylinear.devMap?.isOpen, null, { timeout: 20000 });
  await arPage.waitForTimeout(500);
  const coveredFrom = await inApp(arPage, () => ({ ...window.__count, heading: window.__skylinear.app.lastResult.heading }));
  await arPage.waitForTimeout(2000);
  const covered = await inApp(arPage, () => ({ ...window.__count, heading: window.__skylinear.app.lastResult.heading, cone: window.__skylinear.devMap.getScene().heading }));
  await arPage.click('#btnDmClose');
  await arPage.waitForFunction(() => !window.__skylinear.devMap?.isOpen, null, { timeout: 5000 });
  await arPage.waitForTimeout(2000);
  const uncovered = await inApp(arPage, () => {
    const S = window.__skylinear;
    clearInterval(window.__jiggle);
    delete S.renderer.render;                          // the class's own again
    S.align.frameSource = window.__source;
    return { ...window.__count };
  });
  const mapTurned = ((covered.heading - coveredFrom.heading + 540) % 360) - 180;
  ok(covered.renders === coveredFrom.renders && covered.looks === coveredFrom.looks && Math.abs(Math.abs(mapTurned) - 6) < 1.5 && covered.cone === covered.heading,
    `the big map over the camera view: nothing drawn under it and no look at the camera for 2 s while the phone turned, the map’s slice of view turning with it (${mapTurned.toFixed(1)}°)${covered.renders === coveredFrom.renders && covered.looks === coveredFrom.looks ? '' : ` ${JSON.stringify({ coveredFrom, covered })}`}`);
  ok(uncovered.renders - covered.renders > 20 && uncovered.looks > covered.looks,
    `closed, the view is drawn again (${uncovered.renders - covered.renders} frames in 2 s, ${((uncovered.ms - covered.ms) / (uncovered.renders - covered.renders)).toFixed(1)} ms each here — time the map now has) and Align looks again (${uncovered.looks - covered.looks} looks)`);

  // Settings → Testing: the version running, and a clean test — the app's saved copy cleared (terrain kept), the
  // page loaded again, Align's test settings on, kept corrections forgotten, frames collected
  const version = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
  await inApp(arPage, async () => {
    await (await caches.open('skylinear-shell-v1')).put('/old.js', new Response('old'));
    await (await caches.open('skylinear-tiles-v1')).put('/tile.png', new Response('tile'));
    const S = window.__skylinear;
    S.settings.aiSky = false; S.settings.showAlignSeen = false; S.settings.autoScale = false; S.settings.noGps = true;
    S.settings.outlines = false; S.settings.terrainOver = false; S.settings.fovCalibrated = true; S.settings.fovFrom = 'skyline';
    S.settings.sunMoon = false; S.settings.compassLeads = false;
  });
  const keptBefore = await inApp(arPage, () => localStorage.getItem('skylinear.corrections'));
  await arPage.click('#btnSettings');
  await arPage.waitForSelector('#settingsPanel:not(.hidden)', { timeout: 5000 });
  const shown = await inApp(arPage, () => document.getElementById('appVersion').textContent);
  await arPage.click('#btnCleanTest');
  const armedText = await inApp(arPage, () => document.getElementById('btnCleanTest').textContent);
  ok(shown === version && /start it\?/i.test(armedText), `Settings → Testing shows the version running (${shown}), and a clean test asks once more (“${armedText}”)`);
  await Promise.all([arPage.waitForEvent('load', { timeout: 15000 }), arPage.click('#btnCleanTest')]);
  const clean = await arPage.waitForFunction(() => {
    const note = [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).find(t => /^Clean test, version/.test(t));
    return note && window.__skylinear ? note : false;
  }, null, { timeout: 15000 }).then(h => h.jsonValue()).catch(() => null);
  const afterClean = await inApp(arPage, async () => {
    const S = window.__skylinear, keys = await caches.keys();
    return { aiSky: S.settings.aiSky, seen: S.settings.showAlignSeen, scale: S.settings.autoScale, auto: S.settings.autoAlign, noGps: S.settings.noGps,
      outlines: S.settings.outlines, over: S.settings.terrainOver, fovCal: S.settings.fovCalibrated, sunMoon: S.settings.sunMoon, leads: S.settings.compassLeads,
      kept: localStorage.getItem('skylinear.corrections'), shell: keys.filter(k => k.startsWith('skylinear-shell-')).length, tiles: keys.includes('skylinear-tiles-v1'),
      collecting: S.collect.state().on };
  });
  ok(clean && afterClean.aiSky && afterClean.seen && afterClean.scale && afterClean.auto && afterClean.outlines && afterClean.over && afterClean.sunMoon && afterClean.leads && !afterClean.fovCal && afterClean.noGps === false &&
     afterClean.kept === keptBefore && afterClean.shell === 0 && afterClean.tiles && afterClean.collecting,
    `tapped again, the page loads afresh: the app's saved copy gone, terrain and kept corrections stay; the sky model, Show what Align sees, Auto scale, Align by itself, its inner outlines, the sun and moon, the 3D terrain over the camera and Follow the phone’s compass on, Track without GPS off, the lines' scale from the lens again, frames collected — “${clean}”`);

  ok(errors.length === 0, `no errors on the page${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} finally {
  await browser.close();
  await site.close();
}

console.log(`\nBROWSER: ${pass} checks passed`);
