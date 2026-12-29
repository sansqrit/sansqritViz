/**
 * public/app/circuit_canvas.js — SVG circuit diagram used by the composer and by
 * read-only previews (notebook outputs, transpiler views, algorithm gallery).
 *
 * Grid model: `columns` is an array of columns, each an array of ops whose vertical
 * spans do not overlap. Qubit 0 is the top wire. The classical register is drawn as
 * one double line under the qubits; measurements show the bit they write.
 */
import { h, css } from './ui.js';
import { phaseDisk } from './charts.js';
import { GATES, gateDef, hasGate } from '/core/gates.js';
import { formatAngle } from '/core/expr.js';

export const CELL = 50, ROW = 46, LEFT = 66, TOP = 14, BOX = 34;

/** Rows an op occupies in its column: [min, max]. */
export function opSpan(op, nq) {
  const g = GATES[op.gate];
  const qs = [...(op.qubits || []), ...(op.controls || [])];
  if (g && g.kind === 'barrier' && !qs.length) return [0, nq - 1];
  return [Math.min(...qs), Math.max(...qs)];
}

/** Can `op` be placed in `column` without overlapping (ignoring `skip`)? */
export function fits(column, op, nq, skip) {
  const [a, b] = opSpan(op, nq);
  for (const o of column) { if (o === skip) continue; const [c, d] = opSpan(o, nq); if (a <= d && c <= b) return false; }
  return true;
}

/** ASAP layout of a flat op list into columns (keeps the relative order of ops that share a qubit or a classical bit). */
export function layoutColumns(circuit) {
  const nq = circuit.qubits;
  const level = new Array(nq).fill(0);
  const clevel = new Array(Math.max(1, Number(circuit.clbits) || 0)).fill(0);
  const cols = [];
  for (const op of circuit.ops || []) {
    const [a, b] = opSpan(op, nq);
    let l = 0;
    for (let q = a; q <= b; q++) l = Math.max(l, level[q]);
    const cbs = [...(op.clbits || []), ...((op.cond && op.cond.bits) || [])];
    for (const c of cbs) l = Math.max(l, clevel[c] || 0);
    (cols[l] = cols[l] || []).push(op);
    for (let q = a; q <= b; q++) level[q] = l + 1;
    for (const c of cbs) clevel[c] = l + 1;
  }
  for (let i = 0; i < cols.length; i++) if (!cols[i]) cols[i] = [];
  return cols.filter(c => c.length);
}

/** Flat op list from columns (top to bottom inside a column). */
export function flatten(columns, nq) {
  const out = [];
  for (const col of columns) for (const op of [...col].sort((x, y) => opSpan(x, nq)[0] - opSpan(y, nq)[0])) out.push(op);
  return out;
}

export function gridSize(nq, ncols, hasClassical) {
  return { width: LEFT + Math.max(ncols + 1, 8) * CELL + 46, height: TOP + nq * ROW + (hasClassical ? 34 : 8) };
}
export const colX = (c) => LEFT + c * CELL + CELL / 2;
export const rowY = (q) => TOP + q * ROW + ROW / 2;
/** Grid cell under a point given in SVG user units. `between` is true near a column boundary (insert a new column). */
export function cellAt(x, y, nq, ncols) {
  const fc = (x - LEFT) / CELL;
  const col = Math.max(0, Math.min(ncols, Math.floor(fc)));
  const frac = fc - Math.floor(fc);
  const row = Math.max(0, Math.min(nq - 1, Math.floor((y - TOP) / ROW)));
  return { col, row, between: fc >= 0 && fc < ncols && (frac < 0.16 || frac > 0.84), insertAt: frac > 0.5 ? col + 1 : col };
}

