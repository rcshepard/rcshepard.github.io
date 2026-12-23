// Tool icons. Drawn on a 24 grid with one filled part: the thing the tool acts on.
const I = {
  select: '<path class="f" d="M6 3v15.2l3.9-3.5 2.7 6 2.7-1.2-2.7-5.9h5.3z"/>',
  eraser: '<path class="f" d="M8.6 9.2 14 3.8 20.7 10.5 15.3 15.9z"/><path d="M8.6 9.2 3.4 14.4 8 19h4.2l3.1-3.1M4 21.5h16"/>',
  line: '<path d="M5.5 18.5 18.5 5.5"/><path class="f" d="M3.2 16.2h4.6v4.6H3.2zM16.2 3.2h4.6v4.6h-4.6z"/>',
  rect: '<path class="f" d="M12 5.6 21.5 12 12 18.4 2.5 12z"/><path d="M12 5.6v0M12 18.4v0" stroke-width="3.6" stroke-linecap="square"/>',
  circle: '<ellipse class="f" cx="12" cy="12" rx="9.4" ry="6.2"/><path d="M12 12h9.4"/><path d="M12 12v0" stroke-width="3.4" stroke-linecap="square"/>',
  polygon: '<path class="f" d="M7 6.4h10l4.6 5.6-4.6 5.6H7L2.4 12z"/><path d="M12 12v0" stroke-width="3.4" stroke-linecap="square"/>',
  arc: '<path d="M4.5 17C4.5 5 19.5 5 19.5 17"/><path d="M4.5 17h15" stroke-dasharray="2 2.4" stroke-width="1.2"/><path class="f" d="M2.4 14.9h4.2v4.2H2.4zM17.4 14.9h4.2v4.2h-4.2z"/>',
  push: '<path d="M3 14.5v3.2l9 4.3 9-4.3v-3.2"/><path class="f" d="M12 10.2 21 14.5 12 18.8 3 14.5z"/><path d="M12 14.5V2.6M8.6 6 12 2.6 15.4 6"/>',
  offset: '<path d="M12 4 22 12 12 20 2 12z"/><path class="f" d="M12 8.2 16.8 12 12 15.8 7.2 12z"/>',
  follow: '<path d="M6 17.5V11a5.5 5.5 0 0 1 5.5-5.5h8.4M16.6 2.2l3.4 3.3-3.4 3.3"/><path class="f" d="M2.8 15.2h6.4v6H2.8z"/>',
  move: '<path d="M12 2.5v19M2.5 12h19M9.2 5.3 12 2.5l2.8 2.8M9.2 18.7l2.8 2.8 2.8-2.8M5.3 9.2 2.5 12l2.8 2.8M18.7 9.2l2.8 2.8-2.8 2.8"/><path class="f" d="M9.4 9.4h5.2v5.2H9.4z"/>',
  rotate: '<path d="M20 12.6A8 8 0 1 1 17.4 6M17.9 2.2v4.3h-4.3"/><path class="f" d="M12 8.8 15.8 12 12 15.2 8.2 12z"/>',
  scale: '<path d="M3 9.5V3h6.5M21 14.5V21h-6.5" stroke-dasharray="none" stroke-width="1.2"/><path class="f" d="M3 13h8v8H3z"/><path d="M12.4 11.6 20.4 3.6M14.6 3.4h6v6"/>',
  tape: '<path d="M14 18h8v-3.4M18 18v-2.4"/><rect class="f" x="2.5" y="5" width="13" height="13" rx="3.4"/><circle cx="9" cy="11.5" r="2.8"/>',
  dim: '<path d="M3.5 5.5v13M20.5 5.5v13M3.5 12h17M6.4 9.2 3.5 12l2.9 2.8M17.6 9.2l2.9 2.8-2.9 2.8"/><path class="f" d="M9.2 9.4h5.6v5.2H9.2z"/>',
  paint: '<path class="f" d="M3.6 12 11.4 4.2 19.2 12l-6.6 6.9a1.7 1.7 0 0 1-2.4 0z"/><path d="M11.4 4.2 8.6 1.8M3.6 12h15.6M20.6 14.6c1 1.6 1.6 2.7 1.6 3.6a1.7 1.7 0 0 1-3.4 0c0-.9.7-2 1.8-3.6z"/>',
  orbit: '<ellipse cx="12" cy="12" rx="9.6" ry="3.9"/><circle class="f" cx="12" cy="12" r="4.4"/><path d="M2.4 12c0 2.2 4.3 3.9 9.6 3.9s9.6-1.7 9.6-3.9"/><path d="m18 17.6-2.9-2 2.6-2.4"/>',
  pan: '<path class="f" d="M8 12.6V6a1.5 1.5 0 0 1 3 0v5V4.2a1.5 1.5 0 0 1 3 0V11V5.6a1.5 1.5 0 0 1 3 0V12V8.4a1.4 1.4 0 0 1 2.8 0v6.9c0 4-2.5 6.5-6.2 6.5-3 0-4.7-1.2-6.2-3.8l-2.6-4.5c-1-1.7 1.3-3 2.3-1.6z"/>',
  zoom: '<path d="m15.3 15.3 6 6"/><circle class="f" cx="10.3" cy="10.3" r="7"/>',
  fit: '<path d="M2.8 8V2.8H8M16 2.8h5.2V8M21.2 16v5.2H16M8 21.2H2.8V16"/><path class="f" d="M7.8 7.8h8.4v8.4H7.8z"/>',
  undo: '<path d="M8.5 4.5 4 9l4.5 4.5M4 9h9.5a5.5 5.5 0 0 1 0 11H9"/>',
  redo: '<path d="M15.5 4.5 20 9l-4.5 4.5M20 9h-9.5a5.5 5.5 0 0 0 0 11H15"/>',
  save: '<path d="M12 3.5v11M7.5 10.5 12 15l4.5-4.5M4 16.5v4h16v-4"/>',
  panel: '<path d="M3 4.5h18v15H3zM14.5 4.5v15"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeoff: '<path d="M4 4.5 20 19.5M9.5 5.9A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.6A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-1"/>',
  lock: '<path d="M5.5 10.5h13v9.5h-13zM8.5 10.5V7.4a3.5 3.5 0 0 1 7 0v3.1"/>',
  close: '<path d="m5.5 5.5 13 13M18.5 5.5l-13 13"/>',
  plus: '<path d="M12 4.5v15M4.5 12h15"/>',
  trash: '<path d="M4 6.5h16M9 6.5V4h6v2.5M6.5 6.5 7.5 20.5h9l1-14"/>',
  down: '<path d="m6 9.5 6 6 6-6"/>',
};
export const icon = (id, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">${I[id] || ''}</svg>`;

/** A CSS cursor: a cross for the exact point, with the tool's icon beside it. */
export function cursor(id, ink, halo, tape) {
  if (id === 'select') return 'default';
  if (id === 'pan') return 'grab';
  if (id === 'place') return 'crosshair';
  const body = (I[id] || '').replace(/class="f"/g, `fill="${tape}"`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none"><path d="M8 1.5v5M8 9.5v5M1.5 8h5M9.5 8h5" stroke="${halo}" stroke-width="3.4"/><path d="M8 1.5v5M8 9.5v5M1.5 8h5M9.5 8h5" stroke="${ink}" stroke-width="1.4"/><g transform="translate(13 13) scale(.75)" stroke-linejoin="round"><g stroke="${halo}" stroke-width="5">${I[id] || ''}</g><g stroke="${ink}" stroke-width="1.9">${body}</g></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 8 8, crosshair`;
}
