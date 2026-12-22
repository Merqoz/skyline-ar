// ---------------------------------------------------------------------------
// The phone and its cameras, as far as a web page can tell.
//
// Android's Chrome says the model when asked (User-Agent Client Hints).
// Safari on an iPhone never does: the page sees the screen's size, its
// pixel density and, once the camera is allowed, the names of the cameras
// on the back ("Back Camera", "Back Ultra Wide Camera", "Back Telephoto
// Camera", and the lens-switching "Dual" and "Triple" ones) — enough to
// narrow it to a few models, and to tell whether the main camera is the
// 24 mm lens of the Pro models since the 14 Pro or the 26 mm of the others.
// That lens sets how wide the camera sees: the starting field of view, until
// the skyline measures it (Align, app/autoalign.js).
//
// Camera names are in the phone's own language; the words below cover
// English and the common European ones, and anything not recognised is
// simply not used.
// ---------------------------------------------------------------------------

const RAD = 180 / Math.PI;

// iPhones by screen (CSS px, portrait) and pixel density: [models, the main camera's 35 mm-equivalent focal
// length (mm), whether it has a telephoto camera]. A screen shared by Pro and plain models is told apart by the
// telephoto camera on the back.
const IPHONES = [
  { w: 320, h: 568, dpr: 2, models: [['iPhone SE (1st generation), 5s or 5', 29, false]] },
  { w: 375, h: 667, dpr: 2, models: [['iPhone SE (2nd or 3rd generation), 8, 7, 6s or 6', 28, false]] },
  { w: 414, h: 736, dpr: 3, models: [['iPhone 8 Plus or 7 Plus', 28, true], ['iPhone 6s Plus or 6 Plus', 29, false]] },
  { w: 375, h: 812, dpr: 3, models: [['iPhone 11 Pro or XS', 26, true], ['iPhone 13 mini or 12 mini', 26, false]] },
  { w: 414, h: 896, dpr: 2, models: [['iPhone 11 or XR', 26, false]] },
  { w: 414, h: 896, dpr: 3, models: [['iPhone 11 Pro Max or XS Max', 26, true]] },
  { w: 390, h: 844, dpr: 3, models: [['iPhone 13 Pro or 12 Pro', 26, true], ['iPhone 17e, 16e, 14, 13 or 12', 26, false]] },
  { w: 428, h: 926, dpr: 3, models: [['iPhone 13 Pro Max or 12 Pro Max', 26, true], ['iPhone 14 Plus', 26, false]] },
  { w: 393, h: 852, dpr: 3, models: [['iPhone 15 Pro or 14 Pro', 24, true], ['iPhone 16 or 15', 26, false]] },
  { w: 430, h: 932, dpr: 3, models: [['iPhone 15 Pro Max or 14 Pro Max', 24, true], ['iPhone 16 Plus or 15 Plus', 26, false]] },
  { w: 402, h: 874, dpr: 3, models: [['iPhone 18 Pro, 17 Pro or 16 Pro', 24, true], ['iPhone 17', 26, false]] },
  { w: 420, h: 912, dpr: 3, models: [['iPhone Air', 26, false]] },
  { w: 440, h: 956, dpr: 3, models: [['iPhone 18 Pro Max, 17 Pro Max or 16 Pro Max', 24, true]] },
];

/** A 35 mm-equivalent focal length (mm) → the field of view across a 4:3 frame's long side (degrees). */
export function fovFromFocal35(mm, side = 'long') {
  // equivalence is by the diagonal (43.27 mm); a 4:3 frame's long side is 0.8 of it, its short side 0.6
  const half = 43.27 / 2 * (side === 'long' ? 0.8 : 0.6);
  return 2 * Math.atan(half / mm) * RAD;
}

const WORDS = {
  front: /front|foran|fram|avant|vorder|frontal|delant|anteriore|selfie|user|facing front/i,
  back: /back|bak|rear|arri[eè]re|r[üu]ck|trasera|posterior|environment|facing back/i,
  ultra: /ultra/i,
  tele: /tele/i,
  dual: /dual|dobbel|dobbelt|doppel|double|doble|doppia/i,
  triple: /tripl|trippel|dreifach|triplo/i,
  desk: /desk|skrivebord|bureau|schreibtisch/i,
};

/**
 * The cameras a phone lists (MediaDeviceInfo labels), sorted out: how many
 * on the back, whether there is an ultra-wide and a telephoto among them,
 * and which is the plain wide one (the 1× camera: fixed lens, no switching).
 */
export function sortCameras(labels) {
  const all = labels.filter(Boolean).map((label) => ({
    label,
    front: WORDS.front.test(label) && !WORDS.back.test(label),
    ultra: WORDS.ultra.test(label),
    tele: WORDS.tele.test(label),
    virtual: WORDS.dual.test(label) || WORDS.triple.test(label),
    desk: WORDS.desk.test(label),
  }));
  const back = all.filter(c => !c.front && !c.desk);
  const plain = back.filter(c => !c.ultra && !c.tele && !c.virtual && WORDS.back.test(c.label));
  return {
    all, back,
    count: back.length,
    ultraWide: back.some(c => c.ultra),
    telephoto: back.some(c => c.tele),
    // the plain wide camera, when exactly one name looks like it
    wide: plain.length === 1 ? plain[0].label : null,
  };
}

