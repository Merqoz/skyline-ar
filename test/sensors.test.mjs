// SkylineAR sensor tests — the iOS compass correction. The phone's
// orientation events are made up from a known pose (where the camera looks,
// how the phone is held) the way iOS sends them: alpha from an arbitrary
// zero, beta and gamma in the spec's ranges or in CoreMotion's own, and
// webkitCompassHeading as iOS reads it — the heading of the direction the
// camera looks while the phone is more upright than flat (checked against
// the moon one night), the top edge's lying flatter. The camera then sweeps
// across the horizon, the way you look from a fjord up to a ridge, and the
// heading must not turn round; tilted up at the sky the compass is out (the
// field dips steeply far north) and must not move the view.
// Run from the project root:  node test/sensors.test.mjs
import assert from 'node:assert';

globalThis.window = globalThis;
globalThis.screen = { orientation: { angle: 0 } };

const { OrientationTracker, compassOffset, compassTrust } = await import('../js/sensors.js');
const { dirFromAzEl, angDiff, wrap360, DEG } = await import('../js/geo.js');

let pass = 0;
const ok = (c, m) => { assert(c, m); pass++; console.log('  ✓', m); };

// ---- making up iOS's events from a pose -------------------------------------------

const v3 = (x, y, z) => ({ x, y, z });
const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const neg = (a) => v3(-a.x, -a.y, -a.z);
const headingOf = (v) => wrap360(Math.atan2(v.x, v.y) / DEG);

/**
 * The phone's axes in the world (x east, y north, z up) for a camera looking
 * at `heading` and `elev`, held in portrait (top edge up) or landscape (top
 * edge to the left), turned `roll` degrees about the camera's line.
 */
function pose(heading, elev, { landscape = false, roll = 0 } = {}) {
  const cam = dirFromAzEl(heading, elev);
  let up = dirFromAzEl(heading, elev + 90);            // up along the screen
  let right = cross(cam, up);
  if (roll) {
    const c = Math.cos(roll * DEG), s = Math.sin(roll * DEG);
    const u2 = v3(up.x * c + right.x * s, up.y * c + right.y * s, up.z * c + right.z * s);
    right = cross(cam, u2);
    up = u2;
  }
  const z = neg(cam);                                    // out of the glass
  const y = landscape ? neg(right) : up;                 // the top edge
  const x = cross(y, z);
  return { x, y, z };                                    // columns of R (device → world)
}

/** W3C Euler angles of a pose: the spec's ranges, or CoreMotion's (beta within ±90°). */
function euler(R, branch = 'spec') {
  const r = (i, j) => [R.x, R.y, R.z][j][['x', 'y', 'z'][i]];   // R[i][j]
  let a, b, g;
  if (Math.abs(r(2, 1)) > 1 - 1e-12) {
    // Exactly upright: alpha and gamma turn about the same axis; a phone
    // reports some split of the two, here all of it in alpha.
    b = Math.sign(r(2, 1)) * Math.PI / 2;
    g = 0;
    a = Math.atan2(r(1, 0), r(0, 0));
  } else if (branch === 'spec') {
    g = Math.atan2(-r(2, 0), r(2, 2));
    if (g > Math.PI / 2) g -= Math.PI; else if (g < -Math.PI / 2) g += Math.PI;   // gamma within ±90°
    const cg = Math.cos(g);
    const cb = Math.abs(cg) > 1e-9 ? r(2, 2) / cg : -r(2, 0) / Math.sin(g);
    b = Math.atan2(r(2, 1), cb);
    a = Math.atan2(-r(0, 1) * Math.sign(cb || 1), r(1, 1) * Math.sign(cb || 1));
  } else {
    b = Math.asin(Math.max(-1, Math.min(1, r(2, 1))));             // beta within ±90°
    g = Math.atan2(-r(2, 0), r(2, 2));
    a = Math.atan2(-r(0, 1), r(1, 1));
  }
  return { alpha: wrap360(a / DEG), beta: b / DEG, gamma: g / DEG };
}

/** How far above the horizon the camera of a pose looks (degrees). */
const camElev = (P) => Math.asin(Math.max(-1, Math.min(1, -P.z.z))) / DEG;

/**
 * The event iOS sends for a pose: alpha from its arbitrary zero (`zero`
 * degrees off), the compass as the camera's heading while the phone is more
 * upright than flat and the top edge's flatter — `err` degrees out (a number,
 * or a function of the camera's elevation: the compass tilted at the sky).
 */
