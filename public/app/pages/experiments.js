/** Experiments: VQE, QAOA MaxCut and an error-mitigation lab, each shown against an exact classical reference. */
import { h, btn, tag, field, select, tabs, table, mount, spinner, alertBox, maturity, toast, css, fmtNum, fmtMs } from '../ui.js';
import { lineChart, graphView, countsChart, barChart } from '../charts.js';
import { circuitPreview, CANVAS_CSS } from '../circuit_canvas.js';
import { Circuit, bitstring } from '/core/circuit.js';
import * as SV from '/core/statevector.js';
import { rng } from '/core/linalg.js';
import { buildAlgorithm, layeredAnsatz, parseEdges } from '/core/algorithms.js';
import { hardwareEfficient, h2Singles } from '/core/ansatz_synthesis.js';
import { DEVICES } from '/core/devices.js';
import * as V from '/core/variational.js';
import * as M from '/core/mitigation.js';
import * as DM from '/core/sim_density.js';

css('canvas', CANVAS_CSS);
css('experiments', `
.exp-body{max-width:1240px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
.exp-form{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px 14px;align-items:end}
.exp-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.exp-stat{border:1px solid var(--border);border-radius:8px;padding:10px 12px;background:var(--bg)}
.exp-stat .v{font-size:20px;font-weight:600;font-family:var(--mono)}
.exp-stat .l{font-size:12px;color:var(--text2)}
.exp-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start}
@media (max-width:980px){.exp-two{grid-template-columns:1fr}}
`);

const num = (value, attrs = {}) => h('input', { class: 'input', type: 'number', value, ...attrs });
const stat = (label, value, tip) => h('div', { class: 'exp-stat', 'data-tip': tip || null }, h('div', { class: 'v' }, value), h('div', { class: 'l' }, label));
const sig = (x, d = 6) => (x === null || x === undefined || Number.isNaN(x) ? '–' : fmtNum(x, d));
const OPTIMIZERS = [['l-bfgs', 'L-BFGS (gradient)'], ['nelder-mead', 'Nelder–Mead'], ['adam', 'Adam (gradient)'], ['gradient-descent', 'Gradient descent'], ['spsa', 'SPSA (for noisy values)']];
const clampInt = (el, lo, hi, dflt) => { const v = Math.round(+el.value); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt; };
const numOf = (el, dflt) => { const v = +el.value; return el.value !== '' && Number.isFinite(v) ? v : dflt; };