function paramText(p) {
  if (typeof p === 'number') return formatAngle(p, 3);
  const s = String(p);
  return s.length > 7 ? s.slice(0, 6) + '…' : s;
}
function groupOf(op, custom) {
  if (custom) return 'custom';
  const g = GATES[op.gate];
  return g ? g.group : 'custom';
}
/** Human description used in tooltips. */
export function describeOp(op, customDefs = {}) {
  const custom = customDefs[op.gate];
  const name = custom ? `${op.gate} (custom gate)` : hasGate(op.gate) ? gateDef(op.gate).name : op.gate;
  const lines = [name];
  if (op.params && op.params.length) { const names = custom ? custom.params || [] : gateDef(op.gate).params; lines.push(op.params.map((p, i) => `${names[i] || 'p' + i} = ${typeof p === 'number' ? formatAngle(p, 5) : p}`).join(', ')); }
  lines.push(`qubits ${op.qubits.join(', ')}` + (op.controls && op.controls.length ? ` · extra controls ${op.controls.join(', ')}` : ''));
  if (op.clbits) lines.push(`writes c[${op.clbits[0]}]`);
  if (op.cond) lines.push(`only if c[${op.cond.bits.join(',')}] = ${op.cond.value}`);
  return lines.join('\n');
}

/**
 * Draw one op into a <g>. Returns the group; `g.dataset` is not used — callers attach handlers.
 */
