// Operations that build on the sticky mesh: push/pull, offset, follow path, intersect.
import { TOL, M, add, sub, mul, mad, dot, cross, len, dist, norm, neg, basis, Box } from './vec.js';
import { Mesh, Poly, samePlane, loopNormal, mapMoved, sameMap } from './mesh.js';
import { offsetLoop, offsetChain, triangulate } from './planar.js';

const ringEdges = (l) => l.map((v, i) => [v, l[(i + 1) % l.length]]);

/**
 * Combine polygons with the faces already in the mesh, treating both as the skin of a
 * solid: where a new polygon lands on an existing face the two cancel out, everywhere
 * else the polygon becomes a face. This one rule extends walls, shortens them, cuts
 * recesses and punches holes.
 *
 * polys: [{ loops: [[points]], normal, mat, back }]
 * Edges must already be in the mesh.
 */
function cancelInto(mesh, polys) {
  const jobs = [];
  for (const q of polys) {
    const n = q.normal, d = dot(n, q.loops[0][0]);
    let job = jobs.find((j) => samePlane(j.n, j.d, n, d));
    if (!job) jobs.push((job = { n, d, polys: [] }));
    job.polys.push({ ...q, poly: new Poly(q.loops, n) });
  }
  const made = [], zone = new Box();
  for (const q of polys) for (const l of q.loops) for (const p of l) zone.add(p);
  for (const j of jobs) {
    for (const m of mesh.rebuildPlane(j, (r, old) => {
      const over = j.polys.filter((q) => q.poly.has(r.point));
      if (over.length % 2 === 0) return old && Mesh.keep(old);
      const hit = over[0];
      if (!old) return { mat: hit.mat, back: hit.back, uv: hit.uv, uvb: hit.uvb, normal: hit.normal };
      if (hit.lastFace) {
        // Squashing a box flat should leave its floor, not make it vanish.
        const attached = ringEdges(r.outer).some(([a, b]) => {
          const e = mesh.E.get(mesh.edgeBetween(a, b));
          return e && e.f.size > 0;
        });
        if (!attached) return Mesh.keep(old);
      }
      return null;
    }, { zone })) made.push(m);
  }
  return made;
}

const RAYS = [[0.5257, 0.3114, 0.7917], [-0.4012, 0.8313, 0.3846], [0.2371, -0.6129, 0.7537]].map(norm);

/** Is p inside the closed shape made of these faces ({ n, d, poly })? */
export function insideShape(skin, p) {
  let votes = 0;
  for (const dir of RAYS) {
    let hits = 0;
    for (const f of skin) {
      const den = dot(f.n, dir);
      if (Math.abs(den) < 1e-12) continue;
      const s = (f.d - dot(f.n, p)) / den;
      if (s <= 1e-9) continue;
      const x = p[0] + dir[0] * s, y = p[1] + dir[1] * s, z = p[2] + dir[2] * s, { min: a, max: b } = f.box;
      if (x < a[0] - 1e-9 || x > b[0] + 1e-9 || y < a[1] - 1e-9 || y > b[1] + 1e-9 || z < a[2] - 1e-9 || z > b[2] + 1e-9) continue;
      if (f.poly.has([x, y, z])) hits++;
    }
    votes += hits % 2;
  }
  return votes >= 2;
}

/** A face as plain data that stays valid while the mesh changes. */
class Sheet {
  constructor(pts, n, extra) {
    this.pts = pts;
    this.n = n;
    this.d = dot(n, pts[0][0]);
    this.box = new Box();
    for (const p of pts[0]) this.box.add(p);
    Object.assign(this, extra);
  }
  get poly() { return (this._poly ||= new Poly(this.pts, this.n)); }
}

export const skinOf = (mesh, faces) =>
  [...faces].map((id) => {
    const f = mesh.F.get(id);
    return new Sheet(f.loops.map((l) => mesh.points(l)), f.n, { id, mat: f.mat, back: f.back, hide: f.hide, uv: f.uv, uvb: f.uvb, d: f.d });
  });

const EPS = 2 * TOL;

/**
 * Insert the lines where two sets of faces cross, then decide every flat region again:
 * it is part of the skin when exactly one of its two sides is solid.
 * `solid(p)` says whether a point is inside the finished shape.
 */
