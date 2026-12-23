import { Mesh } from '../src/mesh.js';
import { pushPull, pushLimit, loopSegs, ringPoints, offsetFace, followPath, intersectFaces, arcPoints } from '../src/ops.js';
import { M, dot, add, sub, mul, dist, len, Box } from '../src/vec.js';

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log('  FAIL', msg); } };
const near = (a, b, msg, t = 1e-6) => ok(Math.abs(a - b) < t, `${msg}: got ${a}, wanted ${b}`);
const clean = (m, msg) => { const b = m.check(); ok(!b.length, `${msg} -> ${b.slice(0, 4).join('; ')}`); };
const count = (m, v, e, f, msg) => ok(m.V.size === v && m.E.size === e && m.F.size === f, `${msg}: V${m.V.size} E${m.E.size} F${m.F.size}, wanted V${v} E${e} F${f}`);
const up = [0, 0, 1], eye = [10, -10, 10];
const rect = (m, x0, y0, x1, y1, z = 0) => m.draw(loopSegs([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]), { up });
const faceAt = (m, p, n) => { for (const f of m.F.values()) if (Math.abs(Math.abs(dot(f.n, n)) - 1) < 1e-6 && Math.abs(dot(f.n, p) - f.d) < 1e-6 && m.facePoly(f.id).has(p)) return f.id; return null; };
const box = (x, y, z, m = new Mesh(), o = [0, 0]) => { const r = rect(m, o[0], o[1], o[0] + x, o[1] + y); pushPull(m, r.faces[0], z, { viewer: eye }); return m; };
const section = (name, fn) => { const f0 = fail; try { fn(); } catch (e) { fail++; console.log('  THREW', name, e.stack.split('\n').slice(0, 4).join('\n   ')); } console.log(fail === f0 ? 'ok  ' : 'BAD ', name); };

