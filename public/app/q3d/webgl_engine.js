/**
 * public/app/q3d/webgl_engine.js — Zero-dependency hardware-accelerated WebGL2/WebGL1
 * dual-shader 3D engine (Dynamic GPU Particle Shader + Lit Fresnel/Phong 3D Mesh Shader)
 * paired with a high-DPI 2D Canvas 3D HUD overlay & automatic software fallback.
 */

export class Camera3D {
  constructor() {
    this.yaw = 0.62;
    this.pitch = 0.36;
    this.distance = 8.4;
    this.target = [0, 0, 0];
    this.fov = 46;
    this.goal = null;
  }

  setPreset(yaw, pitch, distance, target = [0, 0, 0]) {
    this.goal = { yaw, pitch, distance, target: [...target] };
  }

  stepLerp(dt) {
    if (!this.goal) return;
    const k = Math.min(1, dt * 6.5);
    this.yaw += (this.goal.yaw - this.yaw) * k;
    this.pitch += (this.goal.pitch - this.pitch) * k;
    this.distance += (this.goal.distance - this.distance) * k;
    for (let i = 0; i < 3; i++) this.target[i] += (this.goal.target[i] - this.target[i]) * k;
    const err = Math.abs(this.goal.yaw - this.yaw) + Math.abs(this.goal.pitch - this.pitch)
      + Math.abs(this.goal.distance - this.distance)
      + Math.abs(this.goal.target[0] - this.target[0]) + Math.abs(this.goal.target[1] - this.target[1]) + Math.abs(this.goal.target[2] - this.target[2]);
    if (err < 0.004) this.goal = null;
  }

  basis() {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const eye = [
      this.target[0] + this.distance * cp * sy,
      this.target[1] + this.distance * sp,
      this.target[2] + this.distance * cp * cy,
    ];
    const fx = this.target[0] - eye[0], fy = this.target[1] - eye[1], fz = this.target[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const f = [fx / fl, fy / fl, fz / fl];
    const rx = -f[2], ry = 0, rz = f[0];
    const rl = Math.hypot(rx, ry, rz) || 1;
    const r = [rx / rl, ry / rl, rz / rl];
    const u = [
      r[1] * f[2] - r[2] * f[1],
      r[2] * f[0] - r[0] * f[2],
      r[0] * f[1] - r[1] * f[0],
    ];
    return { eye, f, r, u };
  }

  viewProjMatrix(aspect) {
    const { eye, f, r, u } = this.basis();
    const near = 0.08, far = 200;
    const t = 1 / Math.tan((this.fov * Math.PI) / 360);
    const vx = -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]);
    const vy = -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]);
    const vz = (f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2]);
    const V = [
      r[0], u[0], -f[0], 0,
      r[1], u[1], -f[1], 0,
      r[2], u[2], -f[2], 0,
      vx, vy, vz, 1,
    ];
    const nf = 1 / (near - far);
    const P = [
      t / Math.max(0.2, aspect), 0, 0, 0,
      0, t, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ];
    return { mvp: mulMat4(P, V), eye };
  }

  project(x, y, z, w, h) {
    const { eye, f, r, u } = this.basis();
    const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2];
    const cx = dx * r[0] + dy * r[1] + dz * r[2];
    const cy = dx * u[0] + dy * u[1] + dz * u[2];
    const cz = dx * f[0] + dy * f[1] + dz * f[2];
    if (cz <= 0.08) return null;
    const scale = (h * 0.5) / Math.tan((this.fov * Math.PI) / 360);
    const inv = scale / cz;
    return { x: w * 0.5 + cx * inv, y: h * 0.5 - cy * inv, z: cz, scale: inv };
  }
}