function reskin(mesh, skinA, skinB, solid, zone, track) {
  for (const a of skinA) {
    if (!a.box.overlaps(zone)) continue;
    for (const b of skinB) {
      if (!a.box.overlaps(b.box)) continue;
      for (const s of cutLine(a, b)) for (const k of mesh.insertSegment(s[0], s[1])) track.add(k);
    }
  }
  const planes = [];
  for (const f of [...skinB, ...skinA]) {
    if (!f.box.overlaps(zone)) continue;
    if (!planes.some((q) => samePlane(q.n, q.d, f.n, f.d))) planes.push({ n: f.n, d: f.d });
  }
  const made = [], ours = new Set(skinA.map((f) => f.id));
  for (const pl of planes) {
    const here = [...skinB, ...skinA].filter((f) => samePlane(f.n, f.d, pl.n, pl.d));
    for (const m of mesh.rebuildPlane(pl, (r, old) => {
      const p = r.point;
      if (old && !ours.has(old.id)) return Mesh.keep(old);
      if ([0, 1, 2].some((i) => p[i] < zone.min[i] - TOL || p[i] > zone.max[i] + TOL)) return old && Mesh.keep(old);
      const front = solid(mad(p, r.n, EPS)), behind = solid(mad(p, r.n, -EPS));
      if (front === behind) return null;
      const normal = front ? neg(r.n) : r.n;
      const look = old || here.find((f) => f.poly.has(p)) || {};
      return { mat: look.mat, back: look.back, hide: look.hide, uv: look.uv, uvb: look.uvb, normal };
    }, { zone })) made.push(m);
  }
  return made;
}

/** Faces joined to `fid` through shared edges, and whether they close up without gaps. */
function piece(mesh, fid, seen = new Set()) {
  const faces = [fid];
  let closed = true;
  seen.add(fid);
  for (let i = 0; i < faces.length; i++)
    for (const k of mesh.faceEdges(faces[i])) {
      const fs = mesh.E.get(k).f;
      if (fs.size % 2) closed = false;
      for (const g of fs) if (!seen.has(g)) { seen.add(g); faces.push(g); }
    }
  return { faces, closed };
}

/**
 * The closed shape that `fid` belongs to, plus any other closed shapes inside `zone`.
 * Null when the face's own shape has gaps.
 */
function closedBody(mesh, fid, zone) {
  const seen = new Set(), own = piece(mesh, fid, seen);
  if (!own.closed) return null;
  const faces = [...own.faces];
  for (const f of mesh.F.values()) {
    if (seen.has(f.id)) continue;
    const box = new Box();
    for (const v of f.loops[0]) box.add(mesh.pos(v));
    if (!box.overlaps(zone)) continue;
    const other = piece(mesh, f.id, seen);
    if (other.closed) faces.push(...other.faces);
  }
  const skin = skinOf(mesh, faces);
  skin.own = new Set(own.faces);
  return skin;
}

/** Erase edges left between two matching coplanar faces, or used by nothing. */
function dissolve(mesh, edges) {
  const gone = [];
  for (const id of edges) {
    const e = mesh.E.get(id);
    if (!e) continue;
    if (!e.f.size) { gone.push(id); continue; }
    if (e.f.size !== 2) continue;
    const [f, g] = [...e.f].map((k) => mesh.F.get(k));
    if (dot(f.n, g.n) > 0.99999 && f.mat === g.mat && f.back === g.back && sameMap(f.uv, g.uv) && sameMap(f.uvb, g.uvb) && mesh.coplanar(f.id, g.id)) gone.push(id);
  }
  mesh.erase(gone);
}

/**
 * A "sheet" is a face with open edges: pulling it should leave it behind as the floor of
 * the new shape. A face that is part of a body moves instead.
 */
function leavesFloor(mesh, fid, towardViewer) {
  const f = mesh.F.get(fid);
  const tally = (id) => {
    let open = 0, body = 0;
    for (const k of mesh.faceEdges(id)) {
      const e = mesh.E.get(k);
      if (e.f.size === 1) open += mesh.edgeLen(k);
      else if (e.f.size === 2) {
        const g = [...e.f].find((x) => x !== id);
        if (!mesh.coplanar(id, g)) body += mesh.edgeLen(k);
      }
    }
    return { open, body };
  };
  const own = tally(f.id);
  if (own.body > 0) return false;
  if (own.open > 0) return true;
  // Surrounded by coplanar faces: look at the whole flat patch.
  const seen = new Set([fid]), stack = [fid];
  let open = 0, body = 0;
  while (stack.length) {
    const id = stack.pop(), t = tally(id);
    open += t.open;
    body += t.body;
    for (const k of mesh.faceEdges(id))
      for (const g of mesh.E.get(k).f) if (!seen.has(g) && mesh.coplanar(id, g)) { seen.add(g); stack.push(g); }
  }
  return open > body && towardViewer;
}

