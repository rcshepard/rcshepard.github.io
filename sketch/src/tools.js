// The tools. Each one gets pointer events with { x, y, shift, ctrl, alt, count, drag }
// and works both ways: click-move-click, or press-drag-release.
import { TOL, M, add, sub, mul, mad, neg, dot, cross, len, dist, norm, lerp, rayPlane } from './vec.js';
import { Poly } from './mesh.js';
import { pushPull, pushLimit, offsetFace, offsetEdges, followPath, chainOf, loopSegs, ringPoints, arcPoints } from './ops.js';
import { newId } from './doc.js';
import { formatLength, formatAngle, parseLength, parseLengths, parseAngle } from './units.js';
import { INK } from './infer.js';

const sgn = (v) => (v < 0 ? -1 : 1);

export class Tool {
  constructor(app) { this.app = app; this.snap = null; this.again = null; }
  get doc() { return this.app.doc; }
  get cam() { return this.app.cam; }
  enter() { this.reset(); }
  leave() { this.reset(); }
  reset() {}
  move() {}
  down() {}
  up() {}
  key() { return false; }
  value() { return false; }
  /** Step back; returns true when there was something to cancel. */
  cancel() { return false; }
  hint() { return ''; }
  draw(o) { this.drawSnap(o); }

  find(e, opts = {}) { return (this.snap = this.app.infer.at(e.x, e.y, opts)); }
  show(label, text) { this.app.tape.show(label, text); }
  len(v) { return formatLength(v, this.app.settings.unit); }

  drawSnap(o) {
    const s = this.snap;
    if (!s) return this.app.tip(null);
    for (const l of s.lines) o.line(l.a, l.b, { ink: l.ink || s.ink || INK.end, width: 1.5, dash: true });
    for (const m of s.marks) o.mark(m.p, m.kind, INK.end);
    if (s.raised) o.mark(s.raised, s.kind, s.ink);
    const kind = s.kind === 'plane' ? (s.label === 'On face' ? 'face' : 'plane') : s.kind;
    o.mark(s.p, s.raised ? 'plane' : kind, s.ink || o.theme.ink);
    this.app.tip(this.note || s.label, s.x, s.y);
  }

  /** Read one typed length, or explain what went wrong. */
  readLength(text) {
    const [v] = parseLengths(text, this.app.settings.unit, 1);
    if (!isFinite(v)) throw new Error(`Can't read "${text}" as a length. Try 2.5, 250cm or 8' 2".`);
    return v;
  }

  /** After a step is finished, let the next typed value replace it. */
  remember(fn) {
    const top = this.doc.undoStack[this.doc.undoStack.length - 1];
    this.again = (text) => {
      if (this.doc.undoStack[this.doc.undoStack.length - 1] !== top) { this.again = null; return false; }
      const again = this.again;
      this.doc.undo();
      try { return fn(text); }
      catch (err) { this.doc.redo(); this.again = again; throw err; } // keep the old result when the new value is no good
    };
  }
}

const RECALL = (t) => t && t.again;

// Select -----------------------------------------------------------------------

export class SelectTool extends Tool {
  reset() { this.box = null; }
  hint() {
    return this.doc.path.length
      ? 'Editing inside a group. Click outside it or press Esc to finish.'
      : 'Click to select. Shift-click adds or removes. Drag a box to select several. Double-click a group to edit it.';
  }

  move(e) {
    if (this.from && (e.drag || this.box)) { this.box = [this.from.x, this.from.y, e.x, e.y]; }
    this.app.tip(null);
  }
  down(e) { this.from = e; this.box = null; }

  up(e) {
    const { doc, app } = this, from = this.from;
    this.from = null;
    if (!from) return;
    if (this.box) {
      const b = this.box, hits = app.inBox(Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3]), b[2] < b[0]);
      this.box = null;
      if (!e.shift && !e.ctrl) doc.sel.clear();
      doc.sel.add(hits);
      return app.selected();
    }
    const w = app.under(e.x, e.y);
    if (!w || w.outside) {
      if (doc.path.length && !e.shift && !e.ctrl) { doc.leave(); doc.sel.clear(); return app.selected(); }
      if (!e.shift && !e.ctrl) { doc.sel.clear(); app.selected(); }
      return;
    }
    let o = w.ref;
    const mesh = doc.mesh;
    if (from.count === 2) {
      if (w.kind === 'kid') return app.openGroup(w.ref.kids[0]);
      if (w.kind === 'face') o = { faces: w.ref.faces, edges: mesh.faceEdges(w.ref.faces[0]) };
      if (w.kind === 'edge') o = { edges: w.ref.edges, faces: w.ref.edges.flatMap((k) => [...mesh.E.get(k).f]) };
    } else if (from.count > 2 && w.kind !== 'kid') {
      const c = mesh.connected(w.ref.edges || [], w.ref.faces || []);
      o = { edges: c.edges, faces: c.faces };
    }
    if (from.count > 1) doc.sel.add(o);
    else if (e.shift) doc.sel.toggle(o);
    else if (e.ctrl) doc.sel.add(o);
    else doc.sel.set(o);
    app.selected();
  }

  cancel() {
    if (this.box) { this.box = this.from = null; return true; }
    if (!this.doc.sel.empty) { this.doc.sel.clear(); this.app.selected(); return true; }
    if (this.doc.leave()) { this.app.selected(); return true; }
    return false;
  }

  draw(o) {
    if (!this.box) return;
    const [x0, y0, x1, y1] = this.box, g = o.g;
    g.setLineDash(x1 < x0 ? [5, 4] : []);
    g.strokeStyle = o.theme.pick;
    g.lineWidth = 1.4;
    g.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    g.globalAlpha = 0.1;
    g.fillStyle = o.theme.pick;
    g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    g.globalAlpha = 1;
    g.setLineDash([]);
  }
}

// Erase -------------------------------------------------------------------------

export class EraserTool extends Tool {
  reset() { this.on = false; this.marked = null; this.app.view.hoverOn(null); }
  hint() { return 'Click or drag across edges to erase them. Hold Ctrl to smooth them instead, or Shift to hide them.'; }

  _hit(e) {
    const w = this.app.under(e.x, e.y, 9);
    return w && !w.outside && w.kind !== 'face' ? w : null;
  }
  move(e) {
    this.app.tip(null);
    if (!this.on) return this.app.view.hoverOn(this._hit(e)?.ref);
    // Sample along the stroke so fast drags don't jump over edges.
    const n = Math.max(1, Math.ceil(Math.hypot(e.x - this.at.x, e.y - this.at.y) / 6));
    for (let i = 1; i <= n; i++) {
      const w = this._hit({ x: this.at.x + ((e.x - this.at.x) * i) / n, y: this.at.y + ((e.y - this.at.y) * i) / n });
      if (w) for (const k of Object.keys(w.ref)) this.marked[k] = [...new Set([...(this.marked[k] || []), ...w.ref[k]])];
    }
    this.at = e;
    this.app.view.hoverOn(this.marked);
  }
  down(e) { this.on = true; this.at = e; this.marked = {}; this.move(e); }
  up(e) {
    if (!this.on) return;
    const m = this.marked;
    this.reset();
    if (!Object.keys(m).length) return;
    if (e.ctrl) return this.app.soften(m.edges || [], true);
    if (e.shift) return this.app.hide(m);
    this.app.erase(m, 'Erase');
  }
  cancel() { if (!this.on) return false; this.reset(); return true; }
}

// Drawing -----------------------------------------------------------------------

export class LineTool extends Tool {
  reset() { this.from = null; this.pressed = false; this.snap = null; this.app.infer.lock = null; }
  hint() {
    if (!this.from) return 'Click where the line starts.';
    return 'Click where it ends, or type a length and press Enter. Arrow keys lock an axis, Shift holds the current direction.';
  }
  move(e) {
    const s = this.find(e, { from: this.from });
    if (this.from) this.show('Length', this.len(dist(s.p, this.from)));
  }
  down(e) {
    const s = this.find(e, { from: this.from });
    if (!this.from) { this.from = s.p; this.pressed = true; this.again = null; return this.app.infer.forget(); }
    this.to(s.p);
  }
  up(e) {
    if (this.pressed && e.drag && this.from) { this.to(this.find(e, { from: this.from }).p); this.from = null; }
    this.pressed = false;
  }
  to(p) {
    const { app } = this, from = this.from;
    if (dist(p, from) < TOL) return;
    const before = this.doc.mesh.F.size;
    app.edit('Line', (mesh) => mesh.draw([{ p: app.local(from), q: app.local(p) }], { up: app.localDir(app.cam.toViewer(p)) }));
    const dir = norm(sub(p, from));
    app.infer.forget();
    if (app.infer.lock && !app.infer.lock.held) app.infer.lock = null;
    // A closed outline is finished; otherwise carry on from here.
    this.from = this.doc.mesh.F.size > before ? null : p;
    this.show('Length', this.len(dist(p, from)));
    this.remember((t) => { this.from = from; this.to(mad(from, dir, this.readLength(t))); return true; });
  }
  value(text) {
    if (this.from && this.snap && dist(this.snap.p, this.from) > TOL && !(this.again && this.fresh)) {
      const v = this.readLength(text);
      this.to(mad(this.from, norm(sub(this.snap.p, this.from)), v));
      return true;
    }
    return RECALL(this) ? this.again(text) : false;
  }
  cancel() { if (!this.from) return false; this.reset(); return true; }
  draw(o) {
    if (this.from && this.snap) o.line(this.from, this.snap.p, { ink: this.snap.ink && this.snap.dir ? this.lineInk() : o.theme.ink, width: this.app.infer.lock ? 3.2 : 2 });
    this.drawSnap(o);
  }
  lineInk() {
    const s = this.snap;
    if (s.axis >= 0) return [INK.x, INK.y, INK.z][s.axis];
    return s.on?.ink || (this.app.infer.lock ? this.app.infer.lock.ink : this.app.view.over.theme.ink);
  }
}

