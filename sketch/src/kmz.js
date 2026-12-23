// Google Earth files. A .kmz is a zip holding a map (.kml), and often a 3D model
// (COLLADA .dae) with its pictures. Reads both kinds of content; writes either kind.
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { M, Box, X, Y, Z, add, neg, dot, dist, norm, basis } from './vec.js';
import { mapFrom, loopNormal } from './mesh.js';
import { triangulate, area2 } from './planar.js';
import { addTriangles } from './build.js';
import { toLocal, toEarth } from './geo.js';
import { cacheOf, KIND } from './cache.js';
import { BUILTIN, textureCanvas, loadPictures } from './textures.js';
import { Def, newId } from './doc.js';

// XML helpers. Names are matched without their prefix, since files vary.
const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
const one = (el, ...path) => { for (const n of path) { if (!el) return null; el = [...el.children].find((c) => c.localName === n) || null; } return el; };
const text = (el, ...path) => one(el, ...path)?.textContent.trim() || '';
const num = (s, other = 0) => { const v = parseFloat(s); return isFinite(v) ? v : other; };
const nums = (el) => { const t = el ? el.textContent.trim() : ''; return t ? t.split(/\s+/).map(Number) : []; };
const ref = (el, name = 'url') => (el?.getAttribute(name) || '').replace(/^#/, '');

function decode(bytes) {
  const enc = new TextDecoder('latin1').decode(bytes.subarray(0, 200)).match(/encoding=["']([\w-]+)["']/i)?.[1] || 'utf-8';
  let t;
  try { t = new TextDecoder(enc).decode(bytes); } catch { t = new TextDecoder().decode(bytes); }
  return t.replace(/^\uFEFF/, '').trimStart();
}

function parse(t, name) {
  const read = (s) => { const d = new DOMParser().parseFromString(s, 'text/xml'); return d.getElementsByTagName('parsererror').length ? null : d.documentElement; };
  const known = { gx: 'http://www.google.com/kml/ext/2.2', atom: 'http://www.w3.org/2005/Atom', xsi: 'http://www.w3.org/2001/XMLSchema-instance', xal: 'urn:oasis:names:tc:ciq:xsdschema:xAL:2.0' };
  // Some programs use these prefixes without declaring them.
  const root = read(t) || read(t.replace(/<kml\b([^>]*)>/, (_, a) => `<kml${a}${Object.entries(known).filter(([k]) => !a.includes(`xmlns:${k}`)).map(([k, u]) => ` xmlns:${k}="${u}"`).join('')}>`));
  if (!root) throw new Error(`${name} contains damaged data and can't be read.`);
  return root;
}

/** Tidy a path inside the zip: slashes, %20, and steps up with "..". */
function tidy(path) {
  let p = path.replace(/\\/g, '/');
  try { p = decodeURIComponent(p); } catch { /* a stray % sign */ }
  const out = [];
  for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
  return out.join('/');
}
const folder = (p) => p.split('/').slice(0, -1).join('/');
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };

function dataURL(bytes, mime) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${mime};base64,${btoa(s)}`;
}
const fromDataURL = (url) => Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
const label = (s) => { const t = s.replace(/noCulling$/, '').trim(); return /\s/.test(t) ? t : t.replace(/_+/g, ' ').trim(); };

// Reading -----------------------------------------------------------------------------------

/** Unpack a .kmz or .kml. Returns a reader whose build(doc) adds the contents to a document. */
export async function openKMZ(bytes, name) {
  const files = new Map();
  let root, base = '';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let raw;
    try { raw = unzipSync(bytes, { filter: (f) => f.originalSize < 3e8 && !/(^|\/)(__MACOSX|\.)/.test(f.name) && !f.name.endsWith('/') }); }
    catch { throw new Error(`${name} is damaged and can't be unpacked.`); }
    for (const [n, d] of Object.entries(raw)) files.set(tidy(n), d);
    const maps = [...files.keys()].filter((n) => /\.kml$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length);
    const main = maps.find((n) => /(^|\/)doc\.kml$/i.test(n)) || maps[0];
    if (!main) throw new Error(`${name} has no map data inside, so there is nothing to open.`);
    base = folder(main);
    root = parse(decode(files.get(main)), name);
  } else {
    const t = decode(bytes);
    if (!/<(\w+:)?(kml|Document|Folder|Placemark)\b/.test(t.slice(0, 20000))) throw new Error(`${name} isn't a KMZ or KML file.`);
    root = parse(t, name);
  }
  const r = new Reader(root, files, base);
  await r.prepare();
  r.native = await nativeCopy(files);
  return r;
}

/** Files made here carry the model itself too, so that opening one gives it back exactly. */
async function nativeCopy(files) {
  const raw = files.get('plinth/model.json');
  if (!raw) return null;
  try {
    const data = JSON.parse(decode(raw));
    for (const m of data.mats) if (m.img?.startsWith('zip:')) { const p = m.img.slice(4), b = files.get(p); if (b) m.img = dataURL(b, MIME[p.split('.').pop().toLowerCase()] || 'image/jpeg'); else delete m.img; }
    return data;
  } catch { return null; }
}

class Reader {
  constructor(root, files, base) {
    Object.assign(this, { root, files, base, pictures: new Map(), daes: new Map(), missed: { links: 0, pictures: new Set(), web: new Set(), models: 0, other: 0 } });
    this.styles = new Map();
    for (const tag of ['Style', 'StyleMap']) for (const el of root.getElementsByTagNameNS('*', tag)) if (el.getAttribute('id')) this.styles.set(el.getAttribute('id'), el);
    this.items = this.walk(root.localName === 'kml' ? root : { children: [root] });
  }

  /** Path of a file named in the map or model, looking in several folders, then by name alone. */
  find(href, ...dirs) {
    if (!href) return null;
    for (const d of dirs) { const p = tidy(`${d}/${href}`); if (this.files.has(p)) return p; }
    const last = tidy(href).split('/').pop().toLowerCase();
    return [...this.files.keys()].find((k) => k.split('/').pop().toLowerCase() === last) || null;
  }

  // The map: folders, placemarks, overlays

