// Materials. Textures are drawn here in code, at real-world sizes, so nothing is downloaded.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const shade = (c, k) => { const v = hex(c).map((x) => Math.max(0, Math.min(255, Math.round(x * k)))); return `rgb(${v})`; };

const DRAW = {
  boards(g, w, h, R, c, { across = 6, seam = 0.72, grain = 60, lap = false }) {
    const bw = w / across;
    for (let i = 0; i < across; i++) {
      const k = 0.92 + R() * 0.16;
      g.fillStyle = shade(c, k);
      g.fillRect(i * bw, 0, bw + 1, h);
      g.save();
      g.beginPath();
      g.rect(i * bw, 0, bw, h);
      g.clip();
      for (let j = 0; j < grain; j++) {
        const x = i * bw + R() * bw, a = 1 + R() * 3, p = R() * 6.28;
        g.strokeStyle = shade(c, k * (R() < 0.6 ? 0.86 : 1.08));
        g.globalAlpha = 0.25 + R() * 0.35;
        g.lineWidth = 0.5 + R() * 1.4;
        g.beginPath();
        for (let y = 0; y <= h; y += h / 8) g.lineTo(x + Math.sin((y / h) * 6.283 + p) * a, y); // tiles top to bottom
        g.stroke();
      }
      g.restore();
      g.globalAlpha = 1;
      if (lap) {
        const s = g.createLinearGradient(i * bw, 0, i * bw + bw, 0);
        s.addColorStop(0, 'rgba(255,255,255,.12)');
        s.addColorStop(0.86, 'rgba(0,0,0,0)');
        s.addColorStop(1, 'rgba(0,0,0,.42)'); // the shadow under the board above
        g.fillStyle = s;
        g.fillRect(i * bw, 0, bw, h);
      } else {
        g.fillStyle = shade(c, seam);
        g.fillRect(i * bw, 0, Math.max(1.5, w * 0.005), h);
      }
    }
  },
  brick(g, w, h, R, c, { rows = 8, cols = 4, mortar = '#c9c3b6', gap = 0.012 }) {
    g.fillStyle = mortar;
    g.fillRect(0, 0, w, h);
    const bh = h / rows, bw = w / cols, m = w * gap;
    for (let r = 0; r < rows; r++)
      for (let i = -1; i < cols; i++) {
        const x = i * bw + (r % 2 ? bw / 2 : 0), key = (r * 31 + ((i + cols) % cols)) * 7 + 3, k = 0.82 + rng(key)() * 0.32;
        g.fillStyle = shade(c, k);
        g.fillRect(x + m / 2, r * bh + m / 2, bw - m, bh - m);
      }
    speckle(g, w, h, R, 0.06, 5000);
  },
  shingles(g, w, h, R, c, { rows = 6, cols = 5 }) {
    const bh = h / rows, bw = w / cols;
    for (let r = 0; r < rows; r++)
      for (let i = -1; i <= cols; i++) {
        const q = rng((r * 17 + ((i + cols) % cols)) * 13 + 1), k = 0.8 + q() * 0.34, x = i * bw + (r % 2 ? bw / 2 : 0);
        g.fillStyle = shade(c, k);
        g.fillRect(x, r * bh, bw, bh);
        const s = g.createLinearGradient(0, r * bh, 0, r * bh + bh);
        s.addColorStop(0, 'rgba(0,0,0,.42)');
        s.addColorStop(0.22, 'rgba(0,0,0,.06)');
        s.addColorStop(1, 'rgba(255,255,255,.08)');
        g.fillStyle = s;
        g.fillRect(x, r * bh, bw, bh);
        g.fillStyle = 'rgba(0,0,0,.45)';
        g.fillRect(x, r * bh, Math.max(1.5, w * 0.006), bh);
      }
    speckle(g, w, h, R, 0.07, 6000);
  },
  tiles(g, w, h, R, c, { n = 4, grout = '#a9aca8' }) {
    g.fillStyle = grout;
    g.fillRect(0, 0, w, h);
    const s = w / n, m = w * 0.008;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.fillStyle = shade(c, 0.96 + R() * 0.07); g.fillRect(i * s + m, j * s + m, s - 2 * m, s - 2 * m); }
  },
  speckled(g, w, h, R, c, { amount = 0.08, dots = 14000, blotches = 26 }) {
    g.fillStyle = c;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < blotches; i++) {
      const x = R() * w, y = R() * h, r = w * (0.06 + R() * 0.16), v = R() < 0.5 ? 0 : 255;
      for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) {
        const s = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
        s.addColorStop(0, `rgba(${v},${v},${v},.05)`);
        s.addColorStop(1, `rgba(${v},${v},${v},0)`);
        g.fillStyle = s;
        g.fillRect(x + dx - r, y + dy - r, 2 * r, 2 * r);
      }
    }
    speckle(g, w, h, R, amount, dots);
  },
  grass(g, w, h, R, c) {
    g.fillStyle = shade(c, 0.82);
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      const x = R() * w, y = R() * h, l = 4 + R() * 9, a = -1.57 + (R() - 0.5) * 1.5;
      g.strokeStyle = shade(c, 0.7 + R() * 0.65);
      g.lineWidth = 0.8 + R();
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  },
  ribs(g, w, h, R, c, { n = 8 }) {
    for (let i = 0; i < n; i++) {
      const s = g.createLinearGradient((i * w) / n, 0, ((i + 1) * w) / n, 0);
      s.addColorStop(0, shade(c, 0.72));
      s.addColorStop(0.35, shade(c, 1.12));
      s.addColorStop(0.7, shade(c, 0.98));
      s.addColorStop(1, shade(c, 0.72));
      g.fillStyle = s;
      g.fillRect((i * w) / n, 0, w / n + 1, h);
    }
  },
  gravel(g, w, h, R, c) {
    g.fillStyle = shade(c, 0.7);
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) {
      const x = R() * w, y = R() * h, r = 3 + R() * 7, a = R() * 3;
      g.fillStyle = shade(c, 0.78 + R() * 0.45);
      for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) {
        if (x + dx < -9 || x + dx > w + 9 || y + dy < -9 || y + dy > h + 9) continue;
        g.beginPath();
        g.ellipse(x + dx, y + dy, r, r * 0.72, a, 0, 6.3);
        g.fill();
      }
    }
  },
};
function speckle(g, w, h, R, amount, n) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = R() < 0.5 ? `rgba(0,0,0,${amount})` : `rgba(255,255,255,${amount})`;
    const s = 1 + R() * 2;
    g.fillRect(R() * w, R() * h, s, s);
  }
}

