// Booleans against an inside/outside oracle, then random edits (move, erase, draw, intersect)
// that must always leave a consistent mesh.
import { Mesh } from '../src/mesh.js';
import { pushPull, loopSegs, ringPoints, solidBoolean, skinOf, insideShape, intersectFaces } from '../src/ops.js';
import { dot, add, mul, basis, M, len } from '../src/vec.js';
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const prism = (pts, h) => { const m = new Mesh(); const r = m.draw(loopSegs(pts), { up: [0, 0, 1] }); pushPull(m, r.faces[0], h, { viewer: [9, 9, 9] }); return m; };
const place = (src, mat) => { const m = new Mesh(); m.insert(src.extract(src.E.keys(), [...src.F.keys()]), mat); return m; };
let bad = 0, n = 0; const t0 = Date.now();
const N = +process.argv[2] || 200;
for (let seed = 0; seed < N && bad < 6; seed++) {
  const R = rng(seed * 7 + 1), snap = R() < 0.5, q = (v) => (snap ? Math.round(v * 2) / 2 : v);
  const make = () => {
    const base = R() < 0.6 ? [[0, 0, 0], [q(1 + R() * 2) , 0, 0]] : null;
    const w = q(1 + R() * 2), d = q(1 + R() * 2), h = q(1 + R() * 2);
    const src = base ? prism([[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0]], h) : prism(ringPoints([0, 0, 0], [0, 0, 1], q(1 + R()), R() < 0.5 ? 6 : 16), h);
    let mat = M.move([q(R() * 2 - 1), q(R() * 2 - 1), q(R() * 2 - 1)]);
    if (!snap || R() < 0.3) mat = M.mul(mat, M.rot([R(), R(), R() + 0.1], R() * 6));
    return place(src, mat);
  };
  const A = make(), B = make(), sa = skinOf(A, A.F.keys()), sb = skinOf(B, B.F.keys());
  for (const op of ['union', 'subtract', 'intersect']) {
    try {
      const C = solidBoolean(A, B, op), c = C.check(), odd = [...C.E.values()].filter((e) => e.f.size % 2).length;
      n++;
      if (c.length || odd) { bad++; console.log(`seed ${seed} ${op}: ${odd} open edges; ${c.slice(0, 3).join('; ')}`); continue; }
      const sc = skinOf(C, C.F.keys());
      for (let k = 0; k < 150; k++) {
        const p = [0, 1, 2].map(() => R() * 7 - 3 + 0.0123), a = insideShape(sa, p), b = insideShape(sb, p);
        const want = op === 'union' ? a || b : op === 'subtract' ? a && !b : a && b;
        if (want !== insideShape(sc, p)) { bad++; console.log(`seed ${seed} ${op}: wrong at ${p}`); break; }
      }
      if (C.F.size && C.solid().volume < 0) { bad++; console.log(`seed ${seed} ${op}: inside out`); }
    } catch (e) { bad++; console.log(`seed ${seed} ${op} threw`, e.stack.split('\n').slice(0, 4).join('\n')); }
  }
}
console.log(`${n} booleans, ${bad} bad, ${((Date.now() - t0) / n).toFixed(1)} ms each`);

let edits = 0, wrong = 0; const t1 = Date.now();
for (let seed = 0; seed < N * 3 && wrong < 6; seed++) {
  const R = rng(seed * 13 + 5), pick = (a) => a[Math.floor(R() * a.length)], g = () => Math.round(R() * 6) / 2;
  const m = prism([[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]], 2), log = [];
  for (let step = 0; step < 14; step++) {
    const k = R(), es = [...m.E.keys()], fs = [...m.F.keys()];
    if (!es.length) break;
    try {
      if (k < 0.25) { const e = [pick(es)], d = [g() - 1.5, g() - 1.5, g() - 1.5]; log.push(`move edge ${e} ${d}`); m.transform(m.vertsOf(e), (p) => add(p, d)); }
      else if (k < 0.4 && fs.length) { const f = [pick(fs)], d = [g() - 1.5, g() - 1.5, g() - 1.5]; log.push(`move face ${f} ${d}`); m.transform(m.vertsOf([], f), (p) => add(p, d)); }
      else if (k < 0.5) { const e = [pick(es), pick(es)]; log.push(`erase ${e}`); m.erase(e); }
      else if (k < 0.55 && fs.length) { const f = pick(fs); log.push(`erase face ${f}`); m.erase([], [f]); }
      else if (k < 0.75) { const p = [g(), g(), g()], q = R() < 0.6 ? [p[0], g(), p[2]] : [g(), g(), g()]; log.push(`line ${p} ${q}`); m.draw([{ p, q }], { up: [0, 0, 1] }); }
      else if (k < 0.85) { const z = g(), a = g(), b = g(); log.push(`rect at ${a} ${b} ${z}`); m.draw(loopSegs([[a, b, z], [a + 1, b, z], [a + 1, b + 1.5, z], [a, b + 1.5, z]]), { up: [0, 0, 1] }); }
      else if (k < 0.9 && fs.length < 40) { log.push('intersect'); intersectFaces(m, m.F.keys(), m.F.keys()); }
      else if (fs.length) { const f = pick(fs), d = g() - 1.5; log.push(`push ${f} ${d}`); pushPull(m, f, d, { viewer: [9, 9, 9] }); }
    } catch (e) { wrong++; console.log(`seed ${seed} step ${step} threw ${e.stack.split('\n').slice(0, 5).join('\n')}\n  `, log.join(' | ')); break; }
    edits++;
    const c = m.check(); if (c.length) { wrong++; console.log(`seed ${seed} step ${step}: ${c.slice(0, 3).join('; ')}\n   after ${log.slice(-3).join(' | ')}`); break; }
  }
}
console.log(`${edits} random edits, ${wrong} bad, ${((Date.now() - t1) / edits).toFixed(1)} ms each`);
process.exit(bad + wrong ? 1 : 0);
