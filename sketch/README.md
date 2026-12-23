# Plinth

A push/pull 3D modeler that runs in the browser: draw a flat shape, pull it into a solid. It is one HTML file with nothing to install. Models stay on your computer. Nothing is uploaded, and there are no accounts or trackers.

It opens and saves its own `.plinth` files, reads and writes Google Earth KMZ, and exports GLB, OBJ, STL and PNG. The last eight models are also kept in the browser, under File > Recent models.

Needs a current Chrome, Edge, Firefox or Safari with WebGL 2.

## Publishing

The workflow in `.github/workflows/publish.yml` tests, builds and publishes the site whenever `main` changes. Turn it on once under Settings > Pages > Source: GitHub Actions.

To host it by hand instead, run `npm run build` and upload the contents of `site/` anywhere that serves files.

## Changing it

    npm install
    npm run build     # writes build/plinth.html (one file) and site/ (for a web host)
    npm test          # geometry engine tests, no browser needed

`npm run test:browser` drives the built page with a real mouse and keyboard. Run `npx playwright install chromium` once first. Some Google Earth tests need sample files and are skipped without them.

## Where things are

| File | What it does |
| --- | --- |
| `src/mesh.js`, `src/planar.js` | The model: edges and faces that split, merge and heal |
| `src/ops.js` | Push/pull, offset, follow path, solids |
| `src/doc.js` | Groups, components, undo, file format |
| `src/infer.js`, `src/pick.js` | Snapping, and what is under the pointer |
| `src/tools.js` | Every tool |
| `src/kmz.js`, `src/build.js`, `src/geo.js` | Google Earth files, clean faces from triangles, map coordinates |
| `src/view.js`, `src/cache.js` | Drawing with three.js |
| `src/ui.js`, `src/style.css` | Menus, panels, the tape |
| `src/commands.js`, `src/io.js` | Grouping, materials, saving, exporting |
| `src/shelf.js` | Models kept in the browser between visits |

Lengths are metres and Z is up. three.js (MIT), fflate (MIT), earcut (ISC) and the Barlow fonts (OFL) are bundled into the page, with their licences under Help > About Plinth.
