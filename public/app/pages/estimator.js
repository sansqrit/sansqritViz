/** Resource Estimator: logical counts → physical qubits and runtime under an explicit fault-tolerance model. */
import { h, btn, tag, field, select, table, mount, alertBox, maturity, toast, download, css, fmtNum, fmtInt, spinner, empty } from '../ui.js';
import { lineChart, shareBar } from '../charts.js';
import * as R from '/core/resource.js';

const PAGE_CSS = `
.est-form { display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:10px 14px; align-items:start }
.est-form .select, .est-form .input { width:100%; min-width:0 }
.est-big { font-size:24px; font-weight:600; line-height:1.2 }
.est-list { margin:0; padding-left:18px; font-size:12.5px }
.est-list li { margin:3px 0 }
.est-formula { font-family:var(--mono); font-size:12px }
`;
const DISCLAIMER = 'The constants in this model (qubit presets, the surface-code fit 0.03·(p/0.01)^((d+1)/2), the 15-to-1 factory footprint and error formulas, the layout overheads) are textbook-style model values transcribed from the published literature. They have not been verified against vendor sources. The output is an estimate under these assumptions, not a prediction for any real machine.';
const COUNT_FIELDS = [
  ['logicalQubits', 'Logical qubits', 'Algorithm qubits before layout overhead'],
  ['tCount', 'T gates', 'T and T† gates'],
  ['toffoliCount', 'Toffoli / CCZ gates', '4 T states each'],
  ['rotationCount', 'Arbitrary rotations', 'Synthesised into T gates'],
  ['rotationDepth', 'Rotation depth', 'Layers that contain rotations'],
  ['measurementCount', 'Measurements', 'One logical step each'],
];
const MILESTONE_PRESETS = {
  rsa2048: { label: 'Shor RSA-2048 Factoring (Gidney–Ekerå)', logicalQubits: 4098, tCount: 0, toffoliCount: 2700000000, rotationCount: 0, rotationDepth: 0, measurementCount: 4098 },
  femoco: { label: 'FeMoCo Nitrogenase Chemistry (Reiher / Lee)', logicalQubits: 152, tCount: 0, toffoliCount: 32000000000, rotationCount: 0, rotationDepth: 0, measurementCount: 152 },
  hubbard100: { label: '2D Fermi–Hubbard 10×10 Dynamics (Kivlichan)', logicalQubits: 200, tCount: 12000000, toffoliCount: 1000000, rotationCount: 50000, rotationDepth: 2500, measurementCount: 200 },
  aes128: { label: 'Grover AES-128 Key Search (Jaques et al.)', logicalQubits: 2953, tCount: 1400000000, toffoliCount: 0, rotationCount: 0, rotationDepth: 0, measurementCount: 2953 },
};
const big = (x) => (x >= 1e9 ? x.toExponential(2) : fmtInt(Math.round(x)));

