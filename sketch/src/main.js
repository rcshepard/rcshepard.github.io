import { App } from './app.js';
const root = document.getElementById('app');
try {
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) throw new Error('no-webgl');
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  window.plinth = new App(root);
} catch (err) {
  console.error(err);
  root.style.display = 'block';
  root.innerHTML = err.message === 'no-webgl'
    ? '<div class="fail"><h1>This browser can\'t show 3D right now</h1><p>Plinth needs WebGL 2. Turn on hardware acceleration in your browser\'s settings and reload, or open this page in a current version of Chrome, Edge, Firefox or Safari.</p></div>'
    : '<div class="fail"><h1>Plinth couldn\'t start</h1><p>Reload the page to try again. If it keeps happening, the browser console has the details.</p></div>';
}