/**
 * Push or pull a face along its normal.
 * opts.viewer: a point the user is looking from (decides whether a sheet keeps its floor)
 * opts.copy:   leave the starting face and its edges in place (Ctrl in SketchUp)
 * Returns the id of the face at the new position, or null.
 */
export function pushPull(mesh, fid, amount, opts = {}) {
  const f = mesh.F.get(fid);
  if (!f || Math.abs(amount) < TOL) return null;
  const grow = amount > 0, n = f.n, dir = grow ? n : neg(n), off = mul(dir, Math.abs(amount));
  const side = opts.viewer ? dot(n, opts.viewer) - f.d >= 0 : true;
  const floor = !opts.copy && leavesFloor(mesh, fid, grow === side);
  const loops = f.loops.map((l) => mesh.points(l));
  const top = loops.map((l) => l.map((p) => add(p, off)));
  const look = { mat: f.mat, back: f.back };
  const centre = add(mesh.faceCenter(fid), off), back = M.move(neg(off));
  const lid = { ...look, uv: mapMoved(f.uv, back), uvb: mapMoved(f.uvb, back) }; // its picture comes along
  const zone = new Box();
  for (const l of [...loops, ...top]) for (const p of l) zone.add(p);
  const body = floor || opts.copy ? null : closedBody(mesh, fid, zone);
  if (body && !grow) {
    // Squashing a whole shape flat leaves its far side rather than nothing at all.
    const far = pushLimit(mesh, fid, -1), across = new Poly(loops, n);
    const inPrism = (p) => {
      const h = f.d - dot(n, p);
      return h > -EPS && h < -amount + EPS && (across.has(p) || across.near(p));
    };
    if (far && -amount > far.dist - EPS && body.every((b) => !body.own.has(b.id) || b.pts[0].every(inPrism))) {
      const stay = new Set(mesh.faceEdges(far.id));
      const all = mesh.connected([], [fid]);
      mesh.erase([...all.edges].filter((k) => !stay.has(k) && mesh.E.get(k).f.size), [...all.faces].filter((k) => k !== far.id));
      return mesh.F.has(far.id) ? far.id : null;
    }
  }

  // Remember what each boundary edge is attached to before anything changes.
  const walls = [];
  f.loops.forEach((l, li) => {
    ringEdges(l).forEach(([a, b], i) => {
      const e = mesh.E.get(mesh.edgeBetween(a, b));
      const j = (i + 1) % l.length, p = loops[li][i], q = loops[li][j], p2 = top[li][i], q2 = top[li][j];
      // A wall that runs back from this edge gets longer and passes on its looks.
      let next = null;
      if (grow)
        for (const g of e.f) {
          if (g === fid) continue;
          const G = mesh.F.get(g), tilt = Math.abs(dot(G.n, n));
          if (tilt < 1e-4 && tilt * amount < TOL && mesh.facePoly(g).has(mad(mul(add(p, q), 0.5), dir, -10 * TOL))) next = G;
        }
      const out = norm(cross(sub(q, p), n));
      walls.push({
        loops: [[p, q, q2, p2]],
        normal: next ? next.n : grow || floor ? out : neg(out),
        mat: next ? next.mat : look.mat,
        back: next ? next.back : look.back,
      });
    });
  });

  const base = new Set(), risers = new Set(), rim = new Set(), touched = new Set(f.loops.flat());
  for (const k of mesh.faceEdges(fid)) base.add(k);
  mesh.followE.push(base, risers, rim);

  const curves = new Map();
  const curveFor = (c) => {
    if (!c) return 0;
    if (!curves.has(c)) {
      const was = mesh.C.get(c);
      curves.set(c, was ? mesh.newCurve({ ...was, center: was.center && add(was.center, off) }) : 0);
    }
    return curves.get(c);
  };
  const plan = [];
  f.loops.forEach((l, li) => {
    const own = ringEdges(l).map(([a, b]) => { const e = mesh.E.get(mesh.edgeBetween(a, b)); return { curve: e.curve, soft: e.soft }; });
    l.forEach((_, i) => {
      const j = (i + 1) % l.length, before = own[(i - 1 + l.length) % l.length], after = own[i];
      plan.push({ p: top[li][i], q: top[li][j], curve: curveFor(after.curve) });
      plan.push({ p: loops[li][i], q: top[li][i], soft: !!after.curve && after.curve === before.curve, riser: true });
    });
  });
  mesh.focusOn(zone);
  for (const s of plan.filter((s) => !s.riser)) for (const k of mesh.insertSegment(s.p, s.q, s)) {
    rim.add(k);
    const e = mesh.E.get(k);
    touched.add(e.a).add(e.b);
  }
  for (const s of plan.filter((s) => s.riser)) for (const k of mesh.insertSegment(s.p, s.q, s)) {
    risers.add(k);
    const e = mesh.E.get(k);
    touched.add(e.a).add(e.b);
  }

  // The starting face: turned over as a floor, left alone, or removed.
  if (!opts.copy && !body) {
    const start = new Poly(loops, n);
    mesh.rebuildPlane({ n, d: f.d }, (r, old) => {
      if (!start.has(r.point)) return old && Mesh.keep(old);
      return floor ? { ...look, normal: neg(dir) } : null;
    }, { zone });
  }
  let made;
  if (body) {
    const skin = [...walls.map((w) => new Sheet(w.loops, w.normal, { mat: w.mat, back: w.back })), new Sheet(top, n, lid)];
    const across = new Poly(loops, n), h = Math.abs(amount), lo = dot(dir, loops[0][0]);
    const inPrism = (p) => { const t = dot(dir, p) - lo; return t > 0 && t < h && across.has(p); };
    const old = new Set();
    for (const b of body) if (mesh.F.has(b.id) && b.box.overlaps(zone)) for (const k of mesh.faceEdges(b.id)) old.add(k);
    mesh.followE.push(old);
    made = reskin(mesh, body, skin, grow ? (p) => inPrism(p) || insideShape(body, p) : (p) => !inPrism(p) && insideShape(body, p), zone, risers);
    mesh.erase([...old].filter((k) => mesh.E.has(k) && !mesh.E.get(k).f.size));
    mesh.followE.splice(mesh.followE.indexOf(old), 1);
  } else {
    cancelInto(mesh, walls);
    made = cancelInto(mesh, [{ loops: top, normal: floor ? dir : n, ...lid, lastFace: true }]);
  }

  mesh.focus = null;
  if (!opts.copy) dissolve(mesh, base);
  dissolve(mesh, risers);
  mesh.erase([...rim].filter((k) => mesh.E.has(k) && !mesh.E.get(k).f.size));
  mesh.followE.splice(mesh.followE.indexOf(base), 3);
  for (const v of touched) mesh.healVertex(v);
  mesh._pruneCurves();

  for (const { id } of made) {
    const g = mesh.F.get(id);
    if (g && Math.abs(dot(g.n, centre) - g.d) < EPS && mesh.facePoly(id).has(centre)) return id;
  }
  return null;
}