/** Shared by the flat shapes: a plane chosen from the first click, or locked with the arrows. */
class ShapeTool extends Tool {
  reset() { this.a = null; this.plane = null; this.pressed = false; this.snap = null; this.note = ''; this.app.infer.lock = null; }
  aim(e) {
    const s = this.find(e);
    this.plane = this.app.infer.planeFor(s);
    return s;
  }
  locked() {
    const { infer } = this.app;
    if (!this.a) return;
    if (infer.lock && infer.lock.axis >= 0) {
      let n = this.doc.axes[infer.lock.axis];
      if (dot(n, this.cam.toViewer(this.a)) < 0) n = neg(n);
      this.plane = { n, k: dot(n, this.a), fixed: true };
    }
    this.frame();
  }
  frame() {}
  begin(s) {
    this.a = s.p;
    this.plane.k = dot(this.plane.n, s.p);
    this.again = null;
    this.frame();
    this.app.infer.forget();
  }
  cancel() { if (!this.a) return false; this.reset(); return true; }
  up(e) { if (this.pressed && e.drag && this.a) { this.move(e); this.finish(); } this.pressed = false; }
  /** Draw segments into the model, facing the viewer. */
  put(name, segs, at) {
    const { app } = this;
    return app.edit(name, (mesh) => mesh.draw(typeof segs === 'function' ? segs(mesh) : segs, { up: app.localDir(app.cam.toViewer(at)) }));
  }
  tint() { return this.app.view.over.theme.pick + '22'; }
}

export class RectTool extends ShapeTool {
  hint() {
    return this.a ? 'Click the opposite corner, or type both sides, like 3,2. Arrow keys turn it upright.' : 'Click the first corner. Draw on a face, or on the ground.';
  }
  frame() { if (this.plane) [this.u, this.v] = this.app.infer.frameOf(this.plane.n); }
  move(e) {
    this.note = '';
    if (!this.a) return void this.aim(e);
    let s = this.find(e, { plane: this.plane });
    if (s.raised && !this.plane.fixed) {
      // The corner is on something off this plane: stand the rectangle up to reach it.
      const d = sub(s.raised, this.a), flat = this.doc.axes.map((a) => Math.abs(dot(a, d)) < 2 * TOL), i = flat.indexOf(true);
      if (flat.filter(Boolean).length === 1) {
        const n = this.doc.axes[i];
        this.plane = { n, k: dot(n, this.a) };
        this.frame();
        s = this.find(e, { plane: this.plane });
      }
    }
    const d = sub(s.p, this.a), at = s.p, { infer } = this.app;
    let x = dot(d, this.u), y = dot(d, this.v);
    if (!s.point && s.kind !== 'cross' && s.kind !== 'level') {
      x = infer.round(x, at);
      y = infer.round(y, at);
      if (x && y && Math.abs(Math.abs(x) - Math.abs(y)) < this.cam.pixel(at) * 9) { const k = Math.max(Math.abs(x), Math.abs(y)); x = k * sgn(x); y = k * sgn(y); this.note = 'Square'; }
      s.p = add(this.a, add(mul(this.u, x), mul(this.v, y)));
    }
    this.size = [x, y];
    this.show('Sides', `${this.len(Math.abs(x))}, ${this.len(Math.abs(y))}`);
  }
  down(e) {
    if (!this.a) { this.begin(this.aim(e)); this.size = [0, 0]; this.pressed = true; return; }
    this.move(e);
    this.finish();
  }
  corners([x, y], a = this.a, u = this.u, v = this.v) { return [a, mad(a, u, x), mad(mad(a, u, x), v, y), mad(a, v, y)]; }
  finish() {
    const [x, y] = this.size, { app } = this, { a, u, v } = this;
    if (Math.abs(x) < TOL || Math.abs(y) < TOL) return;
    const make = (size) => this.put('Rectangle', loopSegs(this.corners(size, a, u, v).map((p) => app.local(p))), a);
    make([x, y]);
    this.reset();
    const again = () => this.remember((t) => { make(this.read(t, [x, y])); again(); return true; });
    again();
  }
  read(text, now) {
    const [p, q] = parseLengths(text, this.app.settings.unit, 2);
    if ((p !== null && !isFinite(p)) || (q !== undefined && q !== null && !isFinite(q))) throw new Error(`Can't read "${text}". Type both sides with a comma between them, like 3,2.`);
    const w = p === null ? Math.abs(now[0]) : p, h = q === undefined || q === null ? Math.abs(now[1]) : q;
    if (Math.abs(w) < TOL || Math.abs(h) < TOL) throw new Error('Both sides need a length. Type them with a comma between, like 3,2.');
    return [w * sgn(now[0]), h * sgn(now[1])];
  }
  value(text) {
    if (!this.a) return RECALL(this) ? this.again(text) : false;
    this.size = this.read(text, this.size);
    this.finish();
    return true;
  }
  draw(o) {
    if (this.a && this.size[0] && this.size[1]) {
      o.path(this.corners(this.size), { fill: this.tint(), width: 1.8 });
      if (this.note) o.line(this.a, this.snap.p, { dash: true, ink: INK.other });
    }
    this.drawSnap(o);
  }
}

export class RingTool extends ShapeTool {
  constructor(app, polygon) { super(app); this.polygon = polygon; this.sides = polygon ? 6 : 24; }
  hint() {
    if (!this.a) return this.polygon ? `Click the center. Type a number followed by s to change the ${this.sides} sides.` : 'Click the center of the circle. Arrow keys turn it upright.';
    return this.polygon ? 'Click to set the size, or type a radius. Type 8s for eight sides.' : 'Click to set the radius, or type it. Type 48s for a smoother circle.';
  }
  move(e) {
    if (!this.a) { this.aim(e); return this.show('Sides', String(this.sides)); }
    const s = this.find(e, { plane: this.plane, from: this.a });
    this.r = dist(s.p, this.a);
    if (this.r > TOL) this.dir = sub(s.p, this.a);
    this.show('Radius', this.len(this.r));
  }
  down(e) {
    if (!this.a) { this.begin(this.aim(e)); this.r = 0; this.dir = null; this.pressed = true; return; }
    this.move(e);
    this.finish();
  }
  finish() {
    if (this.r < TOL) return;
    const { app, a, dir, plane: { n } } = this, r0 = this.r;
    const make = (r, sides) => this.put(this.polygon ? 'Polygon' : 'Circle', (mesh) => {
      const c = app.local(a), pts = ringPoints(a, n, r, sides, dir).map((p) => app.local(p));
      const curve = this.polygon ? 0 : mesh.newCurve({ kind: 'circle', center: c, normal: norm(app.localDir(n)), radius: dist(c, pts[0]) });
      return loopSegs(pts, { curve });
    }, a);
    make(r0, this.sides);
    this.reset();
    const again = (r) => this.remember((t) => {
      if (this._sides(t)) make(r, this.sides);
      else { r = this.readRadius(t); make(r, this.sides); }
      again(r);
      return true;
    });
    again(r0);
  }
  readRadius(t) { const r = this.readLength(t); if (r < 10 * TOL) throw new Error('The radius has to be more than zero.'); return r; }
  _sides(t) {
    const m = t.trim().match(/^(\d+)\s*s$/i);
    if (!m) return false;
    if (+m[1] < 3 || +m[1] > 360) throw new Error('Use between 3 and 360 sides.');
    this.sides = +m[1];
    this.show('Sides', String(this.sides));
    return true;
  }
  value(text) {
    if (!this.a) {
      if (RECALL(this)) { const r = this.again(text); if (r) return r; }
      if (/^\d+$/.test(text.trim())) text += 's';
      return this._sides(text);
    }
    if (this._sides(text)) return true;
    this.r = this.readRadius(text);
    this.dir ||= this.app.infer.frameOf(this.plane.n)[0];
    this.finish();
    return true;
  }
  draw(o) {
    if (this.a && this.r > TOL) {
      o.path(ringPoints(this.a, this.plane.n, this.r, this.sides, this.dir), { fill: this.tint(), width: 1.8 });
      o.line(this.a, this.snap.p, { ink: this.snap.axis >= 0 ? this.snap.ink : o.theme.ink, dash: true });
      o.mark(this.a, 'center', INK.end);
    } else if (this.snap && this.plane) {
      // A small ghost shows which way the shape will lie.
      o.path(ringPoints(this.snap.p, this.plane.n, this.cam.pixel(this.snap.p) * 22, this.polygon ? this.sides : 24, this.app.infer.frameOf(this.plane.n)[0]), { ink: this._planeInk(), width: 1.4 });
    }
    this.drawSnap(o);
  }
  _planeInk() {
    const i = this.doc.axes.findIndex((a) => Math.abs(dot(a, this.plane.n)) > 0.9999);
    return i < 0 ? INK.other : [INK.x, INK.y, INK.z][i];
  }
}

