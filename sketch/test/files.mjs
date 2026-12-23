// Saving, opening and exporting, checked by reading the files back.
import { tmpdir } from 'os';
import { join } from 'path';
import { start } from './browser.mjs';
import { readFileSync, writeFileSync } from 'fs';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const near = (a, b, m, t = 1e-3) => ok(Math.abs(a - b) < t, `${m}: got ${a}, wanted ${b}`);
const { b, p, errs } = await start();
const grab = async (fn) => { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.evaluate(fn)]); const f = await d.path(); return { name: d.suggestedFilename(), buf: readFileSync(f) }; };
const toast = () => p.evaluate(() => plinth.ui.toasts.textContent);
const sum = () => p.evaluate(() => { const d = plinth.doc; let f = 0, e = 0, soft = 0; for (const x of d.defs.values()) { f += x.mesh.F.size; e += x.mesh.E.size; for (const q of x.mesh.E.values()) soft += q.soft; } const s = d.defBox(d.root).size.map((v) => +v.toFixed(5)); return { defs: d.defs.size, kids: d.root.kids.length, f, e, soft, mats: d.mats.size, dims: d.root.dims.length, box: s, unit: plinth.settings.unit, name: plinth.name, bad: [...d.defs.values()].flatMap((x) => x.mesh.check()).length }; });

await p.evaluate(() => { delete window.showSaveFilePicker; return plinth.example('cabin'); });
await p.waitForTimeout(300);
const before = await sum();
const saved = await grab(() => plinth.save());
ok(saved.name === 'cabin.plinth', 'file name ' + saved.name);
ok(!(await p.evaluate(() => plinth.doc.changed)), 'marked as saved');
writeFileSync(join(tmpdir(), 'cabin.plinth'), saved.buf);
console.log('  saved', (saved.buf.length / 1024).toFixed(0), 'KB;', await toast());
await p.evaluate(() => { plinth.doc.changed = false; return plinth.fresh(); });
ok((await sum()).kids === 0, 'new model is empty');
const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => plinth.open())]);
await chooser.setFiles(join(tmpdir(), 'cabin.plinth'));
await p.waitForTimeout(600);
const after = await sum();
ok(JSON.stringify(before) === JSON.stringify(after), `reopened differs\n    ${JSON.stringify(before)}\n    ${JSON.stringify(after)}`);
// edit after reopening, so ids that came from the file can't clash with new ones
await p.evaluate(() => { const a = plinth; a.doc.sel.set({ kids: [a.doc.root.kids[1].id] }); a.explode(); a.selectAll(); a.group(); });
ok((await sum()).bad === 0, 'still sound after editing a reopened file');
await p.evaluate(() => { while (plinth.doc.undoStack.length) plinth.doc.undo(); });
ok(JSON.stringify({ ...(await sum()) }) === JSON.stringify(before), 'undo returns to the opened state ' + JSON.stringify(await sum()));

// A picker that writes to a file handle (Chrome, Edge)
const wrote = await p.evaluate(async () => { let text = ''; window.showSaveFilePicker = async () => ({ name: 'my cabin.plinth', createWritable: async () => ({ write: async (t) => { text = t; }, close: async () => {} }) }); plinth.doc.changed = true; await plinth.save(); const first = text.length; text = ''; let asked = 0; window.showSaveFilePicker = async () => { asked++; throw new Error('should not ask twice'); }; await plinth.save(); delete window.showSaveFilePicker; return { first, second: text.length, asked, name: plinth.name }; });
ok(wrote.first > 1000 && wrote.second > 1000 && !wrote.asked && wrote.name === 'my cabin', 'save to a chosen file, then again without asking ' + JSON.stringify(wrote));

