// Saving, opening and exporting. Mixed into App.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { M } from './vec.js';
import { Doc, newId } from './doc.js';
import { cacheOf } from './cache.js';
import { textureCanvas, loadPictures } from './textures.js';
import { openKMZ, writeKMZ } from './kmz.js';
import { formatPlace, toLocal } from './geo.js';
import { shelf } from './shelf.js';

const slug = (s) => s.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').toLowerCase() || 'model';

export function download(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const baseName = (file) => file.replace(/\.(plinth|json|kmz|kml)$/i, '').replace(/ \(\d+\)$/, ''); // "cabin (2)" is a repeat download

export const Files = {
  /** Take the model's name from its file unless they already match. */
  _named(file) { const n = baseName(file); if (slug(this.name) !== n) this.name = n; },

  fileData() {
    const { unit, round, style } = this.settings;
    return this.doc.toJSON({ name: this.name, camera: this.cam.state(), settings: { unit, round, style } });
  },

  async save(as = false) {
    const name = slug(this.name) + '.plinth';
    // Browsers that allow it can write back to the same file; others get a download.
    if (window.showSaveFilePicker && window.self === window.top) {
      try {
        if (as || !this.handle) this.handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Plinth model', accept: { 'application/json': ['.plinth'] } }] });
        this._named(this.handle.name);
        const w = await this.handle.createWritable();
        await w.write(JSON.stringify(this.fileData()));
        await w.close();
        this.doc.changed = false;
        this.ui.title();
        return this.say(`Saved ${this.handle.name}.`);
      } catch (err) {
        if (err.name === 'AbortError') return;
        this.handle = null;
      }
    }
    download(name, JSON.stringify(this.fileData()), 'application/json');
    this.doc.changed = false;
    this.ui.title();
    this.say(`Saved ${name} to your downloads.`);
  },

  async open() {
    if (!(await this.okToReplace())) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.plinth,.json,.kmz,.kml,application/json,application/vnd.google-earth.kmz,application/vnd.google-earth.kml+xml';
    input.onchange = () => input.files[0] && this.openFile(input.files[0]);
    input.click();
  },
  /** Add a map or model file to what is already here. */
  importFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.kmz,.kml,application/vnd.google-earth.kmz,application/vnd.google-earth.kml+xml';
    input.onchange = () => input.files[0] && this.openEarth(input.files[0], false);
    input.click();
  },

  /** Read a .kmz or .kml, either as a new model (`fresh`) or into this one. */
  async openEarth(file, fresh) {
    this.say(`Reading ${file.name}…`);
    let pack;
    try { pack = await openKMZ(new Uint8Array(await file.arrayBuffer()), file.name); }
    catch (err) { if (!err.message.startsWith(file.name)) console.error(err); return this.say(err.message.startsWith(file.name) ? err.message : `${file.name} couldn't be read.`); }
    if (fresh) {
      this.handle = null;
      this.use('select');
      this.doc.become(new Doc());
    } else while (this.doc.leave());
    if (fresh && pack.native) {
      try {
        const name = baseName(file.name);
        this.doc.changed = false;
        this.load(pack.native, slug(pack.native.name || '') === name ? pack.native.name : name);
        this.cam.set(this.cam.framing(this.bounds()));
        return this.say(`Opened ${file.name}, made with Plinth, at ${formatPlace(this.doc.geo)}.`);
      } catch (err) { console.error(err); } // fall back to what other programs would see
    }
    const { doc } = this, had = doc.geo, home = pack.home();
    let res = null, beside = false;
    if (!fresh && had && home) {
      const km = Math.hypot(...toLocal(had, home.lat, home.lon)) / 1000;
      if (km > 20) beside = await this.ui.confirm(`${file.name} is ${Math.round(km).toLocaleString()} km from your model`, 'It can go next to your model, or at its true position far away.', 'Put it next to my model', 'Use its true position');
    }
    if (beside) doc.geo = { ...home, heading: had.heading };
    this.edit('Import', (mesh, here) => {
      res = pack.build(doc, fresh);
      if (!res.kids.length && !res.raw && !res.pins.length) return false;
      if (res.raw) mesh.insert(res.raw.frag, res.raw.m);
      here.kids.push(...res.kids);
      if (res.pins.length <= 500) here.guides.push(...res.pins.map((p) => ({ id: newId(), p, d: null })));
      return true;
    });
    if (beside) doc.geo = had;
    const notes = pack.notes;
    if (!res || (!res.kids.length && !res.raw && !res.pins.length)) {
      doc.geo = had;
      return this.say(notes.length ? `Nothing in ${file.name} could be opened: ${notes.join(', ')}.` : `${file.name} has no models, shapes or lines in it.`);
    }
    if (fresh) {
      this.name = baseName(file.name);
      doc.baseline();
      doc.changed = false;
    }
    doc.sel.set(fresh ? {} : { kids: res.kids.map((k) => k.id) });
    this.view.clearMaterials();
    this.ui.all();
    this.ui.welcome(false);
    this.selected();
    // Shapes can be on opposite sides of a country: look at the first one then.
    const all = this.bounds(), spots = [];
    const leaves = (def, m, deep) => { if (def.mesh.empty && def.kids.length && deep < 5) for (const k of def.kids) leaves(doc.defs.get(k.def), M.mul(m, k.m), deep + 1); else spots.push(doc.defBox(def, m)); };
    for (const k of res.kids) leaves(doc.defs.get(k.def), k.m, 0);
    // Worth explaining only when most of the way across is empty.
    const far = all.radius > 5000 && [0, 1].some((i) => {
      let reach = -Infinity, gap = 0;
      for (const b of spots.filter((q) => !q.empty).sort((p, q) => p.min[i] - q.min[i])) { if (reach > -Infinity) gap = Math.max(gap, b.min[i] - reach); reach = Math.max(reach, b.max[i]); }
      return gap > all.size[i] * 0.4 && gap > 5000;
    });
    if (far) this.cam.glide(this.cam.framing(spots.find((q) => !q.empty)));
    else this.cam.glide(this.cam.framing(fresh || !had ? all : doc.selBox()));
    let faces = 0;
    const count = (d) => { faces += d.mesh.F.size; for (const k of d.kids) count(doc.defs.get(k.def)); };
    if (fresh) count(doc.root); else for (const k of res.kids) count(doc.defs.get(k.def));
    const spot = beside ? 'next to your model' : `at ${formatPlace(fresh || !had ? doc.geo : home || doc.geo)}`;
    const what = faces ? `${faces.toLocaleString()} ${faces === 1 ? 'face' : 'faces'}` : res.kids.length ? 'lines only' : `${res.pins.length} map ${res.pins.length === 1 ? 'pin' : 'pins'} as guide points`;
    this.say(`${fresh ? 'Opened' : 'Imported'} ${file.name}: ${what}, ${spot}.${far ? ` Its parts are up to ${Math.round((all.radius * 2) / 1000).toLocaleString()} km apart; pick one under Groups, then use View, Fit selection.` : ''}${pack.off ? ` ${pack.off === 1 ? 'One part is' : `${pack.off} parts are`} switched off; turn ${pack.off === 1 ? 'it' : 'them'} on under Groups.` : ''}${notes.length ? ` Left out: ${notes.join(', ')}.` : ''}`);
  },

  async exportKMZ() {
    let any = false;
    this.doc.walk((it) => { if (it.def.mesh.E.size) any = true; });
    if (!any) return this.say('There is nothing to export yet.');
    const q = await this.ui.earth(true);
    if (!q) return;
    this.doc.geo = q.geo;
    this.doc.changed = true;
    try {
      const data = writeKMZ(this.doc, { name: this.name, geo: q.geo, kind: q.kind, edges: q.edges });
      download(slug(this.name) + '.kmz', data, 'application/vnd.google-earth.kmz');
      this.say(q.kind === 'model' ? 'Exported a KMZ with a 3D model. Open it in Google Earth Pro.' : 'Exported a KMZ with colored shapes. In Google Earth, choose New, then import the file.');
    } catch (err) { console.error(err); this.say('The KMZ export failed. Nothing was saved.'); }
    this.ui.all();
    this.refresh();
  },
  async setPlace() {
    const q = await this.ui.earth(false);
    if (!q) return;
    this.doc.geo = q.geo;
    this.doc.changed = true;
    this.ui.all();
    this.refresh();
    this.say(`This model now stands at ${formatPlace(q.geo)}. Shadows follow the sun there.`);
  },

  async openFile(file) {
    if (/\.(kmz|kml)$/i.test(file.name)) return this.openEarth(file, true);
    try {
      const data = JSON.parse(await file.text());
      this.load(data, slug(data.name || '') === baseName(file.name) ? data.name : baseName(file.name));
      this.say(`Opened ${file.name}.`);
    } catch (err) {
      if (!(err instanceof SyntaxError) && !/Plinth/.test(err.message)) console.error(err);
      this.say(err instanceof SyntaxError ? `${file.name} isn't a Plinth model.` : err.message);
    }
  },
  load(data, name) {
    const next = Doc.parse(data);
    this.handle = null;
    this.name = name || data.name || 'Untitled';
    if (data.settings) {
      Object.assign(this.settings, { unit: data.settings.unit || 'm', round: data.settings.round ?? true });
      Object.assign(this.settings.style, data.settings.style);
    }
    this.use('select');
    this.doc.become(next);
    if ([...next.mats.values()].some((m) => m.img)) loadPictures(next.mats.values()).then(() => { this.view.clearMaterials(); this.ui.materials(); });
    this.infer.forget();
    this.view.clearMaterials();
    if (data.camera) this.cam.set(data.camera); else this.fit(false);
    this.ui.all();
    this.refresh();
  },
  async fresh() {
    if (!(await this.okToReplace())) return;
    this.handle = null;
    this.name = 'Untitled';
    this.use('select');
    this.doc.become(new Doc());
    this.cam.home();
    this.ui.all();
    this.ui.welcome(true);
    this.refresh();
  },
  async okToReplace() {
    if (!this.doc.changed) return true;
    return this.ui.confirm('Close this model without saving?', 'Your latest changes will be lost.', 'Close without saving');
  },

  // Exports ------------------------------------------------------------------------

  /** Triangles of everything visible: fn(cache, group, matrix, material id). */
  eachPart(fn) { this.doc.walk((it) => { const c = cacheOf(it.def); for (const g of c.groups) fn(c, g, it.m, g.mat || it.mat, it); }); },

  exportSTL() {
    let n = 0;
    this.eachPart((c, g) => (n += g.count / 3));
    if (!n) return this.say('There are no faces to export yet.');
    const buf = new DataView(new ArrayBuffer(84 + n * 50));
    buf.setUint32(80, n, true);
    let at = 84;
    this.eachPart((c, g, m) => {
      const flip = M.det(m) < 0;
      for (let i = g.start; i < g.start + g.count; i += 3) {
        const p = [0, 1, 2].map((j) => M.pt(m, [c.pos[(i + j) * 3], c.pos[(i + j) * 3 + 1], c.pos[(i + j) * 3 + 2]]).map((v) => v * 1000));
        if (flip) p.reverse();
        const u = p[1].map((v, k) => v - p[0][k]), w = p[2].map((v, k) => v - p[0][k]);
        const N = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...N) || 1;
        for (const v of [...N.map((x) => x / l), ...p[0], ...p[1], ...p[2]]) { buf.setFloat32(at, v, true); at += 4; }
        at += 2;
      }
    });
    download(slug(this.name) + '.stl', buf.buffer, 'model/stl');
    this.say('Exported an STL in millimetres, ready for a slicer.');
  },

  exportOBJ() {
    const out = [`# ${this.name}, exported from Plinth (metres, Y up)`];
    let n = 1;
    this.eachPart((c, g, m, mat, it) => {
      const name = this.doc.mats.get(mat)?.name || 'Default', flip = M.det(m) < 0;
      out.push(`g ${(it.kid ? this.kidName(it.kid) : 'Model').replace(/\s+/g, '_')}`, `usemtl ${name.replace(/\s+/g, '_')}`);
      for (let i = g.start; i < g.start + g.count; i++) { const p = M.pt(m, [c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]]); out.push(`v ${p[0].toFixed(6)} ${p[2].toFixed(6)} ${(-p[1]).toFixed(6)}`); }
      for (let i = 0; i < g.count; i += 3) out.push(flip ? `f ${n + i + 2} ${n + i + 1} ${n + i}` : `f ${n + i} ${n + i + 1} ${n + i + 2}`);
      n += g.count;
    });
    if (n === 1) return this.say('There are no faces to export yet.');
    download(slug(this.name) + '.obj', out.join('\n'), 'text/plain');
    this.say('Exported an OBJ file.');
  },

  async exportGLB() {
    const root = new THREE.Group(), mats = new Map();
    root.name = this.name;
    root.rotation.x = -Math.PI / 2; // glTF is Y up
    const material = (id) => {
      if (mats.has(id)) return mats.get(id);
      const m = this.doc.mats.get(id), pic = m && textureCanvas(m), s = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, side: THREE.DoubleSide, name: m?.name || 'Default' });
      if (pic) { s.map = new THREE.CanvasTexture(pic); s.map.wrapS = s.map.wrapT = THREE.RepeatWrapping; s.map.colorSpace = THREE.SRGBColorSpace; s.map.flipY = false; }
      else s.color.set(m ? m.color : '#f4f3ee').convertSRGBToLinear();
      if (m && (m.alpha ?? 1) < 1) { s.transparent = true; s.opacity = m.alpha; }
      mats.set(id, s);
      return s;
    };
    this.eachPart((c, g, m, id, it) => {
      const geo = new THREE.BufferGeometry(), a = g.start, b = g.start + g.count, [w, h] = (g.placed & 1) ? [1, 1] : this.doc.mats.get(id)?.size || [1, 1];
      geo.setAttribute('position', new THREE.BufferAttribute(c.pos.slice(a * 3, b * 3), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(c.nor.slice(a * 3, b * 3), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(c.uv.slice(a * 2, b * 2).map((v, i) => (i % 2 ? -v / h : v / w)), 2));
      const mesh = new THREE.Mesh(geo, material(id));
      mesh.name = it.kid ? this.kidName(it.kid) : 'Model';
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(m);
      mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      root.add(mesh);
    });
    if (!root.children.length) return this.say('There are no faces to export yet.');
    root.updateMatrixWorld(true);
    try {
      const data = await new GLTFExporter().parseAsync(root, { binary: true });
      download(slug(this.name) + '.glb', data, 'model/gltf-binary');
      this.say('Exported a GLB file with materials.');
    } catch (err) { console.error(err); this.say('The GLB export failed. Try OBJ or STL instead.'); }
  },

  exportPNG() {
    const url = this.view.picture(2), bin = atob(url.split(',')[1]), arr = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    download(slug(this.name) + '.png', new Blob([arr], { type: 'image/png' }));
    this.say('Saved a picture of the current view.');
  },

  // Autosave ------------------------------------------------------------------------
  // Each model has its own place on the shelf, so two tabs never overwrite each other.

  /** What was kept on earlier visits, newest first. `keeps` says whether it can be relied on. */
  async recall() {
    this.keeps = false;
    this.shelf = shelf();
    if (!this.shelf) return [];
    try {
      const items = await this.shelf.all();
      this.keeps = true;
      return items;
    } catch (err) { console.warn('Nothing can be kept in this browser', err); return []; }
  },

  /** Keep a copy shortly after each change. */
  keep() {
    if (!this.keeps) return;
    if (this._shelved !== this.doc.root) { this._shelved = this.doc.root; this.slot = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`; }
    clearTimeout(this._keep);
    this._keep = setTimeout(() => this.keepNow(), this._bulky ? 6000 : 1500);
  },
  async keepNow() {
    if (!this._keep || !this.keeps) return;
    clearTimeout(this._keep);
    this._keep = 0;
    const at = Date.now(), text = JSON.stringify({ ...this.fileData(), at });
    this._bulky = text.length > 4e6;
    this.unkept = text.length > this.shelf.limit;
    if (this.unkept) return;
    try { await this.shelf.put({ id: this.slot, name: this.name, at, size: text.length }, text); }
    catch (err) {
      console.warn('Autosave failed', err);
      this.keeps = false;
      this.say("This browser has stopped keeping copies of your work. Save it to a file.");
    }
  },

  /** Open a kept model and go on keeping it in the same place. */
  async pickUp(item) {
    try {
      const data = item.data || (await this.shelf.get(item.id));
      if (!data) throw new Error('That model is no longer kept in this browser.');
      this.load(data, data.name);
      this._shelved = this.doc.root;
      this.slot = item.id;
      this.ui.welcome(false);
    } catch (err) { this.say(err.message); }
  },

  /** Remember the unit and rounding for next time. */
  async habits() {
    const h = this.keeps ? await this.shelf.noted('settings').catch(() => null) : null;
    if (h && !this.doc.root.mesh.E.size && !this.doc.root.kids.length) { Object.assign(this.settings, { unit: h.unit || 'm', round: h.round ?? true }); this.ui.all(); }
  },
  keepHabits() { if (this.keeps) this.shelf.note('settings', { unit: this.settings.unit, round: this.settings.round }).catch(() => {}); },
};
