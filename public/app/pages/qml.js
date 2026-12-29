/** Quantum machine learning: quantum kernel SVM and variational classifier, always against classical baselines. */
import { h, btn, field, select, table, mount, alertBox, spinner, tag, fmtNum, fmtMs } from '../ui.js';
import { lineChart, heatmap } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';

export default {
  async mount(el, ctx) {
    const [qml, io] = await Promise.all([ctx.core('qml'), ctx.core('dataio')]);
    let custom = null, disposed = false;
    const out = h('div'), info = h('div', { class: 'small muted' });
    const dataset = select([['moons', 'Two moons'], ['circles', 'Circles'], ['xor', 'XOR'], ['blobs', 'Blobs'], ['file', 'My CSV file']], 'moons', (v) => { file.hidden = v !== 'file'; });
    const file = h('input', { type: 'file', accept: '.csv,.tsv', hidden: true, onchange: async () => {
      try {
        const t = io.parseText(file.files[0].name, await file.files[0].text());
        const X = t.rows.map(r => r.slice(0, -1).map(v => (v === '' ? NaN : Number(v))));
        const labels = [...new Set(t.rows.map(r => r[r.length - 1]))];
        if (labels.length !== 2) throw new Error(`the last column needs exactly 2 labels, found ${labels.length}`);
        custom = { X, y: t.rows.map(r => labels.indexOf(r[r.length - 1])) };
        info.textContent = `${X.length} rows, ${X[0].length} features, labels ${labels.join(' / ')}`;
      } catch (e) { custom = null; info.textContent = e.message; }
    } });
    const rowsN = num(60), model = select([['kernel', 'Quantum kernel SVM'], ['variational', 'Variational classifier']], 'kernel');
    const map = select([['zz', 'ZZ feature map'], ['angle', 'Angle encoding']], 'zz'), layers = num(3), epochs = num(30), seed = num(1);
    const f = (x) => fmtNum(x, 3);
    async function run() {
      mount(out, h('div', { class: 'row gap4' }, spinner(), 'Training…'));
      try {
        const data = dataset.value === 'file' ? custom : qml.makeDataset(dataset.value, +rowsN.value, +seed.value);
        if (!data) throw new Error('Choose a CSV file whose last column is the label');
        const kernel = model.value === 'kernel';
        const r = await ctx.compute('qml', kernel ? 'trainKernel' : 'trainClassifier', [data, kernel ? { map: map.value, seed: +seed.value } : { layers: +layers.value, epochs: +epochs.value, seed: +seed.value }]);
        if (disposed) return;
        const all = [{ model: r.method, trainAccuracy: r.trainAccuracy, testAccuracy: r.testAccuracy }, ...r.baselines];
        const best = Math.max(...r.baselines.map(b => b.testAccuracy));
        mount(out,
          h('div', { class: 'row gap4' }, tag(`${r.rows.train} training / ${r.rows.test} test rows`, 'blue'), h('span', { class: 'small muted' }, fmtMs(r.elapsedMs))),
          table([{ key: 'model', label: 'Model' }, { key: 'trainAccuracy', label: 'Train accuracy', render: x => f(x.trainAccuracy) }, { key: 'testAccuracy', label: 'Test accuracy', render: x => f(x.testAccuracy) }], all),
          alertBox('', r.testAccuracy > best ? 'The quantum model scored higher on this split. One small split is not evidence of an advantage.' : 'A classical baseline matches or beats the quantum model on this split.'),
          r.history ? [h('h3', 'Training loss'), lineChart([{ name: 'loss', points: r.history.map(x => ({ x: x.epoch, y: x.loss })) }])] : null,
          r.kernel ? [h('h3', 'Kernel matrix (first training rows)'), heatmap(r.kernel)] : null);
        ctx.recordRun({ name: r.method, kind: 'qml', source: 'qml', backend: 'statevector (JavaScript)', status: 'succeeded', startedAt: Date.now() - r.elapsedMs, durationMs: r.elapsedMs, result: { testAccuracy: r.testAccuracy, baselines: r.baselines } });
      } catch (e) { mount(out, alertBox('err', e.message)); }
    }
    // ── the natural gradient, neural quantum states, and learned cache admission ──
    const qngOut = h('div', { style: 'margin-top:12px' });
    const qngMetric = select([['exact', 'Exact Fubini–Study metric'], ['block', 'Block-diagonal (what a device can measure)']], 'exact');
    const qngSteps = num(40), qngRate = num(0.3);

    async function runQng() {
      mount(qngOut, h('div', { class: 'row gap4' }, spinner(), 'Descending twice: once with the metric, once without…'));
      try {
        const [Q, V] = await Promise.all([ctx.core('qng'), ctx.core('variational')]);
        const ansatz = { qubits: 2, clbits: 0, ops: [
          { gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'ry', qubits: [1], params: ['b'] }, { gate: 'cx', qubits: [0, 1] },
          { gate: 'ry', qubits: [0], params: ['c'] }, { gate: 'ry', qubits: [1], params: ['d'] }] };
        const observable = V.isingHamiltonian(2, 1.0);
        const baseline = Q.classicalBaseline(observable, 2);
        const r = Q.naturalDescent({ ansatz, observable, start: [0.1, 0.2, 0.3, 0.4], steps: +qngSteps.value || 40, rate: +qngRate.value || 0.3, metric: qngMetric.value });
        mount(qngOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`exact ground energy ${baseline.eigenvalue.toFixed(6)}`, 'blue'),
            tag(`natural: ${r.iterationsToTarget.natural ?? '—'} iterations`, 'green'),
            tag(`plain: ${r.iterationsToTarget.plain ?? '—'} iterations`, 'slate')),
          alertBox('', r.reading),
          lineChart([
            { name: 'natural gradient', points: r.natural.trace.map((y, x) => ({ x, y })) },
            { name: 'plain gradient', points: r.plain.trace.map((y, x) => ({ x, y })) },
          ]),
          table([{ key: 'what', label: 'What' }, { key: 'natural', label: 'Natural', num: true }, { key: 'plain', label: 'Plain', num: true }], [
            { what: 'Energy reached', natural: r.natural.final.toFixed(9), plain: r.plain.final.toFixed(9) },
            { what: 'Iterations to the shared target', natural: r.iterationsToTarget.natural ?? '—', plain: r.iterationsToTarget.plain ?? '—' },
            { what: 'Circuit evaluations', natural: r.natural.evaluations, plain: r.plain.evaluations },
          ], { compact: true }));
      } catch (e) { mount(qngOut, alertBox('err', e.message)); console.error('[natural gradient]', e); }
    }

    const nqsOut = h('div', { style: 'margin-top:12px' });
    const nqsSpins = num(4), nqsHidden = num(8), nqsSteps = num(80), nqsSweeps = num(150);

    async function runNqs() {
      mount(nqsOut, h('div', { class: 'row gap4' }, spinner(), 'Training the network by variational Monte Carlo…'));
      try {
        const [N, V] = await Promise.all([ctx.core('nqs'), ctx.core('variational')]);
        const spins = Math.max(2, Math.min(10, +nqsSpins.value || 4));
        const H = V.isingHamiltonian(spins, 1.0);
        const r = N.train({ hamiltonian: H, spins, hidden: +nqsHidden.value || 2 * spins, steps: +nqsSteps.value || 80, rate: 0.08, sweeps: +nqsSweeps.value || 150, seed: 5 });
        const v = N.compareWithExact(r, H);
        mount(nqsOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${r.parameters} parameters for ${r.amplitudes} amplitudes`, 'blue'),
            tag(`${Math.abs(v.sigmas).toFixed(1)} standard error(s) from exact`, Math.abs(v.sigmas) < 4 ? 'green' : 'amber'),
            tag(`overlap ${v.overlap.toFixed(4)}`, v.overlap > 0.99 ? 'green' : 'amber'),
            h('span', { class: 'small muted' }, fmtMs(r.ms))),
          alertBox('', v.reading),
          lineChart([{ name: 'sampled energy', points: r.trace.map((t) => ({ x: t.step, y: t.energy })) },
            { name: 'exact', points: r.trace.map((t) => ({ x: t.step, y: v.exact })) }]));
      } catch (e) { mount(nqsOut, alertBox('err', e.message)); console.error('[neural quantum state]', e); }
    }

    const admitOut = h('div', { style: 'margin-top:12px' });
    const admitRoom = num(32), admitRequests = num(3000);

    async function runAdmission() {
      mount(admitOut, h('div', { class: 'row gap4' }, spinner(), 'Learning on one trace, judging on another…'));
      try {
        const A = await ctx.core('cache_admission');
        const requests = Math.max(200, Math.min(20000, +admitRequests.value || 3000));
        const limit = Math.max(4, Math.min(512, +admitRoom.value || 32));
        const learned = A.trainAdmission(A.makeTrace({ requests, hot: 6, families: 4, coldShare: 0.45, seed: 1 }), { limit, passes: 4 });
        const v = A.evaluateHeldOut(learned.weights, A.makeTrace({ requests, hot: 6, families: 4, coldShare: 0.45, seed: 77 }), { limit });
        const row = (name, r) => ({ policy: name, hitRate: `${(r.hitRate * 100).toFixed(1)}%`, rebuild: `${r.rebuildMs.toFixed(1)} ms`, admitted: r.admitted, held: r.entries });
        mount(admitOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, tag(`winner: ${v.winner}`, v.winner === 'learned' ? 'green' : 'amber')),
          alertBox(v.winner === 'learned' ? 'ok' : 'warn', v.reading),
          table([{ key: 'policy', label: 'Policy' }, { key: 'hitRate', label: 'Hit rate', num: true }, { key: 'rebuild', label: 'Time rebuilding', num: true }, { key: 'admitted', label: 'Let in', num: true }, { key: 'held', label: 'Held at the end', num: true }],
            [row('learned admission', v.learned), row('admit everything (plain LRU)', v.always), row('admit nothing', v.never)], { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:12px' }, 'What the cache learned'),
          table([{ key: 'feature', label: 'Feature' }, { key: 'weight', label: 'Weight', num: true, render: (r) => r.weight.toFixed(3) }], learned.explain, { compact: true }),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, learned.reading));
      } catch (e) { mount(admitOut, alertBox('err', e.message)); console.error('[cache admission]', e); }
    }

    const bpOut = h('div', { style: 'margin-top:12px' });
    const bpMaxQ = num(6), bpSamples = num(16);
    async function runBarrenPlateau() {
      mount(bpOut, h('div', { class: 'row gap4' }, spinner(), 'Measuring gradient variance Var(∂C/∂θ) vs qubit count…'));
      try {
        const sv = await ctx.core('statevector');
        const maxQ = Math.max(3, Math.min(8, +bpMaxQ.value || 6));
        const samples = Math.max(6, Math.min(40, +bpSamples.value || 16));
        let seedVal = 1337;
        const rnd = () => { seedVal = (Math.imul(seedVal, 1664525) + 1013904223) >>> 0; return (seedVal / 4294967296) * 2 * Math.PI; };
        const rows = [];
        for (let n = 2; n <= maxQ; n++) {
          const depth = n * 2;
          const gradsLocal = [], gradsGlobal = [];
          const obsLocal = { ['I'.repeat(n - 1) + 'Z']: 1 };
          const obsGlobal = { ['Z'.repeat(n)]: 1 };
          for (let s = 0; s < samples; s++) {
            const angles = Array.from({ length: depth * n }, () => rnd());
            const evalC = (delta, obs) => {
              const ops = [];
              for (let l = 0; l < depth; l++) {
                for (let q = 0; q < n; q++) {
                  const idx = l * n + q;
                  ops.push({ gate: 'ry', qubits: [q], params: [angles[idx] + (idx === 0 ? delta : 0)] });
                }
                for (let q = 0; q + 1 < n; q++) ops.push({ gate: 'cz', qubits: [q, q + 1] });
              }
              return sv.expectation(sv.evolve({ qubits: n, clbits: 0, ops }).state, n, obs);
            };
            // Exact parameter-shift rule: ∂C/∂θ₀ = (C(θ₀+π/2) - C(θ₀-π/2)) / 2
            gradsLocal.push(0.5 * (evalC(Math.PI / 2, obsLocal) - evalC(-Math.PI / 2, obsLocal)));
            gradsGlobal.push(0.5 * (evalC(Math.PI / 2, obsGlobal) - evalC(-Math.PI / 2, obsGlobal)));
          }
          const variance = (arr) => { const m = arr.reduce((a, b) => a + b, 0) / arr.length; return arr.reduce((a, x) => a + (x - m) ** 2, 0) / arr.length; };
          rows.push({ qubits: n, localVar: variance(gradsLocal), globalVar: variance(gradsGlobal) });
        }
        mount(bpOut,
          lineChart([
            { name: 'Local cost Var(∂C/∂θ)', points: rows.map((r) => ({ x: r.qubits, y: r.localVar })) },
            { name: 'Global cost Var(∂C/∂θ)', points: rows.map((r) => ({ x: r.qubits, y: r.globalVar })) },
          ]),
          table([
            { key: 'qubits', label: 'Qubits n', num: true },
            { key: 'localVar', label: 'Local Cost Var(∂C/∂θ)', num: true, render: (r) => r.localVar.toExponential(2) },
            { key: 'globalVar', label: 'Global Cost Var(∂C/∂θ)', num: true, render: (r) => r.globalVar.toExponential(2) },
          ], rows, { compact: true }));
      } catch (e) { mount(bpOut, alertBox('err', e.message)); }
    }

    el.append(...page('Machine Learning',
      card('Data and model', grid(field('Dataset', dataset), field('Rows (generated sets)', rowsN), field('Model', model), field('Feature map (kernel)', map), field('Layers (variational)', layers), field('Epochs (variational)', epochs), field('Seed', seed)), file, info,
        h('div', { class: 'row gap4' }, btn('Train', { icon: 'play', kind: 'primary', onClick: run }), btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute() }))),
      card('Result', out),
      card('Barren Plateau Gradient-Variance Analyzer (Parameter-Shift)',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Measures exact parameter-shift gradient variance Var(∂C/∂θ) as qubit count grows for hardware-efficient circuits under local (Z₀) vs global (Z⊗…⊗Z) observables — diagnosing trainability bottlenecks before scaling up.'),
        grid(field('Max Qubits (3–8)', bpMaxQ), field('Random Initializations', bpSamples)),
        h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Run Barren Plateau Scaling', { icon: 'play', kind: 'primary', onClick: runBarrenPlateau })),
        bpOut),
      card('Quantum natural gradient',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Plain descent treats the parameters as flat space. They are not: the Fubini–Study metric says how far the state ',
          'actually moves, and dividing it out gives a step in the state\'s own units. Both runs start from the same point, ',
          'use the same step size and backtrack the same way, so the only difference is the metric. The cost in circuit ',
          'evaluations is counted too — on hardware every metric entry is a measurement.'),
        grid(field('Metric', qngMetric), field('Iterations', qngSteps), field('Step size', qngRate)),
        h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Descend both ways', { icon: 'play', kind: 'primary', onClick: runQng })),
        qngOut),
      card('Neural quantum state',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'A restricted Boltzmann machine stores the wavefunction as a function of the spins instead of one amplitude per ',
          'basis state, so the parameter count grows with the network rather than with 2ⁿ. The price is Monte Carlo: every ',
          'energy is an average over sampled configurations, with a standard error. It is trained here, then judged on a ',
          'sample it was never trained on, against exact diagonalisation.'),
        grid(field('Spins', nqsSpins), field('Hidden units', nqsHidden), field('Training steps', nqsSteps), field('Sweeps per step', nqsSweeps)),
        h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Train and compare', { icon: 'play', kind: 'primary', onClick: runNqs })),
        nqsOut),
      card('Learned cache admission',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Eviction decides what leaves a cache; admission decides what gets in. A long run of blocks that never repeat can ',
          'push out the few that do. This learns, from the cache\'s own evictions, which candidates are worth the room — then ',
          'the weights are frozen and run against admit-everything and admit-nothing on a trace the learner never saw.'),
        grid(field('Room (blocks)', admitRoom), field('Requests per trace', admitRequests)),
        h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Learn and judge', { icon: 'play', kind: 'primary', onClick: runAdmission })),
        admitOut)));
    return () => { disposed = true; };
  },
};