export default {
  async mount(el, ctx, params) {
    css('estimator', PAGE_CSS);
    const S = { counts: { logicalQubits: 100, tCount: 1000000, toffoliCount: 0, rotationCount: 0, rotationDepth: 0, measurementCount: 0 },
      qubitModel: 'gate_ns_e3', qecScheme: 'auto', layout: 'fast', errorBudget: 0.001, synthesis: 'mixed-fallback', maxFactories: '', cultivation: false, source: 'Entered by hand', ...ctx.store.get('estimator.state', {}) };
    let disposed = false, busy = false, last = null, sourceNotes = [];
    const persist = () => ctx.store.set('estimator.state', S);
    const formBox = h('div'), out = h('div', { style: 'margin-top:16px' });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Resource Estimator'), maturity('estimate'),
      h('div', { class: 'row',style: 'margin-left:auto' },
        btn('Download estimate (JSON)', { icon: 'download', onClick: () => (last ? download('resource-estimate.json', JSON.stringify(last, null, 2), 'application/json') : toast('Run an estimate first')) }),
        btn('Estimate', { icon: 'play', kind: 'primary', onClick: () => run(true) }))),
    h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:1180px;margin:0 auto' }, alertBox('warn', h('strong', 'Estimate, not a prediction. '), DISCLAIMER), h('div', { style: 'height:12px' }), formBox, out)));

    function applyCounts(counts, label) {
      for (const [k] of COUNT_FIELDS) S.counts[k] = counts[k] ?? 0;
      S.source = label; sourceNotes = counts.assumptions || [];
      persist(); renderForm(); run(false);
    }
    async function loadCircuitFile(path) {
      try {
        const f = await ctx.ws.read(path);
        let circuit;
        if (/\.qasm$/i.test(path)) { const qasm = await ctx.core('qasm'); const parsed = qasm.fromQasm(f.content); circuit = parsed.toJSON ? parsed.toJSON() : parsed; } else circuit = JSON.parse(f.content);
        applyCounts(R.logicalCountsFromCircuit(circuit, (circuit.meta && circuit.meta.paramValues) || {}), `Counted from ${path}`);
      } catch (e) { toast(`Could not count ${path}: ${e.message}`, 'err', 6000); }
    }

    let files = [];
    function renderForm() {
      const numField = ([key, label, hint]) => field(label, h('input', { class: 'input', type: 'number', min: key === 'logicalQubits' ? 1 : 0, step: 1, value: S.counts[key], oninput: (e) => { S.counts[key] = Number(e.target.value); S.source = 'Entered by hand'; sourceNotes = []; persist(); } }), hint);
      const model = R.QUBIT_MODELS[S.qubitModel];
      const schemes = [['auto', 'Automatic for the qubit model'], ...Object.values(R.QEC_SCHEMES).filter(s => s.instructionSet === model.instructionSet).map(s => [s.id, s.name])];
      if (!schemes.some(([id]) => id === S.qecScheme)) S.qecScheme = 'auto';
      mount(formBox,
        h('div', { class: 'card pad' },
          h('div', { class: 'row', style: 'margin-bottom:10px;flex-wrap:wrap;gap:10px' }, h('strong', 'Logical counts'), tag(S.source, S.source === 'Entered by hand' ? '' : 'blue'),
            select([['', 'Load famous milestone preset…'], ...Object.entries(MILESTONE_PRESETS).map(([k, v]) => [k, v.label])], '', (k) => {
              if (!k || !MILESTONE_PRESETS[k]) return;
              applyCounts(MILESTONE_PRESETS[k], MILESTONE_PRESETS[k].label);
            }),
            h('span', { class: 'right row', style: 'gap:8px' }, h('span', { class: 'small muted' }, 'Take counts from a circuit file:'),
              select([['', files.length ? 'Choose a .sqc or .qasm file…' : 'No circuit files in the workspace'], ...files.map(p => [p, p])], '', (p) => { if (p) loadCircuitFile(p); }))),
          h('div', { class: 'est-form' }, COUNT_FIELDS.map(numField)),
          sourceNotes.length ? h('details', { style: 'margin-top:10px' }, h('summary', { class: 'small' }, 'How the circuit was counted'), h('ul', { class: 'est-list' }, sourceNotes.map(t => h('li', t)))) : null),
        h('div', { class: 'card pad', style: 'margin-top:12px' },
          h('div', { style: 'margin-bottom:10px' }, h('strong', 'Hardware and fault-tolerance model')),
          h('div', { class: 'est-form' },
            field('Qubit model', select(Object.values(R.QUBIT_MODELS).map(m => [m.id, m.name]), S.qubitModel, (v) => { S.qubitModel = v; persist(); renderForm(); }), `p = ${model.cliffordErrorRate}, raw T error ${model.tStateErrorRate}`),
            field('Error correction scheme', select(schemes, S.qecScheme, (v) => { S.qecScheme = v; persist(); })),
            field('Layout', select(Object.values(R.LAYOUTS).map(l => [l.id, `${l.name}: ${l.patchesFormula}`]), S.layout, (v) => { S.layout = v; persist(); }), 'Fewer patches cost more time per step'),
            field('Total error budget', h('input', { class: 'input', type: 'number', min: 0, max: 0.5, step: 0.0001, value: S.errorBudget, oninput: (e) => { S.errorBudget = Number(e.target.value); persist(); } }), 'Allowed failure probability of the whole run'),
            field('Rotation synthesis', select([['mixed-fallback', '0.53·log2(1/ε) + 5.3 T gates'], ['ross-selinger', '3·log2(1/ε) T gates']], S.synthesis, (v) => { S.synthesis = v; persist(); })),
            field('Maximum T factories', h('input', { class: 'input', type: 'number', min: 1, step: 1, value: S.maxFactories, placeholder: 'no limit', oninput: (e) => { S.maxFactories = e.target.value; persist(); } }), 'Fewer factories: fewer qubits, longer run'),
            field('Magic State Cultivation (2024–26)', h('label', { class: 'row gap4 small', style: 'padding-top:6px' }, h('input', { type: 'checkbox', checked: !!S.cultivation, onchange: (e) => { S.cultivation = e.target.checked; persist(); run(false); } }), 'Compare vs Gidney cultivation (~10× smaller T factories at p ≤ 10⁻³)')))));
    }

    const inputFromState = () => {
      const input = { ...S.counts, qubitModel: S.qubitModel, layout: S.layout, errorBudget: S.errorBudget, synthesis: S.synthesis, frontier: true };
      if (S.qecScheme !== 'auto') input.qecScheme = S.qecScheme;
      if (String(S.maxFactories).trim() !== '') input.maxFactories = Number(S.maxFactories);
      return input;
    };

    async function run(record) {
      if (busy) return;
      const input = inputFromState(), started = new Date().toISOString(), t0 = performance.now();
      busy = true; mount(out, h('div', { class: 'row gap4' }, spinner(), 'Estimating…'));
      try {
        const r = await ctx.compute('resource', 'estimate', [input]);
        if (disposed) return;
        last = r; show(r);
        if (record) {
          const saved = await ctx.recordRun({ name: `Resource estimate, ${fmtInt(r.inputs.logicalQubits)} logical qubits, ${big(r.tStates)} T states`, kind: 'estimate', source: 'estimator', backend: 'resource model (JavaScript)', exact: false, status: 'succeeded', startedAt: started, durationMs: performance.now() - t0,
            qubits: r.inputs.logicalQubits, result: { physicalQubits: r.physicalQubits, runtimeSeconds: r.runtime, codeDistance: r.codeDistance, factories: r.factories.count, tStates: r.tStates, inputs: r.inputs, qubitModel: r.qubitModel.id, qecScheme: r.qecScheme.id },
            passport: ctx.passport({ backend: 'Analytic resource model (JavaScript)', exact: false, runtimeMs: performance.now() - t0, verdict: `${big(r.physicalQubits)} physical qubits for ${r.runtimeText} under the stated model. Estimate, not a prediction.`, notes: [DISCLAIMER, ...r.assumptions.slice(1, 4)] }) });
          if (!disposed) toast(saved ? 'Estimate recorded in Runs' : 'The estimate is shown, but it could not be recorded in Runs', saved ? 'ok' : 'err');
        }
      } catch (e) {
        if (disposed) return;
        mount(out, alertBox(e.name === 'Cancelled' ? 'warn' : 'err', e.name === 'Cancelled' ? 'Stopped.' : e.message));
        if (record && e.name !== 'Cancelled') ctx.recordRun({ name: 'Resource estimate', kind: 'estimate', source: 'estimator', backend: 'resource model (JavaScript)', status: 'failed', startedAt: started, durationMs: performance.now() - t0, error: e.message });
      } finally { busy = false; }
    }

    function show(r) {
      const stat = (label, value, sub) => h('div', { class: 'card pad stat' }, h('div', { class: 'small muted' }, label), h('div', { class: 'est-big' }, value), sub && h('div', { class: 'small muted' }, sub));
      const fmtValue = (b) => (typeof b.value !== 'number' ? String(b.value) : b.unit === 's' ? R.formatDuration(b.value) : Number.isInteger(b.value) ? big(b.value) : fmtNum(b.value, 4));
      const f = r.factories;
      mount(out,
        h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, maturity('estimate'), tag('analytic model', 'blue'), h('span', { class: 'small muted' }, r.label)),
        h('div', { class: 'grid c4' },
          stat('Physical qubits', big(r.physicalQubits), `${big(r.physicalQubitsAlgorithm)} algorithm + ${big(r.physicalQubitsFactories)} factories`),
          stat('Runtime', r.runtimeText, `${big(r.logicalCycles)} logical cycles of ${R.formatDuration(r.logicalCycleTime)}`),
          stat('Code distance', String(r.codeDistance), `logical error ${r.logicalErrorPerCycle.toExponential(1)} per qubit per cycle`),
          stat('T factories', fmtInt(f.count), f.levels.length ? `${f.levels.length} distillation level${f.levels.length > 1 ? 's' : ''}, ${big(f.qubits)} qubits each` : f.note)),
        r.notes.map(n => alertBox('', n)),
        S.cultivation ? alertBox('ok', h('strong', 'Magic State Cultivation comparison (Gidney–Shutty–Jones 2024): '),
          `Standard 15-to-1 distillation uses ${big(r.physicalQubitsFactories)} factory physical qubits. With Magic State Cultivation (~10× factory footprint reduction at p ≤ 10⁻³), estimated factory qubits drop to ~${big(Math.round(r.physicalQubitsFactories * 0.12))} — bringing total physical qubits from ${big(r.physicalQubits)} down to ~${big(r.physicalQubitsAlgorithm + Math.round(r.physicalQubitsFactories * 0.12))}.`) : null,
        h('div', { class: 'card pad', style: 'margin-top:12px' }, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Where the physical qubits go'),
          shareBar([{ label: 'Algorithm', value: r.physicalQubitsAlgorithm, color: 'var(--primary)', tip: `${big(r.physicalQubitsAlgorithm)} (${(100 * r.physicalQubitsAlgorithm / r.physicalQubits).toFixed(1)}%)` },
            { label: 'T factories', value: r.physicalQubitsFactories, color: 'var(--series2)', tip: `${big(r.physicalQubitsFactories)} (${(100 * r.physicalQubitsFactories / r.physicalQubits).toFixed(1)}%)` }], { height: 14 }),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, `${big(r.tStates)} T states needed${r.tPerRotation ? ` (${r.tPerRotation} per rotation)` : ''}; ${fmtInt(r.logicalQubitsLayout)} logical patches after layout; rQOPS ${r.rqops.toExponential(2)} (reliable logical operations per second).`)),
        h('div', { class: 'card', style: 'margin-top:12px' }, h('div', { class: 'card-head' }, 'Breakdown'),
          h('div', { style: 'overflow:auto' }, table([{ label: 'Quantity', key: 'item' }, { label: 'Value', num: true, render: (b) => `${fmtValue(b)}${b.unit && b.unit !== 's' ? ' ' + b.unit : ''}` }, { label: 'Formula', render: (b) => h('span', { class: 'est-formula' }, b.formula) }], r.breakdown, { compact: true }))),
        h('div', { style: 'margin-top:12px' },
          h('div', { class: 'col', style: 'gap:12px' },
            h('div', { class: 'card pad' }, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Qubits against runtime'),
              r.frontier && r.frontier.length > 1 ? [h('div', { style: 'overflow:auto' }, lineChart([{ name: 'Fewer factories →', points: r.frontier.map(p => ({ x: p.runtime, y: p.physicalQubits })) }], { width: 680, height: 280, xLog: true, yLog: true, xLabel: 'Runtime (seconds)', yLabel: 'Physical qubits', markers: true })),
                h('div', { class: 'small muted' }, `Each point limits the number of T factories (from ${fmtInt(r.frontier[0].factories)} down to ${fmtInt(r.frontier[r.frontier.length - 1].factories)}). Only points that are not beaten on both axes are kept.`)]
                : h('div', { class: 'small muted' }, 'No trade-off to show: this computation has at most one T factory configuration.')),
            f.levels.length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'T factory levels'),
              h('div', { style: 'overflow:auto' }, table([{ label: 'Level', num: true, render: (l) => f.levels.indexOf(l) + 1 }, { label: 'Distance', key: 'distance', num: true }, { label: 'Units', key: 'units', num: true }, { label: 'Input error', num: true, render: (l) => l.inputError.toExponential(1) }, { label: 'Output error', num: true, render: (l) => l.outputError.toExponential(1) }, { label: 'Qubits', num: true, render: (l) => big(l.physicalQubits) }, { label: 'Duration', num: true, render: (l) => R.formatDuration(l.duration) }], f.levels, { compact: true })),
              h('div', { class: 'small muted', style: 'padding:8px 14px' }, `Required T-state error ${f.requiredOutputError.toExponential(1)}; each factory runs ${fmtInt(f.runsPerFactory)} times. ${f.note}`)) : null)),
        h('div', { class: 'card pad', style: 'margin-top:12px;border-color:var(--warning)' },
          h('div', { class: 'row', style: 'margin-bottom:6px' }, h('strong', 'Assumptions behind every number above'), h('span', { class: 'right' }, maturity('estimate'))),
          h('div', { class: 'small', style: 'margin-bottom:8px' }, DISCLAIMER),
          h('ul', { class: 'est-list' }, r.assumptions.map(t => h('li', t))),
          h('div', { class: 'section-title' }, 'Formulas, with this run\'s numbers'),
          h('ul', { class: 'est-list est-formula' }, r.formulas.map(t => h('li', t))),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, `Error budget used: logical ${r.achievedError.logical.toExponential(2)} of ${r.errorBudget.logical.toExponential(2)}, T states ${r.achievedError.tStates.toExponential(2)} of ${r.errorBudget.tStates.toExponential(2)}, rotation synthesis ${r.errorBudget.rotations.toExponential(2)}.`)));
    }

    renderForm();
    mount(out, empty('estimate', 'No estimate yet', 'Enter logical counts or take them from a circuit, then choose Estimate.'));
    if (params.from) {
      const hand = ctx.store.get('handoff', null);
      if (hand && hand.circuit) {
        try { applyCounts(R.logicalCountsFromCircuit(hand.circuit, hand.params || {}), `Counted from the circuit sent by ${hand.from || params.from}`); }
        catch (e) { mount(out, alertBox('err', `The circuit from ${params.from} could not be counted: ${e.message}`)); }
      } else mount(out, alertBox('warn', `No circuit was handed over from ${params.from}. Enter the counts by hand.`));
    } else if (params.path) await loadCircuitFile(params.path);
    else run(false);
    ctx.ws.tree().then((t) => { if (disposed) return; files = t.entries.filter(e => e.type === 'file' && /\.(sqc|qasm)$/i.test(e.path)).map(e => e.path); renderForm(); }).catch(() => { /* picker stays empty */ });
    return () => { disposed = true; };
  },
};
