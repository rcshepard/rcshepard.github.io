// The snapping engine. Given the pointer it works out the most useful point in space:
// corners, midpoints, edges, faces, directions along the axes, alignment with points
// that were touched a moment ago, or a sensible drawing plane when there is nothing.
import { add, sub, mul, mad, dot, cross, len, dist, norm, onLine, lineLine, rayPlane, basis, M, TOL } from './vec.js';

export const INK = { x: '#d2382f', y: '#2c9a4b', z: '#2b62d9', end: '#1f9d55', mid: '#0aa2c0', edge: '#d2382f', face: '#2b62d9', other: '#c026a8', plain: '' };
const axisInk = (i) => [INK.x, INK.y, INK.z][i]; // read late: the theme can change them
export const AXIS_NAME = ['red', 'green', 'blue'];
const WORD = { end: 'Endpoint', mid: 'Midpoint', center: 'Center', guide: 'Guide point', origin: 'Origin' };
const LEVEL = { end: 'endpoint', mid: 'midpoint', center: 'center', guide: 'guide point', origin: 'origin' };

export class Infer {
  constructor(app) {
    this.app = app;
    this.lock = null; // { d, axis, label, ink, held }
    this.forget();
  }

  /** Clear remembered points. Called whenever a drawing step finishes. */
  forget() {
    this.memory = [];
    this.refEdge = null;
    this.last = null;
    this.pending = null;
  }

  /** Step used to round lengths so that drawn sizes come out tidy at the current zoom. */
  step(p) {
    if (!this.app.settings.round) return 0;
    const want = this.app.cam.pixel(p) * 5, unit = this.app.settings.unit;
    if (unit === 'ft' || unit === 'in') {
      for (const s of [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 3, 6, 12, 60, 120, 600, 1200]) if (s * 0.0254 >= want) return s * 0.0254;
      return 0;
    }
    const e = 10 ** Math.floor(Math.log10(want));
    for (const k of [1, 2, 5, 10]) if (e * k >= want * 0.999) return e * k;
    return 0;
  }

  round(v, p) { const s = this.step(p); return s ? Math.round(v / s) * s : v; }

  /**
   * opts: from   point that lines start at
   *       plane  { n, k } results must lie on this plane
   *       skip   { verts, faces, kids } geometry to ignore (because it is moving)
   *       free   do not round lengths
   */
  at(x, y, opts = {}) {
    const res = this._solve(x, y, opts);
    if (opts.from && dist(res.p, opts.from) > TOL) {
      const d = norm(sub(res.p, opts.from)), ax = this.app.doc.axes;
      res.dir = res.dir || d;
      for (let i = 0; i < 3; i++) if (Math.abs(dot(d, ax[i])) > 1 - 1e-9) { res.axis = i; res.ink = axisInk(i); }
    }
    this._remember(res);
    this.last = res;
    return res;
  }

  _remember(res) {
    const now = performance.now(), q = res.point;
    if (q) {
      if (!this.pending || dist(this.pending.p, q.p) > TOL) this.pending = { p: q.p, kind: q.kind, t: now };
      else if (now - this.pending.t > 160 && !this.memory.some((r) => dist(r.p, q.p) < TOL)) {
        this.memory.unshift({ p: q.p, kind: q.kind });
        if (this.memory.length > 3) this.memory.pop();
      }
    } else this.pending = null;
    if (res.kind === 'edge' && res.edge) {
      if (this._hover !== res.edge.id) { this._hover = res.edge.id; this._since = now; }
      else if (now - this._since > 160) this.refEdge = { d: res.edge.dir, n: res.hit?.n };
    } else this._hover = 0;
  }

