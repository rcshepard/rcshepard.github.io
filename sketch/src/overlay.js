// Everything drawn on top of the 3D view: snap markers, rubber-band lines, labels.
import { add, mul, mad, cross, norm, sub, dist, basis } from './vec.js';

export class Overlay {
  constructor(canvas, cam) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.cam = cam;
    this.font = '"Barlow Semi Condensed", system-ui, sans-serif';
    this.theme = {};
  }

  begin(w, h, dpr) {
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.g.clearRect(0, 0, w, h);
    this.g.lineCap = 'butt';
    this.g.lineJoin = 'round';
  }

  line(p, q, { ink = this.theme.ink, width = 1.5, dash = null } = {}) {
    const s = this.cam.segment(p, q);
    if (!s) return;
    const { g } = this;
    g.strokeStyle = ink;
    g.lineWidth = width;
    g.setLineDash(dash === true ? [2, 4] : dash || []);
    g.beginPath();
    g.moveTo(s[0], s[1]);
    g.lineTo(s[2], s[3]);
    g.stroke();
    g.setLineDash([]);
  }

  /** Closed or open outline with an optional tint. */
  path(pts, { ink = this.theme.ink, width = 1.5, fill = null, closed = true, dash = null } = {}) {
    if (pts.length < 2) return;
    const { g, cam } = this;
    if (fill) {
      const s = pts.map((p) => cam.project(p));
      if (s.every((q) => q[2] > 0)) {
        g.fillStyle = fill;
        g.beginPath();
        s.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
        g.closePath();
        g.fill();
      }
    }
    if (width) for (let i = 0; i + (closed ? 0 : 1) < pts.length; i++) this.line(pts[i], pts[(i + 1) % pts.length], { ink, width, dash });
  }

  /** Snap markers. Each kind has its own shape so colour is never the only cue. */
  mark(p, kind, ink) {
    const s = this.cam.project(p);
    if (s[2] <= 0) return;
    const { g } = this, [x, y] = s;
    g.lineWidth = 1.6;
    g.strokeStyle = this.theme.halo;
    g.fillStyle = ink;
    const shape = () => {
      g.beginPath();
      if (kind === 'mid') { g.moveTo(x, y - 6); g.lineTo(x + 5.6, y + 4); g.lineTo(x - 5.6, y + 4); g.closePath(); }
      else if (kind === 'edge') g.rect(x - 4, y - 4, 8, 8);
      else if (kind === 'face') { g.moveTo(x, y - 5.5); g.lineTo(x + 5.5, y); g.lineTo(x, y + 5.5); g.lineTo(x - 5.5, y); g.closePath(); }
      else g.arc(x, y, kind === 'plane' || kind === 'free' ? 3 : 5, 0, 7);
    };
    if (kind === 'cross' || kind === 'guide') {
      for (const [c, w] of [[this.theme.halo, 4.5], [ink, 2.2]]) {
        g.strokeStyle = c;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5);
        g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5);
        g.stroke();
      }
      return;
    }
    if (kind === 'center') {
      g.lineWidth = 4;
      shape();
      g.stroke();
      g.strokeStyle = ink;
      g.lineWidth = 2;
      shape();
      g.stroke();
      return;
    }
    shape();
    g.fill();
    g.stroke();
  }

  /** Short text on a small plate, centred on a screen position. */
  label(x, y, text, { ink = this.theme.text, plate = this.theme.plate, size = 13, weight = 500 } = {}) {
    const { g } = this;
    g.font = `${weight} ${size}px ${this.font}`;
    const w = g.measureText(text).width + 10, h = size + 7;
    g.fillStyle = plate;
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, 3);
    g.fill();
    g.fillStyle = ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x, y + 0.5);
  }

  /** Square grip for scaling. */
  grip(p, on) {
    const s = this.cam.project(p);
    if (s[2] <= 0) return;
    const { g } = this, r = on ? 6 : 4.5;
    g.fillStyle = on ? this.theme.tape : this.theme.plate;
    g.strokeStyle = this.theme.ink;
    g.lineWidth = 1.4;
    g.fillRect(s[0] - r, s[1] - r, 2 * r, 2 * r);
    g.strokeRect(s[0] - r, s[1] - r, 2 * r, 2 * r);
  }

  /** Protractor used by Rotate: a dial of constant screen size lying in a plane. */
  dial(c, n, start, r, ink, { fill = null, from = null, to = null } = {}) {
    let u = start ? norm(sub(start, mul(n, start[0] * n[0] + start[1] * n[1] + start[2] * n[2]))) : basis(n)[0];
    if (!isFinite(u[0]) || Math.hypot(...u) < 0.5) u = basis(n)[0];
    const v = cross(n, u), at = (a, k) => add(c, add(mul(u, Math.cos(a) * r * k), mul(v, Math.sin(a) * r * k)));
    const ring = (k) => Array.from({ length: 73 }, (_, i) => at((i / 72) * Math.PI * 2, k));
    if (from !== null && to !== null) {
      const m = Math.max(2, Math.ceil(Math.abs(to - from) / 0.09)), wedge = [c];
      for (let i = 0; i <= m; i++) wedge.push(at(from + ((to - from) * i) / m, 0.98));
      this.path(wedge, { fill, width: 0 });
    }
    this.path(ring(1), { ink, width: 1.6, closed: false });
    this.path(ring(0.72), { ink, width: 0.8, closed: false });
    for (let i = 0; i < 24; i++) { const a = (i * Math.PI) / 12; this.line(at(a, i % 6 ? 0.88 : 0.72), at(a, 1), { ink, width: i % 6 ? 0.9 : 1.6 }); }
  }

  /** Arrow head on screen, pointing from p to q. */
  tick(p, q, ink) {
    const s = this.cam.segment(p, q);
    if (!s) return;
    const { g } = this, a = Math.atan2(s[3] - s[1], s[2] - s[0]) + Math.PI / 4;
    g.strokeStyle = ink;
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(s[0] - Math.cos(a) * 5, s[1] - Math.sin(a) * 5);
    g.lineTo(s[0] + Math.cos(a) * 5, s[1] + Math.sin(a) * 5);
    g.stroke();
  }
}
export { mad, dist };
