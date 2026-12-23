// The document: definitions (geometry that can be used many times), instances of them
// (groups and components), materials, tags, guides, dimensions, and undo history.
import { M, Box, X, Y, Z, norm } from './vec.js';
import { Mesh } from './mesh.js';

let serial = 1;
export const newId = () => serial++;
const bumpId = (id) => { if (id >= serial) serial = id + 1; };

export class Def {
  constructor(name = '', group = false) {
    this.id = newId();
    this.name = name;
    this.group = group; // groups are edited one at a time, components change everywhere
    this.mesh = new Mesh();
    this.kids = []; // { id, def, m, name, mat, hide, lock, tag }
    this.guides = []; // { id, p, d } a line, or a point when d is null
    this.dims = []; // { id, a, b, off }
    this.rev = 1;
    this.dirty = true;
    this.saved = null;
  }

  snapshot() {
    return {
      id: this.id, name: this.name, group: this.group, mesh: this.mesh.snapshot(),
      kids: this.kids.map((k) => ({ ...k })), guides: this.guides.slice(), dims: this.dims.slice(),
    };
  }

  restore(s) {
    this.name = s.name;
    this.group = s.group;
    this.mesh.restore(s.mesh);
    this.kids = s.kids.map((k) => ({ ...k }));
    this.guides = s.guides.slice();
    this.dims = s.dims.slice();
    this.rev++;
    this.cache = s.cache || null; // draw data for exactly this state, if it was built
    if (this.cache) this.cache.rev = this.rev;
  }

  /** Go back to the last commit: cheaply if a trial was being logged, else from the snapshot. */
  revert() {
    const s = this.saved, m = this.mesh;
    if (!m.log) return this.restore(s);
    m.rollback();
    if (m.V.size !== s.mesh.v.length || m.E.size !== s.mesh.e.length || m.F.size !== s.mesh.f.length || m.next !== s.mesh.next) return this.restore(s);
    this.kids = s.kids.map((k) => ({ ...k }));
    this.guides = s.guides.slice();
    this.dims = s.dims.slice();
    this.rev++;
    this.cache = s.cache || null;
    if (this.cache) this.cache.rev = this.rev;
  }

  kid(id) { return this.kids.find((k) => k.id === id); }
}

export class Selection {
  constructor() { this.clear(); }
  clear() {
    this.edges = new Set();
    this.faces = new Set();
    this.kids = new Set();
    this.guides = new Set();
    this.dims = new Set();
    return this;
  }
  get size() { return this.edges.size + this.faces.size + this.kids.size + this.guides.size + this.dims.size; }
  get empty() { return !this.size; }
  set(o) {
    this.clear();
    return this.add(o);
  }
  add(o) {
    for (const k of ['edges', 'faces', 'kids', 'guides', 'dims']) for (const id of o[k] || []) this[k].add(id);
    return this;
  }
  remove(o) {
    for (const k of ['edges', 'faces', 'kids', 'guides', 'dims']) for (const id of o[k] || []) this[k].delete(id);
    return this;
  }
  has(o) {
    let any = false;
    for (const k of ['edges', 'faces', 'kids', 'guides', 'dims'])
      for (const id of o[k] || []) { any = true; if (!this[k].has(id)) return false; }
    return any;
  }
  toggle(o) { return this.has(o) ? this.remove(o) : this.add(o); }
  /** Forget anything that no longer exists. */
  prune(def) {
    for (const id of [...this.edges]) if (!def.mesh.E.has(id)) this.edges.delete(id);
    for (const id of [...this.faces]) if (!def.mesh.F.has(id)) this.faces.delete(id);
    for (const id of [...this.kids]) if (!def.kid(id)) this.kids.delete(id);
    for (const id of [...this.guides]) if (!def.guides.some((g) => g.id === id)) this.guides.delete(id);
    for (const id of [...this.dims]) if (!def.dims.some((g) => g.id === id)) this.dims.delete(id);
    return this;
  }
}

