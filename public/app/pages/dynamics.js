/** Dynamics & pulse control: Hamiltonian evolution, Trotter study, transmon pulses, optimal control. */
import { h, btn, tag, field, select, tabs, table, mount, toast, spinner, download, fmtNum } from '../ui.js';
import { lineChart, probabilityChart, heatmap } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';
import { simulateTwoQubitPulse, simulateRydberg2D, rabiChevronGrid } from '/core/dynamics_advanced.js';

const TABS = [['evolve', 'Time evolution'], ['trotter', 'Trotter circuits'], ['pulse', 'Pulse & Rabi'], ['pulse2q', '2Q Entangling Pulses (CR/CZ)'], ['rydberg2d', '2D Rydberg Atom Array'], ['control', 'Optimal control']];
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
          h('div', { class: 'row gap4' },
            action('Simulate pulse', () => run('Simulating…', 'transmonPulse', [{ duration: +duration.value, drag: +drag.value, alpha: +alpha.value, detuning: +det.value, target: target.value, amplitude: amp.value.trim() ? +amp.value : undefined }], r => [
              ...pulseView(r), h('h4', 'Rabi sweep: population of |1⟩ against amplitude'), lineChart([series('P(1)', r.rabi.map(p => p.amplitude), r.rabi.map(p => p.p1))])])),
            btn('Show 2D Rabi Chevron Heatmap', { icon: 'chart', onClick: () => {
              const ch = rabiChevronGrid({ omegaMhz: 10, maxDetuningMhz: 25, maxTimeUs: 0.25 });
              mount(out, h('h4', '2D Rabi Chevron: P(|1⟩) vs Detuning Δ (rows: −25 to +25 MHz) × Pulse Time t (cols: 0 to 250 ns)'),
                heatmap(ch.grid), h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Bright central fringes at Δ = 0 oscillate at Ω = 10 MHz; off-resonant fringes speed up at √(Ω² + Δ²) with reduced amplitude.'));
            } }))];
      },
      pulse2q() {
        const mode = select([['cr', 'Cross-Resonance (ZX / CNOT)'], ['cz', 'Adiabatic Flux CZ (|11⟩ ↔ |02⟩)']], 'cr');
        const dur = num(160), amp = num(0.015), alpha = num(-0.32), zz = num(0.5);
        return [
          grid(field('Entangling Gate', mode), field('Duration (ns)', dur), field('Coupling / Drive (GHz)', amp), field('Anharmonicity α (GHz)', alpha), field('Static ZZ Crosstalk (MHz)', zz)),
          action('Simulate 9-Level Two-Transmon Pulse', () => {
            const r = simulateTwoQubitPulse({ mode: mode.value, durationNs: +dur.value || 160, amplitudeGhz: +amp.value || 0.015, alphaGhz: +alpha.value || -0.32, zzCrosstalkMhz: +zz.value || 0 });
            mount(out,
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' },
                tag(`Concurrence: ${r.concurrence.toFixed(4)}`, r.concurrence > 0.7 ? 'green' : 'blue'),
                tag(`Final Leakage (|02⟩/|20⟩…): ${r.finalLeakage.toExponential(2)}`, r.finalLeakage < 0.02 ? 'green' : 'orange'),
                btn('Download QASM 3 defcal', { icon: 'download', sm: true, onClick: () => download(`${r.mode}_pulse.qasm`, r.defcal, 'text/plain') })),
              h('h4', 'Computational Basis Populations vs Time (ns)'),
              lineChart([series('|00⟩', r.times, r.pop00), series('|01⟩', r.times, r.pop01), series('|10⟩', r.times, r.pop10), series('|11⟩', r.times, r.pop11)]),
              h('h4', 'Non-Computational Leakage Probability'),
              lineChart([series('Leakage', r.times, r.leakageTrace)]),
              h('details', {}, h('summary', { class: 'small muted' }, 'Generated OpenQASM 3 defcal calibration'), h('pre', { class: 'mono small' }, r.defcal)));
          }),
        ];
      },
      rydberg2d() {
        const coords = h('textarea', { class: 'input mono small', style: 'min-height:110px' }, '0.0, 0.0\n5.5, 0.0\n2.75, 4.76\n8.25, 4.76\n5.5, 9.52');
        const omega = num(2.5), det = num(1.5), dur = num(2.0);
        return [
          field('2D Atom Coordinates in µm (one "x, y" per line, 2–8 Rb-87 atoms)', coords),
          grid(field('Rabi Frequency Ω (MHz)', omega), field('Detuning Δ (MHz)', det), field('Pulse Duration (µs)', dur)),
          action('Evolve 2D Rydberg Blockade Dynamics', () => {
            const atoms = coords.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [x, y] = l.split(/[,\s]+/).map(Number); return { x: x || 0, y: y || 0 }; });
            const r = simulateRydberg2D({ atoms, omegaMhz: +omega.value || 2.5, detuningMhz: +det.value, durationUs: +dur.value || 2.0 });
            const W = 440, H = 260, pad = 34;
            const xs = r.atoms.map((a) => a.x), ys = r.atoms.map((a) => a.y);
            const minX = Math.min(...xs) - 2, maxX = Math.max(...xs) + 2, minY = Math.min(...ys) - 2, maxY = Math.max(...ys) + 2;
            const span = Math.max(maxX - minX, maxY - minY, 6);
            const sx = (x) => pad + ((x - minX) / span) * (W - 2 * pad);
            const sy = (y) => H - pad - ((y - minY) / span) * (H - 2 * pad);
            const edgesSvg = r.blockadeEdges.map(([i, j]) => `<line x1="${sx(r.atoms[i].x)}" y1="${sy(r.atoms[i].y)}" x2="${sx(r.atoms[j].x)}" y2="${sy(r.atoms[j].y)}" stroke="#dc2626" stroke-width="2" stroke-dasharray="4 3" />`).join('');
            const atomsSvg = r.atoms.map((a, i) => `<g><circle cx="${sx(a.x)}" cy="${sy(a.y)}" r="12" fill="rgba(37,99,235,${(0.15 + 0.85 * r.siteProb[i]).toFixed(2)})" stroke="#1d4ed8" stroke-width="2" /><text x="${sx(a.x)}" y="${sy(a.y) + 4}" text-anchor="middle" font-size="10" fill="var(--text)">${i}</text></g>`).join('');
            mount(out,
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' },
                tag(`${r.n} Rb-87 atoms`, 'blue'),
                tag(`Blockade radius R_b = ${r.blockadeRadiusUm.toFixed(2)} µm`, 'green'),
                tag(`${r.blockadeEdges.length} blockaded pairs`, 'orange')),
              h('div', { html: `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:460px;border:1px solid var(--border);border-radius:8px;background:var(--bg)">${edgesSvg}${atomsSvg}</svg>` }),
              h('div', { class: 'small muted', style: 'margin:6px 0' }, 'Red dashed links connect pairs within the Rydberg blockade radius R_b (simultaneous excitation strongly suppressed). Atom shading = final Rydberg probability P(|r⟩).'),
              lineChart([series('Mean Rydberg Density', r.times, r.avgRydberg), series('Blockade Violation P', r.times, r.blockadeViolation)]),
              table([{ key: 'state', label: 'Bitstring (1 = Rydberg)' }, { key: 'probability', label: 'Probability', render: (x) => `${(x.probability * 100).toFixed(2)}%` }], r.topStates, { compact: true }));
          }),
        ];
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