// Bad files
for (const [text, want] of [['hello', /isn't a Plinth model/], ['{"a":1}', /not a Plinth model/i]]) { writeFileSync(join(tmpdir(), 'bad.plinth'), text); await p.evaluate(() => { plinth.doc.changed = false; }); const [c] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => plinth.open())]); await c.setFiles(join(tmpdir(), 'bad.plinth')); await p.waitForTimeout(200); ok(want.test(await toast()), 'message for a bad file: ' + (await toast())); ok((await sum()).kids === before.kids, 'model kept after a bad file'); }

// A known solid for the exports: 2 x 1 x 0.5 m box in a mirrored, painted group plus a loose cube
await p.evaluate(() => { plinth.doc.changed = false; return plinth.fresh(); });
await p.evaluate(() => {
  const a = plinth, { doc } = a, sq = (x, y, w, d) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]].map((q, i, l) => ({ p: [...q, 0], q: [...l[(i + 1) % 4], 0] }));
  a.edit('r', (m) => m.draw(sq(0, 0, 2, 1), { up: [0, 0, 1] })); a.use('push'); const f = [...doc.mesh.F.keys()][0], c = a.cam.project(doc.mesh.faceCenter(f));
  a.tool.move({ x: c[0], y: c[1] }); a.tool.down({ x: c[0], y: c[1], count: 1 }); a.tool.move({ x: c[0], y: c[1] - 40 }); a.typed('0.5');
  a.selectAll(); a.group(); a.flip(0); a.material = a.builtin('brick'); a.doc.sel.set({ kids: [doc.root.kids[0].id] }); a.chooseMaterial(a.builtin('brick')); a.doc.sel.clear();
});
await p.waitForTimeout(100);
const stl = await grab(() => plinth.exportSTL());
{ const v = new DataView(stl.buf.buffer, stl.buf.byteOffset, stl.buf.length), n = v.getUint32(80, true); ok(stl.buf.length === 84 + n * 50, 'STL size'); let vol = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < n; i++) { const P = [0, 1, 2].map((j) => [0, 1, 2].map((k) => v.getFloat32(84 + i * 50 + 12 + j * 12 + k * 4, true))); P.forEach((q) => q.forEach((x, k) => { lo[k] = Math.min(lo[k], x); hi[k] = Math.max(hi[k], x); })); const [A, B, C] = P; vol += (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6; } ok(n === 12, 'STL triangles ' + n); near(vol, 1e9, 'STL volume in mm³, outward facing', 1e4); near(hi[0] - lo[0], 2000, 'STL width in mm', 0.1); }
const obj = await grab(() => plinth.exportOBJ());
{ const t = obj.buf.toString(), V = [...t.matchAll(/^v (\S+) (\S+) (\S+)/gm)].map((m) => m.slice(1).map(Number)), F = [...t.matchAll(/^f (\d+) (\d+) (\d+)/gm)].map((m) => m.slice(1).map(Number)); let vol = 0; for (const f of F) { const [A, B, C] = f.map((i) => V[i - 1]); vol += (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6; } ok(F.length === 12, 'OBJ triangles ' + F.length); near(vol, 1, 'OBJ volume'); near(Math.max(...V.map((q) => q[1])), 0.5, 'OBJ is Y up'); }
const glb = await grab(() => plinth.exportGLB());
{ const v = new DataView(glb.buf.buffer, glb.buf.byteOffset, glb.buf.length), len = v.getUint32(12, true), j = JSON.parse(glb.buf.subarray(20, 20 + len).toString()); ok(v.getUint32(0, true) === 0x46546c67 && v.getUint32(8, true) === glb.buf.length, 'GLB header'); ok(j.materials?.some((m) => m.name === 'Red brick' && m.pbrMetallicRoughness?.baseColorTexture), 'GLB material with a texture ' + JSON.stringify(j.materials).slice(0, 200)); ok(j.images?.length === 1, 'GLB picture'); writeFileSync(join(tmpdir(), 'test.glb'), glb.buf); }
const png = await grab(() => plinth.exportPNG());
{ ok(png.buf.subarray(1, 4).toString() === 'PNG' && png.buf.length > 20000, 'PNG ' + png.buf.length); writeFileSync(join(tmpdir(), 'export.png'), png.buf); }
await p.evaluate(() => { plinth.doc.changed = false; return plinth.fresh(); });
await p.evaluate(() => plinth.exportSTL()); ok(/no faces/.test(await toast()), 'empty export explains itself: ' + (await toast()));
console.log(`\n${pass} file checks passed, ${fail} failed; console: ${errs.length ? errs.slice(0, 4).join(' | ') : 'clean'}`);
await b.close();