function mulMat4(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

// ── GPU Shader 1: Live Animated Quantum Probability-Current Particle Cloud ────
const VS_PARTICLE = `
attribute vec3 aPos;
attribute vec3 aPos2;
attribute vec4 aCol;
attribute vec2 aMeta; // x = size, y = per-particle phase seed
uniform mat4 uMVP;
uniform float uTime;
uniform float uPointScale;
uniform float uJitter;
uniform float uFlow;
uniform float uMorph;
uniform float uPulse;
varying vec4 vCol;
varying float vShimmer;
void main() {
  vec3 p = mix(aPos, aPos2, uMorph);
  // Quantum probability-current swirl around vertical Z/Y axis (faster near core)
  float rXZ = length(p.xz);
  float ang = uTime * uFlow / (0.55 + rXZ * 0.85);
  float ca = cos(ang), sa = sin(ang);
  p = vec3(p.x * ca - p.z * sa, p.y, p.x * sa + p.z * ca);

  // Live 3D thermal Brownian turbulence + quantum breathing
  float ph = aMeta.y;
  float freq = 2.4 + fract(ph * 13.7) * 5.2;
  vec3 turb = vec3(
    sin(uTime * freq + ph * 6.283),
    cos(uTime * (freq * 0.87) + ph * 11.3),
    sin(uTime * (freq * 1.13) + ph * 17.9)
  ) * uJitter;
  float breathe = 1.0 + uPulse * 0.14 * sin(uTime * 6.0 - rXZ * 2.5);
  p = p * breathe + turb;

  vec4 clip = uMVP * vec4(p, 1.0);
  gl_Position = clip;
  float dist = max(0.35, clip.w);
  float sh = 0.78 + 0.22 * sin(uTime * 3.8 + ph * 29.0);
  gl_PointSize = clamp(aMeta.x * sh * uPointScale / dist, 1.5, 46.0);
  vCol = aCol;
  vShimmer = sh;
}`;

const FS_PARTICLE = `
precision mediump float;
varying vec4 vCol;
varying float vShimmer;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float halo = exp(-r2 * 13.5);
  float core = exp(-r2 * 48.0);
  vec3 rgb = vCol.rgb * (0.9 + 0.35 * core) + vec3(0.28) * core;
  gl_FragColor = vec4(rgb, vCol.a * halo * vShimmer);
}`;

// ── GPU Shader 2: Lit 3D Fresnel Glass / Isosurface Triangle Mesh Shader ──────
const VS_MESH = `
attribute vec3 aPos;
attribute vec3 aNorm;
attribute vec4 aCol;
uniform mat4 uMVP;
uniform float uTime;
uniform float uPulse;
uniform float uSwirl;
varying vec3 vPos;
varying vec3 vNorm;
varying vec4 vCol;
void main() {
  float ang = uTime * uSwirl;
  float ca = cos(ang), sa = sin(ang);
  vec3 p = vec3(aPos.x * ca - aPos.z * sa, aPos.y, aPos.x * sa + aPos.z * ca);
  vec3 n = normalize(vec3(aNorm.x * ca - aNorm.z * sa, aNorm.y, aNorm.x * sa + aNorm.z * ca));
  float breath = 1.0 + (abs(uSwirl) > 0.001 ? 0.025 * sin(uTime * 2.4 + p.y * 2.0) : 0.0) + uPulse * 0.06;
  p *= breath;
  vPos = p;
  vNorm = n;
  vCol = aCol;
  gl_Position = uMVP * vec4(p, 1.0);
}`;

const FS_MESH = `
precision mediump float;
uniform vec3 uEye;
uniform float uFresnel;
varying vec3 vPos;
varying vec3 vNorm;
varying vec4 vCol;
void main() {
  vec3 N = normalize(vNorm);
  vec3 V = normalize(uEye - vPos);
  vec3 L = normalize(vec3(0.55, 0.85, 0.65));
  float ndl = abs(dot(N, L));
  float fres = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.1);
  vec3 H = normalize(L + V);
  float spec = pow(max(0.0, abs(dot(N, H))), 24.0) * 0.45;
  vec3 rgb = vCol.rgb * (0.42 + 0.58 * ndl) + vCol.rgb * fres * 0.95 + vec3(spec);
  float alpha = clamp(vCol.a * (1.0 - uFresnel * 0.58 + fres * uFresnel * 1.15), 0.08, 0.92);
  gl_FragColor = vec4(rgb, alpha);
}`;

/**
 * Procedural 3D Spherical Harmonic Glass/Isosurface Mesh Builder:
 * Evaluates r(theta, phi) = |Y_l^m(theta, phi)| on a smooth UV sphere grid with exact normals
 * and +/- phase vertex colors (just like Quantum Atom 2.0 Ultra & Classic 3dz^2!).
 */
export function buildSphericalHarmonicMesh(evalY, scale = 2.6, dark = true, cutaway = false) {
  const segT = 40, segP = 56;
  const grid = [];
  for (let it = 0; it <= segT; it++) {
    const theta = (it / segT) * Math.PI;
    const st = Math.sin(theta), ct = Math.cos(theta);
    const row = [];
    for (let ip = 0; ip <= segP; ip++) {
      const phi = (ip / segP) * Math.PI * 2;
      const val = evalY(theta, phi);
      const r = Math.min(3.4, Math.abs(val) * scale);
      const x = r * st * Math.cos(phi);
      const y = r * ct;
      const z = r * st * Math.sin(phi);
      row.push({ x, y, z, sign: val >= 0 ? 1 : -1, cut: cutaway && x > 0 && z > 0 });
    }
    grid.push(row);
  }
  const verts = [];
  const pushTri = (a, b, c) => {
    if (a.cut || b.cut || c.cut) return;
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const pos = a.sign > 0;
    const rC = pos ? (dark ? 0.14 : 0.04) : (dark ? 0.95 : 0.78);
    const gC = pos ? (dark ? 0.82 : 0.48) : (dark ? 0.30 : 0.16);
    const bC = pos ? (dark ? 0.98 : 0.80) : (dark ? 0.58 : 0.48);
    const aC = dark ? 0.56 : 0.48;
    for (const p of [a, b, c]) {
      verts.push(p.x, p.y, p.z, nx, ny, nz, rC, gC, bC, aC);
    }
  };
  for (let it = 0; it < segT; it++) {
    for (let ip = 0; ip < segP; ip++) {
      const a = grid[it][ip], b = grid[it + 1][ip], c = grid[it + 1][ip + 1], d = grid[it][ip + 1];
      pushTri(a, b, c);
      pushTri(a, c, d);
    }
  }
  return { data: new Float32Array(verts), count: verts.length / 10 };
}

/**
 * Procedural 3D Wigner Quasi-Probability Relief Surface Mesh Builder W(x, p):
 * Positive quantum probability ridges glow cyan-gold; NEGATIVE non-classical quantum
 * interference pockets glow vivid crimson-magenta!
 */
export function buildWignerMesh(wigner, dark = true) {
  const { grid, size, range } = wigner;
  const step = (2 * range) / (size - 1);
  const scaleXY = 3.1 / range;
  const scaleH = 7.2;
  const verts = [];

  const ptAt = (ix, iy) => {
    const w = grid[iy * size + ix];
    const x = (-range + ix * step) * scaleXY;
    const z = (-range + iy * step) * scaleXY;
    const y = w * scaleH;
    return { x, y, z, w };
  };

  const colorFor = (w) => {
    if (w < -0.008) {
      const mag = Math.min(1, Math.abs(w) * 4.5);
      return [0.96, 0.14 + 0.12 * (1 - mag), 0.36 + 0.20 * mag, 0.88]; // Glowing crimson negative valley!
    }
    const mag = Math.min(1, Math.max(0, w) * 3.6);
    if (dark) return [0.10 + 0.82 * mag * mag, 0.58 + 0.38 * mag, 0.96 - 0.35 * mag * mag, 0.42 + 0.46 * mag];
    return [0.02 + 0.25 * mag, 0.42 + 0.35 * mag, 0.78 + 0.16 * mag, 0.45 + 0.45 * mag];
  };

  const pushTri = (a, b, c) => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    for (const p of [a, b, c]) {
      const col = colorFor(p.w);
      verts.push(p.x, p.y, p.z, nx, ny, nz, col[0], col[1], col[2], col[3]);
    }
  };

  for (let iy = 0; iy < size - 1; iy++) {
    for (let ix = 0; ix < size - 1; ix++) {
      const a = ptAt(ix, iy), b = ptAt(ix + 1, iy), c = ptAt(ix + 1, iy + 1), d = ptAt(ix, iy + 1);
      pushTri(a, b, c);
      pushTri(a, c, d);
    }
  }
  return { data: new Float32Array(verts), count: verts.length / 10 };
}

