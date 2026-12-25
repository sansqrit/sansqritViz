/**
 * Matrix Engine studio (route #/matrix).
 * Tabs: multiply & explain, plan inspector, circuit on the sparse engine, benchmark, codec.
 * Small work runs on the UI thread through /core/matrix_engine.js; circuit runs and benchmarks run in the worker.
 */
import { h, mount, btn, tag, tabs, table, field, select, toggle, alertBox, maturity, toast, download, copyText, spinner, empty, css, debounce, fmtInt, fmtMs, fmtBytes, fmtNum } from '../ui.js';
import { heatmap, countsChart, fmtC } from '../charts.js';
import * as M from '/core/matrix_engine.js';
import { rng } from '/core/linalg.js';

const CSS = `
.mx-wrap{max-width:1240px;margin:0 auto}
.mx-cols{display:grid;grid-template-columns:minmax(320px,460px) 1fr;gap:16px;align-items:start}
@media (max-width:980px){.mx-cols{grid-template-columns:1fr}}
.mx-grid{display:grid;gap:3px;overflow:auto;padding:2px}
.mx-cell{width:100%;min-width:52px;padding:3px 4px;font-family:var(--mono);font-size:12px;border:1px solid var(--border);border-radius:4px;background:var(--bg);color:var(--text);text-align:right}
.mx-cell:focus{outline:2px solid var(--primary);outline-offset:-1px}
.mx-cell.bad{border-color:var(--danger)}
.mx-cell.zero{color:var(--text3)}
.mx-out{min-width:64px;padding:4px 6px;font-family:var(--mono);font-size:12px;border:1px solid var(--border);border-radius:4px;background:var(--bg2);color:var(--text);text-align:right;cursor:pointer}
.mx-out.zero{color:var(--text3)}
.mx-out.sel{border-color:var(--primary);box-shadow:0 0 0 1px var(--primary)}
.mx-tree{font-size:13px}
.mx-node{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:5px 8px;border-left:2px solid var(--border2);margin:3px 0;background:var(--bg2);border-radius:0 4px 4px 0}
.mx-kids{margin-left:18px}
.mx-mono{font-family:var(--mono);font-size:12px;word-break:break-all}
.mx-formula{font-family:var(--mono);font-size:12px;padding:2px 0;border-bottom:1px solid var(--border)}
.mx-num{width:110px}
.mx-dim{width:104px}
.mx-idx{font:10px var(--mono);color:var(--text3);text-align:center;align-self:center;white-space:nowrap}
`;

const GATE_PRESETS = [['h', 'Hadamard (2×2)'], ['x', 'Pauli X (2×2)'], ['y', 'Pauli Y (2×2)'], ['z', 'Pauli Z (2×2)'], ['s', 'S phase (2×2)'], ['t', 'T phase (2×2)'], ['sx', '√X (2×2)'],
  ['cx', 'CNOT (4×4)'], ['cz', 'CZ (4×4)'], ['swap', 'SWAP (4×4)'], ['iswap', 'iSWAP (4×4)'], ['ccx', 'Toffoli (8×8)']];
const GATE_NQ = { h: 1, x: 1, y: 1, z: 1, s: 1, t: 1, sx: 1, cx: 2, cz: 2, swap: 2, iswap: 2, ccx: 3 };

/** Parse "0.5-0.5i", "i", "-2i", "1e-3", "3" → [re, im]; throws on anything else. */
function parseComplex(text) {
  const s = String(text).replace(/\s+/g, '').replace(/−/g, '-').replace(/j/g, 'i');
  if (s === '') return [0, 0];
  const num = (x) => { if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(x)) throw new Error(`Cannot read "${text}" as a complex number (examples: 0.5, -2i, 0.5-0.5i)`); return Number(x); };
  if (!s.endsWith('i')) return [num(s), 0];
  const body = s.slice(0, -1);
  let cut = -1;
  for (let k = body.length - 1; k > 0; k--) if ((body[k] === '+' || body[k] === '-') && !/e/i.test(body[k - 1])) { cut = k; break; }
  const imText = cut < 0 ? body : body.slice(cut), reText = cut < 0 ? '' : body.slice(0, cut);
  const im = imText === '' || imText === '+' ? 1 : imText === '-' ? -1 : num(imText);
  return [reText ? num(reText) : 0, im];
}
const short = (x) => String(Number(x.toPrecision(6)));
function complexText(re, im) {
  if (re === 0 && im === 0) return '0';
  if (im === 0) return short(re);
  const i = im === 1 ? 'i' : im === -1 ? '-i' : short(im) + 'i';
  return re === 0 ? i : short(re) + (im > 0 ? '+' : '') + i;
}
const shortHex = (x) => (x ? x.slice(0, 12) + '…' : '—');
const shapeText = (s) => `${s[0]}×${s[1]}`;
const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
function numInput(value, attrs = {}) { return h('input', { class: 'input mx-num', type: 'number', value, ...attrs }); }
function kv(pairs) { return h('div', { class: 'kv' }, pairs.filter(Boolean).map(([k, v, tip]) => [h('div', { class: 'muted', 'data-tip': tip || null }, k), h('div', v)])); }
function statCard(label, value, sub) { return h('div', { class: 'card pad' }, h('div', { class: 'small muted' }, label), h('div', { style: 'font-size:18px;font-weight:600' }, value), sub ? h('div', { class: 'small muted' }, sub) : null); }
function showError(e) {
  const kind = e && e.name === 'Cancelled' ? 'warn' : 'err';
  return alertBox(kind, e && e.name === 'Cancelled' ? 'Stopped. No result was produced.' : h('div', h('strong', (e && e.name) || 'Error'), ': ', (e && e.message) || String(e)));
}
function limitBox(err) {
  return alertBox('err', h('div', h('strong', `${err.name}${err.code ? ` (${err.code})` : ''}`), h('div', { style: 'margin:4px 0' }, err.message)),
    err.cap ? kv([['Cap that was hit', h('span', { class: 'mono' }, `${err.cap} = ${err.limit}`)],
      ...Object.entries(err.estimate || {}).map(([k, v]) => [`Estimate: ${k}`, h('span', { class: 'mx-mono' }, String(v))])]) : null,
    err.alternatives && err.alternatives.length ? h('div', { style: 'margin-top:6px' }, h('div', { class: 'small muted' }, 'What to use instead'), h('ul', { style: 'margin:2px 0 0 18px' }, err.alternatives.map(a => h('li', a)))) : null);
}

