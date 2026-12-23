// Turns a definition's mesh into flat arrays for drawing, picking and snapping.
import { basis, dot, sub, norm, add, mul, len, Box } from './vec.js';
import { triangulate } from './planar.js';
import { mapAt } from './mesh.js';

/** Edge kinds as the line shader knows them. */
export const KIND = { crisp: 0, soft: 1, open: 2, loose: 3 };

export function cacheOf(def) {
  if (def.cache && def.cache.rev === def.rev) return def.cache;
  def.cache = build(def);
  if (!def.dirty && def.saved) def.saved.cache = def.cache;
  return def.cache;
}

/** Normals at corners where faces blend smoothly: vertex id -> Map(face id -> normal). */
function smoothCorners(m) {
  const at = new Set(), out = new Map();
  for (const e of m.E.values()) if (e.soft && e.f.size === 2) at.add(e.a).add(e.b);
  for (const v of at) {
    const up = new Map(), root = (f) => { while (up.get(f) !== f) f = up.get(f); return f; };
    for (const k of m.V.get(v).e) for (const f of m.E.get(k).f) if (!up.has(f)) up.set(f, f);
    for (const k of m.V.get(v).e) {
      const e = m.E.get(k);
      if (!e.soft || e.f.size !== 2) continue;
      const [a, b] = [...e.f].map(root);
      if (a !== b) up.set(a, b);
    }
    const sum = new Map();
    for (const f of up.keys()) {
      const F = m.F.get(f);
      let turn = 0;
      for (const l of F.loops) {
        const i = l.indexOf(v);
        if (i < 0) continue;
        const p = m.pos(v), a = norm(sub(m.pos(l[(i - 1 + l.length) % l.length]), p)), b = norm(sub(m.pos(l[(i + 1) % l.length]), p));
        turn += Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
      }
      const r = root(f);
      sum.set(r, add(sum.get(r) || [0, 0, 0], mul(F.n, turn || 0.01)));
    }
    const mine = new Map();
    for (const f of up.keys()) {
      const n = sum.get(root(f));
      mine.set(f, len(n) > 1e-9 ? norm(n) : m.F.get(f).n);
    }
    out.set(v, mine);
  }
  return out;
}

/**
 * Unroll surfaces that are smoothed together so a texture runs around them without a
 * break at every facet. Returns face id -> [cos, sin, dx, dy] applied to its flat coordinates.
 */
function unroll(m) {
  const turn = new Map(), flat = (f, v) => { const [u, w] = basis(f.n), p = m.pos(v); return [dot(p, u), dot(p, w)]; };
  const put = (k, q) => (k ? [k[0] * q[0] - k[1] * q[1] + k[2], k[1] * q[0] + k[0] * q[1] + k[3]] : q);
  const soft = [...m.E.values()].filter((e) => e.soft && e.f.size === 2);
  for (const start of soft) {
    const seed = [...start.f][0];
    if (turn.has(seed)) continue;
    turn.set(seed, null);
    const queue = [seed];
    for (let i = 0; i < queue.length; i++) {
      const f = m.F.get(queue[i]);
      for (const k of m.faceEdges(f.id)) {
        const e = m.E.get(k);
        if (!e.soft || e.f.size !== 2) continue;
        const g = m.F.get([...e.f].find((x) => x !== f.id));
        if (!g || turn.has(g.id)) continue;
        const a = put(turn.get(f.id), flat(f, e.a)), b = put(turn.get(f.id), flat(f, e.b)), p = flat(g, e.a), q = flat(g, e.b);
        const t = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(q[1] - p[1], q[0] - p[0]), c = Math.cos(t), s = Math.sin(t);
        turn.set(g.id, [c, s, a[0] - (c * p[0] - s * p[1]), a[1] - (s * p[0] + c * p[1])]);
        queue.push(g.id);
      }
    }
  }
  return { turn, put };
}

// A face's triangles are kept for as long as its loop arrays are: the mesh makes new
// arrays whenever a face's outline or corners change.
const kept = new WeakMap();
function triangles(m, f) {
  let T = kept.get(f.loops);
  if (T) return T;
  const [u, w] = basis(f.n), ids = f.loops.flat();
  const flat = f.loops.map((l) => l.map((v) => { const p = m.pos(v); return [dot(p, u), dot(p, w)]; }));
  const q = flat.flat(), t = triangulate(flat), n = t.length;
  T = { id: new Int32Array(n), pos: new Float32Array(n * 3), uv: new Float32Array(n * 2) };
  for (let i = 0; i < n; i += 3) {
    const a = t[i];
    let b = t[i + 1], c = t[i + 2];
    if ((q[b][0] - q[a][0]) * (q[c][1] - q[a][1]) - (q[b][1] - q[a][1]) * (q[c][0] - q[a][0]) < 0) [b, c] = [c, b];
    [a, b, c].forEach((j, k) => {
      const p = m.pos(ids[j]), o = i + k;
      T.id[o] = ids[j];
      T.pos[o * 3] = p[0]; T.pos[o * 3 + 1] = p[1]; T.pos[o * 3 + 2] = p[2];
      T.uv[o * 2] = q[j][0]; T.uv[o * 2 + 1] = q[j][1];
    });
  }
  kept.set(f.loops, T);
  return T;
}