export class Doc {
  constructor() {
    this.listeners = new Set();
    this.reset();
  }

  reset() {
    this.defs = new Map();
    this.root = this.addDef(new Def('Model'));
    this.mats = new Map();
    this.tags = new Map();
    this.matsSaved = this.tagsSaved = null;
    this.path = []; // instance ids from the root down to the group being edited
    this.geo = null; // where the model stands on Earth: { lat, lon, alt, heading }
    this.sel = new Selection();
    this.undoStack = [];
    this.redoStack = [];
    this.changed = false; // unsaved changes
    this.tick = (this.tick || 0) + 1;
    this.baseline();
  }

  addDef(d) { this.defs.set(d.id, d); return d; }

  /** Treat the current state as the starting point for undo. */
  baseline() {
    for (const d of this.defs.values()) { d.saved = d.snapshot(); d.dirty = false; }
    this.known = new Set(this.defs.keys());
    this.matsSaved = new Map(this.mats);
    this.tagsSaved = new Map(this.tags);
    this.undoStack = [];
    this.redoStack = [];
  }

  onChange(fn) { this.listeners.add(fn); }
  emit(what) { for (const f of this.listeners) f(what); }

  // The group being edited ----------------------------------------------------

  get here() {
    let d = this.root;
    for (const id of this.path) d = this.defs.get(d.kid(id).def);
    return d;
  }
  get mesh() { return this.here.mesh; }

  /** Matrix from the edited group's space to the world. */
  get toWorld() {
    let m = M.identity(), d = this.root;
    for (const id of this.path) { const k = d.kid(id); m = M.mul(m, k.m); d = this.defs.get(k.def); }
    return m;
  }

  /** Directions of the red, green and blue axes in the edited group, in world space. */
  get axes() { const m = this.toWorld; return [X, Y, Z].map((a) => norm(M.dir(m, a))); }

  enter(kidId) {
    const k = this.here.kid(kidId);
    if (!k || k.lock) return false;
    let d = this.defs.get(k.def);
    if (d.group && this.uses(d.id) > 1) {
      // Copied groups become separate the moment one of them is edited.
      k.def = this.cloneDef(d).id;
      this.touch();
    }
    this.path.push(kidId);
    this.sel.clear();
    this.emit('context');
    return true;
  }

  leave() {
    if (!this.path.length) return false;
    const id = this.path.pop();
    this.sel.set({ kids: [id] });
    this.emit('context');
    return true;
  }

  uses(defId) {
    let n = 0;
    for (const d of this.defs.values()) for (const k of d.kids) if (k.def === defId) n++;
    return n;
  }

  cloneDef(d, name = d.name) {
    const c = new Def(name, d.group), s = d.snapshot();
    c.restore({ ...s, name });
    for (const k of c.kids) k.id = newId();
    return this.addDef(c);
  }

  /** Would placing `inner` inside `outer` make a definition contain itself? */
  contains(inner, outer) {
    if (inner === outer) return true;
    return this.defs.get(inner).kids.some((k) => this.contains(k.def, outer));
  }

  // Changing things -----------------------------------------------------------

  /** Say that a definition was edited. Call before or after changing it, any number of times. */
  touch(def = this.here) {
    def.dirty = true;
    def.rev++;
    this.tick++;
  }

  /** Say that what follows is a preview, so that revert() can be quick. */
  trial() { if (!this.here.dirty && this.here.saved) this.here.mesh.begin(); }

  /** Drop every change since the last commit. Used while previewing. */
  revert() {
    let any = false;
    for (const d of this.defs.values()) {
      if (!d.saved || (!d.dirty && !d.mesh.log)) continue;
      d.revert();
      d.dirty = false;
      any = true;
    }
    if (any) { this.tick++; this.sel.prune(this.here); }
    return any;
  }

