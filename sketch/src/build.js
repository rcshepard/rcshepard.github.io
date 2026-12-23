// Turns loose triangles from other programs back into clean faces: flat neighbours join
// into one outline, curved ones are smoothed, doubled-up back faces become a back material.
import { TOL, sub, mul, cross, dot, dist, basis } from './vec.js';
import { mapAt } from './mesh.js';
import { planarRegions, inLoops } from './planar.js';

const PAIR = 67108864;
const key = (a, b) => (a < b ? a * PAIR + b : b * PAIR + a);

/** Do two texture placements agree at these points? */
const agree = (a, b, pts) => {
  if (!a || !b) return a === b || (!a && !b);
  return pts.every((p) => { const s = mapAt(a, p), t = mapAt(b, p); return Math.abs(s[0] - t[0]) < 2e-3 && Math.abs(s[1] - t[1]) < 2e-3; });
};

/** Finds the corners that lie along a straight line between two others, in order. */
function finder(mesh, ids) {
  const list = [...ids].map((i) => mesh.V.get(i)).sort((a, b) => a.p[0] - b.p[0]), xs = list.map((v) => v.p[0]);
  const from = (x) => { let a = 0, b = xs.length; while (a < b) { const m = (a + b) >> 1; if (xs[m] < x) a = m + 1; else b = m; } return a; };
  return (a, b) => {
    const A = mesh.pos(a), B = mesh.pos(b), d = sub(B, A), l2 = dot(d, d), on = [];
    for (let i = from(Math.min(A[0], B[0]) - TOL), top = Math.max(A[0], B[0]) + TOL; i < list.length && xs[i] <= top; i++) {
      const { id, p } = list[i], t = id === a || id === b ? -1 : dot(sub(p, A), d) / l2;
      if (t > 0 && t < 1 && dist([A[0] + d[0] * t, A[1] + d[1] * t, A[2] + d[2] * t], p) < 2 * TOL) on.push([t, id]);
    }
    return on.sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  };
}

/**
 * tris:  [{ p: [P, Q, R], n: [normals] | null, mat, uv }]   uv is a texture placement
 * lines: [[P, Q], ...] edges the file draws on purpose
 * Returns how many faces were made.
 */
