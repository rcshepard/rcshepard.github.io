// Random modeling sessions. Every step must leave a consistent mesh, and pushing or pulling
// a closed shape must leave a closed shape with the volume a voxel count predicts.
import { Mesh } from '../src/mesh.js';
import { pushPull, pushLimit, loopSegs, ringPoints, solidBoolean, skinOf, insideShape } from '../src/ops.js';
import { dot, cross, add, mul, basis, M, len } from '../src/vec.js';

function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const runs = +process.argv[2] || 300, from = +process.argv[3] || 0, slopes = process.argv[4] !== 'flat'; let bad = 0, ops = 0;
const t0 = Date.now();
for (let seed = from; seed < from + runs && bad < 5; seed++) {
  const R = rng(seed), pick = (a) => a[Math.floor(R() * a.length)], grid = 0.5;
  const m = new Mesh();
  const r = m.draw(loopSegs([[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]]), { up: [0, 0, 1] });
  pushPull(m, r.faces[0], 3, { viewer: [9, 9, 9] });
  const log = [];
  for (let step = 0; step < 10; step++) {
    const fs = [...m.F.values()]; if (!fs.length) break;
    const f = pick(fs), [u, v] = basis(f.n), o = mul(f.n, f.d);
    const P = m.points(f.loops[0]).map((p) => [dot(p, u), dot(p, v)]);
    const lo = [0, 1].map((i) => Math.min(...P.map((p) => p[i]))), hi = [0, 1].map((i) => Math.max(...P.map((p) => p[i])));
    const at = (a, b) => add(o, add(mul(u, a), mul(v, b)));
    const g = (i) => lo[i] + Math.round((R() * (hi[i] - lo[i])) / grid) * grid;
    const kind = R();
    try {
      if (kind < 0.45) {
        const a = [g(0), g(1)], b = [g(0), g(1)];
        if (Math.abs(a[0] - b[0]) < 0.1 || Math.abs(a[1] - b[1]) < 0.1) continue;
        // only draw inside this face, like a person would
        const mid = at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); if (!m.facePoly(f.id).has(mid)) continue;
        log.push(`rect on ${f.id}`); m.draw(loopSegs([at(a[0], a[1]), at(b[0], a[1]), at(b[0], b[1]), at(a[0], b[1])]), { up: f.n });
      } else if (kind < 0.47 && slopes) {
        const e = pick([...m.E.values()]), before = skinOf(m, m.F.keys()).length, z = pick([0.3, 0.45, 0.7]);
        const top = Math.max(...[...m.V.values()].map((v) => v.p[2]));
        if (m.pos(e.a)[2] < top - 1e-6 || m.pos(e.b)[2] < top - 1e-6 || e.f.size !== 2) continue;
        log.push(`raise edge ${e.id} by ${z}`); m.transform(m.vertsOf([e.id]), (p) => add(p, [0, 0, z]));
      } else if (kind < 0.52) {
        const c = m.faceCenter(f.id); log.push(`circle on ${f.id}`); m.draw(loopSegs(ringPoints(c, f.n, 0.3, 8)), { up: f.n });
      } else {
        let d = pick([-3, -2, -1.5, -1, -0.5, 0.5, 1, 1.5]) * (R() < 0.3 ? 0.873 : 1);
        const skin = skinOf(m, m.F.keys());
        const wasEven = [...m.E.values()].every((e) => e.f.size % 2 === 0) && m.F.size > 3;
        const poly = m.facePoly(f.id), n = f.n, d0 = f.d;
        log.push(`push ${f.id} by ${d}`); pushPull(m, f.id, d, { viewer: [9, 9, 9] });
        if (!wasEven) { const c = m.check(); if (c.length) { bad++; console.log(`seed ${seed} step ${step}: ${c.slice(0, 3).join('; ')} after`, log.join(' | ')); } break; }
        const s = m.solid();
        // A piece pushed completely flat is allowed to end up as a lone face.
        const odd = [...m.E.values()].filter((e) => e.f.size % 2);
        const flat = odd.every((e) => [...e.f].every((k) => m.faceEdges(k).every((x) => m.E.get(x).f.size === 1)));
        const even = !odd.length;
        if (!even && flat) break;
        if (!even && m.F.size > 1) { bad++; console.log(`seed ${seed} step ${step}: gaps after`, log.join(' | ')); break; }
        // compare inside/outside at random points with the expected result
        if (m.F.size > 1) {
          const now = skinOf(m, m.F.keys());
          for (let k = 0; k < 40; k++) {
            const p = [0, 1, 2].map(() => R() * 7 - 2 + 0.0137);
            const h = (dot(n, p) - d0) * Math.sign(d), inP = h > 0 && h < Math.abs(d) && poly.has(p), inS = insideShape(skin, p);
            const want = d > 0 ? inS || inP : inS && !inP, got = insideShape(now, p);
            if (want !== got) { bad++; console.log(`seed ${seed} step ${step}: point ${p.map((x) => x.toFixed(3))} want ${want} got ${got}:`, log.join(' | ')); break; }
          }
          if (s.volume < 0) { bad++; console.log(`seed ${seed}: inside out`, log.join(' | ')); }
        }
      }
    } catch (e) { bad++; console.log(`seed ${seed} step ${step} threw ${e.stack.split('\n').slice(0, 5).join('\n')}`, log.join(' | ')); break; }
    ops++;
    const c = m.check(); if (c.length) { bad++; console.log(`seed ${seed} step ${step}: ${c.slice(0, 3).join('; ')} after`, log.join(' | ')); break; }
    if (m.F.size > 400) break;
  }
}
console.log(`${runs} sessions, ${ops} operations, ${bad} bad, ${((Date.now() - t0) / ops).toFixed(1)} ms each`);
process.exit(bad ? 1 : 0);
