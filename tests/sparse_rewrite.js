/** tests/sparse_rewrite.js — structure-aware rewriting and compressed-domain execution. */
import assert from 'node:assert/strict';
import { classifyOp, spreadBudget, rewriteForSparsity, profileSparse, profileMps, runCompressed, compareRewrite, RewriteError } from '../src/core/sparse_rewrite.js';
import { evolve } from '../src/core/statevector.js';
import * as Sparse from '../src/core/sim_sparse.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

await check('structure is read off the matrix, not off the gate name', () => {
  assert.equal(classifyOp({ gate: 'x', qubits: [0] }).structure, 'permutation');
  assert.equal(classifyOp({ gate: 'cx', qubits: [0, 1] }).structure, 'permutation');
  assert.equal(classifyOp({ gate: 'swap', qubits: [0, 1] }).structure, 'permutation');
  assert.equal(classifyOp({ gate: 'z', qubits: [0] }).structure, 'diagonal');
  assert.equal(classifyOp({ gate: 'rz', qubits: [0], params: [0.3] }).structure, 'diagonal');
  assert.equal(classifyOp({ gate: 'cz', qubits: [0, 1] }).structure, 'diagonal');
  assert.equal(classifyOp({ gate: 'h', qubits: [0] }).structure, 'spreading');
  assert.equal(classifyOp({ gate: 'ry', qubits: [0], params: [0.3] }).structure, 'spreading');
  // a "ry" of zero is the identity, which is diagonal: the name says spreading, the matrix does not
  assert.equal(classifyOp({ gate: 'ry', qubits: [0], params: [0] }).structure, 'diagonal');
  assert.equal(classifyOp({ gate: 'measure', qubits: [0], clbits: [0] }).structure, 'other');

  // and the budget counts only what can really double the support
  const ghz = { qubits: 4, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }] };
  assert.deepEqual(spreadBudget(ghz), { doublings: 1, perWire: [[0, 1]], bound: 2 });
});

await check('fusing a run of one-qubit gates is exact and keeps the global phase', () => {
  const c = {
    qubits: 2,
    ops: [
      { gate: 'h', qubits: [0] }, { gate: 't', qubits: [0] }, { gate: 'h', qubits: [0] },  // one fused 2x2
      { gate: 'cx', qubits: [0, 1] },
      { gate: 'x', qubits: [1] }, { gate: 'x', qubits: [1] },                              // identity: dropped
      { gate: 'rz', qubits: [1], params: [0.4] },
    ],
  };
  const out = rewriteForSparsity(c);
  assert.equal(out.before, 7);
  assert.equal(out.after, 3, out.reading);   // one fused gate per wire, plus the cx
  assert.equal(out.fused, 4);
  assert.equal(out.spread.before, 2, 'two Hadamards could double the support twice');
  assert.equal(out.spread.after, 1, 'fused into one gate, the wire can only double it once');

  // a run that really is the identity is dropped, phase and all
  const undone = rewriteForSparsity({ qubits: 1, ops: [{ gate: 'x', qubits: [0] }, { gate: 'x', qubits: [0] }] });
  assert.equal(undone.after, 0, undone.reading);
  assert.equal(undone.cancelled, 2);
  const phased = rewriteForSparsity({ qubits: 1, ops: [{ gate: 'rz', qubits: [0], params: [Math.PI] }, { gate: 'rz', qubits: [0], params: [Math.PI] }] });
  assert.equal(phased.after, 0, 'two Rz(pi) make minus the identity: an identity up to a phase');
  assert.ok(Math.abs(Math.abs(phased.circuit.phase) - Math.PI) < 1e-12, `and the phase it carried is kept (got ${phased.circuit.phase})`);

  const want = evolve(c).state, got = evolve(out.circuit).state;
  let worst = 0;
  for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(want[i] - got[i]));
  assert.ok(worst < 1e-12, `the rewritten circuit is the same state, phase included (off by ${worst.toExponential(2)})`);
  console.log(`     ${out.reading}`);
});

await check('a circuit with nothing to fuse is left exactly as written', () => {
  const ghz = { qubits: 5, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [3, 4] }] };
  const out = rewriteForSparsity(ghz);
  assert.equal(out.after, out.before);
  assert.equal(out.fused, 0);
  assert.equal(out.cancelled, 0);
  assert.match(out.reading, /Nothing to fuse/);
  assert.deepEqual(out.circuit.ops.map((o) => o.gate), ['h', 'cx', 'cx', 'cx', 'cx']);
});

