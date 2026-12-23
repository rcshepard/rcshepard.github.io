// Ties everything together: input, navigation, tool switching and selection queries.
import { M, Box, add, mad, dist, rayPlane, norm } from './vec.js';
import { Doc } from './doc.js';
import { Camera, VIEWS } from './camera.js';
import { Picker } from './pick.js';
import { Infer } from './infer.js';
import { View } from './view.js';
import { makeTools } from './tools.js';
import { Commands } from './commands.js';
import { Files } from './io.js';
import { UI } from './ui.js';
import { EXAMPLES } from './examples.js';

export const TOOL_KEYS = { ' ': 'select', e: 'eraser', l: 'line', r: 'rect', c: 'circle', n: 'polygon', a: 'arc', p: 'push', f: 'offset', w: 'follow', m: 'move', q: 'rotate', s: 'scale', t: 'tape', d: 'dim', b: 'paint', o: 'orbit', h: 'pan', z: 'zoom' };

class Nav {
  constructor(app) { this.app = app; this.on = null; }
  /** Point under the pointer, or a sensible point in empty space. */
  target(x, y) {
    const { cam, pick, doc } = this.app, ray = cam.ray(x, y), hit = pick.face(ray);
    if (hit) return hit.p;
    const t = rayPlane(ray.o, ray.d, [0, 0, 1], 0);
    if (t !== null && t > 0 && (cam.ortho || t < cam.dist * 12)) return mad(ray.o, ray.d, t);
    void doc;
    return cam.ortho ? mad(ray.o, ray.d, 1e4 + cam.dist) : mad(ray.o, ray.d, cam.dist);
  }
  begin(e, mode) {
    const { cam, pick } = this.app;
    let at = this.target(e.x, e.y);
    if (mode === 'orbit' && !pick.face(cam.ray(e.x, e.y))) {
      // Turning in empty space goes around the model if it is in view.
      const b = pick.box, s = b.empty ? null : cam.project(b.center);
      at = s && s[2] > 0 && s[0] > 0 && s[0] < cam.w && s[1] > 0 && s[1] < cam.h ? b.center : cam.focus;
    }
    this.on = { mode, at, x: e.x, y: e.y, moved: 0 };
    this.app.tip(null);
    this.app.ui.stage.dataset.nav = mode;
  }
  drag(e) {
    const n = this.on, { cam } = this.app, dx = e.x - n.x, dy = e.y - n.y;
    n.moved += Math.abs(dx) + Math.abs(dy);
    if (n.mode === 'orbit') cam.orbit(dx, dy, n.at);
    else if (n.mode === 'pan') cam.pan(dx, dy, n.at);
    else cam.zoom(Math.exp(dy * 0.008), n.at);
    n.x = e.x;
    n.y = e.y;
  }
  end() { const n = this.on; this.on = null; delete this.app.ui.stage.dataset.nav; return n; }
}

