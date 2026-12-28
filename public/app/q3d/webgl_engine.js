/**
 * public/app/q3d/webgl_engine.js — Zero-dependency offline 3D rendering engine for
 * Sansqrit Visual's 3D Quantum & Atomic Lab (#/quantum3d).
 *
 * Architecture:
 *   - Hardware-accelerated WebGL2/WebGL1 additive particle renderer for 20,000+ Born-sampled
 *     electron cloud / orbital points (custom GLSL point-sprite shader with soft radial falloff).
 *   - Synchronized high-DPI 2D Canvas overlay for crisp translucent Bloch spheres, 3D gate
 *     blocks, entanglement bridges, optical benches, wireframe grids, photon wave-packets,
 *     and razor-sharp 3D-projected labels — PLUS automatic software particle fallback when
 *     WebGL is unavailable so the 3D viewport never renders blank.
 */

export class Camera3D {
  constructor() {
    this.yaw = 0.62;
    this.pitch = 0.36;
    this.distance = 8.5;
    this.target = [0, 0, 0];
    this.fov = 46;
    // Smooth interpolation targets for camera presets
    this.goal = null;
  }

  setPreset(yaw, pitch, distance, target = [0, 0, 0]) {
    this.goal = { yaw, pitch, distance, target: [...target] };
  }