// ── matrix model ─────────────────────────────────────────────────────────────
// Only the non-zero entries are kept ({"row,col": text}), so the size of a matrix costs nothing.
const MAX_DIM = 1e9;          // largest number of rows or columns the boxes accept
const MAX_FILL = 90_000;      // most entries a preset writes: a random fill overshoots, and the engine stops at 100,000
const WIN = 8;                // rows and columns shown at a time
const blank = (rows, cols) => ({ rows, cols, e: {} });
const at = (m, r, c) => m.e[`${r},${c}`] || '0';
function put(m, r, c, text) { if (text === '' || text === '0') delete m.e[`${r},${c}`]; else m.e[`${r},${c}`] = text; }
const entries = (m) => Object.entries(m.e).map(([k, text]) => { const [r, c] = k.split(',').map(Number); return [r, c, text]; });
const identityOf = (rows, cols) => { const m = blank(rows, cols); for (let i = 0; i < Math.min(rows, cols); i++) m.e[`${i},${i}`] = '1'; return m; };
/** What the page kept last time; an earlier version kept every cell in a full grid. */
function restore(saved) {
  if (!saved || !(saved.rows >= 1) || !(saved.cols >= 1)) return null;
  if (saved.e) return saved;
  if (!Array.isArray(saved.cells)) return null;
  const m = blank(saved.rows, saved.cols);
  saved.cells.forEach((row, r) => row.forEach((t, c) => put(m, r, c, String(t).trim())));
  return m;
}
function fromDense(d, rows, cols) { const m = blank(rows, cols); for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) put(m, r, c, complexText(d[2 * (r * cols + c)], d[2 * (r * cols + c) + 1])); return m; }
const toSparse = (m) => M.SparseMatrix.fromTriplets([m.rows, m.cols], entries(m).map(([r, c, text]) => [r, c, ...parseComplex(text)]));
function resize(m, rows, cols) { const out = blank(rows, cols); for (const [r, c, text] of entries(m)) if (r < rows && c < cols) put(out, r, c, text); return out; }
function tooMany(count) { return new Error(`This preset would write ${fmtInt(count)} entries; the most it writes is ${fmtInt(MAX_FILL)}. Use a smaller size or a lower density, or type the entries you need.`); }
function preset(kind, m, opt) {
  if (kind.startsWith('gate:')) { const id = kind.slice(5), nq = GATE_NQ[id], d = 1 << nq; return fromDense(M.SparseMatrix.fromGate({ gate: id, qubits: Array.from({ length: nq }, (_, i) => i), params: [] }).toDense(), d, d); }
  if (kind === 'zero') return blank(m.rows, m.cols);
  const n = Math.min(m.rows, m.cols), rand = rng(opt.seed);
  if (kind !== 'random' && n > MAX_FILL) throw tooMany(n);
  if (kind === 'identity') return identityOf(m.rows, m.cols);
  if (kind === 'permutation') {
    const p = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    const out = blank(n, n); p.forEach((r, c) => put(out, r, c, '1')); return out;
  }
  if (kind === 'diagonal') { const out = blank(n, n); for (let i = 0; i < n; i++) { const a = 2 * Math.PI * rand(); put(out, i, i, complexText(Number(Math.cos(a).toFixed(4)), Number(Math.sin(a).toFixed(4)))); } return out; }
  // random sparse
  const size = m.rows * m.cols, expected = Math.round(size * opt.density);
  if (expected > MAX_FILL) throw tooMany(expected);
  const any = () => [Number((rand() * 2 - 1).toFixed(3)), Number((rand() * 2 - 1).toFixed(3))];
  const palette = Array.from({ length: opt.distinct }, any);
  const value = () => { const v = opt.distinct > 0 ? palette[Math.floor(rand() * opt.distinct)] : any(); return complexText(v[0], v[1]); };
  const out = blank(m.rows, m.cols);
  if (size <= 4_000_000) {                                  // every cell takes its chance
    for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) if (rand() < opt.density) put(out, r, c, value());
  } else {                                                  // too many cells to visit: draw that many places
    for (let have = 0; have < expected;) {
      const r = Math.floor(rand() * m.rows), c = Math.floor(rand() * m.cols);
      if (!(`${r},${c}` in out.e)) { put(out, r, c, value()); have++; }
    }
  }
  return out;
}

// ── expression parser for the plan inspector (no eval: builds MatrixIR nodes) ─
/** Grammar: sum := prod ('+' prod)* ; prod := kron ('*' kron)* ; kron := post ('@' post)* ; post := atom "'"* ; atom := NAME | '(' sum ')'. */
function parseExpression(text, lookup) {
  const toks = text.match(/[A-Za-z][A-Za-z0-9]*|[()+*@']|\S/g) || [];
  let p = 0;
  const used = {};
  const peek = () => toks[p], take = () => toks[p++];
  function atom() {
    const t = take();
    if (t === undefined) throw new Error('The expression ends too early.');
    if (t === '(') { const e = sum(); if (take() !== ')') throw new Error('Missing closing bracket.'); return e; }
    if (!/^[A-Za-z]/.test(t)) throw new Error(`Unexpected "${t}". Use names, * (product), @ (tensor), + (sum), ' (adjoint) and brackets.`);
    const id = /^I(\d+)$/.exec(t);
    if (id) { const n = Number(id[1]); if (n < 1 || n > 4096) throw new Error('Identity size must be 1 to 4096.'); return M.IR.identity(n); }
    const m = lookup(t);
    if (!m) throw new Error(`Unknown matrix "${t}". Available: A, B, H, X, Y, Z, S, T, CX, CZ, SWAP, and I<n> for an identity.`);
    used[t] = m;
    return M.IR.matrixRef(t, m);
  }
  function post() { let e = atom(); while (peek() === "'") { take(); e = M.IR.adjoint(e); } return e; }
  function chain(next, op, make) { return () => { const parts = [next()]; while (peek() === op) { take(); parts.push(next()); } return parts.length === 1 ? parts[0] : make(parts); }; }
  const kron = chain(post, '@', (ps) => ps.reduce((a, b) => M.IR.tensor(a, b)));
  const prod = chain(kron, '*', (ps) => M.IR.product(...ps));
  const sum = chain(prod, '+', (ps) => M.IR.sum(...ps));
  const expr = sum();
  if (p < toks.length) throw new Error(`Unexpected "${toks[p]}" after the end of the expression.`);
  return { expr, bindings: used };
}

// ── built-in circuits ────────────────────────────────────────────────────────
function ghz(n) { const ops = [{ gate: 'h', qubits: [0] }]; for (let q = 0; q < n - 1; q++) ops.push({ gate: 'cx', qubits: [q, q + 1] }); for (let q = 0; q < n; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] }); return { qubits: n, clbits: n, ops }; }
function hLayer(n) { const ops = []; for (let q = 0; q < n; q++) ops.push({ gate: 'h', qubits: [q] }); for (let q = 0; q < n; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] }); return { qubits: n, clbits: n, ops }; }
function rotLayer(n) { const ops = []; for (let q = 0; q < n; q++) ops.push({ gate: 'ry', qubits: [q], params: [0.3 + 0.2 * q] }); for (let q = 0; q < n - 1; q++) ops.push({ gate: 'cz', qubits: [q, q + 1] }); for (let q = 0; q < n; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] }); return { qubits: n, clbits: n, ops }; }
function wState3() { return { qubits: 100, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'h', qubits: [50] }, { gate: 'cx', qubits: [0, 99] }, { gate: 'cx', qubits: [50, 75] }, { gate: 'cz', qubits: [99, 75] }, { gate: 't', qubits: [75] }, { gate: 'swap', qubits: [1, 99] }] }; }
const EXAMPLES = [
  ['ghz60', 'GHZ state on 60 qubits (2 basis states)', () => ghz(60)],
  ['ghz300', 'GHZ state on 300 qubits (2 basis states)', () => ghz(300)],
  ['bell', 'Bell pair (2 qubits)', () => ghz(2)],
  ['sparse100', 'Two Hadamards and Clifford gates on 100 qubits (4 basis states)', wState3],
  ['rot10', 'Rotation layer on 10 qubits (dense: 1,024 basis states)', () => rotLayer(10)],
  ['h40', 'Hadamard layer on 40 qubits (2^40 basis states: expected to hit the cap)', () => hLayer(40)],
];

