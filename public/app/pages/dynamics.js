/** Dynamics & pulse control: Hamiltonian evolution, Trotter study, transmon pulses, optimal control. */
import { h, btn, tag, field, select, tabs, table, mount, toast, spinner, fmtNum } from '../ui.js';
import { lineChart, probabilityChart } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';

const TABS = [['evolve', 'Time evolution'], ['trotter', 'Trotter circuits'], ['pulse', 'Pulse & Rabi'], ['control', 'Optimal control']];
const SAMPLE = 'ZZ 1.0\nIX 0.8\nXI 0.8';

/** One term per line: PAULI coefficient [constant|ramp|rampdown|cos|gaussian]. */
function parseTerms(text) {
  return text.split('\n').map(s => s.trim()).filter(Boolean).map((line) => {
    const [pauli, coeff, env] = line.split(/\s+/);
    if (coeff === undefined) throw new Error(`"${line}" needs a coefficient`);
    return { pauli, coeff: Number(coeff), envelope: env ? { type: env } : undefined };
  });
}

export default {
  mount(el, ctx) {
    let tab = 'evolve', alive = true;
    const out = h('div'), body = h('div');
    const run = async (label, fn, args, view) => {
      mount(out, spinner(), h('span', { class: 'muted' }, ' ' + label));
      try { const r = await ctx.compute('dynamics', fn, args); if (alive) mount(out, view(r)); }
      catch (e) { if (alive && e.name !== 'Cancelled') { mount(out); toast(e.message, 'err', 7000); } }
    };
    const action = (label, fn) => btn(label, { icon: 'play', kind: 'primary', onClick: () => { try { fn(); } catch (e) { toast(e.message, 'err', 7000); } } });
    const series = (name, xs, ys) => ({ name, points: xs.map((x, i) => ({ x, y: ys[i] })) });
    const pulseView = (r) => [
      h('div', { class: 'row gap4' }, tag(`fidelity ${fmtNum(r.fidelity, 6)}`, 'green'), tag(`leakage ${r.leakage.toExponential(2)}`, 'orange')),
      h('h4', 'Drive (GHz) against time (ns)'), lineChart([series('I', r.pulse.map(p => p.t), r.pulse.map(p => p.ux)), series('Q', r.pulse.map(p => p.t), r.pulse.map(p => p.uy))]),
      h('h4', 'Level populations from |0⟩, by time slice'), lineChart([0, 1, 2].map(k => series(`|${k}⟩`, r.populations.map((_, i) => i), r.populations.map(p => p[k])))),
      h('div', { class: 'small muted' }, r.model)];
    const terms = h('textarea', { class: 'input pk-text' }, SAMPLE);
    const termsField = () => field('Hamiltonian: one term per line — Pauli string, coefficient, optional envelope (ramp, rampdown, cos, gaussian)', terms);

    const panels = {
      evolve() {
        const time = num(3), init = h('input', { class: 'input', placeholder: '00' }), obs = h('input', { class: 'input', value: 'IZ, ZI' });
        const g1 = num(0), gp = num(0), gu = num(0);
        const atoms = num(3), omega = num(1), delta = num(0), v = num(10);
        const fill = async () => {
          try {
            const n = +atoms.value | 0, list = await ctx.compute('dynamics', 'rydbergTerms', [{ atoms: n, omega: +omega.value, detuning: +delta.value, interaction: +v.value }]);
            terms.value = list.map(t => `${t.pauli} ${+t.coeff.toFixed(6)}`).join('\n');
            obs.value = Array.from({ length: n }, (_, q) => 'I'.repeat(n - 1 - q) + 'Z' + 'I'.repeat(q)).join(', ');
            init.value = '';
          } catch (e) { toast(e.message, 'err'); }
        };
        const preset = h('details', { style: 'margin-bottom:12px' }, h('summary', 'Neutral-atom (Rydberg) chain preset'),
          grid(field('Atoms', atoms), field('Rabi frequency Ω', omega), field('Detuning Δ', delta), field('Nearest-neighbour interaction V', v)), btn('Fill the Hamiltonian', { onClick: fill }));
        return [preset, termsField(), grid(field('Total time', time), field('Initial state (0, 1, + per qubit)', init), field('Observables', obs), field('Relaxation rate', g1), field('Dephasing rate', gp), field('Excitation rate', gu)),
          action('Evolve', () => run('Integrating…', 'evolveHamiltonian', [parseTerms(terms.value), { time: +time.value, initial: init.value.trim() || undefined, observables: obs.value.split(',').map(s => s.trim()).filter(Boolean), rates: { relaxation: +g1.value, dephasing: +gp.value, excitation: +gu.value } }], r => [
            h('div', { class: 'row gap4' }, tag(r.method, 'blue'), tag(`${r.steps} steps`), tag(`step error ≈ ${r.stepErrorEstimate.toExponential(1)}`), tag(`purity ${fmtNum(r.purity, 4)}`)),
            h('h4', 'Expectation values against time'), lineChart(r.observables.map(o => series(`⟨${o.pauli}⟩`, r.times, o.values))),
            h('h4', 'Final probabilities'), probabilityChart(r.probabilities, r.qubits)]))];
      },
      trotter() {
        const time = num(1.5), steps = num(4), order = select([['1', 'First order'], ['2', 'Second order']], '2', () => {});
        return [termsField(), grid(field('Total time', time), field('Steps for the exported circuit', steps), field('Order', order)),
          h('div', { class: 'row gap4' }, action('Compare step counts', () => run('Comparing…', 'trotterStudy', [parseTerms(terms.value), { time: +time.value }], r => [
            table([{ key: 'steps', label: 'Steps' }, { key: 'order1', label: 'First-order error', render: x => x.order1.toExponential(2) }, { key: 'gates1', label: 'Gates' }, { key: 'order2', label: 'Second-order error', render: x => x.order2.toExponential(2) }, { key: 'gates2', label: 'Gates ' }], r.rows),
            h('div', { class: 'small muted' }, `${r.metric}. Reference: ${r.reference}.`)])),
          btn('Open circuit in Composer', { icon: 'circuit', onClick: async () => { try { const c = await ctx.compute('dynamics', 'trotterCircuit', [parseTerms(terms.value), { time: +time.value, steps: Math.max(1, +steps.value | 0), order: +order.value }]); ctx.store.set('handoff', { circuit: c, params: {}, from: 'dynamics', at: Date.now() }); ctx.nav('composer', { from: 'dynamics' }); } catch (e) { toast(e.message, 'err'); } } }))];
      },
      pulse() {
        const duration = num(12), drag = num(0), alpha = num(-0.3), det = num(0), amp = h('input', { class: 'input', placeholder: 'automatic (π pulse)' });
        const target = select([['X', 'X'], ['SX', '√X']], 'X', () => {});
        return [grid(field('Duration (ns)', duration), field('Amplitude (GHz)', amp), field('DRAG coefficient', drag), field('Anharmonicity (GHz)', alpha), field('Detuning (GHz)', det), field('Target gate', target)),
          action('Simulate pulse', () => run('Simulating…', 'transmonPulse', [{ duration: +duration.value, drag: +drag.value, alpha: +alpha.value, detuning: +det.value, target: target.value, amplitude: amp.value.trim() ? +amp.value : undefined }], r => [
            ...pulseView(r), h('h4', 'Rabi sweep: population of |1⟩ against amplitude'), lineChart([series('P(1)', r.rabi.map(p => p.amplitude), r.rabi.map(p => p.p1))])]))];
      },
      control() {
        const duration = num(10), slices = num(20), alpha = num(-0.3), max = num(0.2);
        const target = select([['X', 'X'], ['Y', 'Y'], ['H', 'H'], ['SX', '√X']], 'X', () => {});
        return [grid(field('Target gate', target), field('Duration (ns)', duration), field('Time slices', slices), field('Anharmonicity (GHz)', alpha), field('Largest amplitude (GHz)', max)),
          h('div', { class: 'row gap4' }, action('Optimise pulse', () => run('Optimising…', 'optimalControl', [{ target: target.value, duration: +duration.value, slices: +slices.value | 0, alpha: +alpha.value, maxAmplitude: +max.value }], r => [
            ...pulseView(r), h('h4', 'Fidelity by iteration'), lineChart([series('fidelity', r.history.map((_, i) => i), r.history)])])),
          btn('Stop', { onClick: () => { ctx.cancelCompute(); mount(out); } }))];
      },
    };
    const render = () => { mount(out); mount(body, panels[tab]()); };
    el.append(...page('Dynamics & Pulse', tabs(TABS, tab, (id) => { tab = id; render(); }), card('Model', body, h('div', { style: 'margin-top:14px' }, out))));
    render();
    return () => { alive = false; };
  },
};
