// ---------------------------------------------------------------------------
// Small geodesy toolbox. Angles in the public API are degrees unless noted.
// World frame everywhere in the app: X = east, Y = north, Z = up.
// ---------------------------------------------------------------------------

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
const R_EARTH = 6371000;

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;

/** Normalize to [0, 360). */
export const wrap360 = (d) => ((d % 360) + 360) % 360;

/** Signed smallest difference a-b in (-180, 180]. */
export function angDiff(a, b) {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Great-circle distance in metres (haversine). */
export function haversine(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG, p2 = lat2 * DEG;
  const dp = (lat2 - lat1) * DEG, dl = (lon2 - lon1) * DEG;
  const a = Math.sin(dp / 2) ** 2 +
            Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(a));
}

/** Initial bearing from point 1 to point 2, degrees clockwise from north. */
export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG, p2 = lat2 * DEG, dl = (lon2 - lon1) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return wrap360(Math.atan2(y, x) * RAD);
}

/**
 * Point `distM` metres from (lat, lon) along `bearingDeg`.
 * Equirectangular approximation — sub-0.1% error at horizon scales,
 * far below the DEM resolution.
 */
export function destPoint(lat, lon, distM, bearingDeg) {
  const b = bearingDeg * DEG;
  const dLat = (distM * Math.cos(b)) / R_EARTH * RAD;
  const dLon = (distM * Math.sin(b)) / (R_EARTH * Math.cos(lat * DEG)) * RAD;
  return { lat: lat + dLat, lon: lon + dLon };
}

/** Web-Mercator global pixel coordinates at zoom z (256 px tiles). */
export function lonLatToGlobalPx(lon, lat, z) {
  const scale = 256 * Math.pow(2, z);
  const la = clamp(lat, -85.05, 85.05) * DEG;
  const px = ((lon + 180) / 360) * scale;
  const py = (0.5 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / (2 * Math.PI)) * scale;
  return { px, py };
}

/** Unit direction vector (E,N,U) from azimuth + elevation angle, degrees. */
export function dirFromAzEl(azDeg, elDeg) {
  const az = azDeg * DEG, el = elDeg * DEG;
  const c = Math.cos(el);
  return { x: Math.sin(az) * c, y: Math.cos(az) * c, z: Math.sin(el) };
}

const CARDINALS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
export function cardinal(deg) {
  return CARDINALS[Math.round(wrap360(deg) / 22.5) % 16];
}

export function fmtDist(m) {
  return m >= 10000 ? `${(m / 1000).toFixed(0)} km`
       : m >= 1000  ? `${(m / 1000).toFixed(1)} km`
       : `${Math.round(m)} m`;
}

export const fmtElev = (m) => `${Math.round(m).toLocaleString('en-US').replace(/,/g, ' ')} m`;