  walk(el, off = false) {
    const out = [];
    for (const c of el.children) {
      const v = text(c, 'visibility'), it = { name: text(c, 'name'), off: v ? v === '0' : off };
      if (c.localName === 'Document' || c.localName === 'Folder') {
        const list = this.walk(c, it.off);
        // "Model" or a bare number says less than the folder it is in.
        const dull = (n) => !n || /^(model|untitled|placemark|[\d.,\s-]+)$/i.test(n);
        if (list.length === 1) out.push({ ...list[0], name: dull(list[0].name) ? it.name || list[0].name : list[0].name });
        else if (list.length) out.push({ ...it, kind: 'folder', list });
      } else if (c.localName === 'Placemark') {
        const g = { polys: [], lines: [], pins: [], models: [] };
        this.shapes(c, g);
        if (g.models.length || g.polys.length || g.lines.length || g.pins.length) out.push({ ...it, kind: 'place', style: this.style(c), ...g });
      } else if (c.localName === 'GroundOverlay') {
        const b = one(c, 'LatLonBox'), q = one(c, 'LatLonQuad', 'coordinates');
        const mode = text(c, 'altitudeMode'), alt = num(text(c, 'altitude')), href = text(c, 'Icon', 'href'), alpha = parseInt(text(c, 'color').slice(0, 2) || 'ff', 16) / 255;
        if (b || q) out.push({ ...it, kind: 'overlay', href, mode, alpha: isFinite(alpha) ? alpha : 1, corners: q ? this.coords(q).map((p) => [p[0], p[1], alt]) : this.boxCorners(b, alt) });
      } else if (c.localName === 'NetworkLink') this.missed.links++;
      else if (/Overlay$/.test(c.localName)) this.missed.other++;
    }
    return out;
  }

  coords(el) {
    return (el?.textContent || '').trim().replace(/\s*,\s*/g, ',').split(/\s+/).map((s) => s.split(',').map(Number)).filter((p) => p.length > 1 && isFinite(p[0]) && isFinite(p[1])).map(([a, b, c]) => [a, b, isFinite(c) ? c : 0]);
  }

  boxCorners(b, alt) {
    const [n, s, e, w] = ['north', 'south', 'east', 'west'].map((k) => num(text(b, k))), t = (num(text(b, 'rotation')) * Math.PI) / 180;
    const cx = (e + w) / 2, cy = (n + s) / 2, k = Math.cos((cy * Math.PI) / 180) || 1;
    return [[w, s], [e, s], [e, n], [w, n]].map(([x, y]) => { const dx = (x - cx) * k, dy = y - cy; return [cx + (dx * Math.cos(t) - dy * Math.sin(t)) / k, cy + dx * Math.sin(t) + dy * Math.cos(t), alt]; });
  }

  shapes(el, g) {
    for (const c of el.children) {
      const how = { mode: text(c, 'altitudeMode'), extrude: text(c, 'extrude') === '1' };
      if (c.localName === 'MultiGeometry') this.shapes(c, g);
      else if (c.localName === 'Polygon') {
        const rings = [...kids(c, 'outerBoundaryIs'), ...kids(c, 'innerBoundaryIs')].flatMap((b) => kids(b, 'LinearRing')).map((r) => this.coords(one(r, 'coordinates')));
        if (rings[0]?.length > 2) g.polys.push({ rings: rings.filter((r) => r.length > 2), ...how });
      } else if (c.localName === 'LineString' || c.localName === 'LinearRing') { const pts = this.coords(one(c, 'coordinates')); if (pts.length > 1) g.lines.push({ pts, ...how }); }
      else if (c.localName === 'Point') g.pins.push(...this.coords(one(c, 'coordinates')).slice(0, 1));
      else if (c.localName === 'Model') {
        const L = one(c, 'Location'), O = one(c, 'Orientation'), S = one(c, 'Scale'), alias = new Map();
        for (const a of kids(one(c, 'ResourceMap'), 'Alias')) alias.set(tidy(text(a, 'sourceHref')), text(a, 'targetHref'));
        g.models.push({
          at: L ? [num(text(L, 'longitude')), num(text(L, 'latitude')), num(text(L, 'altitude'))] : null, mode: text(c, 'altitudeMode'),
          turn: ['heading', 'tilt', 'roll'].map((k) => num(text(O, k))), scale: ['x', 'y', 'z'].map((k) => num(text(S, k), 1) || 1), href: text(c, 'Link', 'href') || text(c, 'Icon', 'href'), alias,
        });
      }
    }
    // A model without its own location sits on the placemark's pin.
    if (el.localName === 'Placemark' && g.models.length) { for (const m of g.models) m.at ||= g.pins[0] || null; g.pins = []; }
  }

  style(place) {
    const pick = (el) => {
      if (!el) return null;
      if (el.localName === 'Style') return el;
      const pair = kids(el, 'Pair').find((q) => text(q, 'key') === 'normal') || kids(el, 'Pair')[0];
      return one(pair, 'Style') || pick(this.styles.get(text(pair, 'styleUrl').split('#').pop()));
    };
    const shared = pick(this.styles.get(text(place, 'styleUrl').split('#').pop())), own = pick(one(place, 'Style') || one(place, 'StyleMap'));
    const get = (...path) => text(own, ...path) || text(shared, ...path), c = get('PolyStyle', 'color').replace('#', '').padStart(8, 'f');
    return { fill: get('PolyStyle', 'fill') !== '0', outline: get('PolyStyle', 'outline') !== '0', color: /^[\da-f]{8}$/i.test(c) ? `#${c.slice(6)}${c.slice(4, 6)}${c.slice(2, 4)}`.toLowerCase() : '#ffffff', alpha: /^[\da-f]{8}$/i.test(c) ? parseInt(c.slice(0, 2), 16) / 255 : 1 };
  }

  /** Is everything in this part switched off in the map? */
  dark(it) { return it.kind === 'folder' ? it.list.every((c) => this.dark(c)) : it.off; }

  each(fn, list = this.items) { for (const it of list) if (it.kind === 'folder') this.each(fn, it.list); else fn(it); }

  // Loading what the map refers to

  async prepare() {
    const jobs = [];
    this.each((it) => {
      for (const m of it.models || []) {
        const path = this.find(m.href, this.base);
        if (!path) { this.missed.models++; continue; }
        m.key = path + '|' + [...m.alias].join();
        if (!this.daes.has(m.key)) this.daes.set(m.key, new Dae(parse(decode(this.files.get(path)), path.split('/').pop()), folder(path), m.alias, this));
      }
      if (it.kind === 'overlay') jobs.push(this.picture(it.href, this.base).then((p) => (it.pic = p)));
    });
    for (const d of this.daes.values()) jobs.push(d.prepare());
    await Promise.all(jobs);
  }

