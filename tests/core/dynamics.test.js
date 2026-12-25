import { suite, test, ok, close, done } from '../harness.js';
import { evolveHamiltonian, trotterStudy, trotterCircuit, transmonPulse, optimalControl } from '../../src/core/dynamics.js';
import { evolve } from '../../src/core/statevector.js';

suite('dynamics');
test('Rabi oscillation matches cos(Ωt)', () => {
  const r = evolveHamiltonian([{ pauli: 'X', coeff: 0.5 * 3 }], { time: 2 });
  r.times.forEach((t, i) => close(r.observables[0].values[i], Math.cos(3 * t), 1e-6));
  close(r.trace, 1, 1e-8);
});
test('relaxation decays as exp(-γt) and dephasing shrinks ⟨X⟩ as exp(-γt)', () => {
  const zero = [{ pauli: 'I', coeff: 0 }];
  close(evolveHamiltonian(zero, { time: 2, initial: '1', rates: { relaxation: 0.7 } }).probabilities[1], Math.exp(-1.4), 1e-6);
  const d = evolveHamiltonian(zero, { time: 2, initial: '+', rates: { dephasing: 0.4 }, observables: ['X'] });
  close(d.observables[0].values.at(-1), Math.exp(-0.8), 1e-6);
  ok(d.purity < 1, 'mixed');
});
test('open system with zero rates agrees with closed evolution', () => {
  const H = [{ pauli: 'ZZ', coeff: 1 }, { pauli: 'IX', coeff: 0.6 }, { pauli: 'YI', coeff: 0.3 }];
  const a = evolveHamiltonian(H, { time: 1.5 }), b = evolveHamiltonian(H, { time: 1.5, rates: { relaxation: 1e-12 } });
  a.probabilities.forEach((p, i) => close(p, b.probabilities[i], 1e-7));
});
test('Trotter error falls with step count and the circuit reproduces it', () => {
  const H = [{ pauli: 'ZZ', coeff: 1 }, { pauli: 'IX', coeff: 0.8 }, { pauli: 'YI', coeff: 0.5 }];
  const r = trotterStudy(H, { time: 1.2 }).rows;
  ok(r.at(-1).order1 < r[0].order1 / 50 && r.at(-1).order2 < r[0].order2 / 50, 'converges');
  ok(r[2].order2 < r[2].order1, 'second order is better');
  const exact = evolveHamiltonian(H, { time: 1.2 }).state;
  const st = evolve(trotterCircuit(H, { time: 1.2, steps: 64, order: 2 })).state;
  st.forEach((v, i) => close(v, exact[i], 1e-3));
});
test('pulse: a two-level-like transmon gives a near-perfect X, DRAG reduces leakage', () => {
  ok(transmonPulse({ duration: 40, alpha: -50, slices: 200 }).fidelity > 0.999, 'ideal limit');
  const plain = transmonPulse({ duration: 12 }), drag = transmonPulse({ duration: 12, drag: 0.5 });
  ok(drag.leakage < plain.leakage, `DRAG ${drag.leakage} vs ${plain.leakage}`);
});
test('optimal control beats the Gaussian pulse', () => {
  const g = transmonPulse({ duration: 10 }), o = optimalControl({ duration: 10, slices: 20 });
  ok(o.fidelity > 0.999 && o.fidelity > g.fidelity, `${o.fidelity} vs ${g.fidelity}`);
});
done();
