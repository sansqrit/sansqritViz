/**
 * tests/matrix_engine_standalone.js — the sixteen checks an integrator runs.
 *
 *   node tests/matrix_engine_standalone.js
 *
 * Nothing here needs a server, Python, the Rust engine or a network: it is the Matrix Engine on its
 * own, called the way docs/MATRIX_ENGINE.md says to call it. Each check is one promise the guide
 * makes, so if one fails, the guide is wrong or the engine is. Every name used here is in the guide.
 */
import assert from 'node:assert/strict';
import * as M from '../src/core/matrix_engine.js';
import * as A from '../src/core/matrix_advanced.js';
import { evolve, probabilities } from '../src/core/statevector.js';
import { GATES } from '../src/core/gates.js';

const { SparseMatrix, SparseState, MatrixEngine, IR } = M;
const BELL = { qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const near = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);
const dense = (m) => Array.from(m.toDense());
const refMul = (a, b, n) => { // plain complex matrix product, interleaved real/imaginary
  const out = new Float64Array(2 * n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    const ar = a[2 * (i * n + k)], ai = a[2 * (i * n + k) + 1], br = b[2 * (k * n + j)], bi = b[2 * (k * n + j) + 1];
    out[2 * (i * n + j)] += ar * br - ai * bi; out[2 * (i * n + j) + 1] += ar * bi + ai * br;
  }
  return Array.from(out);
};

// 1 ── the one call most integrations need
test('routeRun picks a backend, says which, and says the answer is exact', () => {
  const measured = { qubits: 2, clbits: 2, ops: [...BELL.ops, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] };
  const r = A.routeRun(measured, { shots: 2000, seed: 7 });
  assert.ok(r.backend, 'the result must name the backend that ran');
  assert.equal(r.approximate, false, 'an exact run must say it is not approximate');
  assert.ok(r.reason, 'the choice of backend must come with its reason');
  const counts = r.result.counts;
  assert.deepEqual(Object.keys(counts).sort(), ['00', '11'], 'a Bell pair gives only 00 and 11');
  near(counts['00'] + counts['11'], 2000, 0);
});

// 2 ── nothing approximate happens unless it is asked for
test('a hard circuit is refused or run exactly, never quietly approximated', () => {
  // 32 qubits, non-Clifford and widely entangled: no exact method fits this in memory
  const ops = [];
  for (let i = 0; i < 32; i++) ops.push({ gate: 'h', qubits: [i] }, { gate: 't', qubits: [i] });
  for (let i = 0; i < 31; i++) ops.push({ gate: 'cx', qubits: [i, i + 1] }, { gate: 'rz', qubits: [i + 1], params: [0.37] });
  let said = null, r = null;
  try { r = A.routeRun({ qubits: 32, clbits: 0, ops }, { shots: 8 }); } catch (e) { said = e.message; }
  if (said) assert.ok(/approximate|memory|qubit|too|permitted|refus/i.test(said), `a refusal must say why: ${said}`);
  else assert.equal(r.approximate, false, 'an approximate answer may only come back when it was asked for');
});

// 3 ── the sparse runtime multiplies matrices
test('MatrixEngine multiplies two sparse matrices', () => {
  const a = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 1, 2], [1, 0, 3], [1, 1, 4]]);
  const b = SparseMatrix.fromTriplets([2, 2], [[0, 0, 5], [0, 1, 6], [1, 0, 7], [1, 1, 8]]);
  const got = new MatrixEngine().multiply(a, b);
  assert.deepEqual(got.shape, [2, 2]);
  assert.deepEqual(dense(got), refMul(dense(a), dense(b), 2));
});

// 4 ── a compiled product is a plan you can read
test('a compiled product gives the same answer and reads like algebra', () => {
  const a = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [0, 1, 2], [1, 0, 3], [1, 1, 4]]);
  const b = SparseMatrix.fromTriplets([2, 2], [[0, 0, 5], [0, 1, 6], [1, 0, 7], [1, 1, 8]]);
  const p = M.compileProduct(a, b);
  assert.deepEqual(dense(p.evaluate(a, b)), refMul(dense(a), dense(b), 2));
  assert.equal(p.formulas()['0,0'], 'A[0,0]*B[0,0] + A[0,1]*B[1,0]');
});

