// A trial change that is rolled back must leave the mesh exactly as it was.
import { Mesh } from '../src/mesh.js';
import { pushPull, loopSegs, ringPoints, intersectFaces, followPath, offsetFace } from '../src/ops.js';
import { add, M } from '../src/vec.js';
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const state = (m) => JSON.stringify({ next: m.next, v: [...m.V.values()].map((v) => [v.id, v.p, [...v.e].sort()]).sort((a, b) => a[0] - b[0]), e: [...m.E.values()].map((e) => [e.id, e.a, e.b, e.soft, e.curve, [...e.f].sort()]).sort((a, b) => a[0] - b[0]), f: [...m.F.values()].map((f) => [f.id, f.loops, f.n, f.d, f.mat]).sort((a, b) => a[0] - b[0]), c: [...m.C.values()].sort((a, b) => a.id - b.id), pair: m.pair.size, cells: [...m.cells.values()].reduce((s, c) => s + c.length, 0) });
let n = 0, bad = 0;
for (let seed = 0; seed < 500 && bad < 4; seed++) {
  const R = rng(seed * 31 + 7), pick = (a) => a[Math.floor(R() * a.length)], g = () => Math.round(R() * 6) / 2, m = new Mesh();
  const r = m.draw(loopSegs([[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]]), { up: [0, 0, 1] }); pushPull(m, r.faces[0], 2, { viewer: [9, 9, 9] });
  const act = () => {
    const k = R(), es = [...m.E.keys()], fs = [...m.F.keys()];
    if (!es.length) return 'nothing';
    if (k < 0.2) { const d = [g() - 1.5, g() - 1.5, g() - 1.5]; m.transform(m.vertsOf([pick(es)]), (p) => add(p, d), { finish: R() < 0.5 }); return 'move edge'; }
    if (k < 0.3) { m.transform(new Set(m.V.keys()), (p) => [-p[0], p[1], p[2]], { mirror: true }); return 'mirror'; }
    if (k < 0.55 && fs.length) { pushPull(m, pick(fs), g() - 1.5, { viewer: [9, 9, 9], copy: R() < 0.2 }); return 'push'; }
    if (k < 0.65) { m.erase([pick(es), pick(es)]); return 'erase'; }
    if (k < 0.75) { const z = g(); m.draw(loopSegs(ringPoints([1.5, 1.5, z], [0, 0, 1], 1, 12), { curve: m.newCurve({ kind: 'circle', center: [1.5, 1.5, z], normal: [0, 0, 1], radius: 1 }) }), { up: [0, 0, 1] }); return 'circle'; }
    if (k < 0.85) { const f = m.extract(es, fs); m.insert(f, M.move([g(), g(), g()])); return 'copy'; }
    if (k < 0.92 && fs.length < 60) { intersectFaces(m, m.F.keys(), m.F.keys()); return 'intersect'; }
    if (fs.length) { const o = offsetFace(m, pick(fs), 0.2); if (o) m.draw(o); return 'offset'; }
    return 'nothing';
  };
  for (let step = 0; step < 6; step++) {
    const before = state(m); let what = '';
    m.begin(); try { what = act(); } catch (e) { what = 'threw ' + e.message; } m.rollback(); n++;
    if (state(m) !== before || m.check().length) { bad++; console.log(`seed ${seed} step ${step}: ${what} was not undone; ${m.check().slice(0, 2)}`); break; }
    act(); if (m.F.size > 150) break;
  }
}
console.log(`${n} trials rolled back, ${bad} bad`);
process.exit(bad ? 1 : 0);
