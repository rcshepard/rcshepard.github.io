// Example models, built with the same operations the tools use.
import { Doc, Def, newId } from './doc.js';
import { M, dot, len, norm, mul, add } from './vec.js';
import { Mesh } from './mesh.js';
import { pushPull, loopSegs, ringPoints, solidBoolean, followPath } from './ops.js';
import { BUILTIN } from './textures.js';

const all = (m) => m.extract(m.E.keys(), [...m.F.keys()]);

/** A flat outline pulled along a vector into a closed solid. */
function extrude(pts, v, curve = null) {
  const m = new Mesh(), d = norm(v), c = curve ? m.newCurve(curve) : 0;
  const f = m.draw(loopSegs(pts, { curve: c }), { up: d }).faces[0];
  pushPull(m, f, len(v) * (dot(m.F.get(f).n, d) > 0 ? 1 : -1), { viewer: add(pts[0], mul(d, 1e4)) });
  return m;
}
const box = (x, y, z, w, d, h) => extrude([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]], [0, 0, h]);
const paint = (m, fn) => { for (const f of m.F.values()) f.mat = typeof fn === 'function' ? fn(f, m.faceCenter(f.id)) || 0 : fn; return m; };

/** Cut a shape through a wall: draw it on the wall, then push it in. */
function cut(m, pts, into) {
  m.draw(loopSegs(pts), { up: mul(into, -1) });
  const c = mul(pts.reduce(add), 1 / pts.length), n = norm(into);
  for (const f of m.F.values()) if (Math.abs(Math.abs(dot(f.n, n)) - 1) < 1e-6 && Math.abs(dot(f.n, c) - f.d) < 1e-6 && m.facePoly(f.id).has(c))
    return pushPull(m, f.id, dot(f.n, n) > 0 ? len(into) : -len(into), { viewer: add(c, mul(n, -1e3)) });
  return null;
}

class Maker {
  constructor() { this.doc = new Doc(); }
  mat(key) {
    for (const m of this.doc.mats.values()) if (m.key === key) return m.id;
    const b = BUILTIN.get(key), m = { id: newId(), key, name: b.name, color: b.color, alpha: b.alpha ?? 1, tex: b.tex || null, size: b.size, turn: !!b.turn };
    this.doc.mats.set(m.id, m);
    return m.id;
  }
  def(name, meshes, group = true) {
    const d = this.doc.addDef(new Def(name, group));
    for (const m of [meshes].flat()) d.mesh.insert(all(m));
    return d;
  }
  put(def, m = M.identity(), into = this.doc.root) { into.kids.push({ id: newId(), def: def.id, m, name: '', mat: 0, hide: false, lock: false, tag: 0 }); return this; }
  dim(a, b, off) { this.doc.root.dims.push({ id: newId(), a, b, off }); return this; }
  done() { for (const d of this.doc.defs.values()) this.doc.touch(d); this.doc.baseline(); return this.doc; }
}

