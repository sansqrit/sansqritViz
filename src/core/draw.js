/**
 * src/core/draw.js — pure drawing helpers for circuits (no DOM).
 *
 *   asciiDiagram(circuit)        Qiskit-like text drawing
 *   layoutCircuit(circuit, opts) renderer-agnostic geometry (used by canvas / SVG renderers)
 *   svgCircuit(circuit, opts)    standalone SVG string built from that layout
 *
 * Conventions: qubit 0 is the top wire; ● control, ⊕ target (cx / ccx / mcx / X with controls),
 * × swap, a meter for measurement with a double line to the classical wire, a dashed line for
 * barriers, one box spanning the wires of a multi-qubit gate, and a labelled block for custom gates.
 * Columns come from Circuit.layers() so the drawing matches the composer grid.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { GATES } from './gates.js';
import { Circuit, range } from './circuit.js';
import { formatAngle } from './expr.js';

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Describe how one op is drawn: { kind, base, label, paramText, controls, targets, clbit, cond }. */
function describe(c, op) {
  const custom = c.gates[op.gate] && !own(GATES, op.gate);
  const paramText = (op.params || []).map((p) => formatAngle(p, 3)).join(', ');
  const cond = op.cond ? { bits: op.cond.bits.slice(), value: op.cond.value } : null;
  if (custom) return { kind: 'block', label: op.gate, paramText, controls: op.controls || [], targets: op.qubits, cond };
  const g = GATES[op.gate];
  if (g.kind === 'measure') return { kind: 'measure', label: 'M', paramText: '', controls: [], targets: op.qubits, clbit: op.clbits[0], cond };
  if (g.kind === 'reset') return { kind: 'reset', label: '|0⟩', paramText: '', controls: [], targets: op.qubits, cond };
  if (g.kind === 'barrier') return { kind: 'barrier', label: '', paramText: '', controls: [], targets: op.qubits, cond: null };
  if (g.kind === 'delay') return { kind: 'box', label: 'Delay', paramText, controls: [], targets: op.qubits, cond };
  const extra = op.controls || [];
  let base = g.id, controls = extra, targets = op.qubits;
  if (g.variadic === 'controls') { base = g.base; controls = [...op.qubits.slice(0, -1), ...extra]; targets = [op.qubits[op.qubits.length - 1]]; }
  else if (g.ctrl > 0) { base = g.base; controls = [...op.qubits.slice(0, g.ctrl), ...extra]; targets = op.qubits.slice(g.ctrl); }
  let kind = 'box';
  if (base === 'x' && controls.length) kind = 'target';
  else if (base === 'z' && controls.length) kind = 'phase';
  else if (base === 'swap') kind = 'swap';
  const label = base === 'unitary' ? (op.label || 'U') : GATES[base].label;
  return { kind, base, label, paramText, controls, targets, cond };
}
const condLabel = (cond) => (cond.bits.length === 1 ? `c${cond.bits[0]}=${cond.value}` : `c[${cond.bits.join(',')}]=${cond.value}`);

/**
 * Geometry of a circuit drawing.
 * opts: { wireGap=44, box=32, pad=14, left=58, top=30, charWidth=7.2 }
 * @returns {{ width, height, wires:[{qubit,y,label}], classical:{y,size}|null, columns:[{x,width}],
 *   items:[{ opIndex, col, x, y, w, h, cx, cy, kind:'box'|'control'|'target'|'swap'|'measure'|'barrier'|'reset'|'block',
 *            label, paramText, qubits, controls, clbit?, cond?, condText?, lines:[{x,y1,y2,double?}] }] }}
 * x / y / w / h is the bounding box, cx / cy its centre. `lines` are vertical connectors owned by the item.
 */