/**
 * How far a face can be pushed before it reaches a parallel face that completely covers
 * its path. Returns { dist, id } or null.
 */
export function pushLimit(mesh, fid, sign) {
  const f = mesh.F.get(fid), dir = mul(f.n, sign), [u, v] = basis(f.n);
  const pts = f.loops.flat().map((id) => mesh.pos(id));
  const t = triangulate(f.loops.map((l) => mesh.points(l).map((p) => [dot(p, u), dot(p, v)])));
  const probes = [];
  for (let i = 0; i < t.length; i += 3) probes.push(mul(add(add(pts[t[i]], pts[t[i + 1]]), pts[t[i + 2]]), 1 / 3));
  if (probes.length > 24) probes.splice(24);
  const polys = new Map(), polyOf = (g) => { if (!polys.has(g)) polys.set(g, mesh.facePoly(g)); return polys.get(g); };
  let found = null, id = 0;
  for (const o of probes) {
    let best = Infinity, face = null;
    for (const g of mesh.F.values()) {
      if (g.id === fid) continue;
      const den = dot(g.n, dir);
      if (Math.abs(den) < 1e-9) continue;
      const s = (g.d - dot(g.n, o)) / den;
      if (s < 10 * TOL || s >= best) continue;
      if (polyOf(g.id).has(mad(o, dir, s))) { best = s; face = g; }
    }
    if (!face || Math.abs(dot(face.n, f.n)) < 0.99999) return null;
    if (found !== null && Math.abs(found - best) > 2 * TOL) return null;
    found = best;
    id = face.id;
  }
  return found === null ? null : { dist: found, id };
}