export function drawOp(op, col, nq, customDefs = {}) {
  const x = colX(col);
  const custom = customDefs[op.gate];
  const def = custom ? null : (hasGate(op.gate) ? gateDef(op.gate) : null);
  const grp = groupOf(op, custom || !def);
  const color = `var(--g-${grp})`;
  const g = h('g', { class: 'cg', 'data-tip': describeOp(op, customDefs), tabindex: -1 });
  const box = (q, label, sub, w = BOX, hgt = BOX) => {
    g.appendChild(h('rect', { class: 'cg-box', x: x - w / 2, y: rowY(q) - hgt / 2, width: w, height: hgt, rx: 4, fill: color }));
    const small = label.length > 3;
    g.appendChild(h('text', { class: 'cg-label', x, y: rowY(q) + (sub ? -1 : 4.5), 'text-anchor': 'middle', style: small ? 'font-size:10px' : null }, label));
    if (sub) g.appendChild(h('text', { class: 'cg-sub', x, y: rowY(q) + 11, 'text-anchor': 'middle' }, sub));
  };
  const dot = (q) => g.appendChild(h('circle', { class: 'cg-dot', cx: x, cy: rowY(q), r: 5, fill: color }));
  const vline = (a, b, dashed) => g.appendChild(h('line', { class: 'cg-line', x1: x, x2: x, y1: rowY(a), y2: rowY(b), stroke: color, 'stroke-width': 2, 'stroke-dasharray': dashed ? '4 4' : null }));
  const sub = op.params && op.params.length ? op.params.map(paramText).join(',') : null;

  if (def && def.kind === 'barrier') {
    const [a, b] = opSpan(op, nq);
    g.appendChild(h('rect', { x: x - 7, y: rowY(a) - ROW / 2 + 3, width: 14, height: (b - a + 1) * ROW - 6, fill: 'transparent' }));
    g.appendChild(h('line', { x1: x, x2: x, y1: rowY(a) - ROW / 2 + 4, y2: rowY(b) + ROW / 2 - 4, stroke: 'var(--text3)', 'stroke-width': 2, 'stroke-dasharray': '3 4' }));
    return g;
  }
  if (def && def.kind === 'measure') {
    const q = op.qubits[0], y = rowY(q);
    g.appendChild(h('rect', { class: 'cg-box', x: x - BOX / 2, y: y - BOX / 2, width: BOX, height: BOX, rx: 4, fill: color }));
    g.appendChild(h('path', { d: `M${x - 9} ${y + 4} A9 9 0 0 1 ${x + 9} ${y + 4}`, fill: 'none', stroke: '#fff', 'stroke-width': 1.6 }));
    g.appendChild(h('line', { x1: x, y1: y + 4, x2: x + 7, y2: y - 8, stroke: '#fff', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
    g.appendChild(h('text', { class: 'cg-sub', x, y: y + 14, 'text-anchor': 'middle' }, `c${op.clbits ? op.clbits[0] : '?'}`));
    return g;
  }
  const allQ = [...op.qubits, ...(op.controls || [])];
  const lo = Math.min(...allQ), hi = Math.max(...allQ);
  if (hi > lo) vline(lo, hi);
  for (const c of op.controls || []) dot(c);

  if (custom || !def || def.id === 'unitary' || (def.kind === 'unitary' && !def.ctrl && !def.variadic && def.nq > 1 && def.id !== 'swap')) {
    // multi-qubit box spanning its own qubits, with port numbers
    const a = Math.min(...op.qubits), b = Math.max(...op.qubits);
    const label = op.label || (custom ? op.gate : def ? def.label : op.gate);
    g.appendChild(h('rect', { class: 'cg-box', x: x - BOX / 2 - 2, y: rowY(a) - BOX / 2, width: BOX + 4, height: rowY(b) - rowY(a) + BOX, rx: 4, fill: color }));
    const mid = (rowY(a) + rowY(b)) / 2;
    g.appendChild(h('text', { class: 'cg-label', x: x + (op.qubits.length > 1 ? 3 : 0), y: mid + (sub ? -1 : 4), 'text-anchor': 'middle', style: label.length > 3 ? 'font-size:9.5px' : null }, label.length > 6 ? label.slice(0, 5) + '…' : label));
    if (sub) g.appendChild(h('text', { class: 'cg-sub', x: x + 3, y: mid + 11, 'text-anchor': 'middle' }, sub));
    if (op.qubits.length > 1) op.qubits.forEach((q, i) => g.appendChild(h('text', { class: 'cg-port', x: x - BOX / 2 + 2, y: rowY(q) + 3, 'text-anchor': 'start' }, i)));
  } else if (def.id === 'swap' || def.base === 'swap') {
    const targets = def.base === 'swap' ? op.qubits.slice(1) : op.qubits;
    if (def.base === 'swap') dot(op.qubits[0]);
    for (const q of targets) { const y = rowY(q); g.appendChild(h('rect', { x: x - 12, y: y - 12, width: 24, height: 24, fill: 'transparent' })); g.appendChild(h('path', { d: `M${x - 7} ${y - 7}L${x + 7} ${y + 7}M${x - 7} ${y + 7}L${x + 7} ${y - 7}`, stroke: color, 'stroke-width': 2.4, 'stroke-linecap': 'round' })); }
  } else if (def.ctrl || def.variadic === 'controls') {
    const nc = def.variadic === 'controls' ? op.qubits.length - 1 : def.ctrl;
    op.qubits.slice(0, nc).forEach(dot);
    const t = op.qubits[op.qubits.length - 1], y = rowY(t);
    if (def.base === 'x') {
      g.appendChild(h('circle', { class: 'cg-box', cx: x, cy: y, r: 12, fill: color }));
      g.appendChild(h('path', { d: `M${x - 7} ${y}H${x + 7}M${x} ${y - 7}V${y + 7}`, stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round' }));
    } else if (def.base === 'z') dot(t);
    else box(t, GATES[def.base].label, sub);
  } else box(op.qubits[0], op.label || def.label, sub);

  if (op.cond) {
    const top = rowY(lo) - BOX / 2 - 3;
    g.appendChild(h('text', { class: 'cg-cond', x, y: top, 'text-anchor': 'middle' }, `c${op.cond.bits.length === 1 ? op.cond.bits[0] : ''}=${op.cond.value}`));
  }
  return g;
}

/**
 * Render a circuit grid.
 * opts: { selected:Set<op>, marker:number|null (state shown after this many columns), bloch:[{x,y,z,purity}] per qubit,
 *         hint:{col,row,span:[a,b],insert:boolean}|null, readOnly, onOp(op, col, event, kind), onBackground(event), onLabel(q, event), compact }
 */
export function renderCircuit(model, opts = {}) {
  const nq = model.qubits, cols = model.columns, ncl = model.clbits || 0;
  const { width, height } = gridSize(nq, cols.length, ncl > 0);
  const extraRight = (opts.bloch ? 40 : 10) + (opts.chance && opts.bloch ? 58 : 0);
  const W = opts.compact ? LEFT + Math.max(cols.length, 1) * CELL + 16 : width + (opts.chance && opts.bloch ? 58 : 0);
  const svg = h('svg', { class: 'circuit', width: W, height, viewBox: `0 0 ${W} ${height}`, role: 'img', 'aria-label': `Circuit diagram: ${nq} qubits, ${cols.reduce((s, c) => s + c.length, 0)} operations` });
  const endX = W - extraRight;
  // column stripes + marker
  if (opts.marker !== null && opts.marker !== undefined) {
    const mx = LEFT + opts.marker * CELL;
    svg.appendChild(h('rect', { x: LEFT, y: TOP, width: Math.max(0, mx - LEFT), height: nq * ROW, fill: 'var(--primary)', opacity: 0.05 }));
    svg.appendChild(h('line', { x1: mx, x2: mx, y1: TOP - 6, y2: TOP + nq * ROW + 4, stroke: 'var(--primary)', 'stroke-width': 2 }));
    svg.appendChild(h('path', { d: `M${mx - 5} ${TOP - 10}h10l-5 7z`, fill: 'var(--primary)' }));
  }
  for (let q = 0; q < nq; q++) {
    const y = rowY(q);
    const lab = h('text', { class: 'cg-qlabel', x: LEFT - 12, y: y + 4, 'text-anchor': 'end' }, model.names && model.names[q] ? String(model.names[q]).slice(0, 7) : `q[${q}]`);
    if (opts.onLabel) { lab.style.cursor = 'pointer'; lab.addEventListener('click', (e) => opts.onLabel(q, e)); lab.setAttribute('data-tip', 'Click for qubit options'); }
    svg.appendChild(lab);
    svg.appendChild(h('line', { class: 'cg-wire', x1: LEFT - 6, x2: endX, y1: y, y2: y }));
    if (opts.bloch && opts.bloch[q]) {
      const b = opts.bloch[q];
      const d = phaseDisk(b, 26); d.setAttribute('x', endX + 6); d.setAttribute('y', y - 13); svg.appendChild(d);
      if (opts.chance) {
        const p1 = Math.max(0, Math.min(1, (1 - b.z) / 2));
        const bx = endX + 38, by = y - 11, bw = 46, bh = 22;
        const g = h('g', { 'data-tip': `q[${q}] inline chance: P(|1⟩) = ${(p1 * 100).toFixed(1)}% · purity ${(b.purity ?? 1).toFixed(3)}` });
        g.appendChild(h('rect', { x: bx, y: by, width: bw, height: bh, rx: 4, fill: 'var(--bg2)', stroke: 'var(--border2)' }));
        g.appendChild(h('rect', { x: bx + 1, y: by + 1, width: Math.max(0, (bw - 2) * p1), height: bh - 2, rx: 3, fill: 'var(--primary)', opacity: 0.28 }));
        g.appendChild(h('text', { class: 'cg-sub', x: bx + bw / 2, y: y + 3.5, 'text-anchor': 'middle', style: 'fill:var(--text);font-weight:600;font-size:10px' }, `${Math.round(p1 * 100)}%`));
        svg.appendChild(g);
      }
    }
  }
  if (ncl > 0) {
    const y = TOP + nq * ROW + 14;
    svg.appendChild(h('text', { class: 'cg-qlabel', x: LEFT - 12, y: y + 4, 'text-anchor': 'end' }, `c[${ncl}]`));
    svg.appendChild(h('line', { class: 'cg-cwire', x1: LEFT - 6, x2: endX, y1: y - 1.5, y2: y - 1.5 }));
    svg.appendChild(h('line', { class: 'cg-cwire', x1: LEFT - 6, x2: endX, y1: y + 1.5, y2: y + 1.5 }));
  }
  if (opts.hint) {
    const { col, span, insert } = opts.hint;
    if (insert) svg.appendChild(h('line', { x1: LEFT + col * CELL, x2: LEFT + col * CELL, y1: TOP, y2: TOP + nq * ROW, stroke: 'var(--primary)', 'stroke-width': 3, 'stroke-linecap': 'round' }));
    else svg.appendChild(h('rect', { x: LEFT + col * CELL + 4, y: TOP + span[0] * ROW + 3, width: CELL - 8, height: (span[1] - span[0] + 1) * ROW - 6, rx: 6, fill: 'var(--primary)', opacity: 0.14, stroke: 'var(--primary)', 'stroke-dasharray': '4 3' }));
  }
  cols.forEach((col, ci) => {
    for (const op of col) {
      const g = drawOp(op, ci, nq, model.gates || {});
      if (opts.selected && opts.selected.has(op)) g.classList.add('sel');
      if (opts.marker !== null && opts.marker !== undefined && ci >= opts.marker) g.classList.add('dim');
      if (!opts.readOnly && opts.onOp) {
        g.addEventListener('pointerdown', (e) => opts.onOp(op, ci, e, 'down'));
        g.addEventListener('dblclick', (e) => opts.onOp(op, ci, e, 'dbl'));
        g.addEventListener('contextmenu', (e) => { e.preventDefault(); opts.onOp(op, ci, e, 'menu'); });
      }
      svg.appendChild(g);
    }
  });
  if (opts.dividers) for (let c = 1; c < cols.length; c++) svg.appendChild(h('line', { x1: LEFT + c * CELL, x2: LEFT + c * CELL, y1: TOP, y2: TOP + nq * ROW, stroke: 'var(--border2)', 'stroke-dasharray': '2 4', 'pointer-events': 'none' }));
  for (const p of opts.probes || []) {
    if (p.qubit >= nq || p.col > cols.length) continue;
    const x = LEFT + p.col * CELL, y = rowY(p.qubit) - 17;
    svg.appendChild(h('rect', { x: x - 17, y: y - 8, width: 34, height: 13, rx: 6, fill: 'var(--bg)', stroke: 'var(--primary)' }));
    svg.appendChild(h('text', { class: 'cg-sub', x, y: y + 2, 'text-anchor': 'middle', style: 'fill:var(--primary)' }, p.text));
  }
  if (opts.onBackground) svg.addEventListener('pointerdown', (e) => { if (!e.target.closest('.cg') && !e.target.closest('.cg-qlabel')) opts.onBackground(e); });
  return svg;
}

/** Read-only preview of a circuit JSON (auto layout). */
export function circuitPreview(circuit, opts = {}) {
  css('circuit-canvas', CANVAS_CSS);   // previews are used on pages that never open the Composer
  const model = { qubits: circuit.qubits, clbits: circuit.clbits || 0, columns: layoutColumns(circuit), gates: circuit.gates || {} };
  const svg = renderCircuit(model, { readOnly: true, compact: true, ...opts });
  return h('div', { class: 'circuit-scroll' }, svg);
}

export const CANVAS_CSS = `
.circuit{display:block;user-select:none;-webkit-user-select:none}
.circuit-scroll{overflow:auto;max-width:100%}
.cg-wire{stroke:var(--wire);stroke-width:1.5}
.cg-cwire{stroke:var(--wire);stroke-width:1}
.cg-qlabel{font:500 12px var(--mono);fill:var(--text2)}
.cg{cursor:grab;outline:none}
.cg-box{stroke:rgba(0,0,0,.12);stroke-width:1}
.cg-label{font:600 13px var(--font);fill:var(--on-gate);pointer-events:none}
.cg-sub{font:500 8.5px var(--mono);fill:var(--on-gate);opacity:.92;pointer-events:none}
.cg-port{font:500 8px var(--mono);fill:var(--on-gate);opacity:.8;pointer-events:none}
.cg-cond{font:600 9px var(--mono);fill:var(--text2);pointer-events:none}
.cg.sel .cg-box,.cg.sel .cg-dot{stroke:var(--text);stroke-width:2.2}
.cg.sel .cg-line{stroke-width:3.4}
.cg.dim{opacity:.38}
.cg:hover .cg-box{filter:brightness(1.08)}
`;