function iosEvent(P, { zero = 123, branch = 'spec', err = 0 } = {}) {
  const e = euler(P, branch);
  const el = camElev(P);
  const ref = Math.abs(el) <= 45 ? headingOf(neg(P.z)) : headingOf(P.y);
  const out = typeof err === 'function' ? err(el) : err;
  return { alpha: wrap360(e.alpha - zero), beta: e.beta, gamma: e.gamma, webkitCompassHeading: wrap360(ref + out), webkitCompassAccuracy: 10 };
}

/** Feed events and read where the view says the camera looks. */
function look(t, ev) {
  t._onEvent(ev);
  t._sf = null;                                    // no smoothing between test poses
  return t.headingPitch();
}

// The old correction, alpha = 360 − compass, for comparison.
const oldOffset = (ev) => angDiff(wrap360(360 - ev.webkitCompassHeading), ev.alpha);

console.log('sensors.js — the iOS compass is where the camera looks');
{
  // The pose maths first: the same pose in either branch is the same rotation.
  const P = pose(270, 12);
  const s = euler(P, 'spec'), c = euler(P, 'cm');
  ok(s.beta > 90 && Math.abs(c.beta) <= 90 && Math.abs(Math.abs(angDiff(s.alpha, c.alpha)) - 180) < 1e-6,
    `looking 12° up, the spec's angles and CoreMotion's differ by a half turn of alpha (β ${s.beta.toFixed(1)} vs ${c.beta.toFixed(1)})`);

  for (const branch of ['spec', 'cm']) {
    const t = new OrientationTracker();
    const worst = { d: 0, at: null };
    let oldFlip = false;
    for (let elev = -20; elev <= 20; elev += 0.5) {
      const ev = iosEvent(pose(270, elev), { branch });
      const { heading, pitch } = look(t, ev);
      const d = Math.abs(angDiff(heading, 270));
      if (d > worst.d) { worst.d = d; worst.at = elev; }
      if (Math.abs(angDiff(oldOffset(ev), t.alphaOffset)) > 170) oldFlip = true;
      assert(Math.abs(pitch - elev) < 0.01, `pitch ${pitch} at ${elev}`);
    }
    ok(worst.d < 0.5, `${branch} angles: the camera sweeps from 20° below the horizon to 20° above and stays on west (off by ${worst.d.toFixed(2)}° at most)`);
    if (branch === 'cm') ok(oldFlip, 'where the old correction (alpha = 360 − compass) turned the world round');
  }
  // Held upright the top edge points at the sky: its heading swings round with the least roll — 90° to the side of
  // the camera's at a few degrees. The camera's does not.
  const t = new OrientationTracker();
  let worst = 0, topSwing = 0;
  for (let roll = -25; roll <= 25; roll += 1) {
    const P = pose(120, 2, { roll });
    worst = Math.max(worst, Math.abs(angDiff(look(t, iosEvent(P)).heading, 120)));
    topSwing = Math.max(topSwing, Math.abs(angDiff(headingOf(P.y), 120)));
  }
  ok(worst < 0.5 && topSwing > 90, `rolled from 25° one way to 25° the other, upright: the view holds (${worst.toFixed(2)}°) where the top edge's heading swings ${topSwing.toFixed(0)}°`);
  const l = new OrientationTracker();
  worst = 0;
  for (let elev = -15; elev <= 15; elev += 1) {
    worst = Math.max(worst, Math.abs(angDiff(look(l, iosEvent(pose(30, elev, { landscape: true }))).heading, 30)));
  }
  ok(worst < 0.5, `held in landscape, too (${worst.toFixed(2)}°)`);

  // The compass about level is good to a degree or two: noise of ±3° on every reading moves the view by less than one.
  const n = new OrientationTracker();
  look(n, iosEvent(pose(90, 0)));
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  worst = 0;
  for (let k = 0; k < 600; k++) {
    const elev = rnd() * 8;                                  // within 8° of the horizon
    worst = Math.max(worst, Math.abs(angDiff(look(n, iosEvent(pose(90, elev), { err: rnd() * 3 })).heading, 90)));
  }
  ok(worst > 0 && worst < 1, `a compass wobbling ±3° about level moves the view by ${worst.toFixed(2)}° at most`);

  // The offset function on its own: the same as the old one where the camera looks a little down.
  const st = { offset: null, miss: 0 };
  const e2 = iosEvent(pose(45, -10));
  ok(Math.abs(angDiff(compassOffset(st, e2.alpha, e2.beta, e2.gamma, e2.webkitCompassHeading), oldOffset(e2))) < 1e-6,
    'looking a little below the horizon it gives what the old correction gave');
}

