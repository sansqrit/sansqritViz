/**
 * Simulators & Noise (#/simulators): backend planner, auto / forced runs, noise models
 * and a side-by-side comparison of every backend that can run the circuit.
 *
 * All heavy work goes through ctx.compute (worker). The page never substitutes one
 * backend for another: what ran is what is shown, and typed errors are shown verbatim.
 */
import { h, icon, btn, tag, field, select, tabs, table, mount, spinner, empty, alertBox, maturity, toast, css, fmtMs, fmtBytes, fmtNum, fmtInt } from '../ui.js';
import * as charts from '../charts.js';
import { circuitPreview, CANVAS_CSS } from '../circuit_canvas.js';
import { PRESETS, normalizeNoiseModel, describeNoiseModel } from '/core/noise.js';
import { BACKENDS } from '/core/planner.js';
import { CALIBRATION_SNAPSHOTS, calibrationToNoiseModel } from '/core/calibration_dd.js';

css('canvas', CANVAS_CSS);
css('simulators', `
.sim-ok td:first-child{box-shadow:inset 3px 0 0 var(--success)}
.sim-no td:first-child{box-shadow:inset 3px 0 0 var(--danger)}
.sim-no{color:var(--text2)}
.sim-chosen{font-weight:600}
.sim-form{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end}
.sim-form .input{width:120px}
.sim-pre{font-family:var(--mono);font-size:12px;white-space:pre;overflow:auto;max-height:220px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:8px}
.sim-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}
.sim-list{margin:6px 0 0;padding-left:18px}
`);

