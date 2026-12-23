// The modeling mesh. Edges and faces "stick" together the way they do in SketchUp:
//   - lines that cross split each other
//   - a closed flat loop of edges becomes a face
//   - lines drawn across a face split it, loops drawn inside a face cut out a new one
//   - erasing the line between two coplanar faces merges them again
//
// Vertex positions and face loops are replaced, never edited in place, so snapshots for
// undo can share them.
import { TOL, add, sub, mul, mad, dot, cross, len, dist, norm, neg, basis, M, Box } from './vec.js';
import { planarRegions, inLoops, innerPoint, area2, loopsKey, flipTriangles, delaunay } from './planar.js';

const CELL = 1e4; // vertex lookup grid: cells per metre
const PAIR = 67108864;
const pairKey = (a, b) => (a < b ? a * PAIR + b : b * PAIR + a);

/** Newell normal: works for concave and slightly non-planar loops. Length is twice the area. */
export function loopNormal(pts) {
  let x = 0, y = 0, z = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j], b = pts[i];
    x += (a[1] - b[1]) * (a[2] + b[2]);
    y += (a[2] - b[2]) * (a[0] + b[0]);
    z += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return [x, y, z];
}

// Texture placement: eight numbers that turn a point into picture coordinates,
// u = m0 x + m1 y + m2 z + m3 and v = m4 x + m5 y + m6 z + m7. A face without one uses
// its material's real-world size instead.
export const mapAt = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7]];

/** The placement that gives three corners these picture coordinates. */
export function mapFrom(p, uv) {
  const e1 = sub(p[1], p[0]), e2 = sub(p[2], p[0]), n = cross(e1, e2), k = dot(n, n), out = [];
  if (k < 1e-24) return null;
  const a = cross(e2, n), b = cross(n, e1);
  for (const i of [0, 1]) {
    const g = mul(add(mul(a, uv[1][i] - uv[0][i]), mul(b, uv[2][i] - uv[0][i])), 1 / k);
    out.push(g[0], g[1], g[2], uv[0][i] - dot(g, p[0]));
  }
  return out;
}

/** The same picture after everything moves by the matrix that `inv` undoes. */
export const mapMoved = (m, inv) => m && [0, 4].flatMap((o) => {
  const g = [m[o], m[o + 1], m[o + 2]];
  return [dot(g, [inv[0], inv[1], inv[2]]), dot(g, [inv[4], inv[5], inv[6]]), dot(g, [inv[8], inv[9], inv[10]]), m[o + 3] + dot(g, [inv[12], inv[13], inv[14]])];
});
export const sameMap = (a, b) => a === b || (!!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1e-6 * (1 + Math.abs(v))));

export const samePlane = (n1, d1, n2, d2) => {
  const c = dot(n1, n2);
  return Math.abs(c) > 1 - 1e-9 && Math.abs(d1 - (c < 0 ? -d2 : d2)) < TOL;
};

/** A flat polygon in space that can answer "is this point inside me?". */
export class Poly {
  constructor(loops, n) {
    this.n = n;
    const [u, v] = basis(n);
    this.u = u;
    this.v = v;
    this.loops = loops.map((l) => l.map((p) => [dot(p, u), dot(p, v)]));
  }
  has(p) { return inLoops([dot(p, this.u), dot(p, this.v)], this.loops); }
  /** Is p (projected onto the plane) on the outline? */
  near(p, tol = 2 * TOL) {
    const x = dot(p, this.u), y = dot(p, this.v);
    return this.loops.some((l) => l.some((a, i) => {
      const b = l[(i + 1) % l.length], dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y) < tol;
    }));
  }
}

/** Where two segments cross in both their interiors, or null. */
function crossing(A, B, C, D) {
  const u = sub(B, A), v = sub(D, C), w = sub(A, C);
  const a = dot(u, u), b = dot(u, v), c = dot(v, v), d = dot(u, w), e = dot(v, w);
  const den = a * c - b * b;
  if (den < 1e-12 * a * c) return null;
  const s = (b * e - c * d) / den, t = (a * e - b * d) / den;
  const la = Math.sqrt(a), lc = Math.sqrt(c);
  if (s * la < TOL || (1 - s) * la < TOL || t * lc < TOL || (1 - t) * lc < TOL) return null;
  const p = mad(A, u, s), q = mad(C, v, t);
  return dist(p, q) > TOL ? null : { s, p: q };
}

export class Mesh {
  constructor() {
    this.V = new Map(); // id -> { id, p, e:Set<edge id> }
    this.E = new Map(); // id -> { id, a, b, va, vb, f:Set<face id>, soft, hide, curve }
    this.F = new Map(); // id -> { id, loops, n, d, mat, back, hide, uv, uvb }
    this.C = new Map(); // id -> { id, kind, center, normal, radius }
    this.next = 1;
    this.pair = new Map();
    this.cells = new Map();
    this.followE = []; // edge id sets that keep up with splits
    this.followF = []; // face id sets that keep up with splits and merges
    this.log = null; // undo steps for a trial change, newest last
    this.focus = null; // { V, E } the only parts an operation needs to look at
  }

  // Trial changes: begin(), change anything, then rollback() to be exactly where you were.
  // Much cheaper than restoring a snapshot when little has changed.
  begin() { this.log = []; this._was = this.next; }
  rollback() {
    const log = this.log;
    this.log = null;
    for (let i = log.length - 1; i >= 0; i--) log[i]();
    this.next = this._was;
  }

  /** Limit searches for crossings to what lies inside a box. Everything new joins in. */
  focusOn(box) {
    const V = new Set(), E = new Set(), lo = box.min.map((c) => c - 4 * TOL), hi = box.max.map((c) => c + 4 * TOL);
    for (const v of this.V.values()) { const q = v.p; if (q[0] >= lo[0] && q[0] <= hi[0] && q[1] >= lo[1] && q[1] <= hi[1] && q[2] >= lo[2] && q[2] <= hi[2]) V.add(v); }
    for (const e of this.E.values()) {
      const a = e.va.p, b = e.vb.p;
      if (Math.max(a[0], b[0]) < lo[0] || Math.min(a[0], b[0]) > hi[0] || Math.max(a[1], b[1]) < lo[1] || Math.min(a[1], b[1]) > hi[1] || Math.max(a[2], b[2]) < lo[2] || Math.min(a[2], b[2]) > hi[2]) continue;
      E.add(e);
    }
    this.focus = { V, E };
  }
  get _nearV() { return this.focus ? this.focus.V : this.V.values(); }
  get _nearE() { return this.focus ? this.focus.E : this.E.values(); }

  get empty() { return !this.E.size; }
  pos(id) { return this.V.get(id).p; }
  points(loop) { return loop.map((v) => this.V.get(v).p); }

  // Vertices ----------------------------------------------------------------

  _cell(x, y, z) { return (x * 73856093) ^ (y * 19349663) ^ (z * 83492791); }

  _home(p) { return this._cell(Math.floor(p[0] * CELL), Math.floor(p[1] * CELL), Math.floor(p[2] * CELL)); }

  _file(v) {
    const k = this._home(v.p), c = this.cells.get(k);
    if (c) c.push(v); else this.cells.set(k, [v]);
  }

  _unfile(v) {
    const k = this._home(v.p), c = this.cells.get(k);
    if (!c) return;
    c.splice(c.indexOf(v), 1);
    if (!c.length) this.cells.delete(k);
  }