console.log('sensors.js — the compass leads only about level');
{
  ok(compassTrust(0) === 1 && compassTrust(-5) === 1 && compassTrust(15) === 0 && compassTrust(-40) === 0 && compassTrust(70) === 0 &&
    Math.abs(compassTrust(10) - 0.5) < 1e-9, 'counted in full within 5° of level, not at all tilted 15° or more, half at 10°');
  // That night: within 2° held level, 4–14° low tilted 30–42° up at the moon.
  const tilted = (el) => (el > 20 ? -4 - (el - 20) * 0.5 : 0);
  const t = new OrientationTracker();
  for (let k = 0; k < 60; k++) look(t, iosEvent(pose(200, 0), { err: tilted }));
  ok(t.compassWeight() === 1 && t._compass.firm, 'held level, the compass leads');
  let worst = 0;
  for (let k = 0; k < 600; k++) {
    const elev = 35 + 7 * Math.sin(k / 40);                 // ten seconds of looking about at 28–42° up, as at the moon
    worst = Math.max(worst, Math.abs(angDiff(look(t, iosEvent(pose(200 + 15 * Math.sin(k / 70), elev), { err: tilted })).heading, 200 + 15 * Math.sin(k / 70))));
  }
  ok(worst < 0.05, `tilted 28–42° up with the compass up to ${-tilted(42)}° low: the gyroscope carries the view, off by ${worst.toFixed(2)}° at most`);
  ok(t.compassWeight() === 0, 'and the compass waits meanwhile');
  let h = null;
  for (let k = 0; k < 60; k++) h = look(t, iosEvent(pose(160, 2), { err: tilted })).heading;
  ok(Math.abs(angDiff(h, 160)) < 0.3, `back to level, it leads again (${h.toFixed(2)}°)`);
  // Looking down at your feet, a magnet 15° off (a crash barrier): the view stays.
  for (let k = 0; k < 120; k++) h = look(t, iosEvent(pose(160, -45), { err: 15 })).heading;
  ok(Math.abs(angDiff(h, 160)) < 0.3, `looking 45° down past a magnet 15° out, the view is unmoved (${h.toFixed(2)}°)`);
  // Between, it counts for less: at 10° a quarter as fast (the trust, squared).
  const half = new OrientationTracker(), full = new OrientationTracker();
  for (const tr of [half, full]) for (let k = 0; k < 30; k++) look(tr, iosEvent(pose(0, 0)));
  const hs = look(half, iosEvent(pose(0, 10), { err: 10 })).heading, hf = look(full, iosEvent(pose(0, 0), { err: 10 })).heading;
  ok(Math.abs(angDiff(hs, 0) / angDiff(hf, 0) - 0.25) < 0.02, `tilted 10°, a reading 10° out moves the view a quarter as much as held level (${angDiff(hs, 0).toFixed(3)}° vs ${angDiff(hf, 0).toFixed(3)}°)`);
}

console.log('sensors.js — whichever way it starts');
{
  {
    // Start looking up at a ridge, then down to the fjord and up again.
    const t = new OrientationTracker();
    let worst = 0;
    for (const elev of [8, 5, 1, -1, -5, -9, -5, -1, 1, 8, 9]) {
      worst = Math.max(worst, Math.abs(angDiff(look(t, iosEvent(pose(200, elev))).heading, 200)));
    }
    ok(worst < 0.5, `started looking 8° up: right from the first reading, and through every crossing (${worst.toFixed(2)}°)`);
  }
  {
    // Started tilted up at the moon, the compass 12° low there: a start only, put right at the first level reading.
    const t = new OrientationTracker();
    const first = look(t, iosEvent(pose(200, 35), { err: -12 })).heading;
    ok(Math.abs(angDiff(first, 188)) < 0.5 && !t._compass.firm, `a start tilted up shows the compass as it is there (${first.toFixed(1)}°), and is only a start`);
    let h = null;
    for (let k = 0; k < 30; k++) h = look(t, iosEvent(pose(200, 35), { err: -12 })).heading;
    ok(Math.abs(angDiff(h, 188)) < 0.5, 'kept while tilted (nothing better comes)');
    h = look(t, iosEvent(pose(230, 3))).heading;
    ok(Math.abs(angDiff(h, 230)) < 0.5 && t._compass.firm && Math.abs(t._compass.jump + 12) < 0.5,
      `the first level reading puts it right at once (${h.toFixed(2)}°, a jump of ${t._compass.jump.toFixed(1)}°)`);
  }
  {
    // Started lying flat on a table (the camera at the ground; iOS reads the top edge), then held up.
    const t = new OrientationTracker();
    const flat = { x: v3(1, 0, 0), y: dirFromAzEl(75, 0), z: v3(0, 0, 1) };
    flat.x = cross(flat.y, flat.z);
    look(t, iosEvent(flat));
    ok(Math.abs(angDiff(headingOf(flat.y), 75)) < 1e-9 && !t._compass.firm, 'lying flat, the start is the top edge’s heading');
    const h = look(t, iosEvent(pose(75, 0))).heading;
    ok(Math.abs(angDiff(h, 75)) < 0.5, `held up toward where the top edge pointed, the view is there (${h.toFixed(2)}°)`);
  }
}

