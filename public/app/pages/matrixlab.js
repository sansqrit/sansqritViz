/** Matrix Lab: the advanced Matrix Engine features, run in the compute worker. */
import { h, btn, field, select, table, tabs, mount, alertBox, toast, spinner, tag, fmtMs, fmtInt, fmtNum } from '../ui.js';
import { countsChart } from '../charts.js';
import { gpuCompare } from '../webgpu.js';
import { circuitPicker, card, grid, num, page } from '../pickers.js';

const TABS = [['route', 'Auto route'], ['fuse', 'Gate fusion'], ['noise', 'Noise, dynamic & pruning'], ['exact', 'Exact & diagrams'], ['grad', 'Gradients'], ['fill', 'Fill-in benchmark'], ['chain', 'Chain order'], ['cut', 'Circuit cutting'], ['prop', 'Pauli propagation'], ['track', 'Error tracking'], ['gpu', 'GPU'], ['recipe', 'Recipes & storage']];

export default {
  async mount(el, ctx) {
    const picker = await circuitPicker(ctx);
    const body = h('div'), out = h('div');
    let tab = 'route', disposed = false;
    const call = (fn, args, mod = 'matrix_advanced') => ctx.compute(mod, fn, args);
    const run = async (label, job, render) => {
      mount(out, h('div', { class: 'row gap4' }, spinner(), label));
      try { const r = await job(); if (!disposed) mount(out, render(r)); }
      catch (e) {
        const attempts = e.data && e.data.estimate && e.data.estimate.attempts;
        mount(out, alertBox('err', e.message, attempts && h('ul', attempts.map(a => h('li', `${a.backend}: ${a.error || 'ran'}`)))));
      }
    };
    const action = (label, fn) => btn(label, { icon: 'play', kind: 'primary', onClick: () => { try { fn(); } catch (e) { toast(e.message, 'err'); } } });
    const stop = btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute() });
    const rows = (cols, data) => table(cols.map(([key, label, render]) => ({ key, label, render })), data);
    const notes = (list) => (list || []).map(n => h('div', { class: 'small muted', style: 'margin-top:6px' }, n));
    const counts = (c) => (c && Object.keys(c).length ? countsChart(c) : h('div', { class: 'small muted' }, 'No measurements in this circuit, so there are no counts.'));

    const panels = {
      route() {
        const shots = num(1024), approx = h('input', { type: 'checkbox' });
        return [h('p', { class: 'small muted' }, 'Tries exact backends in order and reports which one ran and why the others did not.'),
          grid(field('Shots', shots), h('label', { class: 'row gap4' }, approx, 'Allow approximate (MPS)')),
          action('Run', () => { const c = picker.get(); run('Routing…', () => call('routeRun', [c, { shots: +shots.value, allowApproximate: approx.checked }]), r => [
            h('div', { class: 'row gap4' }, 'Backend used:', tag(r.backend, r.approximate ? 'orange' : 'green'), h('span', { class: 'small muted' }, `${r.reason}; ${fmtMs(r.elapsedMs)}`)),
            rows([['backend', 'Tried'], ['error', 'Outcome', (x) => x.error || 'ran']], r.attempts), counts(r.result.counts), notes(r.result.notes)]); }), stop];
      },
      fuse() {
        const w = select([2, 3, 4, 5].map(k => [String(k), `${k} wires`]), '3');
        return [grid(field('Largest fused block', w)), action('Compare', () => { const c = picker.get(); run('Fusing…', () => call('compareFusion', [c, { maxWires: +w.value }]), r => [
          rows([['name', 'Version'], ['gates', 'Gates'], ['workUnits', 'Multiply-adds'], ['elapsedMs', 'Time', x => fmtMs(x.elapsedMs)]], [{ name: 'Original', ...r.original }, { name: 'Fused', ...r.fused }]),
          h('div', { class: 'small' }, `Largest amplitude difference: ${r.maxAmplitudeDifference.toExponential(2)}`), notes([r.note])]); })];
      },
      noise() {
        const shots = num(500), p = num(0.01), ro = num(0.01), th = num(0.001);
        return [grid(field('Shots', shots), field('Depolarising error per gate', p), field('Readout error', ro), field('Pruning threshold', th)),
          h('div', { class: 'row gap4' },
            action('Run noisy trajectories', () => { const c = picker.get(); const noise = { oneQubit: [{ channel: 'depolarizing', p: +p.value }], twoQubit: [{ channel: 'depolarizing', p: +p.value }], readout: { p01: +ro.value, p10: +ro.value } };
              run('Sampling…', () => call('runSparseTrajectories', [c, { shots: +shots.value, noise }]), r => [h('div', { class: 'small' }, `${r.backend}, ${r.shots} shots, peak support ${fmtInt(r.peakSupport)}, ${fmtMs(r.elapsedMs)}`), counts(r.counts), notes(r.notes)]); }),
            action('Run pruned (approximate)', () => { const c = picker.get(); run('Pruning…', () => call('runPruned', [c, { threshold: +th.value }]), r => [
              alertBox(r.approximate ? 'warn' : 'ok', r.notes[0]),
              h('div', { class: 'small' }, `Support ${fmtInt(r.support)} (peak ${fmtInt(r.peakSupport)}), fidelity estimate ${fmtNum(r.fidelityEstimate, 6)}`),
              rows([['bitstring', 'State'], ['probability', 'Probability', x => fmtNum(x.probability, 6)]], r.amplitudes.slice(0, 20))]); }))];
      },
      exact() {
        return [h('p', { class: 'small muted' }, 'Exact arithmetic works for Clifford+T circuits. The decision diagram works for any static circuit and stays small when the state has structure.'),
          h('div', { class: 'row gap4' },
            action('Exact amplitudes', () => { const c = picker.get(); run('Computing exactly…', () => call('runExact', [c]), r => [
              alertBox(r.normExactlyOne ? 'ok' : 'warn', r.normExactlyOne ? 'Total probability is exactly 1.' : 'Total probability is not 1.'),
              h('div', { class: 'small' }, `${fmtInt(r.support)} non-zero amplitudes, ${fmtMs(r.elapsedMs)}`),
              rows([['bitstring', 'State'], ['exact', 'Exact amplitude'], ['probabilityExact', 'Exact probability'], ['probability', '≈', x => fmtNum(x.probability, 6)]], r.amplitudes.slice(0, 40))]); }),
            action('Decision diagram', () => { const c = picker.get(); run('Building diagram…', () => call('runDecisionDiagram', [c, { shots: 1024 }]), r => [
              h('div', { class: 'row gap4' }, tag(`${fmtInt(r.nodes)} nodes`, 'blue'), h('span', { class: 'small' }, `instead of ${r.denseAmplitudes} dense amplitudes; norm ${fmtNum(r.norm, 6)}; ${fmtMs(r.elapsedMs)}`)),
              counts(r.counts)]); }))];
      },
      grad() {
        const obs = h('input', { class: 'input', value: '', placeholder: 'e.g. {"ZZ": 1, "XI": 0.5}' });
        const vals = h('input', { class: 'input', value: '{}', placeholder: '{"theta": 0.4}' });
        const sample = btn('Load a sample parameterised circuit', { onClick: () => { picker.set({ name: 'ansatz', qubits: 2, clbits: 0, ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'ry', qubits: [1], params: ['b'] }, { gate: 'cx', qubits: [0, 1] }] }, 'Sample'); obs.value = '{"ZZ": 1, "XX": 1}'; vals.value = '{"a": 0.4, "b": 0.9}'; } });
        return [grid(field('Observable (Pauli sum, leftmost = highest qubit)', obs), field('Parameter values', vals)), h('div', { class: 'row gap4' }, sample, action('Value and gradient', () => {
          if (!obs.value.trim()) throw new Error('Enter an observable, or load the sample circuit.');
          const c = picker.get(), o = JSON.parse(obs.value), v = JSON.parse(vals.value || '{}');
          run('Differentiating…', () => call('gradient', [c, o, v]), r => [h('div', `⟨H⟩ = ${fmtNum(r.value, 6)}`), h('div', { class: 'small muted' }, `${r.method}, ${r.evaluations} shifted evaluations, ${r.plansReused} plan reuses`),
            rows([['name', 'Parameter'], ['g', '∂⟨H⟩', x => fmtNum(x.g, 6)]], Object.entries(r.gradient).map(([name, g]) => ({ name, g })))]);
        }))];
      },
      fill() {
        return [h('p', { class: 'small muted' }, 'Includes adversarial circuits that destroy sparsity, so the cases where the dense backend wins are shown too.'),
          action('Run benchmark', () => run('Benchmarking…', () => call('fillInBenchmark', [{ widths: [4, 8, 12, 16] }]), r => [rows([['family', 'Circuit'], ['qubits', 'Qubits'], ['support', 'Non-zeros', x => (x.support === null ? 'refused' : fmtInt(x.support))], ['sparseMs', 'Sparse', x => (x.sparseMs === null ? x.refused : fmtMs(x.sparseMs))], ['denseMs', 'Dense', x => (x.denseMs === null ? '—' : fmtMs(x.denseMs))], ['winner', 'Faster', x => tag(x.winner, x.winner === 'sparse' ? 'green' : 'orange')]], r.rows), notes([r.note])])), stop];
      },
      chain() {
        const dims = h('input', { class: 'input', value: '256, 8, 256, 4, 256' }), density = num(0.2);
        return [grid(field('Dimensions of the chain', dims, 'n+1 numbers for n matrices'), field('Density', density)), action('Plan and multiply', () => {
          const d = dims.value.split(',').map(Number).filter(x => x > 0);
          if (d.length < 3 || d.some(x => x > 1024 || !Number.isInteger(x))) throw new Error('Give 3 or more whole numbers up to 1024');
          run('Multiplying…', () => call('chainDemo', [d, +density.value]), r => [h('div', ['Chosen order: ', h('b', r.order)]),
            rows([['name', 'Order'], ['terms', 'Estimated multiply-adds', x => fmtInt(Math.round(x.terms))], ['ms', 'Measured', x => fmtMs(x.ms)]], [{ name: 'Chosen', terms: r.estimatedTerms, ms: r.measuredMs.chosen }, { name: 'Left to right', terms: r.leftToRightTerms, ms: r.measuredMs.leftToRight }]),
            h('div', { class: 'small' }, `Largest difference between the two products: ${r.maxAbsError.toExponential(2)}`), notes([r.note])]);
        })];
      },
      cut() {
        const split = h('input', { class: 'input', type: 'number', placeholder: 'automatic' });
        return [h('p', { class: 'small muted' }, 'Splits the register in two and sums over the paths through the crossing gates. Exact, and classical: it is not the wire cutting used to run on several devices.'),
          grid(field('Qubits in the lower half', split)), action('Cut and simulate', () => { const c = picker.get(); run('Summing paths…', () => call('cutSimulate', [c, { split: +split.value || undefined }], 'cutting'), r => [
            h('div', { class: 'row gap4' }, tag(`halves ${r.fragments.join(' + ')}`, 'blue'), tag(`${r.crossingGates} crossing gates`), tag(`${fmtInt(r.paths)} paths`), tag(`${fmtInt(r.cost.pathAmplitudes)} amplitudes processed vs ${fmtInt(r.cost.denseAmplitudes)} dense`)),
            r.complete ? null : h('div', { class: 'small muted' }, `Only |0…0⟩ and |1…1⟩ were computed; total probability shown: ${fmtNum(r.totalProbability, 6)}.`),
            rows([['bitstring', 'State'], ['re', 'Real', x => fmtNum(x.re, 6)], ['im', 'Imaginary', x => fmtNum(x.im, 6)], ['p', 'Probability', x => fmtNum(x.p, 6)]], r.amplitudes.filter(a => a.p > 1e-12).slice(0, 40))]); }), stop];
      },
      prop() {
        const obs = h('input', { class: 'input', value: 'Z0', placeholder: 'Z0 Z5, or a full Pauli string' }), cut = num(0), weight = h('input', { class: 'input', type: 'number', placeholder: 'no limit' });
        return [h('p', { class: 'small muted' }, 'Pushes the observable backwards through the circuit. It scales to many qubits when the number of Pauli terms stays small; truncation reports a bound on the error.'),
          grid(field('Observable', obs), field('Drop terms smaller than', cut), field('Largest Pauli weight', weight)),
          action('Propagate', () => { const c = picker.get(); run('Propagating…', () => call('pauliPropagate', [c, { [obs.value]: 1 }, { threshold: +cut.value || 0, maxWeight: weight.value ? +weight.value : undefined }], 'cutting'), r => [
            h('div', ['Expectation value on |0…0⟩ input: ', h('b', fmtNum(r.value, 8))]),
            h('div', { class: 'row gap4' }, tag(r.exact ? 'exact' : `error ≤ ${r.errorBound.toExponential(2)}`, r.exact ? 'green' : 'orange'), tag(`${fmtInt(r.peakTerms)} terms at peak`), tag(`${r.qubits} qubits`))]); }), stop];
      },
      track() {
        const qubit = num(0), after = num(0), pauli = select([['X', 'X (bit flip)'], ['Z', 'Z (phase flip)'], ['Y', 'Y']], 'X', () => {});
        return [h('p', { class: 'small muted' }, 'Inject a Pauli error part way through and follow how the remaining gates move and spread it. Pauli strings read highest qubit first.'),
          grid(field('Qubit', qubit), field('Error', pauli), field('After how many gates', after)),
          action('Track error', () => { const c = picker.get(); run('Tracking…', () => call('trackError', [c, { qubit: +qubit.value | 0, pauli: pauli.value, after: +after.value | 0 }], 'cutting'), r => rows(
            [['after', 'Gates done'], ['gate', 'Gate'], ['terms', 'Error is now', x => h('code', x.terms.slice(0, 6).map(t => `${Math.abs(t.coeff - 1) < 1e-9 ? '' : Math.abs(t.coeff + 1) < 1e-9 ? '−' : t.coeff.toFixed(3) + ' '}${t.pauli}`).join(' + ') + (x.terms.length > 6 ? ' + …' : ''))], ['w', 'Largest weight', x => Math.max(...x.terms.map(t => t.weight))]], r.steps)); })];
      },
      gpu() {
        const width = num(18), layers = num(8);
        return [h('p', { class: 'small muted' }, 'Runs the same state vector on your graphics processor (WebGPU, single precision) and on the CPU, then compares them. Results from the GPU are approximate to about 1e-6.'),
          grid(field('Qubits of the test circuit (2–22)', width), field('Layers', layers)),
          action('Compare GPU and CPU', () => run('Running on both…', () => gpuCompare({ qubits: +width.value | 0, layers: +layers.value | 0 }), r => [
            h('div', { class: 'row gap4' }, tag(r.adapter, 'blue'), tag(`${r.qubits} qubits, ${fmtInt(r.gates)} gates`), tag(`ran on the ${r.backend === 'gpu' ? 'GPU' : 'CPU'}`, r.backend === 'gpu' ? 'green' : 'amber')),
            r.backend === 'cpu' ? alertBox('warn', r.reading) : null,
            r.transfer ? rows([['part', 'Part of the GPU path'], ['ms', 'Time', x => fmtMs(x.ms)], ['bytes', 'Bytes moved', x => (x.bytes === null ? '–' : `${(x.bytes / 1024).toFixed(1)} KiB`)]], [
              { part: 'Uploading the state and the gate blocks', ms: r.transfer.uploadMs, bytes: r.transfer.uploadBytes },
              { part: `Computing (${fmtInt(r.transfer.dispatches)} dispatches)`, ms: r.transfer.computeMs, bytes: null },
              { part: 'Reading the state back', ms: r.transfer.readbackMs, bytes: r.transfer.readbackBytes },
            ]) : null,
            r.transfer ? h('div', { class: 'small muted' }, `Moving data was ${(100 * r.transfer.transferShare).toFixed(0)}% of the GPU path. ${r.parity.reading}`) : null,
            rows([['where', 'Where'], ['ms', 'Time', x => fmtMs(x.ms)], ['precision', 'Precision']], [{ where: 'GPU (WebGPU)', ms: r.gpuMs, precision: 'single' }, { where: 'CPU (JavaScript)', ms: r.cpuMs, precision: 'double' }]),
            h('div', { class: 'small' }, `Largest amplitude difference: ${r.maxError.toExponential(2)}. ${Math.abs(r.gpuMs - r.cpuMs) < 0.1 * r.cpuMs ? 'Both took about the same time here.' : r.gpuMs < r.cpuMs ? 'The GPU was faster here.' : 'The CPU was faster here.'}`)]))];
      },
      recipe() {
        const token = h('textarea', { class: 'input pk-text', placeholder: 'A recipe token appears here, or paste one and press Open' });
        const list = h('div');
        const refresh = async () => {
          const r = await ctx.api.get('/api/v4/store');
          mount(list, r.items.length ? rows([['label', 'Name'], ['kind', 'Kind'], ['savedAt', 'Saved', x => new Date(x.savedAt).toLocaleString()], ['id', 'Content hash', x => h('code', x.id.slice(0, 16))], ['o', '', x => btn('Load', { onClick: async () => { const e = await ctx.api.get('/api/v4/store/' + x.id); picker.set(e.value, 'From storage'); toast('Loaded', 'ok'); } })]], r.items) : h('div', { class: 'small muted' }, 'Nothing stored yet.'));
        };
        refresh().catch(e => toast(e.message, 'err'));
        return [h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
          action('Make token', () => { const c = picker.get(); call('recipeToken', [c]).then(t => { token.value = t; }).catch(e => toast(e.message, 'err')); }),
          btn('Open token', { onClick: () => call('openRecipe', [token.value]).then(c => { picker.set(c, 'From recipe token'); toast('Recipe verified and loaded', 'ok'); }).catch(e => toast(e.message, 'err')) }),
          btn('Save circuit to storage', { onClick: async () => { try { const c = picker.get(); const r = await ctx.api.post('/api/v4/store', { value: c, label: c.name, kind: 'circuit' }); toast(r.existed ? 'Already stored (same content)' : 'Saved', 'ok'); refresh(); } catch (e) { toast(e.message, 'err'); } } })),
          token, h('div', { class: 'small muted', style: 'margin:6px 0 12px' }, 'A token describes how to regenerate a computation. It is a reference, not compression.'), list];
      },
    };
    const render = () => { mount(out); mount(body, panels[tab]()); };
    const bar = tabs(TABS, tab, (id) => { tab = id; render(); });
    el.append(...page('Matrix Lab', card('Circuit', picker.el), bar, card('Analysis', body, h('div', { style: 'margin-top:14px' }, out))));
    render();
    return () => { disposed = true; };
  },
};
