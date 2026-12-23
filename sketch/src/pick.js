// Finding what is under the pointer: faces by ray casting, edges and points by their
// distance on screen.
import { M, Box, dot, sub, mad, norm, dist, lerp, TOL } from './vec.js';
import { cacheOf, KIND } from './cache.js';

function hitsBox(b, o, d, far) {
  let t0 = 0, t1 = far;
  for (let i = 0; i < 3; i++) {
    const pad = 1e-6;
    if (Math.abs(d[i]) < 1e-14) { if (o[i] < b.min[i] - pad || o[i] > b.max[i] + pad) return false; continue; }
    let a = (b.min[i] - pad - o[i]) / d[i], c = (b.max[i] + pad - o[i]) / d[i];
    if (a > c) [a, c] = [c, a];
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
  }
  return true;
}

/** One placement of a definition in the world, with everything placed inside it. */
class Place {
  constructor(def, m, path, kid, mat) {
    Object.assign(this, { def, m, path, kid, mat, kids: [], flat: null, box: null, within: false, active: false, _inv: null, ver: -1, rect: null, seen: -1 });
  }
  get inv() { return (this._inv ||= M.inv(this.m)); }
  get cache() { return cacheOf(this.def); }
}

export class Picker {
  static count = 0;
  constructor(app) {
    this.app = app;
    this.key = '';
    this.setting = '';
    this.root = null;
    this.stamps = new Map(); // def id -> what its contents, all the way down, looked like
  }

  /** Every visible placement. */
  get items() { this._update(); return this.root.flat; }
  get tree() { this._update(); return this.root; }
  /** The placement of the group being edited. */
  get active() { this._update(); return this.here; }
  /** Box around everything visible, in the world. */
  get box() { return this.tree.box; }

  /**
   * Models from maps can hold tens of thousands of placements, so parts that did not
   * change since last time are reused as they are.
   */
  _update() {
    const { doc } = this.app, key = doc.tick + '/' + doc.path.join();
    if (key === this.key) return;
    this.key = key;
    const setting = doc.path.join() + '|' + [...doc.tags.values()].filter((t) => t.hide).map((t) => t.id).join();
    if (setting !== this.setting) { this.setting = setting; this.root = null; }
    const now = new Map();
    /** A number that changes whenever anything inside a definition does. */
    const stamp = (d) => {
      let s = now.get(d.id);
      if (s !== undefined) return s;
      const was = this.stamps.get(d.id), inner = d.kids.map((k) => stamp(doc.defs.get(k.def)));
      const same = was && was.def === d && was.rev === d.rev && was.inner.length === inner.length && inner.every((v, i) => v === was.inner[i]);
      s = same ? was.stamp : ++Picker.count;
      if (!same) this.stamps.set(d.id, { def: d, rev: d.rev, inner, stamp: s });
      now.set(d.id, s);
      return s;
    };
    // `old` is only passed on while every matrix above it is still the very same array.
    const build = (def, m, path, kid, mat, old, km) => {
      const st = stamp(def);
      if (old && old.stamp === st && old.def === def && old.mat === mat) { old.kid = kid; return old; }
      const p = new Place(def, m, path, kid, mat);
      p.stamp = st;
      p.m0 = km;
      p.within = path.length >= doc.path.length && doc.path.every((id, i) => path[i] === id);
      p.active = p.within && path.length === doc.path.length;
      const box = new Box(), own = p.cache.box, had = old && old.def === def ? new Map(old.kids.map((k) => [k.kid.id, k])) : null;
      if (!own.empty) for (const c of own.corners()) box.add(M.pt(m, c));
      for (const k of def.kids) {
        const editing = path.length < doc.path.length && doc.path[path.length] === k.id && path.every((id, i) => doc.path[i] === id);
        if (!editing && (k.hide || doc.tagHidden(k.tag))) continue;
        const was = had?.get(k.id), still = was && was.m0 === k.m && old.m === m;
        const q = build(doc.defs.get(k.def), still ? was.m : M.mul(m, k.m), was ? was.path : [...path, k.id], k, k.mat || mat, still ? was : null, k.m);
        p.kids.push(q);
        if (!q.box.empty) box.add(q.box.min).add(q.box.max);
      }
      p.box = box;
      p.flat = [p];
      for (const q of p.kids) for (const x of q.flat) p.flat.push(x);
      return p;
    };
    this.root = build(doc.root, this.root && this.root.def === doc.root ? this.root.m : M.identity(), [], null, 0, this.root, null);
    this.here = this.root.flat.find((p) => p.active);
  }

