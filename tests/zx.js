/** tests/zx.js - the phase-gadget (ZX) simplifier, checked against the original every time. */
import assert from 'node:assert/strict';
import { simplify, splitBlocks, toZx, fromZx, inFragment, synthesizeLinear, ZxError } from '../src/core/zx.js';
import { evolve } from '../src/core/statevector.js';
import { rng } from '../src/core/linalg.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

await check('the fragment is the diagonal + CNOT part, and nothing is assumed about the rest', () => {
  for (const op of [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cz', qubits: [0, 1] }, { gate: 'x', qubits: [0] }, { gate: 't', qubits: [0] }, { gate: 'rz', qubits: [0], params: [0.3] }, { gate: 'swap', qubits: [0, 1] }]) {
    assert.equal(inFragment(op), true, `${op.gate} is in the fragment`);
  }
  for (const op of [{ gate: 'h', qubits: [0] }, { gate: 'ry', qubits: [0], params: [0.3] }, { gate: 'sx', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'rz', qubits: [0], params: ['theta'] }, { gate: 'x', qubits: [0], cond: { bits: [0], value: 1 } }]) {
    assert.equal(inFragment(op), false, `${op.gate} is not`);
  }
  const blocks = splitBlocks({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [1] }, { gate: 't', qubits: [1] }] });
  assert.deepEqual(blocks.map((b) => b.kind), ['fragment', 'retained', 'fragment']);
  assert.match(blocks[1].why, /Hadamard leaves the diagonal \+ CNOT fragment/);
});

await check('gadgets on the same parity fuse, and a pair that cancels disappears', () => {
  const c = {
    qubits: 3,
    ops: [
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.3] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.4] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 't', qubits: [2] }, { gate: 'tdg', qubits: [2] },
    ],
  };
  const out = simplify(c);
  assert.equal(out.verification.equal, true, out.reading);
  assert.equal(out.before, 8);
  assert.equal(out.after, 3, out.reading);
  assert.equal(out.fused, 2, 'the two rotations on the same parity became one');
  assert.equal(out.cancelled, 1, 'and T followed by T-dagger became nothing');
  const angles = out.circuit.ops.filter((o) => o.gate === 'rz').map((o) => o.params[0]);
  assert.equal(angles.length, 1);
  assert.ok(Math.abs(angles[0] - 0.7) < 1e-12, `the fused angle is 0.3 + 0.4 (got ${angles[0]})`);
  console.log(`     ${out.reading}`);
});

await check('a Hadamard is a wall: the regions either side are simplified, the Hadamard is kept', () => {
  const c = {
    qubits: 2,
    ops: [
      { gate: 't', qubits: [0] }, { gate: 't', qubits: [0] },
      { gate: 'h', qubits: [0] },
      { gate: 's', qubits: [0] }, { gate: 's', qubits: [0] }, { gate: 'z', qubits: [0] },
    ],
  };
  const out = simplify(c);
  assert.equal(out.verification.equal, true, out.reading);
  assert.equal(out.retained.length, 1);
  assert.equal(out.retained[0].gate, 'h');
  assert.ok(out.circuit.ops.some((o) => o.gate === 'h'), 'the Hadamard is still there, in its place');
  assert.ok(out.after < out.before, `${out.before} → ${out.after}`);
  // S·S·Z is the identity up to a phase, so the whole second region should vanish
  assert.equal(out.circuit.ops.filter((o) => o.gate !== 'h').length, 1, 'only the fused first region is left');
});

await check('the result is always checked, and a random fragment survives the check', () => {
  const random = rng(7);
  for (let trial = 0; trial < 12; trial++) {
    const qubits = 3 + Math.floor(random() * 2);
    const ops = [];
    for (let i = 0; i < 24; i++) {
      const pick = random();
      const a = Math.floor(random() * qubits);
      let b = Math.floor(random() * qubits);
      if (b === a) b = (a + 1) % qubits;
      if (pick < 0.35) ops.push({ gate: 'cx', qubits: [a, b] });
      else if (pick < 0.45) ops.push({ gate: 'cz', qubits: [a, b] });
      else if (pick < 0.55) ops.push({ gate: 'x', qubits: [a] });
      else if (pick < 0.65) ops.push({ gate: 'swap', qubits: [a, b] });
      else if (pick < 0.8) ops.push({ gate: 't', qubits: [a] });
      else ops.push({ gate: 'rz', qubits: [a], params: [random() * 2 - 1] });
    }
    const out = simplify({ qubits, ops });
    assert.equal(out.verification.checked, true, 'the check ran');
    assert.equal(out.verification.equal, true, `trial ${trial}: ${out.reading}`);
    // and the state itself, from |0…0⟩ through a Hadamard layer so the phases matter
    const probe = (circuit) => evolve({ qubits, ops: [...Array.from({ length: qubits }, (_, q) => ({ gate: 'h', qubits: [q] })), ...circuit.ops], phase: circuit.phase || 0 }).state;
    const want = probe({ qubits, ops }), got = probe(out.circuit);
    let worst = 0;
    for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(want[i] - got[i]));
    assert.ok(worst < 1e-10, `trial ${trial}: the state moved by ${worst.toExponential(2)}`);
  }
});

await check('the parity network comes back as CNOTs, and a non-invertible one is refused', () => {
  // a three-wire shuffle: wire 0 ends up as 0^1, wire 1 as 1^2, wire 2 as 2
  const rows = [0b011, 0b110, 0b100];
  const ops = synthesizeLinear(rows, 3);
  const zx = toZx(ops, 3);
  assert.deepEqual(Array.from(zx.mask), rows, 'the synthesised network reproduces the matrix it came from');
  assert.equal(zx.gadgets.size, 0, 'and it is pure CNOTs: no phases');
  assert.throws(() => synthesizeLinear([0b001, 0b001, 0b100], 3), ZxError);
});

await check('a block with nothing to gain is kept as written, and said to be', () => {
  const c = { qubits: 4, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 't', qubits: [3] }] };
  const out = simplify(c);
  assert.equal(out.verification.equal, true);
  assert.equal(out.after, out.before, out.reading);
  assert.equal(out.report[0].kept, 'original');
  assert.match(out.report[0].why, /no smaller/);
  assert.deepEqual(out.circuit.ops.map((o) => o.gate), ['cx', 'cx', 'cx', 't'], 'byte for byte the circuit that went in');
});

console.log(failed ? `${failed} ZX checks failed` : `all ${passed} ZX checks passed`);
process.exit(failed ? 1 : 0);