function build(def) {
  const m = def.mesh, box = new Box(), at = new Map();
  const vid = [...m.V.keys()], vp = new Float64Array(vid.length * 3);
  vid.forEach((id, i) => {
    const p = m.pos(id);
    at.set(id, i);
    vp[i * 3] = p[0]; vp[i * 3 + 1] = p[1]; vp[i * 3 + 2] = p[2];
    box.add(p);
  });

  // Faces, grouped by their pair of materials.
  const smooth = smoothCorners(m), { turn, put } = unroll(m), byMat = new Map();
  let corners = 0, pictured = false;
  for (const f of m.F.values()) {
    if (f.hide) continue;
    const k = f.mat + '|' + f.back + '|' + (f.uv ? 1 : 0) + (f.uvb ? 1 : 0);
    if (f.uv || f.uvb) pictured = true;
    if (!byMat.has(k)) byMat.set(k, []);
    byMat.get(k).push(f);
    corners += triangles(m, f).id.length;
  }
  const pos = new Float32Array(corners * 3), nor = new Float32Array(corners * 3), uv = new Float32Array(corners * 2), triFace = new Int32Array(corners / 3), groups = [];
  // Back sides only need their own texture coordinates when something has a placed picture.
  const uvb = pictured ? new Float32Array(corners * 2) : null, cid = new Int32Array(corners);
  let at3 = 0;
  for (const faces of byMat.values()) {
    const start = at3;
    for (const f of faces) {
      const T = triangles(m, f), n = T.id.length, k = turn.get(f.id);
      pos.set(T.pos, at3 * 3);
      if (k) for (let i = 0; i < n; i++) { const q = put(k, [T.uv[i * 2], T.uv[i * 2 + 1]]); uv[(at3 + i) * 2] = q[0]; uv[(at3 + i) * 2 + 1] = q[1]; }
      else uv.set(T.uv, at3 * 2);
      cid.set(T.id, at3);
      if (uvb) {
        uvb.set(uv.subarray(at3 * 2, (at3 + n) * 2), at3 * 2);
        for (const [map, arr] of [[f.uv, uv], [f.uvb, uvb]]) if (map) for (let i = 0; i < n; i++) { const q = mapAt(map, m.pos(T.id[i])); arr[(at3 + i) * 2] = q[0]; arr[(at3 + i) * 2 + 1] = q[1]; }
      }
      for (let i = 0; i < n; i++) {
        const q = (smooth.size && smooth.get(T.id[i])?.get(f.id)) || f.n, j = (at3 + i) * 3;
        nor[j] = q[0]; nor[j + 1] = q[1]; nor[j + 2] = q[2];
      }
      triFace.fill(f.id, at3 / 3, (at3 + n) / 3);
      at3 += n;
    }
    groups.push({ mat: faces[0].mat, back: faces[0].back, placed: (faces[0].uv ? 1 : 0) | (faces[0].uvb ? 2 : 0), start, count: at3 - start });
  }

  // Edges.
  const shown = [...m.E.values()].filter((e) => !e.hide), N = shown.length;
  const eid = new Array(N), ea = new Int32Array(N * 2), ek = new Uint8Array(N), K = new Float32Array(N);
  const A = new Float32Array(N * 3), B = new Float32Array(N * 3), N1 = new Float32Array(N * 3), N2 = new Float32Array(N * 3);
  const three = (arr, i, v) => { arr[i * 3] = v[0]; arr[i * 3 + 1] = v[1]; arr[i * 3 + 2] = v[2]; };
  shown.forEach((e, i) => {
    let f = null, g = null, n = 0;
    for (const id of e.f) { const F = m.F.get(id); if (F.hide) continue; if (!n) f = F; else if (n === 1) g = F; n++; }
    const kind = !n ? KIND.loose : n === 1 ? KIND.open : e.soft ? KIND.soft : KIND.crisp;
    eid[i] = e.id;
    ea[i * 2] = at.get(e.a);
    ea[i * 2 + 1] = at.get(e.b);
    ek[i] = K[i] = kind;
    three(A, i, e.va.p);
    three(B, i, e.vb.p);
    if (f) three(N1, i, f.n);
    if (g) three(N2, i, g.n);
  });

  // Centres of circles and arcs are snap points too.
  const centers = [], seen = new Map();
  for (const e of m.E.values()) if (e.curve) seen.set(e.curve, (seen.get(e.curve) || 0) + 1);
  for (const [c, n] of seen) { const k = m.C.get(c); if (k && k.center && n > 2) centers.push({ p: k.center, curve: c }); }

  return {
    rev: def.rev, box, vid, vp, at,
    pos, nor, uv, uvb, cid, triFace, groups, eid, ea, ek, centers,
    lines: { A, B, N1, N2, K, n: N },
  };
}