console.log('sensors.js — a real change of the compass');
{
  const t = new OrientationTracker();
  for (let k = 0; k < 5; k++) look(t, iosEvent(pose(0, -5)));
  // One wild reading: ignored.
  ok(Math.abs(angDiff(look(t, iosEvent(pose(0, -5), { err: 60 })).heading, 0)) < 0.5, 'one wild reading does not move the view');
  // The compass recalibrates (a figure-8): it now reads 40° more, for good.
  let h = null;
  for (let k = 0; k < 12; k++) h = look(t, iosEvent(pose(0, -5), { err: 40 })).heading;
  ok(Math.abs(angDiff(h, 40)) < 1, `a change that holds is taken (now ${h.toFixed(1)}°, as the compass says)`);
  const bad = new OrientationTracker();
  const ev = iosEvent(pose(0, -5));
  ev.webkitCompassAccuracy = -1;
  bad._onEvent(ev);
  ok(bad.alphaOffset === null && !bad.absolute, 'a reading iOS marks as no good is passed over');

  // Following the compass while Align holds the view to what the camera saw (keepView): a jump of the compass's
  // own — a car parked beside you — leaves the view where it was; the car gone, the compass is followed as before.
  const k = new OrientationTracker();
  k.followCompass = true;
  let now = 0;
  k._now = () => now;
  const step = (P, err = 0) => { now += 50; return look(k, iosEvent(P, { err })).heading; };
  for (let i = 0; i < 40; i++) step(pose(300, 0));
  k.keepView = true;
  for (let i = 0; i < 40; i++) h = step(pose(300, 0), 35);
  ok(Math.abs(angDiff(h, 300)) < 0.5 && Math.abs(k.jumpBias - 35) < 0.5, `held to what the camera saw, a 35° jump of the compass is not followed (${h.toFixed(2)}°)`);
  for (let i = 0; i < 40; i++) h = step(pose(320, 0), 35);
  ok(Math.abs(angDiff(h, 320)) < 0.5, `turning 20°, the view turns 20° (${h.toFixed(2)}°)`);
  for (let i = 0; i < 40; i++) h = step(pose(320, 0), 0);
  ok(Math.abs(angDiff(h, 320)) < 0.5 && Math.abs(k.jumpBias) < 0.5, `the car gone, the compass jumps back, and the view stays right (${h.toFixed(2)}°)`);
  for (let i = 0; i < 60; i++) h = step(pose(320, 0), 3);
  ok(Math.abs(angDiff(h, 323)) < 0.5, `a small change of the compass is followed as ever — it leads (${h.toFixed(2)}° for 3°)`);
  k.keepView = false;
  for (let i = 0; i < 40; i++) h = step(pose(320, 0), 33);
  ok(Math.abs(angDiff(h, 353)) < 1, `with nothing seen to hold it to, the compass leads, jump and all (${h.toFixed(1)}°)`);
  k.keepView = true;
  for (let i = 0; i < 40; i++) h = step(pose(320, 0), 3);
  ok(Math.abs(k.jumpBias + 30) < 0.5 && Math.abs(angDiff(h, 353)) < 1, 'held again, a jump back is not followed either');
  now += 3000;
  h = step(pose(320, 0), 3);
  ok(k.jumpBias === 0 && Math.abs(angDiff(h, 323)) < 0.5, `a gap in the readings (the reckoning may have restarted) clears it: the compass as it is (${h.toFixed(2)}°)`);
  for (let i = 0; i < 40; i++) step(pose(320, 0), 33);
  ok(Math.abs(k.jumpBias + 30) < 0.5 || Math.abs(k.jumpBias - 30) < 0.5, 'kept again');
  k.release('reset');
  ok(k.jumpBias === 0, 'and Reset clears it');
}