/** Ready-made materials. size is the real width and height one repeat covers, in metres. */
export const LIBRARY = [
  ['Wood', [
    { key: 'pine', name: 'Pine boards', color: '#dfbd86', tex: ['boards', { across: 6 }], size: [0.84, 1.6] },
    { key: 'oak', name: 'Oak boards', color: '#b98a55', tex: ['boards', { across: 6, grain: 90 }], size: [0.9, 1.6] },
    { key: 'walnut', name: 'Walnut boards', color: '#6d4a33', tex: ['boards', { across: 5, grain: 90 }], size: [0.9, 1.6] },
    { key: 'ply', name: 'Birch plywood', color: '#e4cfa6', tex: ['boards', { across: 1, seam: 1, grain: 170 }], size: [1.2, 1.6] },
    { key: 'lap', name: 'White lap siding', color: '#eceae3', tex: ['boards', { across: 6, grain: 8, lap: true }], size: [0.9, 0.9], turn: true },
    { key: 'lapred', name: 'Red lap siding', color: '#93392d', tex: ['boards', { across: 6, grain: 12, lap: true }], size: [0.9, 0.9], turn: true },
  ]],
  ['Masonry and roofing', [
    { key: 'brick', name: 'Red brick', color: '#a5503b', tex: ['brick', {}], size: [0.9, 0.6] },
    { key: 'block', name: 'Concrete block', color: '#b3b1a9', tex: ['brick', { rows: 4, cols: 2, mortar: '#8f8d86', gap: 0.01 }], size: [0.8, 0.8] },
    { key: 'concrete', name: 'Concrete', color: '#b6b5af', tex: ['speckled', {}], size: [1.5, 1.5] },
    { key: 'shingle', name: 'Slate shingles', color: '#59626b', tex: ['shingles', {}], size: [1.2, 0.9] },
    { key: 'cedar', name: 'Cedar shakes', color: '#9b6b45', tex: ['shingles', { cols: 7 }], size: [1.05, 0.9] },
    { key: 'steel', name: 'Ribbed steel', color: '#8d989c', tex: ['ribs', {}], size: [0.8, 0.8] },
  ]],
  ['Ground and floors', [
    { key: 'grass', name: 'Grass', color: '#6f9a4b', tex: ['grass', {}], size: [1.6, 1.6] },
    { key: 'gravel', name: 'Gravel', color: '#a79c8a', tex: ['gravel', {}], size: [1, 1] },
    { key: 'tile', name: 'White tile', color: '#e9ebe8', tex: ['tiles', {}], size: [0.8, 0.8] },
    { key: 'slab', name: 'Paving slabs', color: '#9d9a92', tex: ['tiles', { n: 2, grout: '#6c6a64' }], size: [1.2, 1.2] },
  ]],
  ['See-through', [
    { key: 'glass', name: 'Clear glass', color: '#a9cbd6', alpha: 0.32, size: [1, 1] },
    { key: 'tint', name: 'Bronze glass', color: '#7d6a4c', alpha: 0.5, size: [1, 1] },
    { key: 'water', name: 'Water', color: '#3f7f98', alpha: 0.62, size: [1, 1] },
  ]],
  ['Colors', [
    ['white', 'White', '#f7f6f1'], ['stone', 'Stone', '#c4c1b6'], ['grey', 'Grey', '#8c9291'], ['graphite', 'Graphite', '#2e3436'],
    ['red', 'Signal red', '#c23a2b'], ['orange', 'Orange', '#e07b2c'], ['yellow', 'Yellow', '#eabf32'], ['sage', 'Sage', '#93a98b'],
    ['green', 'Spruce green', '#2f6b4f'], ['sky', 'Sky blue', '#86b6cf'], ['blue', 'Blue', '#2b5f9e'], ['navy', 'Navy', '#22364f'],
    ['plum', 'Plum', '#6b3a5b'], ['pink', 'Pink', '#d88f94'], ['sand', 'Sand', '#dcc79c'], ['brown', 'Brown', '#5f4330'],
  ].map(([key, name, color]) => ({ key, name, color, size: [1, 1] }))],
];
export const BUILTIN = new Map(LIBRARY.flatMap(([, l]) => l).map((m) => [m.key, m]));

