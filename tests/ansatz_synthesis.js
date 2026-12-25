// Ansätze written straight into a machine's gates, checked against the generic circuit compiled
// the long way round — same operation, and nothing left for the compiler to do.
import assert from 'node:assert/strict';
import { hardwareEfficient, uccExcitation, h2Singles, compareWithReference, nativeOf, targetFor } from '../src/core/ansatz_synthesis.js';
import { PROPERTIES } from '../src/core/compile_stack.js';
import { evolve } from '../src/core/statevector.js';
import { transpile } from '../src/core/transpiler.js';
import { bindParams } from '../src/core/qasm.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const stateOf = (circuit, values) => {
  const bound = values ? bindParams(circuit, values) : circuit;
  return evolve(bound).state;
};

await check('a hardware-efficient ansatz comes out already in the basis and already on the edges', async () => {
  const target = targetFor('line-5');
  const built = hardwareEfficient({ target, qubits: 4, layers: 2 });
  assert.equal(built.parameters.length, 4 * 2 * 2 + 4, 'two angles per qubit per layer, and a last rotation layer');
  // the two claims the whole thing rests on, checked with the compiler's own predicates
  assert.equal(PROPERTIES['basis-translated'](built.circuit, { target }), true, 'every gate is one this machine has');
  assert.equal(PROPERTIES['routed'](built.circuit, { target }), true, 'every two-qubit gate is on an edge it has');
  assert.equal(PROPERTIES['multi-controlled-decomposed'](built.circuit, { target }), true);
  assert.match(built.note, /needs translating or routing afterwards/);
  // the layers really do alternate, so a layer is two gate-times deep rather than four
  assert.deepEqual(built.pairs, [[0, 1], [2, 3], [1, 2]]);
});

await check('and it is the same operation as the generic ansatz compiled the long way round', async () => {
  const target = targetFor('line-5');
  const qubits = 3, layers = 2;
  const angles = Array.from({ length: qubits * 2 * layers + qubits }, (_, i) => 0.3 + 0.17 * i);
  const built = hardwareEfficient({ target, qubits, layers, angles });

  // the generic version: ry/rz layers and plain cx, then translate and route it
  const generic = { qubits: target.qubits, ops: [] };
  let index = 0;
  for (let layer = 0; layer < layers; layer++) {
    for (let q = 0; q < qubits; q++) { generic.ops.push({ gate: 'ry', qubits: [q], params: [angles[index++]] }); generic.ops.push({ gate: 'rz', qubits: [q], params: [angles[index++]] }); }
    for (const [a, b] of [[0, 1], [2, 3], [1, 2]].filter(([x, y]) => x < qubits && y < qubits)) generic.ops.push({ gate: 'cx', qubits: [a, b] });
  }
  for (let q = 0; q < qubits; q++) generic.ops.push({ gate: 'ry', qubits: [q], params: [angles[index++]] });
  const compiled = transpile(generic, { target, seed: 1, level: 1 });

  const out = await compareWithReference({
    specialised: built.circuit, reference: compiled.circuit,
    qubits: target.qubits, run: async (c) => stateOf(c),
  });
  assert.equal(out.same, true, out.reading);
  assert.ok(out.specialised.twoQubit === out.reference.twoQubit, `the same number of entanglers (${out.specialised.twoQubit} vs ${out.reference.twoQubit})`);
  console.log(`     ${out.reading}`);
});

await check('an excitation lays its ladder along edges the machine has, or refuses', async () => {
  const target = targetFor('line-5');
  const built = uccExcitation({ target, pauli: 'YXZ', qubits: [0, 1, 2], angle: 0.4 });
  assert.equal(PROPERTIES['basis-translated'](built.circuit, { target }), true);
  assert.equal(PROPERTIES['routed'](built.circuit, { target }), true);
  assert.deepEqual(built.walk, [0, 1, 2]);
  assert.equal(built.cnots, 4);
  // 0–3 is not an edge of a line, and it says what to do instead of routing one in
  assert.throws(() => uccExcitation({ target, pauli: 'XY', qubits: [0, 3] }), /is not a path on .*Place the orbitals on a path/s);
  assert.throws(() => uccExcitation({ target, pauli: 'III', qubits: [0, 1, 2] }), /identities is not an excitation/);
  assert.throws(() => uccExcitation({ target, pauli: 'XY', qubits: [0] }), /letters and 1 qubits were given/);
  assert.throws(() => hardwareEfficient({ target, qubits: 4, pattern: 'ring' }), /a ring needs an edge between 0 and 3/);
});