function cabin() {
  const k = new Maker(), at = (x, y, z) => M.move([x, y, z]);
  const red = k.mat('lapred'), white = k.mat('white'), slate = k.mat('shingle'), conc = k.mat('concrete'), pine = k.mat('pine'), oak = k.mat('oak'), glass = k.mat('glass'), brick = k.mat('brick');
  const W = 6, D = 4.2, H = 2.4, R = 3.95, T = 0.15, F = 0.3;

  k.put(k.def('Slab', paint(box(-0.1, -0.1, 0, W + 0.2, D + 0.2, F), conc)));

  let walls = solidBoolean(extrude([[0, 0, 0], [0, D, 0], [0, D, H], [0, D / 2, R], [0, 0, H]], [W, 0, 0]), box(T, T, -1, W - 2 * T, D - 2 * T, 8), 'subtract');
  const front = (x, z, w, h) => [[x, 0, z], [x + w, 0, z], [x + w, 0, z + h], [x, 0, z + h]];
  const side = (y, z, w, h) => [[W, y, z], [W, y + w, z], [W, y + w, z + h], [W, y, z + h]];
  cut(walls, front(2.55, 0, 0.95, 2.05), [0, T, 0]);
  cut(walls, front(0.75, 0.95, 1.2, 1.1), [0, T, 0]);
  cut(walls, front(4.1, 0.95, 1.2, 1.1), [0, T, 0]);
  cut(walls, side(0.75, 0.95, 1.2, 1.1), [-T, 0, 0]);
  cut(walls, side(2.25, 0.95, 1.2, 1.1), [-T, 0, 0]);
  paint(walls, (f, c) => (Math.abs(c[0]) < 1e-6 || Math.abs(c[0] - W) < 1e-6 || Math.abs(c[1]) < 1e-6 || Math.abs(c[1] - D) < 1e-6 ? red : white));
  k.put(k.def('Walls', walls), at(0, 0, F));

  // One window, used four times: change it once and they all change.
  const frame = solidBoolean(box(-0.05, -0.04, -0.05, 1.3, 0.14, 1.2), box(0.05, -1, 0.05, 1.1, 2, 1), 'subtract');
  const pane = new Mesh();
  pane.draw(loopSegs([[0.05, 0.06, 0.05], [1.15, 0.06, 0.05], [1.15, 0.06, 1.05], [0.05, 0.06, 1.05]]), { up: [0, -1, 0] });
  const win = k.def('Window', [paint(frame, white), paint(box(0.57, 0.02, 0.05, 0.06, 0.06, 1), white), paint(pane, glass)], false);
  for (const m of [at(0.75, 0, F + 0.95), at(4.1, 0, F + 0.95)]) k.put(win, m);
  for (const y of [0.75, 2.25]) k.put(win, M.mul(at(W, y, F + 0.95), M.rot([0, 0, 1], Math.PI / 2)));

  const knob = extrude(ringPoints([0.82, 0, 1], [0, -1, 0], 0.035, 12), [0, -0.06, 0], { kind: 'circle', center: [0.82, 0, 1], normal: [0, -1, 0], radius: 0.035 });
  const door = box(0, 0, 0, 0.95, 0.05, 2.05);
  for (const z of [0.2, 1.15]) cut(door, [[0.14, 0, z], [0.81, 0, z], [0.81, 0, z + 0.72], [0.14, 0, z + 0.72]], [0, 0.015, 0]);
  k.put(k.def('Door', [paint(door, oak), paint(knob, k.mat('graphite'))], false), at(2.55, 0.05, F));

  const s = (R - H) / (D / 2), o = 0.42, t = 0.17, e = H - o * s;
  const roof = extrude([[-0.4, -o, e], [-0.4, D / 2, R], [-0.4, D + o, e], [-0.4, D + o, e + t], [-0.4, D / 2, R + t], [-0.4, -o, e + t]], [W + 0.8, 0, 0]);
  k.put(k.def('Roof', paint(roof, (f) => (f.n[2] > 0.3 ? slate : white))), at(0, 0, F));

  const cap = box(-0.08, -0.08, 4.5, 0.76, 0.76, 0.09);
  k.put(k.def('Chimney', [paint(box(0, 0, 0, 0.6, 0.6, 4.5), brick), paint(cap, conc)]), at(4.5, 2.9, F));

  const board = k.def('Deck board', paint(box(0, 0, 0, W, 0.14, 0.03), pine), false);
  for (let i = 0; i < 11; i++) k.put(board, at(0, -0.26 - i * 0.152, F - 0.03));
  const beam = k.def('Joist', paint(box(0, 0, 0, 0.06, 1.66, F - 0.03), pine), false);
  for (let i = 0; i < 6; i++) k.put(beam, at(0.02 + i * 1.18, -1.77, 0));
  k.put(k.def('Step', paint(box(0, 0, 0, 1.4, 0.32, 0.15), conc)), at(2.32, -2.12, 0));

  const tree = [paint(extrude(ringPoints([0, 0, 0], [0, 0, 1], 0.11, 10), [0, 0, 0.8], { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 0.11 }), k.mat('brown'))];
  for (const [z, r, h] of [[0.75, 0.95, 1.5], [1.6, 0.75, 1.35], [2.4, 0.52, 1.25]]) tree.push(paint(cone([0, 0, z], r, h, 14), k.mat('green')));
  const fir = k.def('Fir tree', tree, false);
  k.put(fir, at(-1.7, 3.6, 0)).put(fir, M.mul(at(7.9, 4.9, 0), M.scale(1.25, 1.25, 1.3))).put(fir, M.mul(at(-2.5, 0.9, 0), M.scale(0.75, 0.75, 0.7)));

  k.dim([0, -1.94, 0], [W, -1.94, 0], [0, -0.75, 0]);
  k.dim([W + 0.4, D / 2, 0], [W + 0.4, D / 2, F + R + t], [0, D / 2 + 1, 0]);
  return k.done();
}

