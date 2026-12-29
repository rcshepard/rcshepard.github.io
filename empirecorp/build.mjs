// Bundles everything into one self-contained HTML file.
import fs from 'fs'; import { buildSync } from 'esbuild';
const F = [['Caprasimo', 'caprasimo', 400], ['League Gothic', 'league-gothic', 400], ['Libre Franklin', 'libre-franklin', 400], ['Libre Franklin', 'libre-franklin', 600], ['Libre Franklin', 'libre-franklin', 700], ['UnifrakturCook', 'unifrakturcook', 700]];
const fonts = F.map(([n, f, w]) => `@font-face{font-family:"${n}";font-weight:${w};font-display:block;src:url(data:font/woff2;base64,${fs.readFileSync(`node_modules/@fontsource/${f}/files/${f}-latin-${w}-normal.woff2`).toString('base64')}) format("woff2")}`).join('');
const js = buildSync({ entryPoints: ['src/ui.js'], bundle: true, format: 'iife', charset: 'utf8', loader: { '.json': 'json' }, write: false, target: 'es2021' }).outputFiles[0].text.replace(/<\/script/g, '<\\/script');
const html = fs.readFileSync('src/index.html', 'utf8').replace('/*FONTS*/', () => fonts).replace('/*CSS*/', () => fs.readFileSync('src/style.css', 'utf8')).replace('/*JS*/', () => js);
fs.mkdirSync('dist/site', { recursive: true }); fs.writeFileSync('dist/corporate-empire.html', html);          // for opening inside Claude
const icon = 'data:image/png;base64,' + fs.readFileSync('src/icon.png').toString('base64');
const site = html.replace('<style>', () => '<meta name="theme-color" content="#1b4a3b"><meta name="description" content="A satirical strategy game of corporate takeovers across the US and Canada.">' + `<link rel="icon" href="${icon}"><link rel="apple-touch-icon" href="${icon}">` + '<style>')
  .replace('<div id="start">', () => `<script>${fs.readFileSync('src/store.js', 'utf8')}</script>\n<div id="start">`);
fs.writeFileSync('dist/site/index.html', site);          // for GitHub Pages
console.log((html.length / 1024).toFixed(0) + ' KB');