export function layoutCircuit(circuit, opts = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const o = { wireGap: 44, box: 32, pad: 14, left: 58, top: 30, charWidth: 7.2, ...opts };
  const wires = range(c.qubits).map((q) => ({ qubit: q, y: o.top + q * o.wireGap, label: `q${q}` }));
  const classical = c.clbits ? { y: o.top + c.qubits * o.wireGap, size: c.clbits } : null;
  const columns = [], items = [];
  let x = o.left;
  const dot = 6;
  c.layers().forEach((layer, col) => {
    const descs = layer.map((i) => ({ i, d: describe(c, c.ops[i]) }));
    let width = o.box;
    for (const { d } of descs) {
      d.w = Math.max(o.box, Math.ceil(o.charWidth * Math.max(d.label.length, d.paramText.length)) + 12);
      if (d.kind === 'target' || d.kind === 'swap' || d.kind === 'phase' || d.kind === 'barrier') d.w = o.box;
      width = Math.max(width, d.w);
    }
    const cx = x + width / 2;
    for (const { i, d } of descs) {
      const op = c.ops[i];
      const ys = [...d.controls, ...d.targets].map((q) => wires[q].y);
      const lines = [];
      if (d.kind !== 'barrier' && ys.length > 1) lines.push({ x: cx, y1: Math.min(...ys), y2: Math.max(...ys) });
      const tys = d.targets.map((q) => wires[q].y);
      const top = Math.min(...tys), bottom = Math.max(...tys);
      const common = { opIndex: i, col, label: d.label, paramText: d.paramText, qubits: op.qubits.slice(), controls: d.controls.slice() };
      if (d.cond) { common.cond = d.cond; common.condText = condLabel(d.cond); }
      if (d.kind === 'measure') lines.push({ x: cx, y1: top, y2: classical.y, double: true });
      else if (d.cond && classical) lines.push({ x: cx, y1: bottom, y2: classical.y, double: true });
      const mk = (kind, bx, by, w, h, more = {}) => ({ ...common, kind, x: bx, y: by, w, h, cx: bx + w / 2, cy: by + h / 2, lines: [], ...more });
      const first = items.length;
      if (d.kind === 'swap' || d.kind === 'phase') {
        for (const q of d.targets) items.push(mk(d.kind === 'swap' ? 'swap' : 'control', cx - dot, wires[q].y - dot, 2 * dot, 2 * dot, d.kind === 'phase' ? { role: 'target' } : {}));
      } else if (d.kind === 'target') items.push(mk('target', cx - 11, top - 11, 22, 22));
      else if (d.kind === 'barrier') items.push(mk('barrier', cx - 4, top - o.wireGap / 2, 8, bottom - top + o.wireGap));
      else if (d.kind === 'measure') items.push(mk('measure', cx - o.box / 2, top - o.box / 2, o.box, o.box, { clbit: d.clbit, label: String(d.clbit) }));
      else items.push(mk(d.kind, cx - d.w / 2, top - o.box / 2, d.w, bottom - top + o.box));
      items[first].lines = lines;
      for (const q of d.controls) items.push(mk('control', cx - dot, wires[q].y - dot, 2 * dot, 2 * dot, { role: 'control' }));
    }
    columns.push({ x, width });
    x += width + o.pad;
  });
  const height = (classical ? classical.y : o.top + (c.qubits - 1) * o.wireGap) + o.top;
  return { width: Math.max(x, o.left + o.box) + 6, height, wires, classical, columns, items };
}

