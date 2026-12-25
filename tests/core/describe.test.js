import { suite, test, ok, eq, close, done } from '../harness.js';
import { describeToCircuit, explainStep, PHRASES } from '../../src/core/describe.js';
import { evolve, probabilities } from '../../src/core/statevector.js';
import { rydbergTerms, evolveHamiltonian } from '../../src/core/dynamics.js';

const probs = (text) => { const c = describeToCircuit(text); return probabilities(evolve({ ...c, ops: c.ops.filter(o => o.gate !== 'measure') }).state); };
suite('plain-English circuits, step explanations, Rydberg preset');
test('ghz, bell and rotations give the expected states', () => {
  const g = probs('ghz on 3 qubits, then measure all');
  close(g[0], 0.5, 1e-12); close(g[7], 0.5, 1e-12);
  close(probs('make a bell pair on 0 and 1')[3], 0.5, 1e-12);
  close(probs('rotate qubit 0 about y by pi')[1], 1, 1e-12);
});
test('every listed phrase is understood after the width is set', () => { for (const p of PHRASES) ok(describeToCircuit(`ghz on 4 qubits; ${p}`).ops.length, p); });
test('unknown phrases are reported, not guessed', () => { let msg = ''; try { describeToCircuit('entangle everything nicely'); } catch (e) { msg = e.message; } ok(msg.startsWith('Not understood'), msg); });
test('step explanations separate probability and phase changes', () => {
  const c = (ops) => ({ qubits: 1, clbits: 0, ops });
  const h = { gate: 'h', qubits: [0] }, z = { gate: 'z', qubits: [0] };
  ok(explainStep(c([]), c([h]), [h]).includes('→'), 'probabilities');
  ok(explainStep(c([h]), c([h, z]), [z]).includes('only phases'), 'phase');
});
test('Rydberg blockade: two close atoms rarely both excite', () => {
  const r = evolveHamiltonian(rydbergTerms({ atoms: 2, omega: 1, detuning: 0, interaction: 50 }), { time: Math.PI / Math.SQRT2 });
  eq(r.probabilities.length, 4);
  ok(r.probabilities[3] < 0.01 && r.probabilities[1] + r.probabilities[2] > 0.95, JSON.stringify(r.probabilities));
});
done();
