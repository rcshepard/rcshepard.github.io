// Opens the built app in Chromium (Playwright) or, with BROWSER=firefox, in Firefox
// through geckodriver, behind the same small set of functions.
import { createRequire } from 'module';
import { spawn } from 'child_process';
import { writeFileSync } from 'fs';
import { fileURLToPath } from 'url';

const FILE = fileURLToPath(new URL('../build/plinth.html', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function start(opts = {}) {
  return process.env.BROWSER === 'firefox' ? firefox(opts) : chromium(opts);
}

async function chromium({ w = 1440, h = 900, dark = false, file = FILE, url = '', touch = false, motion = false } = {}) {
  const pw = await import('playwright').catch((err) => { if (!process.env.PLAYWRIGHT) throw err; return createRequire(process.env.PLAYWRIGHT)('playwright'); });
  const b = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const c = await b.newContext({ viewport: { width: w, height: h }, colorScheme: dark ? 'dark' : 'light', hasTouch: touch, acceptDownloads: true, reducedMotion: motion ? 'no-preference' : 'reduce' });
  const p = await c.newPage(), errs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.text().slice(0, 600)); });
  p.on('pageerror', (e) => errs.push('PAGEERROR ' + (e.stack || e.message).slice(0, 600)));
  await p.goto(url || 'file://' + file);
  await p.waitForTimeout(700);
  return { b, p, errs, name: 'Chromium ' + b.version() };
}

const KEYS = { Control: '\uE009', Shift: '\uE008', Alt: '\uE00A', Enter: '\uE007', Escape: '\uE00C', ArrowUp: '\uE013', ArrowLeft: '\uE012', ArrowRight: '\uE014', ArrowDown: '\uE015', Space: ' ', Delete: '\uE017', Backspace: '\uE003', Tab: '\uE004' };

async function firefox({ w = 1440, h = 900, dark = false, file = FILE, url = '' } = {}) {
  const env = process.env.FIREFOX_ENV || '/tmp/ff/root/envs/ff', // a conda environment with firefox and geckodriver
     port = 4700 + Math.floor(Math.random() * 200);
  const screen = `:${90 + (port % 100)}`, xv = spawn('/usr/bin/Xvfb', [screen, '-screen', '0', `${Math.max(1600, w)}x1200x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
  await sleep(500);
  const drv = spawn(env + '/bin/geckodriver', ['--port', String(port), '--binary', env + '/bin/firefox'], { env: { ...process.env, HOME: '/tmp/ff', LD_LIBRARY_PATH: env + '/lib:/usr/lib/x86_64-linux-gnu', __EGL_VENDOR_LIBRARY_FILENAMES: '/usr/share/glvnd/egl_vendor.d/50_mesa.json', LIBGL_DRIVERS_PATH: '/usr/lib/x86_64-linux-gnu/dri', MOZ_X11_EGL: '1', DISPLAY: screen, LIBGL_ALWAYS_SOFTWARE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  drv.stdout.on('data', (d) => (log += d));
  drv.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${port}/status`); break; } catch { await sleep(150); } }
  let base = `http://127.0.0.1:${port}/session`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), j = await r.json();
    if (j.value?.error) throw new Error(`${j.value.error}: ${j.value.message}`.slice(0, 500));
    return j.value;
  };
  let s;
  try {
    s = await call('POST', '', { capabilities: { alwaysMatch: { browserName: 'firefox', 'moz:firefoxOptions': { args: [], prefs: { 'webgl.force-enabled': true, 'webgl.disabled': false, 'webgl.out-of-process': false, 'gfx.x11-egl.force-enabled': true, 'security.sandbox.content.level': 0, 'webgl.enable-surface-texture': false, 'ui.systemUsesDarkTheme': dark ? 1 : 0, 'layout.css.prefers-color-scheme.content-override': dark ? 0 : 1, 'ui.prefersReducedMotion': 1, 'accessibility.typeaheadfind.enablesound': false } } } } });
  } catch (e) { drv.kill(); xv.kill(); throw new Error(e.message + '\n' + log.slice(-1500)); }
  base += '/' + s.sessionId;
  await call('POST', '/window/rect', { width: w, height: h + 90 });
  await call('POST', '/url', { url: url || 'file://' + file });
  await sleep(900);
  const errs = [], run = (src, args = []) => call('POST', '/execute/sync', { script: src, args });
  await run(`window.__errs = []; const e0 = console.error; console.error = (...a) => { window.__errs.push(a.map((x) => x && x.stack || String(x)).join(' ').slice(0, 500)); e0(...a); }; addEventListener('error', (e) => window.__errs.push('PAGEERROR ' + e.message));`);
  const act = (id, type, actions, extra) => call('POST', '/actions', { actions: [{ type, id, actions, ...extra }] });
  const mouse = (actions) => act('m', 'pointer', actions, { parameters: { pointerType: 'mouse' } });
  let at = [0, 0];
  const p = {
    evaluate: async (fn, arg) => { const v = await run(`return (${typeof fn === 'string' ? `() => (${fn})` : fn.toString()})(arguments[0]);`, [arg ?? null]); for (const e of await run('return (window.__errs || []).splice(0);')) errs.push(e); return v; },
    waitForTimeout: sleep,
    mouse: {
      move: async (x, y, { steps = 1 } = {}) => { const a = []; for (let i = 1; i <= steps; i++) a.push({ type: 'pointerMove', duration: 8, x: Math.round(at[0] + ((x - at[0]) * i) / steps), y: Math.round(at[1] + ((y - at[1]) * i) / steps), origin: 'viewport' }); at = [x, y]; await mouse(a); },
      down: (o = {}) => mouse([{ type: 'pointerDown', button: { left: 0, middle: 1, right: 2 }[o.button || 'left'] }]),
      up: (o = {}) => mouse([{ type: 'pointerUp', button: { left: 0, middle: 1, right: 2 }[o.button || 'left'] }]),
      dblclick: async (x, y) => { await p.mouse.move(x, y); await mouse([{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]); },
      wheel: (dx, dy) => act('w', 'wheel', [{ type: 'scroll', x: Math.round(at[0]), y: Math.round(at[1]), deltaX: dx, deltaY: dy, origin: 'viewport' }]),
    },
    keyboard: {
      press: async (combo) => { const ks = combo.length > 1 && combo.includes('+') ? combo.split('+') : [combo], v = ks.map((k) => KEYS[k] || k); await act('k', 'key', [...v.map((value) => ({ type: 'keyDown', value })), ...v.slice().reverse().map((value) => ({ type: 'keyUp', value }))]); },
      down: (k) => act('k', 'key', [{ type: 'keyDown', value: KEYS[k] || k }]),
      up: (k) => act('k', 'key', [{ type: 'keyUp', value: KEYS[k] || k }]),
      type: async (t) => { for (const c of t) await p.keyboard.press(c); },
    },
    click: async (sel) => { const r = await p.evaluate((s) => { const el = document.querySelector(s); el.scrollIntoView({ block: 'nearest' }); const q = el.getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2]; }, sel); await p.mouse.move(...r); await p.mouse.down(); await p.mouse.up(); },
    screenshot: async ({ path }) => writeFileSync(path, Buffer.from(await call('GET', '/screenshot'), 'base64')),
  };
  const kill = async () => { try { await call('DELETE', ''); } catch { /* already gone */ } drv.kill(); xv.kill(); await sleep(200); };
  return { b: { close: kill }, p, errs, name: 'Firefox ' + s.capabilities.browserVersion, log: () => log };
}
