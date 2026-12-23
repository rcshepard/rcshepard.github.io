import { tmpdir } from 'os';
// Google Earth files: real ones from other programs (when SAMPLES points at them), and
// round trips of our own through the dialog.
import { start } from './browser.mjs';
import { unzipSync, zipSync } from 'fflate';
import { readFileSync, writeFileSync, existsSync } from 'fs';
const DIR = process.env.SAMPLES || 'test/samples', OUT = process.env.OUT || tmpdir();
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`);
const { b, p, errs, name: browser } = await start({ w: 1180, h: 780 });
const open = (n, buf, fresh = true) => p.evaluate(async ([name, b64, f]) => { await plinth.openEarth(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name), f); return plinth.ui.toasts.textContent; }, [n, buf.toString('base64'), fresh]);
const sum = () => p.evaluate(() => { const d = plinth.doc, r = (v) => +v.toFixed(4); let bad = 0, soft = 0, placed = 0, all = 0; for (const x of d.defs.values()) bad += x.mesh.check().length; d.walk((it) => { all += it.def.mesh.F.size; for (const e of it.def.mesh.E.values()) soft += e.soft; for (const f of it.def.mesh.F.values()) placed += !!f.uv; }); const b = d.defBox(d.root); return { top: d.root.kids.length, defs: d.defs.size, comps: [...d.defs.values()].filter((x) => !x.group && x !== d.root).length, all, soft, placed, bad, mats: [...d.mats.values()].map((m) => m.key || (m.img ? 'picture' : m.color)).sort(), names: [...new Set(d.root.kids.map((k) => d.defs.get(k.def).name))].sort(), vol: r([...d.defs.values()].reduce((s, x) => s + (x.mesh.solid().closed ? x.mesh.solid().volume : 0), 0)), box: b.empty ? null : [...b.min, ...b.max].map(r), geo: d.geo && [r(d.geo.lat), r(d.geo.lon), r(d.geo.heading), r(d.geo.alt || 0)] }; });
const menu = async (label) => { await p.click('[data-menu="File"]'); await p.waitForTimeout(80); await p.evaluate((l) => [...document.querySelectorAll('.menu button')].find((q) => q.children[1].textContent === l).click(), label); await p.waitForTimeout(150); };
const field = (i, v) => p.evaluate(([k, t]) => { const el = [...document.querySelectorAll('dialog input[type=text], dialog input[type=number]')][k]; el.value = t; }, [i, v]);
const button = (t) => p.evaluate((l) => [...document.querySelectorAll('dialog button')].find((x) => x.textContent === l).click(), t);
/** Export through the menu and dialog; returns the file. */
const save = async (kind, place, file) => {
  await menu('Export KMZ for Google Earth…');
  if (place) { await field(0, place[0]); await field(1, place[1]); await field(2, place[2]); }
  await p.evaluate((k) => { const r = document.querySelector(`dialog input[value=${k}]`); r.checked = true; r.dispatchEvent(new Event('change')); }, kind);
  const [d] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), button('Export KMZ')]), buf = readFileSync(await d.path());
  writeFileSync(`${OUT}/${file}`, buf);
  return { buf, name: d.suggestedFilename() };
};
/** Without our own copy of the model: what any other program would read. */
const strip = (buf) => { const z = unzipSync(new Uint8Array(buf)); delete z['plinth/model.json']; return Buffer.from(zipSync(z)); };
const part = async (n, fn) => { const f0 = fail, e0 = errs.length; try { await fn(); } catch (e) { fail++; console.log('  THREW', e.message.slice(0, 400)); } if (errs.length > e0) { fail++; console.log('  CONSOLE', errs.slice(e0, e0 + 2).join(' | ')); } console.log(fail === f0 ? 'ok  ' : 'BAD ', n); };
const load = async (ex) => { await p.evaluate(async (k) => { plinth.doc.changed = false; await plinth.example(k); }, ex); await p.waitForTimeout(150); };

if (existsSync(DIR + '/macky-normal.kmz')) {
  const real = async (n) => { const t = await open(n, readFileSync(`${DIR}/${n}`)), s = await sum(); ok(!s.bad, `${n} is sound`); return { t, s }; };
  await part('a building made in SketchUp, with photo textures', async () => { const { t, s } = await real('macky-normal.kmz'); console.log('   faces', s.all, 'placed', s.placed, 'names', s.names.join()); eq([s.top, s.mats.filter((m) => m === 'picture').length, s.geo.slice(0, 2)], [8, 20, [40.01, -105.2728]], 'contents'); ok(Math.abs(s.box[3] - s.box[0] - 69.73) < 0.01, 'inches became metres'); ok(/\d+ faces, at 40.009993, -105.272775\.$/.test(t), t); });
  await part('textures found through the renaming list', async () => { const { t, s } = await real('macky-alt.kmz'); eq(s.mats.filter((m) => m === 'picture').length, 5, 'its five photos, each kept once'); ok(!/missing/.test(t), t); });
  await part('two models placed by their coordinates', async () => { const { s } = await real('shared.kmz'); eq(s.names, ['Building', 'Wall'], 'names'); });
  await part('map shapes become solid buildings', async () => { const { s } = await real('campus.kml'); eq([s.top, s.names.length], [4, 4], 'buildings'); ok(s.vol > 1e5, 'closed solids ' + s.vol); });
  await part('hidden map items still show, distant ones are explained', async () => { const { t, s } = await real('samples.kml'); ok(s.box && s.all > 100, 'visible'); ok(/km apart/.test(t) && /on the web/.test(t), t); });
  await part('map pictures, holes, pins, links', async () => { let r = await real('overlay.kmz'); eq([r.s.all, r.s.placed], [1, 1], 'overlay'); r = await real('holes.kml'); eq(r.s.all, 1, 'polygon with a hole'); ok(!/apart/.test(r.t), r.t); r = await real('pin.kmz'); ok(/1 map pin as guide points/.test(r.t), r.t); r = await real('link.kmz'); ok(/links to other maps were skipped/.test(r.t), r.t); });
  await part('importing adds to a model and keeps its place', async () => { await load('cabin'); await open('macky-normal.kmz', readFileSync(DIR + '/macky-normal.kmz'), false); let s = await sum(); eq(s.top, 31, 'one more group'); eq(s.geo.slice(0, 2), [40.01, -105.2728], 'takes the place of the file'); await open('macky-normal.kmz', readFileSync(DIR + '/macky-normal.kmz'), false); await p.evaluate(() => { plinth.undo(); plinth.undo(); }); s = await sum(); eq(s.top, 30, 'undone'); });
  await part('a file from another city asks where to go', async () => { await load('birdhouse'); await p.evaluate(() => { plinth.doc.geo = { lat: 41.7886, lon: -87.5987, alt: 0, heading: 0 }; }); const buf = readFileSync(DIR + '/campus.kml'), go = open('campus.kml', buf, false); await p.waitForTimeout(400); const q = await p.evaluate(() => document.querySelector('dialog')?.textContent || ''); ok(/campus\.kml is 2,9\d\d km from your model/.test(q), q); await button('Put it next to my model'); const t = await go, s = await sum(); ok(/next to your model/.test(t) && Math.max(...s.box.map(Math.abs)) < 400 && s.geo[0] === 41.7886, t + JSON.stringify(s.box)); });
}
for (const ex of ['cabin', 'birdhouse']) {
  await part(`${ex}: 3D model there and back`, async () => {
    await load(ex);
    if (ex === 'cabin') {
      await menu('Export KMZ for Google Earth…'); await button('Export KMZ'); ok(/Enter where the model stands/.test(await p.evaluate(() => document.querySelector('.err').textContent)), 'asks for a place'); await field(0, 'somewhere'); await button('Export KMZ'); ok(/doesn't read as a place/.test(await p.evaluate(() => document.querySelector('.err').textContent)), 'explains a bad place'); await p.keyboard.press('Escape'); await p.waitForTimeout(80); ok(!(await p.evaluate(() => document.querySelector('dialog'))), 'cancelled');
    }
    const a = await sum(), f = await save('model', ['https://www.google.com/maps/@41.7886,-87.5987,17z', '30', '1.5 m'], `${ex}-model.kmz`); ok(f.name === `${ex}.kmz`, f.name);
    await p.evaluate(() => { plinth.doc.changed = false; }); const t = await open(f.name, f.buf); ok(/made with Plinth/.test(t), t); const x = await sum(); eq({ ...x, geo: 0 }, { ...a, geo: 0 }, 'opens exactly as it was'); await p.evaluate(() => { plinth.doc.changed = false; plinth.doc.geo = null; }); await open(f.name, strip(f.buf)); const z = await sum(); eq(z.geo, [41.7886, -87.5987, 30, 0], 'place'); eq({ ...z, geo: 0, box: 0, vol: 0 }, { ...a, geo: 0, box: 0, vol: 0 }, 'same parts, materials and smoothing as other programs see it'); ok(Math.abs(z.vol - a.vol) < 1e-3, `same volume ${a.vol} ${z.vol}`); ok(z.box.every((v, i) => Math.abs(v - a.box[i]) < 2e-3 || i % 3 === 2), `same size ${a.box} ${z.box}`); void t;
  });
  await part(`${ex}: colored shapes there and back`, async () => {
    await load(ex); const a = await sum(), f = await save('shapes', ['41.7886, -87.5987', '30', '0'], `${ex}-shapes.kmz`); await p.evaluate(() => { plinth.doc.changed = false; plinth.doc.geo = null; }); await open(f.name, strip(f.buf)); const z = await sum(); ok(z.all >= a.all * 0.9 && !z.bad, `faces ${a.all} became ${z.all}`); ok([0, 1, 2].every((i) => Math.abs(z.box[i + 3] - z.box[i] - (i === 2 ? a.box[5] - a.box[2] : z.box[i + 3] - z.box[i])) < 1e-3), 'height kept'); eq(a.names.every((n) => z.names.includes(n)), true, 'names kept');
  });
}
if (existsSync(DIR + '/macky-normal.kmz')) await part('photo textures survive an export and a saved file', async () => {
  await open('macky-normal.kmz', readFileSync(DIR + '/macky-normal.kmz')); const a = await sum(), f = await save('model', null, 'macky-again.kmz'); await p.evaluate(() => { plinth.doc.changed = false; }); await open('m.kmz', f.buf); const z = await sum(); eq([z.all, z.placed, z.mats, z.bad], [a.all, a.placed, a.mats, 0], 'same faces and pictures'); await p.evaluate(() => { plinth.doc.changed = false; }); await open('m.kmz', strip(f.buf)); const w = await sum(); ok(!w.bad && w.all >= a.all && w.all < a.all * 1.2 && w.box.every((v, i) => Math.abs(v - a.box[i]) < 1e-3), `as others see it: ${a.all} faces, then ${w.all}`);
  const again = await p.evaluate(async () => { const t = JSON.stringify(plinth.fileData()); plinth.doc.changed = false; plinth.load(JSON.parse(t)); await new Promise((r) => setTimeout(r, 600)); return { kb: Math.round(t.length / 1024), pics: [...plinth.doc.mats.values()].filter((m) => m.img).length, geo: plinth.doc.geo.lat }; }); ok(again.pics === w.mats.filter((m) => m === 'picture').length && again.geo > 40, JSON.stringify(again));
});
await part('hidden groups stay out of an export', async () => {
  await load('birdhouse'); await p.evaluate(() => { const k = plinth.doc.root.kids.find((q) => plinth.doc.defs.get(q.def).name === 'Perch'); plinth.doc.sel.set({ kids: [k.id] }); plinth.hideSelection(); });
  for (const kind of ['model', 'shapes']) { const f = await save(kind, ['41.7886, -87.5987', '0', '0'], 'hidden.kmz'), z = unzipSync(new Uint8Array(f.buf)), all = Object.entries(z).filter(([n]) => /\.(kml|dae|json)$/.test(n)).map(([, d]) => new TextDecoder().decode(d)).join(''); ok(!/Perch/.test(all) && /Turned.post/.test(all), `${kind} leaves it out`); }
});
const CAMP = process.env.CAMP || 'test/samples/site.kmz';
if (existsSync(CAMP)) await part('a whole site: 22,000 placed parts stay quick to draw and search', async () => {
  const t = await open('CampEllis_Merged.kmz', readFileSync(CAMP)), s = await sum(); eq(s.names, ['Buildings', 'Roads', 'Unidentified buildings'], 'named after their folders'); ok(!s.bad && s.all === 123857 && !/apart/.test(t), t);
  const r = await p.evaluate(() => { const A = plinth; A.view.render(); const calls = A.view.gl.info.render.calls; A.openGroup(A.doc.root.kids[1].id); const c = A.pick.active.kids[900], q = A.cam; q.set(q.framing(c.box)); const at = q.project(c.box.center), hit = A.under(at[0], at[1]); A.doc.sel.set({ kids: [c.kid.id] }); const before = A.pick.items.length, m = c.kid.m; A.edit('Move', (_, d) => { const k = d.kid(c.kid.id); k.m = [...k.m.slice(0, 12), k.m[12] + 5, k.m[13], k.m[14], 1]; }); const moved = A.pick.active.kids[900], kept = A.pick.active.kids.filter((k, i) => i !== 900).length, near = A.pick.near(at[0], at[1], 8).length; A.undo(); return { calls, hit: hit?.kind, before, dx: moved.m[12] - m[12] || moved.m[12] - c.m[12], kept, near, back: A.pick.active.kids[900].m[12] === c.m[12] }; });
  ok(r.calls < 600 && r.hit === 'kid' && r.before === 22046 && Math.abs(r.dx - 5) < 1e-6 && r.back && r.near < r.before / 6, JSON.stringify(r));
});
await part('parts switched off in the map come in switched off', async () => {
  const sq = (x, off) => `<Placemark><name>P${x}</name>${off ? '<visibility>0</visibility>' : ''}<Polygon><outerBoundaryIs><LinearRing><coordinates>${x},40 ${x + 0.001},40 ${x + 0.001},40.001 ${x},40.001 ${x},40</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`, k = (b) => Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${b}</Document></kml>`), off = () => p.evaluate(() => plinth.doc.root.kids.map((q) => q.hide));
  let t = await open('a.kml', k(sq(-90, false) + sq(-90.002, true))); eq(await off(), [false, true], 'one hidden'); ok(/One part is switched off; turn it on under Groups/.test(t), t);
  t = await open('b.kml', k(sq(-90, true) + sq(-90.002, true))); eq(await off(), [false, false], 'never everything'); ok(!/switched off/.test(t), t);
});
await part('map shapes without outlines, and walls hung from lines', async () => {
  const st = '<Style id="q"><LineStyle><width>0</width></LineStyle><PolyStyle><color>ff357a4d</color><outline>0</outline></PolyStyle></Style>', c = (x, y, z) => `${-90 + x / 85000},${40 + y / 111000},${z}`, sq = (x) => `<Polygon><altitudeMode>relativeToGround</altitudeMode><outerBoundaryIs><LinearRing><coordinates>${[[x, 0], [x + 50, 0], [x + 50, 50], [x, 50], [x, 0]].map((q) => c(...q, 14)).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
  await open('w.kml', Buffer.from(`<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${st}<Placemark><name>Wood</name><styleUrl>#q</styleUrl><MultiGeometry>${sq(0)}${sq(50)}<LineString><extrude>1</extrude><altitudeMode>relativeToGround</altitudeMode><coordinates>${[[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]].map((q) => c(...q, 14)).join(' ')}</coordinates></LineString></MultiGeometry></Placemark></Document></kml>`));
  const r = await p.evaluate(() => { const d = [...plinth.doc.defs.values()].find((x) => x.mesh.F.size), F = [...d.mesh.F.values()]; return { tops: F.filter((f) => Math.abs(f.n[2]) > 0.9).length, walls: F.filter((f) => Math.abs(f.n[2]) < 0.1).length, painted: F.every((f) => f.mat && f.back === f.mat), bad: d.mesh.check().length }; }); eq(r, { tops: 1, walls: 4, painted: true, bad: 0 }, 'one top, four walls');
});
await part('setting groups on the ground, inside holders and out', async () => {
  await load('birdhouse');
  const r = await p.evaluate(() => { const A = plinth, D = A.doc, low = () => D.root.kids.map((k) => +D.defBox(D.defs.get(k.def), k.m).min[2].toFixed(4)), was = low(); A.settle(); const all = low(); A.undo(); const back = low(); const id = D.root.kids[was.findIndex((z) => z > 0.1)].id; D.sel.set({ kids: [id] }); A.settle(); const one = low(); A.settle(); const say = A.ui.toasts.textContent; A.undo(); return { all: all.every((z) => Math.abs(z) < 2e-3), back: JSON.stringify(back) === JSON.stringify(was), one: one.filter((z, i) => z !== was[i]).length, say, undone: JSON.stringify(low()) === JSON.stringify(was) }; });
  eq([r.all, r.back, r.one, r.undone], [true, true, 1, true], 'all, undone, one only, undone'); ok(/already stands on the ground/.test(r.say), r.say);
});
await part('damaged and wrong files are explained', async () => { const t = async (n, s) => open(n, Buffer.from(s)); ok(/isn't a KMZ or KML file/.test(await t('a.kmz', 'hello')), 'plain text'); ok(/damaged/.test(await t('b.kmz', 'PK\x03\x04 not really')), 'broken zip'); ok(/damaged data/.test(await t('c.kml', '<kml><Document><Placemark></kml>')), 'broken map'); });
await part('location dialog', async () => { await load('birdhouse'); await menu('Location on Earth…'); await field(0, `33°51'24"S 151°12'55"E`); await p.waitForTimeout(60); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT }); await button('Set location'); await p.waitForTimeout(100); const g = await p.evaluate(() => [plinth.doc.geo.lat, plinth.doc.geo.lon, plinth.ui.panelEls.selection.textContent]); ok(Math.abs(g[0] + 33.856667) < 1e-5 && g[2].includes('-33.856667'), JSON.stringify(g)); });
console.log(`\n${browser}: ${pass} KMZ checks passed, ${fail} failed`);
await b.close();
process.exit(fail ? 1 : 0);
