// ---------------------------------------------------------------------------
// Track without GPS — every number that tunes it, in one place.
//
// Units: metres, seconds, m/s, m/s², degrees, unless a name says otherwise.
// When a field trip shows the tracker too timid or too trusting, this is the
// file to change first; README.md in this folder says what each one does to
// the behaviour you see.
// ---------------------------------------------------------------------------

export const KN = 0.514444;            // m/s in a knot
export const NM = 1852;                // metres in a nautical mile

export const NOGPS = {
  // ---- the shown position -------------------------------------------------
  tickMs: 1000,              // the position is carried forward this often; the
                             // motion sensor's readings are averaged over each tick
  easeS: 1.5,                // after a fix the shown position eases over in about this long
  followViewM: 40,           // move the contour once the shown position is this far from it
                             // (a ridge 1 km off shifts 2.3° per 40 m: more and it shows)

  // ---- where it starts -------------------------------------------------------
  startSigmaM: 15,           // how good the starting point is (a GPS fix: ~15 m)
  startSpeedSigma: 2.5,      // the speed at the start is not known: 0 ± 2.5 m/s (≈ 5 kn) in
                             // any direction, until the contour fixes pin it down

  // ---- the motion sensor (accelerometer) ------------------------------------
  // It measures changes of speed, never speed itself: a boat at a steady
  // 8 kn and one tied up read the same. So the speed comes from the fixes,
  // and the sensor carries it between them and catches a change at once.
  accelNoise: 0.06,          // m/s², 1σ, what is left after averaging a tick: hand,
                             // waves, the sensor's own noise
  accelNoiseRaw: 0.18,       // the same when only accelerationIncludingGravity is to be had
                             // (gravity leaks in through every degree of tilt error)
  accelBiasSigma: 0.04,      // m/s²: how far off the sensor may read to begin with
  accelBiasWalk: 0.002,      // m/s² per √s: how fast that offset may wander
  accelMax: 8,               // m/s²: a single reading beyond this is a knock, not motion
  manoeuvre: 0.08,           // m/s², 1σ: how hard the boat may change speed or turn
                             // unseen — used when there is no motion sensor
  jitterM: 0.6,              // m per √s: everything else

  // ---- the camera contour (the green line) ------------------------------------
  contourEveryMs: 700,       // read the skyline in the camera this often
  contourMaxAgeS: 3,         // a reading older than this is not drawn
  bandDeg: 14,               // look for the skyline this far either side of where it should be
  agreeDeg: 0.25,            // the lines "agree" when their median difference is within this

  // ---- fixes from the skyline ----------------------------------------------
  fixEveryS: 8,              // try a fix this often while the camera sees the mountains …
  fixRestS: 14,              // … or this often once the lines agree and the estimate is tight
  restSigmaM: 30,            // "tight": the position good to this
  searchSigma: 3,            // search the predicted position out to 3σ …
  searchMinM: 150,           // … but at least this far
  searchMaxM: 3000,          // … and no further than this
  headingSpanDeg: 15,        // the phone compass may be this far off
  rollSpanDeg: 3,            // and the phone's tilt sideways this far
  cloudRadiusM: 30000,       // terrain read around the estimate for one fix
  cloudAzStepDeg: 0.25,      // between the rays that read it
  binDeg: 0.2,               // skyline compared in steps of this many degrees
  minSkylineFrac: 0.35,      // at least this share of the picture must show a skyline
  maxCostDeg: 0.45,          // a good fit is within this much on average
  minInlierFrac: 0.55,       // and this share of the skyline must agree
  ambiguityRatio: 1.2,       // the best place elsewhere must fit this much worse
  fixSigmaMinM: 12,          // never claim a fix better than this
  gateSigma: 4,              // refuse a fix this many σ from where we expected to be
};
