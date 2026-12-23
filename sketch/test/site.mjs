// The published site: served from a subfolder over HTTP, the way GitHub Pages does it.
// Checks that it asks for nothing else, and that work survives a reload.
import { createServer } from 'http';
import { readFileSync, existsSync } from 'fs';
import { gzipSync } from 'zlib';
import { start } from './browser.mjs';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const asked = [], TYPE = { html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8' };
const server = createServer((q, r) => {
  const path = q.url.split('?')[0];
  asked.push(path);
  const file = 'site' + (path === '/plinth/' ? '/index.html' : path.startsWith('/plinth/') ? path.slice(7) : '/none');
  if (!existsSync(file)) { r.writeHead(404).end('Not found'); return; }
  r.writeHead(200, { 'content-type': TYPE[file.split('.').pop()] || 'application/octet-stream', 'content-encoding': 'gzip', 'cache-control': 'max-age=600' }).end(gzipSync(readFileSync(file)));
});
await new Promise((go) => server.listen(0, '127.0.0.1', go));
const url = `http://127.0.0.1:${server.address().port}/plinth/`;
const { b, p, errs, name } = await start({ w: 1180, h: 760, url });
const load = async () => { await p.evaluate(() => { window.stale = true; location.reload(); }).catch(() => {}); for (let i = 0; i < 60; i++) { await p.waitForTimeout(150); if (await p.evaluate(() => !window.stale && !!window.plinth && plinth.keeps !== undefined).catch(() => false)) break; } await p.waitForTimeout(400); };
const box = (size) => p.evaluate((n) => { const A = plinth; A.edit('Draw', (m) => { const P = [[0, 0, 0], [n, 0, 0], [n, n, 0], [0, n, 0]]; m.draw(P.map((a, i) => ({ p: a, q: P[(i + 1) % 4] })), { up: [0, 0, 1] }); }); }, size);
const card = () => p.evaluate(() => { const c = plinth.ui.card; return c.hidden ? '' : c.textContent; });
const press = (text) => p.evaluate((t) => { const q = [...document.querySelectorAll('button')].filter((x) => x.textContent === t && x.offsetParent).pop(); if (!q) return false; q.click(); return true; }, text);
const edges = () => p.evaluate(() => ({ e: plinth.doc.root.mesh.E.size, w: Math.max(0, ...[...plinth.doc.root.mesh.V.values()].map((v) => v.p[0])) }));

ok(/Plinth/.test(await p.evaluate(() => document.title)) && (await p.evaluate(() => !!document.querySelector('link[rel=icon]'))), 'title and icon');
ok(await p.evaluate(() => plinth.keeps), 'this browser can keep work');
ok(/Draw it flat/.test(await card()) && !/Last time/.test(await card()), 'first visit has nothing to pick up');
await box(3); await p.waitForTimeout(2300);
await load();
ok(/Last time: Untitled, just now/.test(await card()), 'offers the last model: ' + (await card()).slice(-120));
ok(await press('Pick up where you left off'), 'button'); await p.waitForTimeout(500);
ok((await edges()).e === 4 && (await edges()).w === 3, 'the model came back ' + JSON.stringify(await edges()));
// carrying on uses the same place; a new model gets its own
await box(1); await p.waitForTimeout(2300);
ok((await p.evaluate(async () => (await plinth.shelf.all()).length)) === 1, 'still one model kept');
await p.evaluate(() => { plinth.doc.changed = false; plinth.settings.unit = 'ft'; return plinth.newModel ? plinth.newModel() : [...Object.getOwnPropertyNames(Object.getPrototypeOf(plinth))].length; }); await p.waitForTimeout(200);
await p.evaluate(() => { const A = plinth; if (A.doc.root.mesh.E.size) A.doc.become(new A.doc.constructor()); }); await box(7); 
await p.evaluate(() => { plinth.keepHabits(); return plinth.keepNow(); }); await p.waitForTimeout(500);
await load();
ok((await p.evaluate(() => plinth.settings.unit)) === 'ft', 'remembers the unit');
ok(await press('Recent models'), 'recent models button'); await p.waitForTimeout(250);
const rows = await p.evaluate(() => [...document.querySelectorAll('.kept')].map((r) => r.textContent)); ok(rows.length === 2, 'two models listed: ' + rows.join(' | '));
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
await p.evaluate(() => [...document.querySelectorAll('.kept')][1].querySelector('button').click()); await p.waitForTimeout(500);
ok((await edges()).w === 3, 'opened the older one ' + JSON.stringify(await edges()));
// closing right after a change still keeps it
await box(9); await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }); await p.waitForTimeout(350); await load();
await press('Pick up where you left off'); await p.waitForTimeout(500); ok((await edges()).w === 9, 'kept when the tab was hidden straight away ' + JSON.stringify(await edges()));
// ten models: only the last eight stay
await p.evaluate(async () => { for (let i = 0; i < 10; i++) await plinth.shelf.put({ id: 'm' + i, name: 'M' + i, at: Date.now() + i, size: 10 }, '{"defs":[]}'); }); ok((await p.evaluate(async () => (await plinth.shelf.all()).length)) === 8, 'keeps eight');
// storage that stops working is said out loud, and closing warns again
const lost = await p.evaluate(async () => { const A = plinth; A.shelf = { ...A.shelf, limit: 1e9, put: async () => { throw new Error('full'); } }; A._keep = 1; await A.keepNow(); A.doc.changed = true; const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); const said = A.ui.toasts.textContent; A.doc.changed = false; return { said, warned: e.defaultPrevented, keeps: A.keeps }; });
ok(/stopped keeping copies/.test(lost.said) && lost.warned && !lost.keeps, 'failure is reported ' + JSON.stringify(lost));
await p.evaluate(() => plinth.ui.about()); await p.waitForTimeout(150);
const about = await p.evaluate(() => { const d = document.querySelector('dialog.about'), t = d.textContent; d.close(); return t; }); ok(/Plinth \d+\.\d+\.\d+/.test(about) && /three\.js/.test(about) && /Permission is hereby granted/.test(about) && /SIL OPEN FONT LICENSE/i.test(about), 'about shows version and licences');
ok(asked.every((a) => a === '/plinth/' || a === '/favicon.ico'), 'asked for nothing else: ' + [...new Set(asked)].join());
const bad = errs.filter((e) => !/Autosave failed/.test(e)); ok(!bad.length, 'console: ' + bad.slice(0, 2).join(' | '));
const raw = readFileSync('site/index.html'); console.log(`${name}: ${pass} site checks passed, ${fail} failed (page ${(raw.length / 1e6).toFixed(2)} MB, ${Math.round(gzipSync(raw).length / 1000)} KB to download)`);
await b.close(); server.close(); process.exit(fail ? 1 : 0);