export class ArcTool extends ShapeTool {
  constructor(app) { super(app); this.sides = 12; }
  reset() { super.reset(); this.b = null; this.h = 0; }
  hint() {
    if (!this.a) return 'Click where the arc starts.';
    if (!this.b) return 'Click where it ends, or type the distance.';
    return 'Pull out the curve and click, or type how far it bulges. Type 24s for more segments.';
  }
  move(e) {
    this.note = '';
    if (!this.a) return void this.aim(e);
    if (!this.b) { const s = this.find(e, { from: this.a }); return this.show('Distance', this.len(dist(s.p, this.a))); }
    const s = this.find(e, { plane: this.plane }), m = lerp(this.a, this.b, 0.5), half = dist(this.a, this.b) / 2, px = this.cam.pixel(m);
    let h = dot(sub(s.p, m), this.side);
    if (!s.point) h = this.app.infer.round(h, m);
    if (Math.abs(Math.abs(h) - half) < 8 * px && !s.point) { h = half * sgn(h); this.note = 'Half circle'; }
    this.h = h;
    this.show('Bulge', this.len(Math.abs(h)));
  }
  _end(p) {
    if (dist(p, this.a) < TOL) return;
    this.b = p;
    const d = norm(sub(p, this.a)), hit = this.snap.hit, view = this.cam.toViewer(p);
    let n = null;
    if (hit && Math.abs(dot(hit.n, sub(this.a, hit.p))) < 4 * TOL && Math.abs(dot(hit.n, sub(p, hit.p))) < 4 * TOL) n = hit.n;
    else {
      // Lie flat when that makes sense, otherwise stand up facing the viewer.
      const ax = this.doc.axes, square = ax.filter((a) => Math.abs(dot(a, d)) < 1e-6);
      if (square.includes(ax[2]) && Math.abs(dot(ax[2], view)) > 0.15) n = ax[2];
      else for (const a of square) if (!n || Math.abs(dot(a, view)) > Math.abs(dot(n, view))) n = a;
    }
    this._stand(n || norm(cross(d, cross(view, d))));
    this.app.infer.forget();
    this.app.infer.lock = null;
  }
  _stand(n) { this.plane = { n, k: dot(n, this.a) }; this.side = norm(cross(n, sub(this.b, this.a))); }
  locked() {
    const l = this.app.infer.lock;
    if (this.b && l && l.axis >= 0) { const n = this.doc.axes[l.axis]; if (Math.abs(dot(n, norm(sub(this.b, this.a)))) < 1e-4) this._stand(n); this.app.infer.lock = null; }
  }
  down(e) {
    if (!this.a) { this.begin(this.aim(e)); this.pressed = true; return; }
    this.move(e);
    if (!this.b) return this._end(this.snap.p);
    this.finish();
  }
  up(e) { if (this.pressed && e.drag && this.a && !this.b) { this.move(e); this._end(this.snap.p); } this.pressed = false; }
  finish() {
    if (Math.abs(this.h) < TOL) return;
    const { app, a, b, side } = this, h0 = this.h;
    const make = (h, sides) => this.put('Arc', (mesh) => {
      const r = arcPoints(a, b, Math.abs(h), mul(side, sgn(h)), sides), pts = r.pts.map((p) => app.local(p)), c = app.local(r.center);
      const curve = mesh.newCurve({ kind: 'arc', center: c, normal: norm(app.localDir(r.normal)), radius: dist(c, pts[0]) });
      return pts.slice(1).map((q, i) => ({ p: pts[i], q, curve }));
    }, a);
    make(h0, this.sides);
    this.reset();
    const again = (h) => this.remember((t) => {
      if (!this._sides(t)) h = this.readLength(t) * sgn(h);
      make(h, this.sides);
      again(h);
      return true;
    });
    again(h0);
  }
  _sides(t) {
    const m = t.trim().match(/^(\d+)\s*s$/i);
    if (!m) return false;
    if (+m[1] < 2 || +m[1] > 200) throw new Error('Use between 2 and 200 segments.');
    this.sides = +m[1];
    return true;
  }
  value(text) {
    if (this._sides(text) && (this.a || !RECALL(this))) return true;
    if (!this.a) return RECALL(this) ? this.again(text) : false;
    const v = this.readLength(text);
    if (!this.b) { this._end(mad(this.a, norm(sub(this.snap.p, this.a)), v)); return true; }
    this.h = v * sgn(this.h || 1);
    this.finish();
    return true;
  }
  draw(o) {
    if (this.a && !this.b && this.snap) o.line(this.a, this.snap.p, { width: 1.8, ink: this.snap.axis >= 0 ? this.snap.ink : o.theme.ink });
    if (this.b) {
      o.line(this.a, this.b, { dash: true, width: 1 });
      if (Math.abs(this.h) > TOL) o.path(arcPoints(this.a, this.b, Math.abs(this.h), mul(this.side, sgn(this.h)), this.sides).pts, { closed: false, width: 2 });
      o.mark(this.a, 'end', INK.end);
      o.mark(this.b, 'end', INK.end);
      return this.app.tip(this.note || null, this.snap.x, this.snap.y);
    }
    this.drawSnap(o);
  }
}

// Push/Pull -----------------------------------------------------------------------

export class PushPullTool extends Tool {
  reset() { this.f = null; this.over = null; this.copy = false; this.note = ''; this.app.view.hoverOn(null); }
  hint() {
    if (this.f) return 'Move to set the distance and click, or type it and press Enter. Ctrl keeps the starting outline.';
    return this.last ? 'Click a face and move. Double-click a face to repeat the last distance.' : 'Click a flat face, move to push or pull it, then click again.';
  }
  _face(e) {
    const hit = this.app.pick.face(this.cam.ray(e.x, e.y));
    if (!hit) return null;
    return hit.item.active ? hit : { blocked: hit.item.within ? 'group' : 'outside' };
  }
  move(e) {
    if (this.f) return this._drag(e);
    const h = this._face(e);
    this.over = h;
    this.app.view.hoverOn(h && !h.blocked ? { faces: [h.id] } : null);
    this.app.tip(h?.blocked === 'group' ? 'Double-click with Select to edit inside this group' : null, e.x, e.y);
  }
  down(e) {
    if (this.f) {
      if (e.count === 2 && this.last && Math.abs(this.d) < TOL) this.d = this.last;
      else this._drag(e);
      return this.finish();
    }
    const h = this._face(e);
    if (!h || h.blocked) return;
    const { doc, app } = this, f = doc.mesh.F.get(h.id), w = M.dir(doc.toWorld, f.n);
    this.f = { id: h.id, at: h.p, dir: norm(w), k: len(w), verts: new Set(f.loops.flat()), front: h.front, y: e.y };
    this.d = 0;
    this.pressed = true;
    this.again = null;
    this.stop = [-1, 1].map((s) => pushLimit(doc.mesh, h.id, s));
    app.view.hoverOn(null);
  }
  _viewer() { return this.app.local(this.cam.ortho ? mad(this.f.at, this.cam.fwd, -1e4) : this.cam.eye); }

