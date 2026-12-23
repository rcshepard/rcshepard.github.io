// Places on Earth. A model's location is { lat, lon, alt, heading }: where its origin
// stands, how high above the ground, and which way its green axis points (degrees
// clockwise from north). Over the size of a site the ground is treated as flat.
const RAD = Math.PI / 180;

/** Metres in one degree of latitude and of longitude (WGS84). */
export function metresPerDegree(lat) {
  const f = lat * RAD;
  return [
    111132.92 - 559.82 * Math.cos(2 * f) + 1.175 * Math.cos(4 * f) - 0.0023 * Math.cos(6 * f),
    111412.84 * Math.cos(f) - 93.5 * Math.cos(3 * f) + 0.118 * Math.cos(5 * f),
  ];
}

/** Latitude and longitude to model x, y in metres. */
export function toLocal(geo, lat, lon) {
  const [a, b] = metresPerDegree(geo.lat), n = (lat - geo.lat) * a;
  let d = lon - geo.lon;
  if (d > 180) d -= 360; else if (d < -180) d += 360;
  const e = d * b, h = (geo.heading || 0) * RAD, c = Math.cos(h), s = Math.sin(h);
  return [e * c - n * s, e * s + n * c];
}

/** Model x, y to [lat, lon]. */
export function toEarth(geo, x, y) {
  const [a, b] = metresPerDegree(geo.lat), h = (geo.heading || 0) * RAD, c = Math.cos(h), s = Math.sin(h);
  return [geo.lat + (y * c - x * s) / a, geo.lon + (x * c + y * s) / b];
}

/**
 * Read a pasted place: "41.7886, -87.5987", 41°47'19"N 87°35'55"W, or a Google Maps link.
 * Returns { lat, lon } or null.
 */
export function parsePlace(text) {
  const t = text.trim(), N = '(-?\\d+(?:\\.\\d+)?)';
  let m = t.match(new RegExp(`!3d${N}!4d${N}`)) || t.match(new RegExp(`@${N},${N}`)) || t.match(new RegExp(`[?&](?:q|ll|query)=${N},\\s*${N}`));
  const ok = (lat, lon) => (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null);
  if (m) return ok(+m[1], +m[2]);
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*°?\s*(?:(\d+(?:\.\d+)?)\s*['′’]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″”]|'')\s*)?([NSEW])\b/gi)];
  if (parts.length === 2) {
    let lat = null, lon = null;
    for (const p of parts) {
      const v = +p[1] + (+p[2] || 0) / 60 + (+p[3] || 0) / 3600, k = p[4].toUpperCase();
      if (k === 'N' || k === 'S') lat = k === 'S' ? -v : v; else lon = k === 'W' ? -v : v;
    }
    return lat === null || lon === null ? null : ok(lat, lon);
  }
  m = t.replace(/°/g, '').match(new RegExp(`^${N}\\s*[,;\\s]\\s*${N}$`));
  if (!m) return null;
  // Map files write longitude first; a first number beyond 90 can only be a longitude.
  return ok(+m[1], +m[2]) || ok(+m[2], +m[1]);
}

export const formatPlace = (g) => `${g.lat.toFixed(6)}, ${g.lon.toFixed(6)}`;
