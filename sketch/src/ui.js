// The interface around the 3D view: menus, tool list, side panels, the tape, messages.
import { icon, cursor } from './icons.js';
import { UNITS, formatLength, formatArea, formatVolume, parseLength } from './units.js';
import { LIBRARY, textureCanvas } from './textures.js';
import { newId } from './doc.js';
import { parsePlace, formatPlace } from './geo.js';
import { KEPT } from './shelf.js';

const when = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
const bytes = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1e6).toFixed(1)} MB`);

/** Build an element: h('button', { class: 'x', onclick }, 'text', child) */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'disabled', 'selected', 'open'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
const CTRL = MAC ? '⌘' : 'Ctrl+';

const TOOLS = [
  [['select', 'Select', 'Space'], ['eraser', 'Erase', 'E'], ['paint', 'Paint', 'B']],
  [['line', 'Line', 'L'], ['rect', 'Rectangle', 'R'], ['circle', 'Circle', 'C'], ['polygon', 'Polygon', 'N'], ['arc', 'Arc', 'A']],
  [['push', 'Push/Pull', 'P'], ['offset', 'Offset', 'F'], ['follow', 'Follow path', 'W']],
  [['move', 'Move', 'M'], ['rotate', 'Rotate', 'Q'], ['scale', 'Scale', 'S']],
  [['tape', 'Measure', 'T'], ['dim', 'Dimension', 'D']],
  [['orbit', 'Orbit', 'O'], ['pan', 'Pan', 'H'], ['zoom', 'Zoom', 'Z']],
];

/**
 * The measurement readout, drawn as a tape measure: the graduation at the mouth of the
 * case is the current length, so the blade runs as you draw. Typing replaces it.
 */
class Tape {
  constructor(app) {
    this.app = app;
    this.text = '';
    this.live = '';
    this.name = '';
    this.blade = h('canvas', { class: 'blade', 'aria-hidden': 'true' });
    this.label = h('span', { class: 'tape-label' });
    this.field = h('input', {
      class: 'tape-field', type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Measurement. Type a size and press Enter.', placeholder: '',
      oninput: () => { this.text = this.field.value; this.draw(); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); if (this.submit()) this.field.blur(); } if (e.key === 'Escape') { this.clear(); this.field.blur(); } },
      onfocus: () => { if (!this.text) this.field.value = ''; },
      onblur: () => this.draw(),
    });
    this.unit = h('select', { class: 'tape-case', 'aria-label': 'Units', title: 'Units', onchange: () => { app.settings.unit = this.unit.value; this.show('', ''); app.ui.all(); app.view.invalidate(); this.unit.blur(); } },
      Object.entries(UNITS).map(([k, u]) => h('option', { value: k }, u.name)));
    this.short = h('span', { class: 'tape-unit', 'aria-hidden': 'true' });
    this.el = h('div', { class: 'tape', role: 'group', 'aria-label': 'Measurement' }, this.blade, h('span', { class: 'hook', 'aria-hidden': 'true' }), this.label, this.field, h('span', { class: 'case' }, this.short, this.unit));
  }
  show(name, live) {
    if (name === this.name && live === this.live) return;
    this.name = name;
    this.live = live;
    this.draw();
  }
  type(ch) { this.text += ch; this.draw(); }
  back() { this.text = this.text.slice(0, -1); this.draw(); }
  clear() { this.text = ''; this.draw(); this.app.ui.hint(this.app.tool?.hint() || ''); }
  submit() {
    if (!this.text.trim()) return false;
    const ok = this.app.typed(this.text);
    if (ok) this.clear();
    else {
      this.el.classList.remove('no');
      void this.el.offsetWidth;
      this.el.classList.add('no');
    }
    return ok;
  }
  draw() {
    const { unit } = this.app.settings, focused = document.activeElement === this.field;
    this.label.textContent = this.name || 'Size';
    if (!focused) this.field.value = this.text || this.live;
    this.field.placeholder = this.live ? '' : 'Type while you draw';
    this.el.classList.toggle('typing', !!this.text);
    this.el.classList.toggle('out', !!(this.text || this.live));
    this.unit.value = unit;
    this.short.textContent = { m: 'm', cm: 'cm', mm: 'mm', ft: 'ft', in: 'in' }[unit];
    if (!this._q) this._q = requestAnimationFrame(() => { this._q = 0; this._ticks(); });
  }
  _ticks() {
    const c = this.blade, w = c.clientWidth, hh = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
    if (!w) return;
    if (c.width !== w * d) { c.width = w * d; c.height = hh * d; }
    const g = c.getContext('2d'), { unit } = this.app.settings;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, hh);
    const imperial = unit === 'ft' || unit === 'in', tick = imperial ? 0.0254 / 4 : unit === 'm' ? 0.01 : 0.001, big = imperial ? 4 : 10, gap = imperial ? 9 : 6;
    let v = parseLength((this.text || this.live).split(/[,;]/)[0] || '', unit);
    if (!isFinite(v)) v = 0;
    const at = Math.abs(v) / tick, ink = css('--tape-ink'), red = css('--tape-red');
    g.font = '600 11px "Barlow Condensed", sans-serif';
    g.textBaseline = 'top';
    for (let i = Math.floor(at); i >= 0; i--) {
      const x = w - 5 - (at - i) * gap;
      if (x < 6) break;
      const tall = i % big === 0, half = i % (big / 2) === 0;
      g.fillStyle = ink;
      g.fillRect(Math.round(x * d) / d, 0, tall ? 1.4 : 1, tall ? 13 : half ? 9 : 6);
      if (!tall) continue;
      const n = i / big, whole = imperial ? n % 12 === 0 : unit === 'm' && n % 10 === 0;
      const s = imperial ? (whole && n ? `${n / 12}ft` : String(n % 12)) : unit === 'm' ? String(+(n / 10).toFixed(1)) : unit === 'cm' ? String(n) : String(n * 10);
      g.fillStyle = whole ? red : ink;
      g.fillText(s, x + 3.5, 5);
    }
  }
}

export class UI {
  constructor(app, root) {
    this.app = app;
    this.root = root;
    this.inside = false;
    this.openPanels = { selection: true, materials: true, groups: false, tags: false, display: false };
    this._commands();
    this._build();
    addEventListener('click', (e) => { const b = e.target.closest?.('button'); if (b && e.detail) b.blur(); });
    addEventListener('pointerdown', (e) => { if (this.menu && !this.menu.contains(e.target) && !e.target.closest('.menubar')) this.closeMenus(); }, true);
  }

  // Commands: used by menus, the context menu and keyboard shortcuts ---------------------------

  _commands() {
    const a = this.app, st = () => a.settings.style, has = () => !a.doc.sel.empty, kids = () => a.doc.sel.kids.size > 0;
    const style = (k) => ({ run: () => a.setStyle(k, !st()[k]), on: () => !!st()[k] });
    this.cmds = {
      new: { label: 'New', run: () => a.fresh() },
      open: { label: 'Open…', keys: 'o', run: () => a.open() },
      save: { label: 'Save', keys: 's', run: () => a.save() },
      saveAs: { label: 'Save as…', keys: 'shift+s', run: () => a.save(true) },
      import: { label: 'Import KMZ or KML…', run: () => a.importFile() },
      kmz: { label: 'Export KMZ for Google Earth…', run: () => a.exportKMZ() },
      place: { label: 'Location on Earth…', run: () => a.setPlace() },
      cabin: { label: 'Example: cabin', run: () => a.example('cabin') },
      birdhouse: { label: 'Example: birdhouse', run: () => a.example('birdhouse') },
      stl: { label: 'Export STL for 3D printing', run: () => a.exportSTL() },
      obj: { label: 'Export OBJ', run: () => a.exportOBJ() },
      glb: { label: 'Export GLB with materials', run: () => a.exportGLB() },
      png: { label: 'Save picture of this view', run: () => a.exportPNG() },
      undo: { label: 'Undo', keys: 'z', run: () => a.undo(), can: () => a.doc.undoStack.length > 0 },
      redo: { label: 'Redo', keys: 'shift+z', also: 'y', run: () => a.redo(), can: () => a.doc.redoStack.length > 0 },
      cut: { label: 'Cut', keys: 'x', run: () => a.copy(true), can: has },
      copy: { label: 'Copy', keys: 'c', run: () => a.copy(), can: has },
      paste: { label: 'Paste', keys: 'v', run: () => a.paste(), can: () => !!a.clip },
      delete: { label: 'Delete', hint: 'Del', run: () => a.eraseSelection(), can: has },
      all: { label: 'Select all', keys: 'a', run: () => a.selectAll() },
      none: { label: 'Select none', keys: 'shift+a', run: () => a.selectNone(), can: has },
      connected: { label: 'Select everything connected', run: () => a.selectConnected(), can: () => a.doc.sel.edges.size + a.doc.sel.faces.size > 0 },
      group: { label: 'Make group', hint: 'G', run: () => a.group(), can: has },
      component: { label: 'Make component', hint: 'Shift+G', run: () => a.group(true), can: has },
      edit: { label: 'Edit inside', run: () => a.openGroup([...a.doc.sel.kids][0]), can: () => a.doc.sel.kids.size === 1 },
      leave: { label: 'Finish editing group', hint: 'Esc', run: () => a.closeGroup(), can: () => a.doc.path.length > 0 },
      explode: { label: 'Explode', run: () => a.explode(), can: kids },
      settle: { label: 'Set on the ground', run: () => a.settle(), can: () => a.doc.here.kids.length > 0 },
      unique: { label: 'Make unique', run: () => a.makeUnique(), can: () => [...a.doc.sel.kids].some((id) => a.doc.uses(a.doc.here.kid(id)?.def) > 1) },
      hide: { label: 'Hide', run: () => a.hideSelection(), can: has },
      unhide: { label: 'Unhide all here', run: () => a.unhideAll() },
      lock: { label: 'Lock', run: () => { const on = [...a.doc.sel.kids].every((id) => a.doc.here.kid(id).lock); a.setKids(on ? 'Unlock' : 'Lock', { lock: !on }); }, on: () => kids() && [...a.doc.sel.kids].every((id) => a.doc.here.kid(id).lock), can: kids },
      reverse: { label: 'Reverse faces', run: () => a.reverseFaces(), can: () => a.doc.sel.faces.size > 0 },
      orient: { label: 'Orient faces to match', run: () => a.orientFaces(), can: () => a.doc.sel.faces.size > 0 },
      intersect: { label: 'Intersect faces', run: () => a.intersect() },
      flipx: { label: 'Flip along red', run: () => a.flip(0), can: has },
      flipy: { label: 'Flip along green', run: () => a.flip(1), can: has },
      flipz: { label: 'Flip along blue', run: () => a.flip(2), can: has },
      join: { label: 'Join two solids', run: () => a.combine('union'), can: () => a.doc.sel.kids.size === 2 },
      cutaway: { label: 'Cut second solid out of first', run: () => a.combine('subtract'), can: () => a.doc.sel.kids.size === 2 },
      overlap: { label: 'Keep only the overlap', run: () => a.combine('intersect'), can: () => a.doc.sel.kids.size === 2 },
      noguides: { label: 'Delete guides', run: () => a.edit('Delete guides', (_, d) => { if (!d.guides.length) return false; d.guides = []; return true; }), can: () => a.doc.here.guides.length > 0 },
      fit: { label: 'Fit everything', hint: 'Shift+Z', run: () => a.fit() },
      fitsel: { label: 'Fit selection', run: () => a.fit(true, true), can: has },
      iso: { label: 'Angled view', run: () => a.cam.glide(a.cam.framing(a.bounds(), (125 * Math.PI) / 180, (-26 * Math.PI) / 180)) },
      top: { label: 'Top', run: () => a.look('top') },
      front: { label: 'Front', run: () => a.look('front') },
      right: { label: 'Right', run: () => a.look('right') },
      back: { label: 'Back', run: () => a.look('back') },
      left: { label: 'Left', run: () => a.look('left') },
      ortho: { label: 'Parallel projection', run: () => a.toggleOrtho(), on: () => a.cam.ortho },
      axes: { label: 'Axes', ...style('axes') },
      grid: { label: 'Mat grid', ...style('grid') },
      shadows: { label: 'Shadows', ...style('shadows') },
      xray: { label: 'See-through faces', ...style('xray') },
      names: { label: 'Tool names', run: () => { this.root.classList.toggle('compact'); a._size(); }, on: () => !this.root.classList.contains('compact') },
      panels: { label: 'Side panels', run: () => this.togglePanels(), on: () => !this.root.classList.contains('nopanels') },
      start: { label: 'Getting started', run: async () => this.welcome(true, await a.recall(), true) },
      recent: { label: 'Recent models…', run: () => this.recent() },
      about: { label: 'About Plinth', run: () => this.about() },
      shortcuts: { label: 'Keyboard and mouse', hint: '?', run: () => this.help() },
    };
    this.menus = {
      File: ['new', 'open', 'recent', 'save', 'saveAs', '-', 'import', 'place', '-', 'kmz', 'glb', 'obj', 'stl', 'png', '-', 'cabin', 'birdhouse'],
      Edit: ['undo', 'redo', '-', 'cut', 'copy', 'paste', 'delete', '-', 'all', 'none', 'connected', '-', 'group', 'component', 'explode', 'settle', '-', 'hide', 'unhide', '-', 'join', 'cutaway', 'overlap', 'intersect', '-', 'noguides'],
      View: ['fit', 'fitsel', '-', 'iso', 'top', 'front', 'right', 'back', 'left', 'ortho', '-', 'axes', 'grid', 'shadows', 'xray', '-', 'names', 'panels'],
      Help: ['start', 'shortcuts', '-', 'about'],
    };
  }
  shortcut(combo) { for (const [id, c] of Object.entries(this.cmds)) if (c.keys === combo || c.also === combo) return id; return null; }
  run(id) { const c = this.cmds[id]; this.closeMenus(); if (c && (!c.can || c.can())) c.run(); this.view(); }

  // Skeleton ------------------------------------------------------------------------------------

  _build() {
    const { app } = this;
    this.canvas = h('canvas', { class: 'gl' });
    this.overlay = h('canvas', { class: 'overlay' });
    this.tipEl = h('div', { class: 'tip', role: 'status', hidden: true });
    this.toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    this.crumb = h('div', { class: 'crumb over', hidden: true });
    this.viewBar = h('div', { class: 'views over', role: 'toolbar', 'aria-label': 'Views' });
    this.card = h('section', { class: 'start over', hidden: true, 'aria-label': 'Getting started' });
    this.stage = h('div', { class: 'stage', tabindex: '-1' }, this.canvas, this.overlay, this.viewBar, this.crumb, this.card, this.tipEl, this.toasts);
    this.tape = new Tape(app);
    this.hintEl = h('p', { class: 'hint' });
    this.nameEl = h('input', { class: 'docname', 'aria-label': 'Model name', spellcheck: 'false', onchange: () => { app.name = this.nameEl.value.trim() || 'Untitled'; app.doc.changed = true; app.handle = null; this.title(); }, onkeydown: (e) => { if (e.key === 'Enter') this.nameEl.blur(); } });
    this.dot = h('span', { class: 'dot', title: 'Changes not saved to a file yet', hidden: true });
    const act = (id, ic) => h('button', { class: 'iconbtn', type: 'button', title: `${this.cmds[id].label}${this._keys(this.cmds[id]) ? ` (${this._keys(this.cmds[id])})` : ''}`, 'aria-label': this.cmds[id].label, onclick: () => this.run(id), html: icon(ic) });
    this.undoBtn = act('undo', 'undo');
    this.redoBtn = act('redo', 'redo');
    this.panelBtn = act('panels', 'panel');
    this.bar = h('nav', { class: 'menubar', 'aria-label': 'Main menu' }, Object.keys(this.menus).map((m) => h('button', {
      type: 'button', class: 'menubtn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-menu': m,
      onclick: (e) => (this.menuFor === m ? this.closeMenus() : this._openMenu(m, e.currentTarget)),
      onpointerenter: (e) => { if (this.menuFor && this.menuFor !== m && e.pointerType === 'mouse') this._openMenu(m, e.currentTarget); },
    }, m)));
    const mark = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="var(--ink)" d="M12 11.6 22 16v2.6L12 23 2 18.6V16z"/><path fill="var(--tape)" d="M12 1.4 18 4v7.8l-6 2.7-6-2.7V4z"/><path fill="var(--ink)" fill-opacity=".34" d="M12 6.7 18 4v7.8l-6 2.7z"/><path fill="var(--ink)" fill-opacity=".14" d="M12 6.7 6 4v7.8l6 2.7z"/></svg>';
    const head = h('header', { class: 'top' },
      h('span', { class: 'brand', html: mark + '<b>Plinth</b>' }), this.bar,
      h('div', { class: 'doc' }, this.nameEl, this.dot),
      h('div', { class: 'acts' }, this.undoBtn, this.redoBtn, h('button', { class: 'btn', type: 'button', onclick: () => this.run('save') }, 'Save'), this.panelBtn));
    this.toolEls = {};
    const tools = h('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical' }, TOOLS.map((g) => h('div', { class: 'toolgroup' }, g.map(([id, name, key]) => (this.toolEls[id] = h('button', {
      type: 'button', class: 'tool', title: `${name} (${key})`, 'aria-pressed': 'false', onclick: () => { if (app.toolId !== id) app.use(id); },
      // Browsers drop the click when a tap follows a swipe closely, so quick taps count too.
      onpointerdown: (e) => { this._tap = [e.clientX, e.clientY]; }, onpointerup: (e) => { if (e.pointerType === 'touch' && this._tap && Math.hypot(e.clientX - this._tap[0], e.clientY - this._tap[1]) < 8 && app.toolId !== id) app.use(id); },
      html: `${icon(id, 22)}<span class="toolname">${name}</span><kbd>${key}</kbd>`,
    }))))));
    this.panelEls = {};
    const side = h('aside', { class: 'side', 'aria-label': 'Panels' }, [['selection', 'Selection'], ['materials', 'Materials'], ['groups', 'Groups'], ['tags', 'Tags'], ['display', 'Display']].map(([id, name]) => {
      const body = h('div', { class: 'panelbody', id: `p-${id}`, hidden: !this.openPanels[id] });
      const btn = h('button', { type: 'button', class: 'panelhead', 'aria-expanded': String(this.openPanels[id]), 'aria-controls': `p-${id}`, onclick: () => {
        const on = (this.openPanels[id] = !this.openPanels[id]);
        body.hidden = !on;
        btn.setAttribute('aria-expanded', String(on));
        if (on) this[id]();
      } }, h('span', {}, name), h('span', { class: 'chev', html: icon('down', 16) }));
      this.panelEls[id] = body;
      return h('section', { class: 'panel' }, h('h2', {}, btn), body);
    }));
    this.root.replaceChildren(head, tools, this.stage, side, h('footer', { class: 'foot' }, this.hintEl, this.tape.el));
    if (innerWidth < 1120) this.root.classList.add('compact');
    if (innerWidth < 860) this.root.classList.add('nopanels');
    this.tape.show('', '');
    this.tape.draw();
  }

  _keys(c) { return c.keys ? CTRL + c.keys.replace('shift+', MAC ? '⇧' : 'Shift+').replace(/(.)$/, (x) => x.toUpperCase()) : c.hint || ''; }

  togglePanels() { this.root.classList.toggle('nopanels'); this.app._size(); this.view(); }

  // Menus -----------------------------------------------------------------------------------------

  _menu(items, x, y, right = false) {
    this.closeMenus();
    const rows = [], el = h('div', { class: 'menu', role: 'menu' });
    let gap = false;
    for (const id of items) {
      if (id === '-') { gap = rows.length > 0; continue; }
      const c = this.cmds[id], off = c.can && !c.can();
      if (gap) { el.append(h('hr')); gap = false; }
      const b = h('button', { type: 'button', role: c.on ? 'menuitemcheckbox' : 'menuitem', 'aria-checked': c.on ? String(!!c.on()) : null, disabled: off, onclick: () => this.run(id) }, h('span', { class: 'check' }, c.on && c.on() ? '✓' : ''), h('span', {}, c.label), h('kbd', {}, this._keys(c)));
      rows.push(b);
      el.append(b);
    }
    el.addEventListener('keydown', (e) => {
      const live = rows.filter((r) => !r.disabled), i = live.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') live[(i + 1) % live.length]?.focus();
      else if (e.key === 'ArrowUp') live[(i - 1 + live.length) % live.length]?.focus();
      else if (e.key === 'Escape') { const m = this.menuBtn; this.closeMenus(); m?.focus(); }
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && this.menuFor) {
        const names = Object.keys(this.menus), n = names[(names.indexOf(this.menuFor) + (e.key === 'ArrowRight' ? 1 : -1) + names.length) % names.length];
        this._openMenu(n, this.bar.querySelector(`[data-menu="${n}"]`));
      } else return;
      e.preventDefault();
    });
    this.root.append(el);
    const r = el.getBoundingClientRect();
    el.style.left = Math.max(6, Math.min(right ? x - r.width : x, innerWidth - r.width - 6)) + 'px';
    el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
    this.menu = el;
    return rows;
  }
  _openMenu(name, btn) {
    const r = btn.getBoundingClientRect(), rows = this._menu(this.menus[name], r.left, r.bottom + 2);
    this.menuFor = name;
    this.menuBtn = btn;
    btn.setAttribute('aria-expanded', 'true');
    rows.find((b) => !b.disabled)?.focus({ preventScroll: true });
  }
  closeMenus() {
    this.menu?.remove();
    this.menu = this.menuFor = null;
    this.menuBtn?.setAttribute('aria-expanded', 'false');
    this.menuBtn = null;
  }

  context(e) {
    const { app } = this, w = app.under(e.x, e.y), { sel } = app.doc;
    if (w && !w.outside && !sel.has(w.ref)) { sel.set(w.ref); app.selected(); }
    const r = this.stage.getBoundingClientRect(), many = sel.size, kids = sel.kids.size, raw = sel.edges.size + sel.faces.size;
    let items;
    if (!w || w.outside || !many) items = ['paste', 'all', '-', 'leave', 'unhide', '-', 'fit', 'iso', 'top', 'front', 'right'];
    else items = [...(kids === 1 && many === 1 ? ['edit'] : []), 'delete', 'hide', '-', 'cut', 'copy', '-', 'group', 'component', ...(kids ? ['explode', 'unique', 'lock'] : []), ...(kids === 2 && many === 2 ? ['-', 'join', 'cutaway', 'overlap'] : []), ...(raw ? ['-', 'connected', 'intersect'] : []), ...(sel.faces.size ? ['reverse', 'orient'] : []), '-', 'flipx', 'flipy', 'flipz', '-', 'fitsel'];
    this._menu(items, r.left + e.x, r.top + e.y);
  }

  // Refreshing ---------------------------------------------------------------------------------------

  all() { this.title(); this.selection(); this.materials(); this.groups(); this.tags(); this.display(); this.view(); this.tape.draw(); }
  title() {
    this.nameEl.value = this.app.name;
    this.dot.hidden = !this.app.doc.changed;
    document.title = `${this.app.name} – Plinth`;
    this.undoBtn.disabled = !this.cmds.undo.can();
    this.redoBtn.disabled = !this.cmds.redo.can();
  }
  tool(id) {
    for (const [k, b] of Object.entries(this.toolEls)) b.setAttribute('aria-pressed', String(k === id));
    this.toolEls[id]?.scrollIntoView?.({ block: 'nearest' });
    this.stage.style.cursor = cursor(id, css('--vp-edge'), css('--vp-halo'), css('--tape'));
  }
  hint(text) { if (this.hintEl.textContent !== text) this.hintEl.textContent = text; }
  tip(text, x, y) {
    const t = this.tipEl;
    if (!text) { t.hidden = true; return; }
    t.textContent = text;
    t.hidden = false;
    const w = this.stage.clientWidth;
    t.style.transform = `translate(${Math.round(x + 18 + t.offsetWidth > w ? x - 14 - t.offsetWidth : x + 18)}px, ${Math.round(Math.max(4, y - 30))}px)`;
  }
  toast(text) {
    const t = h('p', { class: 'toast' }, text);
    this.toasts.replaceChildren(t);
    clearTimeout(this._toast);
    this._toast = setTimeout(() => t.remove(), 2400 + text.length * 50);
  }

  view() {
    const { app } = this, b = (id, text) => h('button', { type: 'button', class: 'viewbtn', title: this.cmds[id].label, 'aria-pressed': this.cmds[id].on ? String(!!this.cmds[id].on()) : null, onclick: () => this.run(id) }, text);
    this.viewBar.replaceChildren(b('iso', 'Angle'), b('top', 'Top'), b('front', 'Front'), b('right', 'Right'), b('ortho', 'Parallel'), h('button', { type: 'button', class: 'viewbtn', title: 'Fit everything (Shift+Z)', 'aria-label': 'Fit everything', onclick: () => this.run('fit'), html: icon('fit', 18) }));
    this.panelBtn.setAttribute('aria-pressed', String(!this.root.classList.contains('nopanels')));
    if (this.openPanels.display) this.display();
    void app;
  }

  // Panels ----------------------------------------------------------------------------------------------

  _row(name, value) { return h('div', { class: 'row' }, h('span', { class: 'k' }, name), h('span', { class: 'v' }, value)); }
  _check(label, on, fn, title) { return h('label', { class: 'check-row', title }, h('input', { type: 'checkbox', checked: on, onchange: (e) => fn(e.target.checked) }), h('span', {}, label)); }
  _btn(label, fn, off = false) { return h('button', { type: 'button', class: 'btn small', disabled: off, onclick: fn }, label); }
  _cmdBtn(id, label) { return this._btn(label || this.cmds[id].label, () => this.run(id), this.cmds[id].can && !this.cmds[id].can()); }

  selection() {
    const { app } = this, { doc, settings } = app, u = settings.unit, el = this.panelEls.selection, d = app.describe();
    this.crumb.hidden = !doc.path.length;
    if (doc.path.length) {
      let at = doc.root;
      const names = doc.path.map((id) => { const k = at.kid(id); at = doc.defs.get(k.def); return at.name; });
      this.crumb.replaceChildren(h('span', {}, 'Editing ', h('b', {}, names.join(' / '))), h('button', { type: 'button', class: 'btn small', onclick: () => this.run('leave') }, 'Done'));
    }
    if (!this.openPanels.selection) return;
    const out = [];
    if (!d.n) {
      out.push(h('p', { class: 'muted' }, 'Nothing selected. Click part of the model to see its size.'),
        this._check('Round sizes while drawing', settings.round, (v) => { settings.round = v; }, 'Drawn lengths land on tidy numbers for the current zoom'));
      const m = doc.here.mesh;
      if (m.E.size || doc.here.kids.length) out.push(this._row('Faces', String(m.F.size)), this._row('Edges', String(m.E.size)), this._row('Groups', String(doc.here.kids.length)));
      if (doc.geo) out.push(this._row('Location', h('button', { type: 'button', class: 'link', title: 'Change the location', onclick: () => this.run('place') }, formatPlace(doc.geo))));
    } else if (d.kids.length === 1 && d.n === 1) {
      const k = d.kids[0], g = d.def.group;
      out.push(
        h('label', { class: 'field' }, h('span', {}, g ? 'Group' : 'Component'), h('input', { type: 'text', value: d.def.name, spellcheck: 'false', onchange: (e) => app.rename(k.id, e.target.value.trim() || d.def.name) })),
        this._row('Size', d.size.map((v) => formatLength(v, u)).join(' × ')),
        d.volume !== undefined ? this._row('Solid volume', formatVolume(d.volume, u)) : this._row('Solid', d.def.kids.length ? 'Contains groups' : 'No, it has gaps or loose edges'),
        d.copies > 1 ? this._row('Copies', String(d.copies)) : null,
        doc.tags.size ? h('label', { class: 'field' }, h('span', {}, 'Tag'), h('select', { onchange: (e) => app.setKids('Tag', { tag: +e.target.value }) }, h('option', { value: '0' }, 'No tag'), [...doc.tags.values()].map((t) => h('option', { value: String(t.id), selected: k.tag === t.id }, t.name)))) : null,
        h('div', { class: 'btns' }, this._cmdBtn('edit'), this._cmdBtn('explode'), d.copies > 1 ? this._cmdBtn('unique') : null, this._btn(k.lock ? 'Unlock' : 'Lock', () => this.run('lock')), this._cmdBtn('hide')));
    } else {
      const parts = [];
      const say = (n, one, many) => n && parts.push(`${n} ${n === 1 ? one : many}`);
      if (d.curve && d.n === d.edges.length) parts.push(d.curve.kind === 'arc' ? 'Arc' : 'Circle');
      else { say(d.faces.length, 'face', 'faces'); say(d.edges.length, 'edge', 'edges'); say(d.kids.length, 'group', 'groups'); say(doc.sel.guides.size, 'guide', 'guides'); say(doc.sel.dims.size, 'dimension', 'dimensions'); }
      out.push(h('p', { class: 'lead' }, parts.join(', ')));
      if (d.curve && d.n === d.edges.length) out.push(this._row('Radius', formatLength(d.curve.radius, u)), this._row('Segments', String(d.curve.sides)));
      if (d.edges.length && !(d.faces.length && d.n > 1 && d.edges.length > 1)) out.push(this._row(d.edges.length > 1 ? 'Total length' : 'Length', formatLength(d.length, u)));
      if (d.faces.length) out.push(this._row(d.faces.length > 1 ? 'Total area' : 'Area', formatArea(d.area, u)));
      if (d.faces.length === 1) {
        const f = d.faces[0], chip = (id) => { const m = doc.mats.get(id); return h('span', { class: 'chip' }, this._swatch(m, 16), m ? m.name : 'Default'); };
        out.push(this._row('Front', chip(f.mat)), this._row('Back', chip(f.back)));
      }
      const two = d.edges.filter((e) => e.f.size === 2);
      if (d.edges.length && !d.faces.length && two.length) out.push(this._check('Smooth', two.every((e) => e.soft), (v) => app.soften(two.map((e) => e.id), v), 'Hide the edge and blend the faces beside it'));
      if (d.edges.length + d.faces.length > 2 || d.faces.length > 1) {
        const lab = h('output', {}, `${this.smooth ?? 30}°`);
        out.push(h('label', { class: 'field slider' }, h('span', {}, 'Smooth edges up to ', lab), h('input', { type: 'range', min: '0', max: '90', value: String(this.smooth ?? 30), oninput: (e) => { this.smooth = +e.target.value; lab.textContent = `${this.smooth}°`; }, onchange: () => app.smoothSelection(this.smooth) })));
      }
      if (d.kids.length === 2 && d.n === 2) out.push(h('div', { class: 'btns' }, this._cmdBtn('join', 'Join'), this._cmdBtn('cutaway', 'Cut second from first'), this._cmdBtn('overlap', 'Overlap')));
      out.push(h('div', { class: 'btns' }, this._cmdBtn('group'), this._cmdBtn('component'), d.faces.length ? this._cmdBtn('reverse') : null));
    }
    el.replaceChildren(...out.filter(Boolean));
  }

  _swatch(m, size) {
    const c = h('canvas', { class: 'sw', width: String(size * 2), height: String(size * 2), style: `width:${size}px;height:${size}px` }), g = c.getContext('2d');
    if (!m) { g.fillStyle = css('--vp-front'); g.fillRect(0, 0, size * 2, size * 2); g.fillStyle = css('--vp-back'); g.beginPath(); g.moveTo(0, size * 2); g.lineTo(size * 2, 0); g.lineTo(size * 2, size * 2); g.fill(); return c; }
    if ((m.alpha ?? 1) < 1) { g.fillStyle = '#fff'; g.fillRect(0, 0, size * 2, size * 2); g.fillStyle = '#9aa'; g.fillRect(0, 0, size, size); g.fillRect(size, size, size, size); }
    g.globalAlpha = m.alpha ?? 1;
    g.fillStyle = m.color;
    g.fillRect(0, 0, size * 2, size * 2);
    if (m.img) { const t = textureCanvas(m); if (t) g.drawImage(t, 0, 0, size * 2, size * 2); }
    if (m.tex) {
      const put = () => { const t = textureCanvas(m), n = size > 20 ? 300 : 160; g.drawImage(t, 0, 0, n, n, 0, 0, size * 2, size * 2); };
      if (this.warm) put(); else (this.cold ||= []).push(put);
    }
    return c;
  }

  materials() {
    const { app } = this, el = this.panelEls.materials;
    if (!this.openPanels.materials) return;
    const cur = app.material, same = (m) => (cur ? cur.id === m.id || (cur.key && cur.key === m.key) : false);
    const tile = (m, on) => h('button', { type: 'button', class: 'tile', title: m ? m.name : 'Default (remove material)', 'aria-label': m ? m.name : 'Default', 'aria-pressed': String(on), onclick: () => app.chooseMaterial(m) }, this._swatch(m, 38));
    const used = [...app.doc.mats.values()], keep = el.scrollTop;
    const out = [h('div', { class: 'current' }, this._swatch(cur, 44), h('div', {}, h('b', {}, cur ? cur.name : 'Default'), h('span', { class: 'muted' }, app.doc.sel.faces.size || app.doc.sel.kids.size ? 'Pick one to paint the selection' : 'Pick one, then click faces')))];
    if (cur?.id) {
      const change = (f) => app.edit('Change material', () => { const m = { ...app.doc.mats.get(cur.id), ...f }; app.doc.mats.set(m.id, m); app.material = m; });
      out.push(h('div', { class: 'tweak' }, cur.img ? null : h('label', {}, 'Color', h('input', { type: 'color', value: cur.color, onchange: (e) => change({ color: e.target.value }) })), h('label', { class: 'grow' }, 'Opacity', h('input', { type: 'range', min: '10', max: '100', value: String(Math.round((cur.alpha ?? 1) * 100)), onchange: (e) => change({ alpha: +e.target.value / 100 }) }))));
    }
    const block = (name, list) => [h('h3', {}, name), h('div', { class: 'tiles' }, list)];
    out.push(...block('In this model', [tile(null, !cur), ...used.map((m) => tile(m, same(m)))]));
    for (const [name, list] of LIBRARY) out.push(...block(name, list.map((m) => tile(m, same(m) && !cur.id))));
    const pick = h('input', { type: 'color', value: '#b5623c', 'aria-label': 'New color' });
    out.push(h('div', { class: 'newcolor' }, pick, this._btn('Add this color', () => app.chooseMaterial({ name: pick.value.toUpperCase(), color: pick.value, size: [1, 1] }))));
    el.replaceChildren(...out);
    el.scrollTop = keep;
    if (!this.warm) setTimeout(() => { this.warm = true; for (const f of this.cold || []) f(); this.cold = null; }, 60);
  }

  groups() {
    const { app } = this, { doc } = app, el = this.panelEls.groups;
    if (!this.openPanels.groups) return;
    const rows = [];
    const go = (def, path, depth) => {
      for (const k of def.kids) {
        if (rows.length > 400) return;
        const d = doc.defs.get(k.def), here = path.join() === doc.path.join(), on = here && doc.sel.kids.has(k.id), open = doc.path[path.length] === k.id && path.every((id, i) => doc.path[i] === id);
        rows.push(h('li', { class: `leaf${on ? ' on' : ''}${k.hide ? ' dim' : ''}`, style: `--d:${depth}` },
          h('button', { type: 'button', class: 'leafname', title: 'Click to select, double-click to edit', onclick: (e) => {
            while (doc.path.length && !(doc.path.every((id, i) => path[i] === id))) doc.leave();
            if (doc.path.join() !== path.join()) { while (doc.path.length) doc.leave(); for (const id of path) doc.enter(id); }
            if (e.detail > 1) return app.openGroup(k.id);
            if (e.shiftKey) doc.sel.toggle({ kids: [k.id] }); else doc.sel.set({ kids: [k.id] });
            app.selected();
            this.groups();
          } }, open ? h('b', {}, d.name) : d.name),
          k.lock ? h('span', { class: 'mini', title: 'Locked', html: icon('lock', 14) }) : null,
          h('button', { type: 'button', class: 'mini', 'aria-label': k.hide ? `Show ${d.name}` : `Hide ${d.name}`, 'aria-pressed': String(!k.hide), title: k.hide ? 'Show' : 'Hide', onclick: () => { app.edit(k.hide ? 'Show' : 'Hide', () => { def.kids.find((x) => x.id === k.id).hide = !k.hide; doc.touch(def); }); }, html: icon(k.hide ? 'eyeoff' : 'eye', 16) })));
        if (d.kids.length) go(d, [...path, k.id], depth + 1);
      }
    };
    go(doc.root, [], 0);
    const comps = [...doc.defs.values()].filter((d) => !d.group && d !== doc.root);
    el.replaceChildren(
      rows.length ? h('ul', { class: 'tree' }, rows) : h('p', { class: 'muted' }, 'No groups yet. Select some geometry and press G to keep it separate from the rest.'),
      ...(comps.length ? [h('h3', {}, 'Components'), h('ul', { class: 'tree' }, comps.map((d) => h('li', { class: 'leaf' }, h('span', { class: 'leafname' }, `${d.name} (${doc.uses(d.id)})`), this._btn('Place', () => app.tools.place.start({ def: d.id })))))] : []));
  }

  tags() {
    const { app } = this, { doc } = app, el = this.panelEls.tags;
    if (!this.openPanels.tags) return;
    const set = (t, f, name) => app.edit(name, () => { doc.tags.set(t.id, { ...t, ...f }); });
    el.replaceChildren(
      doc.tags.size ? h('ul', { class: 'tree' }, [...doc.tags.values()].map((t) => h('li', { class: `leaf${t.hide ? ' dim' : ''}` },
        h('input', { type: 'text', class: 'leafedit', value: t.name, 'aria-label': 'Tag name', onchange: (e) => set(t, { name: e.target.value.trim() || t.name }, 'Rename tag') }),
        h('button', { type: 'button', class: 'mini', 'aria-label': t.hide ? `Show ${t.name}` : `Hide ${t.name}`, 'aria-pressed': String(!t.hide), onclick: () => set(t, { hide: !t.hide }, t.hide ? 'Show tag' : 'Hide tag'), html: icon(t.hide ? 'eyeoff' : 'eye', 16) }),
        h('button', { type: 'button', class: 'mini', 'aria-label': `Delete tag ${t.name}`, onclick: () => app.edit('Delete tag', () => { doc.tags.delete(t.id); for (const d of doc.defs.values()) for (const k of d.kids) if (k.tag === t.id) { k.tag = 0; doc.touch(d); } }), html: icon('trash', 16) })))) : h('p', { class: 'muted' }, 'Tags let you show and hide many groups at once.'),
      h('div', { class: 'btns' },
        this._btn('Add tag', () => app.edit('Add tag', () => { let n = 1; while ([...doc.tags.values()].some((t) => t.name === `Tag ${n}`)) n++; const id = newId(); doc.tags.set(id, { id, name: `Tag ${n}`, hide: false }); if (doc.sel.kids.size) for (const k of doc.sel.kids) doc.here.kid(k).tag = id; }))));
  }

  display() {
    const { app } = this, st = app.settings.style, el = this.panelEls.display;
    if (!this.openPanels.display) return;
    const face = (v, name) => h('label', { class: 'pill' }, h('input', { type: 'radio', name: 'faces', checked: st.faces === v, onchange: () => app.setStyle('faces', v) }), h('span', {}, name));
    const slide = (name, k, min, max, step, text) => { const lab = h('output', {}, text(st[k])); return h('label', { class: 'field slider' }, h('span', {}, name, ' ', lab), h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(st[k]), disabled: !st.shadows, oninput: (e) => { st[k] = +e.target.value; lab.textContent = text(st[k]); app.view.invalidate(); } })); };
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const c = (k, label, title) => this._check(label, !!st[k], (v) => app.setStyle(k, v), title);
    el.replaceChildren(
      h('h3', {}, 'Faces'),
      h('div', { class: 'pills', role: 'radiogroup', 'aria-label': 'Faces' }, face('textured', 'Textures'), face('shaded', 'Colors'), face('plain', 'Plain'), face('hidden', 'Line drawing'), face('wire', 'Wireframe')),
      c('xray', 'See-through faces'),
      h('h3', {}, 'Lines'),
      c('edges', 'Edges'), c('profiles', 'Heavier outlines'), c('backEdges', 'Dashed hidden edges'), c('extend', 'Overshoot corners', 'Lines run slightly past corners, like a hand drawing'),
      h('h3', {}, 'Ground'),
      c('axes', 'Axes'), c('grid', 'Mat grid'),
      h('h3', {}, 'Sun'),
      c('shadows', 'Shadows'),
      slide('Time', 'hour', 5, 20, 0.25, (v) => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`),
      slide('Month', 'month', 1, 12, 1, (v) => months[v - 1]));
  }

  // Getting started, help, questions ------------------------------------------------------------------------

  welcome(on, items = [], asked = false) {
    const { app } = this, [last] = items;
    if (on && !asked && (app.doc.root.mesh.E.size || app.doc.root.kids.length)) on = false;
    this.card.hidden = !on;
    if (!on) return;
    this.card.replaceChildren(...[
      h('button', { type: 'button', class: 'iconbtn x', 'aria-label': 'Close', onclick: () => this.welcome(false), html: icon('close', 16) }),
      h('h2', {}, 'Draw it flat, then pull it up'),
      h('ol', {},
        h('li', {}, h('kbd', {}, 'R'), ' Click two corners on the mat to draw a rectangle.'),
        h('li', {}, h('kbd', {}, 'P'), ' Click the rectangle and pull it into a box.'),
        h('li', {}, h('kbd', {}, '2.4'), ' Type a number and press Enter to set the exact size.')),
      h('p', { class: 'muted' }, 'Right-drag to look around. Scroll to zoom.'),
      last ? h('div', { class: 'resume' }, h('span', {}, `Last time: ${last.name || 'Untitled'}, ${when(last.at)}`), h('div', { class: 'btns' }, this._btn('Pick up where you left off', () => app.pickUp(last)), items.length > 1 ? this._btn('Recent models', () => this.recent(items)) : null)) : null,
      h('div', { class: 'btns' }, h('button', { type: 'button', class: 'btn main', onclick: () => { this.welcome(false); app.use('rect'); } }, 'Draw a rectangle'), this._btn('Open the cabin', () => app.example('cabin')), this._btn('Open the birdhouse', () => app.example('birdhouse')))].filter(Boolean));
  }

  /** The models kept in this browser. */
  async recent(items) {
    const { app } = this, list = h('div', { class: 'shelf' });
    items ||= await app.recall();
    const d = this._dialog('recent', h('h2', {}, 'Recent models'), h('p', { class: 'muted' }, `Plinth keeps your last ${KEPT} models in this browser, on this computer. Clearing your browsing data removes them, so save anything you care about to a file.`), list,
      h('div', { class: 'btns end' }, h('button', { type: 'button', class: 'btn main', onclick: () => d.close() }, 'Close')));
    const fill = () => list.replaceChildren(...(items.length ? items.map((it) => h('div', { class: 'kept' }, h('span', {}, h('b', {}, it.name || 'Untitled'), h('small', {}, [it.id === app.slot && app._shelved === app.doc.root ? 'open now' : when(it.at), it.size ? bytes(it.size) : ''].filter(Boolean).join(', '))),
      this._btn('Open', async () => { if (!(await app.okToReplace())) return; d.close(); app.pickUp(it); }), this._btn('Remove', async () => { await app.shelf.drop(it.id); items = items.filter((x) => x !== it); fill(); }))) : [h('p', {}, app.keeps ? 'Nothing here yet. Draw something and it will be kept.' : "This browser isn't letting Plinth keep anything. Private windows often don't.")]));
    fill();
  }
  about() {
    const notes = document.getElementById('notices')?.textContent.trim();
    const d = this._dialog('about', h('h2', {}, `Plinth ${typeof VERSION === 'string' ? VERSION : ''}`), h('p', {}, 'A push/pull 3D modeler that runs in your browser. Your models stay on this computer: nothing is uploaded, and there is no account or tracking.'),
      notes ? h('details', {}, h('summary', {}, 'Built with three.js, fflate, earcut and Barlow'), h('pre', { tabindex: '0' }, notes)) : null, h('div', { class: 'btns end' }, h('button', { type: 'button', class: 'btn main', onclick: () => d.close() }, 'Close')));
  }

  _dialog(cls, ...kids) {
    const d = h('dialog', { class: cls }, ...kids);
    d.addEventListener('close', () => d.remove());
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    this.root.append(d);
    d.showModal();
    return d;
  }
  confirm(title, text, yes, no = 'Keep working') {
    return new Promise((done) => {
      let ok = false;
      const d = this._dialog('ask', h('h2', {}, title), h('p', {}, text), h('div', { class: 'btns end' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, no), h('button', { type: 'button', class: 'btn main', onclick: () => { ok = true; d.close(); } }, yes)));
      d.addEventListener('close', () => done(ok));
    });
  }
  /** Ask where the model stands and, for an export, what will open the file. */
  earth(exporting) {
    const { app } = this, g = app.doc.geo, u = app.settings.unit;
    return new Promise((done) => {
      let out = null;
      const err = h('p', { class: 'err', role: 'alert', hidden: true });
      const place = h('input', { type: 'text', value: g ? formatPlace(g) : '', placeholder: '41.788600, -87.598700', spellcheck: 'false', autocomplete: 'off', 'aria-describedby': 'place-help' });
      const turn = h('input', { type: 'number', step: 'any', value: String(+(g?.heading || 0).toFixed(3)) }), high = h('input', { type: 'text', value: formatLength(g?.alt || 0, u) });
      const pick = (v, name, note) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'kmzkind', value: v, checked: (this.kmzKind || 'model') === v, onchange: () => { this.kmzKind = v; } }), h('span', {}, h('b', {}, name), h('small', {}, note)));
      const lines = h('input', { type: 'checkbox', checked: this.kmzEdges ?? true, onchange: (e) => { this.kmzEdges = e.target.checked; } });
      const fail = (text, el) => { err.textContent = text; err.hidden = false; el.focus(); };
      const go = () => {
        const p = parsePlace(place.value), a = parseLength(high.value, u), t = parseFloat(turn.value || '0');
        if (!p) return fail(place.value.trim() ? "That doesn't read as a place. Paste latitude and longitude, like 41.7886, -87.5987, or a Google Maps link." : 'Enter where the model stands first.', place);
        if (!isFinite(t)) return fail('The direction should be a number of degrees, like 30.', turn);
        if (!isFinite(a)) return fail(`Can't read "${high.value}" as a height.`, high);
        out = { geo: { ...p, alt: a, heading: ((t % 360) + 360) % 360 }, kind: this.kmzKind || 'model', edges: this.kmzEdges ?? true };
        d.close();
      };
      const d = this._dialog('earth', h('h2', {}, exporting ? 'Export KMZ for Google Earth' : 'Location on Earth'),
        exporting ? h('fieldset', {}, h('legend', {}, 'What will you open it with?'),
          pick('model', 'Google Earth Pro, SketchUp or another 3D program', 'A 3D model with its textures.'),
          pick('shapes', 'Google Earth in a browser or on a phone', "Colored shapes without textures. This version of Earth can't show the 3D model inside a KMZ.")) : null,
        h('label', { class: 'field' }, h('span', {}, 'Latitude and longitude'), place, h('small', { id: 'place-help' }, 'In Google Maps, right-click the spot and click the numbers to copy them. A Maps link works too.')),
        h('div', { class: 'two' }, h('label', { class: 'field' }, h('span', {}, 'Green axis points to'), h('span', { class: 'deg' }, turn, '°'), h('small', {}, '0 is north, 90 is east')), h('label', { class: 'field' }, h('span', {}, 'Height above ground'), high)),
        exporting ? h('label', { class: 'check-row' }, lines, h('span', {}, 'Include edges as lines')) : null, err,
        h('div', { class: 'btns end' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { type: 'button', class: 'btn main', onclick: go }, exporting ? 'Export KMZ' : 'Set location')));
      d.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); go(); } });
      d.addEventListener('close', () => done(out));
      place.focus();
      place.select();
    });
  }
  help() {
    const list = (rows) => h('dl', {}, rows.map(([k, t]) => h('div', {}, h('dt', {}, k.split(' ').map((x) => h('kbd', {}, x.replace(/_/g, ' ')))), h('dd', {}, t))));
    const d = this._dialog('help', h('h2', {}, 'Keyboard and mouse'), h('div', { class: 'cols' },
      h('section', {}, h('h3', {}, 'Looking around'), list([['Right_drag', 'Orbit'], ['Shift Right_drag', 'Pan'], ['Scroll', 'Zoom to the pointer'], ['Shift Z', 'Fit everything']]),
        h('h3', {}, 'Tools'), list(TOOLS.flat().map(([, n, k]) => [k, n]))),
      h('section', {}, h('h3', {}, 'While drawing'), list([['→', 'Lock to the red axis'], ['←', 'Lock to the green axis'], ['↑', 'Lock to the blue axis'], ['↓', 'Lock parallel to the last edge you touched'], ['Shift', 'Hold the current direction'], ['Ctrl', 'Copy (Move, Rotate), or keep the outline (Push/Pull)'], ['Esc', 'Step back']]),
        h('h3', {}, 'Typing sizes'), list([['3.2 Enter', 'A length in the current unit'], ['8\'_2" Enter', 'Feet and inches work in any unit'], ['3,2 Enter', 'Both sides of a rectangle'], ['48s Enter', 'Number of sides in a circle or polygon'], ['x5 Enter', 'After a copy: make five of them'], ['/5 Enter', 'After a copy: space five in between']]),
        h('h3', {}, 'Editing'), list([['G', 'Make group'], ['Shift G', 'Make component'], [CTRL.replace('+', '') + ' Z', 'Undo'], ['Del', 'Delete']]))),
    h('div', { class: 'btns end' }, h('button', { type: 'button', class: 'btn main', onclick: () => d.close() }, 'Close')));
  }
}