// 5 ── the plan depends on the shape, not on the numbers
test('the same shape with different numbers has the same fingerprint', () => {
  const shape = [[0, 0, 1], [1, 1, 2]];
  const a1 = SparseMatrix.fromTriplets([2, 2], shape), a2 = SparseMatrix.fromTriplets([2, 2], [[0, 0, 9], [1, 1, -3]]);
  const b = SparseMatrix.fromTriplets([2, 2], [[0, 1, 4], [1, 0, 5]]);
  assert.equal(M.fingerprint(M.compileProduct(a1, b)), M.fingerprint(M.compileProduct(a2, b)));
  assert.notEqual(M.fingerprint(M.compileProduct(a1, b)), M.fingerprint(M.compileProduct(SparseMatrix.fromTriplets([2, 2], [[0, 1, 1], [1, 0, 2]]), b)));
});

// 6 ── a plan that no longer fits the matrix is refused, never silently reused
test('a plan refuses a matrix of a different shape', () => {
  const a = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 2]]);
  const b = SparseMatrix.fromTriplets([2, 2], [[0, 0, 1], [1, 1, 2]]);
  const p = M.compileProduct(a, b);
  const moved = SparseMatrix.fromTriplets([2, 2], [[0, 1, 1], [1, 0, 2]]);
  assert.throws(() => p.evaluate(moved, b), M.PatternMismatchError);
});

// 7 ── one entry, explained
test('a single entry can be explained in terms of its operands', () => {
  const a = SparseMatrix.fromTriplets([3, 3], [[0, 0, 2], [0, 2, 3], [1, 1, 1]]);
  const b = SparseMatrix.fromTriplets([3, 3], [[0, 1, 4], [2, 1, 2], [1, 0, 1]]);
  const plan = M.plan(IR.product(IR.matrixRef('A', a), IR.matrixRef('B', b)));
  const e = M.explainEntry(plan, 0, 1, { A: a, B: b });
  assert.equal(e.expression, 'A[0,0]*B[0,1] + A[0,2]*B[2,1]');
  assert.deepEqual(e.value, [14, 0]);
});

// 8 ── planning the same expression twice costs nothing the second time
test('the expression cache reports a hit on the second plan', () => {
  const engine = new MatrixEngine();
  const a = SparseMatrix.fromTriplets([4, 4], [[0, 0, 1], [1, 2, 2], [3, 3, 1]]);
  const b = SparseMatrix.fromTriplets([4, 4], [[0, 1, 1], [2, 2, 3], [3, 0, 2]]);
  const expr = () => IR.product(IR.matrixRef('A', a), IR.matrixRef('B', b));
  const first = engine.plan(expr()), second = engine.plan(expr());
  assert.equal(engine.explainPlan(second).reuse.cache, 'hit');
  assert.equal(first.fingerprint(), second.fingerprint());
});

// 9 ── a gate on a few wires of a wide register
test('a local gate on a sparse state matches the gate itself', () => {
  const plan = M.compileLocalGate(6, [1], GATES.h.u([]));
  const out = M.applyGate(SparseState.basis(6), plan, GATES.h.u([]));
  const amps = [...out.entries()].map(([k, [re]]) => [Number(k), re]).sort((x, y) => x[0] - y[0]);
  assert.deepEqual(amps.map(([k]) => k), [0, 2], 'H on wire 1 touches only that wire');
  near(amps[0][1], Math.SQRT1_2); near(amps[1][1], Math.SQRT1_2);
});

// 10 ── limits are limits
test('going past a cap raises ResourceLimitExceeded rather than grinding on', () => {
  assert.throws(
    () => M.applyGate(SparseState.from(3, [[0, 1], [1, 1], [2, 1]]), M.compileLocalGate(3, [2], GATES.h.u([])), GATES.h.u([]), { caps: { maxPositions: 2 } }),
    M.ResourceLimitExceeded,
  );
});

// 11 ── a row of a matrix, written down and read back
test('SQR1 encodes a row and decodes to the same row', () => {
  const row = { columns: [0, 3, 4, 9], values: [1, [0, 1], 1, [-0.5, 0.25]], coordinateBits: 4 };
  const back = M.decodeSQR1(M.encodeSQR1(row));
  assert.deepEqual(back.columns.map(Number), row.columns, 'the same columns come back');
  // values come back as one interleaved run of real, imaginary, real, imaginary …
  assert.deepEqual([...Object.values(back.values)].map(Number), [1, 0, 0, 1, 1, 0, -0.5, 0.25]);
  assert.equal(back.coordinateBits, 4);
});