  _drag(e) {
    const { app, doc } = this, { at, dir, k, verts } = this.f;
    doc.revert();
    this.note = '';
    this.mark = null;
    let t;
    const skip = { verts, faces: new Set([this.f.id]) }, p = app.pick.points(e.x, e.y, 9, skip)[0];
    const hit = app.pick.face(this.cam.ray(e.x, e.y), { skip });
    if (p) { t = dot(sub(p.p, at), dir); this.note = 'Level with ' + { end: 'endpoint', mid: 'midpoint', center: 'center' }[p.kind]; this.mark = p; }
    else if (hit && Math.abs(dot(hit.n, dir)) > 0.99999 && Math.abs(dot(sub(hit.p, at), dir)) > TOL) { t = dot(sub(hit.p, at), dir); this.note = 'Level with face'; this.mark = { p: hit.p, kind: 'face' }; }
    else {
      const q = app.pick.lineAt(at, dir, e.x, e.y);
      // Looking straight at the face there is no direction to follow, so use up and down.
      t = q ? app.infer.round(q.t, q.p) : app.infer.round((this.f.y - e.y) * this.cam.pixel(at), at) * (this.f.front ? 1 : -1);
    }
    const lim = this.stop[t < 0 ? 0 : 1], px = this.cam.pixel(at);
    if (lim) {
      const far = lim.dist * k;
      if ((t < 0 && -t > far - 7 * px) || Math.abs(Math.abs(t) - far) < 7 * px) { t = far * sgn(t); this.note = t < 0 ? 'Through to the other side' : 'Up to the next face'; }
    }
    this.d = t;
    this._apply(t);
    this.show('Distance', this.len(Math.abs(t)));
    this.pos = e;
  }
  _apply(t) {
    const { doc, app } = this;
    if (Math.abs(t) < TOL) return true;
    doc.trial();
    try {
      pushPull(doc.mesh, this.f.id, t / this.f.k, { viewer: this._viewer(), copy: this.copy });
      doc.touch();
      return true;
    } catch (err) {
      console.error(err);
      doc.touch();
      doc.revert();
      return false;
    }
  }
  up(e) { if (this.pressed && e.drag && this.f) { this._drag(e); this.finish(); } this.pressed = false; }
  finish() {
    const { doc, app } = this, f = this.f, t = this.d, copy = this.copy;
    doc.revert();
    if (Math.abs(t) < TOL) { this.reset(); return app.refresh(); }
    const viewer = this._viewer();
    const make = (v) => app.edit('Push/Pull', (mesh) => pushPull(mesh, f.id, v / f.k, { viewer, copy }));
    make(t);
    this.last = t;
    this.reset();
    const again = () => this.remember((s) => { const v = this.readLength(s) * sgn(t); make(v); this.last = v; again(); return true; });
    again();
  }
  value(text) {
    if (!this.f) return RECALL(this) ? this.again(text) : false;
    const v = this.readLength(text);
    this.d = v * sgn(this.d || 1);
    this.finish();
    return true;
  }
  key(e) {
    if (e.key !== 'Control' || !this.f) return false;
    this.copy = !this.copy;
    if (this.pos) this._drag(this.pos);
    return true;
  }
  cancel() { if (!this.f) return false; this.doc.revert(); this.reset(); return true; }
  draw(o) {
    if (this.f && Math.abs(this.d) > TOL) {
      const end = mad(this.f.at, this.f.dir, this.d);
      o.line(this.f.at, end, { ink: o.theme.pick, width: 1.6, dash: [4, 3] });
      if (this.mark) { o.line(this.mark.p, end, { ink: INK.end, dash: true }); o.mark(this.mark.p, this.mark.kind, INK.end); }
      o.mark(end, 'plane', o.theme.pick);
    }
    if (this.f) this.app.tip(this.note || (this.copy ? 'Keeps the starting outline' : null), this.pos?.x, this.pos?.y);
  }
}

// Offset ----------------------------------------------------------------------------

export class OffsetTool extends Tool {
  reset() { this.f = null; this.segs = null; this.app.view.hoverOn(null); }
  hint() { return this.f ? 'Move in or out and click, or type a distance.' : 'Click a face to copy its outline inwards or outwards. Double-click repeats the last distance.'; }
  _pickFace(e) {
    const hit = this.app.pick.face(this.cam.ray(e.x, e.y));
    return hit && hit.item.active ? hit : null;
  }
  move(e) {
    this.app.tip(null);
    if (!this.f) return this.app.view.hoverOn(this._target(e)?.show);
    const { app, doc } = this, inv = M.inv(doc.toWorld), ray = this.cam.ray(e.x, e.y), n = this.f.n;
    const o = M.pt(inv, ray.o), d = M.dir(inv, ray.d), t = rayPlane(o, d, n, this.f.k);
    if (t === null) return;
    let p = mad(o, d, t);
    const snap = app.pick.points(e.x, e.y, 9)[0];
    if (snap) { const q = app.local(snap.p); p = mad(q, n, this.f.k - dot(n, q)); }
    let best = Infinity, side = 1;
    const mesh = doc.mesh;
    for (const [a, b] of this.f.rim) {
      const A = mesh.pos(a), B = mesh.pos(b), D = sub(B, A), s = Math.max(0, Math.min(1, dot(sub(p, A), D) / dot(D, D))), q = mad(A, D, s), r = dist(q, p);
      if (r < best) { best = r; side = dot(cross(D, sub(p, A)), n) >= 0 ? 1 : -1; }
    }
    if (this.f.face) side = this.f.outer.has(p) ? 1 : -1;
    const w = app.world(p);
    this.d = (snap ? best : app.infer.round(best, w)) * side;
    this.segs = this._shape(this.d);
    this.show('Distance', this.len(Math.abs(this.d)));
  }
  _target(e) {
    const sel = this.doc.sel;
    if (sel.edges.size > 1 && !sel.faces.size) {
      const c = chainOf(this.doc.mesh, sel.edges);
      if (c) return { edges: [...sel.edges], chain: c, show: { edges: [...sel.edges] } };
    }
    const h = this._pickFace(e);
    return h ? { id: h.id, show: { faces: [h.id] } } : null;
  }
  _shape(d) {
    if (Math.abs(d) < TOL) return null;
    return this.f.face ? offsetFace(this.doc.mesh, this.f.id, d) : offsetEdges(this.doc.mesh, this.f.edges, d, this.f.n);
  }
  down(e) {
    if (this.f) {
      if (e.count === 2 && this.last) { this.d = this.last; this.segs = this._shape(this.d); }
      else this.move(e);
      return this.finish();
    }
    const t = this._target(e), mesh = this.doc.mesh;
    if (!t) return;
    if (t.id) {
      const f = mesh.F.get(t.id), l = f.loops[0];
      this.f = { face: true, id: t.id, n: f.n, k: f.d, rim: l.map((a, i) => [a, l[(i + 1) % l.length]]), outer: new Poly([mesh.points(l)], f.n) };
    } else {
      const P = t.chain.verts.map((v) => mesh.pos(v));
      let n = null;
      for (let i = 2; i < P.length && !n; i++) { const c = cross(sub(P[1], P[0]), sub(P[i], P[0])); if (len(c) > TOL) n = norm(c); }
      if (!n || P.some((p) => Math.abs(dot(n, sub(p, P[0]))) > 4 * TOL)) return this.app.say('Offset needs edges that lie on one flat plane.');
      const v = t.chain.verts;
      this.f = { edges: t.edges, n, k: dot(n, P[0]), rim: v.slice(0, t.chain.closed ? v.length : -1).map((a, i) => [a, v[(i + 1) % v.length]]) };
    }
    this.d = 0;
    this.pressed = true;
    this.again = null;
    this.app.view.hoverOn(null);
  }
  up(e) { if (this.pressed && e.drag && this.f) { this.move(e); this.finish(); } this.pressed = false; }
  finish() {
    const { app } = this, f = this.f, d0 = this.d;
    if (Math.abs(d0) < TOL) { this.reset(); return; }
    if (!this.segs) { this.reset(); return app.say('That distance leaves nothing of the outline. Try a smaller one.'); }
    const make = (d) => {
      this.f = f;
      const segs = this._shape(d);
      if (!segs) throw new Error('That distance leaves nothing of the outline. Try a smaller one.');
      app.edit('Offset', (mesh) => {
        const curves = new Map();
        return mesh.draw(segs.map((s) => {
          if (s.from && !curves.has(s.from)) { const c = mesh.C.get(s.from); curves.set(s.from, c ? mesh.newCurve(c.center ? { ...c, radius: dist(c.center, s.p) } : { kind: 'curve' }) : 0); }
          return { p: s.p, q: s.q, curve: curves.get(s.from) || 0 };
        }), { up: f.n });
      });
    };
    make(d0);
    this.last = d0;
    this.reset();
    const again = () => this.remember((s) => { const v = this.readLength(s) * sgn(d0); make(v); this.last = v; this.reset(); again(); return true; });
    again();
  }
  value(text) {
    if (!this.f) return RECALL(this) ? this.again(text) : false;
    this.d = this.readLength(text) * sgn(this.d || 1);
    this.segs = this._shape(this.d);
    this.finish();
    return true;
  }
  cancel() { if (!this.f) return false; this.reset(); return true; }
  draw(o) { if (this.f && this.segs) for (const s of this.segs) o.line(this.app.world(s.p), this.app.world(s.q), { width: 2, ink: o.theme.pick }); }
}

// Follow me ---------------------------------------------------------------------------