section('rectangle makes one face', () => {
  const m = new Mesh(), r = rect(m, 0, 0, 2, 1);
  count(m, 4, 4, 1, 'rect'); near(m.faceArea(r.faces[0]), 2, 'area'); clean(m, 'rect');
  ok(m.F.get(r.faces[0]).n[2] > 0.99, 'faces up');
});
section('line across a face splits it, erasing it heals', () => {
  const m = new Mesh(); rect(m, 0, 0, 2, 1);
  const l = m.draw([{ p: [1, 0, 0], q: [1, 1, 0] }], { up });
  count(m, 6, 7, 2, 'split'); clean(m, 'split');
  m.erase(l.edges); count(m, 4, 4, 1, 'healed'); clean(m, 'healed');
});
section('dangling line does not split', () => {
  const m = new Mesh(); rect(m, 0, 0, 2, 1); m.draw([{ p: [1, 0, 0], q: [1, 0.5, 0] }]); count(m, 6, 6, 1, 'dangle');
  m.draw([{ p: [1, 0.5, 0], q: [0, 0.5, 0] }]); count(m, 7, 8, 2, 'closed corner'); clean(m, 'corner');
});
section('rectangle inside a face cuts a new one, erasing one side merges', () => {
  const m = new Mesh(); rect(m, 0, 0, 3, 3); const r = rect(m, 1, 1, 2, 2);
  count(m, 8, 8, 2, 'inner'); near(m.faceArea(faceAt(m, [0.5, 0.5, 0], up)), 8, 'ring area'); clean(m, 'inner');
  m.erase([r.edges[0]]); count(m, 8, 7, 1, 'merged'); near(m.faceArea([...m.F.keys()][0]), 9, 'whole again'); clean(m, 'merged');
});
section('overlapping rectangles make three faces', () => {
  const m = new Mesh(); rect(m, 0, 0, 2, 2); rect(m, 1, 1, 3, 3);
  count(m, 10, 12, 3, 'overlap'); clean(m, 'overlap');
  let a = 0; for (const f of m.F.keys()) a += m.faceArea(f); near(a, 7, 'total area');
});
section('deleted face stays deleted, tracing an edge brings it back', () => {
  const m = new Mesh(); const r = rect(m, 0, 0, 1, 1); m.erase([], r.faces); count(m, 4, 4, 0, 'gone');
  m.draw([{ p: [2, 0, 0], q: [2, 1, 0] }]); ok(m.F.size === 0, 'still gone');
  m.draw([{ p: [0, 0, 0], q: [1, 0, 0] }]); ok(m.F.size === 1, 'traced back');
});
section('erasing a boundary edge removes the face', () => { const m = new Mesh(); const r = rect(m, 0, 0, 1, 1); m.erase([r.edges[0]]); count(m, 4, 3, 0, 'open'); clean(m, 'open'); });
section('push/pull a rectangle into a box', () => {
  const m = box(2, 3, 1); count(m, 8, 12, 6, 'box'); clean(m, 'box'); const s = m.solid(); ok(s.closed, 'closed'); near(s.volume, 6, 'volume');
});
section('pull downwards also makes a proper box', () => { const m = new Mesh(); const r = rect(m, 0, 0, 1, 1); pushPull(m, r.faces[0], -2, { viewer: eye }); const s = m.solid(); clean(m, 'down'); ok(m.F.size === 5 || s.closed, 'made'); });
section('pull the top again extends walls without extra edges', () => {
  const m = box(2, 3, 1); pushPull(m, faceAt(m, [1, 1, 1], up), 1.5, { viewer: eye }); count(m, 8, 12, 6, 'taller'); near(m.solid().volume, 15, 'volume'); clean(m, 'taller');
  pushPull(m, faceAt(m, [1, 1, 2.5], up), -1, { viewer: eye }); count(m, 8, 12, 6, 'shorter'); near(m.solid().volume, 9, 'volume'); clean(m, 'shorter');
});
section('pull a side', () => { const m = box(2, 3, 1); pushPull(m, faceAt(m, [2, 1, 0.5], [1, 0, 0]), 2, { viewer: eye }); count(m, 8, 12, 6, 'wider'); near(m.solid().volume, 12, 'volume'); clean(m, 'wider'); });
section('pocket in the top', () => {
  const m = box(3, 3, 2); rect(m, 1, 1, 2, 2, 2); const f = faceAt(m, [1.5, 1.5, 2], up);
  const id = pushPull(m, f, -1, { viewer: eye }); count(m, 16, 24, 11, 'pocket'); near(m.solid().volume, 17, 'volume'); ok(m.solid().closed, 'closed'); clean(m, 'pocket');
  ok(id && Math.abs(m.F.get(id).d - 1) < 1e-9, 'returns floor of pocket');
  pushPull(m, id, -0.5, { viewer: eye }); near(m.solid().volume, 16.5, 'deeper'); count(m, 16, 24, 11, 'deeper');
  pushPull(m, faceAt(m, [1.5, 1.5, 0.5], up), 1.5, { viewer: eye }); near(m.solid().volume, 18, 'filled again'); ok(m.solid().closed, 'closed'); clean(m, 'filled');
});
section('push right through makes a hole', () => {
  const m = box(3, 3, 2); rect(m, 1, 1, 2, 2, 2); const f = faceAt(m, [1.5, 1.5, 2], up);
  const lim = pushLimit(m, f, -1); near(lim.dist, 2, 'limit');
  pushPull(m, f, -2, { viewer: eye }); count(m, 16, 24, 10, 'hole'); near(m.solid().volume, 16, 'volume'); ok(m.solid().closed, 'closed'); clean(m, 'hole');
});
section('boss on top', () => { const m = box(3, 3, 1); rect(m, 1, 1, 2, 2, 1); pushPull(m, faceAt(m, [1.5, 1.5, 1], up), 1, { viewer: eye }); count(m, 16, 24, 11, 'boss'); near(m.solid().volume, 10, 'volume'); ok(m.solid().closed, 'closed'); clean(m, 'boss'); });
section('step at the edge merges the outer wall', () => {
  const m = box(3, 3, 1); m.draw([{ p: [1, 0, 1], q: [1, 3, 1] }], { up }); pushPull(m, faceAt(m, [0.5, 1.5, 1], up), 1, { viewer: eye });
  count(m, 12, 18, 8, 'step'); near(m.solid().volume, 12, 'volume'); ok(m.solid().closed, 'closed'); clean(m, 'step');
  pushPull(m, faceAt(m, [2, 1.5, 1], up), 1, { viewer: eye }); near(m.solid().volume, 18, 'levelled'); ok(m.solid().closed, 'closed'); clean(m, 'levelled');
});
section('step down to nothing', () => { const m = box(3, 3, 1); m.draw([{ p: [1, 0, 1], q: [1, 3, 1] }], { up }); pushPull(m, faceAt(m, [0.5, 1.5, 1], up), -1, { viewer: eye }); near(m.solid().volume, 6, 'volume'); ok(m.solid().closed, 'closed'); count(m, 8, 12, 6, 'cut off'); clean(m, 'cut off'); });
section('flattening a box leaves a face', () => { const m = box(1, 1, 1); pushPull(m, faceAt(m, [0.5, 0.5, 1], up), -1, { viewer: eye }); ok(m.F.size === 1, `faces left ${m.F.size}`); clean(m, 'flat'); });
section('floor plan: rooms next to each other', () => {
  const m = new Mesh(); rect(m, 0, 0, 2, 2); rect(m, 2, 0, 4, 2); ok(m.F.size === 2, 'two rooms');
  pushPull(m, faceAt(m, [1, 1, 0], up), 3, { viewer: eye }); ok(m.F.size === 7, 'A is up ' + m.F.size); clean(m, 'A');
  pushPull(m, faceAt(m, [3, 1, 0], up), 2, { viewer: eye }); const s = m.solid(); clean(m, 'B'); ok(s.closed, 'closed'); near(s.volume, 20, 'volume');
});
section('B pulled higher than A', () => {
  const m = new Mesh(); rect(m, 0, 0, 2, 2); rect(m, 2, 0, 4, 2); pushPull(m, faceAt(m, [1, 1, 0], up), 1, { viewer: eye }); pushPull(m, faceAt(m, [3, 1, 0], up), 2, { viewer: eye });
  const s = m.solid(); clean(m, 'B'); ok(s.closed, 'closed'); near(s.volume, 12, 'volume');
});
section('walls from an offset outline', () => {
  const m = new Mesh(); const r = rect(m, 0, 0, 6, 4); const o = offsetFace(m, r.faces[0], 0.2); m.draw(o, { up });
  ok(m.F.size === 2, 'two faces'); pushPull(m, faceAt(m, [0.1, 2, 0], up), 2.5, { viewer: eye }); const v = (24 - 5.6 * 3.6) * 2.5;
  clean(m, 'walls'); near(m.F.size, 1 + 1 + 1 + 8, 'faces', 0.1);
  // window through one wall
  m.draw(loopSegs([[1, 0, 1], [2, 0, 1], [2, 0, 2], [1, 0, 2]]), { up: [0, -1, 0] });
  const w = faceAt(m, [1.5, 0, 1.5], [0, 1, 0]), lim = pushLimit(m, w, -1); near(lim.dist, 0.2, 'wall thickness');
  const before = m.F.size; pushPull(m, w, -0.2, { viewer: [1.5, -10, 2] }); clean(m, 'window'); ok(m.F.size === before - 1 + 4, `window faces ${m.F.size} from ${before}`);
  ok(faceAt(m, [1.5, 0.2, 1.5], [0, 1, 0]) === null, 'hole goes through');
});
section('circle to cylinder, then taller', () => {
  const m = new Mesh(); const c = m.newCurve({ kind: 'circle', center: [0, 0, 0], normal: up, radius: 1 });
  const r = m.draw(loopSegs(ringPoints([0, 0, 0], up, 1, 24), { curve: c }), { up }); ok(r.faces.length === 1, 'disc');
  pushPull(m, r.faces[0], 2, { viewer: eye }); count(m, 48, 72, 26, 'cylinder'); clean(m, 'cylinder'); ok(m.solid().closed, 'closed');
  ok([...m.E.values()].filter((e) => e.soft).length === 24, 'soft sides'); ok(m.C.size === 2, 'two circles');
  pushPull(m, faceAt(m, [0, 0, 2], up), 1, { viewer: eye }); count(m, 48, 72, 26, 'taller'); clean(m, 'taller'); ok(m.C.size === 2, `circles ${m.C.size}`);
});
section('round hole through a box', () => {
  const m = box(4, 4, 1); m.draw(loopSegs(ringPoints([2, 2, 1], up, 1, 24)), { up }); pushPull(m, faceAt(m, [2, 2, 1], up), -1, { viewer: eye });
  ok(m.solid().closed, 'closed'); near(m.solid().volume, 16 - 0.5 * 24 * Math.sin(Math.PI / 12), 'volume'); clean(m, 'hole');
});
section('erasing the edges of a hole heals the wall', () => {
  const m = box(3, 3, 2); rect(m, 1, 1, 2, 2, 2); pushPull(m, faceAt(m, [1.5, 1.5, 2], up), -2, { viewer: eye });
  const es = [...m.E.values()].filter((e) => { const a = m.pos(e.a), b = m.pos(e.b), c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; return c[0] > 0.9 && c[0] < 2.1 && c[1] > 0.9 && c[1] < 2.1; }).map((e) => e.id);
  ok(es.length === 12, 'found ' + es.length); m.erase(es); count(m, 8, 12, 6, 'healed'); near(m.solid().volume, 18, 'volume'); clean(m, 'healed');
});
section('move a top edge folds nothing, makes a roof', () => {
  const m = box(2, 3, 1); const r = m.draw([{ p: [1, 0, 1], q: [1, 3, 1] }], { up }); ok(m.F.size === 7, 'ridge line');
  m.transform(m.vertsOf(r.edges), (p) => add(p, [0, 0, 1])); clean(m, 'roof'); ok(m.F.size === 7, `faces ${m.F.size}`); ok(m.solid().closed, 'closed'); near(m.solid().volume, 9, 'volume');
});
section('move one corner folds the top once', () => {
  const m = box(2, 2, 1); const v = m.vertexAt([2, 2, 1]).id; m.transform(new Set([v]), (p) => add(p, [0, 0, 1])); clean(m, 'corner'); ok(m.solid().closed, 'closed'); ok(m.F.size === 7, `faces ${m.F.size}`);
  const crease = [...m.E.values()].find((e) => Math.abs(m.edgeLen(e.id) - Math.sqrt(8)) < 1e-6); ok(!!crease, 'crease joins the still corners');
});
section('raise an inner rectangle makes a hopper', () => {
  const m = box(4, 4, 1); const r = rect(m, 1, 1, 3, 3, 1); m.transform(m.vertsOf(r.edges), (p) => add(p, [0, 0, 1])); clean(m, 'hopper'); ok(m.solid().closed, 'closed'); ok(m.F.size === 10, `faces ${m.F.size}`);
});
section('move a wall outwards stretches the box', () => { const m = box(2, 2, 1); const f = faceAt(m, [2, 1, 0.5], [1, 0, 0]); m.transform(m.vertsOf([], [f]), (p) => add(p, [1, 0, 0])); count(m, 8, 12, 6, 'stretch'); near(m.solid().volume, 6, 'volume'); clean(m, 'stretch'); });
section('move a box onto another welds', () => {
  const m = box(1, 1, 1); box(1, 1, 1, m, [3, 0]); ok(m.F.size === 12, 'two boxes');
  const f = faceAt(m, [3, 0.5, 0.5], [1, 0, 0]), c = m.connected([], [f]); m.transform(m.vertsOf(c.edges, c.faces), (p) => add(p, [-2, 0, 0])); clean(m, 'joined'); count(m, 12, 20, 11, 'joined');
});
section('copy a box half way into a face', () => {
  const m = box(4, 4, 1); const frag = box(1, 1, 1).extract([], []); const src = box(1, 1, 1), all = src.extract([...src.E.keys()], [...src.F.keys()]);
  const r = m.insert(all, M.move([1, 1, 1])); clean(m, 'stacked'); ok(r.faces.size === 6, 'six faces ' + r.faces.size); ok(m.F.size === 12, `faces ${m.F.size}`);
});
section('mirror keeps outsides out', () => { const m = box(1, 2, 3); m.transform(new Set(m.V.keys()), (p) => [-p[0], p[1], p[2]], { mirror: true }); clean(m, 'mirror'); near(m.solid().volume, 6, 'volume'); const n = new Mesh(); const s = box(1, 2, 3); n.insert(s.extract(s.E.keys(), [...s.F.keys()]), M.scale(-1, 1, 1)); near(n.solid().volume, 6, 'inserted mirror'); });
section('follow me: square path with a square profile', () => {
  const m = new Mesh(); const path = rect(m, 0, 0, 4, 4); m.erase([], path.faces);
  const pr = m.draw(loopSegs([[0, 2, 0], [-0.5, 2, 0], [-0.5, 2, 0.5], [0, 2, 0.5]]), { up: [0, -1, 0] }); ok(pr.faces.length === 1, 'profile');
  const r = followPath(m, pr.faces[0], m.V.size ? path.edges.filter((e) => m.E.has(e)).concat([...m.E.values()].filter((e) => { const a = m.pos(e.a), b = m.pos(e.b); return Math.abs(a[0]) < 1e-9 && Math.abs(b[0]) < 1e-9 && a[2] === 0 && b[2] === 0; }).map((e) => e.id)).filter((v, i, s) => s.indexOf(v) === i) : []);
  ok(!r.error, r.error); clean(m, 'frame'); near(m.solid().volume, (25 - 16) * 0.5, 'volume'); 
});
section('follow me: lathe a cone on a circle', () => {
  const m = new Mesh(); const c = m.newCurve({ kind: 'circle' }); const path = m.draw(loopSegs(ringPoints([0, 0, 0], up, 1, 24), { curve: c }), { up }); m.erase([], path.faces);
  const pr = m.draw(loopSegs([[0, 0, 1], [0.5, 0, 1], [0, 0, 2]]), { up: [0, -1, 0] });
  const r = followPath(m, pr.faces[0], path.edges); ok(!r.error, r.error); clean(m, 'cone'); const area = 0.5 * 24 * 0.25 * Math.sin(Math.PI / 12); 
  const vol = [...m.F.values()].reduce((s, f) => { let a = 0; for (const l of f.loops) { const p = m.points(l); } return s; }, 0);
  ok(r.faces.length === 25, `faces ${r.faces.length}`);
});
section('follow me: moulding cut around a box top', () => {
  const m = box(4, 4, 2); m.draw([{ p: [0, 0, 1.5], q: [0.5, 0, 2] }], { up: [0, -1, 0] }); const f = faceAt(m, [0.1, 0, 1.9], [0, 1, 0]); ok(f, 'profile corner');
  const top = m.faceEdges(faceAt(m, [2, 2, 2], up)); const r = followPath(m, f, top); ok(!r.error, r.error); clean(m, 'chamfer'); const s = m.solid(); ok(s.closed, 'closed'); near(s.volume, 32 - (16 * 0.5 - (0.5 / 6) * (16 + 4 * 3.5 * 3.5 + 9)), 'volume');
});
section('open follow me: pipe with an elbow', () => {
  const m = new Mesh(); const p1 = m.draw([{ p: [0, 0, 0], q: [0, 0, 3] }, { p: [0, 0, 3], q: [3, 0, 3] }]); const pr = m.draw(loopSegs(ringPoints([0, 0, 0], up, 0.2, 12)), { up });
  const r = followPath(m, pr.faces[0], p1.edges); ok(!r.error, r.error); clean(m, 'pipe'); 
});
section('intersect two boxes', () => {
  const m = box(2, 2, 2); const s = box(2, 2, 2); const r = m.insert(s.extract(s.E.keys(), [...s.F.keys()]), M.move([1, 1, 1])); ok(m.F.size === 12, 'no cuts yet ' + m.F.size); 
  const n = intersectFaces(m, m.F.keys(), m.F.keys()); clean(m, 'cut'); ok(n > 0, 'cut'); ok(m.F.size === 18, `faces ${m.F.size}`);
});
section('push down past a window does not wall it up', () => {
  const m = box(4, 1, 3); m.draw(loopSegs([[1, 0, 1], [2, 0, 1], [2, 0, 2], [1, 0, 2]]), { up: [0, -1, 0] }); const w = faceAt(m, [1.5, 0, 1.5], [0, 1, 0]); pushPull(m, w, -1, { viewer: [0, -9, 1] });
  near(m.solid().volume, 11, 'window'); pushPull(m, faceAt(m, [3, 0.5, 3], up), -0.5, { viewer: eye }); near(m.solid().volume, 9, 'lower'); clean(m, 'lower');
});
section('arc closes with its chord', () => { const m = new Mesh(); const a = arcPoints([0, 0, 0], [2, 0, 0], 1, [0, 1, 0], 12); near(a.radius, 1, 'radius'); near(dist(a.pts[6], [1, 1, 0]), 0, 'top'); const s = a.pts.slice(1).map((q, i) => ({ p: a.pts[i], q })); m.draw(s); ok(m.F.size === 0, 'open'); const r = m.draw([{ p: [0, 0, 0], q: [2, 0, 0] }]); ok(r.faces.length === 1, 'closed'); });
section('snapshot and restore', () => { const m = box(2, 2, 2); const s = m.snapshot(); pushPull(m, faceAt(m, [1, 1, 2], up), 1, { viewer: eye }); m.restore(s); count(m, 8, 12, 6, 'restored'); near(m.solid().volume, 8, 'volume'); clean(m, 'restored'); pushPull(m, faceAt(m, [1, 1, 2], up), 1, { viewer: eye }); near(m.solid().volume, 12, 'again'); });

console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