// 12 ── a whole matrix, written down and read back
test('SQCSR1 bundles a matrix and reads it back entry for entry', () => {
  const m = SparseMatrix.fromTriplets([4, 4], [[0, 0, 1], [0, 3, 2], [2, 1, -1], [3, 3, 0.5]]);
  const bundle = M.encodeSQCSR1(m);
  const back = M.decodeSQCSR1(bundle.bytes || bundle);
  const matrix = back.matrix || back;
  assert.deepEqual(matrix.shape, [4, 4]);
  assert.deepEqual(dense(matrix), dense(m));
});

// 13 ── work already done is not done again
test('a numeric session hands back the same result for the same work', () => {
  // 'always' keeps even cheap results; the default 'work_priority' only keeps work worth keeping
  const engine = new MatrixEngine(), session = engine.numericSession({ admission: 'always' });
  const a = SparseMatrix.fromTriplets([3, 3], [[0, 0, 2], [1, 1, 3], [2, 2, 4]]);
  const b = SparseMatrix.fromTriplets([3, 3], [[0, 0, 5], [1, 1, 6], [2, 2, 7]]);
  const expr = () => IR.product(IR.matrixRef('A', a), IR.matrixRef('B', b));
  const first = session.evaluate(expr(), { A: a, B: b }), second = session.evaluate(expr(), { A: a, B: b });
  assert.deepEqual(dense(second.value), dense(first.value), 'the same work gives the same answer');
  assert.equal(second.work, 0, 'the second run must do no multiplying at all');
  assert.equal(second.handle, first.handle, 'the same bound expression keeps its handle');
});

// 14 ── the sparse runtime agrees with the dense one
test('runCircuitPlain gives the same probabilities as the dense simulator', () => {
  const circuit = { qubits: 3, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [2], params: [0.7] }, { gate: 'cz', qubits: [1, 2] }] };
  const theirs = M.runCircuitPlain(circuit, { fresh: true });
  assert.equal(theirs.ok, true, 'the plain call says whether it worked');
  const mine = probabilities(evolve(circuit).state ?? evolve(circuit));
  const got = theirs.result.probabilities;
  assert.equal(got.length, mine.length, 'one probability per basis state');
  for (let i = 0; i < mine.length; i++) near(got[i], mine[i], 1e-10);
  for (const a of theirs.result.amplitudes) assert.ok(a.bitstring && a.amplitude, 'each amplitude is named by its bitstring');
});

// 15 ── the engine's own circuit path agrees too, and says what it did
test('MatrixEngine.runCircuit agrees with the dense simulator and reports its work', () => {
  const circuit = { qubits: 4, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 2] }, { gate: 't', qubits: [3] }, { gate: 'rz', qubits: [1], params: [0.3] }, { gate: 'h', qubits: [1] }] };
  const r = new MatrixEngine().runCircuit(circuit);
  const mine = probabilities(evolve(circuit).state ?? evolve(circuit));
  for (let i = 0; i < mine.length; i++) near(r.probabilities[i], mine[i], 1e-10);
  assert.equal(r.backend, 'matrix-engine', 'the run names the backend');
  assert.ok(Array.isArray(r.notes) && r.notes.length, 'the run must say in words what it did');
  assert.ok(r.notes.some((n) => /exact|approxim/i.test(n)), 'and whether the answer is exact');
  assert.ok(r.engine && Number.isFinite(r.engine.workUnits), 'and how much work it took');
});

// 16 ── the benchmark measures, it does not promise
test('the benchmark reports measured times for the run it just did', () => {
  const r = M.benchmark({ size: 32, density: 0.1, repeats: 2, seed: 3 });
  assert.equal(r.config.size, 32);
  for (const k of Object.keys(r.timings || r.results || {})) assert.ok(Number.isFinite(Object.values(r.timings || r.results)[0]), `${k} must be a measured number`);
  assert.ok(JSON.stringify(r).length > 40, 'the benchmark must say what it measured');
});

let failed = 0;
for (const [i, t] of tests.entries()) {
  try { t.fn(); console.log(`ok   ${String(i + 1).padStart(2)}  ${t.name}`); }
  catch (e) { failed++; console.log(`FAIL ${String(i + 1).padStart(2)}  ${t.name}\n       ${String(e.message).split('\n')[0]}`); }
}
console.log(failed ? `${tests.length - failed} passed, ${failed} failed` : `all ${tests.length} matrix engine checks passed`);
process.exitCode = failed ? 1 : 0;