export class FollowTool extends Tool {
  enter() { this.reset(); this._path(); }
  reset() { this.path = null; this.app.view.hoverOn(null); }
  hint() { return this.path ? 'Now click the face to run along that path.' : 'Click the path: an edge, a circle, or a face to go around its rim. Shift-click with Select first for several edges.'; }
  _path() {
    const { sel, mesh } = this.doc;
    if (sel.edges.size && !sel.faces.size) this.path = [...sel.edges];
    else if (sel.faces.size === 1) this.path = this._rim([...sel.faces][0]);
    void mesh;
  }
  _rim(id) { const m = this.doc.mesh, l = m.F.get(id).loops[0]; return l.map((v, i) => m.edgeBetween(v, l[(i + 1) % l.length])); }
  _under(e) {
    if (this.path) { // only a face will do now, so edges must not get in the way
      const h = this.app.pick.face(this.cam.ray(e.x, e.y));
      return h && h.item.active ? { kind: 'face', ref: { faces: [h.id] } } : null;
    }
    const w = this.app.under(e.x, e.y, 9);
    return w && !w.outside ? w : null;
  }
  move(e) {
    this.app.tip(null);
    const w = this._under(e);
    if (this.path) return this.app.view.hoverOn({ edges: this.path, faces: w?.kind === 'face' ? w.ref.faces : [] });
    this.app.view.hoverOn(w?.kind === 'edge' ? w.ref : w?.kind === 'face' ? { edges: this._rim(w.ref.faces[0]) } : null);
  }
  down(e) {
    const w = this._under(e), { app } = this;
    if (!w || w.kind === 'kid') return;
    if (!this.path) {
      this.path = w.kind === 'edge' ? w.ref.edges : this._rim(w.ref.faces[0]);
      this.doc.sel.set({ edges: this.path });
      return app.selected();
    }
    if (w.kind !== 'face') return;
    const path = this.path;
    let err = '';
    app.edit('Follow Me', (mesh) => { const r = followPath(mesh, w.ref.faces[0], path); if (r.error) { err = r.error; return false; } return r; });
    if (err) return app.say(err);
    this.doc.sel.clear();
    app.selected();
    this.reset();
  }
  cancel() { if (!this.path) return false; this.reset(); this.doc.sel.clear(); this.app.selected(); return true; }
}

// Moving, turning, scaling ----------------------------------------------------------------

/** Shared by Move, Rotate and Scale: applies a matrix to the selection, live. */
class TransformTool extends Tool {
  reset() { this.base = null; this.copy = false; this.note = ''; this.snap = null; this.app.view.hoverOn(null); this.app.infer.lock = null; }

  /** Take the selection, or whatever is under the pointer when nothing is selected. */
  grab(e, corner = false) {
    const { doc, app } = this, sel = doc.sel;
    if (sel.empty) {
      const p = corner && app.pick.points(e.x, e.y, 9)[0];
      if (p && p.kind === 'end' && p.item.active) { this.base = { verts: new Set([p.id]), edges: [], faces: [], kids: [], guides: [], dims: [], solo: true }; return true; }
      const w = app.under(e.x, e.y);
      if (!w || w.outside) return false;
      sel.set(w.ref);
      this.solo = true;
      app.selected();
    } else this.solo = false;
    this.base = { edges: [...sel.edges], faces: [...sel.faces], kids: [...sel.kids], guides: [...sel.guides], dims: [...sel.dims], solo: this.solo };
    this.base.verts = doc.mesh.vertsOf(sel.edges, sel.faces);
    return true;
  }

  get skip() { return this.base && !this.copy ? { verts: this.base.verts, kids: new Set(this.base.kids), faces: this._faces() } : null; }
  _faces() {
    if (this.base.hold) return this.base.hold;
    const out = new Set(), mesh = this.doc.mesh;
    for (const v of this.base.verts) for (const k of mesh.V.get(v)?.e || []) for (const f of mesh.E.get(k).f) out.add(f);
    return (this.base.hold = out);
  }

  /** Apply world-space matrices (several for arrays) to the base selection. */
  apply(mats, done) {
    const { doc } = this, b = this.base, W = doc.toWorld, inv = M.inv(W), here = doc.here, mesh = here.mesh;
    const locals = mats.map((m) => M.mul(M.mul(inv, m), W));
    const next = { edges: new Set(), faces: new Set(), kids: new Set(), guides: new Set(), dims: new Set() };
    if (this.copy) {
      const frag = b.edges.length || b.faces.length ? mesh.extract(b.edges, b.faces) : null;
      const kids = b.kids.map((id) => here.kid(id));
      for (const L of locals) {
        for (const s of Object.values(next)) s.clear();
        if (frag) { const r = mesh.insert(frag, L); r.edges.forEach((k) => next.edges.add(k)); r.faces.forEach((k) => next.faces.add(k)); }
        for (const k of kids) { const c = { ...k, id: newId(), m: M.mul(L, k.m) }; here.kids.push(c); next.kids.add(c.id); }
        for (const id of b.guides) { const g = here.guides.find((x) => x.id === id), c = { id: newId(), p: M.pt(L, g.p), d: g.d && norm(M.dir(L, g.d)) }; here.guides.push(c); next.guides.add(c.id); }
      }
    } else {
      const L = locals[0];
      if (b.verts.size) {
        b.edges.forEach((k) => next.edges.add(k));
        b.faces.forEach((k) => next.faces.add(k));
        mesh.followE.push(next.edges);
        mesh.followF.push(next.faces);
        mesh.transform(b.verts, (p) => M.pt(L, p), { finish: done, mirror: M.det(L) < 0 });
        mesh.followE.pop();
        mesh.followF.pop();
      }
      for (const id of b.kids) { const k = here.kid(id); k.m = M.mul(L, k.m); next.kids.add(id); }
      here.guides = here.guides.map((g) => (b.guides.includes(g.id) ? (next.guides.add(g.id), { id: g.id, p: M.pt(L, g.p), d: g.d && norm(M.dir(L, g.d)) }) : g));
      here.dims = here.dims.map((d) => (b.dims.includes(d.id) ? (next.dims.add(d.id), { id: d.id, a: M.pt(L, d.a), b: M.pt(L, d.b), off: M.dir(L, d.off) }) : d));
      // Dimensions follow the corners they are attached to.
      if (b.verts.size) here.dims = here.dims.map((d) => this._followDim(d, L));
    }
    doc.touch();
    return next;
  }
  _followDim(d, L) {
    const saved = this.doc.here.saved;
    if (!saved || this.base.dims.includes(d.id)) return d;
    this.base.old ||= saved.mesh.v.filter(([id]) => this.base.verts.has(id)).map((v) => v[1]);
    const near = (p) => this.base.old.some((q) => dist(p, q) < TOL);
    const a = near(d.a), b = near(d.b);
    return a || b ? { ...d, a: a ? M.pt(L, d.a) : d.a, b: b ? M.pt(L, d.b) : d.b } : d;
  }

  preview(m) {
    this.doc.revert();
    if (M.isIdentity(m)) return;
    this.doc.trial();
    try { this.apply([m], false); } catch (err) { console.error(err); this.doc.touch(); this.doc.revert(); }
    this.app.selTick++;
  }

  commit(name, mats) {
    const { doc, app } = this, base = this.base;
    doc.revert();
    let next = null;
    app.edit(name, () => (next = this.apply(mats, true)));
    if (next && !base.solo) { doc.sel.set(next); doc.sel.prune(doc.here); }
    else if (base.solo) doc.sel.clear();
    app.selected();
    return !!next;
  }

  key(e) {
    if (e.key !== 'Control' || !this.base || this.base.solo && !this.base.kids.length && !this.base.faces.length && !this.base.edges.length) return false;
    this.copy = !this.copy;
    this.doc.revert();
    if (this.pos) this.move(this.pos);
    return true;
  }
  cancel() { if (!this.base) return false; const solo = this.base.solo; this.doc.revert(); this.reset(); if (solo) this.doc.sel.clear(); this.app.selected(); return true; }

  /** 3x or x3 repeats a copy; /3 or 3/ spaces copies evenly in between. */
  static array(text) {
    const t = text.trim();
    let m = t.match(/^(?:[x*×]\s*(\d+)|(\d+)\s*[x*×])$/i);
    if (m) return { n: +(m[1] || m[2]), inside: false };
    m = t.match(/^(?:\/\s*(\d+)|(\d+)\s*\/)$/);
    return m ? { n: +(m[1] || m[2]), inside: true } : null;
  }
}