/**
 * Outline of a face moved in (positive) or out (negative) by a distance.
 * Returns segments ready for mesh.draw, or null when nothing is left.
 */
export function offsetFace(mesh, fid, amount) {
  const f = mesh.F.get(fid), [u, v] = basis(f.n), o = mul(f.n, f.d);
  const l = f.loops[0], pts = mesh.points(l);
  const r = offsetLoop(pts.map((p) => [dot(p, u), dot(p, v)]), amount);
  if (!r) return null;
  const out = r.pts.map((p) => add(add(mul(u, p[0]), mul(v, p[1])), o));
  return out.map((p, i) => {
    const s = r.src[i], e = mesh.E.get(mesh.edgeBetween(l[s], l[(s + 1) % l.length]));
    return { p, q: out[(i + 1) % out.length], from: e.curve };
  });
}

/** Sideways copy of a chain of connected coplanar edges. `side` is a point on the wanted side. */
export function offsetEdges(mesh, edgeIds, amount, n) {
  const chain = chainOf(mesh, edgeIds);
  if (!chain) return null;
  const [u, v] = basis(n), pts = chain.verts.map((id) => mesh.pos(id)), o = mul(n, dot(n, pts[0]));
  const flat = pts.map((p) => [dot(p, u), dot(p, v)]);
  let res;
  if (chain.closed) {
    const r = offsetLoop(flat, amount);
    if (!r) return null;
    res = r.pts;
  } else res = offsetChain(flat, amount);
  const out = res.map((p) => add(add(mul(u, p[0]), mul(v, p[1])), o)), segs = [];
  const m = chain.closed ? out.length : out.length - 1;
  for (let i = 0; i < m; i++) segs.push({ p: out[i], q: out[(i + 1) % out.length], from: mesh.E.get(chain.edges[i] ?? chain.edges[0])?.curve || 0 });
  return segs;
}

/** Order connected edges end to end. Returns { verts, edges, closed } or null if they branch. */
export function chainOf(mesh, edgeIds) {
  const left = new Set([...edgeIds].filter((e) => mesh.E.has(e)));
  if (!left.size) return null;
  const deg = new Map();
  for (const id of left) { const e = mesh.E.get(id); for (const v of [e.a, e.b]) deg.set(v, (deg.get(v) || 0) + 1); }
  if ([...deg.values()].some((d) => d > 2)) return null;
  const ends = [...deg].filter(([, d]) => d === 1).map(([v]) => v);
  if (ends.length !== 0 && ends.length !== 2) return null;
  let v = ends.length ? ends[0] : mesh.E.get([...left][0]).a;
  const verts = [v], edges = [];
  while (left.size) {
    const k = [...mesh.V.get(v).e].find((e) => left.has(e));
    if (k === undefined) return null;
    left.delete(k);
    edges.push(k);
    v = mesh.other(k, v);
    verts.push(v);
  }
  const closed = !ends.length;
  if (closed) verts.pop();
  return { verts, edges, closed };
}

/**
 * Sweep a face along a chain of edges ("Follow Me").
 * Corners are mitred. A profile that is part of a body adds to or cuts from it.
 */
