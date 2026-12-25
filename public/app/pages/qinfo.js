/** Quantum information: entanglement report, tomography, shadows, channels and Pauli algebra. */
import { h, btn, field, select, table, tabs, mount, alertBox, toast, spinner, tag, fmtNum } from '../ui.js';
import { heatmap } from '../charts.js';
import { circuitPicker, card, grid, num, page } from '../pickers.js';

const TABS = [['report', 'Entanglement report'], ['tomo', 'Tomography'], ['shadows', 'Classical shadows'], ['channel', 'Channels'], ['pauli', 'Pauli algebra']];

export default {
  async mount(el, ctx) {
    const [qi, noise] = await Promise.all([ctx.core('qinfo'), ctx.core('noise')]);
    const picker = await circuitPicker(ctx);
    const circuitCard = card('Circuit', picker.el);
    const body = h('div'), out = h('div');
    let tab = 'report', disposed = false;
    const run = async (fn, args, render) => {
      mount(out, h('div', { class: 'row gap4' }, spinner(), 'Computing…'));
      try { const r = await ctx.compute('qinfo', fn, args); if (!disposed) mount(out, render(r)); }
      catch (e) { mount(out, alertBox('err', e.message)); }
    };
    const go = (label, fn) => btn(label, { icon: 'play', kind: 'primary', onClick: () => { try { fn(); } catch (e) { mount(out, alertBox('err', e.message)); } } });
    const rows = (cols, data) => table(cols.map(([key, label, render]) => ({ key, label, render })), data);
    const f = (x) => fmtNum(x, 4);

    const panels = {
      report: () => [h('p', { class: 'small muted' }, 'Entropy, concurrence, mutual information and negativity of the final state (up to 8 qubits).'),
        go('Analyse', () => run('analyzeCircuit', [picker.get()], r => [
          h('div', { class: 'row gap4' }, tag(`purity ${f(r.purity)}`, 'blue'), r.schmidt && tag(`Schmidt rank ${r.schmidt.rank}`), r.schmidt && tag(`half-cut entropy ${f(r.schmidt.entropy)} bits`)),
          rows([['qubit', 'Qubit', x => 'q' + x.qubit], ['entropy', 'Entropy (bits)', x => f(x.entropy)], ['purity', 'Purity', x => f(x.purity)]], r.single),
          r.pairs.length ? rows([['pair', 'Pair'], ['concurrence', 'Concurrence', x => f(x.concurrence)], ['mutualInformation', 'Mutual information', x => f(x.mutualInformation)], ['negativity', 'Negativity', x => f(x.negativity)]], r.pairs) : null]))],
      tomo() {
        const shots = num(2000);
        return [grid(field('Shots per setting', shots)), h('div', { class: 'row gap4' },
          go('State tomography (≤ 4 qubits)', () => run('stateTomography', [picker.get(), { shots: +shots.value }], r => {
            const d = 2 ** r.qubits, re = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => r.rho[2 * (i * d + j)]));
            return [h('div', `Fidelity with the ideal state ${f(r.fidelity)}, purity ${f(r.purity)}, ${r.settings} settings × ${r.shotsPerSetting} shots`), h('div', { class: 'small muted' }, 'Real part of the reconstructed density matrix:'), heatmap(re)];
          })),
          go('Process tomography (≤ 2 qubits)', () => run('processTomography', [picker.get(), { shots: +shots.value }], r => [h('div', `Process fidelity ${f(r.processFidelity)}`), h('div', { class: 'small muted' }, 'Pauli transfer matrix:'), heatmap(r.ptm), h('div', { class: 'small muted' }, r.note)])))];
      },
      shadows() {
        const obs = h('input', { class: 'input', value: 'ZZ, XX, YY' }), n = num(4000);
        return [grid(field('Observables (comma separated Pauli strings)', obs), field('Snapshots', n)),
          go('Estimate', () => run('classicalShadows', [picker.get(), obs.value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean), { snapshots: +n.value }], r => rows([['observable', 'Observable'], ['estimate', 'Shadow estimate', x => f(x.estimate)], ['exact', 'Exact', x => f(x.exact)]], r.estimates)))];
      },
      channel() {
        const kinds = { depolarizing: ['p'], amplitudeDamping: ['gamma'], phaseDamping: ['lambda'], bitFlip: ['p'], phaseFlip: ['p'] };
        const kind = select(Object.keys(kinds).map(k => [k, k]), 'amplitudeDamping'), p = num(0.2);
        return [grid(field('Channel', kind), field('Strength', p)), go('Show representations', () => {
          const kraus = noise[kind.value](+p.value), r = qi.channelReport(kraus);
          mount(out, h('div', { class: 'row gap4' }, tag(r.completelyPositive ? 'completely positive' : 'NOT completely positive', r.completelyPositive ? 'green' : 'orange'), tag(`trace error ${r.tracePreservingError.toExponential(1)}`), tag(`average gate fidelity ${f(r.averageGateFidelity)}`, 'blue')),
            h('div', { class: 'small' }, `Kraus operators: ${kraus.length}. Choi eigenvalues: ${r.choiEigenvalues.map(f).join(', ')}`), h('div', { class: 'small muted' }, 'Pauli transfer matrix (order I, X, Y, Z):'), heatmap(r.ptm));
        })];
      },
      pauli() {
        const a = h('input', { class: 'input', value: '{"XI": 1, "ZZ": 0.5}' }), b = h('input', { class: 'input', value: '{"IZ": 1, "XX": 1}' });
        const fmtSum = (s) => h('code', JSON.stringify(s.toObject()));
        return [grid(field('A', a), field('B', b)), go('Compute', () => {
          const A = qi.PauliSum.from(JSON.parse(a.value)), B = qi.PauliSum.from(JSON.parse(b.value));
          mount(out, rows([['name', 'Expression'], ['value', 'Result', x => fmtSum(x.value)]], [{ name: 'A + B', value: A.add(B) }, { name: 'A · B', value: A.mul(B) }, { name: '[A, B]', value: A.commutator(B) }]),
            h('div', { class: 'small', style: 'margin-top:8px' }, 'Measurement groups for A + B (qubit-wise commuting):'),
            rows([['basis', 'Setting'], ['terms', 'Terms', x => x.terms.join(', ')]], A.add(B).groups()));
        })];
      },
    };
    const render = () => { mount(out); mount(body, panels[tab]()); circuitCard.hidden = tab === 'channel' || tab === 'pauli'; };
    el.append(...page('Quantum Information', circuitCard, tabs(TABS, tab, (id) => { tab = id; render(); }), card('Analysis', body, h('div', { style: 'margin-top:14px' }, out))));
    render();
    return () => { disposed = true; };
  },
};
