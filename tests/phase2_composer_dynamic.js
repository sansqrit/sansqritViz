/**
 * tests/phase2_composer_dynamic.js — Verifies Phase 2 OpenQASM 3 dynamic circuits & for-loops:
 *   1. OpenQASM 3 `for int i in [0:3]` inclusive range loop unrolling with computed index `q[i+1]`
 *   2. Step ranges `[0:2:4]` and set literals `{0, 2, 3}`
 *   3. Expressions inside loop body (`ry(i * pi / 4) q[i]`)
 *   4. Dynamic `if (c[0] == 1) { ... } else { ... }` teleportation / feed-forward
 *   5. Noisy density-matrix evolution & ZX simplification round-trip
 */
import assert from 'node:assert/strict';
import { fromQasm } from '../src/core/qasm.js';
import * as sv from '../src/core/statevector.js';
import * as dm from '../src/core/sim_density.js';
import * as zx from '../src/core/zx.js';

// 1. GHZ-5 built with OpenQASM 3 for-loop
const ghzSrc = `
OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
h q[0];
for int i in [0:3] {
  cx q[i], q[i + 1];
}
`;
const ghz = fromQasm(ghzSrc);
assert.equal(ghz.qubits, 5);
assert.equal(ghz.ops.length, 5);
assert.deepEqual(ghz.ops.slice(1).map((o) => o.qubits), [[0, 1], [1, 2], [2, 3], [3, 4]]);
const probs = sv.probabilities(sv.run(ghz, { shots: 0 }).state);
assert.ok(Math.abs(probs[0] - 0.5) < 1e-12 && Math.abs(probs[31] - 0.5) < 1e-12);

// 2. Step range & set literal + angle expression depending on loop variable
const stepSrc = `
OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
for int i in [0:2:4] {
  x q[i];
}
for uint k in {1, 3} {
  ry(k * pi / 2) q[k];
}
`;
const stepped = fromQasm(stepSrc);
assert.equal(stepped.ops.length, 5);
assert.deepEqual(stepped.ops.slice(0, 3).map((o) => [o.gate, o.qubits[0]]), [['x', 0], ['x', 2], ['x', 4]]);
assert.ok(Math.abs(stepped.ops[3].params[0] - Math.PI / 2) < 1e-12);
assert.ok(Math.abs(stepped.ops[4].params[0] - 3 * Math.PI / 2) < 1e-12);

// 3. Dynamic if/else feed-forward in QASM 3
const dynSrc = `
OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[2] c;
h q[0];
c[0] = measure q[0];
if (c[0] == 1) {
  x q[1];
} else {
  id q[1];
}
c[1] = measure q[1];
`;
const dyn = fromQasm(dynSrc);
const res = sv.run(dyn, { shots: 200, seed: 42 });
assert.equal((res.counts['01'] || 0) + (res.counts['10'] || 0), 0, 'Dynamic if/else should keep q[1] == q[0]');
assert.equal((res.counts['00'] || 0) + (res.counts['11'] || 0), 200);

// 4. Live noisy density-matrix preview decreases purity under depolarizing noise
const bell = { qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
const noisy = dm.evolve(bell, { noise: 'superconducting-like' });
const pNoisy = dm.purity(noisy.rho);
assert.ok(pNoisy < 0.999 && pNoisy > 0.5, `Expected noisy purity in (0.5, 0.999), got ${pNoisy}`);
const diagProbs = dm.diagonalProbabilities(noisy.rho);
assert.ok(Math.abs(diagProbs.reduce((a, b) => a + b, 0) - 1) < 1e-9);
const bv = dm.blochVector(noisy.rho, 2, 0);
assert.ok(Number.isFinite(bv.purity));

// 5. ZX-calculus phase-gadget simplification cancels redundant CNOT+RZ pairs
const red = { qubits: 2, clbits: 0, ops: [
  { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.4] }, { gate: 'cx', qubits: [0, 1] },
  { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [-0.4] }, { gate: 'cx', qubits: [0, 1] },
] };
const simplified = zx.simplify(red);
assert.ok(simplified.simplified);
assert.ok(simplified.verification && simplified.verification.equal);
assert.ok(simplified.circuit.ops.length < red.ops.length);

console.log('ok   Phase 2 dynamic circuits, QASM 3 for-loops, noisy preview & ZX simplification tests passed');
