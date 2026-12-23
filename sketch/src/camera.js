// The camera. Z is up; the view is described by an eye point, a heading (yaw), a tilt
// (pitch) and a focus distance that sets the scale in parallel projection.
import { add, sub, mul, mad, dot, cross, norm, dist, lerp, M } from './vec.js';

const TILT = (89.99 * Math.PI) / 180;
export const VIEWS = {
  iso: [(135 * Math.PI) / 180, (-30 * Math.PI) / 180],
  top: [Math.PI / 2, -Math.PI / 2],
  bottom: [Math.PI / 2, Math.PI / 2],
  front: [Math.PI / 2, 0],
  back: [-Math.PI / 2, 0],
  right: [Math.PI, 0],
  left: [0, 0],
};

export class Camera {
  constructor() {
    this.w = 1;
    this.h = 1;
    this.fov = (35 * Math.PI) / 180;
    this.ortho = false;
    this.version = 0;
    this.onMove = () => {};
    this.home();
  }

  home() {
    this.set({ eye: [7.5, -9.5, 6], yaw: (125 * Math.PI) / 180, pitch: (-26 * Math.PI) / 180, dist: 12.5 });
  }

  set(s) {
    this.stop();
    Object.assign(this, s);
    this._frame();
  }

  state() { return { eye: this.eye, yaw: this.yaw, pitch: this.pitch, dist: this.dist, ortho: this.ortho, fov: this.fov }; }

  resize(w, h) { this.w = w; this.h = h; this._frame(); }

  _frame() {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    this.fwd = [cp * cy, cp * sy, sp];
    this.up = [-sp * cy, -sp * sy, cp];
    this.right = cross(this.fwd, this.up);
    this.k = this.h / 2 / Math.tan(this.fov / 2); // pixels per unit slope
    this.scale = this.k / this.dist; // pixels per metre in parallel projection
    this.version++;
    this.onMove();
  }

  /** World point to screen: [x, y, depth]. Depth is negative behind the viewer. */
  project(p) {
    const v = sub(p, this.eye), z = dot(v, this.fwd), x = dot(v, this.right), y = dot(v, this.up);
    const s = this.ortho ? this.scale : this.k / (Math.abs(z) < 1e-9 ? 1e-9 : z);
    return [this.w / 2 + x * s, this.h / 2 - y * s, this.ortho ? 1 : z];
  }

  /** Ray through a screen position. In parallel projection it starts well behind the model. */
  ray(x, y) {
    const a = x - this.w / 2, b = this.h / 2 - y;
    if (this.ortho) {
      const o = mad(mad(this.eye, this.right, a / this.scale), this.up, b / this.scale);
      return { o: mad(o, this.fwd, -1e4), d: this.fwd };
    }
    return { o: this.eye, d: norm(add(this.fwd, add(mul(this.right, a / this.k), mul(this.up, b / this.k)))) };
  }

  /** Direction from a point towards the viewer. */
  toViewer(p) { return this.ortho ? mul(this.fwd, -1) : norm(sub(this.eye, p)); }

  /** World size of one screen pixel at p. */
  pixel(p) { return this.ortho ? 1 / this.scale : Math.max(1e-7, dot(sub(p, this.eye), this.fwd)) / this.k; }

  /** Point in the middle of the view at the focus distance. */
  get focus() { return mad(this.eye, this.fwd, this.dist); }

  /** Screen segment for a world segment, clipped in front of the viewer. Null if behind. */
  segment(p, q) {
    if (!this.ortho) {
      const near = 1e-3 * this.dist, zp = dot(sub(p, this.eye), this.fwd), zq = dot(sub(q, this.eye), this.fwd);
      if (zp < near && zq < near) return null;
      if (zp < near) p = lerp(p, q, (near - zp) / (zq - zp));
      else if (zq < near) q = lerp(q, p, (near - zq) / (zp - zq));
    }
    const a = this.project(p), b = this.project(q);
    return [a[0], a[1], b[0], b[1]];
  }

  orbit(dx, dy, pivot) {
    this.stop();
    const dyaw = -dx * 0.0055;
    let pitch = this.pitch - dy * 0.0055;
    pitch = Math.max(-TILT, Math.min(TILT, pitch));
    const R = M.mul(M.rot([0, 0, 1], dyaw), M.rot(this.right, pitch - this.pitch));
    this.eye = add(pivot, M.dir(R, sub(this.eye, pivot)));
    this.yaw += dyaw;
    this.pitch = pitch;
    this._frame();
  }

  /** Slide so that `grab` follows the pointer. */
  pan(dx, dy, grab) {
    this.stop();
    const s = this.pixel(grab);
    this.eye = mad(mad(this.eye, this.right, -dx * s), this.up, dy * s);
    this._frame();
  }

  /** Move closer (k < 1) or further (k > 1) while keeping `at` under the pointer. */
  zoom(k, at) {
    this.stop();
    if (this.ortho) {
      const d = Math.min(1e5, Math.max(1e-3, this.dist * k)), r = d / this.dist;
      const v = sub(at, this.eye), side = add(mul(this.right, dot(v, this.right)), mul(this.up, dot(v, this.up)));
      this.eye = mad(this.eye, side, 1 - r);
      this.dist = d;
    } else {
      const away = dist(this.eye, at);
      if (k < 1 && away * k < 2e-3) return;
      this.eye = add(at, mul(sub(this.eye, at), k));
      this.dist = Math.min(1e5, Math.max(2e-3, this.dist * k));
    }
    this._frame();
  }

  /** Camera state that frames a box from a given direction. */
  framing(box, yaw = this.yaw, pitch = this.pitch, margin = 1.12) {
    const was = this.state();
    this.yaw = yaw;
    this.pitch = pitch;
    const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    const f = [cp * cy, cp * sy, sp], u = [-sp * cy, -sp * sy, cp], r = cross(f, u), c = box.center;
    const ty = Math.tan(this.fov / 2) / margin, tx = (ty * this.w) / this.h;
    let d = 1e-3;
    for (const p of box.corners()) {
      const v = sub(p, c), z = this.ortho ? 0 : dot(v, f);
      d = Math.max(d, Math.abs(dot(v, r)) / tx - z, Math.abs(dot(v, u)) / ty - z);
    }
    Object.assign(this, was);
    return { eye: mad(c, f, -d), yaw, pitch, dist: d };
  }

  stop() { if (this._anim) cancelAnimationFrame(this._anim); this._anim = 0; }

  /** Glide to another state. */
  glide(to, ms = 320) {
    this.stop();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return this.set(to);
    const a = this.state(), t0 = performance.now();
    let turn = (to.yaw ?? a.yaw) - a.yaw;
    turn -= Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
    const b = { ...a, ...to };
    const pa = mad(a.eye, this.fwd, a.dist), pb = add(b.eye, mul(dirOf(b.yaw, b.pitch), b.dist));
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms), s = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      this.yaw = a.yaw + turn * s;
      this.pitch = a.pitch + (b.pitch - a.pitch) * s;
      this.dist = a.dist * (b.dist / a.dist) ** s;
      this.eye = sub(lerp(pa, pb, s), mul(dirOf(this.yaw, this.pitch), this.dist));
      this._frame();
      this._anim = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this._anim = requestAnimationFrame(step);
  }
}

const dirOf = (yaw, pitch) => [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
