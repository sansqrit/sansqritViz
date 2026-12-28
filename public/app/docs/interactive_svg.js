/**
 * public/app/docs/interactive_svg.js — Live interactive SVG animations & physics controls
 * for Tutorials (#/learn). Zero dependencies, 100% offline, respects prefers-reduced-motion,
 * provides Pause/Play and speed controls (WCAG 2.2.2), and cleans up every rAF loop cleanly.
 */

const NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  if (text !== null) el.textContent = text;
  return el;
}

function ctrlBtn(label, onClick, primary = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `tut-svg-btn${primary ? ' primary' : ''}`;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function ctrlSlider(label, min, max, step, val, fmt, onChange) {
  const wrap = document.createElement('label');
  wrap.className = 'tut-svg-slider';
  const name = document.createElement('span');
  name.textContent = label;
  const inp = document.createElement('input');
  inp.type = 'range';
  inp.min = String(min);
  inp.max = String(max);
  inp.step = String(step);
  inp.value = String(val);
  const out = document.createElement('strong');
  out.textContent = fmt(val);
  inp.addEventListener('input', () => {
    const v = Number(inp.value);
    out.textContent = fmt(v);
    onChange(v);
  });
  wrap.append(name, inp, out);
  return { wrap, inp, setValue(v) { inp.value = String(v); out.textContent = fmt(v); } };
}

function prefersReducedMotion() {
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

// 1. INTERACTIVE 3D-PROJECTED BLOCH SPHERE
function mountBloch(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 250');
  svg.innerHTML = '';

  svg.append(svgEl('rect', { x: 1, y: 1, width: 758, height: 248, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }));

  const cx = 210, cy = 126, R = 84;
  svg.append(
    svgEl('circle', { cx, cy, r: R, fill: '#eff6ff', stroke: '#2563eb', 'stroke-width': 2 }),
    svgEl('ellipse', { cx, cy, rx: R, ry: 26, fill: 'none', stroke: '#93c5fd', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }),
    svgEl('ellipse', { cx, cy, rx: 28, ry: R, fill: 'none', stroke: '#bfdbfe', 'stroke-width': 1.2, 'stroke-dasharray': '4 4' }),
    svgEl('line', { x1: cx, y1: cy - R - 14, x2: cx, y2: cy + R + 14, stroke: '#1e293b', 'stroke-width': 1.4 }),
    svgEl('line', { x1: cx - R - 16, y1: cy, x2: cx + R + 16, y2: cy, stroke: '#64748b', 'stroke-width': 1.2 }),
    svgEl('text', { x: cx, y: 24, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#0f172a' }, '|0⟩ North (Z = +1)'),
    svgEl('text', { x: cx, y: 238, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#0f172a' }, '|1⟩ South (Z = −1)'),
    svgEl('text', { x: cx + R + 10, y: cy + 4, 'font-size': 11.5, 'font-weight': 700, fill: '#2563eb' }, '|+i⟩'),
    svgEl('text', { x: cx - R - 34, y: cy + 4, 'font-size': 11.5, 'font-weight': 700, fill: '#2563eb' }, '|−i⟩'),
  );

  const projLine = svgEl('line', { x1: cx, y1: cy, x2: cx, y2: cy, stroke: '#94a3b8', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' });
  const vecLine = svgEl('line', { x1: cx, y1: cy, x2: cx, y2: cy - R, stroke: '#dc2626', 'stroke-width': 3.5, 'stroke-linecap': 'round' });
  const tipGlow = svgEl('circle', { cx, cy: cy - R, r: 10, fill: '#dc2626', opacity: 0.22 });
  const tipDot = svgEl('circle', { cx, cy: cy - R, r: 5.5, fill: '#dc2626' });
  const tipLbl = svgEl('text', { x: cx + 10, y: cy - R, 'font-size': 11, 'font-weight': 700, fill: '#dc2626' }, '|ψ⟩');
  svg.append(projLine, vecLine, tipGlow, tipDot, tipLbl);

  // Live readout card on right
  svg.append(svgEl('rect', { x: 356, y: 22, width: 382, height: 206, rx: 10, fill: 'var(--bg,#ffffff)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.4 }));
  const tTitle = svgEl('text', { x: 376, y: 48, 'font-size': 13.5, 'font-weight': 700, fill: 'var(--fg,#0f172a)' }, 'Live Qubit State & Measurement Odds');
  const tState = svgEl('text', { x: 376, y: 74, 'font-size': 12.5, 'font-family': 'monospace', fill: '#2563eb', 'font-weight': 700 }, '');
  const tCoords = svgEl('text', { x: 376, y: 98, 'font-size': 11.5, fill: 'var(--muted,#475569)' }, '');

  svg.append(
    tTitle, tState, tCoords,
    svgEl('text', { x: 376, y: 132, 'font-size': 12, 'font-weight': 700, fill: '#1e3a8a' }, 'P(|0⟩)'),
    svgEl('rect', { x: 428, y: 118, width: 220, height: 18, rx: 5, fill: '#e2e8f0' }),
    svgEl('text', { x: 376, y: 164, 'font-size': 12, 'font-weight': 700, fill: '#7c3aed' }, 'P(|1⟩)'),
    svgEl('rect', { x: 428, y: 150, width: 220, height: 18, rx: 5, fill: '#e2e8f0' }),
  );
  const bar0 = svgEl('rect', { x: 428, y: 118, width: 220, height: 18, rx: 5, fill: '#2563eb' });
  const bar1 = svgEl('rect', { x: 428, y: 150, width: 0, height: 18, rx: 5, fill: '#7c3aed' });
  const txt0 = svgEl('text', { x: 658, y: 132, 'font-size': 12, 'font-weight': 700, fill: '#1e3a8a' }, '100.0%');
  const txt1 = svgEl('text', { x: 658, y: 164, 'font-size': 12, 'font-weight': 700, fill: '#7c3aed' }, '0.0%');
  const tHint = svgEl('text', { x: 376, y: 204, 'font-size': 11, fill: 'var(--muted,#475569)' }, 'Click a gate or drag θ / φ to rotate the state vector live.');
  svg.append(bar0, bar1, txt0, txt1, tHint);

  let theta = Math.PI / 2;
  let phi = 0;
  let running = !prefersReducedMotion();
  let speed = 1;
  let rafId = 0;
  let last = 0;

  const sTheta = ctrlSlider('θ (Tilt)', 0, 180, 1, 90, (v) => `${v}°`, (v) => { theta = (v * Math.PI) / 180; draw(); });
  const sPhi = ctrlSlider('φ (Phase)', 0, 360, 1, 0, (v) => `${v}°`, (v) => { phi = (v * Math.PI) / 180; draw(); });

  function draw() {
    const x = Math.sin(theta) * Math.cos(phi);
    const y = Math.sin(theta) * Math.sin(phi);
    const z = Math.cos(theta);
    // Isometric-ish 3D projection: y right, x toward viewer-left, z up
    const px = cx + R * (y - 0.34 * x);
    const py = cy - R * z + 26 * x;
    const eqX = cx + R * (y - 0.34 * x);
    const eqY = cy + 26 * x;

    projLine.setAttribute('x1', px.toFixed(1));
    projLine.setAttribute('y1', py.toFixed(1));
    projLine.setAttribute('x2', eqX.toFixed(1));
    projLine.setAttribute('y2', eqY.toFixed(1));
    vecLine.setAttribute('x2', px.toFixed(1));
    vecLine.setAttribute('y2', py.toFixed(1));
    tipGlow.setAttribute('cx', px.toFixed(1));
    tipGlow.setAttribute('cy', py.toFixed(1));
    tipDot.setAttribute('cx', px.toFixed(1));
    tipDot.setAttribute('cy', py.toFixed(1));
    tipLbl.setAttribute('x', (px + 9).toFixed(1));
    tipLbl.setAttribute('y', (py - 6).toFixed(1));

    const a = Math.cos(theta / 2);
    const b = Math.sin(theta / 2);
    const p0 = a * a;
    const p1 = b * b;
    const phiDeg = Math.round(((phi * 180) / Math.PI + 360) % 360);
    tState.textContent = `|ψ⟩ = ${a.toFixed(2)}|0⟩ + ${b.toFixed(2)}·e^(i·${phiDeg}°)|1⟩`;
    tCoords.textContent = `Bloch (x, y, z) = (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})  |  Purity = 1.00`;
    bar0.setAttribute('width', (220 * p0).toFixed(1));
    bar1.setAttribute('width', (220 * p1).toFixed(1));
    txt0.textContent = `${(p0 * 100).toFixed(1)}%`;
    txt1.textContent = `${(p1 * 100).toFixed(1)}%`;
  }

  function applyAngles(tDeg, pDeg) {
    theta = (tDeg * Math.PI) / 180;
    phi = ((pDeg % 360) + 360) % 360 * (Math.PI / 180);
    sTheta.setValue(Math.round(tDeg));
    sPhi.setValue(Math.round(((pDeg % 360) + 360) % 360));
    draw();
  }

  function applyGate(g) {
    const x = Math.sin(theta) * Math.cos(phi);
    const y = Math.sin(theta) * Math.sin(phi);
    const z = Math.cos(theta);
    let nx = x, ny = y, nz = z;
    if (g === '|0⟩') { nx = 0; ny = 0; nz = 1; }
    else if (g === '|1⟩') { nx = 0; ny = 0; nz = -1; }
    else if (g === 'X') { ny = -y; nz = -z; }
    else if (g === 'Y') { nx = -x; nz = -z; }
    else if (g === 'Z') { nx = -x; ny = -y; }
    else if (g === 'H') { nx = z; ny = -y; nz = x; }
    else if (g === 'S') { nx = -y; ny = x; }
    else if (g === 'T') {
      const c = Math.SQRT1_2;
      nx = c * x - c * y;
      ny = c * x + c * y;
    }
    const nt = Math.acos(Math.max(-1, Math.min(1, nz)));
    const np = Math.atan2(ny, nx);
    applyAngles((nt * 180) / Math.PI, (np * 180) / Math.PI);
  }

  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause precession' : 'Play precession', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause precession' : 'Play precession';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(
    pauseBtn,
    ...['|0⟩', '|1⟩', 'H', 'X', 'Z', 'S', 'T'].map((g) => ctrlBtn(g, () => applyGate(g))),
    sTheta.wrap,
    sPhi.wrap,
  );
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    const dt = Math.max(0, Math.min(0.05, (ts - last) / 1000));
    last = ts;
    phi = (phi + dt * 0.9 * speed) % (Math.PI * 2);
    sPhi.setValue(Math.round((phi * 180) / Math.PI));
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 2. INTERACTIVE DOUBLE-SLIT WAVE & WHICH-PATH DETECTOR
function mountDoubleSlit(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 236');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 234, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('rect', { x: 18, y: 82, width: 108, height: 72, rx: 8, fill: '#dbeafe', stroke: '#2563eb', 'stroke-width': 1.8 }),
    svgEl('text', { x: 72, y: 112, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#1e3a8a' }, 'Photon Gun'),
    svgEl('text', { x: 72, y: 132, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#1e40af' }, '1 particle / step'),
    // Barrier wall with two slits at y=88 and y=148
    svgEl('rect', { x: 244, y: 20, width: 16, height: 54, rx: 3, fill: '#475569' }),
    svgEl('rect', { x: 244, y: 102, width: 16, height: 32, rx: 3, fill: '#475569' }),
    svgEl('rect', { x: 244, y: 162, width: 16, height: 54, rx: 3, fill: '#475569' }),
    svgEl('text', { x: 252, y: 228, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#475569', 'font-weight': 600 }, 'Two Slits'),
  );

  const detBadge = svgEl('g', { opacity: 0 });
  detBadge.append(
    svgEl('circle', { cx: 252, cy: 88, r: 9, fill: '#fee2e2', stroke: '#dc2626', 'stroke-width': 2 }),
    svgEl('circle', { cx: 252, cy: 148, r: 9, fill: '#fee2e2', stroke: '#dc2626', 'stroke-width': 2 }),
    svgEl('text', { x: 252, y: 14, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 700, fill: '#dc2626' }, 'Which-Path Detector ON'),
  );
  svg.append(detBadge);

  const waveGroup = svgEl('g');
  svg.append(waveGroup);

  // Screen & live intensity curve
  svg.append(
    svgEl('rect', { x: 546, y: 20, width: 194, height: 196, rx: 10, fill: '#0f172a', stroke: '#334155', 'stroke-width': 1.6 }),
    svgEl('text', { x: 643, y: 38, 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 700, fill: '#e2e8f0' }, 'Detector Screen Pattern'),
  );
  const patternPath = svgEl('path', { fill: 'rgba(96,165,250,0.38)', stroke: '#60a5fa', 'stroke-width': 2.5 });
  const modeLabel = svgEl('text', { x: 643, y: 206, 'text-anchor': 'middle', 'font-size': 10.8, 'font-weight': 700, fill: '#93c5fd' }, 'Quantum Interference Fringes');
  svg.append(patternPath, modeLabel);

  const incomingDot = svgEl('circle', { cx: 130, cy: 118, r: 5.5, fill: '#2563eb' });
  const impactDot = svgEl('circle', { cx: 560, cy: 118, r: 4.5, fill: '#facc15' });
  svg.append(incomingDot, impactDot);

  // Create 4 expanding ripple circles per slit
  const ringsA = [], ringsB = [];
  for (let i = 0; i < 4; i++) {
    const a = svgEl('circle', { cx: 260, cy: 88, r: 20, fill: 'none', stroke: '#2563eb', 'stroke-width': 2 });
    const b = svgEl('circle', { cx: 260, cy: 148, r: 20, fill: 'none', stroke: '#7c3aed', 'stroke-width': 2 });
    waveGroup.append(a, b);
    ringsA.push(a);
    ringsB.push(b);
  }

  let detectorOn = false;
  let running = !prefersReducedMotion();
  let t = 0;
  let rafId = 0;
  let last = 0;

  function drawPattern() {
    let d = 'M 558 48';
    for (let y = 48; y <= 188; y += 2) {
      const u = (y - 118) / 28;
      let val;
      if (!detectorOn) {
        const env = Math.exp(-0.28 * u * u);
        val = env * Math.pow(Math.cos(2.6 * u), 2);
      } else {
        val = 0.72 * (Math.exp(-2.1 * Math.pow(u + 1.05, 2)) + Math.exp(-2.1 * Math.pow(u - 1.05, 2)));
      }
      const x = 558 + val * 164;
      d += ` L ${x.toFixed(1)} ${y}`;
    }
    d += ' L 558 188 Z';
    patternPath.setAttribute('d', d);
    patternPath.setAttribute('stroke', detectorOn ? '#f97316' : '#60a5fa');
    patternPath.setAttribute('fill', detectorOn ? 'rgba(249,115,22,0.34)' : 'rgba(96,165,250,0.38)');
    detBadge.setAttribute('opacity', detectorOn ? '1' : '0');
    modeLabel.textContent = detectorOn ? 'Classical 2-Band Clumps (Collapsed)' : 'Quantum Interference Fringes';
    modeLabel.setAttribute('fill', detectorOn ? '#fdba74' : '#93c5fd');
  }

  function renderFrame() {
    const u = t % 1;
    incomingDot.setAttribute('cx', (128 + u * 116).toFixed(1));
    for (let i = 0; i < 4; i++) {
      const phase = (t * 0.55 + i * 0.25) % 1;
      const rad = 14 + phase * 276;
      const op = Math.max(0, (1 - phase) * (detectorOn ? 0.22 : 0.72));
      ringsA[i].setAttribute('r', rad.toFixed(1));
      ringsA[i].setAttribute('opacity', op.toFixed(2));
      ringsB[i].setAttribute('r', rad.toFixed(1));
      ringsB[i].setAttribute('opacity', (detectorOn ? op * 0.6 : op).toFixed(2));
      ringsA[i].setAttribute('stroke-dasharray', detectorOn ? '4 8' : '');
      ringsB[i].setAttribute('stroke-dasharray', detectorOn ? '4 8' : '');
    }
    // Move impact flash smoothly across bright peaks
    const slot = ((Math.floor(t * 2) % 5) + 5) % 5;
    const ys = detectorOn ? [88, 148, 92, 144, 88] : [118, 84, 152, 56, 180];
    impactDot.setAttribute('cy', String(ys[slot]));
    impactDot.setAttribute('opacity', (0.35 + 0.65 * Math.abs(Math.sin(t * Math.PI * 2))).toFixed(2));
  }

  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause animation' : 'Play animation', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause animation' : 'Play animation';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  const detBtn = ctrlBtn('Which-Path Detector: OFF', () => {
    detectorOn = !detectorOn;
    detBtn.textContent = detectorOn ? 'Which-Path Detector: ON (Collapsed)' : 'Which-Path Detector: OFF';
    detBtn.classList.toggle('primary', detectorOn);
    drawPattern();
    renderFrame();
  });
  bar.append(pauseBtn, detBtn);
  fig.append(bar);
  drawPattern();
  renderFrame();

  function tick(ts) {
    if (!running) return;
    t += Math.max(0, Math.min(0.05, (ts - last) / 1000));
    last = ts;
    renderFrame();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 3. INTERACTIVE WAVE INTERFERENCE SANDBOX
function mountInterference(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 236');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 234, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('line', { x1: 30, y1: 72, x2: 470, y2: 72, stroke: '#cbd5e1', 'stroke-width': 1.2 }),
    svgEl('line', { x1: 30, y1: 170, x2: 470, y2: 170, stroke: '#cbd5e1', 'stroke-width': 1.2 }),
    svgEl('text', { x: 30, y: 24, 'font-size': 12, 'font-weight': 700, fill: '#1e3a8a' }, 'Input Waves: Wave A (Blue) & Shifted Wave B (Purple)'),
    svgEl('text', { x: 30, y: 124, 'font-size': 12, 'font-weight': 700, fill: '#14532d' }, 'Combined Quantum Amplitude (A + B)'),
  );

  const pathA = svgEl('path', { fill: 'none', stroke: '#2563eb', 'stroke-width': 2.2, opacity: 0.85 });
  const pathB = svgEl('path', { fill: 'none', stroke: '#7c3aed', 'stroke-width': 2.2, 'stroke-dasharray': '6 4', opacity: 0.9 });
  const pathSum = svgEl('path', { fill: 'none', stroke: '#16a34a', 'stroke-width': 3.5 });
  svg.append(pathA, pathB, pathSum);

  // Right status panel
  svg.append(
    svgEl('rect', { x: 496, y: 24, width: 244, height: 188, rx: 10, fill: 'var(--bg,#ffffff)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.4 }),
    svgEl('text', { x: 618, y: 50, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: 'var(--fg,#0f172a)' }, 'Interference Outcome'),
  );
  const probBarBg = svgEl('rect', { x: 526, y: 122, width: 184, height: 22, rx: 6, fill: '#e2e8f0' });
  const probBar = svgEl('rect', { x: 526, y: 122, width: 184, height: 22, rx: 6, fill: '#16a34a' });
  const lblPhase = svgEl('text', { x: 618, y: 80, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#2563eb' }, '');
  const lblType = svgEl('text', { x: 618, y: 104, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#14532d' }, '');
  const lblProb = svgEl('text', { x: 618, y: 170, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 800, fill: '#0f172a' }, '');
  const lblFormula = svgEl('text', { x: 618, y: 194, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#64748b' }, 'P = cos²(Δφ / 2)');
  svg.append(probBarBg, probBar, lblPhase, lblType, lblProb, lblFormula);

  let phaseDeg = 0;
  let running = !prefersReducedMotion();
  let t = 0;
  let rafId = 0;
  let last = 0;

  function wavePath(y0, amp, phaseRad, shift) {
    let d = '';
    for (let x = 30; x <= 470; x += 6) {
      const arg = ((x - 30) / 440) * Math.PI * 6 - shift + phaseRad;
      const y = y0 - amp * Math.sin(arg);
      d += (x === 30 ? 'M' : 'L') + `${x} ${y.toFixed(1)} `;
    }
    return d;
  }

  function sumPath(y0, amp, phaseRad, shift) {
    let d = '';
    for (let x = 30; x <= 470; x += 6) {
      const k = ((x - 30) / 440) * Math.PI * 6 - shift;
      const y = y0 - amp * (Math.sin(k) + Math.sin(k + phaseRad));
      d += (x === 30 ? 'M' : 'L') + `${x} ${y.toFixed(1)} `;
    }
    return d;
  }

  function draw() {
    const phi = (phaseDeg * Math.PI) / 180;
    pathA.setAttribute('d', wavePath(72, 24, 0, t));
    pathB.setAttribute('d', wavePath(72, 24, phi, t));
    pathSum.setAttribute('d', sumPath(170, 22, phi, t));
    const prob = Math.pow(Math.cos(phi / 2), 2);
    const col = prob > 0.65 ? '#16a34a' : prob < 0.15 ? '#dc2626' : '#d97706';
    pathSum.setAttribute('stroke', col);
    probBar.setAttribute('fill', col);
    probBar.setAttribute('width', (184 * prob).toFixed(1));
    lblPhase.textContent = `Phase Shift Δφ = ${phaseDeg}°`;
    lblType.textContent = prob > 0.9 ? 'Constructive (Amplified)' : prob < 0.05 ? 'Destructive (Canceled!)' : 'Partial Interference';
    lblType.setAttribute('fill', col);
    lblProb.textContent = `Probability: ${(prob * 100).toFixed(1)}%`;
  }

  const slider = ctrlSlider('Phase Δφ', 0, 360, 5, 0, (v) => `${v}°`, (v) => { phaseDeg = v; draw(); });
  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause wave' : 'Play wave', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause wave' : 'Play wave';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(
    pauseBtn,
    ctrlBtn('0° Constructive', () => { phaseDeg = 0; slider.setValue(0); draw(); }),
    ctrlBtn('90° Half', () => { phaseDeg = 90; slider.setValue(90); draw(); }),
    ctrlBtn('180° Destructive', () => { phaseDeg = 180; slider.setValue(180); draw(); }),
    slider.wrap,
  );
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    t += Math.max(0, Math.min(0.05, (ts - last) / 1000)) * 3.2;
    last = ts;
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 4. INTERACTIVE QUANTUM TUNNELING BARRIER
function mountTunneling(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 226');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 224, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('line', { x1: 28, y1: 158, x2: 732, y2: 158, stroke: '#94a3b8', 'stroke-width': 1.4 }),
  );
  const barrier = svgEl('rect', { x: 320, y: 44, width: 100, height: 114, rx: 4, fill: 'rgba(254,243,199,0.85)', stroke: '#d97706', 'stroke-width': 2.2 });
  const barLbl = svgEl('text', { x: 370, y: 36, 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 700, fill: '#92400e' }, 'Energy Barrier V₀');
  const wavePath = svgEl('path', { fill: 'none', stroke: '#2563eb', 'stroke-width': 3 });
  const decayPath = svgEl('path', { fill: 'none', stroke: '#7c3aed', 'stroke-width': 2.5, 'stroke-dasharray': '6 4' });
  const transPath = svgEl('path', { fill: 'none', stroke: '#16a34a', 'stroke-width': 3 });
  const info = svgEl('text', { x: 380, y: 194, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#14532d' }, '');
  svg.append(barrier, barLbl, wavePath, decayPath, transPath, info);

  let widthPx = 90;
  let heightLvl = 5;
  let running = !prefersReducedMotion();
  let t = 0;
  let rafId = 0;
  let last = 0;

  function draw() {
    const x1 = 370 - widthPx / 2;
    const x2 = 370 + widthPx / 2;
    const barH = 38 + heightLvl * 11;
    barrier.setAttribute('x', x1.toFixed(1));
    barrier.setAttribute('width', widthPx.toFixed(1));
    barrier.setAttribute('y', (158 - barH).toFixed(1));
    barrier.setAttribute('height', barH.toFixed(1));

    const kappa = (0.011 + heightLvl * 0.0022);
    const transAmp = Math.exp(-kappa * widthPx);
    const transProb = transAmp * transAmp;

    // Incoming + reflected on left
    let d1 = '';
    for (let x = 28; x <= x1; x += 5) {
      const y = 118 - 32 * Math.sin((x / 18) - t) - 10 * (1 - transAmp) * Math.sin(-(x / 18) - t);
      d1 += (x === 28 ? 'M' : 'L') + `${x} ${y.toFixed(1)} `;
    }
    wavePath.setAttribute('d', d1);

    // Exponential evanescent decay inside barrier
    let d2 = '';
    const startY = 118 - 32 * Math.sin((x1 / 18) - t);
    for (let x = x1; x <= x2; x += 4) {
      const frac = Math.exp(-kappa * (x - x1));
      const y = 118 - (118 - startY) * frac;
      d2 += (x === x1 ? 'M' : 'L') + `${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    decayPath.setAttribute('d', d2);

    // Transmitted wave on right
    let d3 = '';
    for (let x = x2; x <= 732; x += 5) {
      const y = 118 - 32 * transAmp * Math.sin((x / 18) - t);
      d3 += (x === x2 ? 'M' : 'L') + `${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    transPath.setAttribute('d', d3);

    info.textContent = `Tunneling Probability T ≈ e^(−2κL) = ${(transProb * 100).toFixed(1)}%   |   Reflected: ${((1 - transProb) * 100).toFixed(1)}%`;
  }

  const sW = ctrlSlider('Barrier Width', 30, 170, 5, 90, (v) => `${v} pm`, (v) => { widthPx = v; draw(); });
  const sH = ctrlSlider('Barrier Height', 1, 9, 1, 5, (v) => `${v} eV`, (v) => { heightLvl = v; draw(); });
  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause wave' : 'Play wave', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause wave' : 'Play wave';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(pauseBtn, sW.wrap, sH.wrap);
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    t += Math.max(0, Math.min(0.05, (ts - last) / 1000)) * 4.5;
    last = ts;
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 5. INTERACTIVE RABI OSCILLATION & MICROWAVE PULSE CONTROL
function mountRabi(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 224');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 222, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('line', { x1: 64, y1: 176, x2: 716, y2: 176, stroke: '#64748b', 'stroke-width': 1.4 }),
    svgEl('line', { x1: 64, y1: 28, x2: 64, y2: 176, stroke: '#64748b', 'stroke-width': 1.4 }),
    svgEl('text', { x: 54, y: 34, 'text-anchor': 'end', 'font-size': 11, fill: '#334155' }, '1.0'),
    svgEl('text', { x: 54, y: 105, 'text-anchor': 'end', 'font-size': 11, fill: '#334155' }, '0.5'),
    svgEl('text', { x: 54, y: 178, 'text-anchor': 'end', 'font-size': 11, fill: '#334155' }, '0.0'),
    svgEl('text', { x: 24, y: 102, 'text-anchor': 'middle', transform: 'rotate(-90 24 102)', 'font-size': 11.5, fill: '#334155' }, 'P(|1⟩)'),
  );

  const curve = svgEl('path', { fill: 'none', stroke: '#2563eb', 'stroke-width': 3.2 });
  const markerLine = svgEl('line', { x1: 64, y1: 28, x2: 64, y2: 176, stroke: '#dc2626', 'stroke-width': 1.6, 'stroke-dasharray': '4 3' });
  const markerDot = svgEl('circle', { cx: 64, cy: 176, r: 7, fill: '#dc2626' });
  const status = svgEl('text', { x: 390, y: 204, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#1e3a8a' }, '');
  svg.append(curve, markerLine, markerDot, status);

  let detuning = 0; // Δ / Ω
  let pulsePi = 1.0; // in units of π (0..4)
  let running = !prefersReducedMotion();
  let rafId = 0;
  let last = 0;

  function probAt(areaPi) {
    const omEff = Math.sqrt(1 + detuning * detuning);
    const amp = 1 / (1 + detuning * detuning);
    return amp * Math.pow(Math.sin((omEff * areaPi * Math.PI) / 2), 2);
  }

  function draw() {
    let d = '';
    for (let i = 0; i <= 160; i++) {
      const a = (i / 160) * 4;
      const x = 64 + (a / 4) * 652;
      const y = 176 - probAt(a) * 144;
      d += (i === 0 ? 'M' : 'L') + `${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    curve.setAttribute('d', d);
    const mx = 64 + (pulsePi / 4) * 652;
    const p1 = probAt(pulsePi);
    const my = 176 - p1 * 144;
    markerLine.setAttribute('x1', mx.toFixed(1));
    markerLine.setAttribute('x2', mx.toFixed(1));
    markerDot.setAttribute('cx', mx.toFixed(1));
    markerDot.setAttribute('cy', my.toFixed(1));
    status.textContent = `Pulse Area = ${pulsePi.toFixed(2)}π  |  Detuning Δ/Ω = ${detuning.toFixed(2)}  |  P(|1⟩) = ${(p1 * 100).toFixed(1)}%`;
  }

  const sDet = ctrlSlider('Detuning Δ/Ω', 0, 2.5, 0.1, 0, (v) => v.toFixed(1), (v) => { detuning = v; draw(); });
  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause sweep' : 'Play sweep', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause sweep' : 'Play sweep';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(
    pauseBtn,
    ctrlBtn('π/2 (√X)', () => { running = false; pauseBtn.textContent = 'Play sweep'; pulsePi = 0.5; draw(); }),
    ctrlBtn('π (X Flip)', () => { running = false; pauseBtn.textContent = 'Play sweep'; pulsePi = 1.0; draw(); }),
    ctrlBtn('2π (Full)', () => { running = false; pauseBtn.textContent = 'Play sweep'; pulsePi = 2.0; draw(); }),
    sDet.wrap,
  );
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    pulsePi = (pulsePi + Math.max(0, Math.min(0.05, (ts - last) / 1000)) * 0.65) % 4;
    last = ts;
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 6. INTERACTIVE T1 / T2 DECOHERENCE DECAY
function mountDecoherence(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 226');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 224, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('rect', { x: 18, y: 20, width: 344, height: 170, rx: 10, fill: '#fff7ed', stroke: '#d97706', 'stroke-width': 1.5 }),
    svgEl('text', { x: 190, y: 42, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#92400e' }, 'T1 Energy Relaxation: P(|1⟩) = e^(−t/T1)'),
    svgEl('line', { x1: 48, y1: 160, x2: 336, y2: 160, stroke: '#94a3b8', 'stroke-width': 1.2 }),
    svgEl('line', { x1: 48, y1: 56, x2: 48, y2: 160, stroke: '#94a3b8', 'stroke-width': 1.2 }),
    svgEl('rect', { x: 398, y: 20, width: 344, height: 170, rx: 10, fill: '#f5f3ff', stroke: '#7c3aed', 'stroke-width': 1.5 }),
    svgEl('text', { x: 570, y: 42, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#4c1d95' }, 'T2 Equatorial Coherence Spiral'),
    svgEl('circle', { cx: 570, cy: 112, r: 54, fill: '#ede9fe', stroke: '#7c3aed', 'stroke-width': 1.5, 'stroke-dasharray': '5 4' }),
  );

  const t1Curve = svgEl('path', { fill: 'none', stroke: '#ea580c', 'stroke-width': 3 });
  const t1Dot = svgEl('circle', { cx: 48, cy: 62, r: 6.5, fill: '#dc2626' });
  const spiralPath = svgEl('path', { fill: 'none', stroke: '#7c3aed', 'stroke-width': 2.2, opacity: 0.7 });
  const blochVec = svgEl('line', { x1: 570, y1: 112, x2: 624, y2: 112, stroke: '#7c3aed', 'stroke-width': 3.2 });
  const blochDot = svgEl('circle', { cx: 624, cy: 112, r: 6, fill: '#7c3aed' });
  const footer = svgEl('text', { x: 380, y: 210, 'text-anchor': 'middle', 'font-size': 11.8, 'font-weight': 700, fill: '#0f172a' }, '');
  svg.append(t1Curve, t1Dot, spiralPath, blochVec, blochDot, footer);

  let T1 = 100;
  let T2 = 70;
  let elapsed = 0;
  let running = !prefersReducedMotion();
  let rafId = 0;
  let last = 0;

  function draw() {
    const effT2 = Math.min(T2, 2 * T1);
    let d1 = '';
    for (let i = 0; i <= 100; i++) {
      const u = (i / 100) * 240;
      const x = 48 + (u / 240) * 288;
      const y = 160 - Math.exp(-u / T1) * 98;
      d1 += (i === 0 ? 'M' : 'L') + `${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    t1Curve.setAttribute('d', d1);
    const p1 = Math.exp(-elapsed / T1);
    t1Dot.setAttribute('cx', (48 + (elapsed / 240) * 288).toFixed(1));
    t1Dot.setAttribute('cy', (160 - p1 * 98).toFixed(1));

    let ds = '';
    for (let i = 0; i <= 120; i++) {
      const u = (i / 120) * 240;
      const r = 54 * Math.exp(-u / effT2);
      const ang = (u / 240) * Math.PI * 8;
      const x = 570 + r * Math.cos(ang);
      const y = 112 + r * Math.sin(ang);
      ds += (i === 0 ? 'M' : 'L') + `${x.toFixed(1)} ${y.toFixed(1)} `;
    }
    spiralPath.setAttribute('d', ds);

    const coh = Math.exp(-elapsed / effT2);
    const angNow = (elapsed / 240) * Math.PI * 8;
    const vx = 570 + 54 * coh * Math.cos(angNow);
    const vy = 112 + 54 * coh * Math.sin(angNow);
    blochVec.setAttribute('x2', vx.toFixed(1));
    blochVec.setAttribute('y2', vy.toFixed(1));
    blochDot.setAttribute('cx', vx.toFixed(1));
    blochDot.setAttribute('cy', vy.toFixed(1));

    const purity = 0.5 * (1 + coh * coh);
    footer.textContent = `t = ${elapsed.toFixed(0)} µs  |  P(|1⟩) = ${(p1 * 100).toFixed(1)}%  |  Coherence = ${(coh * 100).toFixed(1)}%  |  Purity Tr(ρ²) = ${purity.toFixed(2)}`;
  }

  const sT1 = ctrlSlider('T1', 30, 220, 10, 100, (v) => `${v} µs`, (v) => { T1 = v; draw(); });
  const sT2 = ctrlSlider('T2', 20, 200, 10, 70, (v) => `${v} µs`, (v) => { T2 = v; draw(); });
  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause clock' : 'Play clock', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause clock' : 'Play clock';
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(pauseBtn, ctrlBtn('Reset t=0', () => { elapsed = 0; draw(); }), sT1.wrap, sT2.wrap);
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    elapsed = (elapsed + Math.max(0, Math.min(0.05, (ts - last) / 1000)) * 48) % 240;
    last = ts;
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 7. INTERACTIVE STERN-GERLACH SEQUENTIAL ANALYZER
function mountSternGerlach(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  let angleDeg = 90;
  let running = !prefersReducedMotion();
  let t = 0;
  let rafId = 0;
  let last = 0;

  const atomIn = svgEl('circle', { cx: 140, cy: 110, r: 5.5, fill: '#d97706' });
  const atomUp = svgEl('circle', { cx: 360, cy: 96, r: 5, fill: '#16a34a' });
  const atomDn = svgEl('circle', { cx: 360, cy: 124, r: 5, fill: '#7c3aed' });
  const ratioTxt = svgEl('text', { x: 645, y: 184, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: '#1e3a8a' }, '');
  svg.append(atomIn, atomUp, atomDn, ratioTxt);

  function draw() {
    const pUp = Math.pow(Math.cos((angleDeg * Math.PI) / 360), 2);
    const pDn = 1 - pUp;
    const u = t % 1;
    atomIn.setAttribute('cx', (132 + u * 100).toFixed(1));
    atomUp.setAttribute('cx', (310 + u * 234).toFixed(1));
    atomUp.setAttribute('cy', (110 - u * 44).toFixed(1));
    atomUp.setAttribute('opacity', pUp > 0.01 ? '1' : '0.15');
    atomDn.setAttribute('cx', (310 + u * 234).toFixed(1));
    atomDn.setAttribute('cy', (110 + u * 44).toFixed(1));
    atomDn.setAttribute('opacity', pDn > 0.01 ? '1' : '0.15');
    ratioTxt.textContent = `θ=${angleDeg}°: Up ${(pUp * 100).toFixed(0)}% / Down ${(pDn * 100).toFixed(0)}%`;
  }

  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const pauseBtn = ctrlBtn(running ? 'Pause beam' : 'Play beam', () => {
    running = !running;
    pauseBtn.textContent = running ? 'Pause beam' : 'Play beam';
    fig.classList.toggle('tut-paused', !running);
    if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  }, true);
  bar.append(
    pauseBtn,
    ...[0, 60, 90, 120, 180].map((deg) => ctrlBtn(`Tilt ${deg}°`, () => { angleDeg = deg; draw(); })),
  );
  fig.append(bar);
  draw();

  function tick(ts) {
    if (!running) return;
    t += Math.max(0, Math.min(0.05, (ts - last) / 1000)) * 0.9;
    last = ts;
    draw();
    rafId = requestAnimationFrame(tick);
  }
  if (running) { last = performance.now(); rafId = requestAnimationFrame(tick); }
  return () => { running = false; cancelAnimationFrame(rafId); };
}

// 8. INTERACTIVE GROVER AMPLITUDE AMPLIFICATION STEPPER (N = 8 STATES)
function mountGrover(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return () => {};
  svg.setAttribute('viewBox', '0 0 760 232');
  svg.innerHTML = '';

  svg.append(
    svgEl('rect', { x: 1, y: 1, width: 758, height: 230, rx: 12, fill: 'var(--bg2,#f8fafc)', stroke: 'var(--border,#cbd5e1)', 'stroke-width': 1.5 }),
    svgEl('line', { x1: 42, y1: 136, x2: 718, y2: 136, stroke: '#475569', 'stroke-width': 1.5 }),
    svgEl('text', { x: 34, y: 140, 'text-anchor': 'end', 'font-size': 10.5, fill: '#475569' }, '0'),
    svgEl('text', { x: 34, y: 44, 'text-anchor': 'end', 'font-size': 10.5, fill: '#475569' }, '+1'),
    svgEl('text', { x: 34, y: 204, 'text-anchor': 'end', 'font-size': 10.5, fill: '#475569' }, '−1'),
  );
  const meanLine = svgEl('line', { x1: 42, y1: 100, x2: 718, y2: 100, stroke: '#d97706', 'stroke-width': 1.8, 'stroke-dasharray': '6 4' });
  const header = svgEl('text', { x: 380, y: 26, 'text-anchor': 'middle', 'font-size': 12.5, 'font-weight': 700, fill: '#0f172a' }, '');
  svg.append(meanLine, header);

  const N = 8, target = 5;
  const bars = [], lbls = [], vals = [];
  for (let i = 0; i < N; i++) {
    const bx = 66 + i * 82;
    const rect = svgEl('rect', { x: bx, y: 100, width: 48, height: 36, rx: 5, fill: i === target ? '#16a34a' : '#94a3b8' });
    const lbl = svgEl('text', { x: bx + 24, y: 218, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': i === target ? 700 : 500, fill: i === target ? '#14532d' : '#475569' }, i.toString(2).padStart(3, '0'));
    const val = svgEl('text', { x: bx + 24, y: 94, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 700, fill: '#0f172a' }, '');
    svg.append(rect, lbl, val);
    bars.push(rect);
    lbls.push(lbl);
    vals.push(val);
  }

  let amps = Array(N).fill(1 / Math.sqrt(N));
  let stepNum = 0; // 0=init, odd=oracle, even=diffuser
  let timer = 0;
  let playing = !prefersReducedMotion();

  function draw() {
    const mean = amps.reduce((a, b) => a + b, 0) / N;
    const my = 136 - mean * 92;
    meanLine.setAttribute('y1', my.toFixed(1));
    meanLine.setAttribute('y2', my.toFixed(1));

    for (let i = 0; i < N; i++) {
      const a = amps[i];
      const h = Math.abs(a) * 92;
      const y = a >= 0 ? 136 - h : 136;
      bars[i].setAttribute('y', y.toFixed(1));
      bars[i].setAttribute('height', Math.max(2, h).toFixed(1));
      bars[i].setAttribute('fill', i === target ? (a < 0 ? '#dc2626' : '#16a34a') : '#94a3b8');
      vals[i].setAttribute('y', (a >= 0 ? y - 5 : y + h + 12).toFixed(1));
      vals[i].textContent = a.toFixed(2);
    }
    const pWin = (amps[target] * amps[target] * 100).toFixed(1);
    const iter = Math.floor(stepNum / 2);
    const phase = stepNum === 0 ? 'Initial Uniform Superposition' : stepNum % 2 === 1 ? `Iter ${iter + 1} · Oracle Flip (Marked |101⟩ negative)` : `Iter ${iter} · Diffuser Reflection`;
    header.textContent = `${phase}  |  P(|101⟩) = ${pWin}%${iter > 2 ? ' (Overshoot!)' : iter === 2 && stepNum % 2 === 0 ? ' (Optimal Peak!)' : ''}`;
  }

  function advance() {
    if (stepNum >= 8) {
      amps = Array(N).fill(1 / Math.sqrt(N));
      stepNum = 0;
    } else if (stepNum % 2 === 0) {
      amps[target] = -amps[target];
      stepNum += 1;
    } else {
      const m = amps.reduce((a, b) => a + b, 0) / N;
      amps = amps.map((a) => 2 * m - a);
      stepNum += 1;
    }
    draw();
  }

  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const playBtn = ctrlBtn(playing ? 'Pause auto-step' : 'Auto-step', () => {
    playing = !playing;
    playBtn.textContent = playing ? 'Pause auto-step' : 'Auto-step';
    if (playing) timer = setInterval(advance, 1600);
    else clearInterval(timer);
  }, true);
  bar.append(
    playBtn,
    ctrlBtn('Next Step (Oracle / Diffuser)', () => { playing = false; clearInterval(timer); playBtn.textContent = 'Auto-step'; advance(); }),
    ctrlBtn('Reset', () => { amps = Array(N).fill(1 / Math.sqrt(N)); stepNum = 0; draw(); }),
  );
  fig.append(bar);
  draw();
  if (playing) timer = setInterval(advance, 1600);
  return () => clearInterval(timer);
}

// Generic animation toolbar for CSS-animated SVGs (Pause/Play + Speed)
function mountCssControls(fig) {
  let paused = prefersReducedMotion();
  let speed = 1;
  if (paused) fig.classList.add('tut-paused');

  const bar = document.createElement('div');
  bar.className = 'tut-svg-bar';
  const toggleBtn = ctrlBtn(paused ? 'Play animation' : 'Pause animation', () => {
    paused = !paused;
    fig.classList.toggle('tut-paused', paused);
    toggleBtn.textContent = paused ? 'Play animation' : 'Pause animation';
  }, true);
  const speeds = [0.5, 1, 2];
  const spdBtns = speeds.map((s) => {
    const b = ctrlBtn(`${s}×`, () => {
      speed = s;
      fig.style.setProperty('--tut-speed', String(1 / speed));
      spdBtns.forEach((x, idx) => x.classList.toggle('primary', speeds[idx] === s));
    }, s === 1);
    return b;
  });
  bar.append(toggleBtn, ...spdBtns);
  fig.append(bar);
  return () => {};
}

const INTERACTIVE_HANDLERS = {
  bloch_sphere: mountBloch,
  double_slit: mountDoubleSlit,
  interference_waves: mountInterference,
  quantum_tunneling: mountTunneling,
  rabi_oscillation: mountRabi,
  decoherence_t1t2: mountDecoherence,
  stern_gerlach: mountSternGerlach,
  grover_amp: mountGrover,
  grover_haystack: mountGrover,
};

/**
 * Enhances all `<figure class="tut-fig">` diagrams inside `container` with live
 * interactive physics labs or Pause/Play/Speed animation controls.
 * Returns a single cleanup function to cancel all timers and rAF loops.
 */
export function enhanceTutorialDiagrams(container) {
  const cleanups = [];
  if (!container) return () => {};
  const figs = container.querySelectorAll('figure.tut-fig');
  for (const fig of figs) {
    if (fig.dataset.enhanced === '1') continue;
    fig.dataset.enhanced = '1';
    const key = fig.dataset.diagram || '';
    const fn = INTERACTIVE_HANDLERS[key] || mountCssControls;
    const stop = fn(fig);
    if (typeof stop === 'function') cleanups.push(stop);
  }
  return () => {
    for (const c of cleanups) {
      try { c(); } catch { /* ignore */ }
    }
  };
}