export class MoveTool extends TransformTool {
  reset() { super.reset(); this.from = null; }
  hint() {
    if (this.from) return this.copy ? 'Click to place the copy, or type a distance.' : 'Click to place it, or type a distance. Ctrl makes a copy. Arrow keys lock an axis.';
    if (this.arrayable) return 'Type x5 for five copies, or /5 to space them in between.';
    return this.doc.sel.empty ? 'Click a corner, edge, face or group and move it.' : 'Click a point to move the selection from. Press Ctrl to copy.';
  }
  move(e) {
    this.pos = e;
    if (!this.from) {
      this.find(e, { free: true });
      if (this.doc.sel.empty) { const w = this.snap.point?.kind === 'end' && this.snap.point.item.active ? null : this.app.under(e.x, e.y); this.app.view.hoverOn(w && !w.outside ? w.ref : null); }
      return;
    }
    this.doc.revert();
    const s = this.find(e, { from: this.from, skip: this.skip });
    this.by = sub(s.p, this.from);
    this.preview(M.move(this.by));
    this.show('Distance', this.len(len(this.by)));
  }
  down(e) {
    if (this.from) { this.move(e); return this.finish(); }
    this.arrayable = false;
    const s = this.find(e, { free: true });
    this.app.view.hoverOn(null);
    if (!this.grab(e, true)) return;
    if (this.wantCopy) { this.copy = true; this.wantCopy = false; }
    this.from = s.p;
    this.by = [0, 0, 0];
    this.pressed = true;
    this.again = null;
    this.app.infer.forget();
  }
  key(e) {
    if (e.key === 'Control' && !this.base) { this.wantCopy = !this.wantCopy; this.app.say(this.wantCopy ? 'Move will make a copy.' : 'Move will not copy.'); return true; }
    return super.key(e);
  }
  up(e) { if (this.pressed && e.drag && this.from) { this.move(e); this.finish(); } this.pressed = false; }
  finish() {
    const by = this.by, base = this.base, copy = this.copy;
    if (len(by) < TOL) { this.cancel(); return; }
    const make = (mats) => { this.base = { ...base, hold: null, old: null }; this.copy = copy; this.commit(copy ? 'Copy' : 'Move', mats); this.reset(); };
    make([M.move(by)]);
    this.arrayable = copy;
    const again = (v) => this.remember((t) => {
      const a = copy && TransformTool.array(t);
      if (a) {
        if (a.n < 1 || a.n > 500) throw new Error('Use between 1 and 500 copies.');
        make(Array.from({ length: a.n }, (_, i) => M.move(mul(v, a.inside ? (i + 1) / a.n : i + 1))));
      } else { v = mul(norm(v), this.readLength(t)); make([M.move(v)]); }
      again(v);
      return true;
    });
    again(by);
  }
  value(text) {
    if (!this.from) return RECALL(this) ? this.again(text) : false;
    const v = this.readLength(text);
    if (len(this.by) < TOL) throw new Error('Move the pointer to show a direction first, then type the distance.');
    this.by = mul(norm(this.by), v);
    this.finish();
    return true;
  }
  draw(o) {
    if (this.from && this.snap) {
      o.line(this.from, this.snap.p, { ink: this.snap.axis >= 0 ? [INK.x, INK.y, INK.z][this.snap.axis] : o.theme.ink, width: 1.4, dash: [4, 3] });
      o.mark(this.from, 'plane', o.theme.ink);
    }
    this.drawSnap(o);
    if (this.copy && this.snap && !this.snap.label) this.app.tip('Copy', this.snap.x, this.snap.y);
  }
}

export class RotateTool extends TransformTool {
  reset() { super.reset(); this.c = this.arm = null; this.ang = 0; }
  hint() {
    if (!this.c) return 'Click the center of rotation. The dial lies on the face under the pointer; arrow keys turn it.';
    if (!this.arm) return 'Click a point to turn from.';
    return 'Move around the dial and click, or type an angle. Ctrl makes a copy.';
  }
  move(e) {
    this.pos = e;
    if (!this.c) { const s = this.find(e); this.plane = this.app.infer.planeFor(s); return; }
    const opts = { plane: this.plane, free: true };
    if (!this.arm) { const s = this.find(e, opts); this.toward = sub(s.p, this.c); return; }
    this.doc.revert();
    const s = this.find(e, { ...opts, skip: this.skip }), n = this.plane.n, v = sub(s.p, this.c);
    if (len(v) < TOL) return;
    let a = Math.atan2(dot(cross(this.arm, v), n), dot(this.arm, v));
    const px = this.cam.project(this.c), away = Math.hypot(px[0] - e.x, px[1] - e.y);
    this.note = '';
    if (!s.point && s.kind !== 'edge') {
      const step = ((away < 118 ? 15 : 1) * Math.PI) / 180;
      a = Math.round(a / step) * step;
      const m = M.rot(n, a, this.c);
      s.p = add(this.c, mul(norm(M.dir(m, this.arm)), len(v)));
      s.label = '';
    }
    // Keep turning past half a turn instead of jumping back.
    while (a - this.ang > Math.PI) a -= 2 * Math.PI;
    while (a - this.ang < -Math.PI) a += 2 * Math.PI;
    this.ang = Math.abs(a) > 2 * Math.PI ? a % (2 * Math.PI) : a;
    this.preview(M.rot(n, this.ang, this.c));
    this.show('Angle', formatAngle(Math.abs(this.ang)));
  }
  down(e) {
    if (this.arm) { this.move(e); return this.finish(); }
    if (!this.c) {
      this.move(e);
      if (!this.grab(e)) return this.app.say('Select something to rotate first.');
      this.c = this.snap.p;
      this.again = null;
      this.pressed = true;
      this.app.infer.lock = null;
      return this.app.infer.forget();
    }
    this.move(e);
    this._arm();
  }
  _arm() { if (this.toward && len(this.toward) > TOL) { this.arm = this.toward; this.ang = 0; } }
  up(e) { if (this.pressed && e.drag && this.c && !this.arm) { this.move(e); this._arm(); } this.pressed = false; }
  locked() {
    const { infer } = this.app;
    if (this.arm || !infer.lock || infer.lock.axis < 0) return;
    let n = this.doc.axes[infer.lock.axis];
    if (this.c) { if (dot(n, this.cam.toViewer(this.c)) < 0) n = neg(n); this.plane = { n, k: dot(n, this.c) }; }
  }
  finish() {
    const { c, plane: { n }, ang, base, copy } = this;
    if (Math.abs(ang) < 1e-9) { this.cancel(); return; }
    const make = (list) => { this.base = { ...base, hold: null, old: null }; this.copy = copy; this.commit(copy ? 'Rotate copy' : 'Rotate', list.map((a) => M.rot(n, a, c))); this.reset(); };
    make([ang]);
    const again = (v) => this.remember((t) => {
      const a = copy && TransformTool.array(t);
      if (a) {
        if (a.n < 1 || a.n > 360) throw new Error('Use between 1 and 360 copies.');
        make(Array.from({ length: a.n }, (_, i) => v * (a.inside ? (i + 1) / a.n : i + 1)));
      } else { v = this.readAngle(t) * sgn(v); make([v]); }
      again(v);
      return true;
    });
    again(ang);
  }
  readAngle(t) { const a = parseAngle(t); if (!isFinite(a)) throw new Error(`Can't read "${t}" as an angle. Try 45, or a slope like 6:12.`); return a; }
  value(text) {
    if (!this.arm) return RECALL(this) ? this.again(text) : false;
    this.ang = this.readAngle(text) * sgn(this.ang || 1);
    this.finish();
    return true;
  }
  draw(o) {
    const c = this.c || this.snap?.p;
    if (c && this.plane) {
      const i = this.doc.axes.findIndex((a) => Math.abs(dot(a, this.plane.n)) > 0.9999), ink = i < 0 ? INK.other : [INK.x, INK.y, INK.z][i];
      o.dial(c, this.plane.n, this.arm || this.app.infer.frameOf(this.plane.n)[0], this.cam.pixel(c) * 78, ink, { fill: ink + '2e', from: this.arm ? 0 : null, to: this.arm ? this.ang : null });
      if (this.c && this.snap) o.line(c, this.arm ? this.snap.p : this.snap.p, { ink: o.theme.ink, dash: [4, 3] });
      if (this.arm) o.line(c, add(c, this.arm), { ink: o.theme.ink, dash: true });
    }
    this.drawSnap(o);
  }
}