export default {
  async mount(el, ctx, params) {
    css('matrix', CSS);
    let disposed = false, busy = false;
    const saved = ctx.store.get('matrix.state', {}) || {};
    const S = {
      tab: params.from || params.path ? 'circuit' : (params.tab || saved.tab || 'multiply'),
      A: restore(saved.A) || preset('gate:h', null, {}),
      B: restore(saved.B) || preset('gate:z', null, {}),
      gen: { seed: 1, density: 0.4, distinct: 2, ...(saved.gen || {}) },
      expr: saved.expr || "A * B * A'",
      circ: { example: 'ghz60', shots: 1024, seed: 1, maxPositions: M.DEFAULT_CAPS.maxPositions, maxMs: M.DEFAULT_CAPS.maxMs, measureWarm: true, ...(saved.circ || {}) },
      bench: { size: 128, density: 0.05, distinctValues: 4, repeats: 5, seed: 1, ...(saved.bench || {}) },
      codec: { source: 'A', chunkEntries: 2048, ...(saved.codec || {}) },
    };
    const persist = debounce(() => ctx.store.set('matrix.state', { tab: S.tab, A: S.A, B: S.B, gen: S.gen, expr: S.expr, circ: S.circ, bench: S.bench, codec: S.codec }), 300);
    const engine = new M.MatrixEngine();           // UI-thread engine for the small interactive tabs
    const body = h('div', { class: 'mx-wrap' });
    const tabBar = tabs([['multiply', 'Multiply & explain'], ['plan', 'Plan inspector'], ['circuit', 'Circuit on the sparse engine'], ['bench', 'Benchmark'], ['codec', 'Codec']], S.tab, (id) => { S.tab = id; persist(); render(); });

    el.append(
      h('div', { class: 'page-head' }, h('h1', 'Matrix Engine'), maturity('research'),
        h('span', { class: 'small muted', style: 'margin-left:8px' }, 'Compile the structure of a matrix computation once, then bind coefficients at run time.'),
        h('div', { class: 'toolbar', style: 'margin-left:auto' }, btn('Reset engine caches', { icon: 'refresh', sm: true, title: 'Drop every cached plan, block and scalar of the interactive engine on this page', onClick: () => { engine.reset(); toast('Engine caches cleared'); render(); } }))),
      h('div', { class: 'page-scroll' }, tabBar, h('div', { style: 'height:12px' }), body));

    // ── shared: matrix editor ──
    const clampFrom = (from, rows, cols) => { from[0] = Math.max(0, Math.min(from[0], Number(rows) - WIN)); from[1] = Math.max(0, Math.min(from[1], Number(cols) - WIN)); };
    /** "Show from row … column …", for a matrix larger than the window. */
    function mover(label, from, rows, cols, redraw) {
      const box = (i, what) => h('input', { class: 'input mx-dim', type: 'number', min: 0, step: 1, value: from[i], 'aria-label': `${label}: first ${what} shown`, onchange: (e) => { from[i] = clampInt(e.target.value, 0, MAX_DIM, 0); clampFrom(from, rows, cols); redraw(); } });
      return h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:6px' }, h('span', { class: 'small muted' }, 'Show from row'), box(0, 'row'), h('span', { class: 'small muted' }, 'column'), box(1, 'column'));
    }
    /** An 8×8 window on a rows×cols matrix; row and column numbers appear once it does not all fit. */
    function windowGrid(rows, cols, from, width, cell, attrs = {}) {
      const nr = Math.min(WIN, Number(rows)), nc = Math.min(WIN, Number(cols)), large = rows > WIN || cols > WIN;
      clampFrom(from, rows, cols);
      const grid = h('div', { class: 'mx-grid', style: `grid-template-columns:${large ? 'auto ' : ''}repeat(${nc},minmax(${width}px,1fr))`, ...attrs });
      if (large) { grid.appendChild(h('span')); for (let c = 0; c < nc; c++) grid.appendChild(h('span', { class: 'mx-idx' }, String(from[1] + c))); }
      for (let r = from[0]; r < from[0] + nr; r++) {
        if (large) grid.appendChild(h('span', { class: 'mx-idx' }, String(r)));
        for (let c = from[1]; c < from[1] + nc; c++) grid.appendChild(cell(r, c));
      }
      return grid;
    }
    function matrixEditor(name, onChange) {
      const box = h('div', { class: 'card pad', style: 'margin-bottom:12px' });
      const from = [0, 0];
      const draw = () => {
        const m = S[name];
        const setM = (next) => { S[name] = next; persist(); draw(); onChange(); };
        const count = h('div', { class: 'small muted', style: 'margin-top:6px' });
        const recount = () => { const n = Object.keys(m.e).length; count.textContent = `${fmtInt(n)} non-zero ${n === 1 ? 'entry' : 'entries'} in ${fmtInt(m.rows)} × ${fmtInt(m.cols)}`; };
        const size = (label, value, apply) => [h('span', { class: 'small muted' }, label), h('input', { class: 'input mx-dim', type: 'number', min: 1, max: MAX_DIM, step: 1, value, 'aria-label': `Matrix ${name} ${label}`, onchange: (e) => {
          const n = Number(e.target.value);
          if (!Number.isInteger(n) || n < 1 || n > MAX_DIM) { toast(`${label} must be a whole number from 1 to ${fmtInt(MAX_DIM)}`, 'err'); e.target.value = value; return; }
          apply(n);
        } })];
        const setSize = (rows, cols) => {
          const next = resize(S[name], rows, cols), lost = Object.keys(S[name].e).length - Object.keys(next.e).length;
          if (lost) toast(`${fmtInt(lost)} ${lost === 1 ? 'entry' : 'entries'} outside the new size removed`);
          setM(next);
        };
        const presetSel = select([['', 'Fill with a preset…'], ['identity', 'Identity'], ['zero', 'All zeros'], ...GATE_PRESETS.map(([id, label]) => ['gate:' + id, 'Gate: ' + label]),
          ['permutation', 'Random permutation (uses seed)'], ['diagonal', 'Random diagonal phases (uses seed)'], ['random', 'Random sparse (uses seed, density, distinct values)']], '',
        (v) => { if (!v) return; try { setM(preset(v, S[name], S.gen)); } catch (e) { toast(e.message, 'err', 8000); draw(); } });
        const grid = windowGrid(m.rows, m.cols, from, 52, (r, c) => {
          const text = at(m, r, c);
          const inp = h('input', { class: ['mx-cell', text === '0' && 'zero'], value: text, 'aria-label': `${name}[${r},${c}]`, spellcheck: 'false',
            onchange: () => { const t = inp.value.trim() || '0'; let ok = true; try { parseComplex(t); } catch { ok = false; } inp.classList.toggle('bad', !ok); inp.classList.toggle('zero', t === '0'); put(m, r, c, t); recount(); persist(); onChange(); },
            onfocus: () => inp.select() });
          return inp;
        }, { role: 'grid', 'aria-label': `Matrix ${name}` });
        recount();
        mount(box,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' }, h('strong', `Matrix ${name}`), h('div', { class: 'grow' }), presetSel),
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' },
            size('rows', m.rows, (n) => setSize(n, S[name].cols)), size('columns', m.cols, (n) => setSize(S[name].rows, n))),
          m.rows > WIN || m.cols > WIN ? mover(`Matrix ${name}`, from, m.rows, m.cols, draw) : null,
          grid, count);
      };
      draw();
      return box;
    }
    function genControls(onChange) {
      const upd = () => { persist(); if (onChange) onChange(); };
      return h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'small muted', style: 'margin-bottom:6px' }, 'Settings for the random presets. Entries accept complex numbers such as 0.5-0.5i.'),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:flex-end' },
          field('Seed', numInput(S.gen.seed, { min: 0, step: 1, onchange: (e) => { S.gen.seed = clampInt(e.target.value, 0, 2 ** 31 - 1, 1); upd(); } })),
          field('Density', numInput(S.gen.density, { min: 0, max: 1, step: 'any', onchange: (e) => { const v = +e.target.value; S.gen.density = v > 0 ? Math.min(1, v) : 0.4; upd(); } }), 'Share of non-zero entries; large matrices need a small one'),
          field('Distinct values', numInput(S.gen.distinct, { min: 0, max: 64, step: 1, onchange: (e) => { S.gen.distinct = clampInt(e.target.value, 0, 64, 2); upd(); } }), '0 = every value different')));
    }
    function valueGrid(mat, onPick, picked, from = [0, 0]) {
      const [rows, cols] = mat.shape;
      return windowGrid(rows, cols, from, 64, (r, c) => {
        const v = mat.get(r, c), zero = v[0] === 0 && v[1] === 0;
        return h('button', { type: 'button', class: ['mx-out', zero && 'zero', picked && picked[0] === r && picked[1] === c && 'sel'], 'data-tip': onPick ? `Explain C(${r},${c})` : null, 'aria-label': `C[${r},${c}] = ${fmtC(v[0], v[1], 4)}`, onclick: onPick ? () => onPick(r, c) : null }, fmtC(v[0], v[1], 3));
      });
    }
    const heat = (mat) => {
      const [rows, cols] = mat.shape;
      if (rows > 64 || cols > 64) return h('div', { class: 'small muted', style: 'max-width:220px' }, 'The colour map is drawn up to 64 × 64.');
      return heatmap({ rows, cols, get: (r, c) => mat.get(r, c) }, { mode: 'complex', cell: 30, maxSize: 300 });
    };

    // ── tab 1: multiply & explain ──
    function renderMultiply() {
      const out = h('div');
      let picked = null;
      const from = [0, 0];
      const compute = () => {
        if (disposed) return;
        try {
          const a = toSparse(S.A), b = toSparse(S.B);
          const before = engine.stats();
          const p = engine.plan(a, b);
          const C = p.evaluate(a, b, { zeros: 'keep' });
          const after = engine.stats();
          if (picked && (picked[0] >= C.shape[0] || picked[1] >= C.shape[1])) picked = null;
          const explainBox = h('div');
          const drawExplain = () => {
            if (!picked) return void mount(explainBox, h('div', { class: 'small muted' }, 'Click a cell of C to see which products A(i,k)·B(k,j) produce it.'));
            const e = p.explain(picked[0], picked[1], a, b);
            mount(explainBox,
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:6px' }, h('strong', `C(${picked[0]}, ${picked[1]})`), tag(e.status === 'retained' ? `${e.terms.length} contributing term${e.terms.length === 1 ? '' : 's'}` : 'structural zero', e.status === 'retained' ? 'blue' : ''),
                e.value ? h('span', { class: 'mono' }, '= ' + fmtC(e.value[0], e.value[1], 6)) : null),
              e.status === 'retained'
                ? [h('div', { class: 'mx-mono', style: 'margin-bottom:6px' }, e.expression),
                  table([{ label: 'k', render: (t) => t.left[1], mono: true, num: true }, { label: `A(${picked[0]},k)`, render: (t) => fmtC(t.leftValue[0], t.leftValue[1], 4), mono: true }, { label: `B(k,${picked[1]})`, render: (t) => fmtC(t.rightValue[0], t.rightValue[1], 4), mono: true }, { label: 'Product', render: (t) => fmtC(t.product[0], t.product[1], 4), mono: true }], e.terms.slice(0, 200), { compact: true }),
                  e.terms.length > 200 ? h('div', { class: 'small muted' }, `Showing 200 of ${fmtInt(e.terms.length)} terms.`) : null,
                  h('div', { class: 'small muted', style: 'margin-top:4px' }, 'Terms are added in this order every time, so the result is reproducible bit for bit. This explains the multiplication plan; it does not recover a circuit from a matrix.')]
                : h('div', { class: 'small muted' }, 'No stored entry of row i in A meets a stored entry of column j in B, so this output is zero whatever the values are.'));
          };
          const grid = h('div');
          const large = C.shape[0] > WIN || C.shape[1] > WIN;
          const found = [];                        // the first non-zero entries: in a large sparse C the window is mostly zeros
          for (let k = 0; large && k < C.nnz && found.length < 40; k++) if (C.vals[2 * k] !== 0 || C.vals[2 * k + 1] !== 0) found.push([C.rows[k], C.cols[k], C.vals[2 * k], C.vals[2 * k + 1]]);
          const pick = (r, c) => { picked = [r, c]; drawGrid(); drawExplain(); };
          const drawGrid = () => {
            const shown = valueGrid(C, pick, picked, from);        // also pulls the window back inside C
            mount(grid, large ? mover('C', from, C.shape[0], C.shape[1], drawGrid) : null, shown,
              large ? h('div', { class: 'small muted', style: 'margin-top:6px' }, found.length ? 'Non-zero entries (press one to show and explain it)' : 'C has no non-zero entry.') : null,
              found.map(([r, c, re, im]) => btn(`C(${r},${c}) = ${fmtC(re, im, 3)}`, { sm: true, kind: 'ghost', onClick: () => { from[0] = r; from[1] = c; pick(r, c); } })));
          };
          const manyTerms = p.nTerms > 10_000;
          let formulas = null, formulaErr = null;
          if (!manyTerms) { try { formulas = Object.entries(p.formulas()); } catch (e) { formulaErr = e; } }
          const reused = after.plans.reused - before.plans.reused;
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' }, maturity('exact'), tag('matrix-engine (JavaScript)', 'blue'), tag(reused ? 'plan reused from cache' : 'plan compiled', reused ? 'green' : ''),
              h('span', { class: 'small muted' }, `C is ${shapeText(C.shape)} · ${fmtInt(p.nTerms)} multiply-add terms · ${fmtInt(p.nOut)} structural outputs`),
              h('span', { class: 'small muted mono', 'data-tip': 'Plan fingerprint: SHA-256 over the structure (shapes, positions, term order). Values are not part of it.' }, 'plan ' + shortHex(p.fingerprint()))),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Product C = A · B'),
              h('div', { class: 'row', style: 'gap:16px;align-items:flex-start;flex-wrap:wrap' }, h('div', { 'data-tip': 'Colour is the phase, intensity the magnitude' }, heat(C)), h('div', { class: 'grow', style: 'min-width:260px' }, grid))),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Explain an entry'), explainBox),
            h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Structural formulas', h('span', { class: 'small muted', style: 'font-weight:400;margin-left:8px' }, 'valid for any values on the same non-zero pattern')),
              manyTerms ? h('div', { class: 'small muted' }, `Not listed: this product has ${fmtInt(p.nTerms)} terms. Press an entry of C to see the terms of that one.`) : formulaErr ? showError(formulaErr) : formulas.length ? [formulas.slice(0, 64).map(([k, f]) => h('div', { class: 'mx-formula' }, `C[${k}] = ${f}`)), formulas.length > 64 ? h('div', { class: 'small muted' }, `Showing 64 of ${formulas.length} outputs.`) : null]
                : h('div', { class: 'small muted' }, 'No output can be non-zero for these patterns.')));
          drawGrid(); drawExplain();
        } catch (e) { mount(out, e instanceof M.ResourceLimitExceeded ? limitBox(e) : showError(e)); }
      };
      const recompute = debounce(compute, 120);
      mount(body, h('div', { class: 'mx-cols' }, h('div', matrixEditor('A', recompute), matrixEditor('B', recompute), genControls()), out));
      compute();
    }

    // ── tab 2: plan inspector ──
    function renderPlan() {
      const out = h('div');
      let round = 0;
      const lookup = (name) => {
        if (name === 'A' || name === 'B') return toSparse(S[name]);
        const id = name.toLowerCase();
        return GATE_NQ[id] ? M.SparseMatrix.fromGate({ gate: id, qubits: Array.from({ length: GATE_NQ[id] }, (_, i) => i), params: [] }) : null;
      };
      const statRow = (s) => ({ compiled: s.plans.compiled, reused: s.plans.reused, blockHits: s.blocks.hits, exprHits: s.expressions.hits, exprMisses: s.expressions.misses, work: s.work.units, scalars: s.scalars.entries });
      function nodeView(n) {
        const slots = n.coefficientSlots || {};
        return h('div', h('div', { class: 'mx-node' },
          tag(n.kind, n.kind === 'MatrixRef' ? '' : 'blue'), n.label ? h('strong', n.label) : null, n.ref ? tag('shared: computed once', 'green') : null,
          h('span', { class: 'small' }, shapeText(n.shape)),
          h('span', { class: 'small muted', 'data-tip': 'Stored entries: structural estimate from the plan, then the count of non-zero values after evaluation' }, `nnz ${fmtInt(n.nnzEstimate)} est. / ${n.nnzActual === null || n.nnzActual === undefined ? '—' : fmtInt(n.nnzActual)} actual`),
          n.terms ? h('span', { class: 'small muted' }, `${fmtInt(n.terms)} terms`) : null,
          n.reuse && n.reuse !== 'none' ? tag('reuse: ' + n.reuse, 'green') : h('span', { class: 'small muted' }, 'reuse: none'),
          n.cache && n.cache !== 'n/a' ? tag('cache ' + n.cache, n.cache === 'hit' ? 'green' : 'orange') : null,
          h('span', { class: 'small muted', 'data-tip': 'Multiply-add operations: estimated from the plan, then counted during evaluation' }, `work ${fmtInt(n.estimatedWork)} est. / ${n.actualWork === null || n.actualWork === undefined ? '—' : fmtInt(n.actualWork)} actual`),
          slots.total !== undefined ? h('span', { class: 'small muted', 'data-tip': 'Coefficient slots with a bound value / still unbound' }, `slots ${fmtInt(slots.bound)} bound, ${fmtInt(slots.unbound)} unbound`) : null),
        n.children && n.children.length && !n.ref ? h('div', { class: 'mx-kids' }, n.children.map(nodeView)) : null);
      }
      function run(rebind) {
        try {
          const { expr, bindings } = parseExpression(S.expr, lookup);
          let vals = bindings;
          if (rebind) {
            round++;
            const rand = rng(1000 + round);
            vals = {};
            for (const [name, m] of Object.entries(bindings)) vals[name] = m.withValues(Float64Array.from({ length: 2 * m.nnz }, () => Number((rand() * 2 - 1).toFixed(3))));
          } else round = 0;
          const before = statRow(engine.stats());
          const p = engine.plan(expr);
          const { value, report } = engine.evaluateDetailed(p, vals, { zeros: 'keep' });
          const tree = engine.explainPlan(p, report);
          const after = statRow(engine.stats());
          const rows = [['Product plans compiled', 'compiled'], ['Product plans reused', 'reused'], ['Expression cache hits', 'exprHits'], ['Expression cache misses', 'exprMisses'], ['Block library hits', 'blockHits'], ['Multiply-add work units', 'work'], ['Distinct scalars interned', 'scalars']]
            .map(([label, k]) => ({ label, before: before[k], after: after[k], delta: after[k] - before[k] }));
          const small = value.shape[0] <= 64 && value.shape[1] <= 64;
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' }, maturity('exact'), tag('matrix-engine (JavaScript)', 'blue'),
              tag(tree.reuse.source === 'none' ? 'expression compiled' : `reused: ${tree.reuse.source} (cache ${tree.reuse.cache})`, tree.reuse.source === 'none' ? '' : 'green'),
              rebind ? tag(`new random values, round ${round}`, 'purple') : null,
              h('span', { class: 'small muted' }, `result ${shapeText(tree.shape)} · evaluated in ${fmtMs(tree.measured.ms)}`)),
            h('div', { class: 'grid c2', style: 'align-items:start;margin-bottom:12px' },
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Plan'),
                kv([['Fingerprint', h('span', { class: 'mx-mono' }, tree.fingerprint), 'SHA-256 over the plan structure. The same expression on the same non-zero patterns gives the same fingerprint, whatever the values.'],
                  ['Exactness', tree.exactness], ['Template version', h('span', { class: 'mono' }, tree.templateVersion)],
                  ['Nodes / terms', `${fmtInt(tree.totals.nodes)} / ${fmtInt(tree.totals.terms)}`],
                  ['Work', `${fmtInt(tree.totals.estimatedWork)} estimated, ${fmtInt(tree.totals.actualWork)} actual`],
                  ['Coefficient slots', `${fmtInt(tree.totals.coefficientSlots.total)} total, ${fmtInt(tree.totals.coefficientSlots.bound)} bound, ${fmtInt(tree.totals.coefficientSlots.unbound)} unbound`],
                  ['Caps', h('span', { class: 'small' }, Object.entries(tree.caps).map(([k, v]) => `${k} ${fmtInt(v)}`).join(' · ')), 'Limits checked before anything is expanded. Exceeding one raises ResourceLimitExceeded.'],
                  ['Simplifications', Object.keys(tree.simplifications || {}).length ? Object.entries(tree.simplifications).map(([k, v]) => `${k}: ${v}`).join(', ') : 'none'],
                  ['Operands', Object.entries(tree.operands).map(([k, o]) => `${k} ${shapeText(o.shape)} (${o.nnz} stored${o.constant ? ', constant' : ''})`).join('; ')]]),
                (tree.notes || []).length ? h('ul', { class: 'small muted', style: 'margin:8px 0 0 18px' }, tree.notes.map(n => h('li', n))) : null),
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Engine counters for this evaluation'),
                table([{ label: 'Counter', key: 'label' }, { label: 'Before', render: (r) => fmtInt(r.before), num: true }, { label: 'After', render: (r) => fmtInt(r.after), num: true }, { label: 'Change', render: (r) => (r.delta ? '+' + fmtInt(r.delta) : '0'), num: true }], rows, { compact: true }),
                h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Reusing a plan skips the structural (symbolic) phase only. Every multiply-add is still executed, so the work units grow on each evaluation.'),
                h('div', { style: 'margin-top:8px' }, btn('Bind new values and re-evaluate', { icon: 'refresh', kind: 'primary', title: 'Keep every non-zero position, replace the values with new random ones, and evaluate again', onClick: () => run(true) })))),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Plan tree'), h('div', { class: 'mx-tree' }, nodeView(tree.root))),
            h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Result'),
              small ? h('div', { class: 'row', style: 'gap:16px;align-items:flex-start;flex-wrap:wrap' }, heat(value), value.shape[0] <= 8 && value.shape[1] <= 8 ? h('div', { class: 'grow', style: 'min-width:260px' }, valueGrid(value)) : null)
                : h('div', { class: 'small muted' }, `The result is ${shapeText(value.shape)} with ${fmtInt(value.nnz)} stored entries; too large to draw.`)));
        } catch (e) { mount(out, e instanceof M.ResourceLimitExceeded ? limitBox(e) : showError(e)); }
      }
      const input = h('input', { class: 'input', style: 'flex:1;min-width:260px;font-family:var(--mono)', value: S.expr, spellcheck: 'false', 'aria-label': 'Matrix expression', onkeydown: (e) => { if (e.key === 'Enter') { S.expr = input.value; persist(); run(false); } }, oninput: () => { S.expr = input.value; persist(); } });
      const samples = ["A * B * A'", '(A * B) + (A * B)', 'A @ B', "(H @ I2) * CX * (H @ I2)'", 'CX * (H @ I2)', "A * A' + I2"];
      mount(body,
        h('div', { class: 'card pad', style: 'margin-bottom:12px' },
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, input, btn('Compile and evaluate', { icon: 'play', kind: 'primary', onClick: () => { S.expr = input.value; run(false); } })),
          h('div', { class: 'small muted', style: 'margin:6px 0' }, "Operators: * matrix product, @ tensor product, + sum, ' adjoint (after a name or bracket). Names: A and B from the first tab, gates H X Y Z S T SX CX CZ SWAP ISWAP CCX, and I<n> for an n×n identity."),
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, h('span', { class: 'small muted' }, 'Try'), samples.map(s => btn(s, { sm: true, kind: 'ghost', onClick: () => { input.value = s; S.expr = s; persist(); run(false); } })))),
        out);
      run(false);
    }

    // ── tab 3: circuit on the sparse engine ──
    async function renderCircuit() {
      const out = h('div'), srcBox = h('div');
      let circuit = null, sourceLabel = '', pathUsed = null, loadErr = null;
      const setExample = (id) => { const ex = EXAMPLES.find(e => e[0] === id) || EXAMPLES[0]; S.circ.example = ex[0]; circuit = ex[2](); sourceLabel = ex[1]; pathUsed = null; persist(); drawSrc(); };
      const drawSrc = () => mount(srcBox, circuit ? h('div', { class: 'small muted' }, `${sourceLabel}: ${fmtInt(circuit.qubits)} qubits, ${fmtInt((circuit.ops || []).length)} operations`) : null, loadErr ? showError(loadErr) : null);
      if (params.from) { const hnd = ctx.store.get('handoff', null); if (hnd && hnd.circuit) { circuit = hnd.circuit; sourceLabel = `Circuit handed over from ${hnd.from || params.from}`; } }
      else if (params.path) {
        try { const f = await ctx.ws.read(params.path); circuit = JSON.parse(f.content ?? f.text ?? ''); sourceLabel = params.path; pathUsed = params.path; } catch (e) { loadErr = new Error(`Could not open ${params.path}: ${e.message}`); }
        if (disposed) return;
      }
      const external = !!circuit;
      if (!circuit) setExample(S.circ.example);
      async function run(fresh) {
        if (busy || !circuit) return;
        busy = true;
        const started = new Date().toISOString(), t0 = performance.now(), c = S.circ;
        const name = `Sparse engine: ${sourceLabel}`;
        mount(out, h('div', { class: 'row gap4' }, spinner(), 'Running in the background worker…', btn('Stop', { sm: true, icon: 'stop', onClick: () => ctx.cancelCompute() })));
        try {
          const r = await ctx.compute('matrix_engine', 'runCircuitPlain', [circuit, { fresh, shots: c.shots, seed: c.seed, measureWarm: c.measureWarm, caps: { maxPositions: c.maxPositions, maxMs: c.maxMs } }]);
          if (disposed) return;
          if (!r.ok) {
            mount(out, limitBox(r.error), h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Nothing was computed past this point and no other backend was tried.'));
            ctx.recordRun({ name, kind: 'matrix', source: 'matrix', path: pathUsed, backend: 'matrix-engine', status: 'failed', startedAt: started, durationMs: performance.now() - t0, shots: c.shots, seed: c.seed, qubits: circuit.qubits, error: r.error.message });
            return;
          }
          const res = r.result, e = res.engine, nOut = Object.keys(res.counts).length;
          const longBits = (s) => (s.length > 40 ? `${s.slice(0, 16)}…${s.slice(-16)} (${s.length} bits, ${s.split('1').length - 1} ones)` : s);
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' }, maturity('exact'), tag(res.backend + ' (JavaScript, sparse)', 'blue'), tag(e.workflowHit ? 'whole circuit structure reused' : e.plansCompiled ? 'plans compiled' : 'plans reused', e.plansCompiled ? '' : 'green'),
              h('span', { class: 'small muted' }, `seed ${c.seed} · ${fmtInt(res.shots)} shots · ${fmtMs(res.elapsedMs)} total`)),
            h('div', { class: 'grid c4', style: 'margin-bottom:12px' },
              statCard('Basis states in the final state', fmtInt(res.support), `of 2^${res.qubits}`), statCard('Peak support during the run', fmtInt(e.peakSupport), `cap ${fmtInt(c.maxPositions)}`),
              statCard('Cold evolution time', e.coldMs === null || e.coldMs === undefined ? 'not measured' : fmtMs(e.coldMs), e.coldMs === null ? 'no plan was compiled in this run' : 'includes compiling gate plans'),
              statCard('Warm evolution time', e.warmMs === undefined ? 'not measured' : fmtMs(e.warmMs), e.warmMs === undefined ? 'turn on "Measure a warm pass"' : 'all plans reused; arithmetic still runs')),
            h('div', { class: 'grid c2', style: 'align-items:start;margin-bottom:12px' },
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Reuse and work in this run'),
                kv([['Gates applied', fmtInt(e.gates)], ['Gate plans compiled', fmtInt(e.plansCompiled)], ['Gate plans reused', fmtInt(e.plansReused)],
                  ['Block library hits', fmtInt(e.blockHits), 'A block is the non-zero pattern of a small gate matrix, independent of where the gate sits'],
                  ['Whole-circuit structure hits', fmtInt(e.expressionHits)], ['New distinct scalars', `${fmtInt(e.scalarInterned)} (palette holds ${fmtInt(e.paletteSize)})`],
                  ['Kernel paths', `diagonal ${fmtInt(e.paths.diagonal)} · permutation-like ${fmtInt(e.paths.monomial)} · general ${fmtInt(e.paths.general)}`, 'Diagonal and permutation-like gates give exactly one output per basis state; general gates can branch'],
                  ['Multiply-add work units', fmtInt(e.workUnits)], ['Exact zeros dropped', fmtInt(e.droppedZeros)],
                  ['State memory (logical)', fmtBytes(res.memoryBytes)], ['Structural cache size (modelled)', fmtBytes(e.cacheBytes)], ['State norm', fmtNum(res.norm, 9)]])),
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Largest amplitudes'),
                table([{ label: 'Basis state', render: (a) => longBits(a.bitstring), mono: true }, { label: 'Amplitude', render: (a) => fmtC(a.amplitude[0], a.amplitude[1], 5), mono: true }, { label: 'Probability', render: (a) => fmtNum(a.probability, 6), num: true }], res.amplitudes.slice(0, 16), { compact: true }),
                res.support > 16 ? h('div', { class: 'small muted' }, `Showing 16 of ${fmtInt(res.support)} basis states.`) : null)),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Measurement counts'),
              !res.measured ? h('div', { class: 'small muted' }, 'The circuit has no measurements, so no counts were sampled.')
                : res.clbits <= 12 ? countsChart(res.counts, { height: 220 })
                  : table([{ label: 'Outcome', render: (x) => longBits(x[0]), mono: true }, { label: 'Shots', render: (x) => fmtInt(x[1]), num: true }], Object.entries(res.counts).sort((x, y) => y[1] - x[1]).slice(0, 32), { compact: true }),
              res.measured && res.clbits > 12 && nOut > 32 ? h('div', { class: 'small muted' }, `Showing the 32 most frequent of ${fmtInt(nOut)} outcomes.`) : null),
            alertBox('', h('ul', { style: 'margin:0 0 0 16px' }, res.notes.map(n => h('li', n)))));
          ctx.recordRun({ name, kind: 'matrix', source: 'matrix', path: pathUsed, backend: res.backend, exact: true, status: 'succeeded', startedAt: started, durationMs: res.elapsedMs, shots: res.shots, seed: c.seed, qubits: res.qubits,
            circuit: (circuit.ops || []).length <= 400 ? circuit : undefined,
            result: { support: res.support, peakSupport: e.peakSupport, counts: nOut <= 64 ? res.counts : undefined, engine: e },
            passport: ctx.passport({ backend: 'matrix-engine sparse kernel (JavaScript, exact)', engine: 'js', exact: true, seed: c.seed, shots: res.shots, runtimeMs: res.elapsedMs,
              verdict: `Exact sparse run: ${res.support} of 2^${res.qubits} basis states reachable. This shows structured-state handling, not general ${res.qubits}-qubit simulation.`, notes: res.notes }) });
        } catch (err) {
          if (disposed) return;
          mount(out, showError(err));
          if (err.name !== 'Cancelled') ctx.recordRun({ name, kind: 'matrix', source: 'matrix', path: pathUsed, backend: 'matrix-engine', status: 'failed', startedAt: started, durationMs: performance.now() - t0, error: err.message, qubits: circuit.qubits });
        } finally { busy = false; }
      }
      const c = S.circ;
      const exSel = select(EXAMPLES.map(e => [e[0], e[1]]), external ? '' : c.example, (v) => setExample(v));
      mount(body,
        h('div', { class: 'card pad', style: 'margin-bottom:12px' },
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:flex-end' },
            field(external ? 'Or switch to a built-in circuit' : 'Circuit', exSel),
            field('Shots', numInput(c.shots, { min: 0, max: 1000000, step: 1, onchange: (e) => { c.shots = clampInt(e.target.value, 0, 1e6, 1024); persist(); } })),
            field('Seed', numInput(c.seed, { min: 0, step: 1, onchange: (e) => { c.seed = clampInt(e.target.value, 0, 2 ** 31 - 1, 1); persist(); } })),
            field('Cap: basis states', numInput(c.maxPositions, { min: 1, step: 1, onchange: (e) => { c.maxPositions = clampInt(e.target.value, 1, 5e6, M.DEFAULT_CAPS.maxPositions); persist(); } }), 'maxPositions'),
            field('Cap: time (ms)', numInput(c.maxMs, { min: 10, step: 10, onchange: (e) => { c.maxMs = clampInt(e.target.value, 10, 600000, M.DEFAULT_CAPS.maxMs); persist(); } }), 'maxMs'),
            field('Measure a warm pass', toggle(c.measureWarm, (v) => { c.measureWarm = v; persist(); }), 'Runs the evolution twice'),
            btn('Run', { icon: 'play', kind: 'primary', title: 'Run on the sparse engine, keeping cached plans from earlier runs', onClick: () => run(false) }),
            btn('Run with empty caches', { icon: 'refresh', title: 'Clear the worker engine first, so this is a cold run', onClick: () => run(true) }),
            btn('Open in Composer', { icon: 'circuit', kind: 'ghost', title: 'The composer simulates with a dense state vector, so this is offered up to 20 qubits', onClick: () => { if (!circuit || circuit.qubits > 20) return void toast('The composer handles up to 20 qubits here; this circuit is wider.', 'err'); ctx.store.set('handoff', { circuit, params: {}, from: 'matrix', at: Date.now() }); ctx.nav('composer', { from: 'matrix' }); } })),
          h('div', { style: 'margin-top:8px' }, srcBox),
          h('div', { class: 'small muted', style: 'margin-top:6px' }, 'The state is stored as a list of reachable basis states with arbitrary-width indices. Circuits whose support stays small run at hundreds of qubits; circuits that spread over many basis states are refused at the cap with an estimate. Static circuits only: no mid-circuit measurement, reset or feed-forward.')),
        out);
      drawSrc();
      mount(out, empty('matrix', 'No run yet', 'Choose a circuit and press Run.'));
    }

    // ── tab 4: benchmark ──
    function renderBench() {
      const out = h('div');
      const b = S.bench;
      async function run() {
        if (busy) return;
        busy = true;
        const cfg = { size: b.size, density: b.density, distinctValues: b.distinctValues, repeats: b.repeats, seed: b.seed };
        const started = new Date().toISOString(), t0 = performance.now();
        const name = `Matrix benchmark ${cfg.size}×${cfg.size}, density ${cfg.density}`;
        mount(out, h('div', { class: 'row gap4' }, spinner(), 'Measuring in the background worker…', btn('Stop', { sm: true, icon: 'stop', onClick: () => ctx.cancelCompute() })));
        try {
          const r = await ctx.compute('matrix_engine', 'benchmark', [cfg]);
          if (disposed) return;
          const labels = { engineCold: ['Engine, cold', 'New engine: hash the patterns, compile the plan, then do the arithmetic'], engineWarm: ['Engine, warm', 'Plan found in the cache; new values on the same pattern objects'], engineWarmFreshObjects: ['Engine, warm, new matrix objects', 'Plan found in the cache, but the patterns are hashed again'], csr: ['Plain CSR × CSR', 'Standard sparse multiply without any plan (conversion to CSR is not timed)'], dense: ['Plain dense', 'Standard dense multiply'] };
          const rows = Object.entries(labels).map(([k, [label, tip]]) => ({ k, label, tip, s: r.timingsMs[k] }));
          const st = r.storageBytes;
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' }, maturity('research'), tag('measured in this browser', 'blue'),
              h('span', { class: 'small muted' }, `seed ${r.config.seed} · ${r.config.repeats} repeat${r.config.repeats === 1 ? '' : 's'} · A has ${fmtInt(r.nnzA)} entries, B ${fmtInt(r.nnzB)}, C ${fmtInt(r.nnzC)} · ${fmtInt(r.terms)} multiply-add terms`)),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Time for C = A · B'),
              table([{ label: 'Method', render: (x) => h('span', { 'data-tip': x.tip }, x.label, x.k === r.fastest ? [' ', tag('fastest in this run', 'green')] : null) },
                { label: 'Median', render: (x) => (x.s ? fmtMs(x.s.median) : 'not run'), num: true }, { label: 'Min', render: (x) => (x.s ? fmtMs(x.s.min) : '—'), num: true }, { label: 'Max', render: (x) => (x.s ? fmtMs(x.s.max) : '—'), num: true }, { label: 'Samples', render: (x) => (x.s ? x.s.samples : '—'), num: true }], rows, { compact: true }),
              r.denseSkipped ? h('div', { class: 'small muted', style: 'margin-top:4px' }, r.denseSkipped) : null,
              h('div', { class: 'small muted', style: 'margin-top:6px' }, `Cold engine run, median parts: pattern hashing ${fmtMs(r.breakdownMs.patternHash)}, plan compile ${fmtMs(r.breakdownMs.planCompile)}, arithmetic ${fmtMs(r.breakdownMs.numeric)}.`),
              h('div', { class: 'small muted' }, `Measured ratios of medians in this run: cold ÷ warm = ${fmtNum(r.ratios.coldOverWarm, 2)}; warm engine ÷ plain CSR = ${fmtNum(r.ratios.warmOverCsr, 2)}${r.ratios.warmOverDense === null ? '' : `; warm engine ÷ plain dense = ${fmtNum(r.ratios.warmOverDense, 2)}`}. A ratio above 1 means the first method was slower.`)),
            h('div', { class: 'grid c2', style: 'align-items:start;margin-bottom:12px' },
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Storage of A'),
                kv([['Raw coordinate list (COO)', fmtBytes(st.rawCoo)], ['Raw CSR', fmtBytes(st.rawCsr)], ['Palette-coded (SQCSR1)', fmtBytes(st.paletteCoded), 'Manifest plus packed row chunks, digests included'], ['Distinct values in the dictionary', fmtInt(st.dictionaryEntries)], ['Palette-coded ÷ raw COO', fmtNum(st.paletteOverRaw, 3), 'Below 1 means the coded form is smaller; above 1 means it is larger']]),
                h('div', { class: 'small muted', style: 'margin-top:6px' }, st.paletteOverRaw > 1 ? 'In this run the palette-coded form is larger than the raw coordinate list.' : 'In this run the palette-coded form is smaller than the raw coordinate list.', ' A storage ratio says nothing about speed.')),
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Agreement between methods'),
                kv([['Largest difference, engine vs CSR', fmtNum(r.maxAbsError.engineVsCsr, 3)], ['Largest difference, engine vs dense', r.maxAbsError.engineVsDense === null ? 'not run' : fmtNum(r.maxAbsError.engineVsDense, 3)]]),
                h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Differences come from the order of floating-point additions only.'))),
            alertBox('', h('div', 'These are wall-clock measurements on this machine, in this browser, for this one random workload. They change between runs and are not a general performance claim.'), h('ul', { style: 'margin:4px 0 0 16px' }, r.notes.map(n => h('li', n)))));
          const fastestLabel = labels[r.fastest][0];
          ctx.recordRun({ name, kind: 'matrix', source: 'matrix', backend: 'matrix-engine benchmark', exact: true, status: 'succeeded', startedAt: started, durationMs: performance.now() - t0, seed: cfg.seed,
            result: { config: r.config, timingsMs: r.timingsMs, fastest: r.fastest, ratios: r.ratios, storageBytes: st, maxAbsError: r.maxAbsError, nnz: [r.nnzA, r.nnzB, r.nnzC], terms: r.terms },
            passport: ctx.passport({ backend: 'matrix-engine benchmark (JavaScript, in a Web Worker)', engine: 'js', exact: true, seed: cfg.seed, runtimeMs: performance.now() - t0, baseline: 'plain CSR and plain dense multiply, measured in the same run',
              verdict: `Fastest median in this run: ${fastestLabel}. Single-machine wall-clock measurement of one random workload.`, notes: r.notes }) });
        } catch (e) {
          if (disposed) return;
          mount(out, showError(e));
          if (e.name !== 'Cancelled') ctx.recordRun({ name, kind: 'matrix', source: 'matrix', backend: 'matrix-engine benchmark', status: 'failed', startedAt: started, durationMs: performance.now() - t0, seed: cfg.seed, error: e.message });
        } finally { busy = false; }
      }
      mount(body,
        h('div', { class: 'card pad', style: 'margin-bottom:12px' },
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:flex-end' },
            field('Size (n × n)', numInput(b.size, { min: 2, max: 2048, step: 1, onchange: (e) => { b.size = clampInt(e.target.value, 2, 2048, 128); persist(); } }), '2 to 2048; dense is skipped above 512'),
            field('Density', numInput(b.density, { min: 0.0005, max: 1, step: 0.01, onchange: (e) => { const v = +e.target.value; b.density = v > 0 && v <= 1 ? v : 0.05; persist(); } }), 'Share of non-zero entries'),
            field('Distinct values', numInput(b.distinctValues, { min: 0, max: 100000, step: 1, onchange: (e) => { b.distinctValues = clampInt(e.target.value, 0, 100000, 4); persist(); } }), '0 = every value different'),
            field('Repeats', numInput(b.repeats, { min: 1, max: 50, step: 1, onchange: (e) => { b.repeats = clampInt(e.target.value, 1, 50, 5); persist(); } })),
            field('Seed', numInput(b.seed, { min: 0, step: 1, onchange: (e) => { b.seed = clampInt(e.target.value, 0, 2 ** 31 - 1, 1); persist(); } })),
            btn('Run benchmark', { icon: 'play', kind: 'primary', onClick: run })),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Multiplies two random sparse matrices four ways and reports what was measured, whichever method wins. Large, dense settings can take a while and use a lot of memory.')),
        out);
      mount(out, empty('gauge', 'No measurement yet', 'Set the workload and press Run benchmark.'));
    }

    // ── tab 5: codec ──
    function renderCodec() {
      const out = h('div');
      const cd = S.codec;
      function run() {
        try {
          let m;
          if (cd.source === 'AB') { const a = toSparse(S.A), b = toSparse(S.B); m = engine.plan(a, b).evaluate(a, b); } else m = toSparse(S[cd.source]);
          m = m.dropZeros();
          if (!m.nnz) return void mount(out, alertBox('warn', 'This matrix has no non-zero entries, so there is nothing to encode.'));
          const enc = M.encodeSQCSR1(m, { chunkEntries: cd.chunkEntries });
          const back = M.decodeSQCSR1(enc.bytes);
          const same = back.patternKey === m.patternKey && back.valueDigest === m.valueDigest;
          const sizes = m.storageBytes(), chunks = [...enc.chunks.entries()].map(([digest, bytes]) => ({ digest, bytes }));
          const first = chunks[0], row = M.decodeSQR1(first.bytes);
          const hex = (u8) => Array.from(u8, x => x.toString(16).padStart(2, '0')).join('');
          let manifestText = '';
          for (const byte of enc.manifest) manifestText += String.fromCharCode(byte);
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' }, maturity('exact'), tag('SQCSR1 manifest + SQR1 row chunks', 'blue'),
              tag(same ? 'decode round trip: identical' : 'decode round trip: MISMATCH', same ? 'green' : 'red'),
              h('span', { class: 'small muted' }, `${shapeText(m.shape)} · ${fmtInt(m.nnz)} non-zero entries · ${fmtInt(sizes.distinctValues)} distinct values`),
              h('div', { class: 'grow' }), btn('Download bundle', { icon: 'download', title: 'One file holding the root digest, the manifest and every chunk (a container specific to this JavaScript build)', onClick: () => download('matrix.sqcb', new Blob([enc.bytes], { type: 'application/octet-stream' })) })),
            h('div', { class: 'grid c2', style: 'align-items:start;margin-bottom:12px' },
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Sizes'),
                table([{ label: 'Representation', key: 'label' }, { label: 'Bytes', render: (x) => fmtInt(x.bytes), num: true }, { label: 'Relative to raw COO', render: (x) => fmtNum(x.bytes / sizes.coo, 3), num: true }],
                  [{ label: 'Dense (16 bytes per entry)', bytes: sizes.dense }, { label: 'Raw coordinate list (COO)', bytes: sizes.coo }, { label: 'Raw CSR', bytes: sizes.csr },
                    { label: 'SQCSR1: manifest', bytes: enc.stats.manifestBytes }, { label: 'SQCSR1: row chunks', bytes: enc.stats.chunkBytes }, { label: 'SQCSR1: total', bytes: enc.stats.totalBytes }, { label: 'Downloadable bundle', bytes: enc.bytes.length }], { compact: true }),
                h('div', { class: 'small muted', style: 'margin-top:6px' }, enc.stats.totalBytes > sizes.coo ? 'For this matrix the coded form is larger than the raw coordinate list: each row carries a header and a 64-character digest. The format pays off on long rows with repeated values.' : 'For this matrix the coded form is smaller than the raw coordinate list.')),
              h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Integrity'),
                kv([['Root digest', h('span', { class: 'mx-mono' }, enc.root), 'SHA-256 of the manifest. Changing any value, position or chunk changes it.'],
                  ['Rows stored', fmtInt(enc.stats.rows)], ['Chunk references', fmtInt(enc.stats.chunkRefs)], ['Distinct chunks', `${fmtInt(enc.stats.uniqueChunks)}${enc.stats.uniqueChunks < enc.stats.chunkRefs ? ' (identical rows are stored once)' : ''}`],
                  ['Round trip', same ? 'Decoded matrix has the same positions and bit-identical values' : 'Decoded matrix differs from the input']]),
                h('div', { style: 'margin-top:8px' }, btn('Copy root digest', { sm: true, icon: 'copy', onClick: () => copyText(enc.root) })))),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Chunks'),
              table([{ label: 'SHA-256 digest', render: (x) => x.digest, mono: true }, { label: 'Bytes', render: (x) => fmtInt(x.bytes.length), num: true }], chunks.slice(0, 32), { compact: true }),
              chunks.length > 32 ? h('div', { class: 'small muted' }, `Showing 32 of ${chunks.length} chunks.`) : null),
            h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'First row chunk (SQR1)'),
              kv([['Entries', fmtInt(row.columns.length)], ['Column index width', `${row.coordinateBits} bits`], ['Gap width', `${row.deltaBits} bits`, 'Columns are stored as gaps to the previous column'], ['Value code width', `${row.codeBits} bits`, 'Each entry stores a short code into the dictionary of distinct values'], ['Dictionary entries', fmtInt(row.uniqueValues)]]),
              h('div', { class: 'mx-mono', style: 'margin-top:6px' }, hex(first.bytes.subarray(0, 160)), first.bytes.length > 160 ? '…' : '')),
            h('div', { class: 'card pad' }, h('div', { class: 'card-head', style: 'padding:0 0 8px' }, 'Manifest'), h('div', { class: 'mx-mono' }, manifestText.length > 1500 ? manifestText.slice(0, 1500) + '…' : manifestText)));
        } catch (e) { mount(out, e instanceof M.ResourceLimitExceeded ? limitBox(e) : showError(e)); }
      }
      const rerun = debounce(run, 120);
      mount(body, h('div', { class: 'mx-cols' },
        h('div',
          h('div', { class: 'card pad', style: 'margin-bottom:12px' }, h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:flex-end' },
            field('Matrix to encode', select([['A', 'Matrix A'], ['B', 'Matrix B'], ['AB', 'Product A · B']], cd.source, (v) => { cd.source = v; persist(); run(); })),
            field('Entries per chunk', numInput(cd.chunkEntries, { min: 1, max: 2048, step: 1, onchange: (e) => { cd.chunkEntries = clampInt(e.target.value, 1, 2048, 2048); persist(); run(); } }), '1 to 2048'))),
          matrixEditor('A', rerun), matrixEditor('B', rerun), genControls()),
        out));
      run();
    }

    function render() {
      if (disposed) return;
      if (busy) { ctx.cancelCompute(); busy = false; }
      mount(body);
      if (S.tab === 'plan') renderPlan();
      else if (S.tab === 'circuit') renderCircuit();
      else if (S.tab === 'bench') renderBench();
      else if (S.tab === 'codec') renderCodec();
      else renderMultiply();
    }
    ctx.setTitle('Matrix Engine');
    render();
    return () => { disposed = true; if (busy) ctx.cancelCompute(); };
  },
};