const THEMES = {
  light: { background: '#ffffff', wire: '#5f6b7a', text: '#1b1f23', gateFill: '#eaf2ff', gateStroke: '#2272b4', gateText: '#0e2a47', control: '#2272b4', measureFill: '#f3f0ff',
    measureStroke: '#6b4fbb', classical: '#8a94a3', barrier: '#9aa5b1', blockFill: '#fff4e5', blockStroke: '#c77700', font: 'ui-sans-serif, system-ui, "Segoe UI", Helvetica, Arial, sans-serif' },
  dark: { background: '#1b1f23', wire: '#8d99a8', text: '#e6e9ed', gateFill: '#16324f', gateStroke: '#5aa9ee', gateText: '#e6f1fb', control: '#5aa9ee', measureFill: '#2c2547',
    measureStroke: '#a892ee', classical: '#6f7b8a', barrier: '#667383', blockFill: '#3a2a10', blockStroke: '#e8a33d', font: 'ui-sans-serif, system-ui, "Segoe UI", Helvetica, Arial, sans-serif' },
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Standalone SVG drawing of a circuit.
 * opts: { theme: 'light' | 'dark' | { background, wire, text, gateFill, gateStroke, gateText, control, measureFill,
 *         measureStroke, classical, barrier, blockFill, blockStroke, font }, ...layoutCircuit options }
 * @returns {string}
 */
export function svgCircuit(circuit, opts = {}) {
  const { theme, ...layoutOpts } = opts;
  const t = typeof theme === 'object' && theme ? { ...THEMES.light, ...theme } : THEMES[theme] || THEMES.light;
  const L = layoutCircuit(circuit, layoutOpts);
  const out = [];
  const f = (n) => Number(n.toFixed(2));
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f(L.width)}" height="${f(L.height)}" viewBox="0 0 ${f(L.width)} ${f(L.height)}" font-family='${t.font}' font-size="12">`);
  out.push(`<rect width="100%" height="100%" fill="${t.background}"/>`);
  for (const w of L.wires) {
    out.push(`<text x="10" y="${f(w.y + 4)}" fill="${t.text}">${esc(w.label)}</text>`);
    out.push(`<line class="wire" x1="40" y1="${f(w.y)}" x2="${f(L.width - 6)}" y2="${f(w.y)}" stroke="${t.wire}" stroke-width="1"/>`);
  }
  if (L.classical) {
    const y = L.classical.y;
    out.push(`<text x="10" y="${f(y + 4)}" fill="${t.text}">c/${L.classical.size}</text>`);
    for (const dy of [-1.5, 1.5]) out.push(`<line class="classical" x1="40" y1="${f(y + dy)}" x2="${f(L.width - 6)}" y2="${f(y + dy)}" stroke="${t.classical}" stroke-width="1"/>`);
  }
  for (const it of L.items) {
    for (const ln of it.lines) {
      if (ln.double) for (const dx of [-1.5, 1.5]) out.push(`<line x1="${f(ln.x + dx)}" y1="${f(ln.y1)}" x2="${f(ln.x + dx)}" y2="${f(ln.y2)}" stroke="${t.classical}" stroke-width="1"/>`);
      else out.push(`<line x1="${f(ln.x)}" y1="${f(ln.y1)}" x2="${f(ln.x)}" y2="${f(ln.y2)}" stroke="${t.control}" stroke-width="1.5"/>`);
    }
  }
  for (const it of L.items) {
    const { cx, cy } = it;
    switch (it.kind) {
      case 'control': out.push(`<circle class="control" cx="${f(cx)}" cy="${f(cy)}" r="5" fill="${t.control}"/>`); break;
      case 'target':
        out.push(`<circle class="target" cx="${f(cx)}" cy="${f(cy)}" r="10" fill="${t.background}" stroke="${t.control}" stroke-width="1.5"/>`,
          `<line x1="${f(cx - 10)}" y1="${f(cy)}" x2="${f(cx + 10)}" y2="${f(cy)}" stroke="${t.control}" stroke-width="1.5"/>`,
          `<line x1="${f(cx)}" y1="${f(cy - 10)}" x2="${f(cx)}" y2="${f(cy + 10)}" stroke="${t.control}" stroke-width="1.5"/>`);
        break;
      case 'swap':
        out.push(`<path class="swap" d="M${f(cx - 6)} ${f(cy - 6)}L${f(cx + 6)} ${f(cy + 6)}M${f(cx - 6)} ${f(cy + 6)}L${f(cx + 6)} ${f(cy - 6)}" stroke="${t.control}" stroke-width="1.8" fill="none"/>`);
        break;
      case 'barrier':
        for (const q of it.qubits) {
          const y = L.wires[q].y;
          out.push(`<line class="barrier" x1="${f(cx)}" y1="${f(y - 20)}" x2="${f(cx)}" y2="${f(y + 20)}" stroke="${t.barrier}" stroke-width="1.5" stroke-dasharray="4 3"/>`);
        }
        break;
      case 'measure':
        out.push(`<rect class="measure" x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" rx="4" fill="${t.measureFill}" stroke="${t.measureStroke}"/>`,
          `<path d="M${f(cx - 9)} ${f(cy + 6)}A9 9 0 0 1 ${f(cx + 9)} ${f(cy + 6)}" stroke="${t.measureStroke}" fill="none" stroke-width="1.3"/>`,
          `<line x1="${f(cx)}" y1="${f(cy + 6)}" x2="${f(cx + 7)}" y2="${f(cy - 7)}" stroke="${t.measureStroke}" stroke-width="1.3"/>`);
        if (L.classical) out.push(`<text x="${f(cx + 5)}" y="${f(L.classical.y - 5)}" fill="${t.text}" font-size="10">${esc(it.label)}</text>`);
        break;
      default: {
        const block = it.kind === 'block';
        out.push(`<rect class="${it.kind}" x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" rx="4" fill="${block ? t.blockFill : t.gateFill}" stroke="${block ? t.blockStroke : t.gateStroke}"/>`);
        const ty = it.paramText ? cy - 2 : cy + 4;
        out.push(`<text x="${f(cx)}" y="${f(ty)}" text-anchor="middle" fill="${t.gateText}" font-weight="600">${esc(it.label)}</text>`);
        if (it.paramText) out.push(`<text x="${f(cx)}" y="${f(cy + 11)}" text-anchor="middle" fill="${t.gateText}" font-size="9">${esc(it.paramText)}</text>`);
      }
    }
    if (it.condText && L.classical && it.lines.some((l) => l.double)) {
      out.push(`<circle cx="${f(cx)}" cy="${f(L.classical.y)}" r="3.5" fill="${t.classical}"/>`,
        `<text x="${f(cx + 6)}" y="${f(L.classical.y + 14)}" fill="${t.text}" font-size="10">${esc(it.condText)}</text>`);
    }
  }
  out.push('</svg>');
  return out.join('\n');
}

