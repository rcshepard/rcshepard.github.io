# Corporate Empire

A satirical strategy game of corporate takeovers across the US and southern Canada.
Live at https://rcshepard.github.io/empirecorp/ (the `empirecorp` folder of the `rcshepard.github.io` repository).

## To continue in a new Claude chat

Clone https://github.com/rcshepard/rcshepard.github.io, unzip `empirecorp/corporate-empire-source.zip` and read this file. Then:

1. Run `npm install`, make the change in `src/`, and run `node build.mjs`.
2. After a rule change, run `test/par.sh 9 5 40` to check that no company wins too often. An even split is 17%.
3. Give the user `dist/site/index.html` (the website build, which must keep the name `index.html`) and a fresh `corporate-empire-source.zip`. They upload both to the `empirecorp` folder from a phone, replacing the old ones.

`dist/corporate-empire.html` is the same game for opening inside Claude, where saving works differently. If a change makes old saves unusable, raise the version number `v` in `src/engine.js` and where `src/ui.js` checks it.

## What is where

`src/engine.js` holds the rules, `src/ai.js` the rivals, `src/data.js` and `src/cities.js` the companies, assets and territories, `src/news.js` the newspaper, and `src/ui.js`, `src/map.js` and `src/style.css` the screen. `design-notes.md` explains the reasoning.

`publisher/` is an optional GitHub Actions setup that would rebuild the game from patches. It is tested but not installed: the Claude GitHub connector had no write access when this was written, and it cannot add workflow files.

`src/geo.json` is the finished map. To redraw it after changing cities, put these Natural Earth files (public domain) in `data/`, then run `node data/geo.mjs`: `ne_10m_populated_places_simple` (as `places.json`), `ne_50m_lakes`, `ne_50m_admin_1_states_provinces`, `ne_50m_admin_1_states_provinces_lines` and `ne_50m_admin_0_boundary_lines_land`.