// ── built-in example circuits (plain circuit JSON) ───────────────────────────
function ghz(n, extra = []) {
  const ops = [{ gate: 'h', qubits: [0] }];
  for (let q = 0; q + 1 < n; q++) ops.push({ gate: 'cx', qubits: [q, q + 1] });
  ops.push(...extra);
  for (let q = 0; q < n; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
  return { name: `ghz_${n}`, qubits: n, clbits: n, phase: 0, ops, gates: {}, meta: {} };
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function randomLayers(n, layers, allToAll) {
  const r = lcg(7), ops = [];
  for (let l = 0; l < layers; l++) {
    for (let q = 0; q < n; q++) ops.push({ gate: 'u', qubits: [q], params: [r() * 3, r() * 6, r() * 6] });
    if (allToAll) for (let k = 0; k < n / 2; k++) { const a = Math.floor(r() * n); let b = Math.floor(r() * n); if (a === b) b = (a + 1) % n; ops.push({ gate: 'cx', qubits: [a, b] }); }
    else for (let q = l % 2; q + 1 < n; q += 2) ops.push({ gate: 'cx', qubits: [q, q + 1] });
  }
  for (let q = 0; q < n; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
  return { name: allToAll ? `random_all_to_all_${n}` : `random_line_${n}`, qubits: n, clbits: n, phase: 0, ops, gates: {}, meta: {} };
}
function teleport() {
  const ops = [
    { gate: 'ry', qubits: [0], params: [1.1] }, { gate: 'h', qubits: [1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] },
    { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] },
    { gate: 'x', qubits: [2], cond: { bits: [1], value: 1 } }, { gate: 'z', qubits: [2], cond: { bits: [0], value: 1 } },
    { gate: 'measure', qubits: [2], clbits: [2] },
  ];
  return { name: 'teleportation', qubits: 3, clbits: 3, phase: 0, ops, gates: {}, meta: {} };
}
const EXAMPLES = [
  ['bell', 'Bell pair (2 qubits)', () => ghz(2)],
  ['ghz5t', 'GHZ with a T gate (5 qubits, not Clifford)', () => ghz(5, [{ gate: 't', qubits: [0] }, { gate: 'h', qubits: [0] }])],
  ['qft', 'Quantum Fourier transform (4 qubits)', async (ctx) => (await ctx.core('algorithms')).buildAlgorithm('qft', { n: 4, input: 5 })],
  ['grover', 'Grover search (3 qubits)', async (ctx) => (await ctx.core('algorithms')).buildAlgorithm('grover', { n: 3, marked: '101' })],
  ['teleport', 'Teleportation with feed-forward (dynamic)', teleport],
  ['ghz500', 'GHZ on 500 qubits (Clifford)', () => ghz(500)],
  ['ghz60t', 'GHZ on 60 qubits with a T gate (low entanglement)', () => ghz(60, [{ gate: 't', qubits: [0] }])],
  ['line10', 'Random nearest-neighbour circuit (10 qubits, 8 layers)', () => randomLayers(10, 8, false)],
  ['line40', 'Random nearest-neighbour circuit (40 qubits, 16 layers): MPS must truncate', () => randomLayers(40, 16, false)],
  ['all40', 'Random all-to-all circuit (40 qubits): beyond every backend', () => randomLayers(40, 20, true)],
];

// ── small local helpers ──────────────────────────────────────────────────────
const sum = (counts) => Object.values(counts || {}).reduce((a, b) => a + b, 0);
/** Total variation distance between two sampled count tables (0 = identical, 1 = disjoint). */
function tvCounts(a, b) {
  const na = sum(a), nb = sum(b);
  if (!na || !nb) return null;
  let d = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) d += Math.abs((a[k] || 0) / na - (b[k] || 0) / nb);
  return d / 2;
}
const shortKey = (k) => (k.length > 28 ? `${k.slice(0, 10)}…${k.slice(-10)} (${k.length} bits)` : k);
function countsView(counts, height = 220) {
  const keys = Object.keys(counts || {});
  if (!keys.length) return h('div', { class: 'small muted' }, 'This circuit has no measurements, so there are no counts.');
  if (keys[0].length <= 24) return h('div', { style: 'overflow:auto;max-width:100%' }, charts.countsChart(counts, { height, top: 32 }));
  const total = sum(counts);
  const rows = keys.map(k => ({ k, n: counts[k] })).sort((x, y) => y.n - x.n).slice(0, 20);
  return h('div', {}, table([{ label: 'Outcome (classical bit 0 on the right)', mono: true, render: (r) => h('span', { 'data-tip': r.k.length > 400 ? '' : r.k }, shortKey(r.k)) }, { label: 'Shots', num: true, key: 'n' }, { label: 'Share', num: true, render: (r) => `${fmtNum((100 * r.n) / total, 3)} %` }], rows, { compact: true }),
    keys.length > 20 ? h('div', { class: 'small muted' }, `Showing the 20 most frequent of ${fmtInt(keys.length)} distinct outcomes.`) : null);
}
function numInput(value, onChange, attrs = {}) {
  return h('input', { class: 'input', type: 'number', value: value ?? '', step: 'any', ...attrs, onchange: (e) => onChange(e.target.value === '' ? null : Number(e.target.value)) });
}
function resultMaturity(r, model) {
  const out = [];
  if (r.backend === 'trajectory') out.push(maturity('simulated'));
  else if (r.backend === 'mps' && !r.exact) out.push(maturity('approximate'));
  else out.push(maturity('exact'));
  if (model && model.illustrative) out.push(maturity('illustrative'));
  return out;
}
const isExact = (r) => (r.backend === 'trajectory' ? false : r.backend === 'mps' ? !!r.exact : true);
const exactText = (r) => (r.backend === 'trajectory' ? 'Sampled (statistical error about 1/√shots)' : r.backend === 'mps' && !r.exact ? `Approximate (discarded weight ${r.truncationError.toExponential(2)})` : 'Exact up to rounding; counts are samples of the exact distribution');

export default {
  async mount(el, ctx, params) {
    let disposed = false;
    const S = {
      circuit: null, params: {}, source: '', path: null, tab: ctx.store.get('simulators.tab', 'planner'),
      opts: { shots: 1024, seed: 1, noise: 'ideal', memoryMiB: 2048, backend: 'auto', maxBond: 64, ...ctx.store.get('simulators.opts', {}) },
      custom: { preset: 'light-depolarizing', p1: 1e-3, p2: 1e-2, p01: 0.01, p10: 0.01, t1: null, t2: null, g1: null, g2: null, gm: null, backend: 'density', ...ctx.store.get('simulators.noise', {}) },
      plan: null, busy: false,
    };
    const saveOpts = () => { ctx.store.set('simulators.opts', S.opts); ctx.store.set('simulators.noise', S.custom); };

    /** The noise model built in the Noise tab (plain JSON, safe to send to the worker). */
    function customModel() {
      const c = S.custom, m = { name: c.preset === 'custom' ? 'Custom model' : `${PRESETS[c.preset].name} (as edited)`, illustrative: true, description: 'Built on the Simulators & Noise page. Illustrative numbers, not calibration data of a real device.' };
      if (c.p1 > 0) m.oneQubit = [{ channel: 'depolarizing', p: c.p1 }];
      if (c.p2 > 0) m.twoQubit = [{ channel: 'depolarizing2', p: c.p2 }];
      if (c.p01 > 0 || c.p10 > 0) m.readout = { p01: c.p01 || 0, p10: c.p10 || 0 };
      if (c.t1 > 0) m.t1 = c.t1;
      if (c.t2 > 0) m.t2 = c.t2;
      const gt = {};
      if (c.g1 > 0) gt.oneQubit = c.g1;
      if (c.g2 > 0) gt.twoQubit = c.g2;
      if (c.gm > 0) gt.measure = c.gm;
      if (Object.keys(gt).length) m.gateTimes = gt;
      return m;
    }
    function loadPreset(id) {
      const c = S.custom; c.preset = id;
      if (id === 'custom') return;
      const p = PRESETS[id], dep = (list, name) => ((list || []).find(s => s.channel === name) || {}).p || 0;
      Object.assign(c, { p1: dep(p.oneQubit, 'depolarizing'), p2: dep(p.twoQubit, 'depolarizing2'), p01: p.readout ? p.readout.p01 : 0, p10: p.readout ? p.readout.p10 : 0, t1: p.t1 ?? null, t2: p.t2 ?? null,
        g1: p.gateTimes ? p.gateTimes.oneQubit ?? null : null, g2: p.gateTimes ? p.gateTimes.twoQubit ?? null : null, gm: p.gateTimes ? p.gateTimes.measure ?? null : null });
    }
    const noiseArg = () => (S.opts.noise === 'ideal' ? null : S.opts.noise === '@custom' ? customModel() : S.opts.noise);
    const planOpts = (extra = {}) => ({ noise: noiseArg(), shots: S.opts.shots, seed: S.opts.seed, params: S.params, memoryLimitBytes: S.opts.memoryMiB * 1024 * 1024, maxBond: S.opts.maxBond, backend: S.opts.backend, ...extra });
    const noiseModelOrNull = (arg) => { try { return normalizeNoiseModel(arg); } catch { return null; } };

    // ── skeleton ───────────────────────────────────────────────────────────────
    const sourceBox = h('div', { class: 'card pad', style: 'margin-bottom:14px' }), body = h('div');
    const tabBar = tabs([['planner', 'Planner'], ['run', 'Run'], ['noise', 'Noise'], ['compare', 'Compare backends']], S.tab, (id) => { S.tab = id; ctx.store.set('simulators.tab', id); renderTab(); });
    el.append(
      h('div', { class: 'page-head' }, h('h1', 'Simulators & Noise'), h('div', { class: 'toolbar', style: 'margin-left:auto' },
        btn('Open in Composer', { icon: 'circuit', onClick: () => { if (!S.circuit) return; ctx.store.set('handoff', { circuit: S.circuit, params: S.params, from: 'simulators', at: Date.now() }); ctx.nav('composer', { from: 'simulators' }); } }))),
      h('div', { class: 'page-scroll' }, sourceBox, tabBar, h('div', { style: 'margin-top:14px' }, body)));

    function renderSource(error) {
      const c = S.circuit;
      const picker = select([['', 'Choose a built-in example…'], ...EXAMPLES.map(([id, label]) => [id, label])], '', async (id) => { if (id) await useExample(id); });
      mount(sourceBox,
        h('div', { class: 'row', style: 'gap:12px;flex-wrap:wrap;align-items:center;margin-bottom:8px' },
          h('span', { style: 'font-weight:600' }, icon('circuit'), ' Circuit'),
          c ? h('span', {}, c.name || 'circuit', ' ', tag(`${c.qubits} qubits`, 'blue'), ' ', tag(`${c.ops.length} operations`, 'purple')) : null,
          h('span', { class: 'muted small' }, S.source), h('span', { class: 'right' }, picker)),
        error ? alertBox('err', error) : null,
        !c ? h('div', { class: 'small muted' }, 'No circuit loaded. Pick an example, or send one here from the Composer.')
          : (c.qubits <= 24 && c.ops.length <= 400 ? circuitPreview(c) : h('div', { class: 'small muted' }, `The diagram is hidden for circuits this large (${c.qubits} qubits, ${c.ops.length} operations).`)));
    }
    function setCircuit(circuit, source, p = {}) { S.circuit = circuit; S.source = source; S.params = p || {}; S.plan = null; ctx.setTitle(`Simulators: ${circuit.name || 'circuit'}`); renderSource(); renderTab(); }
    async function useExample(id) {
      const ex = EXAMPLES.find(e => e[0] === id);
      try { const c = await ex[2](ctx); S.path = null; setCircuit(c, `Built-in example: ${ex[1]}`, (c.meta && c.meta.bindings) || {}); } catch (e) { renderSource(`Could not build the example: ${e.message}`); }
    }

    // ── shared settings row ────────────────────────────────────────────────────
    function settings(onChange, { force = true, noise = true } = {}) {
      const set = (k) => (v) => { if (v == null || Number.isNaN(v)) return; S.opts[k] = v; saveOpts(); onChange && onChange(); };
      return h('div', { class: 'sim-form' },
        field('Shots', numInput(S.opts.shots, (v) => set('shots')(Math.max(0, Math.min(1e6, Math.round(v)))), { min: 0, max: 1000000, step: 1 })),
        field('Seed', numInput(S.opts.seed, (v) => set('seed')(Math.max(0, Math.round(v))), { min: 0, step: 1 })),
        noise ? field('Noise', select([['ideal', 'None (ideal)'], ...Object.keys(PRESETS).filter(k => k !== 'ideal').map(k => [k, `${PRESETS[k].name}`]), ['@custom', 'Model from the Noise tab']], S.opts.noise, set('noise')), 'Presets are illustrative, not device calibration data.') : null,
        field('Memory limit (MiB)', numInput(S.opts.memoryMiB, (v) => set('memoryMiB')(Math.max(1, v)), { min: 1, step: 1 })),
        field('MPS bond limit', numInput(S.opts.maxBond, (v) => set('maxBond')(Math.max(1, Math.round(v))), { min: 1, step: 1 }), 'Largest bond dimension the tensor-network backend may use.'),
        force ? field('Backend', select([['auto', 'Let the planner choose'], ...BACKENDS.map(b => [b.id, `Force: ${b.name}`])], S.opts.backend, set('backend'))) : null);
    }

    function alternativesTable(plan) {
      const rows = [plan.backend ? { backend: plan.backend, feasible: true, exact: plan.exact, reason: plan.reason, memoryBytes: plan.memoryBytes, estTimeMs: plan.estTimeMs, chosen: true } : null, ...plan.alternatives].filter(Boolean);
      const name = (id) => (BACKENDS.find(b => b.id === id) || { name: id }).name;
      const t = table([
        { label: 'Backend', render: (r) => h('span', { class: r.chosen ? 'sim-chosen' : '' }, name(r.backend), r.chosen ? [' ', tag(plan.forced ? 'forced' : 'chosen', 'blue')] : null) },
        { label: 'Can run it', render: (r) => (r.chosen && plan.forced && plan.warnings.some(w => /not expected to work/.test(w)) ? tag('doubtful', 'orange') : r.feasible ? tag('yes', 'green') : tag('no', 'red')) },
        { label: 'Result', render: (r) => (r.exact ? 'exact' : 'approximate / sampled') },
        { label: 'Memory', num: true, render: (r) => fmtBytes(r.memoryBytes) },
        { label: 'Time (rough)', num: true, render: (r) => (r.feasible || r.chosen ? `~${fmtMs(r.estTimeMs)}` : '–') },
        { label: 'Why', render: (r) => h('span', { class: 'small' }, r.reason) },
      ], rows, { compact: true });
      t.querySelectorAll('tbody tr').forEach((tr, i) => tr.classList.add(rows[i].feasible ? 'sim-ok' : 'sim-no'));
      return t;
    }

    // ── tab 1: planner ─────────────────────────────────────────────────────────
    async function renderPlanner() {
      const out = h('div');
      mount(body, h('div', { class: 'card pad', style: 'margin-bottom:14px' }, settings(() => renderPlanner())), out);
      if (!S.circuit) { mount(out, empty('compute', 'No circuit', 'Pick an example above or open a circuit from the Composer.')); return; }
      mount(out, h('div', { class: 'row gap4 muted' }, spinner(), 'Analysing the circuit…'));
      let plan;
      try { plan = await ctx.compute('planner', 'plan', [S.circuit, planOpts()]); } catch (e) { if (!disposed && S.tab === 'planner') mount(out, alertBox(e.name === 'Cancelled' ? 'warn' : 'err', e.name === 'Cancelled' ? 'Stopped.' : `${e.name}: ${e.message}`)); return; }
      if (disposed || S.tab !== 'planner') return;
      S.plan = plan;
      const a = plan.analysis, name = (id) => (BACKENDS.find(b => b.id === id) || { name: id }).name;
      const graph = a.qubits <= 64 && a.interactions.length
        ? charts.graphView(Array.from({ length: a.qubits }, (_, q) => ({ id: q, label: `q${q}` })), // charts.graphView reads edges as [a, b] tuples; the gate count rides along as a third entry for the width
          a.interactions.map(e => [e.a, e.b, e.count]), { size: 320, ariaLabel: 'Qubit interaction graph', edgeColor: () => 'var(--text3)', edgeWidth: (e) => Math.min(5, 1 + Math.log2(e[2])) })
        : h('div', { class: 'small muted' }, a.interactions.length ? `The graph is hidden above 64 qubits (${a.interactions.length} interacting pairs, largest degree ${a.maxDegree}).` : 'No multi-qubit gates.');
      const cuts = a.cutBoundsLog2.length && a.cutBoundsLog2.length <= 128
        ? charts.barChart(a.cutBoundsLog2.map((v, j) => ({ label: `${j}|${j + 1}`, value: v, tip: `Between qubits ${j} and ${j + 1}: bond dimension at most 2^${v}` })), { height: 200, yLabel: 'log2 of bond dimension (upper bound)' })
        : h('div', { class: 'small muted' }, a.cutBoundsLog2.length ? `Largest bound over ${a.cutBoundsLog2.length} cuts: 2^${a.bondBoundLog2}.` : 'A single qubit has no cuts.');
      mount(out,
        plan.backend
          ? alertBox('ok', h('div', {}, h('strong', `${plan.forced ? 'Forced backend' : 'Chosen backend'}: ${name(plan.backend)}. `), plan.reason, ' ', plan.exact ? maturity('exact') : maturity(plan.backend === 'trajectory' ? 'simulated' : 'approximate')))
          : alertBox('err', h('div', {}, h('strong', 'No backend can run this circuit. '), plan.reason)),
        plan.warnings.map(w => alertBox('warn', w)),
        h('div', { class: 'card', style: 'margin:14px 0' }, h('div', { class: 'card-head' }, icon('compute'), 'Every backend for this circuit'), alternativesTable(plan),
          h('div', { class: 'small muted', style: 'padding:8px 16px' }, 'Time values are order-of-magnitude estimates for one CPU core, not measurements. Memory is computed from the method’s formula.')),
        h('div', { class: 'grid c2', style: 'align-items:start' },
          h('div', { class: 'card pad' }, h('div', { class: 'section-title' }, 'Structure'),
            h('div', { class: 'kv' }, [
              ['Qubits / classical bits', `${a.qubits} / ${a.clbits}`], ['Gates', `${a.operations} (${a.twoQubitGates} two-qubit, ${a.multiQubitGates} on three or more)`], ['Measurements', a.measurements],
              ['Clifford only', a.clifford ? 'yes' : `no${a.firstNonClifford ? ` (first other gate: ${a.firstNonClifford.gate} at operation ${a.firstNonClifford.index})` : ''}`],
              ['Dynamic (mid-circuit measurement, reset, feed-forward)', a.dynamic ? 'yes' : 'no'], ['Longest gate span', `${a.maxSpan} qubit position(s)`],
              ['Gates on neighbouring qubits', `${fmtNum(100 * a.nearestNeighbourFraction, 3)} %`],
              ['Bond dimension bound', `2^${a.bondBoundLog2}`], ['Non-zero amplitudes bound', `2^${fmtNum(a.sparseBoundLog2, 3)}`],
            ].map(([k, v]) => [h('span', { class: 'muted' }, k), h('span', {}, String(v))])),
            h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Both bounds are rigorous upper limits derived from the gate list; the true values can be much smaller.')),
          h('div', { class: 'card pad' }, h('div', { class: 'section-title', 'data-tip': 'One node per qubit; an edge joins two qubits that share a gate. Thicker edges mean more gates.' }, 'Interaction graph'), graph)),
        h('div', { class: 'card pad', style: 'margin-top:14px' }, h('div', { class: 'section-title', 'data-tip': 'For each cut of the qubit line, an upper bound on log2 of the bond dimension a matrix product state needs.' }, 'Entanglement bound per cut'), h('div', { style: 'overflow:auto' }, cuts)));
    }

    // ── tab 2: run ─────────────────────────────────────────────────────────────
    function resultCard(r, model, extraHead) {
      const kv = [['Backend that ran', (BACKENDS.find(b => b.id === r.backend) || { name: r.backend }).name], ['Exactness', exactText(r)], ['Shots / seed', `${fmtInt(r.shots)} / ${S.opts.seed}`],
        ['Run time', fmtMs(r.elapsedMs)], ['Memory', r.memoryBytes != null ? fmtBytes(r.memoryBytes) : fmtBytes(16 * Math.pow(2, r.qubits))]];
      if (r.noise && model && !model.ideal) kv.push(['Noise model', r.noise]);
      if (r.backend === 'density') kv.push(['Purity tr ρ²', fmtNum(r.purity, 6)], ['Classical branches', r.branches]);
      if (r.backend === 'trajectory') kv.push(['State evolutions simulated', `${fmtInt(r.trajectories)} (${fmtInt(r.baselineShots)} shots shared the error-free baseline)`]);
      if (r.backend === 'mps') kv.push(['Discarded weight (truncation error)', r.truncationError === 0 ? '0' : r.truncationError.toExponential(3)], ['Largest bond dimension', `${r.maxBond} (limit ${r.maxBondLimit}, cutoff ${r.cutoff})`]);
      if (r.backend === 'sparse') kv.push(['Non-zero amplitudes', `${fmtInt(r.nonZero)} at the end, ${fmtInt(r.peakNonZero)} at most (limit ${fmtInt(r.maxAmplitudes)})`]);
      if (r.backend === 'stabilizer') kv.push(['Sampling', r.sampling === 'single-pass' ? `one tableau pass, ${r.randomBits} random bit(s) per shot` : 'tableau re-run for every shot']);
      const gens = r.backend === 'stabilizer' && r.state && r.state.stabilizers;
      return h('div', { class: 'card pad' },
        h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap;margin-bottom:10px' }, h('span', { style: 'font-weight:600' }, extraHead || 'Result'), tag(r.backend, isExact(r) ? 'green' : 'orange'), resultMaturity(r, model)),
        countsView(r.counts),
        h('div', { class: 'kv', style: 'margin-top:12px' }, kv.map(([k, v]) => [h('span', { class: 'muted' }, k), h('span', {}, String(v))])),
        r.backend === 'mps' && r.bondDimensions && r.bondDimensions.length ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'small muted' }, 'Bond dimension at each cut'), h('div', { style: 'overflow:auto' }, r.bondDimensions.length <= 128 ? charts.barChart(r.bondDimensions.map((v, j) => ({ label: `${j}|${j + 1}`, value: v })), { height: 140 }) : h('span', { class: 'small' }, `max ${Math.max(...r.bondDimensions)} over ${r.bondDimensions.length} cuts`))) : null,
        gens ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'small muted', 'data-tip': 'The state before measurement is the joint +1 eigenstate of these signed Pauli operators. Qubit 0 is the rightmost character.' }, 'Stabilizer generators (before measurement)'), h('div', { class: 'sim-pre' }, gens.join('\n'))) : null,
        (r.notes || []).length ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'small muted' }, 'Notes from the backend'), h('ul', { class: 'sim-list small' }, r.notes.map(n => h('li', {}, n)))) : null);
    }
    function record(r, model, name, started, kind = 'circuit') {
      const c = S.circuit;
      ctx.recordRun({ name, kind, source: 'simulators', path: S.path || undefined, backend: r.backend, exact: isExact(r), status: 'succeeded', startedAt: started, durationMs: r.elapsedMs, shots: r.shots, seed: S.opts.seed, qubits: r.qubits,
        circuit: c.ops.length <= 2000 ? c : undefined,
        result: { counts: Object.keys(r.counts).length <= 256 && r.clbits <= 64 ? r.counts : undefined, distinctOutcomes: Object.keys(r.counts).length, dynamic: r.dynamic, truncationError: r.truncationError, purity: r.purity, noise: r.noise },
        passport: ctx.passport({ backend: `${r.backend} (JavaScript)`, engine: 'js', exact: isExact(r), seed: S.opts.seed, shots: r.shots, runtimeMs: r.elapsedMs, verdict: exactText(r),
          notes: [...(r.notes || []), ...(model && model.illustrative ? ['Illustrative noise model: not calibration data of a real device.'] : [])] }) });
    }
    function renderRun() {
      const out = h('div');
      const runBtn = btn('Run', { icon: 'play', kind: 'primary', onClick: run }), stopBtn = btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute(), disabled: true });
      const rustBtn = btn('Run on Multi-Thread Rust Engine', { icon: 'bolt', title: 'Execute on native multi-threaded sqv-engine (up to 26 qubits across all CPU cores)', onClick: runNativeRust });
      mount(body, h('div', { class: 'card pad', style: 'margin-bottom:14px' }, settings(null), h('div', { class: 'row', style: 'gap:8px;margin-top:12px;flex-wrap:wrap' }, runBtn, rustBtn, stopBtn,
        h('span', { class: 'small muted' }, 'JS runs in a background worker; Multi-Thread Rust runs on native sqv-engine across all CPU cores.'))), out);
      if (!S.circuit) mount(out, empty('play', 'No circuit', 'Pick an example above or open a circuit from the Composer.'));
      async function runNativeRust() {
        if (!S.circuit || S.busy) return;
        S.busy = true; runBtn.disabled = true; rustBtn.disabled = true;
        mount(out, h('div', { class: 'row gap4 muted' }, spinner(), 'Running on multi-threaded native Rust sqv-engine…'));
        const t0 = performance.now();
        try {
          const hasMeas = (S.circuit.ops || []).some((o) => o.gate === 'measure');
          const cPayload = { qubits: S.circuit.qubits, clbits: S.circuit.clbits || S.circuit.qubits, ops: S.circuit.ops || [] };
          const r = hasMeas
            ? await ctx.api.post('/api/v4/engine/sample', { circuit: cPayload, shots: S.opts.shots || 1024, seed: S.opts.seed || 1 })
            : await ctx.api.post('/api/v4/engine/statevector', { circuit: cPayload, top: 32 });
          const res = r.result || r;
          const elapsed = performance.now() - t0;
          if (disposed || S.tab !== 'run') return;
          const counts = res.counts || Object.fromEntries((res.top || []).map((x) => [x.state, Math.round(x.p * 10000)]));
          mount(out, h('div', { class: 'card pad' },
            h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
              h('strong', 'Native Rust Multi-Thread Result'),
              tag(res.backend || 'rust dense statevector', 'green'),
              tag(`${S.circuit.qubits} qubits`, 'blue'),
              tag(`${fmtMs(res.ms ?? elapsed)}`),
              maturity('exact')),
            countsView(counts),
            h('div', { class: 'small muted', style: 'margin-top:8px' }, `Executed natively in zero-crate Rust (sqv-engine) across host CPU cores (round-trip ${fmtMs(elapsed)}).`)));
        } catch (e) {
          if (!disposed) mount(out, alertBox('err', e.message));
        } finally {
          S.busy = false;
          if (!disposed) { runBtn.disabled = false; rustBtn.disabled = false; }
        }
      }
      async function run() {
        if (!S.circuit || S.busy) return;
        S.busy = true; runBtn.disabled = true; stopBtn.disabled = false;
        const started = new Date().toISOString(), t0 = performance.now(), opts = planOpts();
        const model = noiseModelOrNull(opts.noise);
        mount(out, h('div', { class: 'row gap4 muted' }, spinner(), 'Planning and running…'));
        let plan = null;
        try {
          plan = await ctx.compute('planner', 'plan', [S.circuit, opts]);
          S.plan = plan;
          const r = await ctx.compute('planner', 'runAuto', [S.circuit, opts]);
          if (disposed) return;
          record(r, model, `${S.circuit.name || 'circuit'} on ${r.backend}`, started, model && !model.ideal ? 'noise' : 'circuit');
          if (S.tab !== 'run') return;
          mount(out, (r.plan ? r.plan.warnings : []).map(w => alertBox('warn', w)), resultCard(r, model),
            r.plan ? h('div', { class: 'small muted', style: 'margin-top:8px' }, `Planner: ${r.plan.reason}`) : null);
        } catch (e) {
          if (disposed) return;
          if (e.name === 'Cancelled') { mount(out, alertBox('warn', 'Stopped. No result was produced.')); return; }
          ctx.recordRun({ name: `${S.circuit.name || 'circuit'} (failed)`, kind: 'circuit', source: 'simulators', backend: (plan && plan.backend) || 'none', status: 'failed', startedAt: started, durationMs: performance.now() - t0, error: `${e.name}: ${e.message}`, shots: opts.shots, seed: opts.seed, qubits: S.circuit.qubits });
          if (S.tab !== 'run') return;
          mount(out, alertBox('err', h('div', {}, h('strong', `${e.name}. `), e.message)),
            plan ? h('div', { class: 'card', style: 'margin-top:14px' }, h('div', { class: 'card-head' }, icon('compute'), 'What each backend could do with this circuit'), alternativesTable(plan)) : null);
        } finally { S.busy = false; if (!disposed) { runBtn.disabled = false; stopBtn.disabled = true; } }
      }
    }

    // ── tab 3: noise ───────────────────────────────────────────────────────────
    function renderNoise() {
      const c = S.custom, out = h('div'), summary = h('div');
      const upd = (k) => (v) => { c[k] = v; saveOpts(); describe(); };
      function describe() {
        try { const m = normalizeNoiseModel(customModel()); mount(summary, h('ul', { class: 'sim-list small' }, describeNoiseModel(m).map(l => h('li', {}, l)))); }
        catch (e) { mount(summary, alertBox('err', `${e.name}: ${e.message}`)); }
      }
      const applyCalibration = (cal, label) => {
        const nm = calibrationToNoiseModel(cal);
        c.preset = 'custom';
        Object.assign(c, { p1: nm.p1, p2: nm.p2, p01: nm.p01, p10: nm.p10, t1: nm.t1, t2: nm.t2, g1: nm.g1, g2: nm.g2, gm: nm.gm });
        saveOpts();
        toast(`Loaded noise parameters from ${label}`, 'ok');
        renderNoise();
      };
      const importLiveIbmNoise = async () => {
        try {
          const lb = await ctx.api.get('/api/v4/ibm/least-busy?minQubits=2');
          const name = lb.chosen?.name;
          if (!name) throw new Error('No online IBM backend available');
          const r = await ctx.api.get(`/api/v4/ibm/backend/${encodeURIComponent(name)}/properties`);
          applyCalibration(r.summary, `Live IBM ${name}`);
        } catch (e) { toast(`${e.message} — save IBM token in Settings or pick a Reference Snapshot.`, 'warn', 5000); }
      };
      const snapPick = select([['', 'Load reference calibration snapshot…'], ...Object.values(CALIBRATION_SNAPSHOTS).map((x) => [x.id, x.name])], '', (id) => {
        if (id && CALIBRATION_SNAPSHOTS[id]) applyCalibration(CALIBRATION_SNAPSHOTS[id], CALIBRATION_SNAPSHOTS[id].name);
      });
      const runBtn = btn('Compare ideal and noisy', { icon: 'play', kind: 'primary', onClick: run }), stopBtn = btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute(), disabled: true });
      mount(body,
        h('div', { class: 'card pad', style: 'margin-bottom:14px' },
          h('div', { class: 'row', style: 'gap:8px;margin-bottom:10px;flex-wrap:wrap;align-items:center' }, h('span', { style: 'font-weight:600' }, 'Noise model'), maturity('illustrative'),
            snapPick, btn('Import Live IBM Calibration', { icon: 'cloud', sm: true, onClick: importLiveIbmNoise })),
          h('div', { class: 'sim-form' },
            field('Start from', select([...Object.keys(PRESETS).filter(k => k !== 'ideal').map(k => [k, PRESETS[k].name]), ['custom', 'Custom (keep my numbers)']], c.preset, (id) => { loadPreset(id); saveOpts(); renderNoise(); })),
            field('1-qubit depolarizing p', numInput(c.p1, upd('p1'), { min: 0, max: 1 }), 'After every one-qubit gate.'),
            field('2-qubit depolarizing p', numInput(c.p2, upd('p2'), { min: 0, max: 1 }), 'After every multi-qubit gate.'),
            field('Readout P(1|0)', numInput(c.p01, upd('p01'), { min: 0, max: 1 })), field('Readout P(0|1)', numInput(c.p10, upd('p10'), { min: 0, max: 1 })),
            field('T1', numInput(c.t1, upd('t1'), { min: 0 }), 'Relaxation time. Empty = none.'), field('T2', numInput(c.t2, upd('t2'), { min: 0 }), 'Coherence time, at most 2·T1.'),
            field('1-qubit gate time', numInput(c.g1, upd('g1'), { min: 0 }), 'Same unit as T1.'), field('2-qubit gate time', numInput(c.g2, upd('g2'), { min: 0 })), field('Measurement time', numInput(c.gm, upd('gm'), { min: 0 }))),
          h('div', { class: 'small muted', style: 'margin-top:10px' }, 'What this model does'), summary,
          h('div', { class: 'small muted' }, 'Idle noise is applied only where the circuit has an explicit delay; there is no automatic scheduling.')),
        h('div', { class: 'card pad', style: 'margin-bottom:14px' },
          h('div', { class: 'sim-form' },
            field('Shots', numInput(S.opts.shots, (v) => { if (v != null) { S.opts.shots = Math.max(1, Math.min(1e6, Math.round(v))); saveOpts(); } }, { min: 1, step: 1 })),
            field('Seed', numInput(S.opts.seed, (v) => { if (v != null) { S.opts.seed = Math.max(0, Math.round(v)); saveOpts(); } }, { min: 0, step: 1 })),
            field('Noisy backend', select([['density', 'Density matrix: exact, up to 12 qubits'], ['trajectory', 'Trajectories: sampled, up to 26 qubits (practical to about 22)']], c.backend, (v) => { c.backend = v; saveOpts(); })),
            h('div', { class: 'row', style: 'gap:8px' }, runBtn, stopBtn))),
        out);
      describe();
      async function run() {
        if (!S.circuit) { toast('Load a circuit first', 'err'); return; }
        if (S.busy) return;
        let model;
        try { model = normalizeNoiseModel(customModel()); } catch (e) { mount(out, alertBox('err', `${e.name}: ${e.message}`)); return; }
        S.busy = true; runBtn.disabled = true; stopBtn.disabled = false;
        const started = new Date().toISOString(), base = { shots: S.opts.shots, seed: S.opts.seed, params: S.params };
        mount(out, h('div', { class: 'row gap4 muted' }, spinner(), 'Running the ideal and the noisy circuit…'));
        try {
          const ideal = await ctx.compute('planner', 'runAuto', [S.circuit, { ...base, memoryLimitBytes: S.opts.memoryMiB * 1024 * 1024, maxBond: S.opts.maxBond }]);
          const noisy = c.backend === 'density'
            ? await ctx.compute('sim_density', 'run', [S.circuit, { ...base, noise: customModel(), memoryLimitBytes: S.opts.memoryMiB * 1024 * 1024 }])
            : await ctx.compute('sim_trajectory', 'runTrajectories', [S.circuit, { ...base, noise: customModel() }]);
          if (disposed) return;
          record(noisy, model, `${S.circuit.name || 'circuit'} with noise (${noisy.backend})`, started, 'noise');
          if (S.tab !== 'noise') return;
          const tv = tvCounts(ideal.counts, noisy.counts);
          mount(out,
            h('div', { class: 'card pad', style: 'margin-bottom:14px' }, h('div', { class: 'grid c3' },
              h('div', { class: 'stat' }, h('div', { class: 'muted small', 'data-tip': 'Half the sum of absolute differences between the two sampled distributions: 0 means identical, 1 means no overlap. Both sides are samples, so a small non-zero value is expected even without noise.' }, 'Total variation distance, ideal vs noisy counts'), h('div', { style: 'font-size:22px;font-weight:600' }, tv == null ? 'n/a (no measurements)' : fmtNum(tv, 4))),
              h('div', { class: 'stat' }, h('div', { class: 'muted small', 'data-tip': '1 for a pure state, 1/2^n for a completely mixed one. Only the density-matrix backend computes it.' }, 'Purity of the noisy state'), h('div', { style: 'font-size:22px;font-weight:600' }, noisy.backend === 'density' ? fmtNum(noisy.purity, 5) : 'not computed by trajectories')),
              h('div', { class: 'stat' }, h('div', { class: 'muted small' }, 'Shots / seed'), h('div', { style: 'font-size:22px;font-weight:600' }, `${fmtInt(S.opts.shots)} / ${S.opts.seed}`)))),
            h('div', { class: 'sim-two' }, resultCard(ideal, null, 'Ideal'), resultCard(noisy, model, 'Noisy')));
        } catch (e) {
          if (!disposed && S.tab === 'noise') mount(out, e.name === 'Cancelled' ? alertBox('warn', 'Stopped. No result was produced.') : alertBox('err', h('div', {}, h('strong', `${e.name}. `), e.message)));
        } finally { S.busy = false; if (!disposed) { runBtn.disabled = false; stopBtn.disabled = true; } }
      }
    }

    // ── tab 4: compare ─────────────────────────────────────────────────────────
    function renderCompare() {
      const out = h('div');
      const runBtn = btn('Run on every backend that can', { icon: 'play-all', kind: 'primary', onClick: run }), stopBtn = btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute(), disabled: true });
      mount(body, h('div', { class: 'card pad', style: 'margin-bottom:14px' }, settings(null, { force: false }), h('div', { class: 'row', style: 'gap:8px;margin-top:12px' }, runBtn, stopBtn,
        h('span', { class: 'small muted' }, 'Same circuit, shots and seed on each backend the planner marks as able to run it. Backends that cannot are listed with the reason and are not run.'))), out);
      async function run() {
        if (!S.circuit) { toast('Load a circuit first', 'err'); return; }
        if (S.busy) return;
        S.busy = true; runBtn.disabled = true; stopBtn.disabled = false;
        const opts = planOpts({ backend: 'auto' }), model = noiseModelOrNull(opts.noise), noisy = model && !model.ideal;
        const refId = noisy ? 'density' : 'statevector';
        const rows = [];
        const draw = (running) => mount(out,
          running ? h('div', { class: 'row gap4 muted', style: 'margin-bottom:8px' }, spinner(), `Running ${running}…`) : null,
          table([
            { label: 'Backend', render: (r) => h('span', {}, (BACKENDS.find(b => b.id === r.id) || {}).name || r.id, r.id === refId && r.result ? [' ', tag('reference', 'blue')] : null) },
            { label: 'Status', render: (r) => (r.result ? tag('ran', 'green') : r.error ? tag('failed', 'red') : r.skipped ? tag('not run', 'orange') : tag('waiting', 'purple')) },
            { label: 'Exactness', render: (r) => (r.result ? h('span', { class: 'small' }, exactText(r.result)) : '') },
            { label: 'Measured time', num: true, render: (r) => (r.result ? fmtMs(r.result.elapsedMs) : '') },
            { label: 'Memory', num: true, render: (r) => (r.result ? fmtBytes(r.result.memoryBytes != null ? r.result.memoryBytes : 16 * Math.pow(2, r.result.qubits)) : '') },
            { label: 'Distance to reference', num: true, render: (r) => (r.tv != null ? fmtNum(r.tv, 4) : r.result && r.id === refId ? '0 (itself)' : '') },
            { label: 'Detail', render: (r) => h('span', { class: 'small' }, r.error || r.skipped || (r.result && r.result.backend === 'mps' ? `bond ${r.result.maxBond}, discarded weight ${r.result.truncationError.toExponential(2)}` : r.result && r.result.backend === 'sparse' ? `${fmtInt(r.result.nonZero)} amplitudes` : '')) },
          ], rows, { compact: true }),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, `Distance is the total variation distance between this backend’s sampled counts and the ${refId === 'density' ? 'density-matrix' : 'state-vector'} counts, when that reference can run. Every backend samples with its own random stream, so two exact backends still differ by sampling noise (roughly √(outcomes / shots) in size); only clearly larger values indicate a real difference.`));
        try {
          const plan = await ctx.compute('planner', 'plan', [S.circuit, opts]);
          const all = [plan.backend ? { backend: plan.backend, feasible: true, reason: plan.reason } : null, ...plan.alternatives].filter(Boolean);
          for (const b of BACKENDS) { const o = all.find(x => x.backend === b.id); rows.push({ id: b.id, skipped: o && o.feasible ? null : (o ? o.reason : 'Not offered by the planner.') }); }
          rows.sort((x, y) => (x.id === refId ? -1 : y.id === refId ? 1 : 0));
          let ref = null;
          for (const row of rows) {
            if (row.skipped) continue;
            draw((BACKENDS.find(b => b.id === row.id) || {}).name);
            const started = new Date().toISOString();
            try {
              row.result = await ctx.compute('planner', 'runAuto', [S.circuit, { ...opts, backend: row.id }]);
              row.result.state = null; row.result.probabilities = null;
              if (row.id === refId) ref = row.result; else if (ref) row.tv = tvCounts(ref.counts, row.result.counts);
              record(row.result, model, `${S.circuit.name || 'circuit'} on ${row.id} (comparison)`, started, noisy ? 'noise' : 'circuit');
            } catch (e) { if (e.name === 'Cancelled') throw e; row.error = `${e.name}: ${e.message}`; }
            if (disposed || S.tab !== 'compare') return;
          }
          draw(null);
        } catch (e) {
          if (disposed || S.tab !== 'compare') return;
          if (e.name === 'Cancelled') { draw(null); out.prepend(alertBox('warn', 'Stopped. Backends still marked as waiting were not run.')); } else mount(out, alertBox('err', `${e.name}: ${e.message}`));
        } finally { S.busy = false; if (!disposed) { runBtn.disabled = false; stopBtn.disabled = true; } }
      }
    }

    function renderTab() {
      if (S.busy) { ctx.cancelCompute(); S.busy = false; }
      if (S.tab === 'planner') renderPlanner(); else if (S.tab === 'run') renderRun(); else if (S.tab === 'noise') renderNoise(); else renderCompare();
    }

    // ── initial circuit ────────────────────────────────────────────────────────
    renderSource(); renderTab();
    try {
      const hand = params && params.from ? ctx.store.get('handoff', null) : null;
      if (hand && hand.circuit) setCircuit(hand.circuit, `Sent from ${hand.from || params.from}`, hand.params || {});
      else if (params && params.path) {
        const file = await ctx.ws.read(params.path);
        if (disposed) return () => {};
        let circuit;
        if (/\.qasm$/i.test(params.path)) {
          const q = await ctx.core('qasm');
          if (typeof q.fromQasm !== 'function') throw new Error('OpenQASM import is not available in this build.');
          circuit = q.fromQasm(file.content, { name: params.path.split('/').pop().replace(/\.qasm$/i, '') });
        } else { const j = typeof file.content === 'string' ? JSON.parse(file.content) : file.content; circuit = j && j.circuit && j.circuit.ops ? j.circuit : j; }
        if (!circuit || !Array.isArray(circuit.ops) || !(circuit.qubits > 0)) throw new Error('The file does not contain a circuit (expected qubits and ops).');
        S.path = params.path;
        setCircuit(circuit, `Workspace file: ${params.path}`, (circuit.meta && (circuit.meta.paramValues || circuit.meta.bindings)) || {});
      } else await useExample('ghz5t');
    } catch (e) { if (!disposed) renderSource(`Could not load the circuit: ${e.message}`); }

    return () => { disposed = true; ctx.cancelCompute(); };
  },
};