export class ScaleTool extends TransformTool {
  enter() { this.reset(); this._grips(); }
  selectionChanged() { if (!this.grip) this._grips(); }
  reset() { super.reset(); this.grip = null; this.k = [1, 1, 1]; this.grips = null; }
  hint() {
    if (this.grip) return 'Move and click, or type a factor like 2 or a size like 1.5m. Ctrl scales about the middle.';
    return this.doc.sel.empty ? 'Click what you want to scale.' : 'Drag a grip. Corners scale evenly, sides stretch one way.';
  }
  /** Box around the selection in the edited group's axes, and its grips. */
  _grips() {
    const { doc } = this;
    this.grips = null;
    if (doc.sel.empty) return;
    const b = doc.selBox(M.identity());
    if (b.empty) return;
    const s = b.size, flat = s.map((v) => v < 10 * TOL), W = doc.toWorld;
    this.b = b;
    this.grips = [];
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) {
      const g = [i, j, k], used = g.filter(Boolean).length;
      if (!used || g.some((v, a) => v && flat[a])) continue;
      const at = (d) => M.pt(W, d.map((v, a) => (flat[a] ? b.min[a] : v < 0 ? b.min[a] : v > 0 ? b.max[a] : (b.min[a] + b.max[a]) / 2)));
      this.grips.push({ g, p: at(g), o: at(g.map((v) => -v)), c: M.pt(W, b.center), even: used === 3 || (used === 2 && flat.some(Boolean)) });
    }
  }
  _near(e) {
    let best = null, d = 12;
    for (const g of this.grips || []) { const s = this.cam.project(g.p), r = Math.hypot(s[0] - e.x, s[1] - e.y); if (s[2] > 0 && r < d) { d = r; best = g; } }
    return best;
  }
  move(e) {
    this.pos = e;
    this.app.tip(null);
    if (!this.grip) {
      if (this.doc.sel.empty) { const w = this.app.under(e.x, e.y); return this.app.view.hoverOn(w && !w.outside ? w.ref : null); }
      if (!this.grips) this._grips();
      this.over = this._near(e);
      return;
    }
    this.doc.revert();
    const G = this.grip, { app } = this, o = this.mid ? G.c : G.o, span = sub(G.p, o), used = G.g.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    const k = [1, 1, 1], tidy = (v) => (app.settings.round ? Math.round(v * 20) / 20 : v);
    const near = app.pick.points(e.x, e.y, 9, this.skip)[0];
    if (G.even || used.length === 1) {
      const d = norm(span), l = len(span), q = near ? { t: dot(sub(near.p, o), d) } : app.pick.lineAt(o, d, e.x, e.y);
      if (!q) return;
      let v = near ? q.t / l : tidy(q.t / l);
      if (Math.abs(v) < 0.001) v = 0.001;
      for (const i of G.even ? [0, 1, 2] : used) k[i] = v;
    } else {
      const ax = this.doc.axes, n = ax[[0, 1, 2].find((i) => !used.includes(i))], ray = this.cam.ray(e.x, e.y), t = rayPlane(ray.o, ray.d, n, dot(n, G.p));
      if (t === null) return;
      const d = sub(near ? near.p : mad(ray.o, ray.d, t), o);
      for (const i of used) { const v = dot(d, ax[i]) / dot(span, ax[i]); k[i] = Math.abs(v) < 0.001 ? 0.001 : near ? v : tidy(v); }
      if (e.shift) { const m = Math.max(...used.map((i) => k[i])); for (const i of used) k[i] = m; }
    }
    this.k = k;
    this.preview(this._matrix(k));
    this._read(used, k);
  }
  _read(used, k) {
    const s = this.b.size, W = this.doc.toWorld, size = used.map((i) => this.len(Math.abs(k[i]) * s[i] * len(M.dir(W, [i === 0, i === 1, i === 2].map(Number)))));
    const f = [...new Set(used.map((i) => +k[i].toFixed(3)))].join(', ');
    this.show('Scale', f);
    this.note = size.join(' × ');
  }
  _matrix(k) { return M.scale(k[0], k[1], k[2], this.mid ? this.grip.c : this.grip.o, this.doc.axes); }
  down(e) {
    if (this.grip) { this.move(e); return this.finish(); }
    if (this.doc.sel.empty) {
      const w = this.app.under(e.x, e.y);
      if (!w || w.outside) return;
      this.doc.sel.set(w.ref);
      this.app.selected();
      return this._grips();
    }
    this._grips();
    const g = this._near(e);
    if (!g) {
      const w = this.app.under(e.x, e.y);
      if (w && !w.outside) { this.doc.sel.set(w.ref); this.app.selected(); this._grips(); }
      return;
    }
    this.grab(e);
    this.grip = g;
    this.mid = false;
    this.pressed = true;
    this.again = null;
  }
  key(e) { if (e.key !== 'Control' || !this.grip) return false; this.mid = !this.mid; if (this.pos) this.move(this.pos); return true; }
  up(e) { if (this.pressed && e.drag && this.grip) { this.move(e); this.finish(); } this.pressed = false; }
  finish() {
    const { grip, mid, base, k, b } = this;
    if (k.every((v) => Math.abs(v - 1) < 1e-9)) { this.cancel(); return this._grips(); }
    const make = (f) => { Object.assign(this, { grip, mid, b, base: { ...base, hold: null, old: null } }); this.commit('Scale', [this._matrix(f)]); this.reset(); this._grips(); };
    make(k);
    const again = () => this.remember((t) => { make(this._typed(t, grip, k, b)); again(); return true; });
    again();
  }
  _typed(text, G, now, b) {
    const used = G.g.map((v, i) => (v ? i : -1)).filter((i) => i >= 0), parts = text.split(/[,;]/).map((s) => s.trim());
    const one = (s, i) => {
      if (/^-?\d*\.?\d+$/.test(s)) return +s;
      const v = parseLength(s, this.app.settings.unit);
      if (!isFinite(v)) throw new Error(`Can't read "${s}". Type a factor like 1.5 or a size like 80cm.`);
      return v / (b.size[i] * len(M.dir(this.doc.toWorld, [i === 0, i === 1, i === 2].map(Number))));
    };
    const k = [1, 1, 1];
    if (parts.length === 1) { const v = one(parts[0], used[0]); for (const i of G.even ? [0, 1, 2] : used) k[i] = v; }
    else used.forEach((i, n) => { k[i] = parts[n] ? one(parts[n], i) : now[i]; });
    if (k.some((v) => !v)) throw new Error('A scale of zero would flatten it. Use a larger number.');
    return k;
  }
  value(text) {
    if (!this.grip) return RECALL(this) ? this.again(text) : false;
    this.k = this._typed(text, this.grip, this.k, this.b);
    this.finish();
    return true;
  }
  draw(o) {
    if (this.grip) {
      const m = this._matrix(this.k), p = M.pt(m, this.grip.p);
      o.line(this.mid ? this.grip.c : this.grip.o, p, { ink: o.theme.pick, dash: [4, 3] });
      o.grip(p, true);
      o.mark(this.mid ? this.grip.c : this.grip.o, 'plane', o.theme.ink);
      return this.app.tip(this.note, this.pos.x, this.pos.y);
    }
    for (const g of this.grips || []) o.grip(g.p, g === this.over);
  }
}

// Measuring ------------------------------------------------------------------------------

export class TapeTool extends Tool {
  reset() { this.from = null; this.along = null; this.snap = null; this.app.infer.lock = null; }
  hint() {
    if (!this.from) return 'Click a point to measure from. Start on an edge to pull out a parallel guide line.';
    return this.along ? 'Click to place the guide line, or type its distance.' : 'Click the second point. In empty space this leaves a guide point.';
  }
  move(e) {
    const s = this.find(e, { from: this.along ? null : this.from });
    if (!this.from) return this._peek(s);
    this.off = this.along ? this._side(s, e) : sub(s.p, this.from);
    this.show('Distance', this.len(len(this.off)));
  }
  _peek(s) { if (s.edge && s.kind === 'edge') { const l = dist(s.edge.a, s.edge.b); this.show('Edge length', this.len(l)); } else this.show('Distance', ''); }
  /** Offset square to the edge, along whichever axis suits the view. */
  _side(s, e) {
    const d = this.along;
    if (s.point || s.kind === 'edge' || s.kind === 'cross') { const v = sub(s.p, this.from); return mad(v, d, -dot(v, d)); }
    let best = null;
    const dirs = this.doc.axes.map((a) => mad(a, d, -dot(a, d))).filter((v) => len(v) > 0.05).map(norm);
    if (s.hit) { const v = cross(s.hit.n, d); if (len(v) > 0.1) dirs.unshift(norm(v)); }
    for (const v of dirs) { const f = this.app.pick.lineAt(this.from, v, e.x, e.y); if (f && (!best || f.px < best.px - 4)) best = { ...f, v }; }
    if (!best) return [0, 0, 0];
    return mul(best.v, this.app.infer.round(best.t, best.p));
  }
  down(e) {
    const s = this.find(e, { from: this.along ? null : this.from });
    if (!this.from) {
      this.from = s.p;
      this.along = s.kind === 'edge' ? s.edge.dir : s.kind === 'guide' && s.guide?.d ? s.guide.d : null;
      this.off = [0, 0, 0];
      this.pressed = true;
      this.again = null;
      return this.app.infer.forget();
    }
    this.move(e);
    this.finish(!s.point);
  }
  up(e) { if (this.pressed && e.drag && this.from) { this.move(e); this.finish(!this.snap.point); } this.pressed = false; }
  finish(leave) {
    const { app, from, along, off } = this;
    if (len(off) < TOL) return;
    const make = (v) => app.edit('Guide', (_, def) => { def.guides = [...def.guides, { id: newId(), p: app.local(add(from, v)), d: along && norm(app.localDir(along)) }]; });
    this.reset();
    this.show('Distance', this.len(len(off)));
    if (!along && !leave) return;
    make(off);
    const again = () => this.remember((t) => { const v = this.readLength(t); make(mul(norm(off), v)); this.show('Distance', this.len(v)); again(); return true; });
    again();
  }
  value(text) {
    if (!this.from) return RECALL(this) ? this.again(text) : false;
    if (len(this.off) < TOL) throw new Error('Move the pointer to show a direction first, then type the distance.');
    this.off = mul(norm(this.off), this.readLength(text));
    this.finish(true);
    return true;
  }
  cancel() { if (!this.from) return false; this.reset(); return true; }
  draw(o) {
    if (this.from && this.snap) {
      const p = add(this.from, this.off || [0, 0, 0]);
      o.line(this.from, p, { width: 2, ink: this.snap.axis >= 0 && !this.along ? this.snap.ink : o.theme.ink });
      if (this.along) o.line(mad(p, this.along, -3000), mad(p, this.along, 3000), { dash: [6, 4], width: 1.2 });
      o.mark(this.from, 'end', INK.end);
    }
    this.drawSnap(o);
  }
}

