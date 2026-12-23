// Drives the built app with real mouse and keyboard events and checks the geometry.
import { start } from './browser.mjs';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const { b, p, errs, name: browser } = await start({ w: 1180, h: 760 });
const stage = await p.evaluate(() => { const r = plinth.ui.stage.getBoundingClientRect(); return [r.left, r.top]; });
const at = async (x, y, z) => { const s = await p.evaluate((q) => plinth.cam.project(q), [x, y, z]); return [s[0] + stage[0], s[1] + stage[1]]; };
const to = async (x, y, z, steps = 4) => { const s = await at(x, y, z); await p.mouse.move(s[0], s[1], { steps }); await p.waitForTimeout(40); };
const click = async (...q) => { await to(...q); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(40); };
const drag = async (a, c) => { await to(...a); await p.mouse.down(); await to(...c, 8); await p.mouse.up(); await p.waitForTimeout(60); };
const key = async (k) => { await p.keyboard.press(k); await p.waitForTimeout(40); };
const type = async (t) => { for (const c of t) await p.keyboard.press(c === ' ' ? 'Space' : c); await p.keyboard.press('Enter'); await p.waitForTimeout(80); };
const st = () => p.evaluate(() => { const m = plinth.doc.mesh, s = m.solid(); return { v: m.V.size, e: m.E.size, f: m.F.size, vol: +s.volume.toFixed(5), closed: s.closed, bad: m.check(), kids: plinth.doc.here.kids.length, tool: plinth.toolId, size: m.bounds().size.map((x) => +x.toFixed(4)), sel: plinth.doc.sel.size, undo: plinth.doc.undoStack.map((u) => u.name).join('|') }; });
const fresh = async () => { await p.evaluate(() => { plinth.doc.changed = false; return plinth.fresh(); }); await p.evaluate(() => { plinth.ui.welcome(false); plinth.settings.style.shadows = false; }); await p.waitForTimeout(80); };
const eq = (a, c, m) => ok(JSON.stringify(a) === JSON.stringify(c), `${m}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(c)}`);
const part = async (name, fn) => { const f0 = fail, e0 = errs.length; await fresh(); try { await fn(); } catch (e) { fail++; console.log('  THREW', e.message.slice(0, 300)); } const s = await st(); if (s.bad.length) { fail++; console.log('  BAD MESH', s.bad.slice(0, 3)); } if (errs.length > e0) { fail++; console.log('  CONSOLE', errs.slice(e0, e0 + 2).join(' | ')); } console.log(fail === f0 ? 'ok  ' : 'BAD ', name); };