  /** Decode a picture once: { img, color, w, h } or null. */
  async picture(href, ...dirs) {
    const path = /^https?:/i.test(href) ? null : this.find(href, ...dirs), type = path && MIME[path.split('.').pop().toLowerCase()];
    if (!type) { if (href) (/^https?:/i.test(href) ? this.missed.web : this.missed.pictures).add(href); return null; }
    if (!this.pictures.has(path)) this.pictures.set(path, this._decode(this.files.get(path), type));
    const p = await this.pictures.get(path);
    if (!p) this.missed.pictures.add(href);
    return p;
  }
  async _decode(bytes, type) {
    let mat = { img: dataURL(bytes, type) };
    await loadPictures([mat]);
    const c = textureCanvas(mat);
    if (!c) return null;
    if (bytes.length > 1.5e6) { mat = { img: c.toDataURL('image/jpeg', 0.86) }; await loadPictures([mat]); } // keep saved files reasonable
    const d = document.createElement('canvas');
    d.width = d.height = 1;
    const g = d.getContext('2d', { willReadFrequently: true });
    g.drawImage(c, 0, 0, 1, 1);
    const q = g.getImageData(0, 0, 1, 1).data;
    return { img: mat.img, w: c.width, h: c.height, color: `#${hex2(q[0] / 255)}${hex2(q[1] / 255)}${hex2(q[2] / 255)}` };
  }

  // Adding it all to a document

  /** Where the file's contents are: the first model, or the middle of the first shape. */
  home() {
    let model = null, shape = null, pin = null;
    this.each((it) => {
      for (const m of it.models || []) if (!model && m.at && m.key) model = { lon: m.at[0], lat: m.at[1], alt: 0, heading: ((m.turn[0] % 360) + 360) % 360 };
      const pts = it.polys?.[0]?.rings[0] || it.lines?.[0]?.pts || (it.pic && it.corners);
      if (!shape && pts?.length) { const lo = [0, 1].map((i) => Math.min(...pts.map((p) => p[i]))), hi = [0, 1].map((i) => Math.max(...pts.map((p) => p[i]))); shape = { lon: (lo[0] + hi[0]) / 2, lat: (lo[1] + hi[1]) / 2, alt: 0, heading: 0 }; }
      if (!pin && it.pins?.length) pin = { lon: it.pins[0][0], lat: it.pins[0][1], alt: 0, heading: 0 };
    });
    return model || shape || pin;
  }

  /**
   * Create groups in `doc`. The file is placed relative to the model's location when it
   * has one. `open` unwraps a lone model so its parts land directly in an empty document.
   */
  build(doc, open = false) {
    const geo = (doc.geo ||= this.home()), into = { kids: [], pins: [], raw: null };
    this.doc = doc;
    this.colors = new Map();
    // Parts switched off in the map stay off, unless that would leave nothing but pins to see.
    this.dim = false;
    this.off = 0;
    this.each((it) => { if (!it.off && (it.models?.length || it.polys?.length || it.lines?.length || (it.kind === 'overlay' && it.pic))) this.dim = true; });
    // Heights above sea level are measured from the lowest one, since the ground is unknown.
    let sea = Infinity;
    this.each((it) => {
      for (const s of [...(it.polys || []), ...(it.lines || [])]) if (s.mode === 'absolute') for (const p of s.rings?.flat() || s.pts) sea = Math.min(sea, p[2]);
      for (const m of it.models || []) if (m.mode === 'absolute' && m.at) sea = Math.min(sea, m.at[2]);
    });
    this.level = (p, mode) => { const [x, y] = toLocal(geo, p[1], p[0]); return [x, y, mode === 'relativeToGround' ? p[2] : mode === 'absolute' ? p[2] - sea : 0]; };
    into.kids = this.items.flatMap((it) => this.make(it, into));
    if (open && into.kids.length === 1) {
      const k = into.kids[0], d = doc.defs.get(k.def), upright = [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => Math.abs(k.m[i] - (i % 5 ? 0 : 1)) < 1e-9);
      if (upright && d.kids.length) {
        into.name = d.name;
        into.kids = d.kids.map((c) => ({ ...c, m: M.mul(k.m, c.m) }));
        if (!d.mesh.empty) into.raw = { frag: d.mesh.extract(d.mesh.E.keys(), [...d.mesh.F.keys()]), m: k.m };
        doc.defs.delete(d.id);
      }
    }
    for (const d of this.daes.values()) d.finish();
    return into;
  }

  kid(def, m) { return { id: newId(), def: def.id, m, name: '', mat: 0, hide: false, lock: false, tag: 0 }; }

  /** Build a part; the outermost part that is all switched off is the one that gets hidden. */
  make(it, into, hidden = false) {
    const hide = this.dim && !hidden && this.dark(it), kids = this._make(it, into, hidden || hide);
    if (hide) for (const k of kids) { k.hide = true; this.off++; }
    return kids;
  }

  _make(it, into, hidden) {
    const { doc } = this;
    if (it.kind === 'folder') {
      const list = it.list.flatMap((c) => this.make(c, into, hidden));
      if (list.length < 2) return list;
      const d = doc.addDef(new Def(it.name || 'Folder', true));
      d.kids = list;
      return [this.kid(d, M.identity())];
    }
    if (it.kind === 'overlay') {
      if (!it.pic || it.corners.length < 4) return [];
      const P = it.corners.map((p) => this.level(p, it.mode)), U = [[0, 0], [1, 0], [1, 1], [0, 1]], mat = this.material(it.name || 'Map overlay', it.pic.color, it.alpha, it.pic);
      return this.shape(it.name || 'Map overlay', [[0, 1, 2], [0, 2, 3]].map((t) => ({ p: t.map((i) => P[i]), mat, uv: mapFrom(t.map((i) => P[i]), t.map((i) => U[i])) })), []);
    }
    const out = [];
    for (const m of it.models) {
      const top = m.key && this.daes.get(m.key).scene(it.name);
      if (!top) continue;
      const p = m.at ? this.level(m.at, m.mode) : [0, 0, 0], R = Math.PI / 180, [h, t, r] = m.turn;
      const turn = M.mul(M.rot(Z, -(h - (doc.geo.heading || 0)) * R), M.mul(M.rot(X, -t * R), M.rot(Y, -r * R)));
      out.push(this.kid(top, M.mul(M.move(p), M.mul(turn, M.scale(...m.scale)))));
    }
    for (const p of it.pins) into.pins.push(this.level(p, ''));
    const tris = [], lines = [], mat = (it.polys.length || it.lines.some((q) => q.extrude)) && it.style.fill ? this.material(`Map color ${it.style.color.toUpperCase()}`, it.style.color, it.style.alpha) : 0;
    for (const q of it.polys) this.polygon(q, mat, it.style.fill, tris, lines);
    for (const q of it.lines) {
      const P = q.pts.map((p) => this.level(p, q.mode));
      for (let i = 0; i + 1 < P.length; i++) {
        if (dist(P[i], P[i + 1]) < 1e-3) continue;
        lines.push([P[i], P[i + 1]]);
        if (q.extrude && (P[i][2] > 1e-3 || P[i + 1][2] > 1e-3)) { const a = [P[i][0], P[i][1], 0], b = [P[i + 1][0], P[i + 1][1], 0]; tris.push({ p: [a, b, P[i + 1]], mat }, { p: [a, P[i + 1], P[i]], mat }); }
      }
    }
    return out.concat(this.shape(it.name || (it.polys.length ? 'Shape' : 'Path'), tris, it.style.outline ? lines : lines.filter(() => !tris.length), !it.style.outline));
  }