export default {
  async mount(el, ctx, params) {
    let disposed = false, busy = false;
    const panes = { vqe: h('div', { class: 'exp-body' }), qaoa: h('div', { class: 'exp-body' }), mitigation: h('div', { class: 'exp-body' }) };
    let active = params && params.from ? 'mitigation' : (params && panes[params.tab] ? params.tab : ctx.store.get('experiments.tab', 'vqe'));
    if (!panes[active]) active = 'vqe';
    const show = (id) => { active = id; ctx.store.set('experiments.tab', id); for (const [k, p] of Object.entries(panes)) p.style.display = k === id ? '' : 'none'; };
    const bar = tabs([['vqe', 'VQE'], ['qaoa', 'QAOA MaxCut'], ['mitigation', 'Mitigation lab']], active, (id) => show(id));
    el.append(h('div', { class: 'page-head' }, h('h1', 'Experiments'), h('div', { style: 'margin-left:16px' }, bar)),
      h('div', { class: 'page-scroll' }, panes.vqe, panes.qaoa, panes.mitigation));
    show(active);

    const toComposer = (circuit, bindings) => { ctx.store.set('handoff', { circuit, params: bindings || {}, from: 'experiments', at: Date.now() }); ctx.nav('composer', { from: 'experiments' }); };
    const stopBtn = () => btn('Stop', { icon: 'stop', sm: true, onClick: () => ctx.cancelCompute() });
    const failed = (box, e, record) => {
      if (disposed) return;
      if (e && e.name === 'Cancelled') { mount(box, h('div', { class: 'small muted' }, 'Stopped. Nothing was recorded.')); return; }
      mount(box, alertBox('err', (e && e.message) || String(e)));
      if (record) ctx.recordRun({ ...record, status: 'failed', error: (e && e.message) || String(e) });
    };

    // ═══════════════════════════════════════════════════════════════════════
    // VQE
    // ═══════════════════════════════════════════════════════════════════════
    {
      const s = ctx.store.get('experiments.vqe', { ham: 'h2', n: 4, J: 1, g: 1, ansatz: 'ucc', layers: 2, ent: 'linear', rot: 'ry', opt: 'l-bfgs', shots: 0, seed: 1, maxIter: 200, restarts: 2 });
      const out = h('div', { class: 'col', style: 'gap:12px' }), formBox = h('div');
      const runBtn = btn('Run VQE', { icon: 'play', kind: 'primary', onClick: () => run() });
      const f = {};
      const renderForm = () => {
        const isH2 = s.ham === 'h2';
        if (!isH2 && s.ansatz === 'ucc') s.ansatz = 'layered';
        f.n = num(s.n, { min: 2, max: 8, step: 1 }); f.J = num(s.J, { step: 'any' }); f.g = num(s.g, { step: 'any' });
        f.layers = num(s.layers, { min: 0, max: 8, step: 1 }); f.shots = num(s.shots, { min: 0, max: 1000000, step: 1 }); f.seed = num(s.seed, { min: 0, step: 1 });
        f.maxIter = num(s.maxIter, { min: 1, max: 5000, step: 1 }); f.restarts = num(s.restarts, { min: 1, max: 10, step: 1 });
        mount(formBox, h('div', { class: 'exp-form' },
          field('Hamiltonian', select([['h2', 'H₂ molecule (2 qubits, 0.735 Å)'], ['ising', 'Transverse-field Ising chain'], ['heisenberg', 'Heisenberg XXZ chain']], s.ham, (v) => { s.ham = v; if (v === 'h2') s.ansatz = 'ucc'; renderForm(); })),
          isH2 ? null : field('Qubits', f.n, '2 to 8'),
          isH2 ? null : field(s.ham === 'ising' ? 'Coupling J' : 'Exchange J', f.J),
          isH2 ? null : field(s.ham === 'ising' ? 'Field h' : 'Anisotropy Δ', f.g),
          field('Trial circuit', select([...(isH2 ? [['ucc', 'UCC, one parameter']] : []), ['layered', 'Layered rotations + CNOTs'], ['native', 'Built for one device (its own gates and edges)']], s.ansatz, (v) => { s.ansatz = v; renderForm(); })),
          s.ansatz === 'layered' ? field('Entangling layers', f.layers) : null,
          s.ansatz === 'layered' ? field('Entanglement', select([['linear', 'Linear chain'], ['circular', 'Ring'], ['full', 'All pairs']], s.ent, (v) => { s.ent = v; })) : null,
          s.ansatz === 'layered' ? field('Rotations', select([['ry', 'RY (real amplitudes)'], ['ry-rz', 'RY + RZ']], s.rot, (v) => { s.rot = v; })) : null,
          s.ansatz === 'native' ? field('Device', select(DEVICES.filter((d) => d.qubits >= 2).map((d) => [d.id, d.name]), s.device || 'line-5', (v) => { s.device = v; })) : null,
          s.ansatz === 'native' ? field('Entangling layers', f.layers) : null,
          field('Optimiser', select(OPTIMIZERS, s.opt, (v) => { s.opt = v; })),
          field('Shots', f.shots, '0 = exact expectation value'),
          field('Seed', f.seed), field('Max iterations', f.maxIter), field('Random starts', f.restarts, 'Best of this many runs'),
          h('div', runBtn)),
          isH2 ? alertBox('', 'H₂ here is a two-qubit textbook model: the STO-3G Hamiltonian at a single bond length of 0.735 Å after a parity mapping. It is a demonstration, not a chemistry calculation, and no other geometry is available.') : null);
      };
      const read = () => {
        if (f.n.isConnected) { s.n = clampInt(f.n, 2, 8, 4); s.J = numOf(f.J, 1); s.g = numOf(f.g, 1); }
        if (f.layers.isConnected) s.layers = clampInt(f.layers, 0, 8, 2);
        s.shots = clampInt(f.shots, 0, 1e6, 0); s.seed = clampInt(f.seed, 0, 2 ** 31 - 1, 1); s.maxIter = clampInt(f.maxIter, 1, 5000, 200); s.restarts = clampInt(f.restarts, 1, 10, 1);
        ctx.store.set('experiments.vqe', s);
      };
      async function run() {
        if (busy) return;
        read();
        let observable, ansatz, label;
        try {
          if (s.ham === 'h2') { observable = V.h2Hamiltonian(0.735); label = 'H₂ at 0.735 Å (2 qubits)'; }
          else if (s.ham === 'ising') { observable = V.isingHamiltonian(s.n, s.J, s.g); label = `Ising chain, n=${s.n}, J=${s.J}, h=${s.g}`; }
          else { observable = V.heisenbergHamiltonian(s.n, s.J, s.g); label = `XXZ chain, n=${s.n}, J=${s.J}, Δ=${s.g}`; }
          const n = V.pauliSumQubits(observable);
          if (s.ansatz === 'ucc') ansatz = buildAlgorithm('ucc_h2');
          else if (s.ansatz === 'native') {
            // built straight into the device's own gates, on edges it really has
            const made = s.ham === 'h2'
              ? h2Singles({ target: s.device || 'line-5' })
              : hardwareEfficient({ target: s.device || 'line-5', qubits: n, layers: Math.max(1, s.layers) });
            ansatz = { ...made.circuit, qubits: n, name: made.circuit.name };
            label += ` · ${made.note}`;
          } else ansatz = layeredAnsatz(n, s.layers, { rotations: s.rot.split('-'), entanglement: s.ent }).toJSON();
        } catch (e) { console.error('[VQE: building the observable or the trial circuit]', e); mount(out, alertBox('err', e.message)); return; }
        const shots = s.shots > 0 ? s.shots : undefined, started = new Date().toISOString(), t0 = performance.now();
        const record = { name: `VQE: ${label}`, kind: 'experiment', source: 'experiments', backend: 'statevector', startedAt: started, seed: s.seed, shots: s.shots || undefined, qubits: ansatz.qubits };
        const chartBox = h('div'), status = h('div', { class: 'row gap4' }, spinner(), h('span', 'Computing the exact reference energy…'), stopBtn());
        mount(out, status, chartBox);
        busy = true; runBtn.disabled = true;
        const runs = new Map();
        let exact = null, lastDraw = 0;
        const draw = (force) => {
          const now = performance.now();
          if (!force && now - lastDraw < 120) return;
          lastDraw = now;
          const series = [...runs].map(([k, pts]) => ({ name: runs.size > 1 ? `start ${k + 1}` : 'energy', points: pts }));
          if (!series.length) return;
          mount(chartBox, lineChart(series, { width: 760, height: 280, xLabel: 'Iteration', yLabel: 'Energy', legend: runs.size > 1, hlines: exact === null ? [] : [{ y: exact, label: 'exact ground energy' }] }));
        };
        try {
          const ref = await ctx.compute('variational', 'exactGroundState', [observable]);
          if (disposed) return;
          exact = ref.converged ? ref.energy : null;
          status.children[1].textContent = `Optimising ${V.parameterNames(ansatz).length} parameter(s)…`;
          const res = await ctx.compute('variational', 'vqe', [{ ansatz, observable, optimizer: s.opt, shots, seed: s.seed, maxIter: s.maxIter, restarts: s.restarts, callback: ctx.CB }],
            (p) => { if (disposed || !p) return; const k = p.run || 0; if (!runs.has(k)) runs.set(k, []); runs.get(k).push({ x: p.iter, y: p.energy }); draw(false); });
          if (disposed) return;
          const ms = performance.now() - t0;
          draw(true);
          const isExact = !shots;
          mount(status, maturity(isExact ? 'exact' : 'simulated'), tag('backend: statevector (JavaScript)'), tag(isExact ? 'exact expectation values' : `${shots} shots per measurement group`), tag(`seed ${s.seed}`), tag(`optimiser ${res.optimizer}`), tag(fmtMs(ms)));
          out.append(
            h('div', { class: 'exp-stats' },
              stat('VQE energy (exact value at the final parameters)', sig(res.energy, 8)),
              stat('Exact ground energy (classical diagonalisation)', sig(res.exactEnergy, 8), `Computed with the ${ref.method} eigen-solver; residual ${ref.residual.toExponential(1)}`),
              stat('Error (VQE − exact)', res.error === null ? '–' : res.error.toExponential(2)),
              stat('Energy evaluations', String(res.nfev)),
              shots ? stat('Sampled energy ± standard error', `${sig(res.sampledEnergy, 5)} ± ${sig(res.stderr, 2)}`) : null,
              s.ham === 'h2' ? stat('Total energy incl. nuclear repulsion (Ha)', sig(res.energy + V.h2Metadata().nuclearRepulsion, 8)) : null),
            alertBox(res.converged ? 'ok' : res.converged === false ? 'warn' : '',
              res.converged ? 'The trial circuit reached the exact ground energy to within 0.001.' : res.converged === false ? 'The result is more than 0.001 above the exact ground energy. Try more layers, more random starts or another optimiser.' : 'No exact reference is available, so convergence cannot be certified.',
              res.notes.length ? h('div', { class: 'small muted', style: 'margin-top:4px' }, res.notes.join(' · ')) : null),
            h('div', { class: 'card pad' }, h('div', { class: 'row', style: 'margin-bottom:8px' }, h('div', { class: 'section-title', style: 'margin:0' }, 'Optimised circuit'),
              h('div', { class: 'toolbar', style: 'margin-left:auto' }, btn('Open in Composer', { icon: 'circuit', onClick: () => toComposer(ansatz, res.parameters) }))),
              ansatz.ops.length < 600 ? circuitPreview(ansatz) : h('div', { class: 'small muted' }, 'Circuit too large to draw here.'),
              h('div', { class: 'small muted', style: 'margin-top:6px' }, 'The Composer opens it with the optimised parameter values bound.')));
          ctx.recordRun({ ...record, exact: isExact, status: 'succeeded', durationMs: ms, circuit: ansatz,
            result: { energy: res.energy, exactEnergy: res.exactEnergy, error: res.error, converged: res.converged, nfev: res.nfev, parameters: res.parameters, optimizer: res.optimizer, hamiltonian: label },
            passport: ctx.passport({ backend: 'statevector (JavaScript)', engine: 'js', exact: isExact, seed: s.seed, shots: s.shots || undefined, runtimeMs: ms, baseline: res.exactEnergy === null ? undefined : `exact diagonalisation: ${res.exactEnergy}`, gap: res.error === null ? undefined : res.error,
              verdict: res.converged ? 'VQE matches the exact ground energy within 0.001.' : res.converged === false ? 'VQE did not reach the exact ground energy.' : 'No exact reference; not certified.',
              notes: ['Simulated variational algorithm; the classical diagonalisation is the reference and is cheaper at this size.', ...(s.ham === 'h2' ? ['H₂ is a 2-qubit textbook model at one bond length (0.735 Å).'] : []), ...res.notes] }) });
        } catch (e) { console.error('[VQE: running or drawing the result]', e); failed(out, e, record); } finally { busy = false; runBtn.disabled = false; }
      }
      panes.vqe.append(h('div', { class: 'muted' }, 'The variational quantum eigensolver tunes a trial circuit to minimise an energy. Every run here is compared with the exact ground energy from classical diagonalisation, which is the reference.'),
        h('div', { class: 'card pad' }, formBox), out);
      renderForm();
    }

    // ═══════════════════════════════════════════════════════════════════════
    // QAOA MaxCut
    // ═══════════════════════════════════════════════════════════════════════
    {
      const s = ctx.store.get('experiments.qaoa', { edges: '0-1, 1-2, 2-3, 3-4, 4-5, 5-0', n: 6, layers: 1, opt: 'nelder-mead', restarts: 3, seed: 1, shots: 1024, maxIter: 300 });
      const out = h('div', { class: 'col', style: 'gap:12px' }), graphBox = h('div', { style: 'display:flex;justify-content:center' }), graphNote = h('div', { class: 'small muted' });
      const edgesEl = h('textarea', { class: 'input mono', rows: 3, spellcheck: 'false', style: 'width:100%;resize:vertical', 'aria-label': 'Edge list', oninput: () => preview() }, s.edges);
      const nEl = num(s.n, { min: 2, max: 14, step: 1, style: 'width:80px', 'aria-label': 'Nodes for presets' });
      const layersEl = num(s.layers, { min: 1, max: 6, step: 1 }), restartsEl = num(s.restarts, { min: 1, max: 12, step: 1 }), seedEl = num(s.seed, { min: 0, step: 1 }), shotsEl = num(s.shots, { min: 1, max: 100000, step: 1 }), iterEl = num(s.maxIter, { min: 1, max: 5000, step: 1 });
      const runBtn = btn('Run QAOA', { icon: 'play', kind: 'primary', onClick: () => run() });
      const graph = () => { const g = parseEdges(edgesEl.value); const n = Math.max(...g.edges.flat()) + 1; if (n > 14) throw new Error(`This page is limited to 14 nodes (the graph has ${n}).`); return { ...g, n }; };
      const drawGraph = (g, cutBits) => {
        const side = (q) => (cutBits ? cutBits[cutBits.length - 1 - q] === '1' : null);
        mount(graphBox, graphView(Array.from({ length: g.n }, (_, q) => ({ id: q, label: String(q), tip: cutBits ? `node ${q}, group ${side(q) ? 'B' : 'A'}` : `node ${q}`, color: cutBits && side(q) ? 'var(--primary)' : undefined, textColor: cutBits && side(q) ? 'var(--bg)' : undefined })),
          g.edges, { size: 300, ariaLabel: 'MaxCut graph', edgeColor: (e) => (cutBits && side(e[0]) !== side(e[1]) ? 'var(--success)' : null), edgeWidth: (e) => (cutBits && side(e[0]) !== side(e[1]) ? 2.5 : 1.5) }));
        graphNote.textContent = cutBits ? `Filled and hollow nodes are the two groups of the best sampled cut ${cutBits}; cut edges are highlighted.` : `${g.n} nodes, ${g.edges.length} edges.`;
      };
      const preview = () => { try { drawGraph(graph()); runBtn.disabled = busy; } catch (e) { mount(graphBox, alertBox('err', e.message)); graphNote.textContent = ''; runBtn.disabled = true; } };
      const preset = (kind) => {
        const n = clampInt(nEl, 2, 14, 6), edges = [];
        if (kind === 'ring') { for (let q = 0; q + 1 < n; q++) edges.push([q, q + 1]); if (n > 2) edges.push([n - 1, 0]); }
        else if (kind === 'complete') { for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) edges.push([a, b]); }
        else {
          const rand = rng(clampInt(seedEl, 0, 2 ** 31 - 1, 1) + 17);
          for (let q = 1; q < n; q++) edges.push([Math.floor(rand() * q), q]);                       // random spanning tree keeps it connected
          for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (!edges.some(e => e[0] === a && e[1] === b) && rand() < 0.3) edges.push([a, b]);
        }
        edgesEl.value = edges.map(e => e.join('-')).join(', ');
        preview();
      };
      async function run() {
        if (busy) return;
        let g;
        try { g = graph(); } catch (e) { mount(out, alertBox('err', e.message)); return; }
        Object.assign(s, { edges: edgesEl.value, n: clampInt(nEl, 2, 14, 6), layers: clampInt(layersEl, 1, 6, 1), restarts: clampInt(restartsEl, 1, 12, 3), seed: clampInt(seedEl, 0, 2 ** 31 - 1, 1), shots: clampInt(shotsEl, 1, 1e5, 1024), maxIter: clampInt(iterEl, 1, 5000, 300) });
        ctx.store.set('experiments.qaoa', s);
        const started = new Date().toISOString(), t0 = performance.now();
        const record = { name: `QAOA MaxCut: ${g.n} nodes, ${g.edges.length} edges, p=${s.layers}`, kind: 'experiment', source: 'experiments', backend: 'statevector', startedAt: started, seed: s.seed, shots: s.shots, qubits: g.n };
        const baselineBox = h('div'), chartBox = h('div'), status = h('div', { class: 'row gap4' }, spinner(), 'Brute-force baseline first, then the QAOA optimisation…', stopBtn());
        mount(out, status, baselineBox, chartBox);
        busy = true; runBtn.disabled = true;
        const runs = new Map();
        let optimum = null, lastDraw = 0;
        const draw = (force) => {
          const now = performance.now();
          if (!force && now - lastDraw < 120) return;
          lastDraw = now;
          const series = [...runs].map(([k, pts]) => ({ name: `start ${k + 1}`, points: pts }));
          if (series.length) mount(chartBox, lineChart(series, { width: 760, height: 260, xLabel: 'Iteration', yLabel: 'Expected cut', legend: runs.size > 1, hlines: optimum === null ? [] : [{ y: optimum, label: 'brute-force optimum' }] }));
        };
        try {
          const base = await ctx.compute('variational', 'bruteForceMaxCut', [g.edges, g.weights, g.n]);
          if (disposed) return;
          optimum = base.optimalCut;
          mount(baselineBox, alertBox('', h('strong', 'Classical baseline. '), `Exhaustive search over all ${2 ** g.n} assignments gives the true maximum cut ${sig(base.optimalCut)} (${base.bitstrings.length} optimal assignment${base.bitstrings.length > 1 ? 's' : ''}, e.g. ${base.bitstrings[0]}). At this size the classical answer is exact and instant.`));
          const res = await ctx.compute('variational', 'qaoa', [{ edges: g.edges, weights: g.weights, n: g.n, layers: s.layers, optimizer: s.opt, seed: s.seed, restarts: s.restarts, shots: s.shots, maxIter: s.maxIter, callback: ctx.CB }],
            (p) => { if (disposed || !p) return; const k = p.run || 0; if (!runs.has(k)) runs.set(k, []); runs.get(k).push({ x: p.iter, y: p.expectedCut }); draw(false); });
          if (disposed) return;
          const ms = performance.now() - t0;
          draw(true);
          drawGraph(g, res.bestBitstring);
          mount(status, maturity('simulated'), tag('backend: statevector (JavaScript)'), tag(`p = ${s.layers}`), tag(`optimiser ${res.optimizer}`), tag(`${s.shots} shots`), tag(`seed ${s.seed}`), tag(fmtMs(ms)));
          const top = Object.entries(res.distribution).slice(0, 24);
          const circuit = V.qaoaCircuit(g.edges, g.weights, s.layers, g.n).toJSON();
          out.append(
            h('div', { class: 'exp-stats' },
              stat('Expected cut ⟨C⟩ (exact, final state)', sig(res.expectedCut, 6)),
              stat('Best sampled cut', `${sig(res.bestCut)}  (${res.bestBitstring})`, 'Best cut among the sampled shots'),
              stat('Brute-force optimum', sig(res.optimalCut)),
              stat('Approximation ratio ⟨C⟩ / optimum', sig(res.approximationRatio, 4)),
              stat('Probability of an optimal cut', sig(res.probabilityOfOptimal, 4)),
              stat('Objective evaluations', String(res.nfev))),
            alertBox('warn', 'QAOA here is a simulated heuristic on a small graph. The brute-force search above already gives the exact answer faster, so this is not evidence of any quantum advantage.',
              res.notes.length ? h('div', { class: 'small muted', style: 'margin-top:4px' }, res.notes.join(' · ')) : null),
            h('div', { class: 'card pad' }, h('div', { class: 'section-title', style: 'margin-top:0' }, `Output distribution (the ${top.length} most likely assignments, exact probabilities)`),
              h('div', { style: 'overflow:auto' }, barChart(top.map(([key, p]) => ({ label: key, value: p, color: res.optimalBitstrings.includes(key) ? 'var(--success)' : undefined, tip: `${key}: probability ${p.toFixed(4)}, cut ${V.cutValue(parseInt(key, 2), g.edges, g.weights)}` })), { height: 220, yLabel: 'Probability' })),
              h('div', { class: 'small muted' }, 'Green bars are optimal cuts.')),
            h('div', { class: 'row gap4' }, h('span', { class: 'small muted' }, `Tuned angles: ${res.names.map((nm, i) => `${nm} = ${res.x[i].toFixed(4)}`).join(', ')}`), h('div', { class: 'toolbar', style: 'margin-left:auto' }, btn('Open circuit in Composer', { icon: 'circuit', onClick: () => toComposer(circuit, res.parameters) }))));
          ctx.recordRun({ ...record, exact: false, status: 'succeeded', durationMs: ms, circuit,
            result: { expectedCut: res.expectedCut, bestCut: res.bestCut, bestBitstring: res.bestBitstring, optimalCut: res.optimalCut, approximationRatio: res.approximationRatio, probabilityOfOptimal: res.probabilityOfOptimal, parameters: res.parameters, edges: g.edges, weights: g.weights },
            passport: ctx.passport({ backend: 'statevector (JavaScript)', engine: 'js', exact: false, seed: s.seed, shots: s.shots, runtimeMs: ms, baseline: `brute force: optimal cut ${res.optimalCut}`, gap: res.optimalCut - res.expectedCut,
              verdict: `Expected cut ${res.expectedCut.toFixed(4)} of ${res.optimalCut} (ratio ${res.approximationRatio === null ? 'n/a' : res.approximationRatio.toFixed(4)}); best sampled cut ${res.bestCut}.`,
              notes: ['Simulated heuristic; the brute-force baseline is exact and faster at this size. No advantage claim.', 'The expected cut is exact for the final state; the best cut comes from sampled shots.', ...res.notes] }) });
        } catch (e) { failed(out, e, record); } finally { busy = false; runBtn.disabled = false; }
      }
      panes.qaoa.append(
        h('div', { class: 'muted' }, 'MaxCut splits the nodes of a graph into two groups so that as many edges as possible cross between them. The exhaustive classical search is run first and is the baseline every QAOA number is compared with.'),
        h('div', { class: 'exp-two' },
          h('div', { class: 'card pad col', style: 'gap:10px' },
            field('Edges', edgesEl, 'Write edges as 0-1, 1-2; add a weight as 0-1:2.5. At most 14 nodes.'),
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, h('span', { class: 'small muted' }, 'Presets with'), nEl, h('span', { class: 'small muted' }, 'nodes:'),
              btn('Ring', { sm: true, onClick: () => preset('ring') }), btn('Complete', { sm: true, onClick: () => preset('complete') }), btn('Random', { sm: true, title: 'Random connected graph drawn from the seed', onClick: () => preset('random') })),
            h('div', { class: 'exp-form' }, field('Layers p', layersEl), field('Optimiser', select(OPTIMIZERS.filter(o => o[0] !== 'spsa'), s.opt, (v) => { s.opt = v; })), field('Random starts', restartsEl), field('Max iterations', iterEl), field('Shots', shotsEl, 'For the best sampled cut'), field('Seed', seedEl)),
            h('div', runBtn)),
          h('div', { class: 'card pad' }, graphBox, graphNote)),
        out);
      preview();
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Mitigation lab
    // ═══════════════════════════════════════════════════════════════════════
    {
      const TEMPLATES = [['ghz', 'GHZ state, 3 qubits', { n: 3 }], ['bell', 'Bell state', {}], ['w_state', 'W state, 3 qubits', { n: 3 }], ['grover', 'Grover search, 3 qubits', { n: 3, marked: '101' }],
        ['mirror_circuit', 'Mirror circuit, 3 qubits', { n: 3, depth: 3 }], ['ising_trotter', 'Ising Trotter evolution, 3 spins', { n: 3, steps: 2 }]];
      const handed = params && params.from ? ctx.store.get('handoff', null) : null;
      const s = ctx.store.get('experiments.mit', { source: 'ghz', p: 0.005, readout: 0.03, shots: 4000, seed: 1, extrapolation: 'linear', fold: 'global' });
      if (handed && handed.circuit) s.source = '__handoff__'; else if (s.source === '__handoff__') s.source = 'ghz';
      const out = h('div', { class: 'col', style: 'gap:12px' }), circBox = h('div'), obsEl = h('input', { class: 'input mono', type: 'text', spellcheck: 'false', 'aria-label': 'Observable' });
      const pEl = num(s.p, { min: 0, max: 0.05, step: 'any' }), roEl = num(s.readout, { min: 0, max: 0.3, step: 'any' }), shotsEl = num(s.shots, { min: 100, max: 1000000, step: 1 }), seedEl = num(s.seed, { min: 0, step: 1 });
      const runBtn = btn('Run mitigation', { icon: 'play', kind: 'primary', onClick: () => run() });
      let circuit = null;   // bound, measurement-free Circuit
      const load = () => {
        circuit = null;
        try {
          let json, bindings;
          if (s.source === '__handoff__') { json = handed.circuit; bindings = handed.params || {}; }
          else { const t = TEMPLATES.find(x => x[0] === s.source); json = buildAlgorithm(t[0], t[2]); bindings = json.meta.bindings || {}; }
          const c = Circuit.from(json); c.validate();
          const bound = c.bind(bindings);
          if (SV.isDynamic(bound)) throw new Error('This circuit has mid-circuit measurement, reset or feed-forward. Folding needs a static circuit.');
          if (bound.qubits > 6) throw new Error(`The mitigation lab simulates noise exactly with a density matrix on this page and is limited to 6 qubits (this circuit has ${bound.qubits}). Use Simulators & Noise for larger circuits.`);
          bound.ops = bound.ops.filter(op => op.gate !== 'measure');
          bound.clbits = 0;
          circuit = bound;
          obsEl.value = bound.qubits >= 2 ? 'I'.repeat(bound.qubits - 2) + 'ZZ' : 'Z';
          mount(circBox, bound.ops.length < 400 ? circuitPreview(bound.toJSON()) : h('div', { class: 'small muted' }, `${bound.ops.length} operations (not drawn).`));
        } catch (e) { mount(circBox, alertBox('err', e.message)); }
        runBtn.disabled = !circuit;
      };
      const tick = () => new Promise(r => setTimeout(r, 0));
      async function run() {
        if (busy || !circuit) return;
        const n = circuit.qubits, pauli = obsEl.value.trim().toUpperCase();
        if (!/^[IXYZ]+$/.test(pauli) || pauli.length !== n) { mount(out, alertBox('err', `The observable must be a Pauli string of ${n} characters from I, X, Y, Z (the last character acts on qubit 0).`)); return; }
        Object.assign(s, { p: Math.max(0, Math.min(0.05, numOf(pEl, 0.005))), readout: Math.max(0, Math.min(0.3, numOf(roEl, 0.03))), shots: clampInt(shotsEl, 100, 1e6, 4000), seed: clampInt(seedEl, 0, 2 ** 31 - 1, 1) });
        ctx.store.set('experiments.mit', s);
        const gateNoise = { name: 'depolarizing', oneQubit: s.p > 0 ? [{ channel: 'depolarizing', p: s.p }] : [], twoQubit: s.p > 0 ? [{ channel: 'depolarizing2', p: Math.min(1, 10 * s.p) }] : [] };
        const fullNoise = { ...gateNoise, readout: { p01: s.readout, p10: s.readout } };
        const started = new Date().toISOString(), t0 = performance.now();
        const record = { name: `Mitigation lab: ${pauli} on ${n} qubits`, kind: 'noise', source: 'experiments', backend: 'density', startedAt: started, seed: s.seed, shots: s.shots, qubits: n, circuit: circuit.toJSON() };
        busy = true; runBtn.disabled = true;
        mount(out, h('div', { class: 'row gap4' }, spinner(), 'Simulating the noisy circuit at each noise scale…'));
        await tick();
        try {
          const ideal = SV.expectationPauli(SV.evolve(circuit).state, n, pauli);
          const noisyValue = (c) => { const ev = DM.evolve(c, { noise: gateNoise }); return DM.expectation(ev.rho, n, { [pauli]: 1 }); };
          const z = M.zne(circuit, noisyValue, { scales: [1, 3, 5], fold: s.fold, extrapolation: s.extrapolation, asymptote: s.extrapolation === 'exponential' ? 0 : undefined });
          await tick();
          // readout mitigation on sampled counts (gate noise + readout error)
          const measured = circuit.clone(); measured.measureAll();
          const sample = (c, seed) => DM.run(c, { shots: s.shots, seed, noise: fullNoise });
          const cal = M.calibrateReadout(n, (c) => sample(c, s.seed + 101 + (c.name.endsWith('1') ? 1 : 0)));
          const raw = sample(measured, s.seed);
          const mit = M.mitigateReadout(raw.counts, cal, { method: 'least-squares' });
          const idealP = SV.probabilities(SV.evolve(circuit).state);
          const truth = DM.run(measured, { shots: 0, seed: s.seed, noise: gateNoise }).probabilities;      // gate noise only: what perfect readout would show
          const tvd = (dict, ref, scale) => { let d = 0; for (let i = 0; i < ref.length; i++) d += Math.abs((dict[bitstring(i, n)] || 0) / scale - ref[i]); return d / 2; };
          const rawTv = tvd(raw.counts, truth, s.shots), mitTv = tvd(mit.probabilities, truth, 1);
          const ms = performance.now() - t0;
          if (disposed) return;
          const improved = Math.abs(z.value - ideal) < Math.abs(z.unmitigated - ideal);
          mount(out,
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, maturity('simulated'), tag('backend: density matrix (JavaScript, exact noisy evolution)'), tag(`depolarizing p = ${s.p} (1-qubit), ${Math.min(1, 10 * s.p).toPrecision(2)} (2-qubit)`), tag(`readout error ${s.readout}`), tag(`${s.shots} shots`), tag(`seed ${s.seed}`), tag(fmtMs(ms))),
            h('div', { class: 'exp-two' },
              h('div', { class: 'card pad col', style: 'gap:10px' }, h('div', { class: 'section-title', style: 'margin:0' }, `Zero-noise extrapolation of ⟨${pauli}⟩`),
                h('div', { class: 'exp-stats' }, stat('Ideal value (no noise)', sig(ideal, 6)), stat('Noisy value', sig(z.unmitigated, 6)), stat('Mitigated value', sig(z.value, 6)),
                  stat('Error before → after', `${Math.abs(z.unmitigated - ideal).toExponential(1)} → ${Math.abs(z.value - ideal).toExponential(1)}`)),
                h('div', { style: 'overflow:auto' }, lineChart([{ name: `${z.fit.method} fit`, points: z.fit.curve.map(pt => ({ x: pt.scale, y: pt.value })) }, { name: 'measured', points: z.points.map(pt => ({ x: pt.scale, y: pt.value })), markers: true }],
                  { width: 460, height: 260, xLabel: 'Noise scale factor (gate count ÷ original)', yLabel: `⟨${pauli}⟩`, legend: true, markers: true, hlines: [{ y: ideal, label: 'ideal' }] })),
                h('div', { class: 'small muted' }, `The circuit is run with ${z.scales.map(x => x.toFixed(2)).join(', ')} times as many gates (${s.fold} folding keeps its unitary unchanged) and the values are extrapolated to zero. These expectation values are exact for the noisy state (no shot noise).`),
                alertBox(improved ? 'ok' : 'warn', improved ? 'Extrapolation moved the estimate closer to the ideal value.' : 'Extrapolation did not improve the estimate for this circuit and noise level. That happens: the chosen model does not always match how the noise actually scales.')),
              h('div', { class: 'card pad col', style: 'gap:10px' }, h('div', { class: 'section-title', style: 'margin:0' }, 'Readout mitigation of the counts'),
                h('div', { class: 'exp-stats' }, stat('Distance to true distribution, raw', sig(rawTv, 4), 'Total variation distance between the measured frequencies and the distribution a perfect readout would give'), stat('Distance, mitigated', sig(mitTv, 4)),
                  stat('Mean readout fidelity (calibrated)', sig(cal.readoutFidelity.reduce((a, b) => a + b, 0) / n, 4))),
                h('div', { class: 'small', style: 'font-weight:600' }, 'Measured counts'), h('div', { style: 'overflow:auto' }, countsChart(raw.counts, { height: 170, top: 32 })),
                h('div', { class: 'small', style: 'font-weight:600' }, 'After mitigation'), h('div', { style: 'overflow:auto' }, countsChart(mit.probabilities, { height: 170, top: 32 })),
                h('div', { class: 'small muted' }, `Two calibration circuits (all zeros, all ones) measure each qubit\u2019s error rates; the counts are then corrected by constrained least squares. The reference is the distribution with gate noise but perfect readout. Sampling noise of ${s.shots} shots remains.`))),
            table([{ label: 'Scale', num: true, render: r => r.scale.toFixed(3) }, { label: 'Gates', num: true, key: 'gates' }, { label: `⟨${pauli}⟩`, num: true, mono: true, render: r => r.value.toFixed(6) }], z.points, { compact: true }));
          void idealP;
          ctx.recordRun({ ...record, exact: false, status: 'succeeded', durationMs: ms,
            result: { observable: pauli, ideal, noisy: z.unmitigated, mitigated: z.value, scales: z.scales, values: z.values, extrapolation: z.fit.method, readout: { rawDistance: rawTv, mitigatedDistance: mitTv } },
            passport: ctx.passport({ backend: 'density matrix (JavaScript)', engine: 'js', exact: false, seed: s.seed, shots: s.shots, runtimeMs: ms, baseline: `ideal value ${ideal}`, gap: z.value - ideal,
              verdict: `Noisy ${z.unmitigated.toFixed(5)}, mitigated ${z.value.toFixed(5)}, ideal ${ideal.toFixed(5)}.`,
              notes: ['Illustrative depolarizing noise model, not calibration data of any device.', 'ZNE values are exact expectation values of the noisy state; readout mitigation uses sampled counts.'] }) });
        } catch (e) { failed(out, e, record); } finally { busy = false; runBtn.disabled = !circuit; }
      }
      const sources = [...(handed && handed.circuit ? [['__handoff__', `Circuit sent from ${handed.from || 'another page'}`]] : []), ...TEMPLATES.map(t => [t[0], t[1]])];
      panes.mitigation.append(
        h('div', { class: 'muted' }, 'Error mitigation estimates what a noisy circuit would have returned without noise. Here the noise is a simple depolarizing model applied by the exact density-matrix simulator, so the ideal value is known and every estimate can be judged against it.'),
        h('div', { class: 'card pad col', style: 'gap:10px' },
          h('div', { class: 'exp-form' },
            field('Circuit', select(sources, s.source, (v) => { s.source = v; load(); })),
            field('Observable', obsEl, 'Pauli string; last character = qubit 0'),
            field('Gate error p', pEl, '1-qubit depolarizing; 2-qubit gates get 10·p'),
            field('Readout error', roEl, 'Chance of reading a bit wrongly'),
            field('Extrapolation', select([['linear', 'Linear'], ['richardson', 'Richardson (quadratic)'], ['exponential', 'Exponential (decays to 0)']], s.extrapolation, (v) => { s.extrapolation = v; })),
            field('Folding', select([['global', 'Global (whole circuit)'], ['local', 'Local (gate by gate)']], s.fold, (v) => { s.fold = v; })),
            field('Shots', shotsEl, 'For the readout part'), field('Seed', seedEl),
            h('div', { class: 'row gap4' }, runBtn, btn('Run on IBM', { icon: 'cloud', title: 'Dispatch this mitigation circuit to real IBM hardware', onClick: async () => { if (!circuit) return; const { runOnIbmDialog } = await import('../ibm_client.js'); runOnIbmDialog(ctx, circuit.toJSON(), { shots: +shotsEl.value || 1024, name: `mitigation-${obsEl.value}` }); } }))),
          circBox),
        out);
      load();
    }

    return () => { disposed = true; if (busy) ctx.cancelCompute(); };
  },
};