console.log('sensors.js — known markers: the view held to the gyroscope');
{
  // iOS: alpha is the phone's own reckoning; the compass comes beside it
  const t = new OrientationTracker();
  let now = 0;
  t._now = () => now;
  const step = (P, magnet = 0) => {
    now += 50;
    const ev = iosEvent(P);
    ev.webkitCompassHeading = wrap360(ev.webkitCompassHeading + magnet);
    return look(t, ev).heading;
  };
  ok(t.addMarker('hand') === 0 && !t.held, 'no marker before the first reading');
  for (let k = 0; k < 5; k++) step(pose(100, -5));
  ok(t.addMarker('hand', 100) === 1 && t.held, 'a drag that lines the view up is a known marker, and holds the view');
  let h = null;
  for (let k = 0; k < 40; k++) h = step(pose(100, -5), 30);
  ok(Math.abs(angDiff(h, 100)) < 0.05, `held, a magnet pulling the compass 30° leaves the view where it was (${h.toFixed(2)}°)`);
  ok(Math.abs(t.compassDisagreement() - 30) < 1, `and says how far the compass is out (${t.compassDisagreement().toFixed(1)}°)`);
  h = step(pose(160, -5), 30);
  ok(Math.abs(angDiff(h, 160)) < 0.05, `turning 60° right, the view turns with the phone, not with the pulled compass (${h.toFixed(2)}°)`);
  for (let k = 0; k < 14; k++) t.addMarker('auto', 160);
  ok(t.markers.length === 12 && t.held, 'the newest 12 markers are kept');
  t.release('reset');
  for (let k = 0; k < 20; k++) h = step(pose(160, -5), 30);
  ok(!t.held && t.markers.length === 0 && t.releasedBecause === 'reset' && Math.abs(angDiff(h, 190)) < 1,
    `after Reset the compass leads again, magnet and all (${h.toFixed(1)}°)`);
}
console.log('sensors.js — following the compass, as the iPhone’s Compass app');
{
  // The gyroscope's reckoning (alpha) drifts from its own zero; the compass (the Compass app's heading) does not.
  const run = (follow) => {
    const t = new OrientationTracker();
    t.followCompass = follow;
    let now = 0, zero = 123;
    t._now = () => now;
    const step = (P, magnet = 0) => {
      now += 50;
      const ev = iosEvent(P, { zero });
      ev.webkitCompassHeading = wrap360(ev.webkitCompassHeading + magnet);
      return look(t, ev).heading;
    };
    for (let k = 0; k < 40; k++) step(pose(100, -5));
    const marks = t.addMarker('hand', 100);
    let h = null;
    // ten minutes: the gyroscope drifts 3° from its zero, a little at a time
    for (let k = 0; k < 600; k++) { zero += 0.005; h = step(pose(100, -5)); }
    const drifted = h;
    for (let k = 0; k < 80; k++) h = step(pose(100, -5), 30);
    return { t, marks, drifted, pulled: h };
  };
  const held = run(false), follows = run(true);
  ok(held.t.held && Math.abs(Math.abs(angDiff(held.drifted, 100)) - 3) < 0.3,
    `held to a marker (the old way), the view drifts with the gyroscope: 3° in ten minutes (${angDiff(held.drifted, 100).toFixed(2)}°)`);
  ok(follows.marks === 1 && !follows.t.held && Math.abs(angDiff(follows.drifted, 100)) < 0.3,
    `following the compass, a drag is noted but nothing is held, and the gyroscope's drift does not show (${angDiff(follows.drifted, 100).toFixed(2)}°)`);
  ok(Math.abs(angDiff(follows.pulled, 130)) < 1, `and the view turns with the compass, as the Compass app would — pulled 30° by a magnet, it shows that too (${follows.pulled.toFixed(1)}°)`);
  ok(follows.t.compassRaw != null && follows.t.compassAccuracy === 10, `the phone's own heading and how far off iOS says it may be are kept (±${follows.t.compassAccuracy}°)`);
  held.t.setFollowCompass(true);
  ok(!held.t.held && held.t.releasedBecause === 'compass' && held.t.followCompass, 'switched to following the compass while held: let go');
}
{
  // a gap in the readings, or markers half an hour old, let go
  const t = new OrientationTracker();
  let now = 0;
  t._now = () => now;
  look(t, iosEvent(pose(30, -5)));
  t.addMarker('align', 30);
  now += 3000;
  look(t, iosEvent(pose(30, -5)));
  ok(!t.held && t.releasedBecause === 'gap', 'no reading for 3 s (the phone may have restarted its reckoning): let go');
  const u = new OrientationTracker();
  now = 0;
  u._now = () => now;
  look(u, iosEvent(pose(30, -5)));
  u.addMarker('auto', 30);
  let heldAt29 = false;
  for (let s = 1; s <= 31 * 60; s++) {
    now = s * 1000;
    look(u, iosEvent(pose(30, -5)));
    if (s === 29 * 60) heldAt29 = u.held;
  }
  ok(heldAt29 && !u.held && u.releasedBecause === 'old', 'held for half an hour after the newest marker, then let go (the gyroscope drifts)');
}
{
  // Android: the compass-backed stream (absolute) and the gyroscope-only one (relative, its own zero)
  const t = new OrientationTracker();
  t._eventName = 'deviceorientationabsolute';
  let now = 0;
  t._now = () => now;
  const send = (heading, magnet = 0, rel = true) => {
    now += 50;
    const e = euler(pose(heading, -10));
    if (rel) t._onRelative({ alpha: wrap360(e.alpha + 77), beta: e.beta, gamma: e.gamma, absolute: false });
    t._onEvent({ alpha: wrap360(e.alpha - magnet), beta: e.beta, gamma: e.gamma, absolute: true });
    t._sf = null;
    return t.headingPitch().heading;
  };
  let h = null;
  for (let k = 0; k < 5; k++) h = send(250, 12);
  ok(Math.abs(angDiff(h, 262)) < 0.05, `not held, a magnet 12° out turns the view with it (${h.toFixed(2)}°)`);
  t.manualYaw = 12;                                  // the drag that put it right…
  t.addMarker('hand', 250);                          // …is a marker
  ok(t.held && t._heldBase === 'rel', 'held to the gyroscope-only stream');
  for (let k = 0; k < 5; k++) h = send(250, 0);
  ok(Math.abs(angDiff(h, 250)) < 0.05, `the magnet gone (the car left behind): the view stays put (${h.toFixed(2)}°)`);
  h = send(205, -20);
  ok(Math.abs(angDiff(h, 205)) < 0.05, `turning 45° left past another magnet: the view turns 45° (${h.toFixed(2)}°)`);
  t._onRelative({ alpha: 5, beta: 0, gamma: 0, absolute: true });
  ok(t._rel.alpha !== 5, 'an absolute reading on the relative stream is no use for holding: passed over');
  for (let k = 0; k < 60; k++) send(205, -20, false);
  ok(!t.held && t.releasedBecause === 'gap', 'the gyroscope-only stream stops: let go, the compass leads');
}