  /** See-through materials show from behind as well. */
  bothSides(tris, all = false) { for (const t of tris) if (t.mat && (all || this.doc.mats.get(t.mat).alpha < 1)) t.back = t.mat; return tris; }

  /** A group from triangles and lines, with its origin at its lowest corner. */
  shape(name, tris, lines, quiet = false) {
    if (!tris.length && !lines.length) return [];
    const box = new Box();
    for (const t of tris) for (const p of t.p) box.add(p);
    for (const l of lines) for (const p of l) box.add(p);
    const o = neg(box.min), d = this.doc.addDef(new Def(name, true)), mv = (p) => add(p, o);
    addTriangles(d.mesh, this.bothSides(tris, true).map((t) => { const p = t.p.map(mv); return { ...t, p, uv: t.uv && [...t.uv.slice(0, 3), t.uv[3] + dot(t.uv.slice(0, 3), box.min), ...t.uv.slice(4, 7), t.uv[7] + dot(t.uv.slice(4, 7), box.min)] }; }), lines.map((l) => l.map(mv)));
    if (d.mesh.empty) { this.doc.defs.delete(d.id); return []; }
    // Drawn without outlines in the map: hide every edge that is not a real corner.
    if (quiet) for (const e of d.mesh.E.values()) if (e.f.size === 2) { const [a, b] = [...e.f].map((f) => d.mesh.F.get(f).n); if (Math.abs(dot(a, b)) > 0.6) e.soft = true; }
    return [this.kid(d, M.move(box.min))];
  }

  polygon(q, mat, fill, tris, lines) {
    let rings = q.rings.map((r) => r.map((p) => this.level(p, q.mode)).filter((p, i, a) => dist(p, a[(i + a.length - 1) % a.length]) > 1e-3)).filter((r) => r.length > 2);
    if (!rings.length) return;
    if (!fill) { for (const r of rings) r.forEach((p, i) => lines.push([p, r[(i + 1) % r.length]])); return; }
    const n = norm(loopNormal(rings[0])), tall = q.extrude && rings[0].some((p) => p[2] > 1e-3), plan = tall || Math.abs(n[2]) > 0.02;
    const [u, w] = plan ? [X, Y] : basis(n), flat = (p) => [dot(p, u), dot(p, w)];
    // Outer rings run anticlockwise and holes clockwise, seen from the front.
    rings = rings.map((r, i) => (area2(r.map(flat)) > 0 === !i ? r : [...r].reverse()));
    const all = rings.flat(), t = triangulate(rings.map((r) => r.map(flat))), down = (p) => [p[0], p[1], 0];
    for (let i = 0; i < t.length; i += 3) {
      let k = [t[i], t[i + 1], t[i + 2]];
      if (area2(k.map((j) => flat(all[j]))) < 0) k = k.reverse();
      tris.push({ p: k.map((j) => all[j]), mat });
      if (tall) tris.push({ p: k.map((j) => down(all[j])).reverse(), mat });
    }
    if (tall) for (const r of rings) r.forEach((a, i) => { const b = r[(i + 1) % r.length]; tris.push({ p: [down(a), down(b), b], mat }, { p: [down(a), b, a], mat }); });
  }

  material(name, color, alpha = 1, pic = null) {
    const key = [color, alpha, pic?.img.length, pic?.img.slice(-120)].join('|');
    if (!this.colors.has(key)) {
      const m = { id: newId(), key: '', name, color, alpha: +alpha.toFixed(3), tex: null, size: [1, 1], turn: false, ...(pic && { img: pic.img }) };
      this.doc.mats.set(m.id, m);
      this.colors.set(key, m.id);
    }
    return this.colors.get(key);
  }

  /** What could not be brought in, in plain words. */
  get notes() {
    const { links, pictures, web, models, other } = this.missed, out = [], s = (n, a, b) => `${n} ${n === 1 ? a : b}`;
    if (models) out.push(`${s(models, 'model is', 'models are')} not inside this file`);
    if (pictures.size) out.push(`${s(pictures.size, 'picture is', 'pictures are')} missing`);
    if (web.size) out.push(`${s(web.size, 'picture is', 'pictures are')} on the web rather than in the file`);
    if (links) out.push(`${s(links, 'link to another map was', 'links to other maps were')} skipped`);
    if (other) out.push(`${s(other, 'screen or photo overlay was', 'screen or photo overlays were')} skipped`);
    return out;
  }
}

/** A COLLADA model. */
class Dae {
  constructor(root, dir, alias, reader) {
    Object.assign(this, { root, dir, alias, reader, ids: new Map(), pics: new Map(), mats: new Map(), src: new Map(), defs: new Map() });
    for (const el of root.getElementsByTagName('*')) { const id = el.getAttribute('id'); if (id && !this.ids.has(id)) this.ids.set(id, el); }
    const s = num(one(root, 'asset', 'unit')?.getAttribute('meter'), 1) || 1, up = text(root, 'asset', 'up_axis');
    // To metres with Z up. Baked into the geometry so that groups keep a scale of one.
    this.C = up === 'Z_UP' ? M.scale(s, s, s) : up === 'X_UP' ? M.frame([0, 0, s], [-s, 0, 0], [0, -s, 0]) : M.frame([s, 0, 0], [0, 0, s], [0, -s, 0]);
    this.Ci = M.inv(this.C);
    const amounts = [...root.getElementsByTagNameNS('*', 'transparency')].map((e) => num(text(e, 'float'), 1));
    const opaque = [...root.getElementsByTagNameNS('*', 'transparent')].some((e) => e.hasAttribute('opaque'));
    this.ours = text(root, 'asset', 'contributor', 'authoring_tool') === 'Plinth';
    this.backwards = !opaque && amounts.some((v) => v === 0); // older SketchUp wrote 0 for solid
  }

  async prepare() {
    for (const im of this.root.getElementsByTagNameNS('*', 'image')) {
      const href = text(im, 'init_from', 'ref') || text(im, 'init_from');
      this.pics.set(im.getAttribute('id'), await this.reader.picture(this.alias.get(tidy(href)) || href, this.dir, this.reader.base));
    }
  }