export function followPath(mesh, fid, edgeIds) {
  const chain = chainOf(mesh, edgeIds), f = mesh.F.get(fid);
  if (!chain || !f) return { error: 'Pick a path made of connected edges that does not branch.' };
  let P = chain.verts.map((v) => mesh.pos(v));
  const soft = chain.edges.map((k) => mesh.E.get(k).curve);
  const m = P.length, closed = chain.closed;
  const loops = f.loops.map((l) => mesh.points(l)), at = mesh.faceCenter(fid);
  const profileCurve = f.loops.map((l) => ringEdges(l).map(([a, b]) => mesh.E.get(mesh.edgeBetween(a, b)).curve));
  let dirs = [];
  for (let i = 0; i < (closed ? m : m - 1); i++) dirs.push(norm(sub(P[(i + 1) % m], P[i])));

  const project = (pts, t, n, k) => {
    const den = dot(t, n);
    if (Math.abs(den) < 1e-6) return null;
    return pts.map((p) => mad(p, t, (k - dot(n, p)) / den));
  };
  const mitre = (i) => {
    const a = dirs[(i - 1 + dirs.length) % dirs.length], b = dirs[i % dirs.length];
    let n = add(a, b);
    n = len(n) < 1e-6 ? a : norm(n);
    return { n, k: dot(n, P[i]) };
  };

  let rings = [], order = [], lead = dirs[0];
  if (closed) {
    // Start at a corner whose mitre plane holds the profile, or slide it to the next one.
    let start = -1, ring = null, best = Infinity;
    for (let i = 0; i < m; i++) {
      const c = mitre(i);
      if (Math.abs(dot(c.n, f.n)) > 0.99999 && Math.abs(c.k - dot(c.n, at)) < 10 * TOL && dist(P[i], at) < best) {
        best = dist(P[i], at);
        start = i;
        ring = loops;
        lead = c.n;
      }
    }
    if (start < 0) {
      let k = -1;
      best = Infinity;
      for (let i = 0; i < m; i++) {
        if (Math.abs(dot(dirs[i], f.n)) < 0.05) continue;
        const a = P[i], b = P[(i + 1) % m], d = sub(b, a), t = Math.min(1, Math.max(0, dot(sub(at, a), d) / dot(d, d)));
        const q = dist(mad(a, d, t), at) - Math.abs(dot(dirs[i], f.n)) * 1e-3;
        if (q < best) { best = q; k = i; }
      }
      if (k < 0) return { error: 'The profile lies flat along the path. Turn it to face along the path first.' };
      start = (k + 1) % m;
      lead = dirs[k];
      const c = mitre(start);
      ring = loops.map((l) => project(l, dirs[k], c.n, c.k));
      if (ring.some((l) => !l)) return { error: 'The path turns too sharply for this profile.' };
    }
    rings.push(ring);
    order.push(start);
    for (let s = 1; s <= m; s++) {
      const i = (start + s) % m, c = mitre(i), t = dirs[(i - 1 + m) % m];
      const next = s === m ? rings[0] : rings[s - 1].map((l) => project(l, t, c.n, c.k));
      if (next.some((l) => !l)) return { error: 'The path turns too sharply for this profile.' };
      rings.push(next);
      order.push(i);
    }
  } else {
    if (dist(P[m - 1], at) < dist(P[0], at)) {
      P = P.slice().reverse();
      soft.reverse();
      dirs = [];
      for (let i = 0; i < m - 1; i++) dirs.push(norm(sub(P[i + 1], P[i])));
    }
    if (Math.abs(dot(dirs[0], f.n)) < 0.05) return { error: 'The profile lies flat along the path. Turn it to face along the path first.' };
    lead = dirs[0];
    rings.push(loops);
    order.push(0);
    for (let i = 1; i < m; i++) {
      const t = dirs[i - 1], last = i === m - 1;
      const c = last ? { n: t, k: dot(t, P[i]) } : mitre(i);
      const next = rings[i - 1].map((l) => project(l, t, c.n, c.k));
      if (next.some((l) => !l)) return { error: 'The path turns too sharply for this profile.' };
      rings.push(next);
      order.push(i);
    }
  }

  const lone = mesh.faceEdges(fid).every((k) => mesh.E.get(k).f.size === 1);
  const pathTurn = (i) => { // is this corner of the path smooth?
    const a = dirs[(i - 1 + dirs.length) % dirs.length], b = dirs[i % dirs.length];
    const ca = soft[(i - 1 + soft.length) % soft.length], cb = soft[i % soft.length];
    return !!ca && ca === cb && dot(a, b) > Math.cos(Math.PI / 4);
  };
  const forward = dot(f.n, lead) > 0;
  const polys = [], segs = [], look = { mat: f.mat, back: f.back };
  const ringCurve = rings.map(() => profileCurve.map((l) => { const c = new Map(); return l.map((k) => { if (!k) return 0; if (!c.has(k)) c.set(k, mesh.newCurve({ kind: 'curve' })); return c.get(k); }); }));

  for (let s = 0; s < rings.length; s++) {
    const inner = closed ? s < rings.length - 1 : s > 0 && s < rings.length - 1;
    if (closed && s === rings.length - 1) break;
    const smooth = inner && pathTurn(order[s]);
    rings[s].forEach((l, li) => l.forEach((p, i) => {
      const q = l[(i + 1) % l.length];
      if (dist(p, q) > TOL) segs.push({ p, q, soft: smooth, curve: smooth ? 0 : ringCurve[s][li][i] });
    }));
  }
  for (let s = 0; s + 1 < rings.length; s++) {
    rings[s].forEach((l, li) => l.forEach((p, i) => {
      const j = (i + 1) % l.length, q = l[j], p2 = rings[s + 1][li][i], q2 = rings[s + 1][li][j];
      const cs = profileCurve[li], smooth = !!cs[i] && cs[i] === cs[(i - 1 + l.length) % l.length];
      if (dist(p, p2) > TOL) segs.push({ p, q: p2, soft: smooth });
      let quad = [p, q, q2, p2].filter((a, k, all) => dist(a, all[(k + 1) % all.length]) > TOL);
      if (quad.length < 3) return;
      if (!forward) quad = quad.reverse();
      const n = loopNormal(quad);
      if (len(n) > 1e-12) polys.push({ loops: [quad], normal: norm(n), ...look });
    }));
  }
  if (!closed) {
    const end = rings[rings.length - 1], n = dirs[dirs.length - 1];
    polys.push({ loops: end, normal: n, ...look });
    if (lone) { if (dot(f.n, dirs[0]) > 0) mesh.reverseFace(fid); }
    else polys.push({ loops, normal: f.n, ...look });
  }

  const own = mesh.faceEdges(fid), track = new Set(), faces = new Set();
  mesh.followE.push(track);
  mesh.followF.push(faces);
  if (closed && lone) { mesh._dropFace(fid); mesh.erase(own.filter((k) => !chain.edges.includes(k))); }
  else if (!lone) for (const k of own) track.add(k);
  for (const s of segs) for (const k of mesh.insertSegment(s.p, s.q, s)) track.add(k);
  for (const x of cancelInto(mesh, polys)) faces.add(x.id);
  dissolve(mesh, track);
  mesh.followE.splice(mesh.followE.indexOf(track), 1);
  mesh.followF.splice(mesh.followF.indexOf(faces), 1);
  const live = [...faces].filter((k) => mesh.F.has(k));
  mesh.orient(live);
  mesh._pruneCurves();
  return { faces: live };
}