function cone(c, r, h, sides) {
  const m = new Mesh(), rim = ringPoints(c, [0, 0, 1], r, sides).map((p) => m.addVertex(p)), tip = m.addVertex(add(c, [0, 0, h])), id = m.newCurve({ kind: 'circle', center: c, normal: [0, 0, 1], radius: r });
  rim.forEach((v, i) => m._newEdge(v, rim[(i + 1) % sides], { curve: id }));
  rim.forEach((v) => m._newEdge(v, tip, { soft: true }));
  rim.forEach((v, i) => m._newFace([[v, rim[(i + 1) % sides], tip]]));
  m._newFace([[...rim].reverse()]);
  return m;
}

function birdhouse() {
  const k = new Maker(), pine = k.mat('pine'), oak = k.mat('oak'), walnut = k.mat('walnut');
  const w = 0.14, h = 0.2, d = 0.16, t = 0.018, Z0 = 0.518, at = (x, y, z) => M.move([x - w / 2, y - d / 2, z + Z0]);
  const gable = (y) => [[0, y, 0], [w, y, 0], [w, y, h], [w / 2, y, h + w / 2], [0, y, h]];

  const front = extrude(gable(0), [0, t, 0]);
  cut(front, ringPoints([w / 2, 0, 0.155], [0, -1, 0], 0.017, 24), [0, t, 0]);
  k.put(k.def('Front', paint(front, pine), false), at(0, 0, 0));
  k.put(k.def('Back', paint(extrude(gable(0), [0, t, 0]), pine), false), at(0, d - t, 0));
  const side = k.def('Side', paint(box(0, 0, 0, t, d - 2 * t, h - 0.001), pine), false);
  k.put(side, at(0, t, 0)).put(side, at(w - t, t, 0));
  k.put(k.def('Floor', paint(box(0, 0, 0, w - 2 * t, d - 2 * t, t), pine), false), at(t, t, 0));

  const q = Math.SQRT1_2, L = w * q + 0.05, top = [w / 2, h + w / 2], y0 = -0.03, along = [0, d + 0.06, 0];
  const p = (a, b) => [top[0] + a, y0, top[1] + b];
  k.put(k.def('Roof right', paint(extrude([p(0, 0), p(q * L, -q * L), p(q * L + q * t, -q * L + q * t), p(q * t, q * t)], along), walnut), false), at(0, 0, 0));
  k.put(k.def('Roof left', paint(extrude([p(q * t, q * t), p(-q * L, -q * L), p(-q * L - q * t, -q * L + q * t), p(0, 2 * q * t)], along), walnut), false), at(0, 0, 0));
  k.put(k.def('Perch', paint(extrude(ringPoints([w / 2, 0, 0.115], [0, -1, 0], 0.005, 12), [0, -0.05, 0], { kind: 'circle', center: [w / 2, 0, 0.115], normal: [0, -1, 0], radius: 0.005 }), oak), false), at(0, 0, 0));

  // The post is turned: a flat profile run around a circle with Follow path.
  const post = new Mesh(), ring = post.newCurve({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 0.1 });
  const path = post.draw(loopSegs(ringPoints([0, 0, 0], [0, 0, 1], 0.1, 24), { curve: ring }), { up: [0, 0, 1] });
  post.erase([], path.faces);
  const prof = [[0, 0.018], [0.055, 0.018], [0.055, 0.034], [0.034, 0.05], [0.024, 0.075], [0.02, 0.11], [0.022, 0.36], [0.034, 0.385], [0.034, 0.4], [0.02, 0.42], [0.03, 0.47], [0.05, 0.5], [0.05, Z0], [0, Z0]];
  const face = post.draw(loopSegs(prof.map(([x, z]) => [x, 0, z])), { up: [0, -1, 0] }).faces[0];
  followPath(post, face, path.edges);
  post.erase(path.edges.filter((e) => post.E.has(e) && !post.E.get(e).f.size));
  post.healVertex(0);
  k.put(k.def('Turned post', paint(post, oak), false));
  k.put(k.def('Base', paint(box(-0.12, -0.12, 0, 0.24, 0.24, 0.018), oak), false));

  k.dim([-w / 2, -d / 2, Z0], [w / 2, -d / 2, Z0], [0, -0.055, 0]);
  k.dim([0.12, -0.12, 0], [0.12, -0.12, Z0], [0.07, 0, 0]);
  return k.done();
}

const deg = Math.PI / 180;
export const EXAMPLES = {
  cabin: { name: 'Cabin', unit: 'm', build: cabin, view: [122 * deg, -17 * deg], style: { shadows: true, month: 6, hour: 14.5 } },
  birdhouse: { name: 'Birdhouse', unit: 'cm', build: birdhouse, view: [118 * deg, -14 * deg], style: { shadows: true, month: 7, hour: 14.5 } },
};