export class DimTool extends Tool {
  reset() { this.a = this.b = null; this.snap = null; }
  hint() {
    if (!this.a) return 'Click an edge, or the first of two points to dimension.';
    return this.b ? 'Move out to where the dimension should sit, then click.' : 'Click the second point.';
  }
  move(e) {
    const s = this.find(e, { from: this.b ? null : this.a });
    this.pos = e;
    if (this.b) this.off = this._off(e);
    else if (this.a) this.show('Length', this.len(dist(s.p, this.a)));
  }
  _off(e) {
    const m = lerp(this.a, this.b, 0.5), d = norm(sub(this.b, this.a));
    let best = null;
    for (const a of this.doc.axes) {
      const v = mad(a, d, -dot(a, d));
      if (len(v) < 0.2) continue;
      const f = this.app.pick.lineAt(m, norm(v), e.x, e.y);
      if (f && (!best || f.px < best.px - 3)) best = { ...f, v: norm(v) };
    }
    return best ? mul(best.v, this.app.infer.round(best.t, best.p)) : [0, 0, 0];
  }
  down(e) {
    this.move(e);
    const s = this.snap;
    if (!this.a) {
      if (s.kind === 'edge') { this.a = s.edge.a; this.b = s.edge.b; this.off = [0, 0, 0]; } else this.a = s.p;
      this.pressed = true;
      return this.app.infer.forget();
    }
    if (!this.b) { if (dist(s.p, this.a) > TOL) { this.b = s.p; this.off = [0, 0, 0]; } return; }
    this.finish();
  }
  up(e) { if (this.pressed && e.drag && this.b) { this.move(e); this.finish(); } this.pressed = false; }
  finish() {
    if (len(this.off) < TOL) return;
    const { app, a, b, off } = this;
    app.edit('Dimension', (_, def) => { def.dims = [...def.dims, { id: newId(), a: app.local(a), b: app.local(b), off: app.localDir(off) }]; });
    this.reset();
  }
  cancel() { if (!this.a) return false; this.reset(); return true; }
  draw(o) {
    if (this.a && !this.b && this.snap) o.line(this.a, this.snap.p, { width: 1.6, ink: this.snap.axis >= 0 ? this.snap.ink : o.theme.ink });
    if (this.b) {
      const ink = o.theme.pick, p = add(this.a, this.off), q = add(this.b, this.off), s = this.cam.project(lerp(p, q, 0.5));
      o.line(this.a, p, { ink, width: 1 });
      o.line(this.b, q, { ink, width: 1 });
      o.line(p, q, { ink, width: 1.6 });
      if (s[2] > 0) o.label(s[0], s[1], this.len(dist(this.a, this.b)), { ink });
      return this.app.tip(null);
    }
    this.drawSnap(o);
  }
}

// Paint -----------------------------------------------------------------------------------

export class PaintTool extends Tool {
  reset() { this.app.view.hoverOn(null); }
  hint() { return 'Pick a material on the right, then click faces or groups. Shift paints every matching face, Alt picks up a material.'; }
  _under(e) { const h = this.app.pick.face(this.cam.ray(e.x, e.y)); return h && h.item.within ? h : null; }
  _ref(h) { return h.item.active ? { faces: [h.id] } : { kids: [h.item.path[this.doc.path.length]] }; }
  move(e) {
    const h = this._under(e);
    this.app.view.hoverOn(h && this._ref(h));
    this.app.tip(e.alt && h ? 'Pick up this material' : null, e.x, e.y);
    if (this.on && h && !e.alt) this._paint(h, e);
  }
  down(e) {
    const h = this._under(e);
    if (!h) return;
    if (e.alt) {
      const f = h.item.def.mesh.F.get(h.id), id = (h.front ? f.mat : f.back) || h.item.mat;
      return this.app.pickMaterial(id);
    }
    this.on = true;
    this.did = new Set();
    this._paint(h, e);
  }
  _paint(h, e) {
    const { app, doc } = this, side = h.front ? 'mat' : 'back', key = h.item.path.join() + ':' + (h.item.active ? h.id + side : '');
    if (this.did.has(key)) return;
    this.did.add(key);
    app.edit('Paint', (mesh, def) => {
      const id = app.materialId();
      if (!h.item.active) { def.kid(h.item.path[doc.path.length]).mat = id; return; }
      const f = mesh.F.get(h.id), was = f[side];
      const list = e.shift ? [...mesh.F.values()].filter((g) => g.mat === was || g.back === was) : [f];
      // A new material goes on at its own size, not where the old picture sat.
      const front = (g) => { g.mat = id; g.uv = null; }, behind = (g) => { g.back = id; g.uvb = null; };
      for (const g of list) { if (e.shift) { if (g.mat === was) front(g); if (g.back === was && was) behind(g); } else if (side === 'mat') front(g); else behind(g); }
    });
  }
  up() { this.on = false; }
}

// Placing components ------------------------------------------------------------------------

export class PlaceTool extends Tool {
  hint() { return 'Click to place it. It lands on whatever is under the pointer.'; }
  /** what: { def } for a component, or { clip } for copied geometry. */
  start(what) { this.what = what; this.app.use('place'); }
  move(e) {
    const { doc } = this;
    doc.revert();
    this.put = null;
    const s = this.find(e), here = doc.here, inv = M.inv(doc.toWorld), at = M.pt(inv, s.p), { def, clip } = this.what || {};
    const put = { kids: [], edges: [], faces: [] };
    doc.trial();
    const add1 = (k) => { const c = { name: '', mat: 0, hide: false, lock: false, tag: 0, ...k, id: newId() }; here.kids.push(c); put.kids.push(c.id); };
    if (def) {
      if (!doc.defs.has(def) || doc.contains(def, here.id)) return void doc.revert();
      add1({ def, m: M.mul(inv, M.move(s.p)) });
    } else if (clip) {
      const L = M.move(sub(at, clip.o));
      if (clip.frag.e.length) { const r = here.mesh.insert(clip.frag, L); put.edges = [...r.edges]; put.faces = [...r.faces]; }
      for (const k of clip.kids) if (doc.defs.has(k.def) && !doc.contains(k.def, here.id)) add1({ ...k, m: M.mul(L, k.m) });
    } else return void doc.revert();
    this.put = put;
    doc.touch();
  }
  down(e) {
    this.move(e);
    if (!this.put) return;
    const put = this.put;
    this.doc.commit(this.what.def ? 'Place component' : 'Paste');
    this.what = null;
    this.doc.sel.set(put).prune(this.doc.here);
    this.app.selected();
    this.app.use('select');
  }
  cancel() { this.doc.revert(); this.app.use('select'); return true; }
  leave() { this.doc.revert(); this.snap = null; }
}

// Looking around -------------------------------------------------------------------------------

export class NavTool extends Tool {
  constructor(app, mode) { super(app); this.mode = mode; }
  hint() {
    return {
      orbit: 'Drag to look around the model. With any tool, dragging the right or middle mouse button does the same.',
      pan: 'Drag to slide the view. With any tool, hold Shift while dragging the right or middle button.',
      zoom: 'Drag up to move closer and down to move away. The scroll wheel zooms towards the pointer.',
    }[this.mode];
  }
  down(e) { this.app.nav.begin(e, this.mode); }
  move(e) { this.app.tip(null); if (this.app.nav.on) this.app.nav.drag(e); }
  up() { this.app.nav.end(); }
}

export const makeTools = (app) => ({
  select: new SelectTool(app), eraser: new EraserTool(app), line: new LineTool(app), rect: new RectTool(app),
  circle: new RingTool(app, false), polygon: new RingTool(app, true), arc: new ArcTool(app), push: new PushPullTool(app),
  offset: new OffsetTool(app), follow: new FollowTool(app), move: new MoveTool(app), rotate: new RotateTool(app), scale: new ScaleTool(app),
  tape: new TapeTool(app), dim: new DimTool(app), paint: new PaintTool(app), place: new PlaceTool(app),
  orbit: new NavTool(app, 'orbit'), pan: new NavTool(app, 'pan'), zoom: new NavTool(app, 'zoom'),
});