console.log('sensors.js — the drawing catches up, Align does not wait for it');
{
  // A correction jumps 10°: the smoothed basis the view is drawn with gets there over a few frames; the one Align
  // measures against (smooth: false) is there at once, and asking for it leaves the smoothing alone.
  const t = new OrientationTracker();
  const ev = iosEvent(pose(120, 2));
  t._onEvent(ev);
  const headingOfB = (b) => headingOf(b.f);
  t.getBasis();
  t.manualYaw = -10;                                 // the drawn world turned: heading 10° further east
  const a = t.getBasis({ smooth: false }), b = t.getBasis({ smooth: false });
  const s1 = t.getBasis();
  ok(Math.abs(angDiff(headingOfB(a), 130)) < 0.01 && Math.abs(angDiff(headingOfB(b), 130)) < 0.01,
    `smooth: false — where the reading and the corrections put the camera now (${headingOfB(a).toFixed(2)}°, truly 130°), asked twice alike`);
  ok(Math.abs(angDiff(headingOfB(s1), 123)) < 0.05, `the smoothed one, a frame after the jump: 30% of the way (${headingOfB(s1).toFixed(2)}°), the unsmoothed asks not having moved it`);
  const f = a.f, u = a.u, r = a.r, dot = (p, q) => p.x * q.x + p.y * q.y + p.z * q.z;
  ok(Math.abs(dot(f, u)) < 1e-9 && Math.abs(dot(f, r)) < 1e-9 && Math.abs(Math.hypot(f.x, f.y, f.z) - 1) < 1e-9, 'and it is a proper basis: unit, square');
}

console.log(`\nSENSORS: ${pass} checks passed`);