  stepLerp(dt) {
    if (!this.goal) return;
    const k = Math.min(1, dt * 7.5);
    this.yaw += (this.goal.yaw - this.yaw) * k;
    this.pitch += (this.goal.pitch - this.pitch) * k;
    this.distance += (this.goal.distance - this.distance) * k;
    for (let i = 0; i < 3; i++) {
      this.target[i] += (this.goal.target[i] - this.target[i]) * k;
    }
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
    // Forward vector from eye to target
    const fx = this.target[0] - eye[0], fy = this.target[1] - eye[1], fz = this.target[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const f = [fx / fl, fy / fl, fz / fl];
    // Right = normalize(f x up)
    const rx = -f[2], ry = 0, rz = f[0];
    const rl = Math.hypot(rx, ry, rz) || 1;
    const r = [rx / rl, ry / rl, rz / rl];
    // True up = r x f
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
    // Column-major 4x4 View * Proj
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
    return mulMat4(P, V);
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

const VS_PARTICLE = `
attribute vec3 aPos;
attribute vec4 aCol;
attribute float aSize;
uniform mat4 uMVP;
uniform float uPointScale;
varying vec4 vCol;
void main() {
  vec4 clip = uMVP * vec4(aPos, 1.0);
  gl_Position = clip;
  float dist = max(0.35, clip.w);
  gl_PointSize = clamp(aSize * uPointScale / dist, 1.5, 42.0);
  vCol = aCol;
}`;

const FS_PARTICLE = `
precision mediump float;
varying vec4 vCol;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float glow = exp(-r2 * 14.0);
  gl_FragColor = vec4(vCol.rgb, vCol.a * glow);
}`;

export class Stage3D {
  constructor(hostEl) {
    this.host = hostEl;
    this.camera = new Camera3D();
    this.width = 800;
    this.height = 500;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.backdrop = 'auto'; // 'auto' | 'dark' | 'light'

    this.glCanvas = document.createElement('canvas');
    this.glCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none';
    this.hudCanvas = document.createElement('canvas');
    this.hudCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none';
    hostEl.append(this.glCanvas, this.hudCanvas);

    this.ctx2d = this.hudCanvas.getContext('2d');
    this.gl = this._initGL();
    this.hasWebGL = Boolean(this.gl);
    this._pointCount = 0;
    this._cpuPoints = null; // Fallback buffer if WebGL unavailable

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

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VS_PARTICLE);
    const fs = compile(gl.FRAGMENT_SHADER, FS_PARTICLE);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

    this._prog = prog;
    this._loc = {
      pos: gl.getAttribLocation(prog, 'aPos'),
      col: gl.getAttribLocation(prog, 'aCol'),
      size: gl.getAttribLocation(prog, 'aSize'),
      mvp: gl.getUniformLocation(prog, 'uMVP'),
      scale: gl.getUniformLocation(prog, 'uPointScale'),
    };
    this._vbo = gl.createBuffer();
    gl.enable(gl.BLEND);
    return gl;
  }

  _bindPointers() {
    let dragging = false, mode = 'orbit', lx = 0, ly = 0;
    const el = this.hudCanvas;
    const onDown = (e) => {
      dragging = true;
      mode = (e.shiftKey || e.button === 2) ? 'pan' : 'orbit';
      lx = e.clientX; ly = e.clientY;
      this.camera.goal = null;
      el.style.cursor = 'grabbing';
      el.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY;
      if (mode === 'orbit') {
        this.camera.yaw -= dx * 0.008;
        this.camera.pitch = Math.max(-1.42, Math.min(1.42, this.camera.pitch + dy * 0.008));
      } else {
        const { r, u } = this.camera.basis();
        const s = this.camera.distance * 0.0018;
        for (let i = 0; i < 3; i++) {
          this.camera.target[i] += (-dx * r[i] + dy * u[i]) * s;
        }
      }
    };
    const onUp = () => { dragging = false; el.style.cursor = 'grab'; };
    const onWheel = (e) => {
      e.preventDefault();
      this.camera.goal = null;
      const f = Math.exp(e.deltaY * 0.0011);
      this.camera.distance = Math.max(1.4, Math.min(36, this.camera.distance * f));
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
      bgTop: dark ? '#071020' : '#f2f7fc',
      bgBot: dark ? '#040a14' : '#e6f0f8',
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

  /** Upload interleaved Float32Array [x,y,z, r,g,b,a, size] to WebGL + CPU fallback. */
  setParticles(packed, count) {
    this._pointCount = count;
    this._cpuPoints = packed;
    if (this.gl && count > 0) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
      gl.bufferData(gl.ARRAY_BUFFER, packed, gl.DYNAMIC_DRAW);
    }
  }

  clearParticles() {
    this._pointCount = 0;
    this._cpuPoints = null;
  }

  beginFrame(pointScale = 64) {
    const pal = this.palette();
    const g = this.ctx2d;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.width, this.height);

    // Draw theme-aware backdrop onto glCanvas or hudCanvas
    if (this.gl) {
      const gl = this.gl;
      if (pal.dark) gl.clearColor(0.028, 0.062, 0.125, 1.0);
      else gl.clearColor(0.945, 0.968, 0.988, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (this._pointCount > 0) {
        gl.useProgram(this._prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
        const stride = 8 * 4;
        gl.enableVertexAttribArray(this._loc.pos);
        gl.vertexAttribPointer(this._loc.pos, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(this._loc.col);
        gl.vertexAttribPointer(this._loc.col, 4, gl.FLOAT, false, stride, 12);
        gl.enableVertexAttribArray(this._loc.size);
        gl.vertexAttribPointer(this._loc.size, 1, gl.FLOAT, false, stride, 28);
        const mvp = this.camera.viewProjMatrix(this.width / this.height);
        gl.uniformMatrix4fv(this._loc.mvp, false, mvp);
        gl.uniform1f(this._loc.scale, pointScale * this.dpr);
        if (pal.dark) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.POINTS, 0, this._pointCount);
      }
    } else {
      const grad = g.createLinearGradient(0, 0, 0, this.height);
      grad.addColorStop(0, pal.bgTop);
      grad.addColorStop(1, pal.bgBot);
      g.fillStyle = grad;
      g.fillRect(0, 0, this.width, this.height);
      // Software fallback point-cloud draw
      if (this._pointCount > 0 && this._cpuPoints) {
        const step = Math.max(1, Math.floor(this._pointCount / 3600));
        const arr = this._cpuPoints;
        for (let i = 0; i < this._pointCount; i += step) {
          const o = i * 8;
          const p = this.project(arr[o], arr[o + 1], arr[o + 2]);
          if (!p) continue;
          const rad = Math.max(1.1, Math.min(8, (arr[o + 7] * 0.24 * p.scale) / 28));
          g.fillStyle = `rgba(${Math.round(arr[o + 3] * 255)},${Math.round(arr[o + 4] * 255)},${Math.round(arr[o + 5] * 255)},${(arr[o + 6] * 0.85).toFixed(2)})`;
          g.beginPath();
          g.arc(p.x, p.y, rad, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
    return { g, pal };
  }

  project(x, y, z) {
    return this.camera.project(x, y, z, this.width, this.height);
  }

  line3D(a, b, color, width = 1.5, dash = null) {
    const pa = this.project(a[0], a[1], a[2]);
    const pb = this.project(b[0], b[1], b[2]);
    if (!pa || !pb) return;
    const g = this.ctx2d;
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    g.beginPath();
    g.moveTo(pa.x, pa.y);
    g.lineTo(pb.x, pb.y);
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
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = opts.stroke || color;
      g.lineWidth = opts.lineWidth || 1.4;
      g.stroke();
    } else {
      const grad = g.createRadialGradient(p.x - r * 0.32, p.y - r * 0.32, r * 0.08, p.x, p.y, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.35, color);
      grad.addColorStop(1, opts.shade || 'rgba(8,16,32,0.85)');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill();
      if (opts.glow) {
        g.globalAlpha = 0.25;
        g.fillStyle = color;
        g.beginPath();
        g.arc(p.x, p.y, r * 1.55, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.restore();
    return { ...p, r };
  }

  ring3D(center, radius, axis, color, width = 1.3, dash = null, segs = 44) {
    const g = this.ctx2d;
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    g.beginPath();
    let started = false;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a) * radius, s = Math.sin(a) * radius;
      let pt;
      if (axis === 'y') pt = [center[0] + c, center[1], center[2] + s];
      else if (axis === 'x') pt = [center[0], center[1] + c, center[2] + s];
      else pt = [center[0] + c, center[1] + s, center[2]];
      const p = this.project(pt[0], pt[1], pt[2]);
      if (!p) { started = false; continue; }
      if (!started) { g.moveTo(p.x, p.y); started = true; } else g.lineTo(p.x, p.y);
    }
    g.stroke();
    g.restore();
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
    // Sort faces back-to-front by camera depth
    const scored = faces.map((f) => {
      const pts = f.map((i) => verts[i]);
      const mid = pts.reduce((acc, v) => [acc[0] + v[0] / 4, acc[1] + v[1] / 4, acc[2] + v[2] / 4], [0, 0, 0]);
      const pr = this.project(mid[0], mid[1], mid[2]);
      return { pts, z: pr ? pr.z : 999 };
    }).sort((a, b) => b.z - a.z);
    for (const f of scored) this.poly3D(f.pts, fill, stroke, 1.2);
    if (label) this.label3D([cx, cy, cz], label, labelColor, { bold: true, size: 12 });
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
    if (this.gl && this._vbo) this.gl.deleteBuffer(this._vbo);
    this.glCanvas.remove();
    this.hudCanvas.remove();
  }
}