/** Add edges where faces in set A pass through faces in set B, splitting both. */
export function intersectFaces(mesh, setA, setB) {
  const A = skinOf(mesh, setA), B = skinOf(mesh, setB), segs = [], done = new Set();
  for (const a of A)
    for (const b of B) {
      if (a.id === b.id || !a.box.overlaps(b.box)) continue;
      const key = a.id < b.id ? a.id + ':' + b.id : b.id + ':' + a.id;
      if (done.has(key)) continue;
      done.add(key);
      segs.push(...cutLine(a, b));
    }
  if (!segs.length) return 0;
  const track = new Set(), box = new Box(), before = new Set(mesh.E.keys());
  mesh.followE.push(track);
  for (const s of segs) {
    box.add(s[0]).add(s[1]);
    for (const k of mesh.insertSegment(s[0], s[1])) track.add(k);
  }
  mesh._splitFacesUnder(track, box);
  mesh.followE.pop();
  return [...track].filter((k) => !before.has(k)).length;
}

/** Segments along which two flat faces cross. */
function cutLine(f, g) {
  const dir = cross(f.n, g.n), l2 = dot(dir, dir);
  if (l2 < 1e-10) return [];
  const o = mul(add(mul(cross(g.n, dir), f.d), mul(cross(dir, f.n), g.d)), 1 / l2), t = norm(dir);
  const spans = (face, other) => {
    const cuts = [], rims = [];
    for (const l of face.pts)
      for (const [p, q] of ringEdges(l)) {
        const da = dot(other.n, p) - other.d, db = dot(other.n, q) - other.d;
        const sp = dot(sub(p, o), t), sq = dot(sub(q, o), t);
        if (Math.abs(da) < TOL) cuts.push(sp);
        if (Math.abs(db) < TOL) cuts.push(sq);
        if (Math.abs(da) < TOL && Math.abs(db) < TOL) rims.push([Math.min(sp, sq), Math.max(sp, sq)]);
        if ((da > TOL && db < -TOL) || (da < -TOL && db > TOL)) cuts.push(dot(sub(mad(p, sub(q, p), da / (da - db)), o), t));
      }
    cuts.sort((x, y) => x - y);
    const out = rims;
    for (let i = 0; i + 1 < cuts.length; i++) {
      const c = (cuts[i] + cuts[i + 1]) / 2;
      if (cuts[i + 1] - cuts[i] < TOL || rims.some(([x, y]) => c > x && c < y)) continue;
      if (face.poly.has(mad(o, t, c))) out.push([cuts[i], cuts[i + 1]]);
    }
    return out;
  };
  const out = [], other = spans(g, f);
  if (!other.length) return out;
  for (const [a0, a1] of spans(f, g))
    for (const [b0, b1] of other) {
      const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
      if (hi - lo > TOL) out.push([mad(o, t, lo), mad(o, t, hi)]);
    }
  return out;
}