/** What a camera's name says about its lens: 'ultra', 'tele', 'switching' (a Dual or Triple camera) or 'wide'. */
export function lensOf(label = '') {
  if (WORDS.dual.test(label) || WORDS.triple.test(label)) return 'switching';
  if (WORDS.ultra.test(label)) return 'ultra';
  if (WORDS.tele.test(label)) return 'tele';
  return 'wide';
}

/**
 * Which iPhone this could be, from the screen and the cameras on the back
 * (sortCameras' result, or null before the camera is allowed). Returns
 * { name, focalMm (null when the candidates' lenses differ), sure } or null
 * for a screen that is not an iPhone's.
 */
export function guessIphone(screenW, screenH, dpr, cams = null) {
  const w = Math.min(screenW, screenH), h = Math.max(screenW, screenH);
  const row = IPHONES.find(r => r.w === w && r.h === h && Math.abs(r.dpr - dpr) < 0.01);
  if (!row) return null;
  let cand = row.models;
  if (cams && cams.count > 0 && cand.length > 1) {
    const narrowed = cand.filter(([, , tele]) => tele === cams.telephoto);
    if (narrowed.length) cand = narrowed;
  }
  const lenses = new Set(cand.map(([, mm]) => mm));
  return {
    name: cand.map(([n]) => n).join(', or '),
    focalMm: lenses.size === 1 ? cand[0][1] : null,
    sure: cand.length === 1,
  };
}

/** The phone's model: Android's Chrome says it; an iPhone is guessed (guessIphone). */
export async function phoneModel(cams = null) {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = nav.userAgent ?? '';
  const scr = typeof screen !== 'undefined' ? screen : { width: 0, height: 0 };
  const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
  const iosVer = /OS (\d+)[._](\d+)/.exec(ua);
  if (ios) {
    const g = /iPhone/.test(ua) ? guessIphone(scr.width, scr.height, dpr, cams) : null;
    return { kind: 'iphone', name: g?.name ?? (/iPad|Macintosh/.test(ua) ? 'iPad' : 'iPhone'), focalMm: g?.focalMm ?? null,
      sure: !!g?.sure, guessed: true, os: iosVer ? `iOS ${iosVer[1]}.${iosVer[2]}` : 'iOS' };
  }
  let name = null, os = null;
  try {
    const hi = await nav.userAgentData?.getHighEntropyValues?.(['model', 'platformVersion']);
    if (hi?.model) name = hi.model;
    if (hi?.platform) os = `${hi.platform}${hi.platformVersion ? ` ${hi.platformVersion.split('.')[0]}` : ''}`;
  } catch { /* not offered */ }
  const and = /Android (\d+(?:\.\d+)?)(?:;\s*([^;)]+))?/.exec(ua);
  if (!name && and?.[2] && and[2].trim() !== 'K') name = and[2].trim();
  if (!os && and) os = `Android ${and[1]}`;
  return { kind: and ? 'android' : 'other', name: name ?? (and ? 'Android phone' : null), focalMm: null, sure: !!name, guessed: false, os };
}

/**
 * Everything about the camera in use: its name, picture size and frame rate,
 * the lens its name says, whether the browser lets the page zoom it and how
 * far, and the cameras on the back (needs the camera allowed first).
 */
export async function readCamera(track) {
  const out = { label: track?.label ?? '', lens: lensOf(track?.label), width: null, height: null, fps: null, facing: null,
    zoom: null, cameras: null, deviceId: null };
  try {
    const s = track?.getSettings?.() ?? {};
    out.width = s.width ?? null; out.height = s.height ?? null; out.fps = s.frameRate ? Math.round(s.frameRate) : null;
    out.facing = s.facingMode ?? null; out.deviceId = s.deviceId ?? null;
    const c = track?.getCapabilities?.() ?? {};
    if (c.zoom && Number.isFinite(c.zoom.max) && c.zoom.max > c.zoom.min) {
      out.zoom = { min: c.zoom.min, max: c.zoom.max, step: c.zoom.step ?? 0.1, now: s.zoom ?? null };
    }
  } catch { /* an older browser */ }
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.();
    if (devs) out.cameras = sortCameras(devs.filter(d => d.kind === 'videoinput').map(d => d.label));
    out.ids = devs ? devs.filter(d => d.kind === 'videoinput').map(d => ({ label: d.label, id: d.deviceId })) : [];
  } catch { /* not allowed */ }
  return out;
}

/** The phone and its camera in a few words for Settings, from phoneModel and readCamera. */
export function describe(phone, cam) {
  const lines = [];
  if (phone?.name) lines.push(['Phone', phone.guessed ? `${phone.name}${phone.sure ? '' : ' (from the screen size and the cameras)'}` : phone.name]);
  if (cam?.cameras?.count) {
    const bits = [`${cam.cameras.count} on the back`];
    if (cam.cameras.ultraWide) bits.push('ultra wide');
    if (cam.cameras.telephoto) bits.push('telephoto');
    lines.push(['Cameras', bits.join(', ')]);
  }
  if (cam?.label || cam?.width) {
    const size = cam.width && cam.height ? `${Math.max(cam.width, cam.height)}×${Math.min(cam.width, cam.height)}` : null;
    lines.push(['In use', [cam.label || 'camera', size, cam.fps ? `${cam.fps} fps` : null].filter(Boolean).join(' · ')]);
  }
  return lines;
}
