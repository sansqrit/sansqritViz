/**
 * Circuit Composer: drag-and-drop circuit editor with live state views,
 * step-through inspection, two-way OpenQASM, code export and seeded runs.
 */
import { h, icon, btn, tag, field, select, seg, toggle, tabs, table, menu, modal, toast, splitter, debounce, download, copyText, css, empty, alertBox, maturity, fmtMs, fmtInt, spinner, mount, promptDialog, confirmDialog } from '../ui.js';
import * as charts from '../charts.js';
import { createEditor, diagnoseSource } from '../editor.js';
import { describeToCircuit, explainStep, PHRASES } from '/core/describe.js';
import { toParquet } from '/core/parquet.js';
import { renderCircuit, layoutColumns, flatten, fits, opSpan, cellAt, describeOp, CANVAS_CSS, CELL, LEFT } from '../circuit_canvas.js';
import { GATES, GATE_GROUPS, gateDef, hasGate, opMatrix } from '/core/gates.js';
import { Circuit, cloneOp } from '/core/circuit.js';
import { parseExpr, evalParam, freeSymbols, formatAngle } from '/core/expr.js';
import * as sv from '/core/statevector.js';

const LIVE_MAIN = 12, LIVE_WORKER = 20;

css('composer', CANVAS_CSS + `
.cmp{display:flex;flex-direction:column;height:100%;min-height:0}
.cmp-body{flex:1;min-height:0;display:flex}
.cmp-palette{width:200px;flex:none;border-right:1px solid var(--border);overflow:auto;padding:8px 10px 16px;background:var(--bg)}
.cmp-palette h4{font-size:11px;font-weight:600;color:var(--text2);text-transform:uppercase;letter-spacing:.04em;margin:12px 0 6px}
.pal-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.pal-gate{height:34px;border-radius:4px;border:1px solid rgba(0,0,0,.12);color:var(--on-gate);font:600 11.5px var(--font);cursor:grab;display:flex;align-items:center;justify-content:center;touch-action:none;padding:0}
.pal-gate:hover{filter:brightness(1.08)}
.pal-gate:focus-visible{outline:2px solid var(--primary);outline-offset:1px}
.cmp-center{flex:1;min-width:0;display:flex;flex-direction:column}
.cmp-canvas{flex:1;min-height:120px;overflow:auto;padding:10px 8px;background:var(--bg)}
.cmp-viz{overflow:auto;background:var(--bg);display:flex;flex-direction:column;min-height:0}
.cmp-viz-body{padding:10px 14px;overflow:auto;flex:1;min-height:0}
.cmp-side{display:flex;flex-direction:column;min-height:0;background:var(--bg);border-left:1px solid var(--border)}
.cmp-side-body{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
.cmp-stats{display:flex;gap:14px;padding:5px 14px;border-top:1px solid var(--border);font-size:12px;color:var(--text2);flex-wrap:wrap;background:var(--bg2)}
.cmp-stats b{color:var(--text);font-weight:600}
.drag-ghost{position:fixed;z-index:999;pointer-events:none;width:34px;height:34px;border-radius:4px;color:#fff;font:600 12px var(--font);display:flex;align-items:center;justify-content:center;opacity:.9;box-shadow:var(--shadow2,0 4px 12px rgba(0,0,0,.2))}
.mtx{border-collapse:collapse;font:11px var(--mono)}
.mtx td{border:1px solid var(--border);padding:3px 6px;text-align:right;white-space:nowrap}
.chip{display:inline-flex;align-items:center;gap:4px;padding:1px 4px 1px 8px;border:1px solid var(--border2);border-radius:10px;font-size:12px;margin:0 4px 4px 0}
.chip button{border:0;background:none;cursor:pointer;color:var(--text2);padding:0 2px;font-size:13px}
`);

const DEFAULT_PARAM = { theta: 'pi/2', phi: 0, lambda: 'pi/2', duration: 100 };
const COMPOSER_PRESETS = {
  bell: { label: 'Bell Pair |Φ+⟩', circuit: { name: 'Bell Pair', qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] } },
  ghz3: { label: 'GHZ-3 State', circuit: { name: 'GHZ-3', qubits: 3, clbits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }, { gate: 'measure', qubits: [2], clbits: [2] }] } },
  teleport: { label: 'Dynamic Teleportation (QASM 3 if)', circuit: { name: 'Dynamic Teleportation', qubits: 3, clbits: 3, ops: [{ gate: 'ry', qubits: [0], params: ['pi/3'] }, { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }, { gate: 'x', qubits: [2], cond: { bits: [1], value: 1 } }, { gate: 'z', qubits: [2], cond: { bits: [0], value: 1 } }, { gate: 'measure', qubits: [2], clbits: [2] }] } },
  grover2: { label: 'Grover 2-Qubit Search (|11⟩)', circuit: { name: 'Grover 2q', qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'cz', qubits: [0, 1] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'cz', qubits: [0, 1] }, { gate: 'x', qubits: [0] }, { gate: 'x', qubits: [1] }, { gate: 'h', qubits: [0] }, { gate: 'h', qubits: [1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] } },
  qft3: { label: 'QFT 3-Qubit', circuit: { name: 'QFT 3q', qubits: 3, clbits: 3, ops: [{ gate: 'x', qubits: [0] }, { gate: 'h', qubits: [0] }, { gate: 'cp', qubits: [1, 0], params: ['pi/2'] }, { gate: 'cp', qubits: [2, 0], params: ['pi/4'] }, { gate: 'h', qubits: [1] }, { gate: 'cp', qubits: [2, 1], params: ['pi/2'] }, { gate: 'h', qubits: [2] }, { gate: 'swap', qubits: [0, 2] }] } },
  vqe_param: { label: 'VQE H₂ Ansatz (Parametric θ)', circuit: { name: 'VQE H2 Parametric', qubits: 2, clbits: 2, ops: [{ gate: 'x', qubits: [0] }, { gate: 'ry', qubits: [1], params: ['theta'] }, { gate: 'cx', qubits: [1, 0] }], meta: { paramValues: { theta: -0.22 } } } },
};
function formatDiracKet(state, n, maxTerms = 6) {
  if (!state || !state.length) return '';
  const terms = [];
  for (let i = 0; i < state.length / 2; i++) {
    const re = state[2 * i], im = state[2 * i + 1], mag = Math.hypot(re, im);
    if (mag < 1e-4) continue;
    const bs = i.toString(2).padStart(n, '0');
    const c = Math.abs(im) < 1e-3 ? re.toFixed(3) : Math.abs(re) < 1e-3 ? `${im.toFixed(3)}i` : `(${re.toFixed(2)}${im >= 0 ? '+' : ''}${im.toFixed(2)}i)`;
    terms.push({ mag, text: `${c}|${bs}⟩` });
  }
  terms.sort((a, b) => b.mag - a.mag);
  const shown = terms.slice(0, maxTerms).map((t) => t.text).join(' + ').replace(/\+ -/g, '− ');
  return terms.length > maxTerms ? `|ψ⟩ = ${shown} + … (${terms.length} terms)` : `|ψ⟩ = ${shown || '0'}`;
}
/** Starting states as single preparation gates [gate, angle] applied to |0⟩. */
const PREP = { '|0⟩': null, '|1⟩': ['x'], '|+⟩': ['h'], '|−⟩': ['ry', -Math.PI / 2], '|i⟩': ['rx', -Math.PI / 2], '|−i⟩': ['rx', Math.PI / 2] };
const CONTROL_BASES = { zero: [['x', undefined, '○'], ['x', undefined, '○']], minus: [['h', undefined, 'H'], ['h', undefined, 'H']], minusI: [['rx', Math.PI / 2, 'Rx'], ['rx', -Math.PI / 2, 'Rx†']] };
const b64 = { enc: (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), dec: (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))) };