  /** Record everything since the last commit as one undo step. */
  commit(name) {
    const before = new Map(), after = new Map();
    for (const d of this.defs.values()) {
      if (!d.dirty) continue;
      before.set(d.id, this.known.has(d.id) ? d.saved : null);
      d.mesh.log = null;
      d.saved = d.snapshot();
      d.dirty = false;
      after.set(d.id, d.saved);
      this.known.add(d.id);
    }
    const step = { name, before, after };
    if (!sameMap(this.mats, this.matsSaved)) { step.mats = [this.matsSaved, new Map(this.mats)]; this.matsSaved = step.mats[1]; }
    if (!sameMap(this.tags, this.tagsSaved)) { step.tags = [this.tagsSaved, new Map(this.tags)]; this.tagsSaved = step.tags[1]; }
    if (!before.size && !step.mats && !step.tags) return false;
    this.undoStack.push(step);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.changed = true;
    this.tick++;
    this.sel.prune(this.here);
    this.emit('commit');
    return true;
  }

  _apply(step, i) {
    this.revert();
    for (const [id, s] of i ? step.after : step.before) {
      if (!s) { this.defs.delete(id); this.known.delete(id); continue; }
      let d = this.defs.get(id);
      if (!d) { d = new Def(); this.defs.delete(d.id); d.id = id; this.addDef(d); this.known.add(id); }
      d.restore(s);
      d.saved = s;
      d.dirty = false;
    }
    if (step.mats) { this.mats = new Map(step.mats[i]); this.matsSaved = step.mats[i]; }
    if (step.tags) { this.tags = new Map(step.tags[i]); this.tagsSaved = step.tags[i]; }
    // Step out of groups that no longer exist.
    let d = this.root;
    for (let k = 0; k < this.path.length; k++) {
      const inst = d.kid(this.path[k]);
      if (!inst || !this.defs.has(inst.def)) { this.path.length = k; break; }
      d = this.defs.get(inst.def);
    }
    this.sel.prune(this.here);
    this.changed = true;
    this.tick++;
    this.emit('commit');
  }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return null;
    this._apply(s, 0);
    this.redoStack.push(s);
    return s.name;
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return null;
    this._apply(s, 1);
    this.undoStack.push(s);
    return s.name;
  }

  // Looking around ------------------------------------------------------------

  tagHidden(id) { return !!(id && this.tags.get(id)?.hide); }

  /**
   * Visit every visible placement of every definition.
   * fn({ def, m, path, kid, mat, active, within }): `active` is the group being edited,
   * `within` is true for it and everything inside it.
   */
  walk(fn, { hidden = false } = {}) {
    const go = (def, m, path, kid, mat) => {
      const within = path.length >= this.path.length && this.path.every((id, i) => path[i] === id);
      fn({ def, m, path, kid, mat, within, active: within && path.length === this.path.length });
      for (const k of def.kids) {
        const editing = this.path[path.length] === k.id && path.every((id, i) => this.path[i] === id);
        if (!hidden && !editing && (k.hide || this.tagHidden(k.tag))) continue;
        go(this.defs.get(k.def), M.mul(m, k.m), [...path, k.id], k, k.mat || mat);
      }
    };
    go(this.root, M.identity(), [], null, 0);
  }

  /** Box around a definition's contents, in its own space or after transform m. */
  defBox(def, m = M.identity(), box = new Box()) {
    for (const v of def.mesh.V.values()) box.add(M.pt(m, v.p));
    for (const k of def.kids) this.defBox(this.defs.get(k.def), M.mul(m, k.m), box);
    return box;
  }

  selBox(m = null) {
    const box = new Box(), d = this.here, T = m || this.toWorld;
    for (const v of d.mesh.vertsOf(this.sel.edges, this.sel.faces)) box.add(M.pt(T, d.mesh.pos(v)));
    for (const id of this.sel.kids) { const k = d.kid(id); this.defBox(this.defs.get(k.def), M.mul(T, k.m), box); }
    return box;
  }

  // Files ---------------------------------------------------------------------

  toJSON(extra = {}) {
    const keep = new Set(), visit = (d) => { if (keep.has(d.id)) return; keep.add(d.id); for (const k of d.kids) visit(this.defs.get(k.def)); };
    visit(this.root);
    for (const d of this.defs.values()) if (!d.group) visit(d);
    const r = (v) => +v.toFixed(9), short = (v) => +v.toPrecision(10);
    return {
      app: 'plinth', version: 1, ...extra, ...(this.geo && { geo: this.geo }), root: this.root.id,
      mats: [...this.mats.values()], tags: [...this.tags.values()],
      defs: [...keep].map((id) => {
        const d = this.defs.get(id), at = new Map(), v = [];
        for (const x of d.mesh.V.values()) { at.set(x.id, at.size); v.push(r(x.p[0]), r(x.p[1]), r(x.p[2])); }
        const cs = [...d.mesh.C.values()], ci = new Map(cs.map((c, i) => [c.id, i + 1]));
        return {
          id, name: d.name, group: d.group, v,
          e: [...d.mesh.E.values()].map((e) => [at.get(e.a), at.get(e.b), (e.soft ? 1 : 0) | (e.hide ? 2 : 0), ci.get(e.curve) || 0]),
          f: [...d.mesh.F.values()].map((f) => [f.loops.map((l) => l.map((x) => at.get(x))), f.mat, f.back, f.hide ? 1 : 0, ...(f.uv || f.uvb ? [f.uv && f.uv.map(short), f.uvb && f.uvb.map(short)] : [])]),
          c: cs.map(({ id: _, ...c }) => c),
          kids: d.kids, guides: d.guides, dims: d.dims,
        };
      }),
    };
  }

  static parse(data) {
    if (!data || data.app !== 'plinth' || !Array.isArray(data.defs)) throw new Error('This is not a Plinth model.');
    const doc = new Doc();
    doc.defs = new Map();
    doc.geo = data.geo || null;
    for (const m of data.mats || []) { doc.mats.set(m.id, m); bumpId(m.id); }
    for (const t of data.tags || []) { doc.tags.set(t.id, t); bumpId(t.id); }
    for (const s of data.defs) {
      const d = new Def(s.name, s.group);
      d.id = s.id;
      bumpId(s.id);
      const curves = s.c.map((c) => d.mesh.newCurve(c)), P = [];
      for (let i = 0; i < s.v.length; i += 3) P.push(d.mesh._newVertex([s.v[i], s.v[i + 1], s.v[i + 2]]));
      for (const [a, b, fl, c] of s.e) d.mesh._newEdge(P[a], P[b], { soft: fl & 1, hide: fl & 2, curve: c ? curves[c - 1] : 0 });
      for (const [loops, mat, back, hide, uv, uvb] of s.f) d.mesh._newFace(loops.map((l) => l.map((i) => P[i])), { mat, back, hide, uv, uvb });
      d.kids = s.kids || [];
      d.guides = s.guides || [];
      d.dims = s.dims || [];
      for (const k of [...d.kids, ...d.guides, ...d.dims]) bumpId(k.id);
      doc.addDef(d);
    }
    doc.root = doc.defs.get(data.root);
    if (!doc.root) throw new Error('The file is missing its main model.');
    for (const d of doc.defs.values()) for (const k of d.kids) if (!doc.defs.has(k.def)) throw new Error('The file refers to a group it does not contain.');
    doc.baseline();
    return doc;
  }

  /** Replace this document's contents, keeping listeners. */
  become(other) {
    for (const k of ['defs', 'root', 'mats', 'tags', 'known', 'matsSaved', 'tagsSaved', 'geo']) this[k] = other[k];
    this.path = [];
    this.sel = new Selection();
    this.undoStack = [];
    this.redoStack = [];
    this.changed = false;
    this.tick++;
    this.emit('load');
  }
}

function sameMap(a, b) {
  if (!b || a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