/**
 * Combine two closed shapes. op is 'union', 'subtract' (A minus B) or 'intersect'.
 * Returns a new mesh.
 */
export function solidBoolean(A, B, op) {
  const skinA = skinOf(A, A.F.keys()), skinB = skinOf(B, B.F.keys());
  const out = new Mesh(), track = new Set();
  out.insert(A.extract(A.E.keys(), [...A.F.keys()]));
  const extra = B.extract(B.E.keys(), [...B.F.keys()]);
  out.followE.push(track);
  const curves = new Map();
  for (const [k, c] of Object.entries(extra.c)) curves.set(+k, out.newCurve(c));
  for (const e of extra.e) out.insertSegment(extra.v[e.a], extra.v[e.b], { ...e, curve: curves.get(e.curve) || 0 });
  const zone = new Box();
  for (const f of [...skinA, ...skinB]) zone.add(f.box.min).add(f.box.max);
  const inA = (p) => insideShape(skinA, p), inB = (p) => insideShape(skinB, p);
  const solid = { union: (p) => inA(p) || inB(p), subtract: (p) => inA(p) && !inB(p), intersect: (p) => inA(p) && inB(p) }[op];
  reskin(out, skinA, skinB, solid, zone, track);
  out.erase([...out.E.values()].filter((e) => !e.f.size).map((e) => e.id));
  dissolve(out, track);
  // Shared walls that merged leave seams behind.
  dissolve(out, [...out.E.keys()].filter((k) => !out.E.get(k).soft && out.E.get(k).f.size === 2));
  for (const v of [...out.V.keys()]) out.healVertex(v);
  out.followE.pop();
  out._pruneCurves();
  return out;
}

// Shapes ----------------------------------------------------------------------

export const loopSegs = (pts, extra = {}) => pts.map((p, i) => ({ p, q: pts[(i + 1) % pts.length], ...extra }));

/** Points of a regular polygon or circle. `start` is the direction of the first corner. */
export function ringPoints(center, normal, radius, sides, start = null) {
  const n = norm(normal);
  let u = start && len(start) > 1e-12 ? norm(sub(start, mul(n, dot(start, n)))) : basis(n)[0];
  if (len(u) < 0.5) u = basis(n)[0];
  const v = cross(n, u), out = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    out.push(add(center, add(mul(u, Math.cos(a) * radius), mul(v, Math.sin(a) * radius))));
  }
  return out;
}

/** Points of an arc from a to b that bulges by h towards direction `side`. */
export function arcPoints(a, b, h, side, sides = 12) {
  const c = dist(a, b);
  if (Math.abs(h) < TOL || c < TOL) return { pts: [a, b] };
  const m = mul(add(a, b), 0.5), r = (h * h + (c * c) / 4) / (2 * h), s = norm(side);
  const center = mad(m, s, h - r), x = norm(sub(b, a));
  const half = Math.atan2(c / 2, r - h), pts = [];
  for (let i = 0; i <= sides; i++) {
    const t = -half + (2 * half * i) / sides;
    pts.push(add(center, add(mul(x, Math.sin(t) * r), mul(s, Math.cos(t) * r))));
  }
  pts[0] = a;
  pts[sides] = b;
  return { pts, center, radius: Math.abs(r), normal: norm(cross(x, s)), half };
}