await check('the excitation is exp(-i theta/2 P): checked against the closed form', async () => {
  const target = targetFor('line-5');
  for (const [pauli, theta] of [['YX', 0.7], ['XY', -0.4], ['ZZ', 1.1], ['XX', 0.25]]) {
    const built = uccExcitation({ target, pauli, qubits: [0, 1], angle: theta });
    // start from a state with weight everywhere so every matrix element shows up
    const start = new Float64Array(2 * (1 << target.qubits));
    for (let i = 0; i < 4; i++) { start[2 * i] = 0.5; }
    const got = evolve(built.circuit, { initial: start }).state;

    // exp(-i θ/2 P) = cos(θ/2)·I − i·sin(θ/2)·P, worked out on the four-dimensional block
    const P = { I: [[1, 0], [0, 1]], X: [[0, 1], [1, 0]], Z: [[1, 0], [0, -1]] };
    const letters = pauli.split('');
    const apply = (vec) => {
      const out = new Array(4).fill(null).map(() => ({ re: 0, im: 0 }));
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          let factor = { re: 1, im: 0 };
          for (let bit = 0; bit < 2; bit++) {
            const r = (row >> bit) & 1, k = (col >> bit) & 1;
            const letter = letters[bit];       // leftmost letter is qubits[0], which is bit 0
            let entry;
            if (letter === 'X') entry = { re: P.X[r][k], im: 0 };
            else if (letter === 'Z') entry = { re: P.Z[r][k], im: 0 };
            else if (letter === 'Y') entry = r === k ? { re: 0, im: 0 } : { re: 0, im: r === 1 ? 1 : -1 };
            else entry = { re: P.I[r][k], im: 0 };
            factor = { re: factor.re * entry.re - factor.im * entry.im, im: factor.re * entry.im + factor.im * entry.re };
          }
          out[row] = { re: out[row].re + factor.re * vec[col], im: out[row].im + factor.im * vec[col] };
        }
      }
      return out;
    };
    const vec = [0.5, 0.5, 0.5, 0.5];
    const pv = apply(vec);
    const cosHalf = Math.cos(theta / 2), sinHalf = Math.sin(theta / 2);
    let worst = 0;
    for (let i = 0; i < 4; i++) {
      const want = { re: cosHalf * vec[i] + sinHalf * pv[i].im, im: -sinHalf * pv[i].re };
      worst = Math.max(worst, Math.hypot(got[2 * i] - want.re, got[2 * i + 1] - want.im));
    }
    assert.ok(worst < 1e-9, `${pauli} at θ=${theta}: off by ${worst.toExponential(2)} from cos(θ/2)·I − i·sin(θ/2)·P`);
  }
});

await check('the H2 singles ansatz reaches the published ground energy from the Hartree-Fock state', async () => {
  const { h2Hamiltonian, estimator, exactGroundState } = await import('../src/core/variational.js');
  const hamiltonian = h2Hamiltonian(0.735);
  const exact = exactGroundState(hamiltonian);
  const energyAt = (theta) => estimator({ qubits: 2, ops: h2Singles({ target: 'line-5', angle: theta }).circuit.ops }, hamiltonian, {}).value;
  let bestEnergy = Infinity, bestAngle = 0;
  for (let step = 0; step <= 200; step++) {
    const theta = -Math.PI + (step / 200) * 2 * Math.PI;
    const energy = energyAt(theta);
    if (energy < bestEnergy) { bestEnergy = energy; bestAngle = theta; }
  }
  // then narrow it: the ansatz should reach the exact energy, not merely come near it
  let low = bestAngle - Math.PI / 200, high = bestAngle + Math.PI / 200;
  for (let round = 0; round < 80; round++) {
    const a = low + (high - low) / 3, b = high - (high - low) / 3;
    if (energyAt(a) < energyAt(b)) high = b; else low = a;
  }
  bestAngle = (low + high) / 2;
  bestEnergy = energyAt(bestAngle);
  assert.ok(Math.abs(bestEnergy - exact.energy) < 1e-9, `the exact ground energy is ${exact.energy} and this ansatz reached ${bestEnergy}`);
  console.log(`     H₂ at 0.735 Å: ${bestEnergy.toFixed(9)} Ha at θ = ${bestAngle.toFixed(4)}, against the exact ${exact.energy.toFixed(9)} Ha`);
});

await check('a basis without ry still gets an exact ry, and one without a two-qubit gate is refused', async () => {
  const ecr = targetFor('line-5-directed');
  assert.equal(nativeOf(ecr).entangler, 'ecr');
  const built = hardwareEfficient({ target: ecr, qubits: 3, layers: 1, angles: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0] });
  assert.equal(PROPERTIES['basis-translated'](built.circuit, { target: ecr }), true, 'ry became rz·√X·rz·√X·rz');
  assert.ok(built.circuit.ops.some((o) => o.gate === 'sx'));
  assert.ok(!built.circuit.ops.some((o) => o.gate === 'ry'));
  // and the rewritten ry really is an ry: compared with the library gate on two starting states
  const rewritten = hardwareEfficient({ target: ecr, qubits: 2, layers: 0, angles: [0.73, 0] });
  const onQubit0 = rewritten.circuit.ops.filter((o) => o.qubits[0] === 0);
  const out = await compareWithReference({
    specialised: { qubits: 1, ops: onQubit0, phase: rewritten.circuit.phase },
    reference: { qubits: 1, ops: [{ gate: 'ry', qubits: [0], params: [0.73] }] },
    qubits: 1, run: async (c) => evolve(c).state,
  });
  assert.equal(out.same, true, `the rewritten Ry is the library Ry: ${out.reading}`);
  assert.throws(() => hardwareEfficient({ target: 'line-5', qubits: 1 }), /at least two qubits/);
  assert.throws(() => hardwareEfficient({ target: 'line-5', qubits: 9 }), /has 5 qubits, and this asked for 9/);
});

console.log(failures ? `${failures} ansatz synthesis checks failed` : 'all 6 ansatz synthesis checks passed');
process.exitCode = failures ? 1 : 0;