/** Perceptual cyclic phase color [r,g,b] for quantum phase phi in [-pi, pi] (Falstad/QuTiP palette). */
export function phaseToRgb01(phi, dark = true) {
  const h = ((phi / (2 * Math.PI)) % 1 + 1) % 1; // 0..1
  const s = dark ? 0.86 : 0.78;
  const l = dark ? 0.60 : 0.46;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  // Offset hue so phase 0 = luminous cyan (0.52), pi/2 = indigo, pi = crimson-magenta, -pi/2 = amber-gold
  const hr = (h + 0.52) % 1;
  return [hue2rgb(hr + 1 / 3), hue2rgb(hr), hue2rgb(hr - 1 / 3)];
}

/**
 * Procedural WebGL2 Fresnel Glass Bloch Sphere Mesh Builder (for Hardware Calibration 3D).
 */
export function buildBlochGlassMesh(radius = 2.25, dark = true) {
  const segT = 28, segP = 42;
  const grid = [];
  for (let it = 0; it <= segT; it++) {
    const th = (it / segT) * Math.PI;
    const st = Math.sin(th), ct = Math.cos(th);
    const row = [];
    for (let ip = 0; ip <= segP; ip++) {
      const ph = (ip / segP) * Math.PI * 2;
      const nx = st * Math.cos(ph), ny = ct, nz = st * Math.sin(ph);
      row.push({ x: nx * radius, y: ny * radius, z: nz * radius, nx, ny, nz });
    }
    grid.push(row);
  }
  const verts = [];
  const pushTri = (a, b, c) => {
    for (const p of [a, b, c]) {
      const pole = 0.5 + 0.5 * p.ny; // 1 at |0> north, 0 at |1> south
      const rC = dark ? (0.12 + 0.16 * (1 - pole)) : (0.04 + 0.18 * (1 - pole));
      const gC = dark ? (0.58 + 0.22 * pole) : (0.42 + 0.20 * pole);
      const bC = dark ? (0.92) : (0.78);
      verts.push(p.x, p.y, p.z, p.nx, p.ny, p.nz, rC, gC, bC, dark ? 0.22 : 0.20);
    }
  };
  for (let it = 0; it < segT; it++) {
    for (let ip = 0; ip < segP; ip++) {
      pushTri(grid[it][ip], grid[it + 1][ip], grid[it + 1][ip + 1]);
      pushTri(grid[it][ip], grid[it + 1][ip + 1], grid[it][ip + 1]);
    }
  }
  return { data: new Float32Array(verts), count: verts.length / 10 };
}

/**
 * Procedural WebGL2 3D TDSE Scene Mesh:
 * Combines (1) Solid extruded translucent amber Potential Barrier/Well V(x),
 * (2) Glossy 3D phase-colored Probability Density Ribbon |psi(x,t)|^2, and
 * (3) Subtle translucent horizontal Mean Energy plane E = <H>.
 */