  matrix(node) {
    let m = M.identity(), any = false;
    for (const c of node.children) {
      const v = () => nums(c), t = c.localName;
      let T = null;
      if (t === 'matrix') { const a = v(); T = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15].map((i) => a[i] ?? 0); }
      else if (t === 'translate') T = M.move(v());
      else if (t === 'rotate') { const a = v(); T = M.rot(a.slice(0, 3), (a[3] * Math.PI) / 180); }
      else if (t === 'scale') T = M.scale(...v());
      if (T) { m = M.mul(m, T); any = true; }
    }
    return any ? M.mul(M.mul(this.C, m), this.Ci) : null;
  }

  /** The document material for a COLLADA material id. */
  look(id) {
    if (this.mats.has(id)) return this.mats.get(id);
    const el = this.ids.get(id), { doc } = this.reader;
    let out = 0;
    const own = kids(el, 'extra').flatMap((x) => kids(x, 'technique')).find((t) => t.getAttribute('profile') === 'PLINTH'), key = text(own, 'key');
    if (own && key === 'default') out = 0;
    else if (own && BUILTIN.has(key)) {
      const b = BUILTIN.get(key), had = [...doc.mats.values()].find((m) => m.key === key && m.color === b.color);
      if (had) out = had.id; else { out = newId(); doc.mats.set(out, { id: out, key, name: b.name, color: b.color, alpha: b.alpha ?? 1, tex: b.tex || null, size: b.size, turn: !!b.turn }); }
    } else if (el) {
      const fx = this.ids.get(ref(one(el, 'instance_effect'))), pro = one(fx, 'profile_COMMON'), tech = one(pro, 'technique');
      const sh = ['lambert', 'phong', 'blinn', 'constant'].map((n) => one(tech, n)).find(Boolean), dif = one(sh, 'diffuse') || one(sh, 'emission');
      const par = new Map([...kids(fx, 'newparam'), ...kids(pro, 'newparam'), ...kids(tech, 'newparam')].map((p) => [p.getAttribute('sid'), p]));
      const c = nums(one(dif, 'color')), tx = one(dif, 'texture')?.getAttribute('texture');
      let pic = null;
      if (tx) {
        const sam = one(par.get(tx), 'sampler2D'), sur = par.get(text(sam, 'source')), im = ref(one(sam, 'instance_image')) || text(sur, 'surface', 'init_from') || tx;
        pic = this.pics.get(im) || null;
      }
      const tr = one(sh, 'transparent'), tc = nums(one(tr, 'color')), t = text(sh, 'transparency', 'float'), k = num(t, 1), lum = tc.length > 2 ? 0.213 * tc[0] + 0.715 * tc[1] + 0.072 * tc[2] : 1;
      let a = 1;
      if (tr || t) a = this.backwards ? 1 - k : { RGB_ZERO: 1 - lum * k, A_ZERO: 1 - (tc[3] ?? 1) * k, RGB_ONE: lum * k }[tr?.getAttribute('opaque')] ?? (tc[3] ?? 1) * k;
      if (!(a > 0.02)) a = 1; // nobody exports an invisible material on purpose
      out = this.reader.material(label(el.getAttribute('name') || id), pic ? pic.color : c.length > 2 ? `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}` : '#c9c6bd', Math.min(1, a), pic);
    }
    this.mats.set(id, out);
    return out;
  }

  source(id) {
    if (!this.src.has(id)) {
      const el = this.ids.get(id), ac = one(el, 'technique_common', 'accessor'), arr = one(el, 'float_array');
      this.src.set(id, arr ? { a: nums(arr), stride: num(ac?.getAttribute('stride'), 1) || 1, offset: num(ac?.getAttribute('offset')) } : null);
    }
    return this.src.get(id);
  }

  /** Read one geometry into a mesh. */
  fill(mesh, inst) {
    let geo = this.ids.get(ref(inst));
    if (geo?.localName === 'controller') geo = this.ids.get(ref(one(geo, 'skin'), 'source'));
    const body = one(geo, 'mesh');
    if (!body) return;
    const bind = new Map([...inst.getElementsByTagNameNS('*', 'instance_material')].map((e) => [e.getAttribute('symbol'), ref(e, 'target')]));
    const tris = [], lines = [], { C } = this;
    for (const pr of body.children) {
      const kind = pr.localName;
      if (!/^(triangles|polylist|polygons|tristrips|trifans|lines|linestrips)$/.test(kind)) continue;
      const sym = /^line/.test(kind) ? null : pr.getAttribute('material'), mat = sym ? this.look(bind.get(sym) || sym) : 0, M0 = this.reader.doc.mats.get(mat);
      const use = {};
      let wide = 1;
      for (const i of kids(pr, 'input')) {
        const off = num(i.getAttribute('offset')), sem = i.getAttribute('semantic');
        wide = Math.max(wide, off + 1);
        if (sem === 'VERTEX') for (const v of kids(this.ids.get(ref(i, 'source')), 'input')) use[v.getAttribute('semantic')] ||= { off, s: this.source(ref(v, 'source')) };
        else use[sem] ||= { off, s: this.source(ref(i, 'source')) };
      }
      const { POSITION: P, NORMAL: N, TEXCOORD: T } = use;
      if (!P?.s) continue;
      const at = (q, idx, k, n) => { const b = q.s.offset + idx[k * wide + q.off] * q.s.stride, r = []; for (let i = 0; i < n; i++) r.push(q.s.a[b + i] ?? 0); return r; };
      const corner = (idx, k) => ({ p: M.pt(C, at(P, idx, k, 3)), n: N?.s ? norm(M.dir(C, at(N, idx, k, 3))) : null, t: T?.s ? at(T, idx, k, 2) : null });
      const tri = (a, b, c) => {
        // Some programs write both sides of a face the same way round and only turn the
        // normals over, so the normals decide which side this triangle is for.
        if (a.n && b.n && c.n && dot(loopNormal([a.p, b.p, c.p]), add(add(a.n, b.n), c.n)) < 0) [b, c] = [c, b];
        tris.push({ p: [a.p, b.p, c.p], n: a.n && b.n && c.n && [a.n, b.n, c.n], mat, uv: M0?.img && a.t && b.t && c.t ? mapFrom([a.p, b.p, c.p], [a.t, b.t, c.t]) : null, ...(!this.ours && mat && { back: mat }) });
      };
      const face = (rings) => {
        const all = rings.flat();
        if (all.length < 3) return;
        if (all.length === 3) return tri(...all);
        const n = norm(loopNormal(rings[0].map((c) => c.p))), [u, w] = basis(n), flat = (c) => [dot(c.p, u), dot(c.p, w)], t = triangulate(rings.map((r) => r.map(flat)));
        for (let i = 0; i < t.length; i += 3) { const k = [all[t[i]], all[t[i + 1]], all[t[i + 2]]]; if (area2(k.map(flat)) < 0) k.reverse(); tri(...k); }
      };
      const strip = (p) => { const idx = nums(p), n = Math.floor(idx.length / wide); return Array.from({ length: n }, (_, k) => corner(idx, k)); };
      for (const p of kids(pr, 'p')) {
        const c = strip(p);
        if (kind === 'triangles') for (let i = 0; i + 2 < c.length; i += 3) tri(c[i], c[i + 1], c[i + 2]);
        else if (kind === 'polylist') { let i = 0; for (const n of nums(one(pr, 'vcount'))) { face([c.slice(i, i + n)]); i += n; } }
        else if (kind === 'polygons') face([c]);
        else if (kind === 'tristrips') for (let i = 0; i + 2 < c.length; i++) i % 2 ? tri(c[i + 1], c[i], c[i + 2]) : tri(c[i], c[i + 1], c[i + 2]);
        else if (kind === 'trifans') for (let i = 1; i + 1 < c.length; i++) tri(c[0], c[i], c[i + 1]);
        else if (kind === 'lines') for (let i = 0; i + 1 < c.length; i += 2) lines.push([c[i].p, c[i + 1].p]);
        else for (let i = 0; i + 1 < c.length; i++) lines.push([c[i].p, c[i + 1].p]);
      }
      for (const ph of kids(pr, 'ph')) face([strip(one(ph, 'p')), ...kids(ph, 'h').map(strip)]);
    }
    addTriangles(mesh, this.reader.bothSides(tris), lines);
  }

  // Nodes become groups; a node used several times becomes a component.

  parts(node) { return [...node.children].filter((c) => /^(node|instance_(geometry|controller|node))$/.test(c.localName)); }
  name(node) { return label(node.getAttribute('name') || node.getAttribute('id') || 'Group'); }

  inside(node, def) {
    for (const c of this.parts(node)) {
      if (c.localName === 'node') {
        // Many programs wrap bare geometry in a node of its own.
        const bare = this.parts(c), k = !this.matrix(c) && bare.every((x) => /geometry|controller/.test(x.localName));
        if (k) for (const g of bare) this.fill(def.mesh, g); else { const q = this.kidOf(c); if (q) def.kids.push(q); }
      } else if (c.localName === 'instance_node') { const t = this.ids.get(ref(c)), d = t && this.defOf(t); if (d) def.kids.push(this.reader.kid(d, this.matrix(t) || M.identity())); }
      else this.fill(def.mesh, c);
    }
  }

  kidOf(node) {
    let m = this.matrix(node) || M.identity(), n = node;
    for (;;) {
      const p = this.parts(n);
      if (p.length !== 1) break;
      if (p[0].localName === 'node') { n = p[0]; m = M.mul(m, this.matrix(n) || M.identity()); continue; }
      if (p[0].localName !== 'instance_node') break;
      n = this.ids.get(ref(p[0]));
      if (!n) return null;
      m = M.mul(m, this.matrix(n) || M.identity());
      if (this.parts(n).length !== 1 || this.parts(n)[0].localName !== 'instance_node') break;
    }
    const d = this.defOf(n);
    return d && this.reader.kid(d, m);
  }

  defOf(node) {
    const have = this.defs.get(node);
    if (have) { have.uses++; return have.def; }
    if (have === null) return null; // empty, or a node inside itself
    this.defs.set(node, null);
    const d = this.reader.doc.addDef(new Def(this.name(node), true));
    this.inside(node, d);
    if (d.mesh.empty && !d.kids.length) { this.reader.doc.defs.delete(d.id); return null; }
    const mark = kids(node, 'extra').flatMap((x) => kids(x, 'technique')).find((t) => t.getAttribute('profile') === 'PLINTH');
    this.defs.set(node, { def: d, uses: 1, component: text(mark, 'component') === '1' });
    return d;
  }

  scene(name) {
    if (this.top !== undefined) { if (this.top) this.top.uses++; return this.top?.def; }
    const sc = this.ids.get(ref(one(this.root, 'scene', 'instance_visual_scene'))) || this.root.getElementsByTagNameNS('*', 'visual_scene')[0];
    this.top = null;
    if (!sc) return null;
    const d = this.reader.doc.addDef(new Def(name || 'Model', true));
    this.inside(sc, d);
    // One node holding everything is only a wrapper.
    if (d.mesh.empty && d.kids.length === 1 && M.isIdentity(d.kids[0].m)) { const k = this.reader.doc.defs.get(d.kids[0].def); this.reader.doc.defs.delete(d.id); if (name) k.name = name; this.top = { def: k, uses: 1 }; return k; }
    if (d.mesh.empty && !d.kids.length) { this.reader.doc.defs.delete(d.id); return null; }
    this.top = { def: d, uses: 1 };
    return d;
  }

  finish() { for (const d of [...this.defs.values(), this.top]) if (d) d.def.group = d.uses < 2 && !d.component; }
}