export default {
  async mount(el, ctx, params) {
    const S = { path: params.path || null, name: 'Untitled circuit', qubits: 3, clbits: 3, phase: 0, gates: {}, meta: {}, columns: [], selected: new Set(), undo: [], redo: [], inspect: false, marker: null, lastRun: null, viz: ctx.store.get('composer.viz', 'prob'), side: ctx.store.get('composer.side', 'qasm'), activeRow: 0, hint: null, live: null, liveError: null, liveNoise: ctx.store.get('composer.liveNoise', 'ideal'), wireChance: ctx.store.get('composer.wireChance', true), qasmVersion: ctx.store.get('composer.qasm', '3'), codeFormat: ctx.store.get('composer.code', 'qiskit'), clipboard: [], fileKind: 'circuit' };
    let qasmMod = null, expMod = null, disposed = false, liveSeq = 0, fromEditor = false;
    try { qasmMod = await ctx.core('qasm'); } catch { /* interop module absent */ }
    try { expMod = await ctx.core('exporters'); } catch { /* exporters absent */ }

    // ── model helpers ────────────────────────────────────────────────────────
    const circuitJSON = (uptoCol) => ({ name: S.name, qubits: S.qubits, clbits: S.clbits, phase: S.phase, ops: flatten(uptoCol === undefined ? S.columns : S.columns.slice(0, uptoCol), S.qubits).map(cloneOp), gates: S.gates, meta: S.meta });
    const snapshot = () => JSON.stringify(circuitJSON());
    function loadJSON(json, keepName) {
      const c = Circuit.from(json);
      if (!keepName) S.name = c.name && c.name !== 'circuit' ? c.name : S.name;
      S.qubits = Math.max(1, c.qubits); S.clbits = c.clbits; S.phase = c.phase || 0; S.gates = c.gates || {}; S.meta = c.meta || {};
      S.columns = layoutColumns(c); S.selected = new Set(); S.marker = S.inspect ? S.columns.length : null;
    }
    function edit(fn, opts = {}) {
      const before = snapshot();
      const out = fn();
      if (out === false) return;
      S.columns = S.columns.filter(c => c.length);
      S.undo.push(before); if (S.undo.length > 200) S.undo.shift(); S.redo = [];
      if (S.inspect) S.marker = Math.min(S.marker ?? S.columns.length, S.columns.length);
      ctx.setDirty(true);
      refresh(opts);
    }
    function undo() { if (!S.undo.length) return; S.redo.push(snapshot()); loadJSON(JSON.parse(S.undo.pop()), true); ctx.setDirty(true); refresh(); }
    function redo() { if (!S.redo.length) return; S.undo.push(snapshot()); loadJSON(JSON.parse(S.redo.pop()), true); ctx.setDirty(true); refresh(); }
    const paramEnv = () => { const env = { ...(S.meta.paramValues || {}) }; for (const s of Circuit.from(circuitJSON()).parameters()) if (!(s in env)) env[s] = 0; return env; };
    const colOf = (op) => S.columns.findIndex(c => c.includes(op));

    function newOp(gateId, row) {
      const custom = S.gates[gateId];
      const def = custom ? null : gateDef(gateId);
      let k = custom ? custom.qubits : def.nq;
      if (!custom && def.kind === 'barrier') return { gate: 'barrier', qubits: Array.from({ length: S.qubits }, (_, i) => i) };
      if (!k) k = def.variadic === 'controls' ? 3 : 2;
      if (k > S.qubits) { toast(`${custom ? gateId : def.name} needs ${k} qubits; this circuit has ${S.qubits}.`, 'err'); return null; }
      const start = Math.max(0, Math.min(row, S.qubits - k));
      const op = { gate: gateId, qubits: Array.from({ length: k }, (_, i) => start + i) };
      const names = custom ? custom.params || [] : def.params;
      if (names.length) op.params = names.map(n => DEFAULT_PARAM[n] ?? 0);
      if (def && def.kind === 'measure') { op.clbits = [op.qubits[0]]; if (S.clbits <= op.qubits[0]) S.clbits = op.qubits[0] + 1; }
      return op;
    }
    function place(op, col, insert) {
      if (col >= S.columns.length) S.columns.push([op]);
      else if (insert) S.columns.splice(col, 0, [op]);
      else if (fits(S.columns[col], op, S.qubits)) S.columns[col].push(op);
      else S.columns.splice(col, 0, [op]);
    }
    function appendOp(op) {
      // first column after everything that overlaps its span
      const [a, b] = opSpan(op, S.qubits);
      let c = S.columns.length;
      while (c > 0 && S.columns[c - 1].every(o => { const [x, y] = opSpan(o, S.qubits); return y < a || x > b; }) && !(op.clbits || op.cond)) c--;
      place(op, c, false);
    }
    function removeOps(ops) { for (const col of S.columns) for (const op of ops) { const i = col.indexOf(op); if (i >= 0) col.splice(i, 1); } for (const op of ops) S.selected.delete(op); }

    // ── layout ───────────────────────────────────────────────────────────────
    const nameInput = h('input', { class: 'input', style: 'width:220px;font-weight:600', 'aria-label': 'Circuit name', onchange: () => { S.name = nameInput.value.trim() || 'Untitled circuit'; ctx.setDirty(true); refreshSide(); } });
    const crumbs = h('div', { class: 'crumbs' });
    const undoBtn = btn('', { icon: 'undo', kind: 'ghost', title: 'Undo (Ctrl+Z)', onClick: undo });
    const redoBtn = btn('', { icon: 'redo', kind: 'ghost', title: 'Redo (Ctrl+Y)', onClick: redo });
    const inspectBtn = btn('Inspect', { icon: 'step', kind: 'ghost', title: 'Step through the circuit column by column', onClick: () => { S.inspect = !S.inspect; S.marker = S.inspect ? 0 : null; refresh(); } });
    const view3dBtn = btn('View in 3D', { icon: 'box', kind: 'ghost', title: 'Open this circuit live on the 3D Quantum Optical Bench', onClick: () => handoff('quantum3d') });
    const stepBox = h('span', { class: 'row gap4' });
    const saveBtn = btn('Save', { icon: 'save', title: 'Save to the workspace (Ctrl+S)', onClick: () => save() });
    const ibmBtn = btn('Run on IBM', { icon: 'cloud', title: 'Compile and run this circuit on real IBM Quantum hardware using your Settings token', onClick: () => runOnIbm() });
    const runBtn = btn('Run', { icon: 'play', kind: 'primary', title: 'Sample measurement outcomes locally (Ctrl+Enter)', onClick: () => runDialog() });
    const head = h('div', { class: 'page-head' },
      h('div', { class: 'col', style: 'gap:2px;min-width:0' }, crumbs, nameInput),
      h('div', { class: 'toolbar', style: 'margin-left:auto' }, undoBtn, redoBtn, h('span', { class: 'vsep' }), inspectBtn, view3dBtn, stepBox, h('span', { class: 'vsep' }),
        btn('', { icon: 'more', kind: 'ghost', title: 'More actions', onClick: (e) => moreMenu(e.currentTarget) }), saveBtn, ibmBtn, runBtn));

    const palette = h('div', { class: 'cmp-palette', role: 'toolbar', 'aria-label': 'Gate palette' });
    const canvas = h('div', { class: 'cmp-canvas', tabindex: 0, 'aria-label': 'Circuit canvas' });
    const vizTabs = tabs([['prob', 'Probabilities'], ['state', 'State vector'], ['qsphere', 'Q-sphere'], ['bloch', 'Bloch spheres'], ['counts', 'Counts'], ['unitary', 'Unitary']], S.viz, (id) => { S.viz = id; ctx.store.set('composer.viz', id); renderViz(); }, true);
    const liveNoiseSel = select([
      ['ideal', 'Live: Ideal'],
      ['light-depolarizing', 'Live Noise: Light'],
      ['superconducting-like', 'Live Noise: Superconducting'],
      ['ion-trap-like', 'Live Noise: Trapped-Ion'],
      ['heavy-depolarizing', 'Live Noise: Heavy'],
    ], S.liveNoise, (v) => { S.liveNoise = v; ctx.store.set('composer.liveNoise', v); scheduleLive(); });
    liveNoiseSel.style.height = '24px'; liveNoiseSel.style.fontSize = '11.5px';
    const vizNote = h('span', { class: 'small muted', style: 'margin-left:auto;padding-right:10px' });
    const vizBody = h('div', { class: 'cmp-viz-body' });
    const viz = h('div', { class: 'cmp-viz pane' }, h('div', { class: 'row gap4', style: 'border-bottom:1px solid var(--border);padding:0 8px;flex-wrap:wrap' }, vizTabs, liveNoiseSel, vizNote), vizBody);
    const stats = h('div', { class: 'cmp-stats' });
    const paramStrip = h('div', { class: 'row gap8', style: 'padding:4px 12px;border-top:1px solid var(--border);background:var(--bg);flex-wrap:wrap;display:none' });
    const canvasPane = h('div', { class: 'pane', style: 'display:flex;flex-direction:column;min-height:0' }, canvas, paramStrip, stats);
    const center = h('div', { class: 'cmp-center' }, splitter(canvasPane, viz, { vertical: true, size: 300, fixed: 'b', min: 110, key: 'composer.viz' }));
    const sideTabs = tabs([['qasm', 'OpenQASM'], ['code', 'Code'], ['gate', 'Gate'], ['params', 'Parameters'], ['notes', 'Notes']], S.side, (id) => { S.side = id; ctx.store.set('composer.side', id); refreshSide(); }, true);
    const sideBody = h('div', { class: 'cmp-side-body' });
    const side = h('div', { class: 'cmp-side pane' }, h('div', { style: 'border-bottom:1px solid var(--border);padding-left:8px' }, sideTabs), sideBody);
    const main = splitter(h('div', { class: 'pane', style: 'display:flex;flex-direction:row;min-width:0;min-height:0;overflow:hidden' }, palette, center), side, { size: Math.max(260, Math.min(380, Math.round(innerWidth * 0.24))), fixed: 'b', min: 240, key: 'composer.side' });
    main.style.flex = '1'; main.style.minHeight = '0';
    el.appendChild(h('div', { class: 'cmp' }, head, main));

    // ── palette ──────────────────────────────────────────────────────────────
    function renderPalette() {
      const kids = [h('div', { class: 'small muted' }, 'Drag a gate onto a wire, or click to append it to the selected qubit.')];
      for (const grp of GATE_GROUPS) {
        const gs = Object.values(GATES).filter(g => g.group === grp.id && !g.hidden && g.id !== 'delay');
        if (!gs.length) continue;
        kids.push(h('h4', grp.name), h('div', { class: 'pal-grid' }, gs.map(g => palButton(g.id, g.label, `${g.name}${g.params.length ? `\nparameters: ${g.params.join(', ')}` : ''}${g.nq > 1 ? `\n${g.nq} qubits` : ''}`, grp.id))));
      }
      const custom = Object.keys(S.gates);
      kids.push(h('h4', 'Custom gates'), custom.length ? h('div', { class: 'pal-grid' }, custom.map(id => palButton(id, id.length > 4 ? id.slice(0, 4) : id, `${id}\ncustom gate on ${S.gates[id].qubits} qubit(s)`, 'custom')))
        : h('div', { class: 'small muted' }, 'Select gates on the canvas, then More → Group into custom gate.'));
      mount(palette, kids);
    }
    function palButton(id, label, tip, grp) {
      return h('button', { class: 'pal-gate', type: 'button', style: `background:var(--g-${grp})${label.length > 3 ? ';font-size:10px' : ''}`, 'data-tip': tip, 'aria-label': tip.split('\n')[0],
        onpointerdown: (e) => { if (e.button === 0) startDrag(e, { kind: 'new', gate: id, label, color: `var(--g-${grp})` }); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clickAppend(id); } } }, label);
    }
    function clickAppend(id) { edit(() => { const op = newOp(id, S.activeRow); if (!op) return false; appendOp(op); S.selected = new Set([op]); }); }

    // ── drag and drop (pointer based) ────────────────────────────────────────
    let drag = null;
    function svgPoint(e) { const svg = canvas.querySelector('svg'); if (!svg) return null; const r = svg.getBoundingClientRect(); if (e.clientX < r.left - 10 || e.clientX > r.right + 10 || e.clientY < r.top - 10 || e.clientY > r.bottom + 10) return null; return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function startDrag(e, d) {
      e.preventDefault();
      drag = { ...d, x0: e.clientX, y0: e.clientY, moved: false, ghost: null };
      window.addEventListener('pointermove', onDragMove); window.addEventListener('pointerup', onDragEnd, { once: true });
    }
    function dragTarget(e) {
      const p = svgPoint(e); if (!p || p.x < LEFT - 20) return null;
      const cell = cellAt(p.x, p.y, S.qubits, S.columns.length);
      let op;
      if (drag.kind === 'new') { const custom = S.gates[drag.gate]; const def = custom ? null : gateDef(drag.gate); let k = custom ? custom.qubits : def.kind === 'barrier' ? S.qubits : def.nq || (def.variadic === 'controls' ? 3 : 2); k = Math.min(k, S.qubits); const start = Math.max(0, Math.min(cell.row, S.qubits - k)); op = { gate: 'id', qubits: Array.from({ length: k }, (_, i) => start + i) }; }
      else { const [a, b] = opSpan(drag.op, S.qubits); const d = Math.max(-a, Math.min(S.qubits - 1 - b, cell.row - drag.row0)); op = { gate: 'id', qubits: [a + d, b + d], delta: d }; }
      const span = [Math.min(...op.qubits), Math.max(...op.qubits)];
      const colArr = S.columns[cell.col];
      const blocked = colArr && !fits(colArr, { gate: 'barrier', qubits: [span[0], span[1]] }, S.qubits, drag.op);
      const insert = cell.col < S.columns.length && (cell.between || blocked);
      return { col: insert ? (cell.between ? cell.insertAt : cell.col) : cell.col, row: cell.row, span, insert, delta: op.delta || 0 };
    }
    function onDragMove(e) {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
      if (!drag.moved) { drag.moved = true; drag.ghost = h('div', { class: 'drag-ghost', style: `background:${drag.color}` }, drag.label); document.body.appendChild(drag.ghost); }
      drag.ghost.style.left = e.clientX - 17 + 'px'; drag.ghost.style.top = e.clientY - 17 + 'px';
      const t = dragTarget(e);
      const key = t ? `${t.col}/${t.span}/${t.insert}` : '';
      if (key !== drag.key) { drag.key = key; S.hint = t; renderCanvas(); }
    }
    function onDragEnd(e) {
      window.removeEventListener('pointermove', onDragMove);
      const d = drag; drag = null; S.hint = null;
      if (!d) return;
      if (d.ghost) d.ghost.remove();
      if (!d.moved) {
        if (d.kind === 'new') clickAppend(d.gate);
        else { if (d.shift) { if (S.selected.has(d.op)) S.selected.delete(d.op); else S.selected.add(d.op); } else S.selected = new Set([d.op]); S.activeRow = d.op.qubits[0]; if (S.side !== 'gate' && S.selected.size === 1) { /* keep the current tab; the Gate tab updates when opened */ } renderCanvas(); refreshSide(); }
        return;
      }
      drag = d; const t = dragTarget(e); drag = null;
      if (!t) { renderCanvas(); return; }
      edit(() => {
        if (d.kind === 'new') { const op = newOp(d.gate, t.span[0]); if (!op) return false; place(op, t.col, t.insert); S.selected = new Set([op]); S.activeRow = op.qubits[0]; }
        else {
          const op = d.op, from = colOf(op);
          S.columns[from].splice(S.columns[from].indexOf(op), 1);
          op.qubits = op.qubits.map(q => q + t.delta); if (op.controls) op.controls = op.controls.map(q => q + t.delta);
          place(op, t.col, t.insert); S.selected = new Set([op]);
        }
      });
    }

    // ── canvas ───────────────────────────────────────────────────────────────
    /** P(1) at each saved probe, from the exact state after that many columns. */
    function probeValues() {
      return (S.meta.probes || []).map((p) => {
        let text = '—';
        try {
          if (S.qubits <= 12 && p.qubit < S.qubits && p.col <= S.columns.length) {
            const r = sv.run(circuitJSON(p.col), { shots: 0, seed: 1, params: paramEnv() });
            if (!r.dynamic) text = ((1 - sv.blochVector(Float64Array.from(r.state), S.qubits, p.qubit).z) / 2).toFixed(2);
          }
        } catch { /* leave the dash */ }
        return { ...p, text };
      });
    }
    let playTimer = null;
    function play() {
      if (playTimer) { clearInterval(playTimer); playTimer = null; return; }
      S.inspect = true; S.marker = 0; refresh({ keepEditor: true });
      playTimer = setInterval(() => { if (disposed || !S.inspect || S.marker >= S.columns.length) { clearInterval(playTimer); playTimer = null; return; } step(1); }, 800);
    }
    async function renameQubit(q) {
      const name = await promptDialog('Rename qubit', 'Name shown on the wire (empty restores q[n]). Exported code still uses indices.', (S.meta.qubitNames || [])[q] || '', 'Rename');
      if (name === null || name === undefined) return;
      edit(() => { const names = Array.from({ length: S.qubits }, (_, i) => (S.meta.qubitNames || [])[i] || ''); names[q] = name.trim(); S.meta = { ...S.meta, qubitNames: names }; });
    }
    function renderNotes() {
      const notes = S.meta.notes || [];
      const ta = h('textarea', { class: 'input', style: 'width:100%;height:80px', placeholder: 'Add a note about this circuit' });
      mount(sideBody, h('div', { style: 'padding:12px;overflow:auto' }, ta,
        h('div', { style: 'margin:6px 0 12px' }, btn('Add note', { icon: 'plus', onClick: () => { const text = ta.value.trim(); if (text) edit(() => { S.meta = { ...S.meta, notes: [...notes, { text, at: new Date().toISOString() }] }; }); } })),
        notes.map((n, i) => h('div', { class: 'card pad', style: 'margin-bottom:8px' }, h('div', { style: 'white-space:pre-wrap' }, n.text), h('div', { class: 'row small muted' }, new Date(n.at).toLocaleString(), h('span', { class: 'right' }, btn('Delete', { sm: true, kind: 'ghost', onClick: () => edit(() => { S.meta = { ...S.meta, notes: notes.filter((_, j) => j !== i) }; }) }))))),
        h('div', { class: 'small muted' }, 'Notes are saved inside the circuit file.')));
    }
    function renderCanvas() {
      const svg = renderCircuit({ qubits: S.qubits, clbits: S.clbits, columns: S.columns, gates: S.gates, names: S.meta.qubitNames }, {
        dividers: ctx.store.get('composer.dividers', false), probes: probeValues(),
        selected: S.selected, marker: S.marker, hint: S.hint, bloch: S.live && S.live.bloch, chance: S.wireChance,
        onOp: (op, ci, e, kind) => {
          if (kind === 'down') { if (e.button !== 0) return; canvas.focus({ preventScroll: true }); const g = hasGate(op.gate) ? gateDef(op.gate) : null; startDrag(e, { kind: 'move', op, row0: opSpan(op, S.qubits)[0] + Math.floor(((e.clientY - e.currentTarget.ownerSVGElement.getBoundingClientRect().top) - 14) / 46) - opSpan(op, S.qubits)[0], label: g ? g.label : op.gate.slice(0, 4), color: `var(--g-${g ? g.group : 'custom'})`, shift: e.shiftKey || e.ctrlKey || e.metaKey }); }
          else if (kind === 'dbl') { S.selected = new Set([op]); S.side = 'gate'; sideTabs.setActive('gate'); renderCanvas(); refreshSide(); }
          else if (kind === 'menu') { if (!S.selected.has(op)) { S.selected = new Set([op]); renderCanvas(); refreshSide(); } opMenu(op, e); }
        },
        onBackground: (e) => { const p = svgPoint(e); if (p) S.activeRow = cellAt(p.x, p.y, S.qubits, S.columns.length).row; if (S.selected.size) { S.selected = new Set(); renderCanvas(); refreshSide(); } if (S.inspect && p) { S.marker = Math.max(0, Math.min(S.columns.length, Math.round((p.x - LEFT) / CELL))); refresh({ keepEditor: true }); } },
        onLabel: (q, e) => qubitMenu(q, e),
      });
      const addQ = btn('Qubit', { icon: 'plus', sm: true, kind: 'ghost', title: 'Add a qubit', onClick: () => edit(() => { if (S.qubits >= 26) { toast('The exact simulator supports at most 26 qubits.', 'err'); return false; } S.qubits++; }) });
      const addC = btn('Classical bit', { icon: 'plus', sm: true, kind: 'ghost', title: 'Add a classical bit', onClick: () => edit(() => { S.clbits++; }) });
      const chanceBtn = btn(S.wireChance ? 'Wire P(1): On' : 'Wire P(1): Off', { sm: true, kind: S.wireChance ? 'primary' : 'ghost', title: 'Toggle Quirk-style inline P(|1⟩) chance bars on qubit wires', onClick: () => { S.wireChance = !S.wireChance; ctx.store.set('composer.wireChance', S.wireChance); renderCanvas(); } });
      const presetSel = select([['', 'Load preset…'], ...Object.entries(COMPOSER_PRESETS).map(([k, v]) => [k, v.label])], '', (k) => {
        if (!k || !COMPOSER_PRESETS[k]) return;
        edit(() => loadJSON(COMPOSER_PRESETS[k].circuit, false));
      });
      presetSel.style.height = '26px'; presetSel.style.fontSize = '12px';
      mount(canvas, svg, h('div', { class: 'row gap4', style: 'margin:4px 0 0 4px;flex-wrap:wrap;align-items:center' }, addQ, addC, chanceBtn, presetSel, !S.columns.length && h('span', { class: 'small muted', style: 'margin-left:12px' }, 'Empty circuit: drag gates from the palette on the left or pick a preset.')));

      // Inline live parametric slider bar when the circuit contains free parameters
      const syms = Circuit.from(circuitJSON()).parameters();
      if (syms.length) {
        paramStrip.style.display = '';
        const vals = S.meta.paramValues || {};
        mount(paramStrip, h('span', { class: 'small muted', style: 'font-weight:600' }, 'Live parameters:'), ...syms.map((sym) => {
          const cur = typeof vals[sym] === 'number' ? vals[sym] : 0;
          const lbl = h('span', { class: 'mono small' }, `${sym}=${formatAngle(cur, 3)}`);
          const sl = h('input', { type: 'range', min: -2 * Math.PI, max: 2 * Math.PI, step: 0.02, value: cur, style: 'width:120px', 'aria-label': `Sweep ${sym}`, oninput: () => {
            const x = +sl.value;
            S.meta.paramValues = { ...(S.meta.paramValues || {}), [sym]: x };
            lbl.textContent = `${sym}=${formatAngle(x, 3)}`;
            ctx.setDirty(true);
            scheduleLive();
          } });
          return h('span', { class: 'row gap4' }, lbl, sl);
        }));
      } else {
        paramStrip.style.display = 'none';
      }
    }
    function qubitMenu(q, e) {
      const used = S.columns.some(c => c.some(o => [...o.qubits, ...(o.controls || [])].includes(q)));
      menu({ x: e.clientX, y: e.clientY }, [
        { header: `q[${q}]` },
        { label: 'Rename qubit…', icon: 'edit', onClick: () => renameQubit(q) },
        { label: 'Measure this qubit', icon: 'gauge', onClick: () => edit(() => { const op = newOp('measure', q); S.columns.push([op]); }) },
        { label: 'Starting state…', icon: 'edit', onClick: () => menu({ x: e.clientX, y: e.clientY }, [{ header: `q[${q}] starts in` }, ...Object.entries(PREP).map(([label, gate]) => ({ label, onClick: () => edit(() => setPrep(q, label, gate)) }))]) },
        { label: 'Insert qubit above', icon: 'plus', onClick: () => edit(() => shiftQubits(q, 1)) },
        { label: 'Insert qubit below', icon: 'plus', onClick: () => edit(() => shiftQubits(q + 1, 1)) },
        '-',
        { label: used ? 'Delete qubit and its gates' : 'Delete qubit', icon: 'trash', danger: true, disabled: S.qubits <= 1, onClick: () => edit(() => { removeOps(S.columns.flat().filter(o => [...o.qubits, ...(o.controls || [])].includes(q))); shiftQubits(q + 1, -1); }) },
      ]);
    }
    /** A starting state is an ordinary labelled gate in a first column, so every simulator and exporter sees it. */
    function setPrep(q, label, gate) {
      const isPrep = (o) => o.label && o.label in PREP && o.qubits[0] === q;
      removeOps(S.columns.flat().filter(isPrep));
      S.columns = S.columns.filter(c => c.length);
      if (!gate) return;
      const op = { gate: gate[0], qubits: [q], label };
      if (gate[1] !== undefined) op.params = [gate[1]];
      const first = S.columns[0];
      if (first && first.every(o => o.label in PREP) && fits(first, op, S.qubits)) first.push(op);
      else S.columns.unshift([op]);
    }
    /** A control in another basis: rotate that basis onto |1⟩, apply the controlled gate, rotate back. */
    function addBasisControl(op, q, kind) {
      const [pre, post] = CONTROL_BASES[kind];
      const wrap = ([gate, angle, label]) => ({ gate, qubits: [q], label, ...(angle === undefined ? {} : { params: [angle] }) });
      moveToFit(op, () => { op.controls = [...(op.controls || []), q]; });
      const c = colOf(op);
      S.columns.splice(c + 1, 0, [wrap(post)]);
      S.columns.splice(c, 0, [wrap(pre)]);
    }
    function layerOp(op, what) {
      const c = colOf(op), col = S.columns[c];
      if (what === 'delete') removeOps([...col]);
      else if (what === 'duplicate') S.columns.splice(c + 1, 0, col.map(cloneOp));
      else { const to = c + (what === 'left' ? -1 : 1); if (to < 0 || to >= S.columns.length) return false; [S.columns[c], S.columns[to]] = [S.columns[to], S.columns[c]]; }
    }
    function shiftQubits(from, d) {
      if (d > 0 && S.qubits >= 26) { toast('The exact simulator supports at most 26 qubits.', 'err'); return; }
      if (S.meta.qubitNames) { const names = [...S.meta.qubitNames]; if (d > 0) names.splice(from, 0, ''); else names.splice(from - 1, 1); S.meta = { ...S.meta, qubitNames: names }; }
      for (const col of S.columns) for (const op of col) { op.qubits = op.qubits.map(x => (x >= from ? x + d : x)); if (op.controls) op.controls = op.controls.map(x => (x >= from ? x + d : x)); }
      S.qubits += d;
    }
    function opMenu(op, e) {
      const sel = [...S.selected];
      const def = hasGate(op.gate) ? gateDef(op.gate) : null;
      const unitary = !def || def.kind === 'unitary';
      const free = Array.from({ length: S.qubits }, (_, i) => i).filter(q => !op.qubits.includes(q) && !(op.controls || []).includes(q));
      menu({ x: e.clientX, y: e.clientY }, [
        { label: 'Edit gate…', icon: 'edit', onClick: () => { S.side = 'gate'; sideTabs.setActive('gate'); refreshSide(); } },
        unitary && free.length && { label: 'Add control on…', icon: 'plus', onClick: () => menu({ x: e.clientX, y: e.clientY }, [{ header: 'Control qubit' }, ...free.map(q => ({ label: `q[${q}]`, onClick: () => edit(() => moveToFit(op, () => { op.controls = [...(op.controls || []), q]; })) }))]) },
        unitary && free.length && { label: 'Add anti-control on…', icon: 'plus', onClick: () => menu({ x: e.clientX, y: e.clientY }, [{ header: 'Fires when this qubit is 0' }, ...free.map(q => ({ label: `q[${q}]`, onClick: () => edit(() => addBasisControl(op, q, 'zero')) }))]) },
        unitary && free.length && { label: 'Add X-basis control on…', icon: 'plus', onClick: () => menu({ x: e.clientX, y: e.clientY }, [{ header: 'Fires when this qubit is |−⟩' }, ...free.map(q => ({ label: `q[${q}]`, onClick: () => edit(() => addBasisControl(op, q, 'minus')) }))]) },
        unitary && free.length && { label: 'Add Y-basis control on…', icon: 'plus', onClick: () => menu({ x: e.clientX, y: e.clientY }, [{ header: 'Fires when this qubit is |−i⟩' }, ...free.map(q => ({ label: `q[${q}]`, onClick: () => edit(() => addBasisControl(op, q, 'minusI')) }))]) },
        op.controls && op.controls.length && { label: 'Remove added controls', icon: 'x', onClick: () => edit(() => { delete op.controls; }) },
        unitary && S.clbits > 0 && { label: op.cond ? 'Remove condition' : 'Run only if a classical bit is 1', icon: 'branch', onClick: () => edit(() => { if (op.cond) delete op.cond; else op.cond = { bits: [0], value: 1 }; }) },
        '-',
        { label: 'Duplicate', icon: 'copy', hint: 'Ctrl+D', onClick: () => duplicate(sel) },
        { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', onClick: () => { S.clipboard = sel.map(cloneOp); } },
        sel.length > 0 && { label: 'Group into custom gate…', icon: 'box', onClick: () => groupSelection() },
        S.gates[op.gate] && { label: 'Expand custom gate', icon: 'expand', onClick: () => expandCustom(op) },
        '-',
        { label: 'Probe P(1) after this gate', icon: 'gauge', onClick: () => edit(() => { S.meta = { ...S.meta, probes: [...(S.meta.probes || []), { col: colOf(op) + 1, qubit: op.qubits[op.qubits.length - 1] }] }; }) },
        { label: 'Duplicate this layer', icon: 'copy', onClick: () => edit(() => layerOp(op, 'duplicate')) },
        { label: 'Move layer left', icon: 'undo', onClick: () => edit(() => layerOp(op, 'left')) },
        { label: 'Move layer right', icon: 'redo', onClick: () => edit(() => layerOp(op, 'right')) },
        { label: 'Delete this layer', icon: 'trash', danger: true, onClick: () => edit(() => layerOp(op, 'delete')) },
        { label: sel.length > 1 ? `Delete ${sel.length} gates` : 'Delete', icon: 'trash', danger: true, hint: 'Del', onClick: () => edit(() => removeOps(sel)) },
      ]);
    }
    /** Apply a change that may widen an op's span; move it to its own column when it no longer fits. */
    function moveToFit(op, change) {
      const c = colOf(op); change();
      if (c >= 0 && !fits(S.columns[c], op, S.qubits, op)) { S.columns[c].splice(S.columns[c].indexOf(op), 1); S.columns.splice(c + 1, 0, [op]); }
    }
    function duplicate(ops) { if (!ops.length) return; edit(() => { const copies = ops.map(cloneOp); for (const o of copies) appendOp(o); S.selected = new Set(copies); }); }
    async function groupSelection() {
      const ops = flatten(S.columns, S.qubits).filter(o => S.selected.has(o));
      if (!ops.length) return;
      if (ops.some(o => hasGate(o.gate) && gateDef(o.gate).kind !== 'unitary' || o.cond)) { toast('Only unitary gates without conditions can be grouped.', 'err'); return; }
      const cols = ops.map(colOf); const lo = Math.min(...cols), hi = Math.max(...cols);
      const qs = [...new Set(ops.flatMap(o => [...o.qubits, ...(o.controls || [])]))].sort((a, b) => a - b);
      const between = S.columns.slice(lo, hi + 1).flat().filter(o => !S.selected.has(o) && [...o.qubits, ...(o.controls || [])].some(q => qs.includes(q)));
      if (between.length) { toast('Other gates sit between the selected ones on the same qubits; select them too or move them first.', 'err'); return; }
      const name = await promptDialog('Group into custom gate', 'Gate name (letters, digits, underscore)', `block${Object.keys(S.gates).length + 1}`, 'Create');
      if (!name) return;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || hasGate(name) || S.gates[name]) { toast('That name is not valid or is already taken.', 'err'); return; }
      edit(() => {
        const local = (q) => qs.indexOf(q);
        S.gates = { ...S.gates, [name]: { qubits: qs.length, params: [], ops: ops.map(o => { const c = cloneOp(o); c.qubits = c.qubits.map(local); if (c.controls) c.controls = c.controls.map(local); return c; }) } };
        removeOps(ops);
        const call = { gate: name, qubits: qs.slice() };
        S.columns.splice(lo, 0, [call]); S.selected = new Set([call]);
      });
      renderPalette();
    }
    function expandCustom(op) {
      const d = S.gates[op.gate]; if (!d) return;
      edit(() => {
        const c = colOf(op); S.columns[c].splice(S.columns[c].indexOf(op), 1);
        const tmp = new Circuit(S.qubits, 0); tmp.gates = S.gates; tmp.ops = [cloneOp(op)];
        const flat = new Circuit(S.qubits, 0);
        // one level only: map the definition's ops onto the call's qubits
        for (const o of d.ops) { const n = cloneOp(o); n.qubits = n.qubits.map(q => op.qubits[q]); if (n.controls) n.controls = n.controls.map(q => op.qubits[q]); if (op.controls) n.controls = [...(n.controls || []), ...op.controls]; if (n.params && d.params && d.params.length) { const env = Object.fromEntries(d.params.map((p, i) => [p, op.params[i]])); n.params = n.params.map(p => (typeof p === 'number' ? p : (() => { try { return evalParam(p, Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'number'))); } catch { return p; } })())); } flat.ops.push(n); }
        const cols = layoutColumns(flat);
        S.columns.splice(c, 0, ...cols); S.selected = new Set(cols.flat());
      });
    }

    // ── live simulation ──────────────────────────────────────────────────────
    const scheduleLive = debounce(runLive, 60);
    async function runLive() {
      const seq = ++liveSeq;
      const circ = circuitJSON(S.marker === null ? undefined : S.marker);
      const n = S.qubits;
      S.liveError = null;
      try {
        Circuit.from(circuitJSON()).validate();
        if (n > LIVE_WORKER) { S.live = null; S.liveError = { soft: true, message: `Live preview is off above ${LIVE_WORKER} qubits (the state has ${fmtInt(2 ** n)} amplitudes). Use Run to sample this circuit.` }; }
        else if (S.liveNoise && S.liveNoise !== 'ideal' && n <= 8) {
          const dm = await ctx.core('sim_density');
          const unm = { ...circ, ops: (circ.ops || []).filter((o) => o.gate !== 'measure') };
          const dr = dm.evolve(unm, { noise: S.liveNoise, params: paramEnv() });
          if (seq !== liveSeq || disposed) return;
          const probs = Float64Array.from(dm.diagonalProbabilities(dr.rho));
          const bloch = Array.from({ length: n }, (_, q) => dm.blochVector(dr.rho, n, q));
          S.live = { state: null, probs, dynamic: false, bloch, n, noisy: S.liveNoise, purity: dm.purity(dr.rho) };
        } else {
          const opts = { shots: 0, seed: 1, params: paramEnv() };
          const r = n <= LIVE_MAIN ? sv.run(circ, opts) : await ctx.compute('statevector', 'run', [circ, opts]);
          if (seq !== liveSeq || disposed) return;
          const st = r.state instanceof Float64Array ? r.state : Float64Array.from(r.state);
          const bloch = n <= 16 ? Array.from({ length: n }, (_, q) => sv.blochVector(st, n, q)) : null;
          S.live = { state: st, probs: sv.probabilities(st), dynamic: r.dynamic, bloch, n, noisy: null };
        }
      } catch (e) { if (seq !== liveSeq) return; S.live = null; S.liveError = { message: e.message }; }
      renderCanvas(); renderViz(); renderStats();
    }
    function renderStats() {
      let st;
      try { st = Circuit.from(circuitJSON()).stats(); } catch (e) { mount(stats, h('span', { class: 'status-err' }, e.message)); return; }
      mount(stats, [['Qubits', st.qubits], ['Depth', st.depth], ['Gates', st.size], ['Two-qubit', st.twoQubit + st.multiQubit], ['T count', st.tCount], ['Measurements', st.measurements]].map(([k, v]) => h('span', k + ' ', h('b', String(v)))),
        st.clifford && st.size > 0 ? tag('Clifford', 'green') : null, st.dynamic ? tag('Dynamic', 'purple') : null,
        st.parameters.length ? tag(`${st.parameters.length} free parameter${st.parameters.length > 1 ? 's' : ''}`, 'blue') : null,
        S.inspect && S.marker > 0 && st.qubits <= 12 && !st.parameters.length ? h('div', { class: 'small', style: 'flex-basis:100%' }, stepText()) : null,
        S.inspect && S.live && S.live.state && st.qubits <= 8 ? h('div', { class: 'small mono muted', style: 'flex-basis:100%' }, formatDiracKet(S.live.state, st.qubits)) : null,
        h('span', { style: 'margin-left:auto' }, `State memory ${sv.fmtBytes(16 * 2 ** st.qubits)}`));
    }
    function stepText() {
      try { return explainStep(circuitJSON(S.marker - 1), circuitJSON(S.marker), S.columns[S.marker - 1] || []); }
      catch (e) { return e.message; }
    }
    function renderViz() {
      const L = S.live;
      vizNote.textContent = S.marker !== null ? `State after column ${S.marker} of ${S.columns.length}` : L && L.noisy ? `Noisy density-matrix preview (${L.noisy}, purity ${(L.purity ?? 1).toFixed(3)})` : L && L.dynamic ? 'Dynamic circuit: one seeded trajectory' : 'Exact state, updates as you edit';
      if (S.viz === 'counts') {
        if (!S.lastRun) return void mount(vizBody, empty('play', 'No run yet', 'Press Run to sample locally, or Run on IBM to execute on real IBM Quantum hardware.', h('div', { class: 'row gap4' }, btn('Run', { kind: 'primary', icon: 'play', onClick: () => runDialog() }), btn('Run on IBM', { icon: 'cloud', onClick: () => runOnIbm() }))));
        const r = S.lastRun;
        const rows = Object.entries(r.counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 12);
        const hasCounts = r.measured || rows.length > 0;
        return void mount(vizBody, h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
          r.jobId ? tag('IBM hardware', 'blue') : maturity(r.exact ? 'exact' : 'approximate'),
          tag(`backend: ${r.backend}`),
          tag(`${fmtInt(r.shots)} shots`),
          r.jobId ? tag(`job ${r.jobId}`, 'blue') : tag(`seed ${r.seed}`),
          r.elapsedMs != null ? h('span', { class: 'small muted' }, fmtMs(r.elapsedMs)) : null,
          r.jobId ? btn('View in Jobs', { sm: true, kind: 'ghost', onClick: () => ctx.nav('jobs') }) : null,
          r.stale && tag('circuit changed since this run', 'orange')),
          hasCounts ? h('div', { class: 'row', style: 'align-items:flex-start;gap:20px;flex-wrap:wrap' }, h('div', { style: 'overflow:auto;max-width:100%' }, charts.countsChart(r.counts, { height: 210 })),
            table([{ label: 'Outcome', mono: true, render: (x) => x[0] }, { label: 'Counts', num: true, render: (x) => fmtInt(x[1]) }, { label: 'Share', num: true, render: (x) => (100 * x[1] / r.shots).toFixed(1) + '%' }], rows, { compact: true }))
            : alertBox('warn', 'This circuit has no measurements, so there is nothing to count. Add measure gates (More → Measure all qubits) and run again.'));
      }
      if (S.liveError) return void mount(vizBody, alertBox(S.liveError.soft ? '' : 'err', S.liveError.message));
      if (!L) return void mount(vizBody, h('div', { class: 'row gap4 muted' }, spinner(), 'Simulating…'));
      const n = L.n;
      if (S.viz === 'prob') mount(vizBody, h('div', { style: 'overflow:auto' }, charts.probabilityChart(L.probs, n, { height: 230 })));
      else if (S.viz === 'state') mount(vizBody, L.state ? charts.statevectorChart(L.state, n, { height: 230 }) : alertBox('', 'Noisy density-matrix preview represents a mixed state (no single ket vector). Switch Live to Ideal for statevector amplitudes, or inspect Probabilities & Bloch spheres.'));
      else if (S.viz === 'qsphere') {
        if (!L.state) return void mount(vizBody, alertBox('', 'Switch Live to Ideal to view the pure-state Q-sphere.'));
        if (n > 10) return void mount(vizBody, alertBox('', 'The Q-sphere is shown for up to 10 qubits.'));
        mount(vizBody, h('div', { class: 'row', style: 'align-items:flex-start;gap:20px' }, charts.qsphere(sv.qsphere(L.state, n), { size: 280 }), h('div', { class: 'small muted', style: 'max-width:300px' }, h('p', 'Each dot is a basis state. Its size shows the probability and its colour the phase. |0…0⟩ sits at the north pole; states with more 1s sit lower.'), h('p', 'Drag to rotate.'), charts.phaseWheel(72))));
      } else if (S.viz === 'bloch') {
        if (!L.bloch) return void mount(vizBody, alertBox('', 'Bloch spheres are shown for up to 16 qubits.'));
        mount(vizBody, h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px;align-items:flex-start' }, L.bloch.map((b, q) => h('div', { class: 'col', style: 'align-items:center;gap:0' }, charts.blochSphere(b, { size: 150, label: `q[${q}]` }), h('span', { class: 'small muted' }, `purity ${b.purity.toFixed(3)}`)))),
          L.bloch.some(b => b.purity < 0.999) ? h('div', { class: 'small muted', style: 'margin-top:6px' }, 'A vector shorter than the sphere radius means that qubit is entangled with others.') : null);
      } else if (S.viz === 'unitary') {
        if (n > 6) return void mount(vizBody, alertBox('', 'The unitary matrix is shown for up to 6 qubits.'));
        try { const u = sv.unitary(circuitJSON(S.marker === null ? undefined : S.marker), paramEnv()); const d = 1 << n; const labels = Array.from({ length: d }, (_, i) => i.toString(2).padStart(n, '0'));
          mount(vizBody, h('div', { class: 'row', style: 'align-items:flex-start;gap:20px' }, charts.heatmap({ rows: d, cols: d, get: (r, c) => [u[2 * (r * d + c)], u[2 * (r * d + c) + 1]] }, { labels, maxSize: 300 }), h('div', { class: 'small muted', style: 'max-width:280px' }, h('p', `${d} × ${d} matrix of the circuit without measurements. Brightness is magnitude, colour is phase. Hover a cell for its value.`), charts.phaseWheel(72))));
        } catch (e) { mount(vizBody, alertBox('', /static|dynamic|measure|reset/i.test(e.message) ? 'A circuit with mid-circuit measurement, reset or conditions has no single unitary matrix.' : e.message)); }
      }
    }

    // ── side panel ───────────────────────────────────────────────────────────
    let qasmEd = null, codeEd = null;
    const qasmText = () => { if (!qasmMod) return ''; const c = circuitJSON(); return S.qasmVersion === '2' ? qasmMod.toQasm2(c) : qasmMod.toQasm3(c); };
    const applyQasm = debounce((text) => {
      if (!qasmMod || !qasmEd) return;
      let marks = [];
      try { marks = (qasmMod.lintQasm ? qasmMod.lintQasm(text) : []) || []; if (!Array.isArray(marks)) marks = marks.diagnostics || marks.errors || []; } catch { marks = []; }
      const staticMarks = diagnoseSource(text, 'qasm');
      for (const sm of staticMarks) {
        if (!marks.some((m) => m.line === sm.line && m.message === sm.message)) marks.push(sm);
      }
      const errors = marks.filter(m => (m.severity || 'error') === 'error');
      qasmEd.setMarkers(marks.map(m => ({ line: m.line, message: m.message, severity: m.severity })));
      qasmStatus(errors.length ? errors[0] : null, marks.length - errors.length);
      if (errors.length) return;
      try {
        const parsed = qasmMod.fromQasm(text); const json = parsed.toJSON ? parsed.toJSON() : parsed;
        const before = snapshot();
        loadJSON({ ...json, name: S.name }, true);
        if (snapshot() !== before) { S.undo.push(before); S.redo = []; ctx.setDirty(true); fromEditor = true; refresh({ keepEditor: true }); fromEditor = false; renderPalette(); }
      } catch (e) { qasmEd.setMarkers(e.line ? [{ line: e.line, message: e.message }] : []); qasmStatus({ line: e.line, message: e.message }, 0); }
    }, 350);
    const qasmMsg = h('div', { class: 'small', style: 'padding:5px 10px;border-top:1px solid var(--border);min-height:28px' });
    function qasmStatus(err, warnings) { mount(qasmMsg, err ? h('span', { class: 'status-err' }, `${err.line ? `Line ${err.line}: ` : ''}${err.message}`) : h('span', { class: 'muted' }, warnings ? `Parsed with ${warnings} warning${warnings > 1 ? 's' : ''}. Edits here update the diagram.` : 'In sync. Edits here update the diagram.')); }
    function refreshSide(opts = {}) {
      if (S.side === 'qasm') {
        if (!qasmMod) return void mount(sideBody, h('div', { style: 'padding:12px' }, alertBox('warn', 'The OpenQASM module is not available in this build.')));
        if (!qasmEd || !sideBody.contains(qasmEd.el)) {
          qasmEd = createEditor({ value: qasmText(), language: 'qasm', fill: true, onChange: (t) => applyQasm(t), ariaLabel: 'OpenQASM source' });
          qasmEd.el.style.flex = '1'; qasmEd.el.style.border = '0'; qasmEd.el.style.borderRadius = '0';
          mount(sideBody, h('div', { class: 'row gap4', style: 'padding:6px 10px;border-bottom:1px solid var(--border)' }, seg([['3', 'OpenQASM 3'], ['2', 'OpenQASM 2']], S.qasmVersion, (v) => { S.qasmVersion = v; ctx.store.set('composer.qasm', v); qasmEd.setValue(safeQasm()); qasmEd.setMarkers([]); }),
            h('span', { class: 'right row gap4' }, btn('', { icon: 'copy', kind: 'ghost', sm: true, title: 'Copy', onClick: () => copyText(qasmEd.getValue()) }), btn('', { icon: 'download', kind: 'ghost', sm: true, title: 'Download .qasm', onClick: () => download(`${S.name}.qasm`, qasmEd.getValue()) }))), qasmEd.el, qasmMsg);
          qasmStatus(null, 0);
        } else if (!opts.keepEditor) { qasmEd.setValue(safeQasm()); qasmEd.setMarkers([]); qasmStatus(null, 0); }
        return;
      }
      qasmEd = null;
      if (S.side === 'code') return void renderCode();
      if (S.side === 'params') return void renderParams();
      if (S.side === 'notes') return void renderNotes();
      renderGatePanel();
    }
    function safeQasm() { try { return qasmText(); } catch (e) { return `// Cannot export this circuit: ${e.message}\n`; } }
    function renderCode() {
      if (!expMod) return void mount(sideBody, h('div', { style: 'padding:12px' }, alertBox('warn', 'The exporters module is not available in this build.')));
      const fmts = (expMod.EXPORT_FORMATS || []).map(f => [f.id, f.label || f.name || f.id]);
      if (!fmts.some(f => f[0] === S.codeFormat)) S.codeFormat = fmts[0] && fmts[0][0];
      const f = (expMod.EXPORT_FORMATS || []).find(x => x.id === S.codeFormat) || {};
      let text;
      try { const out = expMod.exportCircuit(circuitJSON(), S.codeFormat); text = typeof out === 'string' ? out : (out.text ?? out.code ?? JSON.stringify(out, null, 2)); } catch (e) { text = `# Cannot export to this format: ${e.message}\n`; }
      const lang = /json/i.test(f.ext || f.language || S.codeFormat) ? 'json' : /qasm/i.test(S.codeFormat) ? 'qasm' : /js|javascript/i.test(f.language || '') ? 'javascript' : 'python';
      codeEd = createEditor({ value: text, language: f.language && ['python', 'json', 'qasm', 'javascript', 'text'].includes(f.language) ? f.language : lang, readOnly: true, fill: true, ariaLabel: 'Generated code' });
      codeEd.el.style.flex = '1'; codeEd.el.style.border = '0'; codeEd.el.style.borderRadius = '0';
      mount(sideBody, h('div', { class: 'row gap4', style: 'padding:6px 10px;border-bottom:1px solid var(--border)' }, select(fmts, S.codeFormat, (v) => { S.codeFormat = v; ctx.store.set('composer.code', v); renderCode(); }),
        h('span', { class: 'right row gap4' }, btn('', { icon: 'copy', kind: 'ghost', sm: true, title: 'Copy', onClick: () => copyText(text) }), btn('', { icon: 'download', kind: 'ghost', sm: true, title: 'Download', onClick: () => download(`${S.name}${f.ext ? (f.ext.startsWith('.') ? f.ext : '.' + f.ext) : '.txt'}`, text) }))), codeEd.el);
    }
    function renderParams() {
      const syms = Circuit.from(circuitJSON()).parameters();
      const vals = S.meta.paramValues || {};
      if (!syms.length) return void mount(sideBody, h('div', { style: 'padding:14px' }, empty('sliders', 'No free parameters', 'Type a name such as theta or 2*gamma into a gate angle to make it a parameter you can sweep here.')));
      mount(sideBody, h('div', { style: 'padding:12px 14px' }, h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Values used by the live preview and by Run. Angles accept expressions such as pi/3.'),
        syms.map(s => {
          const v = typeof vals[s] === 'number' ? vals[s] : 0;
          const num = h('input', { class: 'input', style: 'width:110px', value: formatAngle(v, 5), onchange: () => { try { const x = evalParam(num.value); setVal(x); num.value = formatAngle(x, 5); slider.value = x; num.classList.remove('invalid'); } catch { num.classList.add('invalid'); } } });
          const slider = h('input', { type: 'range', min: -2 * Math.PI, max: 2 * Math.PI, step: 0.01, value: v, style: 'flex:1', 'aria-label': `${s} value`, oninput: () => { setVal(+slider.value); num.value = formatAngle(+slider.value, 5); } });
          const setVal = (x) => { S.meta.paramValues = { ...(S.meta.paramValues || {}), [s]: x }; ctx.setDirty(true); scheduleLive(); };
          return field(s, h('div', { class: 'row gap4' }, slider, num));
        })));
    }
    function renderGatePanel() {
      const sel = [...S.selected];
      if (sel.length !== 1) return void mount(sideBody, h('div', { style: 'padding:14px' }, empty('circuit', sel.length ? `${sel.length} gates selected` : 'No gate selected', sel.length ? 'Use Delete, Ctrl+C, Ctrl+D, or More → Group into custom gate.' : 'Click a gate on the canvas to edit its qubits, angles, controls and condition.')));
      const op = sel[0];
      const custom = S.gates[op.gate];
      const def = custom ? null : gateDef(op.gate);
      const names = custom ? custom.params || [] : def.params;
      const qubitOpts = Array.from({ length: S.qubits }, (_, i) => [i, `q[${i}]`]);
      const role = (i) => { if (custom || !def) return `Qubit ${i}`; const nc = def.variadic === 'controls' ? op.qubits.length - 1 : def.ctrl; if (i < nc) return nc > 1 ? `Control ${i + 1}` : 'Control'; return op.qubits.length - nc > 1 ? `Target ${i - nc + 1}` : nc ? 'Target' : 'Qubit'; };
      const setQubit = (i, v) => { v = +v; const other = op.qubits.indexOf(v); edit(() => moveToFit(op, () => { if (other >= 0) op.qubits[other] = op.qubits[i]; if (op.controls) op.controls = op.controls.filter(c => c !== v); op.qubits[i] = v; })); };
      const kids = [h('div', { class: 'row gap4', style: 'margin-bottom:4px' }, h('span', { style: 'font-weight:600;font-size:14px' }, custom ? op.gate : def.name), custom ? tag('custom', 'purple') : def.clifford ? tag('Clifford', 'green') : null),
        h('div', { class: 'small muted mono', style: 'margin-bottom:10px;white-space:pre-wrap' }, describeOp(op, S.gates).split('\n').slice(1).join('\n'))];
      if (!(def && def.kind === 'barrier')) kids.push(h('div', { class: 'grid c2', style: 'gap:8px' }, op.qubits.map((q, i) => field(role(i), select(qubitOpts, q, (v) => setQubit(i, v))))));
      names.forEach((nm, i) => {
        const cur = op.params[i];
        const inp = h('input', { class: 'input', style: 'flex:1;min-width:90px', value: typeof cur === 'number' ? formatAngle(cur, 6) : String(cur), spellcheck: 'false', 'aria-label': nm, onchange: () => commitParam(inp.value) });
        const commitParam = (text) => { try { parseExpr(text); const syms = freeSymbols(text); const val = syms.size ? text.trim() : (/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(text.trim()) ? +text : text.trim()); evalParam(val, Object.fromEntries([...syms].map(s => [s, 0]))); edit(() => { op.params[i] = val; }); } catch (e) { inp.classList.add('invalid'); toast(`${nm}: ${e.message}`, 'err'); } };
        kids.push(field(nm, h('div', { class: 'row gap4' }, inp, ...[['π/4', 'pi/4'], ['π/2', 'pi/2'], ['π', 'pi']].map(([t, v]) => btn(t, { sm: true, onClick: () => commitParam(v) }))), i === 0 ? 'Numbers, pi expressions (3*pi/8), or a parameter name (theta).' : null));
      });
      if (def && def.kind === 'measure') kids.push(field('Writes classical bit', select(Array.from({ length: Math.max(S.clbits, 1) }, (_, i) => [i, `c[${i}]`]), op.clbits[0], (v) => edit(() => { op.clbits = [+v]; }))));
      if (custom || (def && def.kind === 'unitary')) {
        const free = qubitOpts.filter(([q]) => !op.qubits.includes(q) && !(op.controls || []).includes(q));
        kids.push(field('Added controls', h('div', (op.controls || []).map(c => h('span', { class: 'chip' }, `q[${c}]`, h('button', { type: 'button', 'aria-label': `Remove control q[${c}]`, onclick: () => edit(() => { op.controls = op.controls.filter(x => x !== c); if (!op.controls.length) delete op.controls; }) }, '×'))),
          free.length ? select([['', 'Add control…'], ...free], '', (v) => { if (v !== '') edit(() => moveToFit(op, () => { op.controls = [...(op.controls || []), +v]; })); }) : null), 'The gate acts only when every control qubit is |1⟩.'));
        if (S.clbits > 0) kids.push(field('Classical condition', h('div', { class: 'row gap4' }, toggle(!!op.cond, (on) => edit(() => { if (on) op.cond = { bits: [0], value: 1 }; else delete op.cond; })),
          op.cond ? h('span', { class: 'row gap4' }, 'run if', select(Array.from({ length: S.clbits }, (_, i) => [i, `c[${i}]`]), op.cond.bits[0], (v) => edit(() => { op.cond = { bits: [+v], value: op.cond.value ? 1 : 0 }; })), '=', select([[1, '1'], [0, '0']], op.cond.value, (v) => edit(() => { op.cond.value = +v; }))) : h('span', { class: 'small muted' }, 'Always runs'))));
        // matrix for small numeric gates
        const total = op.qubits.length + (op.controls ? op.controls.length : 0);
        if (!custom && total <= 3 && (op.params || []).every(p => typeof p === 'number' || freeSymbols(p).size === 0)) {
          try { const m = opMatrix({ ...op, params: (op.params || []).map(p => evalParam(p)) }); const d = 1 << total;
            kids.push(field(`Matrix (${d} × ${d})`, h('div', { style: 'overflow:auto' }, h('table', { class: 'mtx' }, Array.from({ length: d }, (_, r) => h('tr', Array.from({ length: d }, (_, c) => h('td', charts.fmtC(m[2 * (r * d + c)], m[2 * (r * d + c) + 1], 3)))))), 'Basis order: first listed qubit is the least significant bit.')));
          } catch { /* matrix not available for this op */ }
        }
      }
      if (custom) kids.push(h('div', { class: 'row gap4', style: 'margin-top:8px' }, btn('Expand here', { icon: 'expand', sm: true, onClick: () => expandCustom(op) }), btn('Delete definition', { icon: 'trash', sm: true, kind: 'danger', onClick: async () => { const uses = S.columns.flat().filter(o => o.gate === op.gate); if (await confirmDialog('Delete custom gate', `Remove “${op.gate}” and its ${uses.length} use${uses.length === 1 ? '' : 's'} from this circuit?`, 'Delete', true)) { edit(() => { removeOps(uses); const g = { ...S.gates }; delete g[op.gate]; S.gates = g; }); renderPalette(); } } })));
      kids.push(h('div', { class: 'row gap4', style: 'margin-top:14px' }, btn('Delete gate', { icon: 'trash', sm: true, onClick: () => edit(() => removeOps([op])) }), btn('Duplicate', { icon: 'copy', sm: true, onClick: () => duplicate([op]) })));
      mount(sideBody, h('div', { style: 'padding:12px 14px' }, kids));
    }

    // ── refresh ──────────────────────────────────────────────────────────────
    function refresh(opts = {}) {
      undoBtn.disabled = !S.undo.length; redoBtn.disabled = !S.redo.length;
      inspectBtn.classList.toggle('on', S.inspect);
      mount(stepBox, S.inspect ? [btn('', { icon: 'chev-left', kind: 'ghost', sm: true, title: 'Step back (←)', onClick: () => step(-1) }), h('span', { class: 'small mono' }, `${S.marker}/${S.columns.length}`), btn('', { icon: 'chev-right', kind: 'ghost', sm: true, title: 'Step forward (→)', onClick: () => step(1) })] : []);
      if (S.lastRun && !opts.keepRun) S.lastRun.stale = S.lastRun.snapshot !== snapshot();
      nameInput.value = S.name;
      mount(crumbs, h('a', { href: '#/workspace' }, 'Workspace'), ...(S.path ? S.path.split('/').slice(0, -1).flatMap(p => [' / ', p]) : []), ' / ', S.path ? S.path.split('/').pop() : h('span', { class: 'muted' }, 'not saved yet'));
      ctx.setTitle(S.name);
      renderCanvas(); renderStats(); refreshSide(opts); scheduleLive();
    }
    function step(d) { S.marker = Math.max(0, Math.min(S.columns.length, (S.marker ?? 0) + d)); refresh({ keepEditor: true }); }

    // ── run / save / menus ───────────────────────────────────────────────────
    async function runDialog() {
      const cfg = ctx.store.get('composer.run', { shots: 1024, seed: 1 });
      const shots = h('input', { class: 'input', type: 'number', min: 1, max: 1000000, value: cfg.shots });
      const seed = h('input', { class: 'input', type: 'number', min: 0, value: cfg.seed });
      const st = Circuit.from(circuitJSON()).stats();
      const m = modal({ title: 'Run circuit', body: h('div', h('div', { class: 'grid c2' }, field('Shots', shots, 'How many times to sample'), field('Seed', seed, 'Same seed, same counts')),
        field('Backend', h('div', { class: 'row gap4' }, tag('State vector (exact)', 'green'), h('span', { class: 'small muted' }, `${st.qubits} qubits · ${sv.fmtBytes(16 * 2 ** st.qubits)}`)), 'Noise models, density matrix, stabilizer, MPS and the automatic planner are in Simulators & Noise.'),
        st.measurements === 0 ? alertBox('warn', 'No measure gates: the run will have no counts. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); measureAll(); m.close(); runDialog(); } }, 'Measure all qubits')) : null,
        st.parameters.length ? h('div', { class: 'small muted' }, `Free parameters use the values on the Parameters tab: ${st.parameters.join(', ')}.`) : null),
        actions: [{ label: 'Open in Simulators & Noise', onClick: (close) => { close(); handoff('simulators'); } }, { label: 'Run on IBM hardware', onClick: (close) => { close(); runOnIbm(); } }, { label: 'Cancel' }, { label: 'Run', kind: 'primary', onClick: (close) => { const c = { shots: Math.max(1, Math.min(1e6, +shots.value | 0)), seed: Math.max(0, +seed.value | 0) }; ctx.store.set('composer.run', c); close(); run(c); } }] });
    }
    /** Send this circuit to the user's own IBM machine, and bring the counts back into the viewer. */
    async function runOnIbm() {
      const circ = circuitJSON(), started = new Date().toISOString();
      const { runOnIbmDialog } = await import('../ibm_client.js');
      runOnIbmDialog(ctx, circ, {
        shots: ctx.store.get('composer.run', { shots: 1024 }).shots, params: paramEnv(), name: S.name,
        onCounts: (counts, info) => {
          S.lastRun = { counts, shots: info.shots, seed: null, backend: `IBM ${info.backend}`, exact: false, measured: Object.keys(counts || {}).length > 0, elapsedMs: null, snapshot: snapshot(), stale: false, jobId: info.jobId };
          S.viz = 'counts'; vizTabs.setActive('counts'); renderViz();
          ctx.recordRun({ name: S.name, kind: 'circuit', source: 'composer', path: S.path, backend: `IBM ${info.backend}`, exact: false, status: 'succeeded', startedAt: started, shots: info.shots, qubits: circ.qubits, tags: ['hardware', 'ibm'],
            circuit: circ, result: { counts, jobId: info.jobId },
            passport: ctx.passport({ backend: `IBM Quantum ${info.backend} (real hardware)`, exact: false, shots: info.shots, verdict: 'Measured on IBM hardware. The counts carry that machine\u2019s noise and are not reproducible from a seed.', notes: [`IBM job ${info.jobId}`, 'Compiled to the backend\u2019s native gates and coupling map by this app, then sent with the sampler v2 primitive.'] }) });
        },
      });
    }
    async function run({ shots, seed }) {
      const circ = circuitJSON(), started = new Date().toISOString();
      runBtn.disabled = true; mount(runBtn, spinner(), ' Running');
      try {
        const r = await ctx.compute('statevector', 'run', [circ, { shots, seed, params: paramEnv() }]);
        S.lastRun = { counts: r.counts, shots, seed, backend: r.backend, exact: true, measured: r.measured, elapsedMs: r.elapsedMs, snapshot: snapshot(), stale: false };
        S.viz = 'counts'; vizTabs.setActive('counts'); renderViz();
        ctx.recordRun({ name: S.name, kind: 'circuit', source: 'composer', path: S.path, backend: r.backend, exact: true, status: 'succeeded', startedAt: started, durationMs: r.elapsedMs, shots, seed, qubits: circ.qubits,
          circuit: circ, result: { counts: r.counts, dynamic: r.dynamic }, passport: ctx.passport({ backend: 'statevector (JavaScript, exact)', exact: true, seed, shots, runtimeMs: r.elapsedMs, verdict: 'Exact state-vector simulation; counts are sampled from the exact distribution.', notes: r.dynamic ? ['Dynamic circuit: one trajectory per shot.'] : [] }) });
      } catch (e) {
        toast('Run failed: ' + e.message, 'err', 7000);
        ctx.recordRun({ name: S.name, kind: 'circuit', source: 'composer', path: S.path, backend: 'statevector', status: 'failed', startedAt: started, error: e.message, shots, seed, circuit: circ });
      } finally { runBtn.disabled = false; mount(runBtn, icon('play'), 'Run'); }
    }
    function measureAll() { edit(() => { if (S.clbits < S.qubits) S.clbits = S.qubits; const col = []; for (let q = 0; q < S.qubits; q++) col.push({ gate: 'measure', qubits: [q], clbits: [q] }); S.columns.push(col); }); }
    async function save(asNew) {
      let path = S.path;
      if (!path || asNew || S.fileKind !== 'circuit') {
        const name = await promptDialog(asNew ? 'Save a copy' : 'Save circuit', 'File name', S.name, 'Save');
        if (!name) return;
        path = (S.path && S.path.includes('/') ? S.path.split('/').slice(0, -1).join('/') + '/' : '') + name.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.sqc';
        if (!S.name || S.name === 'Untitled circuit') S.name = name;
      }
      try { await ctx.ws.write(path, JSON.stringify(circuitJSON(), null, 2)); S.path = path; S.fileKind = 'circuit'; ctx.setDirty(false); ctx.recents.touch(path, 'circuit'); history.replaceState(null, '', '#/composer?path=' + encodeURIComponent(path)); toast('Saved', 'ok'); refresh({ keepEditor: true }); }
      catch (e) { toast('Save failed: ' + e.message, 'err', 6000); }
    }
    function handoff(page) { ctx.store.set('handoff', { circuit: circuitJSON(), params: paramEnv(), from: 'composer', at: Date.now() }); ctx.setDirty(false); ctx.nav(page, { from: 'composer' }); }
    function moreMenu(anchor) {
      menu(anchor, [
        { label: 'Measure all qubits', icon: 'gauge', onClick: measureAll },
        { label: 'Append inverse of circuit', icon: 'undo', onClick: () => { try { const inv = Circuit.from(circuitJSON()).inverse(); edit(() => { for (const c of layoutColumns(inv)) S.columns.push(c); }); } catch (e) { toast(e.message, 'err'); } } },
        { label: 'Group selection into custom gate…', icon: 'box', disabled: !S.selected.size, onClick: groupSelection },
        { label: 'Compact columns', icon: 'collapse', onClick: () => edit(() => { S.columns = layoutColumns(circuitJSON()); }) },
        { label: 'Simplify with ZX-calculus…', icon: 'wand', onClick: zxSimplifyDialog },
        '-',
        { label: 'Open in 3D Quantum Lab', icon: 'box', onClick: () => handoff('quantum3d') },
        { label: 'Open in Transpiler', icon: 'transpile', onClick: () => handoff('transpiler') },
        { label: 'Open in Simulators & Noise', icon: 'noise', onClick: () => handoff('simulators') },
        { label: 'Open in Resource Estimator', icon: 'estimate', onClick: () => handoff('estimator') },
        '-',
        { label: 'Import OpenQASM or JSON…', icon: 'upload', onClick: importDialog },
        { label: 'Play through the circuit', icon: 'play', onClick: play },
        { label: 'Show or hide layer lines', icon: 'collapse', onClick: () => { ctx.store.set('composer.dividers', !ctx.store.get('composer.dividers', false)); renderCanvas(); } },
        { label: 'Remove all probes', icon: 'x', disabled: !(S.meta.probes || []).length, onClick: () => edit(() => { S.meta = { ...S.meta, probes: [] }; }) },
        { label: 'Describe a circuit in words…', icon: 'text', onClick: describeDialog },
        { label: 'Download probabilities (.csv)', icon: 'download', disabled: !S.live, onClick: () => download(`${S.name}-probabilities.csv`, 'state,probability\n' + Array.from(S.live.probs, (p, i) => `${i.toString(2).padStart(S.live.n, '0')},${p}`).join('\n'), 'text/csv') },
        { label: 'Download probabilities (.parquet)', icon: 'download', disabled: !S.live, onClick: () => download(`${S.name}-probabilities.parquet`, toParquet(['state', 'probability'], Array.from(S.live.probs, (p, i) => [i.toString(2).padStart(S.live.n, '0'), p]), { types: { state: 'string', probability: 'double' } }), 'application/vnd.apache.parquet') },
        { label: 'Download circuit (.sqc JSON)', icon: 'download', onClick: () => download(`${S.name}.sqc`, JSON.stringify(circuitJSON(), null, 2), 'application/json') },
        { label: 'Download diagram (.svg)', icon: 'image', onClick: () => { const svg = canvas.querySelector('svg').cloneNode(true); svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); const cs = getComputedStyle(document.documentElement); const vars = ['--wire', '--text', '--text2', '--text3', '--primary', '--bg', '--border2', '--g-pauli', '--g-clifford', '--g-phase', '--g-rotation', '--g-controlled', '--g-entangling', '--g-multi', '--g-nonunitary', '--g-custom', '--font', '--mono'].map(v => `${v}:${cs.getPropertyValue(v)}`).join(';'); svg.insertBefore(h('style', `svg{${vars}}${CANVAS_CSS}`), svg.firstChild); download(`${S.name}.svg`, new XMLSerializer().serializeToString(svg), 'image/svg+xml'); } },
        { label: 'Download diagram (.png)', icon: 'image', onClick: downloadPng },
        { label: 'Copy shareable link', icon: 'link', onClick: () => copyText(`${location.origin}/#/composer?c=${b64.enc(JSON.stringify(circuitJSON()))}`) },
        '-',
        { label: 'Save a copy…', icon: 'save', onClick: () => save(true) },
        { label: 'Clear circuit', icon: 'trash', danger: true, onClick: () => edit(() => { S.columns = []; S.selected = new Set(); }) },
      ], { alignRight: true, width: 260 });
    }
    function downloadPng() {
      const svg = canvas.querySelector('svg').cloneNode(true); svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const cs = getComputedStyle(document.documentElement);
      const vars = ['--wire', '--text', '--text2', '--text3', '--primary', '--bg', '--border2', '--g-pauli', '--g-clifford', '--g-phase', '--g-rotation', '--g-controlled', '--g-entangling', '--g-multi', '--g-nonunitary', '--g-custom', '--font', '--mono'].map(v => `${v}:${cs.getPropertyValue(v)}`).join(';');
      svg.insertBefore(h('style', `svg{${vars}}${CANVAS_CSS}`), svg.firstChild);
      const w = +svg.getAttribute('width'), ht = +svg.getAttribute('height'), img = new Image();
      img.onload = () => {
        const cv = Object.assign(document.createElement('canvas'), { width: w * 2, height: ht * 2 }), g = cv.getContext('2d');
        g.fillStyle = cs.getPropertyValue('--bg') || '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
        cv.toBlob((blob) => { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${S.name}.png` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
      };
      img.onerror = () => toast('Could not render the diagram to PNG.', 'err');
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    }
    function describeDialog() {
      const ta = h('textarea', { class: 'input', style: 'width:100%;height:120px', placeholder: 'ghz on 3 qubits, then measure all' });
      modal({ title: 'Describe a circuit', wide: true, body: h('div', ta, h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Fixed phrase patterns, not an AI. Separate steps with commas or "then". For example: ' + PHRASES.join(' · ') + '. The result replaces the current circuit; Undo brings it back.')),
        actions: [{ label: 'Cancel' }, { label: 'Build', kind: 'primary', onClick: (close) => { try { const c = describeToCircuit(ta.value); edit(() => loadJSON(c, true)); close(); } catch (e) { toast(e.message, 'err', 8000); } } }] });
    }
    async function zxSimplifyDialog() {
      try {
        const zx = await ctx.core('zx');
        const before = circuitJSON();
        const res = zx.simplify(before);
        const bOps = res.before ?? (before.ops || []).length, aOps = res.after ?? (res.circuit?.ops || []).length;
        const okEq = Boolean(res.verification && res.verification.equal);
        modal({
          title: 'ZX-Calculus Phase-Gadget Simplification',
          wide: true,
          body: h('div',
            h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
              tag(`Before: ${bOps} gates (${res.twoQubitBefore ?? 0} 2Q)`),
              tag(`After: ${aOps} gates (${res.twoQubitAfter ?? 0} 2Q)`, aOps < bOps ? 'green' : 'blue'),
              tag(okEq ? 'Equivalence Verified' : 'Unchanged', okEq ? 'green' : 'orange')),
            h('div', { class: 'small muted', style: 'margin-bottom:8px' }, res.reading || `Reduced ${bOps - aOps} gate(s) across the CNOT/X/diagonal phase-gadget fragment.`),
            res.circuit ? circuitPreview(res.circuit) : null),
          actions: [
            { label: 'Cancel' },
            res.simplified ? { label: 'Apply Simplified Circuit', kind: 'primary', onClick: (close) => { edit(() => loadJSON(res.circuit, true)); toast(`ZX simplified: ${bOps} → ${aOps} gates`, 'ok'); close(); } } : null,
          ].filter(Boolean),
        });
      } catch (e) { toast(`ZX simplify failed: ${e.message}`, 'err', 6000); }
    }
    function importDialog() {
      const ta = h('textarea', { class: 'input', style: 'width:100%;height:240px;font-family:var(--mono);font-size:12px', placeholder: 'Paste OpenQASM 2 or 3, or Sansqrit circuit JSON…', spellcheck: 'false' });
      modal({ title: 'Import circuit', wide: true, body: h('div', ta, h('div', { class: 'small muted', style: 'margin-top:6px' }, 'The pasted circuit replaces the current one. Undo brings the old one back.')), actions: [{ label: 'Cancel' }, { label: 'Import', kind: 'primary', onClick: (close) => {
        const text = ta.value.trim(); if (!text) return;
        try { let json; if (text.startsWith('{')) json = JSON.parse(text); else if (expMod && expMod.importCircuit) { const r = expMod.importCircuit(text); json = r.circuit || r; } else if (qasmMod) json = qasmMod.fromQasm(text); else throw new Error('No importer available');
          json = json.toJSON ? json.toJSON() : json; Circuit.from(json).validate(); edit(() => loadJSON(json, true)); renderPalette(); close(); } catch (e) { toast('Import failed: ' + e.message, 'err', 7000); } } }] });
    }

    // ── keyboard ─────────────────────────────────────────────────────────────
    function onKey(e) {
      const t = e.target; const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
      if (mod && e.key === 'Enter' && !typing) { e.preventDefault(); runDialog(); return; }
      if (typing || document.querySelector('.modal-ov')) return;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (mod && e.key.toLowerCase() === 'c') { S.clipboard = [...S.selected].map(cloneOp); }
      else if (mod && e.key.toLowerCase() === 'x') { S.clipboard = [...S.selected].map(cloneOp); edit(() => removeOps([...S.selected])); }
      else if (mod && e.key.toLowerCase() === 'v') { if (S.clipboard.length) duplicate(S.clipboard.filter(o => [...o.qubits, ...(o.controls || [])].every(q => q < S.qubits))); }
      else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate([...S.selected]); }
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); S.selected = new Set(S.columns.flat()); renderCanvas(); refreshSide(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && S.selected.size) { e.preventDefault(); edit(() => removeOps([...S.selected])); }
      else if (S.inspect && e.key === 'ArrowRight') step(1);
      else if (S.inspect && e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'Escape' && S.selected.size) { S.selected = new Set(); renderCanvas(); refreshSide(); }
    }
    window.addEventListener('keydown', onKey);
    const onTheme = () => { renderViz(); };
    window.addEventListener('sq-theme', onTheme);

    // ── initial load ─────────────────────────────────────────────────────────
    try {
      if (params.c) { loadJSON(JSON.parse(b64.dec(params.c))); S.path = null; }
      else if (params.from) { const hnd = ctx.store.get('handoff', null); if (hnd && hnd.circuit) { loadJSON(hnd.circuit); if (hnd.params) S.meta.paramValues = { ...hnd.params }; S.path = null; } }
      else if (S.path) {
        const f = await ctx.ws.read(S.path);
        const text = f.content ?? f.text ?? '';
        if (/\.qpy$/i.test(S.path)) {
          // QPY is read far enough to say what the file is; its instructions are not decoded here
          const { describeQpy } = await import('/core/qpy.js');
          const bytes = f.bytes ? new Uint8Array(f.bytes) : new TextEncoder().encode(text);
          const said = describeQpy(bytes);
          toast(said.ok ? `${said.reading} ${said.advice}` : `${said.error} ${said.advice}`, said.ok ? 'warn' : 'err', 12000);
          S.path = null;
          return;
        }
        if (/\.qasm$/i.test(S.path)) { if (!qasmMod) throw new Error('The OpenQASM module is not available.'); const p = qasmMod.fromQasm(text); loadJSON(p.toJSON ? p.toJSON() : p); S.fileKind = 'qasm'; S.name = S.path.split('/').pop().replace(/\.qasm$/i, ''); }
        else { loadJSON(JSON.parse(text)); if (!S.name || S.name === 'Untitled circuit') S.name = S.path.split('/').pop().replace(/\.sqc$/i, ''); }
        ctx.recents.touch(S.path, S.fileKind);
      } else {
        const draft = ctx.store.get('composer.draft', null);
        if (draft) loadJSON(draft);
        else loadJSON({ name: 'Untitled circuit', qubits: 3, clbits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }] });
      }
    } catch (e) { toast('Could not open the circuit: ' + e.message, 'err', 7000); S.path = null; }
    renderPalette(); refresh(); ctx.setDirty(false);
    const draftTimer = setInterval(() => { if (!S.path) ctx.store.set('composer.draft', circuitJSON()); }, 4000);

    return () => { disposed = true; clearInterval(playTimer); clearInterval(draftTimer); if (!S.path) ctx.store.set('composer.draft', circuitJSON()); window.removeEventListener('keydown', onKey); window.removeEventListener('sq-theme', onTheme); window.removeEventListener('pointermove', onDragMove); };
  },
};