  /** The vertex at a point (within tolerance), or null. */
  vertexAt(p, skip = null) {
    const lo = p.map((c) => Math.floor((c - TOL) * CELL)), hi = p.map((c) => Math.floor((c + TOL) * CELL));
    let best = null, bd = TOL;
    for (let x = lo[0]; x <= hi[0]; x++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let z = lo[2]; z <= hi[2]; z++) {
          const c = this.cells.get(this._cell(x, y, z));
          if (!c) continue;
          for (const v of c) {
            if (v === skip) continue;
            const d = dist(v.p, p);
            if (d < bd) { bd = d; best = v; }
          }
        }
    return best;
  }

  _newVertex(p) {
    const v = { id: this.next++, p: [p[0], p[1], p[2]], e: new Set() };
    this.V.set(v.id, v);
    this._file(v);
    this.focus?.V.add(v);
    this.log?.push(() => { this._unfile(v); this.V.delete(v.id); });
    return v.id;
  }

  /** Vertex at p, reusing an existing one, without touching edges that pass through. */
  addVertex(p) {
    const v = this.vertexAt(p);
    return v ? v.id : this._newVertex(p);
  }

  /** Vertex at p; any edge passing through p is split there. */
  placeVertex(p) {
    const v = this.vertexAt(p);
    if (v) return v.id;
    const hits = this.edgesThrough(p);
    const id = this._newVertex(p);
    for (const e of hits) this.splitEdge(e, id);
    return id;
  }

  setPos(id, p) {
    const v = this.V.get(id), old = v.p;
    this._unfile(v);
    v.p = p;
    this._file(v);
    this.log?.push(() => { this._unfile(v); v.p = old; this._file(v); });
  }

  edgesThrough(p) {
    const out = [];
    for (const e of this._nearE) {
      const a = e.va.p, b = e.vb.p;
      if (
        p[0] < Math.min(a[0], b[0]) - TOL || p[0] > Math.max(a[0], b[0]) + TOL ||
        p[1] < Math.min(a[1], b[1]) - TOL || p[1] > Math.max(a[1], b[1]) + TOL ||
        p[2] < Math.min(a[2], b[2]) - TOL || p[2] > Math.max(a[2], b[2]) + TOL
      ) continue;
      const d = sub(b, a), t = dot(sub(p, a), d) / dot(d, d);
      if (t > 0 && t < 1 && dist(mad(a, d, t), p) < TOL) out.push(e.id);
    }
    return out;
  }

  // Edges -------------------------------------------------------------------

  edgeBetween(a, b) { return this.pair.get(pairKey(a, b)); }

  other(eid, v) { const e = this.E.get(eid); return e.a === v ? e.b : e.a; }

  _newEdge(a, b, at = {}) {
    const have = this.edgeBetween(a, b);
    if (have !== undefined) return have;
    const e = { id: this.next++, a, b, va: this.V.get(a), vb: this.V.get(b), f: new Set(), soft: !!at.soft, hide: !!at.hide, curve: at.curve || 0 };
    this.E.set(e.id, e);
    this.pair.set(pairKey(a, b), e.id);
    e.va.e.add(e.id);
    e.vb.e.add(e.id);
    this.focus?.E.add(e);
    this.log?.push(() => this._detach(e));
    return e.id;
  }

  _detach(e) {
    this.E.delete(e.id);
    this.pair.delete(pairKey(e.a, e.b));
    e.va.e.delete(e.id);
    e.vb.e.delete(e.id);
    this.focus?.E.delete(e);
  }

  /** Take an edge out without touching the faces that use it. */
  _takeEdge(e) {
    this._detach(e);
    this.log?.push(() => { this.E.set(e.id, e); this.pair.set(pairKey(e.a, e.b), e.id); e.va.e.add(e.id); e.vb.e.add(e.id); });
  }

  _dropEdge(id) {
    const e = this.E.get(id);
    if (!e) return;
    for (const f of [...e.f]) this._dropFace(f);
    this._takeEdge(e);
  }

  _dropLooseVertex(id) {
    const v = this.V.get(id);
    if (!v || v.e.size) return;
    this._unfile(v);
    this.V.delete(id);
    this.focus?.V.delete(v);
    this.log?.push(() => { this.V.set(id, v); this._file(v); });
  }

  _link(e, f) {
    if (e.f.has(f)) return;
    e.f.add(f);
    this.log?.push(() => e.f.delete(f));
  }
  _unlink(e, f) {
    if (!e || !e.f.delete(f)) return;
    this.log?.push(() => e.f.add(f));
  }
  /** Change a face's loops and plane together. */
  _setFace(f, loops, n = f.n, d = f.d) {
    const { loops: l0, n: n0, d: d0 } = f;
    f.loops = loops;
    f.n = n;
    f.d = d;
    this.log?.push(() => { f.loops = l0; f.n = n0; f.d = d0; });
  }
  _setMaps(f, uv, uvb) {
    const { uv: u0, uvb: b0 } = f;
    f.uv = uv;
    f.uvb = uvb;
    this.log?.push(() => { f.uv = u0; f.uvb = b0; });
  }
  _setCurve(id, c) {
    const was = this.C.get(id);
    if (c) this.C.set(id, c); else this.C.delete(id);
    this.log?.push(() => { if (was) this.C.set(id, was); else this.C.delete(id); });
  }

  /** Split an edge at a vertex that lies on it. Faces using the edge gain the vertex. */
  splitEdge(id, v) {
    const e = this.E.get(id);
    if (!e || e.a === v || e.b === v) return [];
    const faces = [...e.f];
    this._takeEdge(e);
    const parts = [this._newEdge(e.a, v, e), this._newEdge(v, e.b, e)];
    for (const fid of faces) {
      const f = this.F.get(fid);
      this._setFace(f, f.loops.map((l) => {
        for (let i = 0; i < l.length; i++) {
          const p = l[i], q = l[(i + 1) % l.length];
          if ((p === e.a && q === e.b) || (p === e.b && q === e.a)) return [...l.slice(0, i + 1), v, ...l.slice(i + 1)];
        }
        return l;
      }));
      for (const k of parts) this._link(this.E.get(k), fid);
    }
    for (const s of this.followE) if (s.delete(id)) for (const k of parts) s.add(k);
    return parts;
  }

