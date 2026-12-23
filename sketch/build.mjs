// Packs everything into one self-contained HTML file: node build.mjs [outfile]
// Also writes site/, the folder that GitHub Pages (or any web host) serves.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';
const out = process.argv[2] || 'build/plinth.html', { version } = JSON.parse(readFileSync('package.json', 'utf8'));
// The licences of everything bundled in ask for their notices to travel with it.
const parts = [['three.js', 'three'], ['fflate', 'fflate'], ['earcut', 'earcut'], ['Barlow Condensed typeface', '@fontsource/barlow-condensed'], ['Barlow Semi Condensed typeface', '@fontsource/barlow-semi-condensed']];
const notices = 'Plinth includes the following open source work.\n\n' + parts.map(([name, dir]) => `${name} ${JSON.parse(readFileSync(`node_modules/${dir}/package.json`, 'utf8')).version}\n${'-'.repeat(60)}\n${readFileSync(`node_modules/${dir}/LICENSE`, 'utf8').trim()}`).join('\n\n\n') + '\n';
const about = 'Draw a flat shape, pull it into a solid. A free 3D modeler that runs in your browser, with nothing to install and nothing uploaded.';
const mark = (ink) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${ink}" d="M12 11.6 22 16v2.6L12 23 2 18.6V16z"/><path fill="#ffc61a" d="M12 1.4 18 4v7.8l-6 2.7-6-2.7V4z"/><path fill="${ink}" fill-opacity=".34" d="M12 6.6 18 4v7.8l-6 2.7z"/></svg>`;
const src = ['cache', 'view', 'io'].map((f) => readFileSync(`src/${f}.js`, 'utf8')).join('\n');
const names = [...new Set([...src.matchAll(/THREE\.([A-Za-z0-9]+)/g)].map((m) => m[1]))];
const lib = await build({
  stdin: { contents: `export { ${names.join(', ')} } from 'three';\nexport { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';`, resolveDir: '.' },
  bundle: true, minify: true, format: 'iife', globalName: 'THREELIB', write: false, legalComments: 'none',
});
const app = await build({
  entryPoints: ['src/main.js'], bundle: true, format: 'iife', write: false, charset: 'utf8', legalComments: 'none', define: { VERSION: JSON.stringify(version) },
  plugins: [{ name: 'three-global', setup(b) {
    b.onResolve({ filter: /^three($|\/)/ }, (a) => ({ path: a.path, namespace: 'g' }));
    b.onLoad({ filter: /.*/, namespace: 'g' }, () => ({ contents: 'module.exports = globalThis.THREELIB;' }));
  } }],
});
const font = (family, file, weight) => `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource/${file}`).toString('base64')}) format("woff2")}`;
const fonts = [
  ...[400, 500, 600].map((w) => font('Barlow Semi Condensed', `barlow-semi-condensed/files/barlow-semi-condensed-latin-${w}-normal.woff2`, w)),
  ...[500, 600].map((w) => font('Barlow Condensed', `barlow-condensed/files/barlow-condensed-latin-${w}-normal.woff2`, w)),
].join('\n');
const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plinth: a 3D modeler in your browser</title>
<meta name="description" content="${about}">
<meta property="og:title" content="Plinth">
<meta property="og:description" content="${about}">
<meta property="og:type" content="website">
<meta name="theme-color" content="#e2e7e3" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1b221f" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(mark('#26302b'))}">
<style>
${fonts}
${readFileSync('src/style.css', 'utf8')}</style>
</head>
<body>
<div id="app"></div>
<script type="text/plain" id="notices">
${safe(notices)}</script>
<!-- three.js, only the parts used here -->
<script>${safe(lib.outputFiles[0].text)}globalThis.THREELIB=THREELIB;</script>
<!-- Plinth -->
<script>
${safe(app.outputFiles[0].text)}</script>
</body>
</html>
`;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
mkdirSync('site', { recursive: true });
writeFileSync('site/index.html', html);
writeFileSync('site/licenses.txt', notices);
writeFileSync('site/.nojekyll', '');
console.log(out, (html.length / 1024).toFixed(0) + ' KB', `(three ${(lib.outputFiles[0].text.length / 1024).toFixed(0)} KB, app ${(app.outputFiles[0].text.length / 1024).toFixed(0)} KB)`);
