// The 3D view: draws the model with three.js, plus the drafting-mat ground, axes,
// shadows, selection and the 2D overlay.
import * as THREE from 'three';
import { M, Box, add, sub, mul, mad, dot, norm, dist, lerp } from './vec.js';
import { cacheOf, KIND } from './cache.js';
import { Overlay } from './overlay.js';
import { textureCanvas } from './textures.js';
import { formatLength, rulerSteps } from './units.js';
import { INK } from './infer.js';

THREE.ColorManagement.enabled = false; // colours on screen are exactly the colours picked

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Lines ------------------------------------------------------------------------
// Each edge is a screen-space strip, so lines stay crisp at any width. Edges between a
// face that looks at the viewer and one that looks away are outlines and draw heavier;
// smoothed edges only draw when they are outlines.
// The edges of a definition live in one texture and its placements in another, so every
// copy of a building is drawn by a single command.
const LINE_VS = /* glsl */ `
#ifdef EDGES
uniform highp sampler2D uEdges, uPlaces;
uniform int uCount;
uniform float uProfile, uSize, uPx;
#else
attribute vec3 aA, aB;
#endif
varying float vFade;
#ifdef COLORED
attribute vec3 aC;
varying vec3 vC;
#endif
uniform vec2 uRes;
uniform float uWidth, uNear, uBias, uReach;
varying float vAcross, vHalf;
flat varying vec2 vStart, vDir;
void main() {
  float w = uWidth;
  bool show = true;
  vFade = 1.;
#ifdef EDGES
  int e = (gl_InstanceID % uCount) * 4, q = (gl_InstanceID / uCount) * 4;
  #define EDGE(k) texelFetch(uEdges, ivec2((e + k) & 1023, (e + k) >> 10), 0)
  #define PLACE(k) texelFetch(uPlaces, ivec2((q + k) & 1023, (q + k) >> 10), 0)
  vec4 e0 = EDGE(0);
  float aK = e0.w;
  mat4 P = mat4(PLACE(0), PLACE(1), PLACE(2), PLACE(3));
  vec4 a = modelViewMatrix * (P * vec4(e0.xyz, 1.)), b = modelViewMatrix * (P * vec4(EDGE(1).xyz, 1.));
  mat3 R = mat3(P);
  vec3 s2 = vec3(dot(R[0], R[0]), dot(R[1], R[1]), dot(R[2], R[2]));
  vec3 aN1 = R * (EDGE(2).xyz / s2), aN2 = R * (EDGE(3).xyz / s2);
  // Outlines of things only a few pixels across would fill them in, so they fade away.
  float away = isOrthographic ? 1. : max(-.5 * (a.z + b.z), uNear);
  vFade = smoothstep(4., 20., uSize * sqrt(s2.x) * uPx / away);
  if (vFade <= 0.) show = false;
  vec3 eye = isOrthographic ? vec3(0., 0., 1.) : -.5 * (a.xyz + b.xyz);
  if (aK < 1.5) {
    float s = dot(normalMatrix * aN1, eye) * dot(normalMatrix * aN2, eye);
    if (s <= 0.) w = uProfile; else if (aK > .5) show = false;
  } else if (aK < 2.5) w = uProfile;
#else
  vec4 a = modelViewMatrix * vec4(aA, 1.), b = modelViewMatrix * vec4(aB, 1.);
#endif
#ifdef COLORED
  vC = aC;
#endif
  if (!isOrthographic) {
    float z = -uNear;
    if (a.z > z && b.z > z) show = false;
    else if (a.z > z) a = mix(b, a, (z - b.z) / (a.z - b.z));
    else if (b.z > z) b = mix(a, b, (z - a.z) / (b.z - a.z));
  }
  if (!show) { gl_Position = vec4(0., 0., 2., 1.); return; }
  vec4 ca = projectionMatrix * a, cb = projectionMatrix * b;
  vec2 sa = ca.xy / ca.w * uRes * .5, sb = cb.xy / cb.w * uRes * .5, d = sb - sa;
  float l = length(d);
  d = l > 1e-3 ? d / l : vec2(1., 0.);
  float h = .5 * w + .8, side = position.y, end = position.x < .5 ? -1. : 1.;
  vec4 c = position.x < .5 ? ca : cb;
  c.xy += (vec2(-d.y, d.x) * side * h + d * end * (.5 * w + uReach)) / (uRes * .5) * c.w;
  c.z -= uBias * c.w;
  gl_Position = c;
  vAcross = side * h;
  vHalf = .5 * w;
  vStart = sa + uRes * .5;
  vDir = d;
}`;
const LINE_FS = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vFade;
#ifdef DASHED
uniform vec2 uDash;
#endif
#ifdef COLORED
varying vec3 vC;
#endif
varying float vAcross, vHalf;
flat varying vec2 vStart, vDir;
void main() {
  float a = uOpacity * vFade * clamp(vHalf + .5 - abs(vAcross), 0., 1.);
#ifdef DASHED
  if (mod(dot(gl_FragCoord.xy - vStart, vDir), uDash.x + uDash.y) > uDash.x) discard;
#endif
  if (a < .03) discard;
#ifdef COLORED
  gl_FragColor = vec4(vC, a);
#else
  gl_FragColor = vec4(uColor, a);
#endif
}`;

const QUAD = new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]);

/** Numbers for shaders, four to a texel, 1024 texels to a row. */
function table(data) {
  const h = Math.max(1, Math.ceil(data.length / 4096)), full = data.length === h * 4096 ? data : new Float32Array(h * 4096);
  if (full !== data) full.set(data);
  const t = new THREE.DataTexture(full, 1024, h, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}
function edgeTable({ A, B, N1, N2, K, n }) {
  const d = new Float32Array(Math.max(1, Math.ceil(n / 256)) * 4096);
  for (let i = 0; i < n; i++) {
    const o = i * 16, j = i * 3;
    d[o] = A[j]; d[o + 1] = A[j + 1]; d[o + 2] = A[j + 2]; d[o + 3] = K[i];
    d[o + 4] = B[j]; d[o + 5] = B[j + 1]; d[o + 6] = B[j + 2];
    d[o + 8] = N1[j]; d[o + 9] = N1[j + 1]; d[o + 10] = N1[j + 2];
    d[o + 12] = N2[j]; d[o + 13] = N2[j + 1]; d[o + 14] = N2[j + 2];
  }
  return table(d);
}

function lineGeometry({ A, B, C, n }) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(QUAD, 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const put = (name, arr, size) => arr && g.setAttribute(name, new THREE.InstancedBufferAttribute(arr, size));
  put('aA', A, 3);
  put('aB', B, 3);
  put('aC', C, 3);
  g.instanceCount = n ?? A.length / 3;
  return g;
}

/** Lines given as [[p, q, colour?], ...] in world space. */
class Lines {
  constructor(view, { width = 1.5, color = '#000', dash = null, depth = true, colored = false, order = 5, opacity = 1, bias = 2e-5 }) {
    this.mat = view.lineMaterial({ width, dash, colored, depth, opacity, bias });
    this.mat.uniforms.uColor.value.set(color);
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.visible = false;
    view.scene.add(this.mesh);
  }
  set(list) {
    this.mesh.geometry.dispose();
    this.mesh.visible = !!list.length;
    if (!list.length) return;
    const n = list.length, A = new Float32Array(n * 3), B = new Float32Array(n * 3), C = this.mat.defines.COLORED ? new Float32Array(n * 3) : null, c = new THREE.Color();
    list.forEach(([p, q, ink], i) => {
      A.set(p, i * 3);
      B.set(q, i * 3);
      if (C) { c.set(ink); C.set([c.r, c.g, c.b], i * 3); }
    });
    this.mesh.geometry = lineGeometry({ A, B, C, n });
  }
}

// Faces ------------------------------------------------------------------------
const FACE_VS = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
attribute vec2 uvb;
varying vec3 vN;
varying vec4 vUv2;
void main() {
  #include <beginnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <project_vertex>
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
  vN = inverseTransformDirection(transformedNormal, viewMatrix);
  vUv2 = vec4(uv, uvb);
}`;
const FACE_FS = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform vec3 uFront, uBack, uPaper, uFade, uSun;
uniform float uFrontA, uBackA, uFrontTex, uBackTex, uMode, uAlpha, uGhost, uSunOn, uDay;
uniform vec2 uFrontRep, uBackRep;
uniform sampler2D uFrontMap, uBackMap;
varying vec3 vN;
varying vec4 vUv2;
void main() {
  bool front = gl_FrontFacing;
  vec3 n = normalize(vN) * (front ? 1. : -1.);
  vec3 tf = texture2D(uFrontMap, vUv2.xy * uFrontRep).rgb, tb = texture2D(uBackMap, vUv2.zw * uBackRep).rgb;
  vec3 c = front ? uFront : uBack;
  float a = front ? uFrontA : uBackA;
  if (uMode < .5) c = front ? mix(c, tf, uFrontTex) : mix(c, tb, uBackTex);
  if (uMode > 2.5) c = uPaper;
  else if (uSunOn > .5) {
    float lit = max(dot(n, uSun), 0.) * getShadowMask() * uDay;
    c *= .6 + .09 * n.z + .5 * smoothstep(0., .62, lit);
  } else c *= .778 + dot(n, vec3(-.04, -.12, .225));
  c = mix(c, uFade, uGhost);
  gl_FragColor = vec4(c, a * uAlpha);
}`;

// Selected faces get a 45 degree hatch, the way a drawing marks a cut surface.
const HATCH_FS = /* glsl */ `
uniform vec3 uColor;
uniform float uPitch, uTint, uLine;
void main() {
  float s = mod(gl_FragCoord.x + gl_FragCoord.y, uPitch);
  float l = clamp(uLine - abs(s - uPitch * .5) , 0., 1.);
  gl_FragColor = vec4(uColor, max(uTint, l * .85));
}`;

// Ground -----------------------------------------------------------------------
const MAT_VS = /* glsl */ `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = vec4(position.xy, 1., 1.); }`;
const MAT_FS = /* glsl */ `
uniform vec3 uEye, uR, uU, uF, uSky, uHorizon, uGround, uLineC, uMajorC;
uniform vec2 uTan;
uniform float uOrtho, uSteps[7], uGrid;
varying vec2 vP;
float rule(vec2 p, float s) {
  vec2 q = p / s, g = abs(fract(q - .5) - .5) / max(fwidth(q), vec2(1e-9));
  return 1. - min(min(g.x, g.y), 1.);
}
void main() {
  vec3 side = uR * vP.x * uTan.x + uU * vP.y * uTan.y;
  vec3 o = uOrtho > .5 ? uEye + side : uEye, d = uOrtho > .5 ? uF : normalize(uF + side);
  vec3 col = mix(uHorizon, uSky, pow(clamp(abs(d.z), 0., 1.), .6));
  float t = abs(d.z) > 1e-4 ? -o.z / d.z : -1.;
  vec2 p = o.xy + d.xy * t;
  float px = max(max(length(dFdx(p)), length(dFdy(p))), 1e-9);
  if (t > 0. || (uOrtho > .5 && abs(d.z) > 1e-3)) {
    vec3 g = uGround;
    if (uGrid > .5) {
      for (int i = 0; i < 7; i++) {
        float seen = smoothstep(9., 34., uSteps[i] / px);
        if (seen <= 0.) continue;
        float big = smoothstep(90., 340., uSteps[i] / px);
        g = mix(g, mix(uLineC, uMajorC, big), rule(p, uSteps[i]) * seen * .9);
      }
    }
    col = mix(uHorizon, g, smoothstep(.0, .16, abs(d.z)));
  }
  gl_FragColor = vec4(col, 1.);
}`;
const SHADE_VS = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
void main() {
  #include <beginnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <project_vertex>
  #include <worldpos_vertex>
  #include <shadowmap_vertex>
}`;
const SHADE_FS = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform float uDay;
void main() { gl_FragColor = vec4(.03, .07, .06, (1. - getShadowMask()) * .34 * uDay); }`;

export class View {
  constructor(app, canvas, overlayCanvas) {
    this.app = app;
    this.canvas = canvas;
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFSoftShadowMap;
    this.gl.shadowMap.autoUpdate = false;
    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera();
    this.flat = new THREE.OrthographicCamera();
    for (const c of [this.persp, this.flat]) c.matrixAutoUpdate = false;
    this.over = new Overlay(overlayCanvas, app.cam);
    this.hover = null; // { faces: [{ item, id }], edges: [[p, q]], box }
    this.defs = new Map(); // def id -> GPU buffers
    this.mats = new Map();
    this.nodes = new THREE.Group();
    this.scene.add(this.nodes);
    this.res = { value: new THREE.Vector2(1, 1) };
    this.near = { value: 0.01 };
    this.px = { value: 1 };
    this.batches = new Map();
    this.shared = {
      uPaper: { value: new THREE.Color() }, uFade: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(0, 0, 1) },
      uMode: { value: 0 }, uSunOn: { value: 0 }, uDay: { value: 1 },
    };
    this.blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.blank.needsUpdate = true;
    this._ground();
    this._lights();
    this.edgeMat = this.lineMaterial({ edges: true });
    this.edgeGhost = this.lineMaterial({ edges: true, opacity: 0.28 });
    this.backMat = this.lineMaterial({ edges: true, dash: [3, 4], opacity: 0.45 });
    this.backMat.depthFunc = THREE.GreaterDepth;
    this.axes = new Lines(this, { width: 1.5, colored: true, order: 2 });
    this.axesBack = new Lines(this, { width: 1.3, colored: true, dash: [2, 5], order: 2 });
    this.guideLines = new Lines(this, { width: 1.2, dash: [7, 5], order: 6 });
    this.selLines = new Lines(this, { width: 2.6, order: 7, bias: 6e-5 });
    this.boxLines = new Lines(this, { width: 1.6, order: 7, bias: 6e-5 });
    this.hoverLines = new Lines(this, { width: 2.6, order: 8, bias: 7e-5 });
    this.selFaces = this._hatch(0.16, 1.1, 6);
    this.hoverFaces = this._hatch(0.1, 0.8, 6);
    this._numbers();
    this.theme();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); app.say('The graphics card reset. Restoring the view.'); });
    canvas.addEventListener('webglcontextrestored', () => this.invalidate());
  }

  get style() { return this.app.settings.style; }
  /** Can points behind faces be snapped to? */
  get seeThrough() { return this.style.xray || this.style.faces === 'wire'; }

  lineMaterial({ width = 1.15, dash = null, edges = false, colored = false, depth = true, opacity = 1, bias = 2e-6 }) {
    const m = new THREE.ShaderMaterial({
      vertexShader: LINE_VS, fragmentShader: LINE_FS, transparent: true, depthTest: depth, side: THREE.DoubleSide,
      uniforms: {
        uRes: this.res, uNear: this.near, uColor: { value: new THREE.Color() }, uOpacity: { value: opacity },
        uWidth: { value: width }, uProfile: { value: 2 }, uBias: { value: bias }, uReach: { value: 0 },
        uDash: { value: new THREE.Vector2(...(dash || [1, 0])) },
        ...(edges && { uPx: this.px, uSize: { value: 1 }, uCount: { value: 1 }, uEdges: { value: null }, uPlaces: { value: null } }),
      },
      defines: { ...(edges && { EDGES: 1 }), ...(colored && { COLORED: 1 }), ...(dash && { DASHED: 1 }) },
    });
    m.userData = { width, dash };
    (this.lineMats ||= []).push(m);
    return m;
  }

  _hatch(tint, line, order) {
    const mat = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: HATCH_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 0.4, polygonOffsetUnits: 0.5,
      uniforms: { uColor: { value: new THREE.Color() }, uPitch: { value: 8 }, uTint: { value: tint }, uLine: { value: line } },
    });
    mat.userData = { line };
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = order;
    this.scene.add(mesh);
    return mesh;
  }

  _ground() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const v = () => ({ value: new THREE.Vector3() }), c = () => ({ value: new THREE.Color() });
    this.mat = new THREE.ShaderMaterial({
      vertexShader: MAT_VS, fragmentShader: MAT_FS, depthTest: false, depthWrite: false,
      uniforms: { uEye: v(), uR: v(), uU: v(), uF: v(), uSky: c(), uHorizon: c(), uGround: c(), uLineC: c(), uMajorC: c(), uTan: { value: new THREE.Vector2() }, uOrtho: { value: 0 }, uSteps: { value: [1, 1, 1, 1, 1, 1, 1] }, uGrid: { value: 1 } },
    });
    const mesh = new THREE.Mesh(g, this.mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -10;
    this.scene.add(mesh);
  }

  _lights() {
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.scene.add(this.sun, this.sun.target);
    this.shade = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        vertexShader: SHADE_VS, fragmentShader: SHADE_FS, lights: true, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4,
        uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), uDay: this.shared.uDay },
      }),
    );
    this.shade.receiveShadow = true;
    this.shade.renderOrder = 1;
    this.scene.add(this.shade);
  }

  // Numbers printed on the mat along the red and green axes ----------------------
  _numbers() {
    this.numbers = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 3 }));
    this.numbers.renderOrder = 1;
    this.numbers.frustumCulled = false;
    this.scene.add(this.numbers);
    this.numbersKey = '';
    const draw = () => {
      const chars = '0123456789.-/\'" mcft', c = document.createElement('canvas'), s = 64;
      c.width = 1024;
      c.height = 80;
      const g = c.getContext('2d');
      g.font = `500 ${s}px "Barlow Condensed", "Barlow Semi Condensed", sans-serif`;
      g.fillStyle = '#fff';
      g.textBaseline = 'alphabetic';
      this.glyphs = new Map();
      let x = 4;
      for (const ch of chars) { const w = g.measureText(ch).width; g.fillText(ch, x, 60); this.glyphs.set(ch, [x / 1024, w / 1024, w / s]); x += w + 6; }
      const t = new THREE.CanvasTexture(c);
      t.anisotropy = 8;
      this.numbers.material.map = t;
      this.numbers.material.needsUpdate = true;
      this.numbersKey = '';
      this.invalidate();
    };
    (document.fonts?.load ? document.fonts.load('500 64px "Barlow Condensed"') : Promise.resolve()).then(draw, draw);
  }

  _placeNumbers() {
    const { cam, settings } = this.app, on = this.style.grid && this.style.axes && this.glyphs && !this.app.doc.path.length;
    this.numbers.visible = !!on;
    if (!on) return;
    const px = cam.pixel(lerp(cam.focus, [0, 0, 0], 0.5)), want = px * 84;
    const imperial = settings.unit === 'ft' || settings.unit === 'in';
    let step = 0;
    if (imperial) { for (const s of [1, 3, 6, 12, 24, 60, 120, 240, 600, 1200, 6000]) if (s * 0.0254 >= want) { step = s * 0.0254; break; } }
    else { const e = 10 ** Math.floor(Math.log10(want)); step = [1, 2, 5, 10].map((k) => k * e).find((s) => s >= want * 0.999); }
    if (!step) { this.numbers.visible = false; return; }
    const key = step.toPrecision(4) + settings.unit;
    if (key === this.numbersKey) return;
    this.numbersKey = key;
    const h = step * 0.15, P = [], T = [], I = [];
    const text = (str, x, y, align) => {
      const w = [...str].reduce((s, ch) => s + (this.glyphs.get(ch)?.[2] || 0), 0) * h;
      let at = x - w * align;
      for (const ch of str) {
        const q = this.glyphs.get(ch);
        if (!q) continue;
        const cw = q[2] * h, i = P.length / 3, y0 = y - h * 0.3, y1 = y0 + (h * 80) / 64;
        P.push(at, y0, 0, at + cw, y0, 0, at + cw, y1, 0, at, y1, 0);
        T.push(q[0], 0, q[0] + q[1], 0, q[0] + q[1], 1, q[0], 1);
        I.push(i, i + 1, i + 2, i, i + 2, i + 3);
        at += cw;
      }
    };
    for (let i = 1; i <= 24; i++) {
      const s = formatLength(i * step, settings.unit);
      text(s, i * step, -h * 1.15, 0.5);
      text(s, -h * 0.5, i * step - h * 0.35, 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(T, 2));
    g.setIndex(I);
    this.numbers.geometry.dispose();
    this.numbers.geometry = g;
  }

  /** Read colours from the page's light or dark theme. */
  theme() {
    const u = this.mat.uniforms, set = (c, n) => c.value.set(css(n));
    set(u.uSky, '--vp-sky');
    set(u.uHorizon, '--vp-horizon');
    set(u.uGround, '--vp-mat');
    set(u.uLineC, '--vp-line');
    set(u.uMajorC, '--vp-major');
    set(this.shared.uFade, '--vp-mat');
    set(this.shared.uPaper, '--vp-paper');
    this.front = css('--vp-front');
    this.back = css('--vp-back');
    for (const m of [this.edgeMat, this.edgeGhost, this.backMat]) m.uniforms.uColor.value.set(css('--vp-edge'));
    this.guideLines.mat.uniforms.uColor.value.set(css('--vp-guide'));
    this.numbers.material.color.set(css('--vp-number'));
    const pick = css('--pick');
    for (const l of [this.selLines, this.boxLines, this.hoverLines]) l.mat.uniforms.uColor.value.set(pick);
    for (const f of [this.selFaces, this.hoverFaces]) f.material.uniforms.uColor.value.set(pick);
    Object.assign(this.over.theme, { ink: css('--vp-edge'), text: css('--ink'), plate: css('--panel'), halo: css('--vp-halo'), tape: css('--tape'), pick });
    Object.assign(INK, { x: css('--axis-x'), y: css('--axis-y'), z: css('--axis-z'), edge: css('--axis-x'), face: css('--axis-z'), end: css('--snap-end'), mid: css('--snap-mid'), other: css('--snap-other') });
    this.clearMaterials();
    this.axesKey = '';
    this.selKey = '';
    this.invalidate();
  }

  clearMaterials() {
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
    this.treeKey = '';
    this.invalidate();
  }

  // Materials --------------------------------------------------------------------

  _side(id, plain) {
    const m = id ? this.app.doc.mats.get(id) : null, c = new THREE.Color(m ? m.color : plain);
    const out = { c, a: m ? m.alpha ?? 1 : 1, map: this.blank, on: 0, rep: new THREE.Vector2(1, 1) };
    const pic = m && textureCanvas(m);
    if (pic) {
      let t = pic.texture;
      if (!t) {
        t = pic.texture = new THREE.CanvasTexture(pic);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = Math.min(8, this.gl.capabilities.getMaxAnisotropy());
      }
      out.map = t;
      out.on = 1;
      const [w, h] = m.size || [1, 1];
      out.rep.set(1 / w, 1 / h);
    }
    return out;
  }

  faceMaterial(front, back, ghost, placed = 0) {
    const key = `${front}|${back}|${ghost ? 1 : 0}|${this.style.xray ? 1 : 0}|${placed}`;
    let m = this.mats.get(key);
    if (m) return m;
    const F = this._side(front, this.front), B = this._side(back, this.back), xray = this.style.xray;
    if (placed & 1) F.rep.set(1, 1);
    if (placed & 2) B.rep.set(1, 1);
    const clearish = F.a < 1 || B.a < 1 || xray;
    m = new THREE.ShaderMaterial({
      vertexShader: FACE_VS, fragmentShader: FACE_FS, lights: true, side: THREE.DoubleSide,
      transparent: clearish, depthWrite: !clearish,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1.5,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), ...this.shared,
        uFront: { value: F.c }, uBack: { value: B.c }, uFrontA: { value: F.a }, uBackA: { value: B.a },
        uFrontTex: { value: F.on }, uBackTex: { value: B.on }, uFrontMap: { value: F.map }, uBackMap: { value: B.map },
        uFrontRep: { value: F.rep }, uBackRep: { value: B.rep }, uAlpha: { value: xray ? 0.55 : 1 }, uGhost: { value: ghost ? 0.72 : 0 },
      },
    });
    this.mats.set(key, m);
    return m;
  }

  // Keeping the scene in step with the model ----------------------------------------

  _buffers(def) {
    const c = cacheOf(def), have = this.defs.get(def.id);
    if (have && have.cache === c) return have;
    if (have) { have.faces?.dispose(); have.edges?.dispose(); }
    const out = { cache: c, faces: null, edges: null, n: c.lines.n };
    if (c.triFace.length) {
      const g = (out.faces = new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(c.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(c.nor, 3));
      const uv = new THREE.BufferAttribute(c.uv, 2);
      g.setAttribute('uv', uv);
      g.setAttribute('uvb', c.uvb ? new THREE.BufferAttribute(c.uvb, 2) : uv);
      c.groups.forEach((q, i) => g.addGroup(q.start, q.count, i));
    }
    if (c.lines.n) out.edges = edgeTable(c.lines);
    this.defs.set(def.id, out);
    return out;
  }

  /** An edge material for one batch. Width, colour and so on stay shared with `base`. */
  _edges(base, batch) {
    const m = new THREE.ShaderMaterial({ vertexShader: LINE_VS, fragmentShader: LINE_FS, transparent: true, side: THREE.DoubleSide, depthFunc: base.depthFunc, defines: base.defines, uniforms: { ...base.uniforms, uSize: { value: 1 }, uCount: { value: 1 }, uEdges: { value: null }, uPlaces: batch.places } });
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(QUAD, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    return mesh;
  }

  _sync() {
    const { doc } = this.app, st = this.style, key = [doc.tick, doc.path.join(), st.faces, st.edges, st.backEdges, st.xray, st.shadows].join('/');
    if (key === this.treeKey) return;
    this.treeKey = key;
    // Copies that look alike are drawn together.
    const groups = new Map();
    for (const it of this.app.pick.items) {
      it.flip ??= M.det(it.m) < 0;
      const k = (it.def.id * 2097152 + it.mat) * 4 + (it.within ? 0 : 2) + (it.flip ? 1 : 0);
      const g = groups.get(k);
      if (g) g.push(it); else groups.set(k, [it]);
    }
    const live = new Set();
    this.nodes.clear();
    for (const [k, items] of groups) {
      const [it] = items, buf = this._buffers(it.def), n = items.length, ghost = !it.within;
      live.add(it.def.id);
      if (!buf.faces && !buf.edges) continue;
      let b = this.batches.get(k);
      if (!b) this.batches.set(k, (b = { items: [], places: { value: null }, faces: null, edges: null, back: null }));
      b.used = key;
      const moved = b.items.length !== n || items.some((x, i) => x !== b.items[i]);
      if (moved) {
        b.items = items;
        const d = new Float32Array(Math.max(1, Math.ceil(n / 256)) * 4096);
        items.forEach((x, i) => d.set(x.m, i * 16));
        b.places.value?.dispose();
        b.places.value = table(d);
        b.d = d;
      }
      if (buf.faces && st.faces !== 'wire') {
        const plain = st.faces === 'plain';
        const mats = buf.cache.groups.map((g) => {
          let front = plain ? 0 : g.mat || it.mat, back = plain ? 0 : g.back || it.mat;
          // Glass painted on one side is see-through from the other side too.
          const glass = (id) => id && (doc.mats.get(id)?.alpha ?? 1) < 1;
          if (!back && glass(front) && !g.placed) back = front; else if (!front && glass(back) && !g.placed) front = back;
          return this.faceMaterial(front, back, ghost, plain ? 0 : g.placed);
        });
        let f = b.faces;
        if (!f || f.room < n) {
          f?.dispose();
          f = b.faces = new THREE.InstancedMesh(buf.faces, mats, Math.max(n, f ? Math.ceil(n * 1.5) : n));
          f.room = f.instanceMatrix.count;
          f.frustumCulled = false;
          f.matrixAutoUpdate = false;
          // Mirrored copies share a mirrored parent, which turns their faces the right way out.
          if (it.flip) f.matrix.makeScale(-1, 1, 1);
          f.fresh = true;
        }
        if (moved || f.fresh) {
          f.fresh = false;
          const a = f.instanceMatrix.array;
          a.set(b.d.subarray(0, n * 16));
          if (it.flip) for (let i = 0; i < n * 16; i += 4) a[i] = -a[i];
          f.instanceMatrix.needsUpdate = true;
        }
        f.count = n;
        f.geometry = buf.faces;
        f.material = mats;
        f.castShadow = f.receiveShadow = !!st.shadows;
        f.renderOrder = mats.some((m) => m.transparent) ? 4 : 0;
        this.nodes.add(f);
      }
      if (buf.edges && st.edges) {
        const line = (slot, base) => {
          const e = (b[slot] ||= this._edges(base, b)), u = e.material.uniforms;
          u.uEdges.value = buf.edges;
          u.uCount.value = buf.n;
          u.uSize.value = Math.max(1e-6, buf.cache.box.radius);
          e.geometry.instanceCount = buf.n * n;
          this.nodes.add(e);
        };
        line('edges', ghost ? this.edgeGhost : this.edgeMat);
        if (st.backEdges && !ghost) line('back', this.backMat);
      }
    }
    for (const [k, b] of this.batches) {
      if (b.used === key) continue;
      b.places.value?.dispose();
      b.faces?.dispose();
      for (const e of [b.edges, b.back]) if (e) { e.geometry.dispose(); e.material.dispose(); }
      this.batches.delete(k);
    }
    for (const [id, b] of this.defs) if (!live.has(id)) { b.faces?.dispose(); b.edges?.dispose(); this.defs.delete(id); }
    this.noted = this.app.pick.items.filter((it) => it.def.guides.length || it.def.dims.length);
    this.gl.shadowMap.needsUpdate = true;
    this.sunKey = '';
  }

  /** Triangles of some faces, in world space. */
  _faceMesh(mesh, list) {
    const P = [];
    for (const { item, ids } of list) {
      const { pos, triFace } = item.cache;
      for (let k = 0; k < triFace.length; k++) if (ids.has(triFace[k])) for (let j = 0; j < 3; j++) P.push(...M.pt(item.m, [pos[k * 9 + j * 3], pos[k * 9 + j * 3 + 1], pos[k * 9 + j * 3 + 2]]));
    }
    mesh.geometry.dispose();
    mesh.visible = !!P.length;
    if (!P.length) return;
    mesh.geometry = new THREE.BufferGeometry();
    mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  }

  /** Outline of a group, plus its edges, for showing selection. */
  _kidLines(kid, item, box, edges) {
    const def = this.app.doc.defs.get(kid.def), m = M.mul(item.m, kid.m), b = this.app.doc.defBox(def);
    if (b.empty) return;
    const c = b.corners().map((p) => M.pt(m, p));
    for (const [i, j] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) if (dist(c[i], c[j]) > 1e-9) box.push([c[i], c[j]]);
    const go = (d, T) => {
      for (const e of d.mesh.E.values()) if (!e.hide && !e.soft && edges.length < 20000) edges.push([M.pt(T, d.mesh.pos(e.a)), M.pt(T, d.mesh.pos(e.b))]);
      for (const k of d.kids) if (!k.hide) go(this.app.doc.defs.get(k.def), M.mul(T, k.m));
    };
    go(def, m);
  }

  _selection() {
    const { doc, pick } = this.app, sel = doc.sel, key = [doc.tick, doc.path.join(), this.app.selTick].join('/');
    if (key === this.selKey) return;
    this.selKey = key;
    const item = pick.active, lines = [], box = [], thin = [];
    if (item && !sel.empty) {
      const mesh = item.def.mesh;
      for (const id of sel.edges) { const e = mesh.E.get(id); if (e) lines.push([M.pt(item.m, mesh.pos(e.a)), M.pt(item.m, mesh.pos(e.b))]); }
      for (const id of sel.kids) { const k = item.def.kid(id); if (k) this._kidLines(k, item, box, thin); }
    }
    this._faceMesh(this.selFaces, item && sel.faces.size ? [{ item, ids: sel.faces }] : []);
    lines.push(...this._guides(item));
    this.selLines.set(lines);
    this.boxLines.set([...box, ...thin]);
  }

  /** Draw guides; returns the selected ones so they can be highlighted. */
  _guides(item) {
    const list = [], sel = this.app.doc.sel;
    for (const it of this.app.pick.items) {
      for (const g of it.def.guides) {
        if (!g.d) continue;
        const p = M.pt(it.m, g.p), d = norm(M.dir(it.m, g.d));
        list.push([mad(p, d, -3000), mad(p, d, 3000), it === item && sel.guides.has(g.id)]);
      }
    }
    this.guideLines.set(list.filter((l) => !l[2]));
    return list.filter((l) => l[2]).map(([p, q]) => [p, q]);
  }

  setHover(h) {
    if (!h && !this.hover) return;
    this.hover = h;
    this._faceMesh(this.hoverFaces, h?.faces || []);
    this.hoverLines.set(h?.edges || []);
    this.invalidate();
  }

  /** Highlight a face, edges or group under the pointer. */
  hoverOn(what) {
    if (!what) return this.setHover(null);
    const { doc, pick } = this.app, item = pick.active, edges = [], box = [];
    for (const id of what.edges || []) { const e = item.def.mesh.E.get(id); if (e) edges.push([M.pt(item.m, item.def.mesh.pos(e.a)), M.pt(item.m, item.def.mesh.pos(e.b))]); }
    for (const id of what.kids || []) { const k = item.def.kid(id); if (k) this._kidLines(k, item, box, box); }
    this.setHover({ faces: what.faces?.length ? [{ item, ids: new Set(what.faces) }] : [], edges: [...edges, ...box] });
  }

  _axes() {
    // Long enough to look endless from wherever the camera is.
    const { doc, cam } = this.app, m = doc.toWorld, reach = Math.max(3000, 10 ** Math.ceil(Math.log10(cam.dist * 60)));
    const key = [this.style.axes, doc.path.join(), doc.tick, reach].join('/');
    if (key === this.axesKey) return;
    this.axesKey = key;
    if (!this.style.axes) { this.axes.set([]); this.axesBack.set([]); return; }
    const o = M.pt(m, [0, 0, 0]), ink = [css('--axis-x'), css('--axis-y'), css('--axis-z')];
    this.axes.set(doc.axes.map((d, i) => [o, mad(o, d, reach), ink[i]]));
    this.axesBack.set(doc.axes.map((d, i) => [o, mad(o, d, -reach), ink[i]]));
  }

  // Sun --------------------------------------------------------------------------

  /** Direction towards the sun for a month, hour and place (latitude 40 if none is set). */
  static sunAt(month, hour, geo) {
    const lat = ((geo?.lat ?? 40) * Math.PI) / 180, turn = ((geo?.heading || 0) * Math.PI) / 180, N = (month - 0.5) * 30.4, dec = ((23.44 * Math.PI) / 180) * Math.sin((2 * Math.PI * (284 + N)) / 365);
    const H = ((hour - 12) * 15 * Math.PI) / 180;
    const up = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
    const west = Math.cos(dec) * Math.sin(H), south = Math.sin(lat) * Math.cos(dec) * Math.cos(H) - Math.cos(lat) * Math.sin(dec);
    return norm([south * Math.sin(turn) - west * Math.cos(turn), -west * Math.sin(turn) - south * Math.cos(turn), up]);
  }

  _sun() {
    const st = this.style, on = !!st.shadows, box = this.app.pick.box;
    const geo = this.app.doc.geo, key = [on, st.month, st.hour, this.app.doc.tick, geo?.lat, geo?.heading].join('/');
    if (key === this.sunKey) return;
    this.sunKey = key;
    const d = View.sunAt(st.month, st.hour, geo), day = Math.max(0, Math.min(1, d[2] * 14));
    this.shared.uSunOn.value = on ? 1 : 0;
    this.shared.uDay.value = day;
    this.shared.uSun.value.set(...d);
    this.sun.castShadow = on && day > 0 && !box.empty;
    this.shade.visible = this.sun.castShadow;
    if (!this.sun.castShadow) return;
    const c = box.center, r = Math.max(0.01, box.radius * 1.03), cam = this.sun.shadow.camera;
    this.sun.position.set(...mad(c, d, r * 1.5));
    this.sun.target.position.set(...c);
    this.sun.target.updateMatrixWorld();
    Object.assign(cam, { left: -r, right: r, top: r, bottom: -r, near: r * 0.1, far: r * 1.5 + r + (r * 2.4) / Math.max(0.08, d[2]) });
    cam.updateProjectionMatrix();
    this.sun.shadow.normalBias = r * 0.0022;
    const w = r * (6 + 4 / Math.max(0.08, d[2]));
    this.shade.scale.set(w, w, 1);
    this.shade.position.set(c[0], c[1], 0);
    this.gl.shadowMap.needsUpdate = true;
  }

  // Drawing ------------------------------------------------------------------------

  resize(w, h) {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.gl.setPixelRatio(this.dpr);
    this.gl.setSize(w, h, false);
    this.gl.getDrawingBufferSize(this.res.value);
    for (const m of this.lineMats) {
      m.uniforms.uWidth.value = m.userData.width * this.dpr;
      if (m.userData.dash) m.uniforms.uDash.value.set(...m.userData.dash.map((v) => v * this.dpr));
    }
    for (const f of [this.selFaces, this.hoverFaces]) {
      f.material.uniforms.uPitch.value = 8 * this.dpr;
      f.material.uniforms.uLine.value = f.material.userData.line * this.dpr;
    }
    this.app.cam.resize(w, h);
    this.invalidate();
  }

  invalidate() {
    if (this._queued) return;
    this._queued = true;
    requestAnimationFrame(() => { this._queued = false; this.render(); });
  }

  _camera() {
    const { cam, pick } = this.app, box = new Box().add([0, 0, 0]), b = pick.box;
    if (!b.empty) box.add(b.min).add(b.max);
    const c = cam.ortho ? this.flat : this.persp, r = box.radius + cam.dist, away = dist(cam.eye, box.center);
    if (cam.ortho) {
      const hw = this.w / 2 / cam.scale, hh = this.h / 2 / cam.scale, D = away + r * 2;
      Object.assign(c, { left: -hw, right: hw, top: hh, bottom: -hh, near: -D, far: D });
    } else {
      // As close as the nearest thing allows, to keep depth precise.
      let d2 = 0;
      for (let i = 0; i < 3; i++) d2 += Math.max(0, b.min[i] - cam.eye[i], cam.eye[i] - b.max[i]) ** 2;
      const nearest = b.empty ? cam.dist : Math.sqrt(d2);
      const far = Math.max(away + r * 2, cam.dist * 120);
      const near = Math.max(far * 4e-6, Math.min(nearest * 0.6, cam.dist * 0.25), cam.dist * 0.0015);
      Object.assign(c, { fov: (cam.fov * 180) / Math.PI, aspect: this.w / this.h, near, far });
      this.near.value = near * 1.01;
    }
    c.updateProjectionMatrix();
    this.px.value = (cam.ortho ? cam.scale : cam.k) * this.gl.getPixelRatio();
    const { right: R, up: U, fwd: F, eye: E } = cam;
    c.matrix.set(R[0], U[0], -F[0], E[0], R[1], U[1], -F[1], E[1], R[2], U[2], -F[2], E[2], 0, 0, 0, 1);
    c.matrixWorldNeedsUpdate = true;
    const u = this.mat.uniforms, th = Math.tan(cam.fov / 2);
    u.uEye.value.set(...E);
    u.uR.value.set(...R);
    u.uU.value.set(...U);
    u.uF.value.set(...F);
    u.uOrtho.value = cam.ortho ? 1 : 0;
    if (cam.ortho) u.uTan.value.set(this.w / 2 / cam.scale, this.h / 2 / cam.scale);
    else u.uTan.value.set((th * this.w) / this.h, th);
    return c;
  }

  render() {
    if (!this.w) return;
    const st = this.style, wide = st.profiles ? 2.1 : 1.15, reach = st.extend ? 5 : 0;
    this._sync();
    this._selection();
    this._axes();
    this._sun();
    this._placeNumbers();
    this.shared.uMode.value = { textured: 0, shaded: 1, plain: 2, hidden: 3, wire: 0 }[st.faces];
    this.mat.uniforms.uSteps.value = rulerSteps(this.app.settings.unit);
    this.mat.uniforms.uGrid.value = st.grid ? 1 : 0;
    for (const m of [this.edgeMat, this.edgeGhost, this.backMat]) { m.uniforms.uProfile.value = (m === this.backMat ? 1.15 : wide) * this.dpr; m.uniforms.uReach.value = m === this.edgeMat ? reach * this.dpr : 0; }
    this.gl.render(this.scene, this._camera());
    this._overlay();
  }

  _overlay() {
    const { over, app } = this;
    over.begin(this.w, this.h, this.dpr);
    for (const it of this.noted || []) {
      for (const g of it.def.guides) if (!g.d) over.mark(M.pt(it.m, g.p), 'guide', css('--vp-guide'));
      for (const d of it.def.dims) this._dim(it, d, it.active && app.doc.sel.dims.has(d.id));
    }
    app.tool?.draw(over);
  }

  /** Where a dimension's lines and label go. */
  dimParts(it, d) {
    const a = M.pt(it.m, d.a), b = M.pt(it.m, d.b), off = M.dir(it.m, d.off), len = dist(a, b);
    return { a, b, off, p: add(a, off), q: add(b, off), len, mid: add(lerp(a, b, 0.5), off) };
  }

  _dim(it, d, on) {
    const { over, app } = this, D = this.dimParts(it, d), ink = on ? over.theme.pick : over.theme.text;
    if (!app.pick.clear(D.mid)) return;
    const o = norm(D.off), px = app.cam.pixel(D.mid), gap = mul(o, px * 4), past = mul(o, px * 6);
    over.line(add(D.a, gap), add(D.p, past), { ink, width: 1 });
    over.line(add(D.b, gap), add(D.q, past), { ink, width: 1 });
    over.line(D.p, D.q, { ink, width: 1.2 });
    over.tick(D.p, D.q, ink);
    over.tick(D.q, D.p, ink);
    const s = app.cam.project(D.mid);
    if (s[2] > 0) over.label(s[0], s[1], formatLength(D.len, app.settings.unit), { ink });
  }

  /** The current view as a PNG data URL, without selection or tool graphics. */
  picture(scale = 2) {
    const was = this.dpr, hidden = [this.selLines, this.boxLines, this.hoverLines].map((l) => [l.mesh, l.mesh.visible]).concat([[this.selFaces, this.selFaces.visible], [this.hoverFaces, this.hoverFaces.visible]]);
    this.render();
    for (const [m] of hidden) m.visible = false;
    this.gl.setPixelRatio(scale);
    this.gl.setSize(this.w, this.h, false);
    this.gl.getDrawingBufferSize(this.res.value);
    for (const m of this.lineMats) m.uniforms.uWidth.value = m.userData.width * scale;
    this.edgeMat.uniforms.uProfile.value *= scale / was;
    this.gl.render(this.scene, this._camera());
    const url = this.canvas.toDataURL('image/png');
    for (const [m, v] of hidden) m.visible = v;
    this.resize(this.w, this.h);
    return url;
  }
}
export { KIND, sub, dot };