  _solve(x, y, opts) {
    const { app } = this, { cam, pick, doc } = app, { from, plane, skip } = opts;
    const ray = cam.ray(x, y), hit = pick.face(ray, { skip });
    const point = this._point(x, y, skip), edge = pick.edge(x, y, 9, skip);
    const guide = pick.guide(x, y, 8);
    const base = { x, y, hit, edge, lines: [], marks: [] };

    if (this.lock && from && !plane) return this._locked(base, ray, point, edge, hit, from, x, y);

    if (point) {
      const res = { ...base, point, kind: point.kind, p: point.p, label: WORD[point.kind], ink: point.kind === 'mid' ? INK.mid : INK.end };
      return plane ? this._toPlane(res, plane) : res;
    }

    const dirs = from ? this._dirs(from, hit, plane) : [];
    let best = null;
    for (const c of dirs) {
      const f = pick.lineAt(from, c.d, x, y);
      if (f && f.px < 9 && (!best || f.px < best.px - 0.5)) best = { ...c, ...f };
    }
    if (best && Math.abs(best.t) > cam.pixel(from) * 4) return this._along(base, best, from, edge, hit, guide, x, y);

    if (edge && (!plane || this._isOn(edge.a, plane) && this._isOn(edge.b, plane))) {
      const res = { ...base, kind: 'edge', p: edge.p, label: 'On edge', ink: INK.edge };
      if (from) {
        const foot = onLine(from, edge.a, edge.dir), t = dot(sub(foot, edge.a), edge.dir), s = cam.project(foot);
        if (t > 0 && t < dist(edge.a, edge.b) && dist(foot, from) > TOL && Math.hypot(s[0] - x, s[1] - y) < 9)
          return { ...res, p: foot, label: 'Perpendicular to edge', ink: INK.other, square: true };
      }
      if (guide && guide.d) {
        const c = lineLine(edge.a, edge.dir, guide.o, guide.d);
        if (c && dist(c.p, c.q) < 1e-4 && dist(c.p, edge.p) < cam.pixel(edge.p) * 12) return { ...res, p: c.p, kind: 'cross', label: 'Edge meets guide', ink: INK.end };
      }
      const near = this._aligned(base, { o: edge.a, d: edge.dir }, x, y);
      return near ? { ...res, ...near, edge } : res;
    }

    if (guide && guide.d && (!plane || Math.abs(dot(plane.n, guide.d)) < 1e-6 && this._isOn(guide.o, plane)))
      return { ...base, kind: 'guide', guide, p: guide.p, label: 'On guide', ink: INK.edge };

    if (plane) return this._free(base, ray, plane, from, '', opts);
    if (hit) return this._free({ ...base }, ray, { n: hit.n, k: dot(hit.n, hit.p) }, from, 'On face', opts, hit.p);
    return this._free(base, ray, this.ground(ray, from), from, from ? '' : 'On ground', opts);
  }

  /** Best visible corner, midpoint, centre, guide point or the origin. */
  _point(x, y, skip) {
    const { app } = this, { cam, pick, doc } = app, list = pick.points(x, y, 11, skip);
    const o = M.pt(doc.toWorld, [0, 0, 0]), s = cam.project(o), px = Math.hypot(s[0] - x, s[1] - y);
    if (s[2] > 0 && px < 9 && (!list.length || px < list[0].px) && pick.clear(o, skip)) return { kind: 'origin', p: o, px };
    for (const g of doc.here.guides) {
      if (g.d) continue;
      const p = M.pt(doc.toWorld, g.p), q = cam.project(p), r = Math.hypot(q[0] - x, q[1] - y);
      if (q[2] > 0 && r < 9 && (!list.length || r < list[0].px)) return { kind: 'guide', p, px: r };
    }
    return list[0] || null;
  }

  _isOn(p, plane) { return Math.abs(dot(plane.n, p) - plane.k) < 4 * TOL; }

  _toPlane(res, plane) {
    const off = dot(plane.n, res.p) - plane.k;
    if (Math.abs(off) < 4 * TOL) return { ...res, p: mad(res.p, plane.n, -off) };
    const p = mad(res.p, plane.n, -off);
    return { ...res, p, raised: res.p, label: `Level with ${LEVEL[res.kind] || 'point'}`, lines: [{ a: res.p, b: p, dash: true }] };
  }

  /** Directions worth snapping to from a start point. */
  _dirs(from, hit, plane) {
    const ax = this.app.doc.axes, out = ax.map((d, i) => ({ d, axis: i, label: `On ${AXIS_NAME[i]} axis`, ink: axisInk(i) }));
    if (this.refEdge) {
      const { d } = this.refEdge, n = plane?.n || hit?.n || this.refEdge.n || ax[2];
      if (!ax.some((a) => Math.abs(dot(a, d)) > 0.9999)) {
        out.push({ d, axis: -1, label: 'Parallel to edge', ink: INK.other });
        const s = cross(n, d);
        if (len(s) > 0.1) out.push({ d: norm(s), axis: -1, label: 'Perpendicular to edge', ink: INK.other });
      }
    }
    return plane ? out.filter((c) => Math.abs(dot(c.d, plane.n)) < 1e-6) : out;
  }