export class App {
  constructor(root) {
    this.settings = {
      unit: 'm', round: true,
      style: { faces: 'textured', edges: true, profiles: true, backEdges: false, extend: false, xray: false, axes: true, grid: true, shadows: false, month: 6, hour: 15 },
    };
    this.name = 'Untitled';
    this.doc = new Doc();
    this.cam = new Camera();
    this.selTick = 0;
    this.material = null;
    this.pick = new Picker(this);
    this.infer = new Infer(this);
    this.nav = new Nav(this);
    this.ui = new UI(this, root);
    this.tape = this.ui.tape;
    this.view = new View(this, this.ui.canvas, this.ui.overlay);
    this.tools = makeTools(this);
    this.cam.onMove = () => this.view.invalidate();
    this.doc.onChange((what) => this._changed(what));
    this._pointer();
    this._keys();
    new ResizeObserver(() => this._size()).observe(this.ui.stage);
    this._size();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.view.theme());
    addEventListener('beforeunload', (e) => { this.keepNow(); if (this.doc.changed && (!this.keeps || this.unkept)) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.keepNow(); this.keepHabits(); } });
    this.use('select');
    this.ui.all();
    this.recall().then((items) => { this.ui.welcome(true, items); return this.habits(); });
  }

  _size() {
    const r = this.ui.stage.getBoundingClientRect();
    if (r.width && r.height) this.view.resize(Math.round(r.width), Math.round(r.height));
  }

  _changed(what) {
    const key = [...this.doc.mats.values()].map((m) => m.id + m.color + m.alpha + (m.img ? 'i' : '')).join();
    if (key !== this._matKey) { this._matKey = key; this.view.clearMaterials(); }
    if (what === 'commit') { this.ui.welcome(false); this.keep(); }
    this.selTick++;
    this.ui.all();
    this.refresh();
  }

  // Spaces ---------------------------------------------------------------------------

  get inv() {
    const k = this.doc.tick + '/' + this.doc.path.join();
    if (k !== this._ik) { this._ik = k; this._inv = M.inv(this.doc.toWorld); }
    return this._inv;
  }
  local(p) { return M.pt(this.inv, p); }
  localDir(d) { return M.dir(this.inv, d); }
  world(p) { return M.pt(this.doc.toWorld, p); }

  // Tools ----------------------------------------------------------------------------

  use(id) {
    if (!this.tools[id]) return;
    this.tool?.leave();
    this.tape.clear();
    this.infer.lock = null;
    this.infer.forget();
    this.tool = this.tools[id];
    this.toolId = id;
    this.tape.show('', '');
    this.tool.enter();
    this.ui.tool(id);
    if (this.last && this.ui.inside) this.tool.move(this.last);
    this.refresh();
  }

  refresh() {
    this.view.invalidate();
    if (this.tool) this.ui.hint(this.tool.hint());
  }
  selected() {
    this.selTick++;
    this.tool?.selectionChanged?.();
    this.ui.selection();
    this.refresh();
  }
  say(text) { this.ui.toast(text); }
  tip(text, x, y) { this.ui.tip(text, x, y); }

  undo() { this.tool.cancel(); const n = this.doc.undo(); this.say(n ? `Undid ${n.toLowerCase()}.` : 'Nothing to undo.'); this.selected(); }
  redo() { this.tool.cancel(); const n = this.doc.redo(); this.say(n ? `Redid ${n.toLowerCase()}.` : 'Nothing to redo.'); this.selected(); }

  // Views ----------------------------------------------------------------------------

  bounds() { const b = this.pick.box; return b.empty ? new Box().add([-1.6, -1.6, 0]).add([1.6, 1.6, 1]) : b; }
  fit(smooth = true, selection = false) {
    const b = selection && !this.doc.sel.empty ? this.doc.selBox() : this.bounds(), to = this.cam.framing(b.empty ? this.bounds() : b);
    if (smooth) this.cam.glide(to); else this.cam.set(to);
  }
  look(name) { const [yaw, pitch] = VIEWS[name]; this.cam.glide(this.cam.framing(this.bounds(), yaw, pitch)); }
  toggleOrtho() { this.cam.set({ ortho: !this.cam.ortho }); this.ui.view(); }
  setStyle(k, v) { this.settings.style[k] = v; this.ui.view(); this.view.clearMaterials(); this.selTick++; this.refresh(); }

  example(key) {
    return this.okToReplace().then((ok) => {
      if (!ok) return;
      const ex = EXAMPLES[key], made = ex.build();
      this.handle = null;
      this.name = ex.name;
      this.settings.unit = ex.unit;
      Object.assign(this.settings.style, { faces: 'textured', xray: false }, ex.style);
      this.use('select');
      this.doc.become(made);
      this.view.clearMaterials();
      const f = this.cam.framing(this.bounds(), ex.view[0], ex.view[1], 1.12);
      this.cam.set(f);
      this.ui.all();
      this.ui.welcome(false);
      this.refresh();
    });
  }

  // What is under the pointer ----------------------------------------------------------

  /** { kind, ref } where ref lists ids by type, or { outside: true }, or null. */
  under(x, y, r = 7) {
    const { doc, pick, cam } = this, item = pick.active, mesh = doc.mesh;
    for (const d of doc.here.dims) {
      const D = this.view.dimParts(item, d), s = cam.project(D.mid);
      if (s[2] > 0 && Math.abs(s[0] - x) < 28 && Math.abs(s[1] - y) < 11 && pick.clear(D.mid)) return { kind: 'dim', ref: { dims: [d.id] } };
    }
    const e = pick.edge(x, y, r, null, (it) => it.within), g = pick.guide(x, y, r), kid = (it) => ({ kind: 'kid', ref: { kids: [it.path[doc.path.length]] } });
    if (e && (!g || e.px <= g.px + 1)) {
      if (!e.item.active) return kid(e.item);
      const c = mesh.E.get(e.id).curve;
      return { kind: 'edge', ref: { edges: c ? mesh.curveEdges(c) : [e.id] }, hit: e };
    }
    if (g) return { kind: 'guide', ref: { guides: [g.id] } };
    const hit = pick.face(cam.ray(x, y));
    if (!hit) return null;
    if (!hit.item.within) return { outside: true };
    return hit.item.active ? { kind: 'face', ref: { faces: [hit.id] }, hit } : kid(hit.item);
  }

  /** Everything inside a screen rectangle, or touching it when `cross` is set. */
  inBox(x0, y0, x1, y1, cross) {
    const { pick } = this, out = { edges: [], faces: [], kids: [] };
    const inside = (x, y, z) => z > 0 && x >= x0 && x <= x1 && y >= y0 && y <= y1;
    const cuts = (ax, ay, bx, by) => {
      let t0 = 0, t1 = 1;
      for (const [p, q] of [[ax - bx, ax - x0], [bx - ax, x1 - ax], [ay - by, ay - y0], [by - ay, y1 - ay]]) {
        if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      }
      return t0 <= t1;
    };
    const touch = ({ sx, sy, sz }, a, b) => inside(sx[a], sy[a], sz[a]) || inside(sx[b], sy[b], sz[b]) || (sz[a] > 0 && sz[b] > 0 && cuts(sx[a], sy[a], sx[b], sy[b]));
    for (const k of pick.active.kids) {
      const r = pick._rect(k);
      if (r === false || r && (r[2] < x0 || r[0] > x1 || r[3] < y0 || r[1] > y1)) continue;
      if (r && r[0] >= x0 && r[2] <= x1 && r[1] >= y0 && r[3] <= y1) { out.kids.push(k.kid.id); continue; }
      const hit = cross ? k.flat.some((it) => { pick._screen(it); const c = it.cache; for (let i = 0; i < c.eid.length; i++) if (touch(it, c.ea[i * 2], c.ea[i * 2 + 1])) return true; return false; })
        : k.flat.every((it) => { pick._screen(it); for (let i = 0; i < it.cache.vid.length; i++) if (!inside(it.sx[i], it.sy[i], it.sz[i])) return false; return true; });
      if (hit) out.kids.push(k.kid.id);
    }
    const it = pick._screen(pick.active), c = it.cache, on = (i) => inside(it.sx[i], it.sy[i], it.sz[i]);
    for (let k = 0; k < c.eid.length; k++) {
      const a = c.ea[k * 2], b = c.ea[k * 2 + 1];
      if (cross ? touch(it, a, b) : on(a) && on(b)) out.edges.push(c.eid[k]);
    }
    for (const f of it.def.mesh.F.values()) {
      if (f.hide) continue;
      const l = f.loops[0].map((v) => c.at.get(v));
      if (cross ? l.some((a, i) => touch(it, a, l[(i + 1) % l.length])) : l.every(on)) out.faces.push(f.id);
    }
    return out;
  }

  // Pointer ------------------------------------------------------------------------------

  _pointer() {
    const el = this.ui.stage, fingers = new Map();
    let down = null, clicks = 0, prev = { t: 0, x: 0, y: 0 }, button = 0, pinch = null, queued = null, wait = null;
    const ev = (e, more) => {
      const r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      return { x, y, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, count: clicks, drag: !!down && Math.hypot(x - down.x, y - down.y) > 6, ...more };
    };
    // A finger does nothing until it moves or lifts: it may be the first of two.
    const begin = () => { const w = wait; wait = null; if (w) this.tool.down(w); };
    const flush = () => {
      if (!queued) return;
      const q = queued;
      queued = null;
      this.last = q;
      if (this.nav.on) this.nav.drag(q); else { this.tool.move(q); this.refresh(); }
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.over')) return;
      flush();
      this.ui.closeMenus();
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, ev(e));
        if (fingers.size === 2) {
          // A second finger means looking around, not drawing.
          if (down && !wait) this.tool.cancel();
          down = wait = null;
          this.nav.end();
          const [a, b] = [...fingers.values()], c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), at: this.nav.target(c.x, c.y), c };
          return;
        }
        if (fingers.size > 2) return;
      }
      if (e.button === 1 || e.button === 2) {
        e.preventDefault();
        button = e.button;
        this.nav.begin(ev(e), e.shiftKey ? 'pan' : 'orbit');
        return;
      }
      if (e.button !== 0) return;
      const p = ev(e), quick = e.timeStamp - prev.t < 380 && Math.hypot(p.x - prev.x, p.y - prev.y) < 6;
      clicks = quick ? clicks + 1 : 1;
      prev = { t: e.timeStamp, x: p.x, y: p.y };
      down = p;
      this.last = ev(e, { drag: false });
      if (e.pointerType === 'touch') { wait = this.last; this.tool.move(this.last); } else this.tool.down(this.last);
      this.refresh();
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && fingers.has(e.pointerId)) {
        fingers.set(e.pointerId, ev(e));
        if (pinch && fingers.size === 2) {
          const [a, b] = [...fingers.values()], d = Math.hypot(a.x - b.x, a.y - b.y), c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          if (Math.abs(d - pinch.d) > 2) this.cam.zoom(pinch.d / d, pinch.at);
          this.cam.orbit(c.x - pinch.c.x, c.y - pinch.c.y, pinch.at);
          pinch.d = d;
          pinch.c = c;
          return;
        }
      }
      this.ui.inside = true;
      const first = !queued, q = ev(e);
      if (wait) { if (!q.drag) return; begin(); }
      queued = q;
      if (first) requestAnimationFrame(flush);
    });
    const lift = (e) => {
      flush();
      if (e.pointerType === 'touch') { fingers.delete(e.pointerId); if (pinch) { if (fingers.size < 2) pinch = null; return; } }
      if (this.nav.on && button && e.button === button) {
        const n = this.nav.end();
        const asked = button === 2 && n.moved < 4;
        button = 0;
        if (asked) this.ui.context(ev(e));
        return;
      }
      if (!down || e.button !== 0) return;
      if (wait) begin();
      const p = ev(e);
      down = null;
      this.tool.up(p);
      this.refresh();
    };
    el.addEventListener('pointerup', lift);
    el.addEventListener('pointercancel', () => { fingers.clear(); pinch = down = wait = null; button = 0; this.nav.end(); this.tool.cancel(); this.refresh(); });
    el.addEventListener('pointerleave', () => { if (!down && !this.nav.on) { this.ui.inside = false; this.tip(null); if (this.toolId !== 'place') this.view.setHover(null); } });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener('auxclick', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      if (e.target.closest('.over')) return;
      e.preventDefault();
      const p = ev(e), unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 300 : 1;
      const d = Math.max(-240, Math.min(240, (e.deltaY || e.deltaX) * unit));
      this.cam.zoom(Math.exp(d * (e.ctrlKey ? 0.009 : 0.0022)), this.nav.target(p.x, p.y));
      if (this.ui.inside && !this.nav.on) { queued = queued || ev(e); requestAnimationFrame(flush); }
    }, { passive: false });
    for (const [name, on] of [['dragover', false], ['drop', true]]) el.addEventListener(name, async (e) => {
      e.preventDefault();
      const f = on && e.dataTransfer.files[0];
      if (!f) return;
      // A map dropped on a model joins it; anything else replaces it.
      const empty = !this.doc.root.mesh.E.size && !this.doc.root.kids.length;
      if (/\.(kmz|kml)$/i.test(f.name) && !empty) this.openEarth(f, false);
      else if (await this.okToReplace()) this.openFile(f);
    });
  }

  // Keyboard ------------------------------------------------------------------------------

  _keys() {
    const again = () => { if (this.last && this.ui.inside && !this.nav.on) this.tool.move(this.last); this.refresh(); };
    addEventListener('keydown', (e) => {
      const el = e.target, typing = el.matches?.('input, textarea, select') || el.closest?.('dialog, .menu');
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (mod && k !== 'Control' && k !== 'Meta') {
        const id = this.ui.shortcut((e.shiftKey ? 'shift+' : '') + k);
        if (id) { e.preventDefault(); this.ui.run(id); }
        return;
      }
      if (e.altKey && k !== 'Alt') return;
      if (k === 'Alt') return e.preventDefault(); // keeps Firefox from opening its menu bar
      if (k === 'Control') { if (!e.repeat && this.tool.key({ key: 'Control' })) again(); return; }
      if (k === 'Shift') { if (!e.repeat && this.infer.hold()) again(); return; }
      if (k === 'Enter') { e.preventDefault(); return this.tape.submit(); }
      if (k === 'Escape') {
        if (this.tape.text) return this.tape.clear();
        this.ui.closeMenus();
        this.tool.cancel();
        this.infer.lock = null;
        return again();
      }
      if (k === 'Backspace' && this.tape.text) { e.preventDefault(); return this.tape.back(); }
      if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return this.eraseSelection(); }
      const arrow = { ArrowRight: 0, ArrowLeft: 1, ArrowUp: 2 }[k];
      if (arrow !== undefined || k === 'ArrowDown') {
        e.preventDefault();
        if (k === 'ArrowDown') this.infer.lockEdge(); else this.infer.lockAxis(arrow);
        this.tool.locked?.();
        return again();
      }
      if (e.key.length !== 1) return;
      if (/[0-9.,;/*\-'"x]/.test(k) || this.tape.text) { e.preventDefault(); return this.tape.type(e.key); }
      if (e.shiftKey && k === 'z') return this.fit();
      if (k === 'g') return this.ui.run(e.shiftKey ? 'component' : 'group');
      if (k === '?') return this.ui.run('shortcuts');
      if (TOOL_KEYS[k] && !e.repeat) { e.preventDefault(); this.use(TOOL_KEYS[k]); }
    });
    addEventListener('keyup', (e) => {
      if (e.key === 'Shift' && this.infer.release()) again();
      if (e.key === 'Alt') e.preventDefault();
    });
    addEventListener('blur', () => this.infer.release());
  }

  /** A value typed on the tape. */
  typed(text) {
    try {
      const ok = this.tool.value(text);
      if (!ok) this.say(['line', 'rect', 'circle', 'polygon', 'arc', 'push', 'move', 'rotate', 'scale', 'offset', 'tape'].includes(this.toolId) ? 'Click to start first, then type the size.' : 'Pick a drawing tool first, then type a size.');
      return !!ok;
    } catch (err) { this.say(err.message); return false; }
    finally { this.refresh(); }
  }
}
Object.assign(App.prototype, Commands, Files);
export { add, dist, norm };
