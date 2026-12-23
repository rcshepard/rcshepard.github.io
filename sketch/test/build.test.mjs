// Rebuilding clean faces from triangles, texture placement, and map coordinates.
import { Mesh, mapFrom, mapAt } from '../src/mesh.js';
import { addTriangles } from '../src/build.js';
import { pushPull, loopSegs, ringPoints } from '../src/ops.js';
import { cacheOf } from '../src/cache.js';
import { Doc } from '../src/doc.js';
import { M, dist } from '../src/vec.js';
import { toLocal, toEarth, parsePlace, metresPerDegree } from '../src/geo.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } }, near = (a, b, m, t = 1e-6) => ok(Math.abs(a - b) < t, `${m}: got ${a}, wanted ${b}`);
const eye = { viewer: [9, -9, 9] };
/** Break a mesh into loose triangles the way an exported file would. */
const shred = (mesh, extra = {}) => { const d = { mesh, kids: [], rev: 1 }, c = cacheOf(d), out = []; for (let i = 0; i < c.pos.length / 3; i += 3) out.push({ p: [0, 1, 2].map((k) => [...c.pos.slice((i + k) * 3, (i + k) * 3 + 3)].map((v) => +v.toFixed(6))), n: [0, 1, 2].map((k) => [...c.nor.slice((i + k) * 3, (i + k) * 3 + 3)]), mat: 0, ...extra }); return out; };
const again = (m, lines) => { const o = new Mesh(); addTriangles(o, shred(m), lines); return o; };
const box = (x, y, z) => { const m = new Mesh(), r = m.draw(loopSegs([[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0]]), { up: [0, 0, 1] }); pushPull(m, r.faces[0], z, eye); return m; };
const top = (m, z, x, y) => [...m.F.values()].find((f) => f.n[2] > 0.9 && Math.abs(f.d - z) < 1e-6 && m.facePoly(f.id).has([x, y, z])).id;
{ const o = again(box(3, 2, 1)); ok(o.V.size === 8 && o.E.size === 12 && o.F.size === 6, `box: V${o.V.size} E${o.E.size} F${o.F.size}`); near(o.solid().volume, 6, 'box volume'); ok(o.solid().closed && !o.check().length, 'box is sound ' + o.check().slice(0, 2)); ok([...o.E.values()].every((e) => !e.soft), 'box edges are crisp'); }
{ const m = box(3, 3, 1); m.draw(loopSegs([[1, 1, 1], [2, 1, 1], [2, 2, 1], [1, 2, 1]]), { up: [0, 0, 1] }); pushPull(m, top(m, 1, 1.5, 1.5), -1, eye); const o = again(m); ok(o.F.size === 10 && o.E.size === 24, `hole kept: E${o.E.size} F${o.F.size}`); near(o.solid().volume, 8, 'holed volume'); ok(!o.check().length, 'holed is sound'); }
{ const m = new Mesh(), r = m.draw(loopSegs(ringPoints([0, 0, 0], [0, 0, 1], 1, 24), { curve: m.newCurve({ kind: 'circle' }) }), { up: [0, 0, 1] }); pushPull(m, r.faces[0], 2, eye); const o = again(m); ok(o.F.size === 26, `cylinder faces ${o.F.size}`); ok([...o.E.values()].filter((e) => e.soft).length === 24, `cylinder sides smooth ${[...o.E.values()].filter((e) => e.soft).length}`); ok(o.solid().closed, 'cylinder closed'); }
{ // a wall split by a drawn line keeps the line only when the file has it
  const m = box(2, 2, 1); m.draw([{ p: [1, 0, 1], q: [1, 2, 1] }]); ok(again(m).F.size === 6, 'merged without lines'); const lines = [...m.E.values()].map((e) => [m.pos(e.a), m.pos(e.b)]), o = again(m, lines); ok(o.F.size === 7, `kept with lines ${o.F.size}`); }
{ // every triangle doubled with a different material behind
  const t = shred(box(1, 1, 1), { mat: 5 }), o = new Mesh(); addTriangles(o, [...t, ...t.map((q) => ({ p: [...q.p].reverse(), n: null, mat: 9 }))]); ok(o.F.size === 6 && [...o.F.values()].every((f) => f.mat === 5 && f.back === 9), 'back faces become a back material'); }
{ // pictures: two triangles with one placement join, and the picture follows a move
  const P = [[0, 0, 0], [2, 0, 0], [2, 0, 1], [0, 0, 1]], U = [[0, 0], [1, 0], [1, 1], [0, 1]], tri = (a, b, c) => ({ p: [P[a], P[b], P[c]], mat: 3, uv: mapFrom([P[a], P[b], P[c]], [U[a], U[b], U[c]]) }), o = new Mesh();
  addTriangles(o, [tri(0, 1, 2), tri(0, 2, 3)]); const f = [...o.F.values()][0]; ok(o.F.size === 1, 'one pictured face'); near(mapAt(f.uv, [1, 0, 0.5])[0], 0.5, 'u'); near(mapAt(f.uv, [1, 0, 0.5])[1], 0.5, 'v');
  const R = M.mul(M.move([5, 1, 2]), M.rot([0, 0, 1], 1)); o.transform(new Set(o.V.keys()), (p) => M.pt(R, p)); const g = [...o.F.values()][0], q = mapAt(g.uv, M.pt(R, [1, 0, 0.25])); near(q[0], 0.5, 'u after moving'); near(q[1], 0.25, 'v after moving');
  const n = new Mesh(); n.insert(o.extract(o.E.keys(), [...o.F.keys()]), M.move([0, 0, 9])); near(mapAt([...n.F.values()][0].uv, M.pt(M.mul(M.move([0, 0, 9]), R), [2, 0, 1]))[0], 1, 'u after copying');
  const id = pushPull(n, [...n.F.keys()][0], 0.5, eye), h = n.F.get(id), c = n.faceCenter(id), w = mapAt(h.uv, c); ok(h.uv && w[0] > -0.01 && w[0] < 1.01, 'picture stays on a pulled face');
  const d = new Doc(); d.mesh.insert(n.extract(n.E.keys(), [...n.F.keys()])); d.geo = { lat: 1, lon: 2, alt: 0, heading: 3 }; const e = Doc.parse(JSON.parse(JSON.stringify(d.toJSON()))); ok([...e.mesh.F.values()].filter((x) => x.uv).length === [...n.F.values()].filter((x) => x.uv).length && e.geo.heading === 3, 'saved and reopened'); }
{ const g = { lat: 41.7886, lon: -87.5987, heading: 30 }, [x, y] = toLocal(g, 41.7896, -87.5977), [a, b] = toEarth(g, x, y); near(a, 41.7896, 'lat round trip', 1e-10); near(b, -87.5977, 'lon round trip', 1e-10); near(Math.hypot(x, y), Math.hypot(0.001 * metresPerDegree(41.7886)[0], 0.001 * metresPerDegree(41.7886)[1]), 'distance'); const [e, n] = toLocal({ lat: 0, lon: 0, heading: 90 }, 0, 0.001); ok(Math.abs(e) < 1e-6 && n > 111, 'green axis points east at heading 90'); }
{ const T = [['41.7886, -87.5987', 41.7886, -87.5987], ['41.7886 -87.5987', 41.7886, -87.5987], ['-33.8568;151.2153', -33.8568, 151.2153], [`41°47'19"N 87°35'55"W`, 41.788611, -87.598611], ['41.7886° N, 87.5987° W', 41.7886, -87.5987], ['https://www.google.com/maps/@41.7886,-87.5987,17z', 41.7886, -87.5987], ['https://maps.google.com/maps/place/X/@1,2,17z/data=!3d48.85837!4d2.294481', 48.85837, 2.294481], ['-105.27, 40.01', 40.01, -105.27]];
  for (const [t, a, b] of T) { const p = parsePlace(t); ok(p && Math.abs(p.lat - a) < 1e-5 && Math.abs(p.lon - b) < 1e-5, `place ${t}: ${JSON.stringify(p)}`); } for (const t of ['', 'Chicago', '95, 200', '12']) ok(parsePlace(t) === null, 'rejects ' + t); }
{ // a corner along a straight side, dropped by cutting into triangles, comes back
  const P = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 0, 1], [0, 0, 1], [1, -1, 0], [2, -1, 0]], o = new Mesh();
  addTriangles(o, [[0, 2, 3], [0, 3, 4], [0, 1, 2], [2, 1, 5], [2, 5, 6]].map((t) => ({ p: t.map((i) => P[i]) }))); const wall = [...o.F.values()].find((f) => Math.abs(f.n[1]) > 0.9); ok(o.F.size === 2 && wall.loops[0].length === 5 && [...o.E.values()].filter((e) => e.f.size === 2).length === 1 && !o.check().length, `shared side found: ${wall.loops[0].length} corners, ${o.check()}`);
  const q = new Mesh(); addTriangles(q, [[0, 2, 3], [0, 3, 4], [2, 1, 5], [2, 5, 6]].map((t) => ({ p: t.map((i) => P[i]) }))); ok([...q.E.values()].filter((e) => e.f.size === 2).length === 1, 'also without the zero-width triangle'); }
{ // three windows in a row: triangle sides run straight through their corners
  const m = box(9, 0.2, 3); for (const x of [1, 4, 7]) { m.draw(loopSegs([[x, 0, 1], [x + 1, 0, 1], [x + 1, 0, 2], [x, 0, 2]]), { up: [0, -1, 0] }); const f = [...m.F.values()].find((q) => q.n[1] < -0.9 && m.facePoly(q.id).has([x + 0.5, 0, 1.5])); pushPull(m, f.id, -0.2, { viewer: [4, -9, 2] }); }
  const o = again(m); ok(o.solid().closed && Math.abs(o.solid().volume - m.solid().volume) < 1e-6 && o.F.size === m.F.size && !o.check().length, `row of windows: ${o.F.size} of ${m.F.size} faces, closed ${o.solid().closed} ${o.check().slice(0, 2)}`); }
void dist;
console.log(`${pass} rebuild and map checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