  /** Refine a point on a snapped direction: where it meets things, or a tidy length. */
  _along(base, best, from, edge, hit, guide, x, y) {
    const { cam } = this.app, res = { ...base, kind: 'axis', p: best.p, dir: best.d, axis: best.axis, label: best.label, ink: best.ink, on: best };
    const low = best.label[0].toLowerCase() + best.label.slice(1), tries = [];
    const close = (p, r = 10) => { const s = cam.project(p); return Math.hypot(s[0] - x, s[1] - y) < r; };
    if (edge) {
      const c = lineLine(from, best.d, edge.a, edge.dir);
      if (c && dist(c.p, c.q) < 1e-4) tries.push({ p: c.p, kind: 'cross', label: `On edge, ${low}` });
    }
    if (guide && guide.d) {
      const c = lineLine(from, best.d, guide.o, guide.d);
      if (c && dist(c.p, c.q) < 1e-4) tries.push({ p: c.p, kind: 'cross', label: `On guide, ${low}` });
    }
    for (const r of this.memory) {
      const p = onLine(r.p, from, best.d);
      if (dist(p, from) > cam.pixel(from) * 6 && dist(p, r.p) > TOL) tries.push({ p, kind: 'level', label: `Level with ${LEVEL[r.kind]}`, lines: [{ a: r.p, b: p, dash: true }], marks: [r] });
    }
    if (hit) {
      const t = rayPlane(from, best.d, hit.n, dot(hit.n, hit.p));
      if (t !== null && Math.abs(t) > cam.pixel(from) * 6) tries.push({ p: mad(from, best.d, t), kind: 'cross', label: `On face, ${low}` });
    }
    for (const c of tries) if (close(c.p)) return { ...res, ...c };
    res.p = mad(from, best.d, this.round(best.t, best.p));
    return res;
  }

  /** On a line, snap level with a remembered point. */
  _aligned(base, line, x, y) {
    const { cam } = this.app;
    for (const r of this.memory) {
      const p = onLine(r.p, line.o, line.d), s = cam.project(p);
      if (dist(p, r.p) > TOL && Math.hypot(s[0] - x, s[1] - y) < 9)
        return { p, kind: 'level', label: `Level with ${LEVEL[r.kind]}`, ink: INK.end, lines: [{ a: r.p, b: p, dash: true }], marks: [r] };
    }
    return null;
  }

