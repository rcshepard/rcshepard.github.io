// Flat (2D) geometry used by the modeling engine: finding the closed regions that a
// set of lines on one plane encloses, triangulating them, and point-in-polygon tests.
import earcut from 'earcut';

export const area2 = (l) => {
  let s = 0;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) s += l[j][0] * l[i][1] - l[i][0] * l[j][1];
  return s / 2;
};

/** Even-odd test of a 2D point against a set of loops (outer boundary plus holes). */
export function inLoops(p, loops) {
  let inside = false;
  const x = p[0], y = p[1];
  for (const l of loops) {
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
      const a = l[i], b = l[j];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
  }
  return inside;
}

/** Triangles (index triples into the concatenated loops) for a polygon with holes. */
export function triangulate(loops) {
  const flat = [], holes = [];
  for (let i = 0; i < loops.length; i++) {
    if (i) holes.push(flat.length / 2);
    for (const p of loops[i]) flat.push(p[0], p[1]);
  }
  return earcut(flat, holes, 2);
}

/** A point well inside the polygon: the centre of its largest triangle. */
export function innerPoint(loops) {
  const pts = loops.flat(), t = triangulate(loops);
  let best = -1, c = null;
  for (let i = 0; i < t.length; i += 3) {
    const a = pts[t[i]], b = pts[t[i + 1]], d = pts[t[i + 2]];
    const s = Math.abs((b[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (b[1] - a[1]));
    if (s > best) { best = s; c = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3]; }
  }
  return c || pts[0];
}

/** Edges whose removal disconnects the graph. They never separate one region from another. */
function findBridges(adj) {
  const n = adj.length, seen = new Int32Array(n).fill(-1), low = new Int32Array(n), out = [];
  let clock = 0;
  for (let s = 0; s < n; s++) {
    if (seen[s] >= 0 || !adj[s].length) continue;
    const stack = [[s, -1, 0]];
    seen[s] = low[s] = clock++;
    while (stack.length) {
      const top = stack[stack.length - 1], v = top[0], parent = top[1];
      if (top[2] < adj[v].length) {
        const w = adj[v][top[2]++];
        if (w === parent) continue;
        if (seen[w] >= 0) low[v] = Math.min(low[v], seen[w]);
        else { seen[w] = low[w] = clock++; stack.push([w, v, 0]); }
      } else {
        stack.pop();
        if (parent >= 0) {
          low[parent] = Math.min(low[parent], low[v]);
          if (low[v] > seen[parent]) out.push([parent, v]);
        }
      }
    }
  }
  return out;
}

/** Split a closed walk that revisits vertices into simple loops. */
function simpleLoops(walk) {
  const out = [], stack = [], at = new Map();
  for (const v of walk) {
    if (at.has(v)) {
      const k = at.get(v), loop = stack.splice(k);
      for (const w of loop) at.delete(w);
      if (loop.length > 2) out.push(loop);
    }
    at.set(v, stack.length);
    stack.push(v);
  }
  if (stack.length > 2) out.push(stack);
  return out;
}

/**
 * Find every bounded region enclosed by a set of edges that only meet at shared vertices.
 * @param pairs  [[idA, idB], ...]
 * @param pos    id -> [x, y]
 * @returns [{ outer: [ids], holes: [[ids]...], area, sample: [x, y] }]
 *          outer loops run counter-clockwise, holes clockwise.
 */
export function planarRegions(pairs, pos, minArea = 1e-9) {
  const index = new Map(), ids = [], P = [], adj = [];
  const at = (id) => {
    let i = index.get(id);
    if (i === undefined) {
      i = ids.length;
      index.set(id, i);
      ids.push(id);
      P.push(pos(id));
      adj.push([]);
    }
    return i;
  };
  for (const [a, b] of pairs) {
    const i = at(a), j = at(b);
    adj[i].push(j);
    adj[j].push(i);
  }
  const n = ids.length;
  const cut = (i, j) => {
    adj[i].splice(adj[i].indexOf(j), 1);
    adj[j].splice(adj[j].indexOf(i), 1);
  };

  // Loose ends and bridges can't bound a region, so take them out first.
  const ends = [];
  for (let i = 0; i < n; i++) if (adj[i].length === 1) ends.push(i);
  while (ends.length) {
    const i = ends.pop();
    if (adj[i].length !== 1) continue;
    const j = adj[i][0];
    cut(i, j);
    if (adj[j].length === 1) ends.push(j);
  }
  for (const [i, j] of findBridges(adj)) cut(i, j);

  // Connected pieces, and neighbours sorted by direction.
  const piece = new Int32Array(n).fill(-1);
  let pieces = 0;
  for (let s = 0; s < n; s++) {
    if (piece[s] >= 0 || !adj[s].length) continue;
    const stack = [s];
    piece[s] = pieces;
    while (stack.length) for (const w of adj[stack.pop()]) if (piece[w] < 0) { piece[w] = pieces; stack.push(w); }
    pieces++;
  }
  for (let i = 0; i < n; i++) {
    if (adj[i].length < 2) continue;
    const p = P[i];
    adj[i] = adj[i]
      .map((j) => [Math.atan2(P[j][1] - p[1], P[j][0] - p[0]), j])
      .sort((a, b) => a[0] - b[0])
      .map((q) => q[1]);
  }

  // Walk around every region, always taking the sharpest left turn.
  const used = new Set(), regions = [], shells = [];
  for (let s = 0; s < n; s++) {
    for (const first of adj[s]) {
      if (used.has(s * n + first)) continue;
      const walk = [];
      let i = s, j = first;
      do {
        used.add(i * n + j);
        walk.push(i);
        const nb = adj[j], k = nb.indexOf(i);
        const next = nb[(k - 1 + nb.length) % nb.length];
        i = j;
        j = next;
      } while (!(i === s && j === first));
      const a = area2(walk.map((v) => P[v]));
      const loops = simpleLoops(walk).map((l) => ({ l, a: area2(l.map((v) => P[v])) }));
      if (a > 0) {
        for (const o of loops) {
          if (o.a <= minArea) continue;
          regions.push({ outer: o.l, holes: loops.filter((h) => h !== o && h.a < 0).map((h) => h.l), a: o.a, piece: piece[s] });
        }
      } else if (a < 0) {
        shells.push({ loops: loops.filter((h) => h.a < 0).map((h) => h.l), a: -a, piece: piece[s] });
      }
    }
  }

  // The outline of a separate piece is a hole in the smallest region around it.
  for (const sh of shells) {
    if (!sh.loops.length) continue;
    const p = P[sh.loops[0][0]];
    let best = null;
    for (const r of regions) {
      if (r.piece === sh.piece || (best && r.a >= best.a)) continue;
      r.poly ||= r.outer.map((v) => P[v]);
      if (inLoops(p, [r.poly])) best = r;
    }
    if (best) best.holes.push(...sh.loops);
  }

  const out = [];
  for (const r of regions) {
    const loops = [r.outer, ...r.holes].map((l) => l.map((v) => P[v]));
    let a = 0;
    for (const l of loops) a += area2(l);
    if (a <= minArea) continue;
    out.push({
      outer: r.outer.map((v) => ids[v]),
      holes: r.holes.map((l) => l.map((v) => ids[v])),
      area: a,
      sample: innerPoint(loops),
      loops2: loops,
    });
  }
  return out;
}

/** Name for a set of loops that is the same whatever vertex or direction it starts from. */
export function loopsKey(loops) {
  const one = (l) => {
    let k = 0;
    for (let i = 1; i < l.length; i++) if (l[i] < l[k]) k = i;
    const n = l.length, f = [], b = [];
    for (let i = 0; i < n; i++) { f.push(l[(k + i) % n]); b.push(l[(k - i + n) % n]); }
    return f[1] <= b[1] ? f.join() : b.join();
  };
  return one(loops[0]) + '|' + loops.slice(1).map(one).sort().join('|');
}

/**
 * Offset a closed 2D loop. Positive distances move towards the left of the direction of
 * travel (inwards for a counter-clockwise loop). Edges that shrink to nothing are dropped.
 * Returns { pts, src } where src[i] is the source edge index for edge i, or null.
 */
export function offsetLoop(pts, d) {
  const n = pts.length;
  let lines = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-12) continue;
    const t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    lines.push({ t, o: [a[0] - t[1] * d, a[1] + t[0] * d], i, l });
  }
  for (let guard = 0; guard < n; guard++) {
    const m = lines.length;
    if (m < 3) return null;
    const q = lines.map((L, i) => {
      const K = lines[(i - 1 + m) % m];
      const c = K.t[0] * L.t[1] - K.t[1] * L.t[0];
      if (Math.abs(c) < 1e-9) return L.o;
      const w = [L.o[0] - K.o[0], L.o[1] - K.o[1]];
      const s = (w[0] * L.t[1] - w[1] * L.t[0]) / c;
      return [K.o[0] + K.t[0] * s, K.o[1] + K.t[1] * s];
    });
    // Find the edge that turned around first as the outline moved.
    let worst = -1, when = Infinity;
    for (let i = 0; i < m; i++) {
      const a = q[i], b = q[(i + 1) % m], L = lines[i];
      const now = (b[0] - a[0]) * L.t[0] + (b[1] - a[1]) * L.t[1];
      if (now <= 1e-7) {
        const t = L.l / (L.l - now);
        if (t < when) { when = t; worst = i; }
      }
    }
    if (worst < 0) {
      const a0 = area2(pts), a1 = area2(q);
      if (a0 * a1 <= 0) return null;
      return { pts: q, src: lines.map((L) => L.i) };
    }
    lines.splice(worst, 1);
  }
  return null;
}

