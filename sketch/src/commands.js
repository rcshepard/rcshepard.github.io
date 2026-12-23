// Things you can do to the model that are not pointer tools: grouping, solids, hiding,
// materials, clipboard. Mixed into App.
import { Box, M, dot, neg, add, norm } from './vec.js';
import { Mesh } from './mesh.js';
import { cacheOf } from './cache.js';
import { solidBoolean, intersectFaces } from './ops.js';
import { Def, newId } from './doc.js';
import { BUILTIN } from './textures.js';

const KID = { name: '', mat: 0, hide: false, lock: false, tag: 0 };

export const Commands = {
  /** Make one undoable change. fn(mesh, def) may return false to back out. */
  edit(name, fn) {
    const { doc } = this;
    try {
      const r = fn(doc.mesh, doc.here);
      doc.touch();
      if (r === false) { doc.revert(); return null; }
      doc.commit(name);
      return r ?? true;
    } catch (err) {
      console.error(err);
      doc.touch();
      doc.revert();
      this.say("That didn't work on this shape, so nothing was changed.");
      return { edges: [], faces: [] };
    } finally { this.refresh(); }
  },

  /** Erase by reference: { edges, faces, kids, guides, dims }. */
  erase(ref, name = 'Delete') {
    const { doc } = this, locked = [...(ref.kids || [])].filter((id) => doc.here.kid(id)?.lock);
    if (locked.length) this.say('Locked groups were left alone. Unlock them first to delete them.');
    this.edit(name, (mesh, def) => {
      const kids = new Set([...(ref.kids || [])].filter((id) => !locked.includes(id))), guides = new Set(ref.guides), dims = new Set(ref.dims);
      if (ref.edges || ref.faces) mesh.erase([...(ref.edges || [])], [...(ref.faces || [])]);
      def.kids = def.kids.filter((k) => !kids.has(k.id));
      def.guides = def.guides.filter((g) => !guides.has(g.id));
      def.dims = def.dims.filter((g) => !dims.has(g.id));
    });
    doc.sel.prune(doc.here);
    this.selected();
  },
  eraseSelection() { if (!this.doc.sel.empty) this.erase({ ...this.doc.sel }, 'Delete'); },

  /** Move the selection into a new group or component. */
  group(component = false, name = '') {
    const { doc } = this, sel = doc.sel;
    if (sel.empty) return this.say('Select something to group first.');
    const made = this.edit(component ? 'Make component' : 'Make group', (mesh, here) => {
      const box = doc.selBox(M.identity()), o = neg(box.empty ? [0, 0, 0] : box.min), shift = M.move(o);
      const def = doc.addDef(new Def(name || this.freshName(component ? 'Component' : 'Group'), !component));
      const faces = [...sel.faces], own = new Set(sel.edges);
      for (const f of faces) for (const e of mesh.faceEdges(f)) own.add(e);
      def.mesh.insert(mesh.extract(own, faces), shift);
      // Edges still needed by faces that stay behind are copied, not moved.
      const gone = [...own].filter((e) => [...mesh.E.get(e).f].every((f) => sel.faces.has(f)));
      mesh.erase(gone, faces);
      const take = (list, ids, fix) => { const t = list.filter((k) => ids.has(k.id)).map(fix); return [list.filter((k) => !ids.has(k.id)), t]; };
      [here.kids, def.kids] = take(here.kids, sel.kids, (k) => ({ ...k, m: M.mul(shift, k.m) }));
      [here.guides, def.guides] = take(here.guides, sel.guides, (g) => ({ ...g, p: add(g.p, o) }));
      [here.dims, def.dims] = take(here.dims, sel.dims, (d) => ({ ...d, a: add(d.a, o), b: add(d.b, o) }));
      doc.touch(def);
      const kid = { ...KID, id: newId(), def: def.id, m: M.move(neg(o)) };
      here.kids.push(kid);
      return kid;
    });
    if (made?.id) { doc.sel.set({ kids: [made.id] }); this.selected(); }
  },

  freshName(base) {
    const used = new Set([...this.doc.defs.values()].map((d) => d.name));
    let i = 1;
    while (used.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  },

  explode() {
    const { doc } = this, ids = [...doc.sel.kids].filter((id) => !doc.here.kid(id).lock);
    if (!ids.length) return this.say('Select a group or component to explode.');
    const next = { edges: new Set(), faces: new Set(), kids: new Set() };
    this.edit('Explode', (mesh, here) => {
      mesh.followE.push(next.edges);
      mesh.followF.push(next.faces);
      for (const id of ids) {
        const k = here.kid(id), d = doc.defs.get(k.def);
        const frag = d.mesh.extract(d.mesh.E.keys(), [...d.mesh.F.keys()]);
        if (k.mat) for (const f of frag.f) { f.mat ||= k.mat; f.back ||= k.mat; }
        const r = mesh.insert(frag, k.m);
        r.edges.forEach((e) => next.edges.add(e));
        r.faces.forEach((f) => next.faces.add(f));
        here.kids = here.kids.filter((x) => x.id !== id);
        for (const c of d.kids) { const n = { ...c, id: newId(), m: M.mul(k.m, c.m), mat: c.mat || k.mat }; here.kids.push(n); next.kids.add(n.id); }
        here.guides = here.guides.concat(d.guides.map((g) => ({ id: newId(), p: M.pt(k.m, g.p), d: g.d && norm(M.dir(k.m, g.d)) })));
        here.dims = here.dims.concat(d.dims.map((q) => ({ id: newId(), a: M.pt(k.m, q.a), b: M.pt(k.m, q.b), off: M.dir(k.m, q.off) })));
      }
      mesh.followE.pop();
      mesh.followF.pop();
    });
    doc.sel.set(next).prune(doc.here);
    this.selected();
  },

  openGroup(id) {
    const k = this.doc.here.kid(id);
    if (k?.lock) return this.say('This group is locked. Unlock it to edit it.');
    if (this.doc.enter(id)) { this.infer.forget(); this.selected(); }
  },
  closeGroup() { if (this.doc.leave()) { this.infer.forget(); this.selected(); } },

  /**
   * Stand groups on the ground. Models from maps keep the height of the land they were
   * built for, which leaves them raised or sunk on flat ground. Works on the selection, or
   * on everything at this level, and goes inside groups that only hold other groups.
   */
  settle() {
    const { doc } = this, ids = doc.sel.kids.size ? [...doc.sel.kids] : doc.here.kids.map((k) => k.id), boxes = new Map(), uses = new Map();
    let moved = 0;
    const own = (d) => { if (!boxes.has(d.id)) boxes.set(d.id, doc.defBox(d)); return boxes.get(d.id); };
    const once = (d) => { if (!uses.has(d.id)) uses.set(d.id, doc.uses(d.id)); return uses.get(d.id) === 1; };
    const world = (d, m) => { const b = new Box(), o = own(d); if (!o.empty) for (const c of o.corners()) b.add(M.pt(m, c)); return b; };
    const wide = (b) => (b.empty ? 0 : Math.max(b.size[0], b.size[1]));
    // The widest single piece anywhere inside: small next to the whole group means a scatter of things, not one thing.
    const piece = new Map(), grain = (d) => { if (!piece.has(d.id)) piece.set(d.id, Math.max(d.mesh.empty ? 0 : wide(cacheOf(d).box), 0, ...d.kids.map((c) => grain(doc.defs.get(c.def))))); return piece.get(d.id); };
    const visit = (def, W, kids) => {
      const back = M.inv(W);
      let hit = false;
      for (const k of kids) {
        if (!k || k.lock) continue;
        const d = doc.defs.get(k.def), m = M.mul(W, k.m), b = world(d, m);
        if (b.empty) continue;
        const holder = d.mesh.empty && d.kids.length > 0 && once(d) && (d.kids.length === 1 || grain(d) < wide(b) * 0.35);
        if (holder) { visit(d, m, d.kids); continue; }
        if (Math.abs(b.min[2]) < 1e-3) continue;
        k.m = M.mul(M.move(M.dir(back, [0, 0, -b.min[2]])), k.m);
        hit = true;
        moved++;
      }
      if (hit) doc.touch(def);
    };
    this.edit('Set on the ground', (_, here) => { visit(here, doc.toWorld, ids.map((id) => here.kid(id))); return moved > 0; });
    this.say(moved ? `Set ${moved.toLocaleString()} ${moved === 1 ? 'group' : 'groups'} on the ground.` : 'Everything here already stands on the ground.');
    this.selected();
  },

  makeUnique() {
    const { doc } = this;
    this.edit('Make unique', (_, here) => {
      for (const id of doc.sel.kids) { const k = here.kid(id), d = doc.defs.get(k.def); if (doc.uses(d.id) > 1) { const c = doc.cloneDef(d, this.freshName(d.name)); doc.touch(c); k.def = c.id; } }
    });
    this.selected();
  },

  /** Change fields on selected groups. */
  setKids(name, fields) { this.edit(name, (_, here) => { for (const id of this.doc.sel.kids) Object.assign(here.kid(id), fields); }); this.selected(); },
  rename(kid, name) {
    this.edit('Rename', (_, here) => { const k = here.kid(kid), d = this.doc.defs.get(k.def); d.name = name; this.doc.touch(d); });
    this.selected();
  },

  hide(ref) {
    this.edit('Hide', (mesh, here) => {
      for (const id of ref.edges || []) mesh.E.get(id).hide = true;
      for (const id of ref.faces || []) mesh.F.get(id).hide = true;
      for (const id of ref.kids || []) here.kid(id).hide = true;
    });
    this.doc.sel.clear();
    this.selected();
  },
  hideSelection() { this.hide({ edges: [...this.doc.sel.edges], faces: [...this.doc.sel.faces], kids: [...this.doc.sel.kids] }); },
  unhideAll() {
    const n = this.edit('Unhide all', (mesh, here) => {
      let c = 0;
      for (const e of mesh.E.values()) if (e.hide) { e.hide = false; c++; }
      for (const f of mesh.F.values()) if (f.hide) { f.hide = false; c++; }
      for (const k of here.kids) if (k.hide) { k.hide = false; c++; }
      return c || false;
    });
    if (!n) this.say('Nothing is hidden here.');
    this.selected();
  },

  soften(edges, on) {
    if (![...edges].length) return;
    this.edit(on ? 'Smooth edges' : 'Unsmooth edges', (mesh) => { for (const id of edges) { const e = mesh.E.get(id); if (e) e.soft = on && e.f.size === 2; } });
    this.selected();
  },
  /** Smooth selected edges (or all edges of selected faces) that bend less than an angle. */
  smoothSelection(deg) {
    const { mesh, sel } = this.doc, ids = new Set(sel.edges), lim = Math.cos((deg * Math.PI) / 180);
    for (const f of sel.faces) for (const e of mesh.faceEdges(f)) ids.add(e);
    this.edit('Smooth edges', () => {
      for (const id of ids) {
        const e = mesh.E.get(id);
        if (!e || e.f.size !== 2) continue;
        const [a, b] = [...e.f].map((k) => mesh.F.get(k).n);
        e.soft = dot(a, b) >= lim - 1e-9;
      }
    });
    this.selected();
  },

  reverseFaces() { const { sel } = this.doc; this.edit('Reverse faces', (mesh) => { for (const f of sel.faces) mesh.reverseFace(f); }); this.selected(); },
  orientFaces() { const { sel } = this.doc; this.edit('Orient faces', (mesh) => mesh.orient([...sel.faces])); this.selected(); },

  intersect() {
    const { doc } = this;
    const n = this.edit('Intersect faces', (mesh) => intersectFaces(mesh, doc.sel.faces.size ? doc.sel.faces : mesh.F.keys(), mesh.F.keys()) || false);
    this.say(n ? 'Added edges where the faces cross.' : 'These faces do not cross anything in this group.');
    this.selected();
  },

  flip(axis) {
    const { doc } = this, sel = doc.sel;
    if (sel.empty) return this.say('Select something to flip first.');
    const c = doc.selBox(M.identity()).center, k = [1, 1, 1];
    k[axis] = -1;
    const L = M.scale(k[0], k[1], k[2], c);
    this.edit('Flip', (mesh, here) => {
      const v = mesh.vertsOf(sel.edges, sel.faces);
      if (v.size) mesh.transform(v, (p) => M.pt(L, p), { mirror: true });
      for (const id of sel.kids) { const q = here.kid(id); q.m = M.mul(L, q.m); }
    });
    this.selected();
  },

  // Solids ----------------------------------------------------------------------

  /** One mesh holding everything in a definition, transformed by m. */
  flatten(def, m, mat = 0, out = new Mesh()) {
    const frag = def.mesh.extract(def.mesh.E.keys(), [...def.mesh.F.keys()]);
    if (mat) for (const f of frag.f) f.mat ||= mat;
    out.insert(frag, m);
    for (const k of def.kids) if (!k.hide) this.flatten(this.doc.defs.get(k.def), M.mul(m, k.m), k.mat || mat, out);
    return out;
  },
  /** The two selected groups as closed shapes, or null with a reason. */
  solidPair() {
    const { doc } = this, ids = [...doc.sel.kids];
    if (ids.length !== 2 || doc.sel.size !== 2) return { why: 'Select exactly two groups first.' };
    const kids = ids.map((id) => doc.here.kid(id)), meshes = kids.map((k) => this.flatten(doc.defs.get(k.def), k.m, k.mat));
    const open = meshes.findIndex((m) => !m.solid().closed);
    if (open >= 0) return { why: `"${this.kidName(kids[open])}" has gaps or loose edges, so it isn't a solid.` };
    return { kids, meshes };
  },
  combine(op) {
    const { doc } = this, p = this.solidPair();
    if (p.why) return this.say(p.why);
    const made = this.edit({ union: 'Join solids', subtract: 'Cut solid', intersect: 'Keep overlap' }[op], (_, here) => {
      const r = solidBoolean(p.meshes[0], p.meshes[1], op);
      if (!r.F.size) { this.say(op === 'intersect' ? 'These two solids do not overlap.' : 'Nothing would be left.'); return false; }
      const o = neg(r.bounds().min), def = doc.addDef(new Def(doc.defs.get(p.kids[0].def).name, true));
      def.mesh.insert(r.extract(r.E.keys(), [...r.F.keys()]), M.move(o));
      doc.touch(def);
      const kid = { ...KID, id: newId(), def: def.id, m: M.move(neg(o)), tag: p.kids[0].tag };
      here.kids = here.kids.filter((k) => !p.kids.includes(k)).concat(kid);
      return kid;
    });
    if (made?.id) { doc.sel.set({ kids: [made.id] }); this.selected(); }
  },
  kidName(k) { return k.name || this.doc.defs.get(k.def).name; },

  // Selecting ---------------------------------------------------------------------

  selectAll() {
    const { doc } = this, h = doc.here;
    doc.sel.set({ edges: [...h.mesh.E.values()].filter((e) => !e.hide).map((e) => e.id), faces: [...h.mesh.F.values()].filter((f) => !f.hide).map((f) => f.id), kids: h.kids.filter((k) => !k.hide && !doc.tagHidden(k.tag)).map((k) => k.id), guides: h.guides.map((g) => g.id), dims: h.dims.map((g) => g.id) });
    if (this.toolId !== 'select') this.use('select');
    this.selected();
  },
  selectNone() { this.doc.sel.clear(); this.selected(); },
  selectConnected() { const { sel, mesh } = this.doc; sel.add(mesh.connected(sel.edges, sel.faces)); this.selected(); },

  // Clipboard ------------------------------------------------------------------------

  copy(cut = false) {
    const { doc } = this, sel = doc.sel;
    if (sel.empty) return;
    const box = doc.selBox(M.identity());
    this.clip = {
      frag: doc.mesh.extract(sel.edges, sel.faces), kids: [...sel.kids].map((id) => ({ ...doc.here.kid(id) })), o: box.empty ? [0, 0, 0] : box.min,
    };
    if (cut) this.eraseSelection();
    this.say(cut ? 'Cut. Press Ctrl+V to place it.' : 'Copied. Press Ctrl+V to place it.');
  },
  paste() {
    if (!this.clip) return this.say('Nothing has been copied yet.');
    this.tools.place.start({ clip: this.clip });
  },

  // Materials --------------------------------------------------------------------------

  /** Id of the current material in this model, adding it the first time it is used. */
  materialId() {
    const { doc } = this, cur = this.material;
    if (!cur) return 0;
    if (cur.id && doc.mats.has(cur.id)) return cur.id;
    for (const m of doc.mats.values()) if (cur.key && m.key === cur.key) return m.id;
    const m = { id: newId(), key: cur.key || '', name: cur.name, color: cur.color, alpha: cur.alpha ?? 1, tex: cur.tex || null, size: cur.size || [1, 1], turn: !!cur.turn, ...(cur.img && { img: cur.img }) };
    doc.mats.set(m.id, m);
    this.material = m;
    return m.id;
  },
  pickMaterial(id) {
    this.material = id ? this.doc.mats.get(id) : null;
    this.ui.materials();
    this.say(this.material ? `Picked up ${this.material.name}.` : 'Picked up the default material.');
  },
  chooseMaterial(m) {
    this.material = m;
    this.ui.materials();
    const { sel } = this.doc;
    // With something selected, paint it straight away.
    if (!sel.empty && (sel.faces.size || sel.kids.size)) {
      this.edit('Paint', (mesh, here) => {
        const id = this.materialId();
        for (const f of sel.faces) { const g = mesh.F.get(f); g.mat = id; g.uv = null; }
        for (const k of sel.kids) here.kid(k).mat = id;
      });
      this.selected();
    } else this.use('paint');
  },
  builtin(key) { return BUILTIN.get(key); },

  /** Everything about the selection that the side panel shows. */
  describe() {
    const { doc } = this, { sel, mesh, here } = doc, s = Math.cbrt(Math.abs(M.det(doc.toWorld))) || 1;
    const E = [...sel.edges].map((id) => mesh.E.get(id)), out = { n: sel.size, edges: E, faces: [...sel.faces].map((id) => mesh.F.get(id)), kids: [...sel.kids].map((id) => here.kid(id)) };
    out.length = E.reduce((t, e) => t + mesh.edgeLen(e.id), 0) * s;
    out.area = [...sel.faces].reduce((t, id) => t + mesh.faceArea(id), 0) * s * s;
    if (E.length && E.every((e) => e.curve && e.curve === E[0].curve)) {
      const c = mesh.C.get(E[0].curve);
      if (c?.center) out.curve = { ...c, radius: c.radius * s, sides: E.length };
    }
    if (out.kids.length === 1 && sel.size === 1) {
      const k = out.kids[0], d = doc.defs.get(k.def), m = M.mul(doc.toWorld, k.m), v = (a) => Math.hypot(m[a], m[a + 1], m[a + 2]), b = doc.defBox(d).size;
      out.size = [b[0] * v(0), b[1] * v(4), b[2] * v(8)];
      const flat = d.kids.length ? null : d.mesh.solid();
      if (flat?.closed) out.volume = Math.abs(flat.volume * M.det(m));
      out.copies = doc.uses(d.id);
      out.def = d;
    }
    return out;
  },
};
