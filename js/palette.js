// ---------------------------------------------------------------------------
// Colours that carry meaning, shared by everything that draws.
//
// The terrain is coloured by distance — alpenglow rose for the ridges close
// to you, glacier blue for the far ones. The skyline, the ridge lines, the
// legend and the toposcope's range rings all take their colour from here, so
// "this ring is 20 km" and "that ridge is 20 km away" are the same colour.
// ---------------------------------------------------------------------------

export const NEAR_RGB = [255, 143, 163];   // alpenglow
export const FAR_RGB = [143, 198, 230];    // glacier

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function mixRGB(a, b, t) {
  return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
}

/** Colour for terrain at `dist`; far ridges also lose a little presence. */
export function distColor(dist, maxDist, alpha = 1) {
  const t = clamp01(dist / maxDist) ** 0.7;
  const [r, g, b] = mixRGB(NEAR_RGB, FAR_RGB, t);
  return `rgba(${r},${g},${b},${alpha * lerp(1, 0.82, t)})`;
}