export function buildTDSEBarrierAndRibbonMesh(solver, energyMean = 4.0, dark = true) {
  const N = solver.N;
  const xScale = 4.4 / (solver.L / 2);
  const yBase = -1.35;
  const vScale = 0.30;
  const pScale = 3.6;
  const verts = [];

  const pushQuad = (a, b, c, d, col) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    for (const p of [a, b, c, a, c, d]) {
      verts.push(p[0], p[1], p[2], nx, ny, nz, col[0], col[1], col[2], col[3]);
    }
  };

  // 1. Solid 3D Extruded Potential Landscape V(x) (z in [-1.05, +1.05])
  const zB = 1.05;
  const bColTop = dark ? [0.96, 0.62, 0.18, 0.50] : [0.85, 0.44, 0.08, 0.46];
  const bColSide = dark ? [0.92, 0.50, 0.14, 0.32] : [0.82, 0.38, 0.06, 0.28];
  for (let i = 6; i < N - 7; i++) {
    const x0 = solver.x[i] * xScale, x1 = solver.x[i + 1] * xScale;
    const h0 = Math.min(2.55, solver.V[i] * vScale);
    const h1 = Math.min(2.55, solver.V[i + 1] * vScale);
    if (h0 < 0.03 && h1 < 0.03) continue;
    const y0 = yBase + h0, y1 = yBase + h1;
    // Top roof
    pushQuad([x0, y0, -zB], [x1, y1, -zB], [x1, y1, zB], [x0, y0, zB], bColTop);
    // Front & Back crystal faces
    pushQuad([x0, yBase, zB], [x1, yBase, zB], [x1, y1, zB], [x0, y0, zB], bColSide);
    pushQuad([x1, yBase, -zB], [x0, yBase, -zB], [x0, y0, -zB], [x1, y1, -zB], bColSide);
    // Vertical cliff walls where V(x) jumps abruptly
    if (Math.abs(h1 - h0) > 0.25) {
      const xc = h1 > h0 ? x1 : x0;
      const yLo = yBase + Math.min(h0, h1), yHi = yBase + Math.max(h0, h1);
      pushQuad([xc, yLo, -zB], [xc, yLo, zB], [xc, yHi, zB], [xc, yHi, -zB], bColTop);
    }
  }

  // 2. Translucent Horizontal Mean Energy Reference Sheet E = <H>
  const yE = yBase + Math.min(2.45, Math.max(0.15, energyMean * vScale));
  const eCol = dark ? [0.15, 0.85, 0.96, 0.14] : [0.02, 0.52, 0.78, 0.13];
  pushQuad([-4.0, yE, -0.95], [4.0, yE, -0.95], [4.0, yE, 0.95], [-4.0, yE, 0.95], eCol);

  // 3. Glossy Phase-Colored 3D Probability Ribbon |psi(x,t)|^2 (z in [-0.48, +0.48])
  const zR = 0.48;
  for (let i = 6; i < N - 7; i++) {
    const x0 = solver.x[i] * xScale, x1 = solver.x[i + 1] * xScale;
    const p0 = solver.re[i] * solver.re[i] + solver.im[i] * solver.im[i];
    const p1 = solver.re[i + 1] * solver.re[i + 1] + solver.im[i + 1] * solver.im[i + 1];
    if (p0 < 0.002 && p1 < 0.002) continue;
    const y0 = yBase + Math.min(2.65, p0 * pScale);
    const y1 = yBase + Math.min(2.65, p1 * pScale);
    const ph = Math.atan2(solver.im[i] + solver.im[i + 1], solver.re[i] + solver.re[i + 1]);
    const rgb = phaseToRgb01(ph, dark);
    const topCol = [rgb[0], rgb[1], rgb[2], 0.86];
    const sideCol = [rgb[0], rgb[1], rgb[2], 0.56];
    pushQuad([x0, y0, -zR], [x1, y1, -zR], [x1, y1, zR], [x0, y0, zR], topCol);
    pushQuad([x0, yBase, zR], [x1, yBase, zR], [x1, y1, zR], [x0, y0, zR], sideCol);
    pushQuad([x1, yBase, -zR], [x0, yBase, -zR], [x0, y0, -zR], [x1, y1, -zR], sideCol);
  }

  return { data: new Float32Array(verts), count: verts.length / 10 };
}

/**
 * Procedural WebGL2 3D Space-Time Quantum Carpet / Waterfall Surface |psi(x,t)|^2:
 * x = Position, z = Elapsed Time t, y = |psi(x,t)|^2, Vertex Color = Quantum Phase arg(psi).
 */
export function buildTDSESpacetimeMesh(solver, dark = true) {
  const hist = solver.history || [];
  if (hist.length < 2) return { data: new Float32Array(0), count: 0 };
  const N = solver.N;
  const xStep = 2; // 64 spatial columns for crisp 60fps updates
  const cols = Math.floor((N - 12) / xStep);
  const rows = hist.length;
  const xScale = 4.0 / (solver.L / 2);
  const yBase = -1.25;
  const pScale = 3.2;
  const verts = [];

  const pt = (r, c) => {
    const idx = 6 + c * xStep;
    const sl = hist[r];
    const x = solver.x[idx] * xScale;
    const z = -2.4 + (r / Math.max(1, rows - 1)) * 4.8;
    const p = sl.prob[idx];
    const y = yBase + Math.min(2.6, p * pScale);
    const rgb = phaseToRgb01(sl.phase[idx], dark);
    const a = 0.25 + Math.min(0.68, p * 1.4);
    return { x, y, z, col: [rgb[0], rgb[1], rgb[2], a] };
  };

  const pushTri = (a, b, c) => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    for (const p of [a, b, c]) {
      verts.push(p.x, p.y, p.z, nx, ny, nz, p.col[0], p.col[1], p.col[2], p.col[3]);
    }
  };

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = pt(r, c), b = pt(r, c + 1), cc = pt(r + 1, c + 1), d = pt(r + 1, c);
      pushTri(a, b, cc);
      pushTri(a, cc, d);
    }
  }
  return { data: new Float32Array(verts), count: verts.length / 10 };
}

export class Stage3D {
  constructor(hostEl) {
    this.host = hostEl;
    this.camera = new Camera3D();
    this.width = 800;
    this.height = 500;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.backdrop = 'auto';

    this.glCanvas = document.createElement('canvas');
    this.glCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none';
    this.hudCanvas = document.createElement('canvas');
    this.hudCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none';
    hostEl.append(this.glCanvas, this.hudCanvas);

    this.ctx2d = this.hudCanvas.getContext('2d');
    this.gl = this._initGL();
    this.hasWebGL = Boolean(this.gl);
    this._pointCount = 0;
    this._cpuPoints = null;
    this._meshCount = 0;

    this._bindPointers();
    this.resize();
  }

