// Tests for js/device.js: what a page can tell about the phone and its
// cameras — the lens a 35 mm-equivalent focal length gives, the cameras a
// phone lists sorted out, which iPhone a screen and its cameras point to,
// and the lines Settings shows.
// Run from the project root:  node test/device.test.mjs
import assert from 'node:assert/strict';
import { describe, fovFromFocal35, guessIphone, lensOf, sortCameras } from '../js/device.js';

let pass = 0;
const ok = (c, msg) => { assert.ok(c, msg); pass++; console.log(`  ✓ ${msg}`); };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg} (got ${a.toFixed(2)})`);

console.log('device.js — lenses');
near(fovFromFocal35(26), 67.3, 0.1, 'a 26 mm-equivalent lens sees about 67° across a 4:3 picture’s long side');
near(fovFromFocal35(24), 71.6, 0.1, 'the 24 mm of the Pro iPhones since the 14 Pro, about 72°');
near(fovFromFocal35(13), 106.3, 0.2, 'the 13 mm ultra-wide, over 100°');
near(fovFromFocal35(26, 'short'), 53.1, 0.1, 'and across the short side less');

console.log('device.js — the cameras a phone lists');
{
  const pro = sortCameras(['Front Camera', 'Back Camera', 'Back Ultra Wide Camera', 'Back Telephoto Camera',
    'Back Dual Camera', 'Back Dual Wide Camera', 'Back Triple Camera', 'Desk View Camera']);
  ok(pro.count === 6 && pro.ultraWide && pro.telephoto, `a Pro iPhone: ${pro.count} on the back (the switching ones too), an ultra wide and a telephoto; the desk view and the front left out`);
  ok(pro.wide === 'Back Camera', 'the plain 1× camera is told apart from the lens-switching ones');
  const plain = sortCameras(['Front Camera', 'Back Camera', 'Back Ultra Wide Camera', 'Back Dual Wide Camera']);
  ok(plain.count === 3 && plain.ultraWide && !plain.telephoto && plain.wide === 'Back Camera', 'a plain iPhone: no telephoto');
  const one = sortCameras(['Front Camera', 'Back Camera']);
  ok(one.count === 1 && !one.ultraWide && one.wide === 'Back Camera', 'an iPhone with one camera on the back');
  const android = sortCameras(['camera2 1, facing front', 'camera2 0, facing back', 'camera2 2, facing back', 'camera2 3, facing back']);
  ok(android.count === 3 && android.wide === null, 'Android’s Chrome: three facing back, none named as the plain one (so none is chosen by name)');
  ok(sortCameras(['', '']).count === 0, 'before the camera is allowed the names are empty: nothing to say');
  ok(lensOf('Back Triple Camera') === 'switching' && lensOf('Back Dual Wide Camera') === 'switching' && lensOf('Back Ultra Wide Camera') === 'ultra' &&
    lensOf('Back Telephoto Camera') === 'tele' && lensOf('Back Camera') === 'wide', 'what a camera’s name says about its lens');
}

console.log('device.js — which iPhone');
{
  const proCams = sortCameras(['Back Camera', 'Back Ultra Wide Camera', 'Back Telephoto Camera']);
  const dualCams = sortCameras(['Back Camera', 'Back Ultra Wide Camera']);
  const g1 = guessIphone(393, 852, 3, proCams);
  ok(/15 Pro or 14 Pro/.test(g1.name) && g1.focalMm === 24 && g1.sure, `393 × 852 with a telephoto: ${g1.name}, the 24 mm lens`);
  const g2 = guessIphone(393, 852, 3, dualCams);
  ok(/16 or 15/.test(g2.name) && g2.focalMm === 26, `the same screen without one: ${g2.name}, 26 mm`);
  const g3 = guessIphone(852, 393, 3, null);
  ok(g3.focalMm === null && !g3.sure && /Pro/.test(g3.name), 'before the cameras are known (or held sideways): both, and no lens to go by');
  const g4 = guessIphone(402, 874, 3, proCams);
  ok(/18 Pro, 17 Pro or 16 Pro/.test(g4.name) && g4.focalMm === 24, `402 × 874 with a telephoto: ${g4.name}`);
  ok(guessIphone(440, 956, 3, null).focalMm === 24, 'the Pro Max screens: always the 24 mm');
  ok(/Air/.test(guessIphone(420, 912, 3, sortCameras(['Back Camera'])).name), 'the iPhone Air has a screen of its own');
  ok(guessIphone(412, 915, 2.625, null) === null, 'an Android screen is no iPhone');
}

console.log('device.js — for Settings');
{
  const rows = describe({ name: 'iPhone 15 Pro or 14 Pro', guessed: true, sure: true },
    { label: 'Back Camera', width: 1920, height: 1080, fps: 30, cameras: sortCameras(['Back Camera', 'Back Ultra Wide Camera', 'Back Telephoto Camera']) });
  const text = Object.fromEntries(rows);
  ok(text.Phone === 'iPhone 15 Pro or 14 Pro' && /3 on the back, ultra wide, telephoto/.test(text.Cameras) && text['In use'] === 'Back Camera · 1920×1080 · 30 fps',
    `the phone, its cameras and the one in use (${rows.map(r => r.join(': ')).join('; ')})`);
  ok(/from the screen size/.test(Object.fromEntries(describe({ name: 'iPhone 16 or 15', guessed: true, sure: false }, null)).Phone),
    'a guess between models says how it was made');
}

console.log(`\nDEVICE: ${pass} checks passed`);