  /** Where a placement's box falls on screen: [x0, y0, x1, y1]. Null when part of it is behind the viewer, false when all of it is. */
  _rect(p) {
    const { cam } = this.app;
    if (p.ver === cam.version) return p.rect;
    p.ver = cam.version;
    p.rect = null;
    if (p.box.empty) return null;
    let behind = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of p.box.corners()) {
      const s = cam.project(c);
      if (s[2] < 1e-3) { behind++; continue; }
      if (s[0] < x0) x0 = s[0];
      if (s[0] > x1) x1 = s[0];
      if (s[1] < y0) y0 = s[1];
      if (s[1] > y1) y1 = s[1];
    }
    return (p.rect = behind === 8 ? false : behind ? null : [x0, y0, x1, y1]);
  }

  /** Placements whose box comes within r pixels of a screen position. */
  near(x, y, r) {
    const out = [], visit = (p) => {
      if (p.box.empty) return;
      const q = this._rect(p);
      if (q === false || q && (x < q[0] - r || x > q[2] + r || y < q[1] - r || y > q[3] + r)) return;
      out.push(p);
      for (const k of p.kids) visit(k);
    };
    visit(this.tree);
    return out;
  }

  _skips(it, skip) {
    if (!skip) return false;
    if (skip.kids && skip.kids.size) {
      const n = this.app.doc.path.length;
      if (it.within && it.path.length > n && skip.kids.has(it.path[n])) return true;
    }
    return false;
  }

  /**
   * Nearest face along a ray. opts: { max, any, skip: { kids, faces }, where(item) }
   * Returns { item, id, p, n, front, t } in world space, or null.
   */
  face(ray, { max = Infinity, any = false, skip = null, where = null } = {}) {
    let best = null, bt = max;
    const { o, d } = ray;
    const test = (it) => {
      const c = it.cache;
      if (!c.triFace.length || (where && !where(it))) return false;
      const O = M.pt(it.inv, o), D = M.dir(it.inv, d);
      if (it.kids.length && !hitsBox(c.box, O, D, bt)) return false;
      const P = c.pos, F = c.triFace, off = it.active && skip && skip.faces;
      const [ox, oy, oz] = O, [dx, dy, dz] = D;
      for (let i = 0, k = 0; k < F.length; k++, i += 9) {
        const ax = P[i], ay = P[i + 1], az = P[i + 2];
        const ux = P[i + 3] - ax, uy = P[i + 4] - ay, uz = P[i + 5] - az;
        const vx = P[i + 6] - ax, vy = P[i + 7] - ay, vz = P[i + 8] - az;
        const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx;
        const det = ux * px + uy * py + uz * pz;
        if (det > -1e-18 && det < 1e-18) continue;
        const tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const t = (vx * qx + vy * qy + vz * qz) / det;
        if (t <= 1e-9 || t >= bt) continue;
        if (off && off.has(F[k])) continue;
        if (any) return true;
        bt = t;
        best = { item: it, id: F[k] };
      }
      return false;
    };
    const visit = (p) => {
      if (p.box.empty || !hitsBox(p.box, o, d, bt) || this._skips(p, skip)) return false;
      if (test(p)) return true;
      for (const k of p.kids) if (visit(k)) return true;
      return false;
    };
    if (visit(this.tree)) return true;
    if (!best) return null;
    // Land exactly on the face's plane.
    const { item, id } = best, f = item.def.mesh.F.get(id);
    const O = M.pt(item.inv, o), D = M.dir(item.inv, d), den = dot(f.n, D);
    const t = Math.abs(den) > 1e-12 ? (f.d - dot(f.n, O)) / den : bt;
    const n = M.nrm(item.inv, f.n);
    return { item, id, p: mad(o, d, t), n, front: dot(n, d) < 0, t };
  }

  /** Can the viewer see this point, or is a face in front of it? */
  clear(p, skip = null) {
    if (this.app.view.seeThrough) return true;
    const { cam } = this.app;
    let ray, d;
    if (cam.ortho) { ray = { o: mad(p, cam.fwd, -1e4), d: cam.fwd }; d = 1e4; }
    else { d = dist(p, cam.eye); ray = { o: cam.eye, d: norm(sub(p, cam.eye)) }; }
    return !this.face(ray, { max: d - 2.5 * cam.pixel(p), any: true, skip });
  }

  /** Screen positions of a placement's vertices, worked out once per camera position. */
  _screen(it) {
    const { cam } = this.app;
    if (it.seen === cam.version && it.shot === it.cache) return it;
    it.seen = cam.version;
    it.shot = it.cache;
    const { m } = it, vp = it.cache.vp, n = vp.length / 3, T = sub([m[12], m[13], m[14]], cam.eye);
    const row = (a) => [
      m[0] * a[0] + m[1] * a[1] + m[2] * a[2], m[4] * a[0] + m[5] * a[1] + m[6] * a[2],
      m[8] * a[0] + m[9] * a[1] + m[10] * a[2], dot(T, a),
    ];
    const R = row(cam.right), U = row(cam.up), F = row(cam.fwd), cx = cam.w / 2, cy = cam.h / 2;
    if (!it.sx || it.sx.length !== n) { it.sx = new Float64Array(n); it.sy = new Float64Array(n); it.sz = new Float64Array(n); }
    for (let i = 0; i < n; i++) {
      const x = vp[i * 3], y = vp[i * 3 + 1], z = vp[i * 3 + 2];
      const w = cam.ortho ? 1 : F[0] * x + F[1] * y + F[2] * z + F[3], s = cam.ortho ? cam.scale : cam.k / w;
      it.sx[i] = cx + (R[0] * x + R[1] * y + R[2] * z + R[3]) * s;
      it.sy[i] = cy - (U[0] * x + U[1] * y + U[2] * z + U[3]) * s;
      it.sz[i] = w;
    }
    return it;
  }

  /**
   * Corners, midpoints and centres near the pointer, best first, hidden ones left out.
   * [{ kind: 'end' | 'mid' | 'center', p, px, item, id }]
   */
  points(x, y, r, skip = null, where = null) {
    const out = [], near = this.app.cam.ortho ? -Infinity : 1e-4;
    for (const it of this.near(x, y, r)) {
      if (!it.cache.vid.length || this._skips(it, skip) || (where && !where(it))) continue;
      this._screen(it);
      const { sx, sy, sz } = it, c = it.cache, off = it.active && skip && skip.verts;
      for (let i = 0; i < sx.length; i++) {
        const dx = sx[i] - x, dy = sy[i] - y;
        if (dx > r || dx < -r || dy > r || dy < -r || sz[i] < near) continue;
        const px = Math.hypot(dx, dy);
        if (px < r && !(off && off.has(c.vid[i]))) out.push({ kind: 'end', p: M.pt(it.m, [c.vp[i * 3], c.vp[i * 3 + 1], c.vp[i * 3 + 2]]), px, item: it, id: c.vid[i] });
      }
      const mesh = it.def.mesh;
      for (let k = 0; k < c.eid.length; k++) {
        if (c.ek[k] === KIND.soft) continue;
        const a = c.ea[k * 2], b = c.ea[k * 2 + 1];
        if (sz[a] < near || sz[b] < near) continue;
        // Quick reject before working out the true midpoint.
        if (x < Math.min(sx[a], sx[b]) - r || x > Math.max(sx[a], sx[b]) + r || y < Math.min(sy[a], sy[b]) - r || y > Math.max(sy[a], sy[b]) + r) continue;
        const e = mesh.E.get(c.eid[k]);
        if (!e || e.curve || (off && (off.has(e.a) || off.has(e.b)))) continue;
        if (Math.hypot(sx[a] - sx[b], sy[a] - sy[b]) < 4 * r) continue;
        const p = M.pt(it.m, lerp(mesh.pos(e.a), mesh.pos(e.b), 0.5)), s = this.app.cam.project(p), px = Math.hypot(s[0] - x, s[1] - y);
        if (px < r) out.push({ kind: 'mid', p, px: px + 1.5, item: it, id: e.id });
      }
      if (!(off && off.size)) for (const q of c.centers) {
        const p = M.pt(it.m, q.p), s = this.app.cam.project(p), px = Math.hypot(s[0] - x, s[1] - y);
        if (s[2] > near && px < r) out.push({ kind: 'center', p, px: px + 1, item: it, id: q.curve });
      }
    }
    out.sort((a, b) => a.px - b.px);
    const seen = [];
    for (const q of out) {
      if (seen.length >= 3) break;
      if (seen.some((o) => dist(o.p, q.p) < TOL)) continue;
      if (this.clear(q.p, skip)) seen.push(q);
    }
    return seen;
  }

  /** The visible edge nearest the pointer: { item, id, p, a, b, dir, px, t } */
  edge(x, y, r, skip = null, where = null, soft = false) {
    const out = [], near = this.app.cam.ortho ? -Infinity : 1e-4, { cam } = this.app;
    for (const it of this.near(x, y, r)) {
      const c = it.cache;
      if (!c.eid.length || this._skips(it, skip) || (where && !where(it))) continue;
      this._screen(it);
      const { sx, sy, sz } = it, off = it.active && skip && skip.verts;
      for (let k = 0; k < c.eid.length; k++) {
        if (!soft && c.ek[k] === KIND.soft) continue;
        const a = c.ea[k * 2], b = c.ea[k * 2 + 1];
        let ax = sx[a], ay = sy[a], bx = sx[b], by = sy[b], za = sz[a], zb = sz[b];
        let t0 = 0, t1 = 1;
        if (za < near && zb < near) continue;
        if (za < near || zb < near) {
          // Part of the edge is behind the viewer: use the visible part.
          const e = it.def.mesh.E.get(c.eid[k]);
          if (!e) continue;
          const P = M.pt(it.m, it.def.mesh.pos(e.a)), Q = M.pt(it.m, it.def.mesh.pos(e.b)), zn = 1e-3 * cam.dist, cut = (zn - za) / (zb - za);
          if (za < zn) t0 = cut; else t1 = cut;
          const p = cam.project(lerp(P, Q, t0)), q = cam.project(lerp(P, Q, t1));
          [ax, ay, za] = p;
          [bx, by, zb] = q;
        }
        if (x < Math.min(ax, bx) - r || x > Math.max(ax, bx) + r || y < Math.min(ay, by) - r || y > Math.max(ay, by) + r) continue;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const s = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        const px = Math.hypot(ax + dx * s - x, ay + dy * s - y);
        if (px >= r) continue;
        if (off) { const e = it.def.mesh.E.get(c.eid[k]); if (!e || off.has(e.a) || off.has(e.b)) continue; }
        const tw = cam.ortho ? s : s / zb / ((1 - s) / za + s / zb);
        out.push({ item: it, id: c.eid[k], px, t: t0 + (t1 - t0) * tw });
      }
    }
    out.sort((a, b) => a.px - b.px);
    for (const q of out.slice(0, 12)) {
      const mesh = q.item.def.mesh, e = mesh.E.get(q.id);
      if (!e) continue;
      q.a = M.pt(q.item.m, mesh.pos(e.a));
      q.b = M.pt(q.item.m, mesh.pos(e.b));
      q.p = lerp(q.a, q.b, q.t);
      q.dir = norm(sub(q.b, q.a));
      if (this.clear(q.p, skip)) return q;
    }
    return null;
  }

  /** The guide line or guide point of the edited group nearest the pointer. */
  guide(x, y, r) {
    const { cam, doc } = this.app, m = doc.toWorld;
    let best = null;
    for (const g of doc.here.guides) {
      const p = M.pt(m, g.p);
      let px, at = p, d = null;
      if (g.d) {
        d = norm(M.dir(m, g.d));
        const f = this.lineAt(p, d, x, y);
        if (!f) continue;
        px = f.px;
        at = f.p;
      } else { const s = cam.project(p); if (s[2] <= 0) continue; px = Math.hypot(s[0] - x, s[1] - y); }
      if (px < r && (!best || px < best.px)) best = { id: g.id, p: at, o: p, d, px };
    }
    return best;
  }

  /** Closest point of an endless line to the pointer, measured on screen. */
  lineAt(o, d, x, y) {
    const { cam } = this.app, span = cam.pixel(o) * 80;
    const s = cam.segment(mad(o, d, -span), mad(o, d, span));
    if (!s) return null;
    const dx = s[2] - s[0], dy = s[3] - s[1], l = Math.hypot(dx, dy);
    if (l < 8) return null; // pointing almost straight at the viewer
    const u = ((x - s[0]) * dx + (y - s[1]) * dy) / l, fx = s[0] + (dx / l) * u, fy = s[1] + (dy / l) * u;
    const ray = cam.ray(fx, fy), w = sub(o, ray.o), b = dot(d, ray.d), den = 1 - b * b;
    if (den < 1e-9) return null;
    const t = (b * dot(ray.d, w) - dot(d, w)) / den, p = mad(o, d, t);
    if (!cam.ortho && dot(sub(p, cam.eye), cam.fwd) <= 0) return null;
    return { p, t, px: Math.hypot(fx - x, fy - y) };
  }
}
