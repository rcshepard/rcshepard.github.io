// Fingers on a phone-sized screen, and autosave where the host offers storage. Chromium only.
import { tmpdir } from 'os';
import { join } from 'path';
import { start } from './browser.mjs';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
{
  const { b, p, errs } = await start({ w: 390, h: 780, touch: true });
  const cdp = await p.context().newCDPSession(p), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const off = await p.evaluate(() => { const r = plinth.ui.stage.getBoundingClientRect(); return [r.left, r.top]; });
  const at = async (...q) => { const s = await p.evaluate((v) => plinth.cam.project(v), q); return [s[0] + off[0], s[1] + off[1]]; };
  const tap = async (...q) => { const s = await at(...q); await touch('touchStart', [s]); await touch('touchEnd', []); await p.waitForTimeout(80); };
  const swipe = async (a, c) => { const u = await at(...a), v = await at(...c); await touch('touchStart', [u]); for (let i = 1; i <= 6; i++) { await touch('touchMove', [[u[0] + ((v[0] - u[0]) * i) / 6, u[1] + ((v[1] - u[1]) * i) / 6]]); await p.waitForTimeout(16); } await touch('touchEnd', []); await p.waitForTimeout(80); };
  await p.locator('.start .btn.main').tap(); await p.waitForTimeout(100);
  await swipe([0, 0, 0], [2, 1.4, 0]);
  let s = await p.evaluate(() => [plinth.doc.mesh.F.size, plinth.toolId]); ok(s[0] === 1 && s[1] === 'rect', 'drag a rectangle with one finger ' + s);
  await p.locator('.tape-field').tap(); await p.keyboard.type('3,2'); await p.keyboard.press('Enter'); await p.waitForTimeout(80);
  ok(await p.evaluate(() => { const z = plinth.doc.mesh.bounds().size; return Math.abs(z[0] - 3) < 1e-6 && Math.abs(z[1] - 2) < 1e-6; }), 'type a size in the tape field');
  await p.locator('.tool[title^="Push"]').tap(); await swipe([1.5, 1, 0], [1.5, 1, 1.2]); ok(await p.evaluate(() => plinth.doc.mesh.F.size === 6), 'pull it up');
  await p.locator('.tool[title^="Line"]').tap(); await p.waitForTimeout(60);
  ok(await p.evaluate(() => plinth.toolId === 'line' && plinth.doc.undoStack.length === 2), 'switched to Line right after a swipe ' + (await p.evaluate(() => plinth.toolId)));
  await tap(0, 0, 0); ok(await p.evaluate(() => !!plinth.tool.from), 'one tap starts a line'); const v0 = await p.evaluate(() => [plinth.cam.yaw, plinth.cam.dist, !!plinth.tool.from]);
  await touch('touchStart', [[150, 400]]); await touch('touchStart', [[150, 400], [250, 420]]); for (let i = 1; i <= 6; i++) { await touch('touchMove', [[150 - i * 6, 400 + i * 3], [250 + i * 8, 420 + i * 3]]); await p.waitForTimeout(16); } await touch('touchEnd', []); await p.waitForTimeout(100);
  const v1 = await p.evaluate(() => [plinth.cam.yaw, plinth.cam.dist, plinth.doc.mesh.E.size]); ok(v1[1] < v0[1] * 0.8 && v1[2] === 12, 'two fingers zoom without drawing ' + JSON.stringify([v0, v1]));
  ok(await p.evaluate(() => plinth.toolId === 'line' && plinth.doc.undoStack.length === 2 && !!plinth.tool.from), 'the line is still waiting for its end');
  await p.evaluate(() => plinth.fit(false)); await tap(3, 2, 1.2); ok(await p.evaluate(() => plinth.doc.undoStack.length === 3 && plinth.doc.mesh.check().length === 0), 'a tap after zooming ends it');
  await p.locator('.iconbtn[aria-label="Side panels"]').tap(); await p.waitForTimeout(150); ok(await p.evaluate(() => { const r = document.querySelector('.side').getBoundingClientRect(); return r.width > 200 && r.right <= innerWidth + 1; }), 'panels open over the view'); await p.screenshot({ path: join(tmpdir(), 'v-phone1.png') });
  await p.locator('.iconbtn[aria-label="Side panels"]').tap(); await p.waitForTimeout(150); await p.screenshot({ path: join(tmpdir(), 'v-phone2.png') });
  ok(!errs.length, 'console ' + errs.slice(0, 2)); await b.close();
}
{
  const { b, p, errs } = await start({ w: 1000, h: 700 }), page = await p.context().newPage(), file = p.url();
  // The stand-in for the host's storage lives out here, so it survives a reload.
  const mem = {};
  let bad = false, sets = 0;
  await page.exposeFunction('__get', (k) => (bad ? { fail: 'read_failed' } : k in mem ? { value: mem[k] } : { fail: 'none' }));
  await page.exposeFunction('__set', (k, v) => { sets++; mem[k] = v; });
  await page.addInitScript(() => { window.storage = {
    get: async (k) => { const r = await window.__get(k); if (r.fail) throw Object.assign(new Error('storage'), { code: r.fail }); return { key: k, value: r.value }; },
    set: async (k, v) => { await window.__set(k, v); return { key: k, value: v }; },
  }; });
  const draw = () => page.evaluate(() => { plinth.edit('r', (m) => m.draw([[0, 0], [2, 0], [2, 1], [0, 1]].map((q, i, a) => ({ p: [...q, 0], q: [...a[(i + 1) % 4], 0] })), { up: [0, 0, 1] })); plinth.name = 'Shed'; plinth.keep(); });
  await page.goto(file); await page.waitForTimeout(600); ok(!(await page.evaluate(() => document.querySelector('.resume'))), 'nothing to resume at first'); await draw(); await page.waitForTimeout(1800); for (let i = 0; i < 25 && !sets; i++) await page.waitForTimeout(200);
  ok(sets === 1, 'autosaved once, not ' + sets); 
  await page.reload(); await page.waitForSelector('.resume', { timeout: 8000 }).catch(() => {}); const t = await page.evaluate(() => document.querySelector('.resume')?.textContent || ''); ok(/Shed/.test(t) && /just now/.test(t), 'offers the last model: ' + t); await page.evaluate(() => document.querySelector('.resume button').click()); await page.waitForTimeout(200); ok(await page.evaluate(() => plinth.doc.mesh.F.size === 1 && plinth.name === 'Shed'), 'picks up where it left off');
  bad = true; sets = 0; await page.reload(); await page.waitForTimeout(600); await draw(); await page.waitForTimeout(1800); ok(sets === 0, 'never overwrites after a failed read');
  void errs; await b.close();
}
console.log(`${pass} touch and autosave checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