await part('rectangle by click-click, then push/pull with typed height', async () => {
  await key('r'); await click(0, 0, 0); await click(3, 2, 0); let s = await st(); eq([s.f, s.size], [1, [3, 2, 0]], 'rect');
  await key('p'); await click(1.5, 1, 0); await to(1.5, 1, 1); await type('2.4'); s = await st(); eq([s.f, s.vol, s.closed], [6, 14.4, true], 'box');
  await type('3'); s = await st(); eq([s.f, s.vol], [6, 18], 'retyped height'); eq(s.undo, 'Rectangle|Push/Pull', 'history');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(60); s = await st(); eq(s.f, 1, 'undo'); await p.keyboard.press('Control+y'); await p.waitForTimeout(60); s = await st(); eq(s.vol, 18, 'redo');
});
await part('rectangle by drag, retyped size', async () => { await key('r'); await drag([0, 0, 0], [2, 1, 0]); await type('4,2.5'); const s = await st(); eq([s.f, s.size], [1, [4, 2.5, 0]], 'size'); });
await part('push/pull by drag', async () => { await key('r'); await drag([0, 0, 0], [2, 2, 0]); await key('p'); await drag([1, 1, 0], [1, 1, 1.5]); const s = await st(); ok(s.closed && Math.abs(s.size[2] - 1.5) < 0.06, 'height ' + s.size[2]); });
await part('line loop on axes closes to a face', async () => {
  await key('l'); await click(0, 0, 0); await click(2, 0, 0); await click(2, 1, 0); await click(0, 1, 0); await click(0, 0, 0); const s = await st(); eq([s.v, s.e, s.f, s.size], [4, 4, 1, [2, 1, 0]], 'loop');
});
await part('typed line lengths follow the pointer direction', async () => { await key('l'); await click(0, 0, 0); await to(1, 0, 0); await type('1.75'); await to(1.75, 1, 0); await type("2'"); const s = await st(); eq([s.e, s.size], [2, [1.75, 0.6096, 0]], 'lengths'); await key('Escape'); });
await part('arrow key locks the blue axis', async () => { await key('l'); await click(1, 1, 0); await key('ArrowUp'); await to(1.6, 1.2, 1); await type('1.2'); const s = await st(); eq(s.size, [0, 0, 1.2], 'vertical'); await key('Escape'); });
await part('window through a wall', async () => {
  await key('r'); await click(0, 0, 0); await click(4, 1, 0); await type('4,0.3'); await key('p'); await click(2, 0.15, 0); await to(2, 0.15, 1); await type('2.5');
  await p.evaluate(() => plinth.fit(false)); await p.waitForTimeout(60);
  await key('r'); await click(1, 0, 1); await click(2, 0, 2); let s = await st(); eq(s.f, 7, 'window outline');
  await key('p'); await click(1.5, 0, 1.5); const c = await at(1.5, 0.3, 1.5); await p.mouse.move(c[0], c[1], { steps: 5 }); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(80);
  s = await st(); eq([s.f, s.closed, s.vol], [10, true, 2.7], 'hole');
});
await part('circle, sides, cylinder, offset, pocket', async () => {
  await key('c'); await click(0, 0, 0); await to(1, 0, 0); await type('1'); await type('32s'); let s = await st(); eq([s.e, s.f, s.size], [32, 1, [2, 2, 0]], 'circle');
  await key('p'); await click(0.3, 0.2, 0); await to(0.3, 0.2, 0.8); await type('1'); s = await st(); eq([s.f, s.closed], [34, true], 'cylinder');
  await key('f'); await click(0.3, 0.2, 1); await to(0.6, 0, 1); await type('0.2'); s = await st(); eq(s.f, 35, 'offset');
  await key('p'); await click(0, 0.1, 1); await to(0, 0.1, 0.5); await type('0.7'); s = await st(); ok(s.closed && s.f === 67, 'cup ' + JSON.stringify(s));
});
await part('move a face, copy an array of groups', async () => {
  await key('r'); await click(0, 0, 0); await type('1,1'); await click(0, 0, 0); await click(1, 1, 0); await key('Escape'); await key('p'); await click(0.5, 0.5, 0); await to(0.5, 0.5, 0.5); await type('1');
  await key('Space'); await p.keyboard.press('Control+a'); await key('g'); let s = await st(); eq([s.kids, s.f, s.sel], [1, 0, 1], 'group');
  await key('m'); await click(0, 0, 0); await key('Control'); await to(2, 0, 0); await type('2'); await type('x4'); s = await st(); eq(s.kids, 5, 'array');
  const x = await p.evaluate(() => plinth.doc.here.kids.map((k) => +k.m[12].toFixed(4))); eq(x, [0, 2, 4, 6, 8], 'spacing');
  await type('/4'); const y = await p.evaluate(() => plinth.doc.here.kids.map((k) => +k.m[12].toFixed(4))); eq(y, [0, 0.5, 1, 1.5, 2], 'divided');
});
await part('double-click into a group, edit, leave', async () => {
  await key('r'); await click(0, 0, 0); await click(1, 1, 0); await key('Space'); await p.keyboard.press('Control+a'); await key('g'); await click(3, 3, 0);
  await to(0.5, 0.5, 0); await p.mouse.dblclick(...(await at(0.5, 0.5, 0))); await p.waitForTimeout(80); eq(await p.evaluate(() => plinth.doc.path.length), 1, 'inside');
  await key('p'); await click(0.5, 0.5, 0); await to(0.5, 0.5, 0.6); await type('2'); let s = await st(); eq([s.f, s.vol], [6, 2], 'edited inside'); await key('Space'); await key('Escape'); await key('Escape'); eq(await p.evaluate(() => plinth.doc.path.length), 0, 'outside');
});
await part('move one corner of a box', async () => {
  await key('r'); await click(0, 0, 0); await click(2, 2, 0); await key('p'); await click(1, 1, 0); await to(1, 1, 1); await type('1'); await key('m'); await click(2, 0, 1); await key('ArrowUp'); await to(2, 0, 1.6); await type('0.5'); const s = await st(); eq([s.f, s.size, s.closed], [7, [2, 2, 1.5], true], 'folded');
});
await part('rotate a group by typing', async () => {
  await key('r'); await click(0, 0, 0); await click(2, 1, 0); await key('Space'); await p.keyboard.press('Control+a'); await key('g'); await key('q'); await click(0, 0, 0); await click(2, 0, 0); await to(1, 1.4, 0); await type('90');
  const m = await p.evaluate(() => plinth.doc.here.kids[0].m.slice(0, 2).map((v) => +v.toFixed(6))); eq(m, [0, 1], 'turned');
});
await part('scale with a grip', async () => {
  await key('r'); await click(0, 0, 0); await click(1, 1, 0); await key('p'); await click(0.5, 0.5, 0); await to(0.5, 0.5, 0.6); await type('1'); await key('Space'); await p.keyboard.press('Control+a'); await key('s'); await click(1, 0.5, 0.5); await to(1.5, 0.5, 0.5); await type('3'); let s = await st(); eq(s.size, [3, 1, 1], 'stretched'); await type('2m'); s = await st(); eq(s.size, [2, 1, 1], 'to a size');
});
await part('erase an edge between faces heals', async () => { await key('r'); await click(0, 0, 0); await click(2, 2, 0); await key('l'); await click(1, 0, 0); await click(1, 2, 0); let s = await st(); eq(s.f, 2, 'split'); await key('Escape'); await key('e'); await click(1, 1, 0); s = await st(); eq([s.f, s.e], [1, 4], 'healed'); });
await part('arc and freestanding arc face', async () => { await key('a'); await click(0, 0, 0); await click(2, 0, 0); await to(1, 0.6, 0); await type('1'); await key('l'); await click(0, 0, 0); await click(2, 0, 0); const s = await st(); eq([s.f, s.size], [1, [2, 1, 0]], 'half disc'); });
await part('box selection and delete', async () => { await key('r'); await click(0, 0, 0); await click(1, 1, 0); await click(2, 2, 0); await click(3, 3, 0); await key('Space'); const a = await at(-0.6, 0.5, 0), c = await at(1.5, 0.4, 0); await p.mouse.move(a[0], a[1] - 140); await p.mouse.down(); await p.mouse.move(c[0], c[1] + 80, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(60); let s = await st(); eq(s.sel, 5, 'window'); await key('Delete'); s = await st(); eq([s.f, s.e], [1, 4], 'deleted'); });
await part('guide line from an edge, dimension', async () => { await key('r'); await click(0, 0, 0); await click(2, 2, 0); await key('t'); await click(0.7, 0, 0); await to(0.7, 0.6, 0); await type('0.5'); eq(await p.evaluate(() => plinth.doc.here.guides.map((g) => [+g.p[1].toFixed(4), Math.abs(+g.d[0].toFixed(4))])), [[0.5, 1]], 'guide'); await key('d'); await click(0, 0, 0); await click(2, 0, 0); await click(1, -0.7, 0); eq(await p.evaluate(() => plinth.doc.here.dims.length), 1, 'dimension'); });
await part('paint a face', async () => { await key('r'); await click(0, 0, 0); await click(2, 2, 0); await p.click('.tile[aria-label="Red brick"]'); eq((await st()).tool, 'paint', 'tool'); await click(1, 1, 0); eq(await p.evaluate(() => { const f = [...plinth.doc.mesh.F.values()][0]; return plinth.doc.mats.get(f.mat)?.name; }), 'Red brick', 'painted'); });
await part('follow a path', async () => {
  await key('r'); await click(0, 0, 0); await click(3, 3, 0); await p.evaluate(() => { const { doc } = plinth; const f = [...doc.mesh.F.keys()]; const r = doc.mesh.draw([[[0, 1.5, 0], [-0.3, 1.5, 0]], [[-0.3, 1.5, 0], [-0.3, 1.5, 0.3]], [[-0.3, 1.5, 0.3], [0, 1.5, 0.3]], [[0, 1.5, 0.3], [0, 1.5, 0]]].map(([p, q]) => ({ p, q })), { up: [0, -1, 0] }); doc.touch(); doc.commit('Profile'); });
  await key('w'); await click(2, 2, 0); await click(-0.2, 1.5, 0.2); const s = await st(); ok(s.f === 11, 'moulding faces ' + s.f); eq(s.size, [3.6, 3.6, 0.3], 'moulding size');
});
await part('solids: cut one group from another', async () => {
  await p.evaluate(() => { const { doc } = plinth, up = [0, 0, 1]; const mk = (x, y, w, d, h) => { const m = doc.mesh, r = m.draw([[x, y], [x + w, y], [x + w, y + d], [x, y + d]].map((q, i, a) => ({ p: [...q, 0], q: [...a[(i + 1) % 4], 0] })), { up }); doc.touch(); doc.commit('r'); plinth.view.style; return r; }; void mk; });
  await key('r'); await click(0, 0, 0); await click(2, 2, 0); await key('p'); await click(1, 1, 0); await to(1, 1, 1); await type('1'); await key('Space'); await p.keyboard.press('Control+a'); await key('g'); await p.keyboard.press('Control+c'); await p.keyboard.press('Control+v'); await click(2, 2, 1); let s = await st(); eq(s.kids, 2, 'pasted');
  await p.evaluate(() => { const k = plinth.doc.here.kids; k[1].m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, 0.5, 1]; plinth.doc.touch(); plinth.doc.commit('place'); plinth.doc.sel.set({ kids: k.map((x) => x.id) }); plinth.selected(); plinth.ui.run('cutaway'); }); await p.waitForTimeout(80);
  s = await p.evaluate(() => { const k = plinth.doc.here.kids; const d = plinth.doc.defs.get(k[0].def); return { n: k.length, ...d.mesh.solid() }; }); eq([s.n, s.closed, +s.volume.toFixed(5)], [1, true, 3.5], 'cut');
});
console.log(`\n${browser}: ${pass} checks passed, ${fail} failed; console: ${errs.length ? errs.slice(0, 3).join(' | ') : 'clean'}`);
await b.close();
process.exit(fail ? 1 : 0);