  _initGL() {
    let gl = null;
    try {
      gl = this.glCanvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: false })
        || this.glCanvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false });
    } catch { return null; }
    if (!gl) return null;

    const buildProg = (vsSrc, fsSrc) => {
      const comp = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
        return sh;
      };
      const vs = comp(gl.VERTEX_SHADER, vsSrc);
      const fs = comp(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      const p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
      return p;
    };

    const partProg = buildProg(VS_PARTICLE, FS_PARTICLE);
    const meshProg = buildProg(VS_MESH, FS_MESH);
    if (!partProg || !meshProg) return null;

    this._partProg = partProg;
    this._pLoc = {
      pos: gl.getAttribLocation(partProg, 'aPos'),
      pos2: gl.getAttribLocation(partProg, 'aPos2'),
      col: gl.getAttribLocation(partProg, 'aCol'),
      meta: gl.getAttribLocation(partProg, 'aMeta'),
      mvp: gl.getUniformLocation(partProg, 'uMVP'),
      time: gl.getUniformLocation(partProg, 'uTime'),
      scale: gl.getUniformLocation(partProg, 'uPointScale'),
      jitter: gl.getUniformLocation(partProg, 'uJitter'),
      flow: gl.getUniformLocation(partProg, 'uFlow'),
      morph: gl.getUniformLocation(partProg, 'uMorph'),
      pulse: gl.getUniformLocation(partProg, 'uPulse'),
    };
    this._pVbo = gl.createBuffer();

    this._meshProg = meshProg;
    this._mLoc = {
      pos: gl.getAttribLocation(meshProg, 'aPos'),
      norm: gl.getAttribLocation(meshProg, 'aNorm'),
      col: gl.getAttribLocation(meshProg, 'aCol'),
      mvp: gl.getUniformLocation(meshProg, 'uMVP'),
      eye: gl.getUniformLocation(meshProg, 'uEye'),
      time: gl.getUniformLocation(meshProg, 'uTime'),
      pulse: gl.getUniformLocation(meshProg, 'uPulse'),
      swirl: gl.getUniformLocation(meshProg, 'uSwirl'),
      fresnel: gl.getUniformLocation(meshProg, 'uFresnel'),
    };
    this._mVbo = gl.createBuffer();
    gl.enable(gl.BLEND);
    return gl;
  }

  _bindPointers() {
    let dragging = false, mode = 'orbit', downX = 0, downY = 0, lx = 0, ly = 0, moved = 0, downBtn = 0;
    const el = this.hudCanvas;
    const relPos = (e) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const onDown = (e) => {
      dragging = true;
      downBtn = e.button;
      mode = (e.shiftKey || e.button === 2) ? 'pan' : 'orbit';
      downX = lx = e.clientX; downY = ly = e.clientY;
      moved = 0;
      el.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e) => {
      if (!dragging) {
        if (this.onHover) {
          const [rx, ry] = relPos(e);
          el.style.cursor = this.onHover(rx, ry) ? 'pointer' : 'grab';
        }
        return;
      }
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY;
      moved += Math.hypot(dx, dy);
      if (moved < 4) return;
      this.camera.goal = null;
      el.style.cursor = 'grabbing';
      if (mode === 'orbit') {
        this.camera.yaw -= dx * 0.008;
        this.camera.pitch = Math.max(-1.42, Math.min(1.42, this.camera.pitch + dy * 0.008));
      } else {
        const { r, u } = this.camera.basis();
        const s = this.camera.distance * 0.0018;
        for (let i = 0; i < 3; i++) this.camera.target[i] += (-dx * r[i] + dy * u[i]) * s;
      }
    };
    const onUp = (e) => {
      if (!dragging) return;
      dragging = false;
      el.style.cursor = 'grab';
      if (moved < 6 && this.onPick) {
        const [rx, ry] = relPos(e);
        this.onPick(rx, ry, downBtn, e.shiftKey);
      }
    };
    const onWheel = (e) => {
      e.preventDefault();
      this.camera.goal = null;
      const f = Math.exp(e.deltaY * 0.0011);
      this.camera.distance = Math.max(1.2, Math.min(36, this.camera.distance * f));
    };
    const onCtx = (e) => e.preventDefault();

    el.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('contextmenu', onCtx);
    this._unbind = () => {
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onCtx);
    };
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    this.width = Math.max(300, Math.round(r.width));
    this.height = Math.max(260, Math.round(r.height));
    const pw = Math.round(this.width * this.dpr);
    const ph = Math.round(this.height * this.dpr);
    if (this.glCanvas.width !== pw || this.glCanvas.height !== ph) {
      this.glCanvas.width = pw; this.glCanvas.height = ph;
    }
    if (this.hudCanvas.width !== pw || this.hudCanvas.height !== ph) {
      this.hudCanvas.width = pw; this.hudCanvas.height = ph;
    }
    if (this.gl) this.gl.viewport(0, 0, pw, ph);
  }

  isDarkTheme() {
    if (this.backdrop === 'dark') return true;
    if (this.backdrop === 'light') return false;
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  palette() {
    const dark = this.isDarkTheme();
    const cs = getComputedStyle(document.documentElement);
    return {
      dark,
      bgTop: dark ? '#060e1d' : '#f2f7fc',
      bgBot: dark ? '#030812' : '#e6f0f8',
      grid: dark ? 'rgba(148,184,218,0.14)' : 'rgba(15,52,96,0.11)',
      axis: dark ? 'rgba(165,200,232,0.45)' : 'rgba(20,55,95,0.42)',
      text: dark ? '#e6f1f8' : '#102438',
      muted: dark ? '#8ba8c4' : '#53687e',
      primary: cs.getPropertyValue('--primary').trim() || (dark ? '#22d3ee' : '#0369a1'),
      purple: cs.getPropertyValue('--purple').trim() || (dark ? '#a98be0' : '#7849b8'),
      teal: cs.getPropertyValue('--teal').trim() || (dark ? '#3cb5ab' : '#04867d'),
      pink: cs.getPropertyValue('--pink').trim() || (dark ? '#db8cbf' : '#b45091'),
      warning: cs.getPropertyValue('--warning').trim() || (dark ? '#e38a54' : '#ad4517'),
      success: cs.getPropertyValue('--success').trim() || (dark ? '#55b17a' : '#277c43'),
      danger: cs.getPropertyValue('--danger').trim() || (dark ? '#e65b77' : '#c82d4c'),
    };
  }

  /**
   * Upload dynamic particle cloud (12 floats/particle: x,y,z, x2,y2,z2, r,g,b,a, size, phase).
   * Also accepts legacy 8-float stride seamlessly by upgrading automatically.
   */
  setParticles(packed, count, strideFloats = 12) {
    let buf = packed;
    if (strideFloats === 8 && count > 0) {
      buf = new Float32Array(count * 12);
      for (let i = 0; i < count; i++) {
        const s = i * 8, d = i * 12;
        buf[d] = packed[s]; buf[d + 1] = packed[s + 1]; buf[d + 2] = packed[s + 2];
        buf[d + 3] = packed[s]; buf[d + 4] = packed[s + 1]; buf[d + 5] = packed[s + 2];
        buf[d + 6] = packed[s + 3]; buf[d + 7] = packed[s + 4]; buf[d + 8] = packed[s + 5]; buf[d + 9] = packed[s + 6];
        buf[d + 10] = packed[s + 7]; buf[d + 11] = ((i * 0.6180339) % 1);
      }
    }
    this._pointCount = count;
    this._cpuPoints = buf;
    if (this.gl && count > 0) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this._pVbo);
      gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW);
    }
  }

  /** Upload lit 3D Fresnel triangle mesh (10 floats/vert: x,y,z, nx,ny,nz, r,g,b,a). */
  setMesh(data, count) {
    this._meshCount = count;
    if (this.gl && count > 0) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this._mVbo);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }
  }

  clearParticles() {
    this._pointCount = 0;
    this._cpuPoints = null;
  }

  clearMesh() {
    this._meshCount = 0;
  }

  beginFrame(opts = {}) {
    const {
      pointScale = 68, time = 0, jitter = 0.02, flow = 0.45,
      morph = 0, pulse = 0, fresnel = 0.85, meshSwirl = 0.25,
    } = typeof opts === 'number' ? { pointScale: opts } : opts;
    const pal = this.palette();
    const g = this.ctx2d;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.width, this.height);

    if (this.gl) {
      const gl = this.gl;
      if (pal.dark) gl.clearColor(0.024, 0.055, 0.114, 1.0);
      else gl.clearColor(0.945, 0.968, 0.988, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const { mvp, eye } = this.camera.viewProjMatrix(this.width / this.height);

      // 1. Draw translucent Fresnel 3D Mesh if uploaded
      if (this._meshCount > 0) {
        gl.useProgram(this._meshProg);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._mVbo);
        const st = 10 * 4;
        gl.enableVertexAttribArray(this._mLoc.pos);
        gl.vertexAttribPointer(this._mLoc.pos, 3, gl.FLOAT, false, st, 0);
        gl.enableVertexAttribArray(this._mLoc.norm);
        gl.vertexAttribPointer(this._mLoc.norm, 3, gl.FLOAT, false, st, 12);
        gl.enableVertexAttribArray(this._mLoc.col);
        gl.vertexAttribPointer(this._mLoc.col, 4, gl.FLOAT, false, st, 24);
        gl.uniformMatrix4fv(this._mLoc.mvp, false, mvp);
        gl.uniform3f(this._mLoc.eye, eye[0], eye[1], eye[2]);
        gl.uniform1f(this._mLoc.time, time);
        gl.uniform1f(this._mLoc.pulse, pulse);
        gl.uniform1f(this._mLoc.swirl, meshSwirl);
        gl.uniform1f(this._mLoc.fresnel, fresnel);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, this._meshCount);
      }

      // 2. Draw Dynamic GPU Particle Cloud
      if (this._pointCount > 0) {
        gl.useProgram(this._partProg);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._pVbo);
        const st = 12 * 4;
        gl.enableVertexAttribArray(this._pLoc.pos);
        gl.vertexAttribPointer(this._pLoc.pos, 3, gl.FLOAT, false, st, 0);
        gl.enableVertexAttribArray(this._pLoc.pos2);
        gl.vertexAttribPointer(this._pLoc.pos2, 3, gl.FLOAT, false, st, 12);
        gl.enableVertexAttribArray(this._pLoc.col);
        gl.vertexAttribPointer(this._pLoc.col, 4, gl.FLOAT, false, st, 24);
        gl.enableVertexAttribArray(this._pLoc.meta);
        gl.vertexAttribPointer(this._pLoc.meta, 2, gl.FLOAT, false, st, 40);
        gl.uniformMatrix4fv(this._pLoc.mvp, false, mvp);
        gl.uniform1f(this._pLoc.time, time);
        gl.uniform1f(this._pLoc.scale, pointScale * this.dpr);
        gl.uniform1f(this._pLoc.jitter, jitter);
        gl.uniform1f(this._pLoc.flow, flow);
        gl.uniform1f(this._pLoc.morph, morph);
        gl.uniform1f(this._pLoc.pulse, pulse);
        if (pal.dark) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.POINTS, 0, this._pointCount);
      }
    } else {
      // Animated Software 3D Fallback
      const grad = g.createLinearGradient(0, 0, 0, this.height);
      grad.addColorStop(0, pal.bgTop);
      grad.addColorStop(1, pal.bgBot);
      g.fillStyle = grad;
      g.fillRect(0, 0, this.width, this.height);
      if (this._pointCount > 0 && this._cpuPoints) {
        const step = Math.max(1, Math.floor(this._pointCount / 3600));
        const arr = this._cpuPoints;
        for (let i = 0; i < this._pointCount; i += step) {
          const o = i * 12;
          let x = arr[o] * (1 - morph) + arr[o + 3] * morph;
          let y = arr[o + 1] * (1 - morph) + arr[o + 4] * morph;
          let z = arr[o + 2] * (1 - morph) + arr[o + 5] * morph;
          const rXZ = Math.hypot(x, z);
          const ang = time * flow / (0.55 + rXZ * 0.85);
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const rx = x * ca - z * sa, rz = x * sa + z * ca;
          const ph = arr[o + 11];
          x = rx + Math.sin(time * 3.5 + ph * 6.28) * jitter;
          y = y + Math.cos(time * 3.1 + ph * 11.3) * jitter;
          z = rz + Math.sin(time * 4.0 + ph * 17.9) * jitter;
          const p = this.project(x, y, z);
          if (!p) continue;
          const rad = Math.max(1.1, Math.min(8, (arr[o + 10] * 0.25 * p.scale) / 28));
          g.fillStyle = `rgba(${Math.round(arr[o + 6] * 255)},${Math.round(arr[o + 7] * 255)},${Math.round(arr[o + 8] * 255)},${(arr[o + 9] * 0.85).toFixed(2)})`;
          g.beginPath(); g.arc(p.x, p.y, rad, 0, Math.PI * 2); g.fill();
        }
      }
    }
    return { g, pal };
  }

  project(x, y, z) { return this.camera.project(x, y, z, this.width, this.height); }

  line3D(a, b, color, width = 1.5, dash = null) {
    const pa = this.project(a[0], a[1], a[2]);
    const pb = this.project(b[0], b[1], b[2]);
    if (!pa || !pb) return;
    const g = this.ctx2d;
    g.save();
    g.strokeStyle = color; g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    g.beginPath(); g.moveTo(pa.x, pa.y); g.lineTo(pb.x, pb.y); g.stroke();
    g.restore();
  }

  curve3D(pts, color, width = 2.0, dash = null) {
    const g = this.ctx2d;
    g.save();
    g.strokeStyle = color; g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    g.beginPath();
    let started = false;
    for (const pt of pts) {
      const p = this.project(pt[0], pt[1], pt[2]);
      if (!p) { started = false; continue; }
      if (!started) { g.moveTo(p.x, p.y); started = true; } else g.lineTo(p.x, p.y);
    }
    g.stroke();
    g.restore();
  }

  poly3D(pts, fill, stroke, lineWidth = 1.2) {
    const proj = pts.map((p) => this.project(p[0], p[1], p[2]));
    if (proj.some((p) => !p)) return;
    const g = this.ctx2d;
    g.beginPath();
    proj.forEach((p, idx) => (idx === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
    g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = lineWidth; g.stroke(); }
  }

  sphere3D(pos, radius, color, opts = {}) {
    const p = this.project(pos[0], pos[1], pos[2]);
    if (!p) return null;
    const r = Math.max(1.5, radius * p.scale);
    const g = this.ctx2d;
    g.save();
    if (opts.translucent) {
      const grad = g.createRadialGradient(p.x - r * 0.3, p.y - r * 0.3, r * 0.08, p.x, p.y, r);
      grad.addColorStop(0, opts.inner || 'rgba(255,255,255,0.22)');
      grad.addColorStop(0.75, opts.mid || 'rgba(56,189,248,0.08)');
      grad.addColorStop(1, color);
      g.fillStyle = grad;
      g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = opts.stroke || color; g.lineWidth = opts.lineWidth || 1.4; g.stroke();
    } else {
      const grad = g.createRadialGradient(p.x - r * 0.32, p.y - r * 0.32, r * 0.08, p.x, p.y, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.35, color);
      grad.addColorStop(1, opts.shade || 'rgba(8,16,32,0.85)');
      g.fillStyle = grad;
      g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill();
      if (opts.glow) {
        g.globalAlpha = 0.28; g.fillStyle = color;
        g.beginPath(); g.arc(p.x, p.y, r * 1.65, 0, Math.PI * 2); g.fill();
      }
    }
    g.restore();
    return { ...p, r };
  }

  ring3D(center, radius, axis, color, width = 1.3, dash = null, segs = 44) {
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a) * radius, s = Math.sin(a) * radius;
      if (axis === 'y') pts.push([center[0] + c, center[1], center[2] + s]);
      else if (axis === 'x') pts.push([center[0], center[1] + c, center[2] + s]);
      else pts.push([center[0] + c, center[1] + s, center[2]]);
    }
    this.curve3D(pts, color, width, dash);
  }

  /** Animated crackling entanglement plasma arc between two 3D points! */
  lightning3D(a, b, color, t, amp = 0.22, segs = 12) {
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const env = Math.sin(f * Math.PI);
      const bx = a[0] + (b[0] - a[0]) * f;
      const by = a[1] + (b[1] - a[1]) * f + env * (0.45 + amp * Math.sin(t * 14 + i * 2.1));
      const bz = a[2] + (b[2] - a[2]) * f + env * amp * 0.55 * Math.cos(t * 17 + i * 1.7);
      pts.push([bx, by, bz]);
    }
    this.curve3D(pts, color, 2.6);
  }

  /** Draw a real 3D oscillating transverse Electromagnetic (E + B perpendicular) Photon Wave Packet! */
  photonWave3D(start, dir, len, color, t, label = '') {
    const ePts = [], bPts = [];
    const envSteps = 28;
    for (let i = 0; i <= envSteps; i++) {
      const f = i / envSteps;
      const s = (f - 0.5) * len;
      const env = Math.sin(f * Math.PI);
      const osc = Math.sin(f * Math.PI * 6 - t * 14) * 0.42 * env;
      const cx = start[0] + dir[0] * s;
      const cy = start[1] + dir[1] * s;
      const cz = start[2] + dir[2] * s;
      ePts.push([cx, cy + osc, cz]);
      bPts.push([cx, cy, cz + osc]);
    }
    this.curve3D(ePts, color, 3.0);
    this.curve3D(bPts, 'rgba(168,85,247,0.75)', 1.8, [4, 3]);
    if (label) this.label3D([start[0], start[1] + 0.65, start[2]], label, color, { bold: true, size: 11 });
  }

  box3D(center, sx, sy, sz, fill, stroke, label = '', labelColor = '#ffffff') {
    const [cx, cy, cz] = center;
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const verts = [
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
      [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
      [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    ];
    const faces = [
      [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4],
      [2, 3, 7, 6], [1, 2, 6, 5], [0, 3, 7, 4],
    ];
    const scored = faces.map((f) => {
      const pts = f.map((i) => verts[i]);
      const mid = pts.reduce((acc, v) => [acc[0] + v[0] / 4, acc[1] + v[1] / 4, acc[2] + v[2] / 4], [0, 0, 0]);
      const pr = this.project(mid[0], mid[1], mid[2]);
      return { pts, z: pr ? pr.z : 999 };
    }).sort((a, b) => b.z - a.z);
    for (const f of scored) this.poly3D(f.pts, fill, stroke, 1.2);
    if (label) this.label3D([cx, cy, cz], label, labelColor, { bold: true, size: 11.5 });
  }

  polygon3D(pts, fill, stroke = null, lineWidth = 1.2) {
    const proj = [];
    for (const p of pts) {
      const q = this.project(p[0], p[1], p[2]);
      if (!q) return;
      proj.push(q);
    }
    if (proj.length < 3) return;
    const g = this.ctx2d;
    g.save();
    g.beginPath();
    g.moveTo(proj[0].x, proj[0].y);
    for (let i = 1; i < proj.length; i++) g.lineTo(proj[i].x, proj[i].y);
    g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = lineWidth; g.stroke(); }
    g.restore();
  }

  arrow3D(a, b, color, width = 2.6, headSize = 10) {
    const pa = this.project(a[0], a[1], a[2]);
    const pb = this.project(b[0], b[1], b[2]);
    if (!pa || !pb) return;
    const dx = pb.x - pa.x, dy = pb.y - pa.y;
    const len = Math.hypot(dx, dy);
    if (len < 2) return;
    const ux = dx / len, uy = dy / len;
    const hs = Math.min(headSize, len * 0.45);
    const g = this.ctx2d;
    g.save();
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = width; g.lineCap = 'round';
    g.beginPath();
    g.moveTo(pa.x, pa.y);
    g.lineTo(pb.x - ux * hs * 0.7, pb.y - uy * hs * 0.7);
    g.stroke();
    g.beginPath();
    g.moveTo(pb.x, pb.y);
    g.lineTo(pb.x - ux * hs - uy * hs * 0.44, pb.y - uy * hs + ux * hs * 0.44);
    g.lineTo(pb.x - ux * hs + uy * hs * 0.44, pb.y - uy * hs - ux * hs * 0.44);
    g.closePath();
    g.fill();
    g.restore();
  }

  label3D(pos, text, color, opts = {}) {
    const p = this.project(pos[0], pos[1], pos[2]);
    if (!p) return;
    const g = this.ctx2d;
    g.save();
    g.font = `${opts.bold ? '700' : '500'} ${opts.size || 11.5}px var(--mono,monospace)`;
    g.textAlign = opts.align || 'center';
    g.textBaseline = 'middle';
    const x = p.x + (opts.dx || 0), y = p.y + (opts.dy || 0);
    if (opts.pill) {
      const tw = g.measureText(text).width + 12;
      g.fillStyle = opts.pill;
      g.beginPath();
      g.roundRect?.(x - tw / 2, y - 10, tw, 20, 6);
      if (!g.roundRect) g.rect(x - tw / 2, y - 10, tw, 20);
      g.fill();
    }
    g.fillStyle = color;
    g.fillText(text, x, y);
    g.restore();
  }

  axes3D(len = 3.2, pal) {
    const c = pal.axis;
    this.line3D([-len, 0, 0], [len, 0, 0], c, 1.1, [4, 4]);
    this.line3D([0, -len, 0], [0, len, 0], c, 1.1, [4, 4]);
    this.line3D([0, 0, -len], [0, 0, len], c, 1.1, [4, 4]);
    this.label3D([len + 0.25, 0, 0], 'x', pal.muted, { size: 11 });
    this.label3D([0, len + 0.25, 0], 'z', pal.muted, { size: 11 });
    this.label3D([0, 0, len + 0.25], 'y', pal.muted, { size: 11 });
  }

  floorGrid(y = -2.2, size = 6, step = 1, pal) {
    for (let i = -size; i <= size; i += step) {
      this.line3D([i, y, -size], [i, y, size], pal.grid, 1);
      this.line3D([-size, y, i], [size, y, i], pal.grid, 1);
    }
  }

  dispose() {
    this._unbind?.();
    if (this.gl) {
      if (this._pVbo) this.gl.deleteBuffer(this._pVbo);
      if (this._mVbo) this.gl.deleteBuffer(this._mVbo);
    }
    this.glCanvas.remove();
    this.hudCanvas.remove();
  }
}