/**
 * Text drawing in the style of Qiskit's `circuit.draw('text')`: three text rows per qubit,
 * `■` controls, boxed gates, `M` meters wired (║) to the classical register line.
 * @returns {string}
 */
export function asciiDiagram(circuit) {
  const c = Circuit.from(circuit);
  c.validate();
  const n = c.qubits, hasC = c.clbits > 0;
  const nRows = 3 * n + (hasC ? 2 : 0);
  const cRow = 3 * n, labRow = 3 * n + 1;
  const labels = range(n).map((q) => `q_${q}: `);
  if (hasC) labels.push(`c: ${c.clbits}/`);
  const lw = Math.max(...labels.map((l) => l.length));
  const rows = range(nRows).map(() => []);
  const fillFor = (r) => (r < 3 * n ? (r % 3 === 1 ? '─' : ' ') : r === cRow ? '═' : ' ');
  for (let r = 0; r < nRows; r++) {
    const text = r < 3 * n ? (r % 3 === 1 ? labels[(r - 1) / 3] : '') : r === cRow ? labels[n] : '';
    rows[r].push(...text.padStart(lw).split(''));
  }
  for (const layer of c.layers()) {
    const descs = layer.map((i) => describe(c, c.ops[i]));
    const text = (d) => `${d.label}${d.paramText ? `(${d.paramText})` : ''}`;
    let W = 3;
    for (const d of descs) {
      if (d.kind === 'box' || d.kind === 'block' || d.kind === 'reset') W = Math.max(W, text(d).length + (d.targets.length > 1 ? 6 : 4));
      else if (d.kind === 'measure' || d.kind === 'target') W = Math.max(W, 5);
      if (d.cond) W = Math.max(W, condLabel(d.cond).length + 1);
    }
    if (W % 2 === 0) W++;
    const mid = (W - 1) / 2;
    const g = range(nRows).map((r) => new Array(W).fill(fillFor(r)));
    const put = (r, col, s) => { for (let k = 0; k < s.length; k++) if (col + k >= 0 && col + k < W) g[r][col + k] = s[k]; };
    const boxOn = (q, inner, w) => {
      const left = mid - (w - 1) / 2;
      put(3 * q, left, `┌${'─'.repeat(w - 2)}┐`);
      put(3 * q + 1, left, `┤${inner.padStart(Math.floor((w - 2 + inner.length) / 2)).padEnd(w - 2)}├`);
      put(3 * q + 2, left, `└${'─'.repeat(w - 2)}┘`);
    };
    for (const d of descs) {
      const involved = new Set([...d.controls, ...d.targets]);
      const lo = Math.min(...involved), hi = Math.max(...involved);
      const boxed = new Set();
      if (d.kind === 'barrier') { for (const q of d.targets) for (let k = 0; k < 3; k++) g[3 * q + k][mid] = '░'; continue; }
      // vertical connector between the first and last involved wire
      for (let r = 3 * lo + 2; r <= 3 * hi; r++) g[r][mid] = r % 3 === 1 ? '┼' : '│';
      if (d.kind === 'swap') for (const q of d.targets) g[3 * q + 1][mid] = 'X';
      else if (d.kind === 'phase') for (const q of d.targets) g[3 * q + 1][mid] = '■';
      else if (d.targets.length === 1) {
        const inner = d.kind === 'target' ? 'X' : text(d);
        const w = Math.max(3, inner.length + 2) + 2;
        boxOn(d.targets[0], inner, w % 2 ? w : w + 1);
        boxed.add(d.targets[0]);
      } else {
        const t0 = Math.min(...d.targets), t1 = Math.max(...d.targets);
        const w0 = text(d).length + 6, w = w0 % 2 ? w0 : w0 + 1, left = mid - (w - 1) / 2;
        for (let r = 3 * t0; r <= 3 * t1 + 2; r++) put(r, left, `│${' '.repeat(w - 2)}│`);
        put(3 * t0, left, `┌${'─'.repeat(w - 2)}┐`);
        put(3 * t1 + 2, left, `└${'─'.repeat(w - 2)}┘`);
        d.targets.forEach((q, k) => { put(3 * q + 1, left, `┤${`${k}${k === 0 ? ` ${text(d)}` : ''}`.padEnd(w - 2)}├`); boxed.add(q); });
        for (let q = t0; q <= t1; q++) boxed.add(q);
      }
      for (const q of d.controls) g[3 * q + 1][mid] = '■';
      // where the connector enters a box, draw a junction on the box edge
      for (const q of boxed) {
        if (q > lo && g[3 * q][mid] !== ' ' && !boxed.has(q - 1)) g[3 * q][mid] = '┴';
        if (q < hi && !boxed.has(q + 1)) g[3 * q + 2][mid] = '┬';
      }
      if ((d.kind === 'measure' || d.cond) && hasC) {
        const from = Math.max(...d.targets);
        g[3 * from + 2][mid] = '╥';
        for (let r = 3 * from + 3; r < cRow; r++) g[r][mid] = r % 3 === 1 ? '╫' : '║';
        g[cRow][mid] = d.kind === 'measure' ? '╩' : '■';
        const lab = d.kind === 'measure' ? String(d.clbit) : condLabel(d.cond);
        put(labRow, Math.max(0, mid - Math.floor(lab.length / 2)), lab);
      }
    }
    for (let r = 0; r < nRows; r++) rows[r].push(...g[r], fillFor(r));
  }
  return rows.map((r) => r.join('').replace(/\s+$/, '')).filter((line, r) => (r < 3 * n ? r % 3 === 1 : r === cRow) || line.trim().length > 0).join('\n');
}