  /** Nothing specific to snap to: a point on a plane, lined up or rounded if possible. */
  _free(base, ray, plane, from, label, opts, exact = null) {
    const { cam, doc, pick } = this.app;
    let p = exact;
    if (!p) { const t = rayPlane(ray.o, ray.d, plane.n, plane.k); p = t === null ? ray.o : mad(ray.o, ray.d, t); }
    const res = { ...base, kind: label ? 'plane' : 'free', p, label, ink: label === 'On face' ? INK.face : INK.plain, plane };
    // Lines through remembered points, along the axes, within this plane.
    let best = null;
    for (const r of this.memory) {
      const off = dot(plane.n, r.p) - plane.k, o = mad(r.p, plane.n, -off);
      if (Math.abs(off) > TOL && !from) continue;
      doc.axes.forEach((d, i) => {
        if (Math.abs(dot(d, plane.n)) > 1e-6) return;
        const f = pick.lineAt(o, d, base.x, base.y);
        if (f && f.px < 8 && Math.abs(f.t) > cam.pixel(o) * 14 && (!best || f.px < best.px)) best = { ...f, r, o, i, d };
      });
    }
    if (best) {
      const len1 = this.round(best.t, best.p);
      return { ...res, p: mad(best.o, best.d, len1), kind: 'level', label: `In line with ${LEVEL[best.r.kind]}`, ink: axisInk(best.i), lines: [{ a: best.o, b: mad(best.o, best.d, len1), dash: true, ink: axisInk(best.i) }], marks: [best.r] };
    }
    if (opts.free) return res;
    if (from && this._isOn(from, plane)) {
      const v = sub(p, from), l = len(v);
      if (l > TOL && !opts.corner) res.p = mad(from, v, this.round(l, p) / l);
    } else if (!from) {
      // Start new shapes on tidy coordinates when drawing on a plane square to the axes.
      const m = doc.toWorld, inv = M.inv(m), q = M.pt(inv, p), n = M.dir(inv, plane.n), s = this.step(p);
      const k = n.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-6);
      if (s && k >= 0 && label !== 'On face') res.p = M.pt(m, q.map((c, i) => (i === k ? c : Math.round(c / s) * s)));
    }
    return res;
  }

  /** The plane to draw on when the pointer is over empty space. */
  ground(ray, from) {
    const { doc, cam } = this.app, m = doc.toWorld, ax = doc.axes, o = from || M.pt(m, [0, 0, 0]);
    const t = rayPlane(ray.o, ray.d, ax[2], dot(ax[2], o));
    // Seen from the side, the ground is a line: draw on an upright plane instead.
    if (Math.abs(dot(cam.fwd, ax[2])) > 0.1 && Math.abs(dot(ray.d, ax[2])) > 0.035 && t !== null && (cam.ortho || (t > 0 && t < 400 * cam.dist))) return { n: ax[2], k: dot(ax[2], o) };
    const n = Math.abs(dot(cam.fwd, ax[0])) > Math.abs(dot(cam.fwd, ax[1])) ? ax[0] : ax[1];
    return { n, k: dot(n, o) };
  }

  /** Keep to one direction and take only the distance from whatever is under the pointer. */
  _locked(base, ray, point, edge, hit, from, x, y) {
    const { d, axis, label, ink } = this.lock, { cam, pick } = this.app;
    const res = { ...base, kind: 'locked', dir: d, axis, ink, label, locked: true };
    const level = (p, word) => {
      const q = onLine(p, from, d);
      return { ...res, p: q, point, label: `Level with ${word}`, lines: dist(p, q) > TOL ? [{ a: p, b: q, dash: true }] : [], marks: [{ p, kind: word === 'edge' ? 'edge' : 'end' }] };
    };
    if (point && dist(point.p, from) > TOL) return level(point.p, LEVEL[point.kind]);
    if (edge) {
      const c = lineLine(from, d, edge.a, edge.dir);
      if (c && dist(c.p, from) > TOL) return { ...res, p: c.p, label: 'Level with edge', lines: dist(c.p, c.q) > TOL ? [{ a: c.q, b: c.p, dash: true }] : [] };
    }
    if (hit) {
      const t = rayPlane(from, d, hit.n, dot(hit.n, hit.p));
      if (t !== null && Math.abs(t) > TOL && Math.abs(dot(hit.n, d)) > 0.02 && Math.abs(t) < 50 * cam.dist) return { ...res, p: mad(from, d, t), label: 'Level with face' };
    }
    const f = pick.lineAt(from, d, x, y);
    return { ...res, p: f ? mad(from, d, this.round(f.t, f.p)) : from };
  }

  /** Arrow keys and Shift. */
  lockAxis(i) {
    if (this.lock && this.lock.axis === i && !this.lock.held) { this.lock = null; return; }
    this.lock = { d: this.app.doc.axes[i], axis: i, label: `Locked to ${AXIS_NAME[i]} axis`, ink: axisInk(i) };
  }
  lockEdge() {
    if (this.lock && this.lock.axis === -1) { this.lock = null; return; }
    if (this.refEdge) this.lock = { d: this.refEdge.d, axis: -1, label: 'Locked parallel to edge', ink: INK.other };
  }
  hold() {
    const r = this.last;
    if (this.lock || !r || !r.dir) return false;
    const ax = r.axis ?? -1;
    this.lock = { d: r.dir, axis: ax, held: true, label: ax >= 0 ? `Locked to ${AXIS_NAME[ax]} axis` : 'Direction locked', ink: ax >= 0 ? axisInk(ax) : INK.other };
    return true;
  }
  release() { if (this.lock && this.lock.held) { this.lock = null; return true; } return false; }

  /** Plane for a new flat shape that starts at a snapped point. */
  planeFor(res) {
    const { cam, doc } = this.app, ax = doc.axes;
    if (this.lock && this.lock.axis >= 0) { const n = ax[this.lock.axis]; return { n, k: dot(n, res.p), fixed: true }; }
    if (res.hit && Math.abs(dot(res.hit.n, sub(res.p, res.hit.p))) < 4 * TOL) return { n: res.hit.front ? res.hit.n : mul(res.hit.n, -1), k: dot(res.hit.n, res.p) * (res.hit.front ? 1 : -1), face: true };
    const g = this.ground(cam.ray(res.x, res.y), res.p);
    return dot(g.n, cam.toViewer(res.p)) < 0 ? { n: mul(g.n, -1), k: -g.k } : g;
  }

  /** In-plane directions for rectangles: the axes when possible, else level and upslope. */
  frameOf(n) {
    const ax = this.app.doc.axes;
    // Level direction first, so "3,2" always reads as width then height.
    for (let i = 0; i < 3; i++) if (Math.abs(dot(ax[i], n)) > 1 - 1e-7) return [[ax[1], ax[2]], [ax[0], ax[2]], [ax[0], ax[1]]][i];
    const inv = M.inv(this.app.doc.toWorld), [u, v] = basis(norm(M.dir(inv, n))), m = this.app.doc.toWorld;
    return [norm(M.dir(m, u)), norm(M.dir(m, v))];
  }
}