// Writing ------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
/** COLLADA names can't have spaces or start with a digit; SketchUp uses underscores too. */
const plain = (t) => { const n = String(t).replace(/[^\p{L}\p{N}._-]+/gu, '_'); return /^[\p{L}_]/u.test(n) ? n : `_${n}`; };
const dec = (v, n) => { const s = v.toFixed(n), t = s.includes('.') ? s.replace(/\.?0+$/, '') : s; return t === '-0' ? '0' : t; };
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'picture';
const PLAIN = '#f4f3ee', DARK = [0.09, 0.125, 0.11];
const LIMIT = 20000; // Google Earth reads at most 21,845 triangles from one geometry

/**
 * A .kmz of the whole visible model.
 * kind 'model': a textured COLLADA model for Google Earth Pro, SketchUp and 3D programs.
 * kind 'shapes': coloured polygons, which Google Earth in a browser or on a phone can show.
 */
export function writeKMZ(doc, { name, geo, kind = 'model', edges = true }) {
  const box = doc.defBox(doc.root), size = Math.max(5, box.radius), files = {};
  const look = `<LookAt><longitude>${dec(geo.lon, 9)}</longitude><latitude>${dec(geo.lat, 9)}</latitude><altitude>${dec(box.center[2], 2)}</altitude><heading>${dec(((geo.heading || 0) + 330) % 360, 1)}</heading><tilt>62</tilt><range>${dec(size * 4.2, 1)}</range><altitudeMode>relativeToGround</altitudeMode></LookAt>`;
  let body;
  if (kind === 'shapes') body = shapesKML(doc, geo, edges);
  else {
    const { dae, pics } = writeDAE(doc, name, edges);
    files['models/model.dae'] = strToU8(dae);
    for (const [f, b] of pics) files[`textures/${f}`] = [b, { level: 0 }];
    const [lat, lon] = toEarth(geo, 0, 0);
    body = `<Placemark><name>${esc(name)}</name><Model id="model"><altitudeMode>relativeToGround</altitudeMode><Location><longitude>${dec(lon, 12)}</longitude><latitude>${dec(lat, 12)}</latitude><altitude>${dec(geo.alt || 0, 4)}</altitude></Location><Orientation><heading>${dec(geo.heading || 0, 4)}</heading><tilt>0</tilt><roll>0</roll></Orientation><Scale><x>1</x><y>1</y><z>1</z></Scale><Link><href>models/model.dae</href></Link>${pics.size ? `<ResourceMap>${[...pics.keys()].map((f) => `<Alias><targetHref>textures/${f}</targetHref><sourceHref>../textures/${f}</sourceHref></Alias>`).join('')}</ResourceMap>` : ''}</Model></Placemark>`;
  }
  files['plinth/model.json'] = strToU8(JSON.stringify(visibleCopy(doc, name, files)));
  const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>${esc(name)}</name><open>1</open>${look}\n${body}\n</Document>\n</kml>\n`;
  return zipSync({ 'doc.kml': strToU8(kml), ...files }, { level: 6 });
}

/** The model as saved by Plinth, without anything hidden, sharing pictures with the zip. */
function visibleCopy(doc, name, files) {
  const data = doc.toJSON({ name }), shown = (k) => !k.hide && !doc.tagHidden(k.tag), by = new Map(data.defs.map((d) => [d.id, d])), keep = new Set();
  const visit = (id) => { if (keep.has(id)) return; keep.add(id); const d = by.get(id); d.kids = d.kids.filter(shown); for (const k of d.kids) visit(k.def); };
  visit(data.root);
  data.defs = data.defs.filter((d) => keep.has(d.id));
  data.mats = data.mats.map((m) => {
    if (!m.img) return m;
    const ext = Object.entries(MIME).find(([, v]) => m.img.startsWith(`data:${v}`))?.[0] || 'jpg', f = `textures/${slug(m.name)}-${m.id}.${ext === 'jpeg' ? 'jpg' : ext}`;
    files[f] ||= [fromDataURL(m.img), { level: 0 }];
    return { ...m, img: `zip:${f}` };
  });
  return data;
}

function writeDAE(doc, name, edges) {
  const mats = new Map(), pics = new Map(), geos = [], nodes = new Map(), shown = (k) => !k.hide && !doc.tagHidden(k.tag);
  const file = new Map();
  /** Register a material; `single` ones show from one side only. */
  const useMat = (id, single) => {
    const key = `mat${id}${single ? '-front' : ''}`;
    if (mats.has(key)) return key;
    const m = id ? doc.mats.get(id) : null, pic = m && textureCanvas(m);
    let f = '';
    if (pic) {
      f = file.get(id);
      if (!f) {
        const url = m.img || pic.toDataURL('image/jpeg', 0.88), ext = Object.entries(MIME).find(([, v]) => url.startsWith(`data:${v}`))?.[0] || 'jpg';
        f = `${slug(m.name)}-${id}.${ext === 'jpeg' ? 'jpg' : ext}`;
        file.set(id, f);
        pics.set(f, fromDataURL(url));
      }
    }
    mats.set(key, { key, m, f, single });
    return key;
  };

  const geometry = (def, inherit) => {
    const c = cacheOf(def), base = `geo${def.id}-${inherit}`, parts = [], uses = [];
    let g = null;
    const fresh = () => { g = { v: new Map(), pos: [], n: new Map(), nor: [], t: new Map(), uv: [], tris: new Map(), lines: [], count: 0 }; parts.push(g); uses.push(new Set()); };
    const put = (map, arr, key, vals) => { let i = map.get(key); if (i === undefined) { i = map.size; map.set(key, i); arr.push(...vals); } return i; };
    const vertex = (vid) => put(g.v, g.pos, vid, def.mesh.pos(vid).map((x) => dec(x, 7)));
    for (const q of c.groups) {
      const front = q.mat || inherit || 0, back = q.back && q.back !== front ? q.back : 0;
      for (const [id, uv, placed, turned] of back ? [[front, c.uv, q.placed & 1, false], [back, c.uvb || c.uv, q.placed & 2, true]] : [[front, c.uv, q.placed & 1, false]]) {
        const key = useMat(id, !!back), [w, h] = placed ? [1, 1] : doc.mats.get(id)?.size || [1, 1];
        for (let i = q.start; i < q.start + q.count; i += 3) {
          if (!g || g.count >= LIMIT) fresh();
          uses[parts.length - 1].add(key);
          if (!g.tris.has(key)) g.tris.set(key, []);
          const p = g.tris.get(key);
          for (const j of turned ? [i + 2, i + 1, i] : [i, i + 1, i + 2]) {
            const n = [0, 1, 2].map((k) => dec(c.nor[j * 3 + k] * (turned ? -1 : 1), 5)), t = [dec(uv[j * 2] / w, 6), dec(uv[j * 2 + 1] / h, 6)];
            p.push(vertex(c.cid[j]), put(g.n, g.nor, n.join(' '), n), put(g.t, g.uv, t.join(' '), t));
          }
          g.count++;
        }
      }
    }
    for (let k = 0; k < c.eid.length; k++) {
      if (c.ek[k] !== KIND.loose && (!edges || c.ek[k] === KIND.soft)) continue;
      if (!g || g.lines.length > LIMIT * 2) fresh();
      g.lines.push(vertex(c.vid[c.ea[k * 2]]), vertex(c.vid[c.ea[k * 2 + 1]]));
    }
    return parts.map((q, i) => {
      const id = `${base}-${i}`, src = (s, arr, names) => `<source id="${id}-${s}"><float_array id="${id}-${s}-array" count="${arr.length}">${arr.join(' ')}</float_array><technique_common><accessor source="#${id}-${s}-array" count="${arr.length / names.length}" stride="${names.length}">${names.map((n) => `<param name="${n}" type="float"/>`).join('')}</accessor></technique_common></source>`;
      geos.push(`<geometry id="${id}" name="${plain(def.name)}"><mesh>${src('pos', q.pos, ['X', 'Y', 'Z'])}${q.nor.length ? src('nor', q.nor, ['X', 'Y', 'Z']) + src('uv', q.uv, ['S', 'T']) : ''}<vertices id="${id}-vtx"><input semantic="POSITION" source="#${id}-pos"/></vertices>${[...q.tris].map(([m, p]) => `<triangles material="${m}" count="${p.length / 9}"><input semantic="VERTEX" source="#${id}-vtx" offset="0"/><input semantic="NORMAL" source="#${id}-nor" offset="1"/><input semantic="TEXCOORD" source="#${id}-uv" offset="2" set="0"/><p>${p.join(' ')}</p></triangles>`).join('')}${q.lines.length ? `<lines material="edges" count="${q.lines.length / 2}"><input semantic="VERTEX" source="#${id}-vtx" offset="0"/><p>${q.lines.join(' ')}</p></lines>` : ''}</mesh></geometry>`);
      const bind = [...uses[i]].map((m) => `<instance_material symbol="${m}" target="#${m}"><bind_vertex_input semantic="UVSET0" input_semantic="TEXCOORD" input_set="0"/></instance_material>`);
      if (q.lines.length) { bind.push('<instance_material symbol="edges" target="#edges"/>'); mats.has('edges') || mats.set('edges', { key: 'edges', line: true }); }
      return `<instance_geometry url="#${id}"><bind_material><technique_common>${bind.join('')}</technique_common></bind_material></instance_geometry>`;
    }).join('');
  };
  const place = (k, inherit) => {
    const d = doc.defs.get(k.def), m = k.m, id = nodeFor(d, k.mat || inherit);
    return `<node name="${plain(k.name || d.name)}" type="NODE"><matrix sid="transform">${[0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15].map((i) => dec(m[i], 10)).join(' ')}</matrix><instance_node url="#${id}"/></node>`;
  };
  const contents = (def, inherit) => geometry(def, inherit) + def.kids.filter(shown).map((k) => place(k, inherit)).join('');
  const nodeFor = (def, inherit) => {
    const id = `node${def.id}-${inherit}`;
    if (!nodes.has(id)) { nodes.set(id, ''); nodes.set(id, `<node id="${id}" name="${plain(def.name)}" type="NODE">${contents(def, inherit)}${def.group ? '' : '<extra><technique profile="PLINTH"><component>1</component></technique></extra>'}</node>`); }
    return id;
  };
  const scene = contents(doc.root, 0), now = new Date().toISOString().replace(/\.\d+Z/, 'Z');
  const rgb = (c) => [1, 3, 5].map((i) => dec(parseInt(c.slice(i, i + 2), 16) / 255, 5)).join(' ');
  const effects = [...mats.values()].map(({ key, m, f, single, line }) => {
    const a = m?.alpha ?? 1;
    return `<effect id="${key}-fx"><profile_COMMON>${f ? `<newparam sid="${key}-surface"><surface type="2D"><init_from>img-${slug(f)}</init_from></surface></newparam><newparam sid="${key}-sampler"><sampler2D><source>${key}-surface</source></sampler2D></newparam>` : ''}<technique sid="COMMON"><lambert><emission><color>0 0 0 1</color></emission><ambient><color>0 0 0 1</color></ambient><diffuse>${f ? `<texture texture="${key}-sampler" texcoord="UVSET0"/>` : `<color>${line ? DARK.join(' ') : rgb(m ? m.color : PLAIN)} 1</color>`}</diffuse><transparent opaque="A_ONE"><color>1 1 1 1</color></transparent><transparency><float>${dec(a, 3)}</float></transparency></lambert></technique><extra><technique profile="GOOGLEEARTH"><double_sided>${single ? 0 : 1}</double_sided></technique></extra></profile_COMMON></effect>`;
  });
  const materials = [...mats.values()].map(({ key, m, line }) => {
    const lib = !m ? 'default' : m.key && BUILTIN.get(m.key)?.color === m.color && (BUILTIN.get(m.key).alpha ?? 1) === (m.alpha ?? 1) ? m.key : '';
    return `<material id="${key}" name="${plain(line ? 'Edges' : m ? m.name : 'Default')}"><instance_effect url="#${key}-fx"/>${lib && !line ? `<extra><technique profile="PLINTH"><key>${lib}</key></technique></extra>` : ''}</material>`;
  });
  const dae = `<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><contributor><authoring_tool>Plinth</authoring_tool></contributor><created>${now}</created><modified>${now}</modified><unit name="meter" meter="1"/><up_axis>Z_UP</up_axis></asset>\n${pics.size ? `<library_images>${[...pics.keys()].map((f) => `<image id="img-${slug(f)}" name="${plain(f)}"><init_from>../textures/${f}</init_from></image>`).join('')}</library_images>\n` : ''}<library_materials>${materials.join('')}</library_materials>\n<library_effects>${effects.join('')}</library_effects>\n<library_geometries>${geos.join('\n')}</library_geometries>\n${nodes.size ? `<library_nodes>${[...nodes.values()].join('\n')}</library_nodes>\n` : ''}<library_visual_scenes><visual_scene id="scene" name="scene"><node id="model" name="${plain(name)}" type="NODE">${scene}</node></visual_scene></library_visual_scenes>\n<scene><instance_visual_scene url="#scene"/></scene></COLLADA>\n`;
  return { dae, pics };
}

function shapesKML(doc, geo, edges) {
  const groups = new Map(), styles = new Map();
  const kmlColor = (hex, a) => hex2(a) + hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3);
  doc.walk((it) => {
    const top = it.path.length ? doc.root.kid(it.path[0]) : null, name = top ? top.name || doc.defs.get(top.def).name : 'Model', { mesh } = it.def;
    const spot = (id) => { const p = M.pt(it.m, mesh.pos(id)), [lat, lon] = toEarth(geo, p[0], p[1]); return `${dec(lon, 12)},${dec(lat, 12)},${dec(p[2] + (geo.alt || 0), 6)}`; };
    const group = (color, line) => {
      const k = `${it.path[0] || 0}|${color}|${line}`, st = `s${color}${line ? 'l' : ''}`;
      if (!groups.has(k)) groups.set(k, { name, st, geo: [] });
      if (!styles.has(st)) styles.set(st, `<Style id="${st}"><LineStyle><color>ff1c2017</color><width>${edges || line ? 1.2 : 0}</width></LineStyle><PolyStyle><color>${color}</color><outline>${edges ? 1 : 0}</outline></PolyStyle></Style>`);
      return groups.get(k).geo;
    };
    const ring = (l) => `<LinearRing><coordinates>${[...l, l[0]].map(spot).join(' ')}</coordinates></LinearRing>`;
    for (const f of mesh.F.values()) {
      if (f.hide) continue;
      const m = doc.mats.get(f.mat || it.mat);
      group(kmlColor(m ? m.color : PLAIN, m?.alpha ?? 1), false).push(`<Polygon><altitudeMode>relativeToGround</altitudeMode><outerBoundaryIs>${ring(f.loops[0])}</outerBoundaryIs>${f.loops.slice(1).map((l) => `<innerBoundaryIs>${ring(l)}</innerBoundaryIs>`).join('')}</Polygon>`);
    }
    for (const e of mesh.E.values()) if (!e.f.size && !e.hide) group('ff1c2017', true).push(`<LineString><altitudeMode>relativeToGround</altitudeMode><coordinates>${spot(e.a)} ${spot(e.b)}</coordinates></LineString>`);
  });
  return [...styles.values()].join('') + '\n' + [...groups.values()].map((g) => `<Placemark><name>${esc(g.name)}</name><styleUrl>#${g.st}</styleUrl>${g.geo.length > 1 ? `<MultiGeometry>${g.geo.join('')}</MultiGeometry>` : g.geo[0]}</Placemark>`).join('\n');
}
