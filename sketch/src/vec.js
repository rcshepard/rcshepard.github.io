// Vectors are [x, y, z] arrays and are treated as immutable.
// Matrices are 16-number column-major arrays, the same layout three.js uses.
// Lengths are in metres everywhere inside the app.

export const TOL = 1e-5; // 0.01 mm: points closer together than this are one point

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const mad = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const neg = (a) => [-a[0], -a[1], -a[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const lerp = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const mid = (a, b) => lerp(a, b, 0.5);
export const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-300 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const same = (a, b, tol = TOL) => dist(a, b) < tol;

export const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
export const AXES = [X, Y, Z];

/** Two in-plane axes for a plane with normal n: u is horizontal where possible, u x v = n. */
export function basis(n) {
  const u = Math.abs(n[2]) > 0.9999 ? [1, 0, 0] : norm(cross(Z, n));
  const v = norm(cross(n, u));
  return [norm(cross(v, n)), v];
}

/** Any axis-aligned (or nearly aligned) direction snapped to an index 0, 1, 2, otherwise -1. */
export function axisOf(d, eps = 1e-6) {
  const n = norm(d);
  for (let i = 0; i < 3; i++) if (Math.abs(Math.abs(n[i]) - 1) < eps) return i;
  return -1;
}

/** Closest point on the infinite line (o, unit d) to p. */
export const onLine = (p, o, d) => mad(o, d, dot(sub(p, o), d));

/** Closest points between two infinite lines. Returns null when they are parallel. */
export function lineLine(o1, d1, o2, d2) {
  const w = sub(o1, o2);
  const a = dot(d1, d1), b = dot(d1, d2), c = dot(d2, d2), d = dot(d1, w), e = dot(d2, w);
  const den = a * c - b * b;
  if (den < 1e-12 * a * c) return null;
  const s = (b * e - c * d) / den, t = (a * e - b * d) / den;
  return { s, t, p: mad(o1, d1, s), q: mad(o2, d2, t) };
}

/** Ray (o, d) against plane n.x = k. Returns the parameter along d, or null when parallel. */
export function rayPlane(o, d, n, k) {
  const den = dot(n, d);
  if (Math.abs(den) < 1e-9 * len(d)) return null;
  return (k - dot(n, o)) / den;
}

// Matrices ------------------------------------------------------------------

export const M = {
  identity: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],

  mul(a, b) {
    const r = new Array(16);
    for (let c = 0; c < 4; c++)
      for (let i = 0; i < 4; i++)
        r[c * 4 + i] =
          a[i] * b[c * 4] + a[4 + i] * b[c * 4 + 1] + a[8 + i] * b[c * 4 + 2] + a[12 + i] * b[c * 4 + 3];
    return r;
  },

  /** Transform a point. */
  pt: (m, p) => [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ],

  /** Transform a direction (ignores translation, does not renormalise). */
  dir: (m, d) => [
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2],
  ],

  /** Transform a plane normal: inverse-transpose, renormalised. Pass the inverse matrix. */
  nrm: (inv, n) => norm([
    inv[0] * n[0] + inv[1] * n[1] + inv[2] * n[2],
    inv[4] * n[0] + inv[5] * n[1] + inv[6] * n[2],
    inv[8] * n[0] + inv[9] * n[1] + inv[10] * n[2],
  ]),

  det: (m) =>
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]),

  /** Inverse of an affine matrix. */
  inv(m) {
    const d = M.det(m);
    if (Math.abs(d) < 1e-300) return M.identity();
    const k = 1 / d;
    const r = [
      (m[5] * m[10] - m[6] * m[9]) * k, (m[2] * m[9] - m[1] * m[10]) * k, (m[1] * m[6] - m[2] * m[5]) * k, 0,
      (m[6] * m[8] - m[4] * m[10]) * k, (m[0] * m[10] - m[2] * m[8]) * k, (m[2] * m[4] - m[0] * m[6]) * k, 0,
      (m[4] * m[9] - m[5] * m[8]) * k, (m[1] * m[8] - m[0] * m[9]) * k, (m[0] * m[5] - m[1] * m[4]) * k, 0,
      0, 0, 0, 1,
    ];
    const t = M.dir(r, [m[12], m[13], m[14]]);
    r[12] = -t[0]; r[13] = -t[1]; r[14] = -t[2];
    return r;
  },

  move: (v) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1],

  /** Rotation by `ang` radians about `axis` through point `c`. */
  rot(axis, ang, c = [0, 0, 0]) {
    const [x, y, z] = norm(axis), s = Math.sin(ang), k = Math.cos(ang), t = 1 - k;
    const r = [
      t * x * x + k, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + k, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + k, 0,
      0, 0, 0, 1,
    ];
    const o = sub(c, M.dir(r, c));
    r[12] = o[0]; r[13] = o[1]; r[14] = o[2];
    return r;
  },

  /** Scale by (sx, sy, sz) along the axes of an optional frame, keeping point `c` fixed. */
  scale(sx, sy, sz, c = [0, 0, 0], frame = null) {
    let r = [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];
    if (frame) {
      const f = M.frame(frame[0], frame[1], frame[2]);
      r = M.mul(M.mul(f, r), M.inv(f));
    }
    const o = sub(c, M.dir(r, c));
    r[12] = o[0]; r[13] = o[1]; r[14] = o[2];
    return r;
  },

  frame: (x, y, z, o = [0, 0, 0]) => [
    x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, o[0], o[1], o[2], 1,
  ],

  isIdentity: (m) => M.identity().every((v, i) => Math.abs(v - m[i]) < 1e-12),
};

/** Axis-aligned box that grows to fit points. */
export class Box {
  constructor() {
    this.min = [Infinity, Infinity, Infinity];
    this.max = [-Infinity, -Infinity, -Infinity];
  }
  add(p) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < this.min[i]) this.min[i] = p[i];
      if (p[i] > this.max[i]) this.max[i] = p[i];
    }
    return this;
  }
  get empty() { return this.min[0] > this.max[0]; }
  get center() { return this.empty ? [0, 0, 0] : mid(this.min, this.max); }
  get size() { return this.empty ? [0, 0, 0] : sub(this.max, this.min); }
  get radius() { return this.empty ? 0 : dist(this.min, this.max) / 2; }
  corners() {
    const { min: a, max: b } = this;
    return [
      [a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]],
      [a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]],
    ];
  }
  overlaps(o, pad = TOL) {
    for (let i = 0; i < 3; i++) if (this.min[i] > o.max[i] + pad || this.max[i] < o.min[i] - pad) return false;
    return true;
  }
}