/** Offset an open 2D polyline sideways. */
export function offsetChain(pts, d) {
  const dirs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    dirs.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
  }
  return pts.map((p, i) => {
    const a = dirs[Math.max(0, i - 1)], b = dirs[Math.min(dirs.length - 1, i)];
    const m = [-(a[1] + b[1]), a[0] + b[0]], l = Math.hypot(m[0], m[1]) || 1;
    const k = d / Math.max(0.15, (-a[1] * m[0] + a[0] * m[1]) / l);
    return [p[0] + (m[0] / l) * k, p[1] + (m[1] / l) * k];
  });
}

/**
 * Triangulate a polygon with holes and improve it with edge flips.
 * `cost(tris)` style callbacks are avoided: `better(a, b, c, d)` returns true when the
 * shared edge a-b of triangles (a, b, c) and (b, a, d) should be flipped to c-d.
 * Returns an array of [a, b, c] index triples (counter-clockwise).
 */
export function flipTriangles(loops, better) {
  const pts = loops.flat(), t = triangulate(loops), tris = [];
  const orient = (a, b, c) =>
    (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]], o = orient(a, b, c);
    if (Math.abs(o) < 1e-14) continue;
    tris.push(o > 0 ? [a, b, c] : [a, c, b]);
  }
  for (let pass = 0; pass < 24; pass++) {
    let changed = false;
    const owner = new Map(), N = pts.length;
    tris.forEach((T, k) => { for (let i = 0; i < 3; i++) owner.set(T[i] * N + T[(i + 1) % 3], k); });
    const dirty = new Set();
    for (let k = 0; k < tris.length; k++) {
      for (let i = 0; i < 3; i++) {
        if (dirty.has(k)) break;
        const a = tris[k][i], b = tris[k][(i + 1) % 3], c = tris[k][(i + 2) % 3];
        const m = owner.get(b * N + a);
        if (m === undefined || dirty.has(m)) continue;
        const T = tris[m], d = T[(T.indexOf(a) + 1) % 3];
        // The four points must form a convex quad a-d-b-c for the flip to be legal.
        if (orient(c, a, d) <= 1e-14 || orient(d, b, c) <= 1e-14) continue;
        if (!better(a, b, c, d, pts)) continue;
        tris[k] = [c, a, d];
        tris[m] = [d, b, c];
        dirty.add(k).add(m);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return tris;
}

/** Delaunay test for flipTriangles: true when c-d is the better diagonal. */
export function delaunay(a, b, c, d, pts) {
  const angle = (p, q, r) => {
    const u = [pts[q][0] - pts[p][0], pts[q][1] - pts[p][1]], v = [pts[r][0] - pts[p][0], pts[r][1] - pts[p][1]];
    return Math.atan2(Math.abs(u[0] * v[1] - u[1] * v[0]), u[0] * v[0] + u[1] * v[1]);
  };
  return angle(c, a, b) + angle(d, a, b) > Math.PI + 1e-9;
}