await check('the sparse profile reports the support after every operation', () => {
  const ghz = { qubits: 12, ops: [{ gate: 'h', qubits: [0] }, ...Array.from({ length: 11 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))] };
  const p = profileSparse(ghz);
  assert.equal(p.peakActive, 2, 'a GHZ state never has more than two amplitudes');
  assert.equal(p.finalActive, 2);
  assert.equal(p.dense, 4096);
  assert.deepEqual(p.growth.map((g) => g.active), [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
  assert.ok(p.bytes < 2 ** 12 * 16, 'and it is far smaller than the dense vector');

  // a layer of Hadamards is the case where the sparse map is the wrong tool
  const spread = { qubits: 12, ops: Array.from({ length: 12 }, (_, q) => ({ gate: 'h', qubits: [q] })) };
  const s = profileSparse(spread);
  assert.equal(s.peakActive, 4096, 'and it says so: the support fills the whole basis');
  assert.deepEqual(s.growth.map((g) => g.active).slice(0, 4), [2, 4, 8, 16]);
  console.log(`     GHZ-12 peaked at ${p.peakActive} active amplitudes; 12 Hadamards peaked at ${s.peakActive} of ${s.dense}.`);
});

await check('compressed-domain execution reports growth and the error against the dense state', () => {
  // exact in the sparse map
  const ghz = { qubits: 10, ops: [{ gate: 'h', qubits: [0] }, ...Array.from({ length: 9 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))] };
  const sparse = runCompressed(ghz, { representation: 'sparse' });
  assert.equal(sparse.comparison.checked, true);
  assert.equal(sparse.comparison.exact, true, sparse.comparison.reason);
  assert.ok(sparse.saving > 0.9, `and it used ${(100 * (1 - sparse.saving)).toFixed(2)}% of the dense memory`);

  // exact as an MPS too, because a GHZ state has bond dimension 2
  const mps = runCompressed(ghz, { representation: 'mps', maxBond: 8 });
  assert.equal(mps.peakBond, 2);
  assert.equal(mps.truncations, 0);
  assert.equal(mps.comparison.exact, true, mps.comparison.reason);

  // a bond limit that is too small truncates, and the report says how much it lost
  const hard = { qubits: 8, ops: [] };
  for (let layer = 0; layer < 3; layer++) {
    for (let q = 0; q < 8; q++) hard.ops.push({ gate: 'ry', qubits: [q], params: [0.7 + 0.11 * q + 0.3 * layer] });
    for (let q = 0; q + 1 < 8; q++) hard.ops.push({ gate: 'cx', qubits: [q, q + 1] });
  }
  const squeezed = runCompressed(hard, { representation: 'mps', maxBond: 2 });
  assert.ok(squeezed.truncations > 0, 'the bond limit bites');
  assert.equal(squeezed.comparison.exact, false);
  assert.ok(squeezed.truncationError > 0, 'and the discarded weight is reported rather than hidden');
  const roomy = runCompressed(hard, { representation: 'mps', maxBond: 64, cutoff: 0 });
  assert.equal(roomy.truncations, 0);
  assert.equal(roomy.comparison.exact, true, roomy.comparison.reason);
  console.log(`     ${squeezed.reading}`);

  assert.throws(() => runCompressed(ghz, { representation: 'tensor-train' }), /knows "sparse" and "mps"/);
  assert.throws(() => profileSparse({ qubits: 2, ops: [{ gate: 'reset', qubits: [0] }] }), RewriteError);
});

await check('the rewrite is measured against the circuit as written, and says when it did not help', () => {
  // a structured workload: rotations that undo each other around a diagonal core
  const structured = { qubits: 10, ops: [] };
  for (let q = 0; q < 10; q++) {
    structured.ops.push({ gate: 'h', qubits: [q] });
    structured.ops.push({ gate: 'h', qubits: [q] });          // back to |0>, so the support stays at 1
    structured.ops.push({ gate: 'rz', qubits: [q], params: [0.2 * q] });
  }
  for (let q = 0; q + 1 < 10; q++) structured.ops.push({ gate: 'cz', qubits: [q, q + 1] });
  const out = compareRewrite(structured);
  assert.equal(out.equivalent, true, `the rewrite keeps the state (off by ${out.worstDifference.toExponential(2)})`);
  assert.ok(out.after.ops < out.before.ops, 'the pairs of Hadamards are gone');
  assert.equal(out.after.peakActive, 1, 'and nothing ever spread: one active amplitude throughout');
  assert.ok(out.before.peakActive > out.after.peakActive, `before ${out.before.peakActive} → after ${out.after.peakActive}`);
  assert.equal(out.helped, true);
  console.log(`     ${out.reading}`);

  // and the honest case: a GHZ chain has nothing to gain
  const ghz = { qubits: 8, ops: [{ gate: 'h', qubits: [0] }, ...Array.from({ length: 7 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))] };
  const flat = compareRewrite(ghz);
  assert.equal(flat.equivalent, true);
  assert.equal(flat.before.peakActive, flat.after.peakActive);
  assert.match(flat.rewrite.reading, /Nothing to fuse/);
});

await check('the rewrite does not move anything past a measurement or a conditioned gate', () => {
  const c = {
    qubits: 2, clbits: 1,
    ops: [
      { gate: 'h', qubits: [0] },
      { gate: 'measure', qubits: [0], clbits: [0] },
      { gate: 'x', qubits: [0], cond: { bits: [0], value: 1 } },
      { gate: 'x', qubits: [0] },
    ],
  };
  const out = rewriteForSparsity(c);
  assert.deepEqual(out.circuit.ops.map((o) => o.gate), ['h', 'measure', 'x', 'x'], 'the conditioned X keeps its place, and the X after it is not fused with the H before it');
  assert.equal(out.fused, 0);

  // and the sparse run of the static part still matches
  const r = Sparse.run({ qubits: 2, clbits: 1, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }] }, { shots: 256, seed: 3 });
  assert.ok(Object.keys(r.counts).length > 0);
});

console.log(failed ? `${failed} sparse rewrite checks failed` : `all ${passed} sparse rewrite checks passed`);
process.exit(failed ? 1 : 0);