const cache = new Map(), pictures = new Map();

/** Pictures that came with a file have to be decoded before they can be drawn. */
export async function loadPictures(mats) {
  await Promise.all([...mats].filter((m) => m.img && !pictures.has(m.img)).map(async (m) => {
    try {
      const im = new Image();
      im.src = m.img;
      await im.decode();
      const c = document.createElement('canvas'), k = Math.min(1, 2048 / Math.max(im.naturalWidth, im.naturalHeight));
      c.width = Math.max(1, Math.round(im.naturalWidth * k));
      c.height = Math.max(1, Math.round(im.naturalHeight * k));
      c.getContext('2d', { willReadFrequently: true }).drawImage(im, 0, 0, c.width, c.height); // read back for its average colour
      pictures.set(m.img, c);
    } catch { pictures.set(m.img, null); }
  }));
}

/** The picture for a material, or null for plain colours. */
export function textureCanvas(mat) {
  if (mat.img) return pictures.get(mat.img) || null;
  if (!mat.tex) return null;
  const key = JSON.stringify([mat.tex, mat.color, mat.turn]);
  if (!cache.has(key)) {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    if (mat.turn) { g.translate(0, 512); g.rotate(-Math.PI / 2); }
    DRAW[mat.tex[0]](g, 512, 512, rng(7), mat.color, mat.tex[1] || {});
    cache.set(key, c);
  }
  return cache.get(key);
}