  /**
   * Add a straight segment, splitting it and whatever it crosses.
   * Returns the ids of every edge along it, both new and already there.
   */
  insertSegment(p, q, at = {}) {
    const a = this.placeVertex(p), b = this.placeVertex(q);
    if (a === b) return [];
    const A = this.pos(a), B = this.pos(b), d = sub(B, A), L2 = dot(d, d);
    const lo = [0, 1, 2].map((i) => Math.min(A[i], B[i]) - TOL), hi = [0, 1, 2].map((i) => Math.max(A[i], B[i]) + TOL);
    const stops = [[0, a], [1, b]];
    for (const v of this._nearV) {
      const c = v.p;
      if (c[0] < lo[0] || c[0] > hi[0] || c[1] < lo[1] || c[1] > hi[1] || c[2] < lo[2] || c[2] > hi[2]) continue;
      if (v.id === a || v.id === b) continue;
      const t = dot(sub(c, A), d) / L2;
      if (t > 0 && t < 1 && dist(mad(A, d, t), c) < TOL) stops.push([t, v.id]);
    }
    const cuts = [];
    for (const e of this._nearE) {
      if (e.a === a || e.a === b || e.b === a || e.b === b) continue;
      const C = e.va.p, D = e.vb.p;
      if (
        Math.max(C[0], D[0]) < lo[0] || Math.min(C[0], D[0]) > hi[0] ||
        Math.max(C[1], D[1]) < lo[1] || Math.min(C[1], D[1]) > hi[1] ||
        Math.max(C[2], D[2]) < lo[2] || Math.min(C[2], D[2]) > hi[2]
      ) continue;
      const x = crossing(A, B, C, D);
      if (x) cuts.push([x.s, e.id, x.p]);
    }
    for (const [s, id, pt] of cuts) {
      const v = this.addVertex(pt);
      if (this.E.has(id)) this.splitEdge(id, v);
      if (!stops.some((o) => o[1] === v)) stops.push([s, v]);
    }
    stops.sort((m, n) => m[0] - n[0]);
    const out = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      if (stops[i][1] !== stops[i + 1][1]) out.push(this._newEdge(stops[i][1], stops[i + 1][1], at));
    }
    return out;
  }

  /** Join two collinear edges that meet at a vertex nothing else uses. */
  healVertex(id) {
    const v = this.V.get(id);
    if (!v) return false;
    if (!v.e.size) { this._dropLooseVertex(id); return false; }
    if (v.e.size !== 2) return false;
    const [e1, e2] = [...v.e].map((k) => this.E.get(k));
    if (e1.soft !== e2.soft || e1.hide !== e2.hide || e1.curve !== e2.curve) return false;
    const a = e1.a === id ? e1.b : e1.a, b = e2.a === id ? e2.b : e2.a;
    if (a === b || this.edgeBetween(a, b) !== undefined) return false;
    const A = this.pos(a), B = this.pos(b), d = sub(B, A), t = dot(sub(v.p, A), d) / dot(d, d);
    if (t <= 0 || t >= 1 || dist(mad(A, d, t), v.p) > TOL) return false;
    const faces = [...e1.f];
    for (const fid of faces) {
      const f = this.F.get(fid);
      this._setFace(f, f.loops.map((l) => (l.includes(id) ? l.filter((w) => w !== id) : l)));
    }
    this._takeEdge(e1);
    this._takeEdge(e2);
    this._dropLooseVertex(id);
    const k = this._newEdge(a, b, e1);
    for (const fid of faces) this._link(this.E.get(k), fid);
    for (const s of this.followE) {
      const had = s.delete(e1.id) | s.delete(e2.id);
      if (had) s.add(k);
    }
    return true;
  }

  edgeDir(id) { const e = this.E.get(id); return norm(sub(e.vb.p, e.va.p)); }
  edgeLen(id) { const e = this.E.get(id); return dist(e.vb.p, e.va.p); }

  curveEdges(c) {
    const out = [];
    if (c) for (const e of this.E.values()) if (e.curve === c) out.push(e.id);
    return out;
  }

  newCurve(data) {
    const c = { ...data, id: this.next++ };
    this._setCurve(c.id, c);
    return c.id;
  }

  // Faces -------------------------------------------------------------------

  /** Add a face from loops of vertex ids. The outer loop decides which way it faces. */
  _newFace(loops, at = {}, id) {
    const outer = loops[0], raw = loopNormal(this.points(outer)), l = len(raw);
    if (l < 1e-14) return 0;
    const n = mul(raw, 1 / l);
    const fixed = [outer];
    for (let i = 1; i < loops.length; i++) {
      const h = loops[i];
      fixed.push(dot(loopNormal(this.points(h)), n) > 0 ? [...h].reverse() : h);
    }
    let d = 0;
    for (const v of outer) d += dot(n, this.pos(v));
    const f = {
      id: id || this.next++, loops: fixed, n, d: d / outer.length,
      mat: at.mat || 0, back: at.back || 0, hide: !!at.hide, uv: at.uv || null, uvb: at.uvb || null,
    };
    this.F.set(f.id, f);
    this.log?.push(() => this.F.delete(f.id));
    for (const lp of fixed)
      for (let i = 0; i < lp.length; i++) this._link(this.E.get(this._newEdge(lp[i], lp[(i + 1) % lp.length])), f.id);
    return f.id;
  }

  _dropFace(id) {
    const f = this.F.get(id);
    if (!f) return;
    for (const k of this.faceEdges(id)) this._unlink(this.E.get(k), id);
    this.F.delete(id);
    this.log?.push(() => this.F.set(id, f));
  }

  faceEdges(id) {
    const out = [];
    for (const l of this.F.get(id).loops)
      for (let i = 0; i < l.length; i++) {
        const k = this.edgeBetween(l[i], l[(i + 1) % l.length]);
        if (k !== undefined) out.push(k);
      }
    return out;
  }

  faceArea(id) {
    const f = this.F.get(id);
    let a = 0;
    for (const l of f.loops) a += dot(loopNormal(this.points(l)), f.n) / 2;
    return Math.abs(a);
  }

  /** A point inside the face. */
  faceCenter(id) {
    const f = this.F.get(id), [u, v] = basis(f.n);
    const c = innerPoint(f.loops.map((l) => this.points(l).map((p) => [dot(p, u), dot(p, v)])));
    return add(add(mul(u, c[0]), mul(v, c[1])), mul(f.n, f.d));
  }

  facePoly(id) {
    const f = this.F.get(id);
    return new Poly(f.loops.map((l) => this.points(l)), f.n);
  }

  coplanar(f, g) {
    const A = this.F.get(f), B = this.F.get(g);
    if (Math.abs(dot(A.n, B.n)) < 0.99999) return false;
    return B.loops[0].every((v) => Math.abs(dot(A.n, this.pos(v)) - A.d) < 2 * TOL);
  }

  reverseFace(id) {
    const f = this.F.get(id);
    this._setFace(f, f.loops.map((l) => [...l].reverse()), neg(f.n), -f.d);
  }

  _replaced(oldIds, newId) {
    for (const s of this.followF) if (oldIds.some((o) => s.has(o))) s.add(newId);
  }

  /**
   * Work out the faces on one plane again from its edges.
   * `decide(region, old)` is called for every enclosed region with the face that used to
   * cover it (or null) and returns null for "no face here" or the attributes to use:
   * { mat, back, hide, normal }.
   * Edges in `drop` are about to be erased and are ignored. A hole that has an edge in
   * `heal` closes up. With `zone` (a box around everything that changed) faces that do not
   * reach into it are left alone, which matters when many faces share a plane.
   */
  rebuildPlane(plane, decide, { drop = null, heal = null, zone = null } = {}) {
    let { n, d } = plane;
    // Prefer the exact plane of a face that is already there.
    for (const f of this.F.values()) if (samePlane(f.n, f.d, n, d)) { n = f.n; d = f.d; break; }
    const [u, w] = basis(n), T = 2 * TOL, on = new Set(), flat = (id) => on.has(id);
    for (const v of this.V.values()) {
      const p = v.p, off = n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - d;
      if (off < T && off > -T) on.add(v.id);
    }
    // Only edges and faces that hang off those vertices can lie on the plane.
    let flatEdges = [];
    const near = new Set();
    for (const id of on) for (const k of this.V.get(id).e) {
      const e = this.E.get(k);
      if (e.a !== id || !on.has(e.b)) continue;
      flatEdges.push(e);
      for (const f of e.f) near.add(f);
    }
    const isOld = (f) => Math.abs(dot(f.n, n)) >= 0.99999 && f.loops[0].every(flat);
    if (zone) {
      const lo = zone.min.map((c) => c - 4 * TOL), hi = zone.max.map((c) => c + 4 * TOL), used = new Set();
      const apart = (a, b) => Math.max(a[0], b[0]) < lo[0] || Math.min(a[0], b[0]) > hi[0] || Math.max(a[1], b[1]) < lo[1] || Math.min(a[1], b[1]) > hi[1] || Math.max(a[2], b[2]) < lo[2] || Math.min(a[2], b[2]) > hi[2];
      for (const id of near) {
        const f = this.F.get(id), box = new Box();
        for (const v of f.loops[0]) box.add(this.V.get(v).p);
        if (apart(box.min, box.max) || !isOld(f)) near.delete(id);
        else for (const k of this.faceEdges(id)) used.add(k);
      }
      flatEdges = flatEdges.filter((e) => used.has(e.id) || !apart(e.va.p, e.vb.p));
    }
    const to2 = (id) => { const p = this.V.get(id).p; return [dot(p, u), dot(p, w)]; };

    const olds = [];
    for (const fid of near) {
      const f = this.F.get(fid);
      if (!isOld(f)) continue;
      const l2 = f.loops.map((l) => l.map(to2));
      let a = 0, healed = null;
      for (const l of l2) a += area2(l);
      if (heal && f.loops.length > 1) {
        const closes = (l) => l.some((v, k) => heal.has(this.edgeBetween(v, l[(k + 1) % l.length])));
        if (f.loops.slice(1).some(closes)) healed = l2.filter((_, i) => !i || !closes(f.loops[i]));
      }
      olds.push({ f, l2, healed, key: loopsKey(f.loops), area: Math.abs(a), at: innerPoint(l2) });
    }
    for (const o of olds) this._dropFace(o.f.id);

    const pairs = [];
    for (const e of flatEdges) if (!(drop && drop.has(e.id))) pairs.push([e.a, e.b]);
    const made = [];
    for (const r of planarRegions(pairs, to2)) {
      const covering = olds.filter((o) => inLoops(r.sample, o.l2));
      // Faces that ended up inside this region. This also catches a sample point that
      // happens to sit exactly on a line that is being erased.
      const swallowed = olds.filter((o) => !covering.includes(o) && inLoops(o.at, r.loops2));
      let from = covering.concat(swallowed);
      if (heal && !from.length) from = olds.filter((o) => o.healed && inLoops(r.sample, o.healed));
      let old = null;
      for (const o of from) if (!old || o.area > old.area) old = o;
      r.point = add(add(mul(u, r.sample[0]), mul(w, r.sample[1])), mul(n, d));
      r.n = n;
      const use = decide(r, old ? old.f : null);
      if (!use) continue;
      const loops = [r.outer, ...r.holes];
      const flipIt = use.normal && dot(use.normal, n) < 0;
      const key = loopsKey(loops);
      const twin = olds.find((o) => o.key === key && !o.used);
      if (twin) twin.used = true;
      const id = this._newFace(flipIt ? loops.map((l) => [...l].reverse()) : loops, use, twin ? twin.f.id : 0);
      if (!id) continue;
      if (from.length) this._replaced(from.map((o) => o.f.id), id);
      made.push({ id, region: r, old: old ? old.f : null });
    }
    return made;
  }

  /** Every distinct plane that a loop through these edges could lie on. */
  planesThrough(edgeIds) {
    const planes = [];
    const note = (n, p) => {
      const d = dot(n, p);
      for (const q of planes) if (samePlane(q.n, q.d, n, d)) return;
      planes.push({ n, d });
    };
    for (const id of edgeIds) {
      const e = this.E.get(id);
      if (!e) continue;
      const A = this.pos(e.a), dir = this.edgeDir(id);
      const seen = new Set([e.a, e.b]), stack = [e.a, e.b];
      while (stack.length) {
        const v = stack.pop(), pv = this.pos(v);
        for (const k of this.V.get(v).e) {
          if (k === id) continue;
          const o = this.other(k, v), c = cross(dir, sub(this.pos(o), pv));
          if (len(c) > TOL) note(norm(c), A);
          else if (!seen.has(o)) { seen.add(o); stack.push(o); }
        }
      }
    }
    return planes;
  }

  /** Keep a face as it was. */
  static keep(old) { return { mat: old.mat, back: old.back, hide: old.hide, uv: old.uv, uvb: old.uvb, normal: old.n }; }

  /**
   * Draw segments: [{ p, q, soft, curve }]. Splits what they cross, splits faces they cut,
   * and fills any flat loop they close.
   * `up` is the direction a brand-new face should face when nothing around it decides.
   */
  draw(segs, { up = null, fill = true, mat = 0 } = {}) {
    const track = new Set();
    this.followE.push(track);
    for (const s of segs) for (const id of this.insertSegment(s.p, s.q, s)) track.add(id);
    const faces = this.resolve(track, { up, fill, mat });
    this.followE.pop();
    return { edges: [...track].filter((k) => this.E.has(k)), faces };
  }

  /** Recompute faces around edges that were just added or redrawn. Returns new face ids. */
  resolve(track, { up = null, fill = true, mat = 0 } = {}) {
    const fresh = [];
    for (const pl of this.planesThrough(track)) {
      const made = this.rebuildPlane(pl, (r, old) => {
        if (old) return Mesh.keep(old);
        if (!fill) return null;
        const o = r.outer;
        for (let i = 0; i < o.length; i++) if (track.has(this.edgeBetween(o[i], o[(i + 1) % o.length]))) return { mat };
        return null;
      });
      for (const m of made) if (!m.old) fresh.push(m.id);
    }
    this.orientFresh(fresh, up);
    return fresh;
  }

  /** Make new faces agree with their neighbours, or face `up` when they stand alone. */
  orientFresh(ids, up) {
    const todo = new Set(ids);
    for (const id of ids) {
      const f = this.F.get(id);
      if (!f) continue;
      let vote = 0;
      for (const l of f.loops)
        for (let i = 0; i < l.length; i++) {
          const a = l[i], b = l[(i + 1) % l.length], fs = this.E.get(this.edgeBetween(a, b)).f;
          if (fs.size !== 2) continue;
          for (const g of fs) if (g !== id && !todo.has(g)) vote += this._runs(g, a, b) ? 1 : -1;
        }
      if (vote > 0 || (!vote && up && dot(f.n, up) < 0)) this.reverseFace(id);
      todo.delete(id);
    }
  }

  /** Does face g travel from a to b (rather than b to a) along its boundary? */
  _runs(g, a, b) {
    for (const l of this.F.get(g).loops) {
      const i = l.indexOf(a);
      if (i >= 0 && l[(i + 1) % l.length] === b) return true;
    }
    return false;
  }

  // Erasing -----------------------------------------------------------------

  /** Remove faces and edges. Coplanar faces either side of an erased edge merge. */
  erase(edgeIds, faceIds = []) {
    for (const f of faceIds) this._dropFace(f);
    const drop = new Set([...edgeIds].filter((e) => this.E.has(e)));
    if (!drop.size) return;
    const ends = new Set(), group = new Map(), dead = new Set(), heal = new Set(), planes = [];
    const root = (f) => { while (group.has(f)) f = group.get(f); return f; };
    const notePlane = (f) => {
      const F = this.F.get(f);
      if (!planes.some((q) => samePlane(q.n, q.d, F.n, F.d))) planes.push({ n: F.n, d: F.d });
    };
    for (const id of drop) {
      const e = this.E.get(id);
      ends.add(e.a).add(e.b);
      const fs = [...e.f], paired = new Set();
      for (let i = 0; i < fs.length; i++)
        for (let j = i + 1; j < fs.length; j++) {
          if (paired.has(fs[i]) || paired.has(fs[j]) || !this.coplanar(fs[i], fs[j])) continue;
          paired.add(fs[i]).add(fs[j]);
          const a = root(fs[i]), b = root(fs[j]);
          if (a !== b) group.set(a, b);
          notePlane(fs[i]);
        }
      for (const f of fs) {
        if (paired.has(f)) continue;
        const onHole = this.F.get(f).loops.slice(1)
          .some((l) => l.some((v, i) => this.edgeBetween(v, l[(i + 1) % l.length]) === id));
        if (onHole) { notePlane(f); heal.add(id); } else dead.add(f);
      }
    }
    const deadRoots = new Set([...dead].map(root));
    if (deadRoots.size) for (const f of [...this.F.keys()]) if (deadRoots.has(root(f))) this._dropFace(f);
    const zone = new Box();
    for (const v of ends) zone.add(this.pos(v));
    for (const pl of planes) this.rebuildPlane(pl, (r, old) => old && Mesh.keep(old), { drop, heal, zone });
    for (const id of drop) this._dropEdge(id);
    for (const v of ends) this.healVertex(v);
    this._pruneCurves();
  }

  _pruneCurves() {
    if (!this.C.size) return;
    const live = new Set();
    for (const e of this.E.values()) if (e.curve) live.add(e.curve);
    for (const id of [...this.C.keys()]) if (!live.has(id)) this._setCurve(id, null);
  }

  // Moving ------------------------------------------------------------------

  /** All vertices used by some edges and faces. */
  vertsOf(edgeIds, faceIds = []) {
    const s = new Set();
    for (const id of edgeIds) { const e = this.E.get(id); if (e) s.add(e.a).add(e.b); }
    for (const id of faceIds) { const f = this.F.get(id); if (f) for (const l of f.loops) for (const v of l) s.add(v); }
    return s;
  }

  /**
   * Move vertices with `fn(p) -> p`. Attached geometry stretches; faces that stop being
   * flat are folded. `finish` also welds and re-splits where things now touch.
   * `mirror` says the transform turns space inside out.
   */
  transform(vids, fn, { finish = true, mirror = false } = {}) {
    const faces = new Set();
    for (const v of vids) for (const e of this.V.get(v).e) for (const f of this.E.get(e).f) faces.add(f);
    const partial = [];
    for (const id of faces) {
      const f = this.F.get(id);
      if (f.loops.every((l) => l.every((v) => vids.has(v)))) continue;
      const [u, w] = basis(f.n);
      partial.push({ id, flat: f.loops.map((l) => this.points(l).map((p) => [dot(p, u), dot(p, w)])) });
    }
    // Pictures travel with faces that move as a whole.
    const pinned = [];
    for (const id of faces) {
      const f = this.F.get(id);
      if ((!f.uv && !f.uvb) || partial.some((p) => p.id === id)) continue;
      const l = f.loops[0], P = this.points(l), area = (i, j) => len(cross(sub(P[i], P[0]), sub(P[j], P[0])));
      let best = [1, 2];
      for (let i = 1; i < l.length; i++) for (let j = i + 1; j < Math.min(l.length, i + 40); j++) if (area(i, j) > area(...best)) best = [i, j];
      const at = [0, ...best];
      pinned.push({ f, at: at.map((i) => l[i]), uv: f.uv && at.map((i) => mapAt(f.uv, P[i])), uvb: f.uvb && at.map((i) => mapAt(f.uvb, P[i])) });
    }
    for (const v of vids) this.setPos(v, fn(this.pos(v)));
    for (const { f, at, uv, uvb } of pinned) { const P = this.points(at); this._setMaps(f, uv && mapFrom(P, uv), uvb && mapFrom(P, uvb)); }
    for (const id of faces) this._refit(id);
    for (const { id, flat } of partial) this._fold(id, flat, vids);
    if (mirror) for (const id of faces) if (this.F.has(id) && !partial.some((p) => p.id === id)) this.reverseFace(id);
    this._moveCurves(vids, fn);
    if (finish) this.settle(vids);
  }

  _moveCurves(vids, fn) {
    if (!this.C.size) return;
    const whole = new Map();
    for (const e of this.E.values()) {
      if (!e.curve) continue;
      const ok = vids.has(e.a) && vids.has(e.b), any = vids.has(e.a) || vids.has(e.b), s = whole.get(e.curve) || { ok: true, any: false };
      whole.set(e.curve, { ok: s.ok && ok, any: s.any || any });
    }
    for (const [id, s] of whole) {
      const c = this.C.get(id);
      if (!c || !s.any || !c.center) continue;
      if (!s.ok) { this._setCurve(id, { id, kind: 'curve' }); continue; }
      const o = fn(c.center), [u, v] = basis(c.normal);
      const pu = sub(fn(mad(c.center, u, c.radius)), o), pv = sub(fn(mad(c.center, v, c.radius)), o);
      const ru = len(pu), rv = len(pv);
      if (Math.abs(ru - rv) > 1e-6 * Math.max(1, ru) || Math.abs(dot(pu, pv)) > 1e-6 * ru * rv) this._setCurve(id, { id, kind: 'curve' });
      else this._setCurve(id, { ...c, center: o, radius: ru, normal: norm(cross(pu, pv)) });
    }
  }

  /** Recompute a face's plane from where its vertices are now. */
  _refit(id) {
    const f = this.F.get(id), pts = this.points(f.loops[0]), raw = loopNormal(pts), l = len(raw);
    // New loop arrays tell the drawing cache that the corners moved.
    if (l < 1e-12) return this._setFace(f, f.loops.slice());
    const n = mul(raw, 1 / l);
    let d = 0;
    for (const p of pts) d += dot(n, p);
    this._setFace(f, f.loops.slice(), n, d / pts.length);
  }

  _isFlat(f) {
    for (const l of f.loops) for (const v of l) if (Math.abs(dot(f.n, this.pos(v)) - f.d) > TOL) return false;
    return true;
  }

  /** Break a face that is no longer flat into flat pieces, with as few folds as possible. */
  _fold(id, flat, moved) {
    const f = this.F.get(id);
    if (!f || this._isFlat(f)) return;
    const vid = f.loops.flat(), P = vid.map((v) => this.pos(v)), is = vid.map((v) => moved.has(v));
    const crease = (a, b, c, d) => {
      const n = cross(sub(P[b], P[a]), sub(P[c], P[a])), l = len(n);
      return l > 1e-14 && Math.abs(dot(n, sub(P[d], P[a]))) / l > TOL;
    };
    let tris = flipTriangles(flat, delaunay);
    // Prefer diagonals that leave the parts that did not move flat.
    const cost = (a, b, c, d) => (crease(a, b, c, d) ? 2 : 0) + (is[a] ? 0.5 : 0) + (is[b] ? 0.5 : 0);
    tris = this._flipFor(tris, flat.flat(), cost);

    const owner = new Map(), N = vid.length;
    tris.forEach((T, k) => { for (let i = 0; i < 3; i++) owner.set(T[i] * N + T[(i + 1) % 3], k); });
    const part = tris.map((_, i) => i);
    const root = (i) => { while (part[i] !== i) i = part[i]; return i; };
    tris.forEach((T, k) => {
      for (let i = 0; i < 3; i++) {
        const a = T[i], b = T[(i + 1) % 3], m = owner.get(b * N + a);
        if (m === undefined || m < k) continue;
        const d = tris[m].find((v) => v !== a && v !== b);
        if (!crease(a, b, T[(i + 2) % 3], d)) part[root(m)] = root(k);
      }
    });
    const pieces = new Map();
    tris.forEach((T, k) => { const r = root(k); if (!pieces.has(r)) pieces.set(r, []); pieces.get(r).push(k); });

    const at = Mesh.keep(f), flat1 = flat.flat(), back = new Map(vid.map((v, i) => [v, i]));
    this._dropFace(id);
    const made = [];
    for (const ks of pieces.values()) {
      const inside = new Set(ks), rim = [];
      for (const k of ks)
        for (let i = 0; i < 3; i++) {
          const a = tris[k][i], b = tris[k][(i + 1) % 3], m = owner.get(b * N + a);
          if (m === undefined || !inside.has(m)) rim.push([vid[a], vid[b]]);
        }
      for (const r of planarRegions(rim, (v) => flat1[back.get(v)], 1e-12)) {
        const T = tris[ks.find((k) => {
          const c = [0, 1].map((i) => (flat1[tris[k][0]][i] + flat1[tris[k][1]][i] + flat1[tris[k][2]][i]) / 3);
          return inLoops(c, r.loops2);
        }) ?? -1];
        if (!T) continue;
        const nid = this._newFace([r.outer, ...r.holes], at, made.length ? 0 : id);
        if (nid) made.push(nid);
      }
    }
    for (const m of made) this._replaced([id], m);
  }

  /** Edge flips that lower the total cost of the diagonals. */
  _flipFor(tris, pts, cost) {
    const orient = (a, b, c) =>
      (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    const N = pts.length;
    for (let pass = 0; pass < 40; pass++) {
      const owner = new Map();
      tris.forEach((T, k) => { for (let i = 0; i < 3; i++) owner.set(T[i] * N + T[(i + 1) % 3], k); });
      const far = (a, b) => { // third corner of the triangle that runs a -> b
        const k = owner.get(a * N + b);
        return k === undefined ? -1 : tris[k][(tris[k].indexOf(b) + 1) % 3];
      };
      let done = true;
      search: for (let k = 0; k < tris.length; k++)
        for (let i = 0; i < 3; i++) {
          const a = tris[k][i], b = tris[k][(i + 1) % 3], c = tris[k][(i + 2) % 3], m = owner.get(b * N + a);
          if (m === undefined) continue;
          const d = far(b, a);
          if (orient(c, a, d) <= 1e-14 || orient(d, b, c) <= 1e-14) continue;
          let before = cost(a, b, c, d), after = cost(c, d, a, b);
          for (const [p, q, was, now] of [[b, c, a, d], [c, a, b, d], [a, d, b, c], [d, b, a, c]]) {
            const x = far(q, p);
            if (x < 0) continue;
            before += cost(p, q, was, x);
            after += cost(p, q, now, x);
          }
          if (after < before - 1e-9) {
            tris[k] = [c, a, d];
            tris[m] = [d, b, c];
            done = false;
            break search;
          }
        }
      if (done) break;
    }
    return tris;
  }

  /** After a move: join coincident vertices, split at new crossings, tidy overlapping faces. */
  settle(vids) {
    if (this._standsClear(vids)) return;
    const touched = new Set(vids), planes = [];
    const note = (f) => { if (f && !planes.some((q) => samePlane(q.n, q.d, f.n, f.d))) planes.push({ n: f.n, d: f.d }); };
    for (const v of [...touched]) {
      if (!this.V.has(v)) { touched.delete(v); continue; }
      const w = this.vertexAt(this.pos(v), this.V.get(v));
      if (w) { this._weld(v, w.id); touched.delete(v); touched.add(w.id); }
    }
    const moved = new Set();
    for (const v of touched) if (this.V.has(v)) for (const e of this.V.get(v).e) moved.add(e);
    for (const e of [...moved]) if (this.E.has(e) && this.edgeLen(e) < TOL) this._collapse(e);
    for (const e of [...moved]) if (!this.E.has(e)) moved.delete(e);

    // Split moved edges against everything else.
    this.followE.push(moved);
    for (const v of touched) {
      if (!this.V.has(v)) continue;
      for (const e of this.edgesThrough(this.pos(v))) this.splitEdge(e, v);
    }
    for (const id of [...moved]) {
      const e = this.E.get(id);
      if (!e) continue;
      const cuts = this._cutsOn(id);
      for (const v of cuts) {
        for (const k of [...moved]) {
          const g = this.E.get(k);
          if (!g || g.a === v || g.b === v) continue;
          if (this._onEdge(v, k)) this.splitEdge(k, v);
        }
      }
    }
    this.followE.pop();

    const zone = new Box();
    for (const id of moved) {
      const e = this.E.get(id);
      if (!e) continue;
      zone.add(e.va.p).add(e.vb.p);
      for (const f of e.f) note(this.F.get(f));
      const a = this.pos(e.a), b = this.pos(e.b);
      for (const f of this.F.values())
        if (Math.abs(dot(f.n, a) - f.d) < TOL && Math.abs(dot(f.n, b) - f.d) < TOL) note(f);
    }
    if (!zone.empty) for (const pl of planes) this.rebuildPlane(pl, (r, old) => old && Mesh.keep(old), { zone });
    for (const id of [...this.F.keys()]) {
      const f = this.F.get(id);
      if (len(loopNormal(this.points(f.loops[0]))) < 1e-12) this._dropFace(id);
    }
  }

  /** True when the moved vertices form separate pieces that are nowhere near the rest. */
  _standsClear(vids) {
    const mine = new Box(), rest = new Box();
    for (const v of this.V.values()) {
      if (!vids.has(v.id)) { rest.add(v.p); continue; }
      mine.add(v.p);
      for (const e of v.e) if (!vids.has(this.other(e, v.id))) return false;
    }
    if (!rest.empty && mine.overlaps(rest)) return false;
    // A squashed shape can fold onto itself.
    for (const v of vids) for (const e of this.V.get(v).e) if (this.edgeLen(e) < 10 * TOL) return false;
    return Math.min(...mine.size) > TOL || rest.empty;
  }

  _onEdge(v, id) {
    const e = this.E.get(id), A = this.pos(e.a), d = sub(this.pos(e.b), A), p = this.pos(v);
    const t = dot(sub(p, A), d) / dot(d, d);
    return t > 0 && t < 1 && dist(mad(A, d, t), p) < TOL;
  }

  /** Split everything that edge `id` crosses; returns the vertices where the edge must split too. */
  _cutsOn(id) {
    const e = this.E.get(id), A = this.pos(e.a), B = this.pos(e.b), out = [], hits = [];
    const lo = [0, 1, 2].map((i) => Math.min(A[i], B[i]) - TOL), hi = [0, 1, 2].map((i) => Math.max(A[i], B[i]) + TOL);
    const clear = (p, q) => [0, 1, 2].some((i) => Math.max(p[i], q[i]) < lo[i] || Math.min(p[i], q[i]) > hi[i]);
    for (const v of this.V.values()) if (v.id !== e.a && v.id !== e.b && !clear(v.p, v.p) && this._onEdge(v.id, id)) out.push(v.id);
    for (const g of this.E.values()) {
      if (g === e || g.a === e.a || g.a === e.b || g.b === e.a || g.b === e.b) continue;
      const C = this.pos(g.a), D = this.pos(g.b);
      if (clear(C, D)) continue;
      const x = crossing(A, B, C, D);
      if (x) hits.push([g.id, x.p]);
    }
    for (const [g, p] of hits) {
      const v = this.addVertex(p);
      if (this.E.has(g)) this.splitEdge(g, v);
      out.push(v);
    }
    return out;
  }

  /** Merge vertex v into w. */
  _weld(v, w) {
    const faces = new Map();
    for (const e of this.V.get(v).e) for (const f of this.E.get(e).f) faces.set(f, this.F.get(f));
    for (const e of this.V.get(w).e) for (const f of this.E.get(e).f) faces.set(f, this.F.get(f));
    for (const f of faces.keys()) this._dropFace(f);
    for (const k of [...this.V.get(v).e]) {
      const e = this.E.get(k), o = e.a === v ? e.b : e.a;
      this._takeEdge(e);
      if (o === w) continue;
      const n = this._newEdge(o, w, e);
      for (const s of this.followE) if (s.delete(k)) s.add(n);
    }
    this._dropLooseVertex(v);
    for (const f of faces.values()) this._refile(f, (l) => l.map((x) => (x === v ? w : x)));
  }

  /** Remove an edge that shrank to nothing. */
  _collapse(id) {
    const e = this.E.get(id);
    if (e) this._weld(e.a, e.b);
  }

  /** Put a dropped face back after its loops changed, cleaning repeats and spikes. */
  _refile(f, change) {
    const loops = [];
    for (const l of f.loops) {
      let m = change(l), again = true;
      while (again && m.length > 2) {
        again = false;
        for (let i = 0; i < m.length; i++) {
          const n = m.length, a = m[i], b = m[(i + 1) % n], c = m[(i + 2) % n];
          if (a === b) { m = m.filter((_, k) => k !== i); again = true; break; }
          if (a === c) { m = m.filter((_, k) => k !== i && k !== (i + 1) % n); again = true; break; }
        }
      }
      if (m.length > 2) loops.push(m);
      else if (l === f.loops[0]) return 0;
    }
    return this._newFace(loops, f, f.id);
  }

  // Copying -----------------------------------------------------------------

  /** Copy some edges and faces out as plain data that can be inserted elsewhere. */
  extract(edgeIds, faceIds) {
    const frag = { v: [], e: [], f: [], c: {} }, at = new Map();
    const ix = (v) => {
      if (!at.has(v)) { at.set(v, frag.v.length); frag.v.push(this.pos(v)); }
      return at.get(v);
    };
    const edges = new Set(edgeIds);
    for (const f of faceIds) for (const e of this.faceEdges(f)) edges.add(e);
    for (const id of edges) {
      const e = this.E.get(id);
      if (!e) continue;
      frag.e.push({ a: ix(e.a), b: ix(e.b), soft: e.soft, hide: e.hide, curve: e.curve });
      if (e.curve && this.C.has(e.curve)) frag.c[e.curve] = this.C.get(e.curve);
    }
    for (const id of faceIds) {
      const f = this.F.get(id);
      if (f) frag.f.push({ loops: f.loops.map((l) => l.map(ix)), mat: f.mat, back: f.back, hide: f.hide, uv: f.uv, uvb: f.uvb });
    }
    return frag;
  }

  bounds() {
    const b = new Box();
    for (const v of this.V.values()) b.add(v.p);
    return b;
  }

  /**
   * Insert copied geometry, transformed by matrix m. Where it touches what is already
   * here it sticks: edges split, coplanar faces merge into one arrangement.
   * Returns the ids of the inserted edges and faces.
   */
  insert(frag, m = null) {
    const P = m ? frag.v.map((p) => M.pt(m, p)) : frag.v;
    const mirror = m && M.det(m) < 0, inv = m && M.inv(m);
    const look = (f) => (inv && (f.uv || f.uvb) ? { ...f, uv: mapMoved(f.uv, inv), uvb: mapMoved(f.uvb, inv) } : f);
    const curves = new Map();
    for (const [k, c] of Object.entries(frag.c || {})) {
      let d = c;
      if (m && c.center) {
        const o = M.pt(m, c.center), [u, v] = basis(c.normal);
        const pu = M.dir(m, mul(u, c.radius)), pv = M.dir(m, mul(v, c.radius)), ru = len(pu), rv = len(pv);
        d = Math.abs(ru - rv) > 1e-6 * Math.max(1, ru) || Math.abs(dot(pu, pv)) > 1e-6 * ru * rv
          ? { kind: 'curve' }
          : { ...c, center: o, radius: ru, normal: norm(cross(pu, pv)) };
      }
      curves.set(+k, this.newCurve(d));
    }
    const at = (e) => ({ soft: e.soft, hide: e.hide, curve: e.curve ? curves.get(e.curve) || 0 : 0 });
    const turn = (l) => (mirror ? [...l].reverse() : l);
    const box = new Box();
    for (const p of P) box.add(p);

    if (this.empty || !this.bounds().overlaps(box)) {
      const id = P.map((p) => this.addVertex(p));
      const edges = new Set(), faces = new Set();
      for (const e of frag.e) if (id[e.a] !== id[e.b]) edges.add(this._newEdge(id[e.a], id[e.b], at(e)));
      for (const f of frag.f) {
        const k = this._newFace(f.loops.map((l) => turn(l.map((i) => id[i]))), look(f));
        if (k) faces.add(k);
      }
      return { edges, faces };
    }

    const edges = new Set(), jobs = [];
    this.followE.push(edges);
    this.focusOn(box);
    for (const e of frag.e) for (const k of this.insertSegment(P[e.a], P[e.b], at(e))) edges.add(k);
    this.focus = null;
    for (const f of frag.f) {
      const loops = f.loops.map((l) => turn(l.map((i) => P[i]))), raw = loopNormal(loops[0]);
      if (len(raw) < 1e-14) continue;
      const n = norm(raw), d = dot(n, loops[0][0]);
      let job = jobs.find((j) => samePlane(j.n, j.d, n, d));
      if (!job) jobs.push((job = { n, d, polys: [] }));
      job.polys.push({ poly: new Poly(loops, n), f: look(f), n });
    }
    const faces = new Set();
    for (const j of jobs) {
      for (const made of this.rebuildPlane(j, (r, old) => {
        const hit = j.polys.find((q) => q.poly.has(r.point));
        if (old) { r.hit = !!hit; return Mesh.keep(old); }
        if (!hit) return null;
        r.hit = true;
        return { mat: hit.f.mat, back: hit.f.back, hide: hit.f.hide, uv: hit.f.uv, uvb: hit.f.uvb, normal: hit.n };
      }, { zone: box })) if (made.region.hit) faces.add(made.id);
    }
    this._splitFacesUnder(edges, box, jobs);
    this.followE.pop();
    return { edges, faces };
  }

  /** Split faces that lie under these edges (planes in `skip` are already done). */
  _splitFacesUnder(edges, box, skip = []) {
    const planes = [];
    for (const f of this.F.values()) {
      if (skip.some((j) => samePlane(j.n, j.d, f.n, f.d)) || planes.some((j) => samePlane(j.n, j.d, f.n, f.d))) continue;
      const b = new Box();
      for (const v of f.loops[0]) b.add(this.pos(v));
      if (!b.overlaps(box)) continue;
      for (const id of edges) {
        const e = this.E.get(id);
        if (!e || e.f.has(f.id)) continue;
        if (Math.abs(dot(f.n, this.pos(e.a)) - f.d) < TOL && Math.abs(dot(f.n, this.pos(e.b)) - f.d) < TOL) {
          planes.push({ n: f.n, d: f.d });
          break;
        }
      }
    }
    for (const pl of planes) this.rebuildPlane(pl, (r, old) => old && Mesh.keep(old), { zone: box });
  }

  // Queries -----------------------------------------------------------------

  /** Everything joined to the starting edges and faces. */
  connected(edgeIds, faceIds) {
    const edges = new Set(), faces = new Set(), stack = [];
    const push = (e) => { if (!edges.has(e)) { edges.add(e); stack.push(e); } };
    for (const e of edgeIds) push(e);
    for (const f of faceIds) for (const e of this.faceEdges(f)) push(e);
    while (stack.length) {
      const e = this.E.get(stack.pop());
      for (const f of e.f) if (!faces.has(f)) { faces.add(f); for (const k of this.faceEdges(f)) push(k); }
      for (const v of [e.a, e.b]) for (const k of this.V.get(v).e) push(k);
    }
    return { edges, faces };
  }

  /** Signed volume, and whether the faces close up without gaps. */
  solid() {
    if (!this.F.size) return { closed: false, volume: 0 };
    let closed = true;
    for (const e of this.E.values()) if (e.f.size !== 2) { closed = false; break; }
    let vol = 0;
    for (const f of this.F.values()) {
      let a = 0;
      for (const l of f.loops) a += dot(loopNormal(this.points(l)), f.n) / 2;
      vol += (a * f.d) / 3;
    }
    return { closed, volume: vol };
  }

  /** Give connected faces the same orientation as `seed`; closed shapes end up facing outwards. */
  orient(seeds, outward = true) {
    const done = new Set();
    for (const seed of seeds) {
      if (done.has(seed) || !this.F.has(seed)) continue;
      const group = [seed], stack = [seed];
      done.add(seed);
      let closed = true;
      while (stack.length) {
        const id = stack.pop();
        for (const l of this.F.get(id).loops)
          for (let i = 0; i < l.length; i++) {
            const a = l[i], b = l[(i + 1) % l.length], fs = this.E.get(this.edgeBetween(a, b)).f;
            if (fs.size !== 2) { closed = false; continue; }
            for (const g of fs) {
              if (g === id || done.has(g)) continue;
              if (this._runs(g, a, b)) this.reverseFace(g);
              done.add(g);
              group.push(g);
              stack.push(g);
            }
          }
      }
      if (!closed || !outward) continue;
      let vol = 0;
      for (const id of group) {
        const f = this.F.get(id);
        let a = 0;
        for (const l of f.loops) a += dot(loopNormal(this.points(l)), f.n);
        vol += a * f.d;
      }
      if (vol < 0) for (const id of group) this.reverseFace(id);
    }
  }

  // Snapshots ---------------------------------------------------------------

  snapshot() {
    return {
      next: this.next,
      v: [...this.V.values()].map((v) => [v.id, v.p]),
      e: [...this.E.values()].map((e) => [e.id, e.a, e.b, (e.soft ? 1 : 0) | (e.hide ? 2 : 0), e.curve]),
      f: [...this.F.values()].map((f) => [f.id, f.loops, f.mat, f.back, f.hide, f.n, f.d, f.uv, f.uvb]),
      c: [...this.C.values()],
    };
  }

  restore(s) {
    this.log = this.focus = null;
    this.next = s.next;
    this.V = new Map();
    this.E = new Map();
    this.F = new Map();
    this.C = new Map(s.c.map((c) => [c.id, c]));
    this.pair = new Map();
    this.cells = new Map();
    for (const [id, p] of s.v) {
      const v = { id, p, e: new Set() };
      this.V.set(id, v);
      this._file(v);
    }
    for (const [id, a, b, fl, curve] of s.e) {
      this.E.set(id, { id, a, b, va: this.V.get(a), vb: this.V.get(b), f: new Set(), soft: !!(fl & 1), hide: !!(fl & 2), curve });
      this.pair.set(pairKey(a, b), id);
      this.V.get(a).e.add(id);
      this.V.get(b).e.add(id);
    }
    for (const [id, loops, mat, back, hide, n, d, uv, uvb] of s.f) {
      this.F.set(id, { id, loops, n, d, mat, back, hide, uv: uv || null, uvb: uvb || null });
      for (const l of loops)
        for (let i = 0; i < l.length; i++) this.E.get(this.edgeBetween(l[i], l[(i + 1) % l.length])).f.add(id);
    }
    return this;
  }

  /** Internal consistency check, used by the tests. Returns a list of problems. */
  check() {
    const bad = [];
    for (const e of this.E.values()) {
      if (!this.V.has(e.a) || !this.V.has(e.b)) bad.push(`edge ${e.id} has a missing end`);
      if (e.a === e.b) bad.push(`edge ${e.id} is a point`);
      if (this.edgeBetween(e.a, e.b) !== e.id) bad.push(`edge ${e.id} is not indexed`);
      for (const f of e.f) if (!this.F.has(f)) bad.push(`edge ${e.id} lists missing face ${f}`);
      if (this.edgeLen(e.id) < TOL) bad.push(`edge ${e.id} has no length`);
    }
    if (this.pair.size !== this.E.size) bad.push('edge index size differs');
    for (const v of this.V.values()) {
      for (const e of v.e) if (!this.E.has(e)) bad.push(`vertex ${v.id} lists missing edge ${e}`);
      if (this.vertexAt(v.p) !== v) bad.push(`vertex ${v.id} is not filed or is doubled`);
    }
    for (const f of this.F.values()) {
      const [first] = f.loops;
      if (!first || first.length < 3) bad.push(`face ${f.id} has a short loop`);
      for (const l of f.loops) {
        if (new Set(l).size !== l.length) bad.push(`face ${f.id} repeats a vertex`);
        for (let i = 0; i < l.length; i++) {
          const k = this.edgeBetween(l[i], l[(i + 1) % l.length]);
          if (k === undefined) bad.push(`face ${f.id} is missing an edge`);
          else if (!this.E.get(k).f.has(f.id)) bad.push(`face ${f.id} is not listed on edge ${k}`);
          if (Math.abs(dot(f.n, this.pos(l[i])) - f.d) > 3 * TOL) bad.push(`face ${f.id} is not flat`);
        }
      }
      if (Math.abs(len(f.n) - 1) > 1e-6) bad.push(`face ${f.id} has a bad normal`);
    }
    for (const e of this.E.values()) for (const f of e.f) if (this.F.has(f) && !this.faceEdges(f).includes(e.id)) bad.push(`edge ${e.id} wrongly lists face ${f}`);
    return bad;
  }
}
