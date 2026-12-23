// How long one frame of a live preview takes in a big model (900 loose boxes, 5400 faces).
import { start } from './browser.mjs';
const { b, p, errs, name } = await start();
await p.evaluate(() => plinth.ui.welcome(false));
const r = await p.evaluate(() => {
  const A = plinth, m = A.doc.mesh, med = (l) => +l.sort((a, b) => a - b)[l.length >> 1].toFixed(1);
  for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) { const x = i * 0.5, y = j * 0.5, z = 0.2 + ((i * 7 + j * 3) % 5) * 0.15; const v = [[x, y, 0], [x + 0.3, y, 0], [x + 0.3, y + 0.3, 0], [x, y + 0.3, 0], [x, y, z], [x + 0.3, y, z], [x + 0.3, y + 0.3, z], [x, y + 0.3, z]].map((q) => m._newVertex(q)); for (const l of [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) m._newFace([l.map((k) => v[k])]); }
  A.doc.touch(); A.doc.commit('boxes'); A.cam.set(A.cam.framing(A.bounds())); A.view.render();
  const out = {}, frames = (n, f) => { const t = { move: [], data: [] }; for (let i = 0; i < n; i++) { let q = performance.now(); f(i); t.move.push(performance.now() - q); q = performance.now(); A.pick.items; A.view._sync(); A.view._selection(); t.data.push(performance.now() - q); } return `${med(t.move)} ms to change + ${med(t.data)} ms to prepare`; };
  A.use('line'); const s = A.cam.project([7.5, 7.5, 0.5]); out['moving the pointer (snapping)'] = frames(20, (i) => A.tool.move({ x: s[0] + i * 3, y: s[1] + i }));
  const f = [...m.F.values()].find((q) => q.n[2] > 0.9 && Math.abs(q.d - 0.5) < 0.2), c = A.cam.project(m.faceCenter(f.id)), nz = () => {};
  A.use('push'); A.tool.move({ x: c[0], y: c[1] }); A.tool.down({ x: c[0], y: c[1], count: 1 }); out['push/pull preview'] = frames(20, (i) => A.tool.move({ x: c[0] + 200, y: c[1] - 20 - i * 6 })); let q = performance.now(); A.tool.finish(); out['push/pull finish'] = +(performance.now() - q).toFixed(1) + ' ms'; nz();
  const g = [...A.doc.mesh.F.values()].filter((x) => x.n[2] > 0.9)[300]; A.doc.sel.set({ faces: [g.id], edges: A.doc.mesh.faceEdges(g.id) }); A.selected(); A.use('move'); const h = A.cam.project(A.doc.mesh.faceCenter(g.id)); A.tool.down({ x: h[0], y: h[1], count: 1 }); out['move preview'] = frames(20, (i) => A.tool.move({ x: h[0] + 10 + i * 3, y: h[1] - 20 - i * 4 })); A.tool.cancel();
  return out;
});
console.log(name, r, errs.slice(0, 2));
await b.close();