export function addTriangles(mesh, tris, lines = []) {
  const T = [], seen = new Map();
  for (const t of tris) {
    const v = t.p.map((p) => mesh.addVertex(p));
    if (v[0] === v[1] || v[1] === v[2] || v[2] === v[0]) continue;
    const P = v.map((k) => mesh.pos(k)), c = cross(sub(P[1], P[0]), sub(P[2], P[0])), l = Math.hypot(...c);
    if (l / Math.max(dist(P[0], P[1]), dist(P[1], P[2]), dist(P[2], P[0])) < 2 * TOL) continue; // no width
    const n = mul(c, 1 / l), id = [...v].sort((a, b) => a - b).join(), was = seen.get(id);
    if (was) {
      if (!was.two && dot(was.n, n) < 0) { was.two = true; was.back = t.mat || 0; was.uvb = t.uv || null; }
      continue;
    }
    const q = { v, P, n, d: dot(n, P[0]), size: l, mat: t.mat || 0, uv: t.uv || null, back: t.back || 0, uvb: (t.back && t.uv) || null, both: !!t.back, vn: t.n || null, up: T.length };
    seen.set(id, q);
    T.push(q);
  }
  for (const q of T) if (q.two && !q.both && q.back === q.mat) { q.back = 0; q.uvb = null; } // the same on both sides needs no back

  // The sides of every triangle. A side with nothing across it may run past corners that its
  // neighbours do use (cutting a face into triangles skips them), so split it there.
  const sides = new Map(), file = (k, i, a, b) => { const e = key(a, b), s = { k, i, a, b }; if (sides.has(e)) sides.get(e).push(s); else sides.set(e, [s]); return s; };
  T.forEach((t, k) => { t.sides = [0, 1, 2].map((i) => file(k, i, t.v[i], t.v[(i + 1) % 3])); });
  const open = [...sides].filter(([, s]) => s.length === 1), ends = new Set(open.flatMap(([, [s]]) => [s.a, s.b]));
  const pairs = lines.map(([p, q]) => [mesh.addVertex(p), mesh.addVertex(q)]).filter(([a, b]) => a !== b);
  for (const [a, b] of pairs) ends.add(a).add(b);
  const between = ends.size < 40000 ? finder(mesh, ends) : () => [];
  for (const [e, [s]] of open) {
    const on = between(s.a, s.b);
    if (!on.length) continue;
    sides.delete(e);
    const run = [s.a, ...on, s.b], t = T[s.k];
    t.sides.splice(t.sides.indexOf(s), 1, ...on.concat(0).map((_, j) => file(s.k, s.i, run[j], run[j + 1])));
  }
  const drawn = new Map();
  for (const [a, b] of pairs) { const run = sides.has(key(a, b)) ? [a, b] : [a, ...between(a, b), b]; for (let i = 0; i + 1 < run.length; i++) drawn.set(key(run[i], run[i + 1]), [run[i], run[i + 1]]); }

  // Join flat neighbours that look the same.
  const root = (i) => { while (T[i].up !== i) i = T[i].up = T[T[i].up].up; return i; };
  const lies = (t, p) => Math.abs(dot(t.n, p) - t.d) < 1.5 * TOL;
  const alike = (s, q) => {
    const A = T[s.k], B = T[q.k];
    if (s.a !== q.b || A.mat !== B.mat || A.back !== B.back || dot(A.n, B.n) < 0.99999) return false;
    return lies(T[root(s.k)], B.P[(q.i + 2) % 3]) && lies(T[root(q.k)], A.P[(s.i + 2) % 3]) && agree(A.uv, B.uv, B.P) && agree(A.uvb, B.uvb, B.P);
  };
  const join = (i, j) => { const a = root(i), b = root(j); if (a === b) return; const [keep, drop] = T[a].size >= T[b].size ? [a, b] : [b, a]; T[drop].up = keep; };
  for (const [e, s] of sides) {
    if (s.length < 2 || drawn.has(e)) continue;
    // Where flat surfaces cross, the line can go only if every one of them carries on past it.
    const left = [...s], both = [];
    while (left.length) {
      const one = left.pop(), k = left.findIndex((q) => alike(one, q));
      if (k < 0) break;
      both.push([one.k, left.splice(k, 1)[0].k]);
    }
    if (both.length * 2 === s.length) for (const [i, j] of both) join(i, j);
  }
  const groups = new Map();
  T.forEach((_, k) => { const r = root(k); if (groups.has(r)) groups.get(r).push(k); else groups.set(r, [k]); });

  let made = 0;
  const alone = (t, look) => (mesh._newFace([t.sides.map((s) => s.a)], look) ? 1 : 0);
  for (const [r, ks] of groups) {
    const R = T[r], look = { mat: R.mat, back: R.back, uv: R.uv, uvb: R.uvb };
    if (ks.length === 1) { made += alone(R, look); continue; }
    const rim = [], [u, w] = basis(R.n), flat = (id) => { const p = mesh.pos(id); return [dot(p, u), dot(p, w)]; };
    for (const k of ks) for (const { a, b } of T[k].sides) if (!sides.get(key(a, b)).some((q) => q.k !== k && q.a === b && root(q.k) === r)) rim.push([a, b]);
    const mids = ks.map((k) => { const q = T[k].v.map(flat); return [(q[0][0] + q[1][0] + q[2][0]) / 3, (q[0][1] + q[1][1] + q[2][1]) / 3]; });
    let got = 0;
    for (const g of planarRegions(rim, flat, 1e-12)) if (mids.some((c) => inLoops(c, g.loops2)) && mesh._newFace([g.outer, ...g.holes], look)) got++;
    if (!got) for (const k of ks) got += alone(T[k], look);
    made += got;
  }

  // Which edges to show. Files that draw their edges say so; otherwise go by the shading.
  const close = (a, b) => dot(a, b) > 0.9995 * Math.hypot(...a) * Math.hypot(...b);
  const at = (t, v) => t.vn[t.v.indexOf(v)]; // undefined for a corner partway along a side
  const inner = [];
  let crisp = 0, covered = 0;
  for (const [e, s] of sides) {
    if (s.length !== 2) continue;
    const [{ k: i, a, b }, { k: j }] = s, A = T[i], B = T[j], edge = mesh.E.get(mesh.edgeBetween(a, b));
    if (!edge || edge.f.size !== 2) continue;
    const flush = dot(A.n, B.n) > 0.9998 && A.mat === B.mat;
    const shaded = A.vn && B.vn && A.mat === B.mat && dot(A.n, B.n) > 0.2 && [a, b].every((v) => { const p = at(A, v), q = at(B, v); return p && q && close(p, q); });
    const soft = flush || !!shaded;
    if (!soft) { crisp++; if (drawn.has(e)) covered++; }
    inner.push([edge, e, soft]);
  }
  const trust = drawn.size > 0 && covered >= crisp * 0.5;
  for (const [edge, e, soft] of inner) edge.soft = drawn.has(e) ? false : trust || soft;
  for (const [a, b] of drawn.values()) if (mesh.edgeBetween(a, b) === undefined) for (const k of mesh.insertSegment(mesh.pos(a), mesh.pos(b))) mesh.E.get(k).soft = false;
  for (const v of [...mesh.V.values()]) if (v.e.size === 2 || !v.e.size) mesh.healVertex(v.id);
  return made;
}
