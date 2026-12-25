/**
 * public/app/charts.js — dependency-free SVG charts for Sansqrit Visual 4.
 *
 * Every function returns an <svg> (or a wrapping <div>) element. Hover values use
 * the global [data-tip] tooltips from ui.js. Colours come from CSS variables so
 * light and dark themes work without redraw logic.
 */
import { h } from './ui.js';

/** Phase → colour. 0 is blue, the wheel runs through magenta (π/2), red-orange (π), green (3π/2). */
export function phaseColor(phase, sat = 72, light = 52) {
  const t = (((phase % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI);
  return `hsl(${(210 + 360 * t) % 360} ${sat}% ${light}%)`;
}
export function fmtPhase(p) {
  const t = (((p % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
  const table = [[0, '0'], [Math.PI / 4, 'π/4'], [Math.PI / 2, 'π/2'], [3 * Math.PI / 4, '3π/4'], [Math.PI, 'π'], [5 * Math.PI / 4, '5π/4'], [3 * Math.PI / 2, '3π/2'], [7 * Math.PI / 4, '7π/4']];
  for (const [v, s] of table) if (Math.abs(t - v) < 1e-6) return s;
  if (Math.abs(t - 2 * Math.PI) < 1e-6) return '0';
  return (t / Math.PI).toFixed(3) + 'π';
}
const pct = (x) => (x * 100 >= 10 ? (x * 100).toFixed(1) : (x * 100).toFixed(2)) + '%';

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v - 1e-12) return m * p;
  return 10 * p;
}

/**
 * Bar chart. items: [{label, value, color?, tip?}]
 * opts: {height=220, yLabel, max, percent=false, rotate=auto, barColor, minBar=2, onClick}
 */
export function barChart(items, opts = {}) {
  const H = opts.height || 220, n = items.length;
  const longest = items.reduce((m, it) => Math.max(m, String(it.label).length), 0);
  const rotate = opts.rotate ?? (n > 8 || longest > 5);
  const mb = rotate ? Math.min(90, 14 + longest * 5.6) : 24, ml = 44, mt = 10, mr = 8;
  const bw = Math.max(6, Math.min(44, opts.barWidth || (n ? 640 / n : 40)));
  const W = Math.max(opts.minWidth || 280, ml + mr + n * (bw + 4));
  const ymax = opts.max ?? niceMax(Math.max(...items.map(i => i.value), 1e-12));
  const ph = H - mt - mb;
  const svg = h('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': opts.ariaLabel || 'Bar chart' });
  for (let i = 0; i <= 4; i++) {
    const y = mt + ph - (ph * i) / 4, v = (ymax * i) / 4;
    svg.appendChild(h('line', { class: i ? 'gridline' : 'axis', x1: ml, x2: W - mr, y1: y, y2: y }));
    svg.appendChild(h('text', { x: ml - 6, y: y + 3.5, 'text-anchor': 'end' }, opts.percent ? (v * 100).toFixed(v * 100 < 10 && v ? 1 : 0) + '%' : fmtTick(v)));
  }
  if (opts.yLabel) svg.appendChild(h('text', { x: 10, y: mt + ph / 2, transform: `rotate(-90 10 ${mt + ph / 2})`, 'text-anchor': 'middle' }, opts.yLabel));
  items.forEach((it, i) => {
    const x = ml + 2 + i * (bw + 4), bh = Math.max(it.value > 0 ? (opts.minBar ?? 2) : 0, (ph * it.value) / ymax);
    const r = h('rect', { class: 'bar', x, y: mt + ph - bh, width: bw, height: bh, rx: 2, 'data-tip': it.tip || `${it.label}: ${opts.percent ? pct(it.value) : it.value}`, style: it.color || opts.barColor ? `fill:${it.color || opts.barColor}` : null });
    if (opts.onClick) { r.style.cursor = 'pointer'; r.addEventListener('click', () => opts.onClick(it, i)); }
    svg.appendChild(r);
    const tx = x + bw / 2, ty = mt + ph + 13;
    svg.appendChild(h('text', rotate ? { x: tx, y: ty, transform: `rotate(-60 ${tx} ${ty})`, 'text-anchor': 'end', class: 'mono' } : { x: tx, y: ty, 'text-anchor': 'middle', class: 'mono' }, it.label));
  });
  return svg;
}
function fmtTick(v) { if (v === 0) return '0'; if (v >= 1000) return (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k'; if (v < 0.01) return v.toExponential(0); return String(Number(v.toFixed(3))); }

/** Counts histogram from {bitstring: n}. Sorted by bitstring; `top` keeps the most frequent. */
export function countsChart(counts, opts = {}) {
  let entries = Object.entries(counts);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  const top = opts.top || 64;
  let truncated = 0;
  if (entries.length > top) { entries.sort((a, b) => b[1] - a[1]); truncated = entries.length - top; entries = entries.slice(0, top); }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const svg = barChart(entries.map(([k, v]) => ({ label: k, value: opts.asCounts ? v : v / total, tip: `|${k}⟩\n${v} of ${total} shots (${pct(v / total)})` })), { ...opts, percent: !opts.asCounts, yLabel: opts.asCounts ? 'Counts' : 'Frequency', ariaLabel: 'Measurement histogram' });
  if (!truncated) return svg;
  return h('div', svg, h('div', { class: 'small muted' }, `Showing the ${top} most frequent of ${top + truncated} outcomes.`));
}

/** Exact probabilities from a Float64Array over basis states. Hides near-zero states when there are many. */
export function probabilityChart(probs, nQubits, opts = {}) {
  const N = probs.length, items = [];
  const eps = N > 64 ? 1e-6 : -1;
  for (let i = 0; i < N; i++) if (probs[i] > eps) items.push({ label: i.toString(2).padStart(nQubits, '0'), value: probs[i], tip: `|${i.toString(2).padStart(nQubits, '0')}⟩\nP = ${pct(probs[i])}` });
  let note = null;
  if (items.length > 128) { items.sort((a, b) => b.value - a.value); const cut = items.length - 128; items.length = 128; items.sort((a, b) => (a.label < b.label ? -1 : 1)); note = `Showing the 128 most probable of ${128 + cut} non-zero states.`; }
  else if (N > 64) note = `${items.length} of ${N} basis states have non-zero probability.`;
  const svg = barChart(items, { ...opts, percent: true, yLabel: 'Probability', max: opts.max, ariaLabel: 'Probabilities' });
  return note ? h('div', svg, h('div', { class: 'small muted' }, note)) : svg;
}

/** Statevector bars: height = |amplitude|, colour = phase. state is interleaved Float64Array. */
export function statevectorChart(state, nQubits, opts = {}) {
  const N = state.length / 2, items = [];
  const eps = N > 64 ? 1e-6 : -1;
  for (let i = 0; i < N; i++) {
    const re = state[2 * i], im = state[2 * i + 1], mag = Math.hypot(re, im);
    if (mag <= eps) continue;
    const ph = Math.atan2(im, re), lab = i.toString(2).padStart(nQubits, '0');
    items.push({ label: lab, value: mag, color: mag < 1e-9 ? null : phaseColor(ph), tip: `|${lab}⟩\namplitude ${fmtC(re, im)}\n|a| = ${mag.toFixed(4)}   phase = ${fmtPhase(ph)}\nP = ${pct(mag * mag)}` });
  }
  let note = null;
  if (items.length > 128) { items.sort((a, b) => b.value - a.value); const cut = items.length - 128; items.length = 128; items.sort((a, b) => (a.label < b.label ? -1 : 1)); note = `Showing the 128 largest of ${128 + cut} non-zero amplitudes.`; }
  const svg = barChart(items, { ...opts, yLabel: 'Amplitude', max: 1, ariaLabel: 'State vector' });
  return h('div', { class: 'row', style: 'align-items:flex-start;gap:16px' }, h('div', { class: 'grow', style: 'overflow:auto' }, svg, note && h('div', { class: 'small muted' }, note)), phaseWheel(72));
}
export function fmtC(re, im, d = 3) {
  const z = (x) => (Math.abs(x) < 5e-10 ? 0 : x);
  re = z(re); im = z(im);
  if (!im) return re.toFixed(d);
  if (!re) return im.toFixed(d) + 'i';
  return `${re.toFixed(d)} ${im < 0 ? '−' : '+'} ${Math.abs(im).toFixed(d)}i`;
}

/** Phase colour wheel legend. */
export function phaseWheel(size = 72) {
  const r = size / 2 - 12, c = size / 2 + 6, W = size + 12;
  const svg = h('svg', { class: 'chart', width: W, height: W, viewBox: `0 0 ${W} ${W}`, role: 'img', 'aria-label': 'Phase colour legend', style: 'flex:none' });
  const seg = 48;
  for (let i = 0; i < seg; i++) {
    const a0 = (2 * Math.PI * i) / seg, a1 = (2 * Math.PI * (i + 1)) / seg + 0.02;
    const p = (a, rr) => `${c + rr * Math.cos(-a)} ${c + rr * Math.sin(-a)}`;
    svg.appendChild(h('path', { d: `M${p(a0, r)} A${r} ${r} 0 0 0 ${p(a1, r)} L${p(a1, r * 0.55)} A${r * 0.55} ${r * 0.55} 0 0 1 ${p(a0, r * 0.55)}Z`, fill: phaseColor((a0 + a1) / 2) }));
  }
  const lab = [['0', r + 8, 0], ['π/2', 0, -r - 4], ['π', -r - 8, 0], ['3π/2', 0, r + 11]];
  for (const [t, dx, dy] of lab) svg.appendChild(h('text', { x: c + dx, y: c + dy + 3, 'text-anchor': 'middle', style: 'font-size:9px' }, t));
  svg.appendChild(h('text', { x: c, y: c + 3, 'text-anchor': 'middle', style: 'font-size:9px' }, 'phase'));
  return svg;
}

// ── 3-D helpers (orthographic with a slight tilt; drag to rotate) ───────────────
function rotator(svg, state, redraw) {
  svg.style.cursor = 'grab';
  svg.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY, a0 = state.az, e0 = state.el;
    svg.style.cursor = 'grabbing';
    const move = (ev) => { state.az = a0 + (ev.clientX - x0) * 0.01; state.el = Math.max(-1.5, Math.min(1.5, e0 + (ev.clientY - y0) * 0.01)); redraw(); };
    const up = () => { svg.style.cursor = 'grab'; removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
}
function project(p, az, el) {
  // rotate about z by az, then tilt by el about the screen x axis. Returns screen x (right), y (up), depth (towards viewer).
  const x1 = p.x * Math.cos(az) - p.y * Math.sin(az), y1 = p.x * Math.sin(az) + p.y * Math.cos(az), z1 = p.z;
  return { x: y1, y: z1 * Math.cos(el) - x1 * Math.sin(el), d: x1 * Math.cos(el) + z1 * Math.sin(el) };
}
function sphereFrame(g, c, R, az, el) {
  g.appendChild(h('circle', { cx: c, cy: c, r: R, fill: 'var(--bg2)', stroke: 'var(--border2)' }));
  const ring = (fn, dash) => {
    let front = '', back = '';
    for (let i = 0; i <= 72; i++) {
      const a = (2 * Math.PI * i) / 72, p = project(fn(a), az, el), cmd = `${c + R * p.x} ${c - R * p.y}`;
      if (p.d >= 0) { front += (front && !front.endsWith('M') ? 'L' : 'M') + cmd + ' '; back += 'M'; } else { back += (back && !back.endsWith('M') ? 'L' : 'M') + cmd + ' '; front += 'M'; }
    }
    const clean = (s) => s.replace(/M(?=M)/g, '').replace(/M\s*$/, '');
    g.appendChild(h('path', { d: clean(back), fill: 'none', stroke: 'var(--border2)', 'stroke-dasharray': '2 3' }));
    g.appendChild(h('path', { d: clean(front), fill: 'none', stroke: 'var(--border-strong)', 'stroke-dasharray': dash || null }));
  };
  ring(a => ({ x: Math.cos(a), y: Math.sin(a), z: 0 }));
  ring(a => ({ x: Math.cos(a), y: 0, z: Math.sin(a) }));
  ring(a => ({ x: 0, y: Math.cos(a), z: Math.sin(a) }));
}

/** Bloch sphere for a vector {x,y,z}. opts: {size=180, label} */
export function blochSphere(vec, opts = {}) {
  const S = opts.size || 180, c = S / 2, R = S / 2 - 22;
  const st = { az: opts.az ?? -0.5, el: opts.el ?? 0.35 };
  const svg = h('svg', { class: 'chart', width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: 'img', 'aria-label': 'Bloch sphere' });
  const draw = () => {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    sphereFrame(svg, c, R, st.az, st.el);
    const axes = [['x', { x: 1, y: 0, z: 0 }], ['y', { x: 0, y: 1, z: 0 }], ['|0⟩', { x: 0, y: 0, z: 1 }], ['|1⟩', { x: 0, y: 0, z: -1 }]];
    for (const [t, v] of axes) {
      const p = project(v, st.az, st.el);
      svg.appendChild(h('line', { x1: c, y1: c, x2: c + R * p.x, y2: c - R * p.y, stroke: 'var(--border-strong)', 'stroke-dasharray': p.d < 0 ? '2 3' : null }));
      svg.appendChild(h('text', { x: c + (R + 11) * p.x, y: c - (R + 11) * p.y + 3.5, 'text-anchor': 'middle' }, t));
    }
    const len = Math.hypot(vec.x, vec.y, vec.z);
    const p = project(vec, st.az, st.el);
    svg.appendChild(h('line', { x1: c, y1: c, x2: c + R * p.x, y2: c - R * p.y, stroke: 'var(--primary)', 'stroke-width': 2.5, 'stroke-linecap': 'round', opacity: p.d < 0 ? 0.55 : 1 }));
    svg.appendChild(h('circle', { cx: c + R * p.x, cy: c - R * p.y, r: 4.5, fill: 'var(--primary)', stroke: 'var(--bg)', 'stroke-width': 1.5, 'data-tip': `⟨X⟩ = ${vec.x.toFixed(3)}\n⟨Y⟩ = ${vec.y.toFixed(3)}\n⟨Z⟩ = ${vec.z.toFixed(3)}\n|r| = ${len.toFixed(3)}${len < 0.999 ? ' (mixed: entangled or noisy)' : ''}` }));
    if (opts.label) svg.appendChild(h('text', { x: 6, y: 13, style: 'font-weight:600;fill:var(--text)' }, opts.label));
  };
  draw(); rotator(svg, st, draw);
  return svg;
}

/**
 * Q-sphere. nodes from core statevector.qsphere(): [{label, probability, phase, x, y, z}].
 * Node radius ∝ sqrt(probability) (area ∝ probability), colour = phase, a line from the centre to each node.
 */
export function qsphere(nodes, opts = {}) {
  const S = opts.size || 300, c = S / 2, R = S / 2 - 34;
  const st = { az: -0.6, el: 0.32 };
  const svg = h('svg', { class: 'chart', width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: 'img', 'aria-label': 'Q-sphere' });
  const draw = () => {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    sphereFrame(svg, c, R, st.az, st.el);
    const pts = nodes.map(nd => ({ nd, p: project(nd, st.az, st.el) })).sort((a, b) => a.p.d - b.p.d);
    for (const { nd, p } of pts) {
      const x = c + R * p.x, y = c - R * p.y, col = phaseColor(nd.phase), op = p.d < 0 ? 0.55 : 1;
      svg.appendChild(h('line', { x1: c, y1: c, x2: x, y2: y, stroke: col, 'stroke-width': 1 + 2.5 * nd.probability, opacity: op * (0.35 + 0.65 * Math.sqrt(nd.probability)) }));
      svg.appendChild(h('circle', { cx: x, cy: y, r: 3 + 13 * Math.sqrt(nd.probability), fill: col, opacity: op, stroke: 'var(--bg)', 'stroke-width': 1, 'data-tip': `|${nd.label}⟩\nP = ${pct(nd.probability)}\nphase = ${fmtPhase(nd.phase)}` }));
      if (nodes.length <= 16) svg.appendChild(h('text', { x: x + (p.x >= 0 ? 1 : -1) * (8 + 13 * Math.sqrt(nd.probability)), y: y + 3.5, 'text-anchor': p.x >= 0 ? 'start' : 'end', class: 'mono', opacity: op }, `|${nd.label}⟩`));
    }
  };
  draw(); rotator(svg, st, draw);
  return svg;
}

/** Phase disk (per-qubit glyph): fill = P(|1⟩), radial line = phase of ρ01, ring thickness = purity. */
export function phaseDisk(b, size = 28) {
  const c = size / 2, r = size / 2 - 3;
  const p1 = Math.max(0, Math.min(1, (1 - b.z) / 2));
  const phase = Math.atan2(b.y, b.x), coh = Math.hypot(b.x, b.y);
  const purity = b.purity ?? 0.5 * (1 + b.x * b.x + b.y * b.y + b.z * b.z);
  const svg = h('svg', { class: 'chart', width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'data-tip': `P(|1⟩) = ${pct(p1)}\nphase = ${coh > 1e-6 ? fmtPhase(phase) : '—'}\npurity = ${purity.toFixed(3)}${purity < 0.999 ? ' (entangled / mixed)' : ''}` });
  svg.appendChild(h('circle', { cx: c, cy: c, r, fill: 'var(--bg)', stroke: 'var(--border2)' }));
  if (p1 > 1e-6) {
    if (p1 > 0.99999) svg.appendChild(h('circle', { cx: c, cy: c, r, fill: 'var(--primary)', opacity: .8 }));
    else { const a = 2 * Math.PI * p1, x = c + r * Math.sin(a), y = c - r * Math.cos(a); svg.appendChild(h('path', { d: `M${c} ${c} L${c} ${c - r} A${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x} ${y}Z`, fill: 'var(--primary)', opacity: .8 })); }
  }
  svg.appendChild(h('circle', { cx: c, cy: c, r, fill: 'none', stroke: 'var(--text)', 'stroke-width': 0.6 + 2 * Math.max(0, 2 * purity - 1) }));
  if (coh > 1e-6) svg.appendChild(h('line', { x1: c, y1: c, x2: c + r * Math.cos(phase), y2: c - r * Math.sin(phase), stroke: 'var(--text)', 'stroke-width': 1.5 }));
  return svg;
}

/**
 * Line chart. series: [{name, color?, points:[{x,y}] , dash?, band?:[{x,lo,hi}]}]
 * opts: {width=560,height=240,xLabel,yLabel,xLog,yLog,yMin,yMax,markers}
 */
export function lineChart(series, opts = {}) {
  const W = opts.width || 560, H = opts.height || 240, ml = 52, mr = 12, mt = 10, mb = 34;
  const palette = ['var(--primary)', 'var(--series2)', 'var(--teal)', 'var(--purple)', 'var(--lemon)', 'var(--pink)', 'var(--gray)'];
  const all = series.flatMap(s => s.points);
  const svg = h('svg', { class: 'chart', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.ariaLabel || 'Line chart' });
  if (!all.length) { svg.appendChild(h('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, 'No data yet')); return svg; }
  const tx = opts.xLog ? Math.log10 : (v) => v, ty = opts.yLog ? (v) => Math.log10(Math.max(v, 1e-300)) : (v) => v;
  let x0 = Math.min(...all.map(p => tx(p.x))), x1 = Math.max(...all.map(p => tx(p.x)));
  const ys = all.map(p => p.y).filter(v => !opts.yLog || v > 0);
  let y0 = opts.yMin !== undefined ? ty(opts.yMin) : Math.min(...ys.map(ty)), y1 = opts.yMax !== undefined ? ty(opts.yMax) : Math.max(...ys.map(ty));
  if (x1 === x0) { x0 -= 0.5; x1 += 0.5; }
  if (y1 === y0) { y0 -= 0.5; y1 += 0.5; }
  if (opts.yMin === undefined && opts.yMax === undefined) { const pad = (y1 - y0) * 0.06; y0 -= pad; y1 += pad; }
  const X = (v) => ml + ((tx(v) - x0) / (x1 - x0)) * (W - ml - mr), Y = (v) => mt + (1 - (ty(v) - y0) / (y1 - y0)) * (H - mt - mb);
  const fmt = (v, log) => { const r = log ? Math.pow(10, v) : v; return Math.abs(r) >= 1e4 || (Math.abs(r) < 1e-3 && r !== 0) ? r.toExponential(0) : String(Number(r.toPrecision(3))); };
  for (let i = 0; i <= 4; i++) {
    const yv = y0 + ((y1 - y0) * i) / 4, y = mt + (1 - i / 4) * (H - mt - mb);
    svg.appendChild(h('line', { class: 'gridline', x1: ml, x2: W - mr, y1: y, y2: y }));
    svg.appendChild(h('text', { x: ml - 6, y: y + 3.5, 'text-anchor': 'end' }, fmt(yv, opts.yLog)));
    const xv = x0 + ((x1 - x0) * i) / 4, x = ml + (i / 4) * (W - ml - mr);
    svg.appendChild(h('text', { x, y: H - mb + 14, 'text-anchor': 'middle' }, fmt(xv, opts.xLog)));
  }
  svg.appendChild(h('line', { class: 'axis', x1: ml, x2: W - mr, y1: H - mb, y2: H - mb }));
  if (opts.xLabel) svg.appendChild(h('text', { x: (ml + W - mr) / 2, y: H - 4, 'text-anchor': 'middle' }, opts.xLabel));
  if (opts.yLabel) svg.appendChild(h('text', { x: 11, y: (mt + H - mb) / 2, transform: `rotate(-90 11 ${(mt + H - mb) / 2})`, 'text-anchor': 'middle' }, opts.yLabel));
  for (const hl of opts.hlines || []) { const y = Y(hl.y); svg.appendChild(h('line', { x1: ml, x2: W - mr, y1: y, y2: y, stroke: hl.color || 'var(--success)', 'stroke-dasharray': '4 3' })); svg.appendChild(h('text', { x: W - mr - 2, y: y - 4, 'text-anchor': 'end', style: `fill:${hl.color || 'var(--success)'}` }, hl.label || '')); }
  series.forEach((s, si) => {
    const col = s.color || palette[si % palette.length];
    const pts = s.points.filter(p => Number.isFinite(p.y) && (!opts.yLog || p.y > 0));
    if (s.band) { const up = s.band.map(b => `${X(b.x)} ${Y(b.hi)}`), dn = s.band.slice().reverse().map(b => `${X(b.x)} ${Y(b.lo)}`); svg.appendChild(h('path', { d: 'M' + up.concat(dn).join('L') + 'Z', fill: col, opacity: .12 })); }
    if (pts.length > 1 && !s.pointsOnly) svg.appendChild(h('polyline', { points: pts.map(p => `${X(p.x)},${Y(p.y)}`).join(' '), fill: 'none', stroke: col, 'stroke-width': 1.8, 'stroke-dasharray': s.dash || null, 'stroke-linejoin': 'round' }));
    if (opts.markers || s.pointsOnly || pts.length <= 40) for (const p of pts) svg.appendChild(h('circle', { cx: X(p.x), cy: Y(p.y), r: 3, fill: col, stroke: 'var(--bg)', 'data-tip': `${s.name ? s.name + '\n' : ''}${opts.xLabel || 'x'} = ${fmt(tx(p.x), opts.xLog)}\n${opts.yLabel || 'y'} = ${Number(p.y.toPrecision(5))}${p.tip ? '\n' + p.tip : ''}` }));
  });
  const named = series.filter(s => s.name);
  if (named.length > 1 || opts.legend) {
    return h('div', svg, h('div', { class: 'legend', style: `padding-left:${ml}px` }, series.map((s, si) => s.name && h('span', h('i', { style: `background:${s.color || palette[si % palette.length]}` }), s.name))));
  }
  return svg;
}

/**
 * Heatmap of a complex or real matrix. data: {rows, cols, get(r,c) → [re, im] | number}
 * mode: 'complex' (brightness = |z|, hue = phase) | 'real' (diverging) | 'mag'
 */
export function heatmap(data, opts = {}) {
  const { rows, cols } = data, mode = opts.mode || 'complex';
  const cell = Math.max(3, Math.min(opts.cell || 26, Math.floor((opts.maxSize || 420) / Math.max(rows, cols))));
  const ml = opts.labels ? 8 + 6 * String(opts.labels[opts.labels.length - 1] || '').length : 4, mt = opts.labels && cols <= 16 ? 14 : 4;
  const W = ml + cols * cell + 4, H = mt + rows * cell + 4;
  const svg = h('svg', { class: 'chart', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.ariaLabel || 'Matrix heatmap' });
  let vmax = opts.vmax || 0;
  if (!vmax) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const v = data.get(r, c); vmax = Math.max(vmax, typeof v === 'number' ? Math.abs(v) : Math.hypot(v[0], v[1])); }
  vmax = vmax || 1;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const v = data.get(r, c);
    let fill, tip;
    if (typeof v === 'number') { const t = Math.max(-1, Math.min(1, v / vmax)); fill = mode === 'mag' ? `color-mix(in srgb, var(--primary) ${Math.round(Math.abs(t) * 100)}%, var(--bg2))` : (t >= 0 ? `color-mix(in srgb, var(--primary) ${Math.round(t * 100)}%, var(--bg2))` : `color-mix(in srgb, var(--brand) ${Math.round(-t * 100)}%, var(--bg2))`); tip = Number(v.toPrecision(5)); }
    else { const mag = Math.hypot(v[0], v[1]); fill = mag < 1e-12 ? 'var(--bg2)' : `color-mix(in srgb, ${phaseColor(Math.atan2(v[1], v[0]))} ${Math.round(Math.min(1, mag / vmax) * 100)}%, var(--bg2))`; tip = `${fmtC(v[0], v[1], 4)}\n|z| = ${mag.toFixed(4)}  phase = ${mag < 1e-12 ? '—' : fmtPhase(Math.atan2(v[1], v[0]))}`; }
    const lab = opts.labels ? `[${opts.labels[r]}, ${opts.labels[c]}]` : `[${r}, ${c}]`;
    svg.appendChild(h('rect', { x: ml + c * cell, y: mt + r * cell, width: cell - (cell > 5 ? 1 : 0), height: cell - (cell > 5 ? 1 : 0), fill, 'data-tip': `${lab}\n${tip}` }));
  }
  if (opts.labels && cell >= 10) for (let r = 0; r < rows; r++) svg.appendChild(h('text', { x: ml - 4, y: mt + r * cell + cell / 2 + 3, 'text-anchor': 'end', class: 'mono', style: 'font-size:9px' }, opts.labels[r]));
  return svg;
}

/** Sparkline of numbers. */
export function sparkline(values, opts = {}) {
  const W = opts.width || 96, H = opts.height || 24;
  const svg = h('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` });
  if (values.length < 2) return svg;
  const lo = Math.min(...values), hi = Math.max(...values), sp = hi - lo || 1;
  svg.appendChild(h('polyline', { fill: 'none', stroke: opts.color || 'var(--primary)', 'stroke-width': 1.5, points: values.map((v, i) => `${(i / (values.length - 1)) * (W - 2) + 1},${H - 2 - ((v - lo) / sp) * (H - 4)}`).join(' ') }));
  return svg;
}

/** Horizontal stacked "share" bar: parts [{label, value, color}] */
export function shareBar(parts, opts = {}) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return h('div', h('div', { style: `display:flex;height:${opts.height || 10}px;border-radius:5px;overflow:hidden;background:var(--bg3)` }, parts.map(p => h('div', { style: `width:${(100 * p.value) / total}%;background:${p.color}`, 'data-tip': `${p.label}: ${p.tip || p.value}` }))),
    h('div', { class: 'legend', style: 'margin-top:6px' }, parts.map(p => h('span', h('i', { style: `background:${p.color}` }), `${p.label} ${p.tip || ''}`))));
}

/** Coupling-map / graph drawing. nodes: [{id, x?, y?, label?, color?}], edges: [[a,b]] ; auto circular layout when no coordinates. */
export function graphView(nodes, edges, opts = {}) {
  const S = opts.size || 320, pad = 18;
  let pts = nodes.map((n, i) => (n.x !== undefined ? { x: n.x, y: n.y } : { x: Math.cos((2 * Math.PI * i) / nodes.length), y: Math.sin((2 * Math.PI * i) / nodes.length) }));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = Math.min((S - 2 * pad) / ((x1 - x0) || 1), (S - 2 * pad) / ((y1 - y0) || 1));
  const W = ((x1 - x0) || 1) * sc + 2 * pad, H = ((y1 - y0) || 1) * sc + 2 * pad;
  pts = pts.map(p => ({ x: pad + (p.x - x0) * sc, y: pad + (p.y - y0) * sc }));
  const r = Math.max(3, Math.min(11, sc * 0.28));
  const svg = h('svg', { class: 'chart', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.ariaLabel || 'Coupling map' });
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  for (const e of edges) { const a = pts[idx.get(e[0])], b = pts[idx.get(e[1])]; if (a && b) svg.appendChild(h('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: (opts.edgeColor && opts.edgeColor(e)) || 'var(--border-strong)', 'stroke-width': (opts.edgeWidth && opts.edgeWidth(e)) || 1.5 })); }
  nodes.forEach((n, i) => {
    svg.appendChild(h('circle', { cx: pts[i].x, cy: pts[i].y, r, fill: n.color || 'var(--bg)', stroke: n.stroke || 'var(--primary)', 'stroke-width': 1.5, 'data-tip': n.tip || `qubit ${n.id}` }));
    if (r >= 8) svg.appendChild(h('text', { x: pts[i].x, y: pts[i].y + 3.5, 'text-anchor': 'middle', style: `font-size:9px;fill:${n.textColor || 'var(--text)'}` }, n.label ?? n.id));
  });
  return svg;
}
