import { suite, test, ok, eq, close, throws, done } from '../harness.js';
import { Circuit } from '../../src/core/circuit.js';
import * as SV from '../../src/core/statevector.js';
import { SparseMatrix } from '../../src/core/matrix_engine.js';
import * as A from '../../src/core/matrix_advanced.js';
import { rng } from '../../src/core/linalg.js';

function randomCircuit(n, depth, seed, gates = ['h', 'x', 't', 's', 'rx', 'ry', 'rz', 'cx', 'cz', 'swap', 'ccx', 'crz', 'rzz']) {
  const r = rng(seed), c = new Circuit(n, 0, 'rnd');
  const pick = () => Math.floor(r() * n);
  for (let i = 0; i < depth; i++) {
    const g = gates[Math.floor(r() * gates.length)];
    const k = g === 'ccx' ? 3 : ['cx', 'cz', 'swap', 'crz', 'rzz', 'cy'].includes(g) ? 2 : 1;
    const q = []; while (q.length < k) { const x = pick(); if (!q.includes(x)) q.push(x); }
    c.add(g, q, ['rx', 'ry', 'rz', 'crz', 'rzz', 'p'].includes(g) ? [r() * 6 - 3] : []);
  }
  return c.toJSON();
}
const dense = (cj) => SV.evolve(cj).state;
const diff = (get, st) => { let d = 0; for (let i = 0; i < st.length / 2; i++) { const a = get(BigInt(i)); d = Math.max(d, Math.hypot(a[0] - st[2 * i], a[1] - st[2 * i + 1])); } return d; };

suite('gate fusion and chain order');
test('fused circuits give the same state (30 random circuits)', () => {
  for (let s = 1; s <= 30; s++) {
    const c = randomCircuit(5, 30, s), f = A.fuseCircuit(c, { maxWires: 2 + (s % 3) });
    const a = dense(c), b = dense(f.circuit);
    for (let i = 0; i < a.length; i++) close(a[i], b[i], 1e-9, `seed ${s}`);
    ok(f.stats.gatesOut <= f.stats.gatesIn);
  }
});
test('compareFusion reports measured work and agreement', () => {
  const r = A.compareFusion(randomCircuit(6, 40, 7));
  ok(r.maxAmplitudeDifference < 1e-9); ok(r.original.workUnits > 0 && r.fused.workUnits > 0);
});
test('chain order: optimal estimate never above left-to-right, product correct', () => {
  const r = rng(3), mk = (m, n) => { const d = new Float64Array(2 * m * n); for (let i = 0; i < m * n; i++) if (r() < 0.4) d[2 * i] = r(); return SparseMatrix.fromDense(d, { rows: m, cols: n }); };
  const res = A.planChain([mk(32, 4), mk(4, 32), mk(32, 2)]);
  ok(res.estimatedTerms <= res.leftToRightTerms + 1e-9); ok(res.maxAbsError < 1e-9);
});

suite('factorised backend');
test('matches dense on random circuits', () => {
  for (let s = 1; s <= 20; s++) { const c = randomCircuit(5, 20, s + 100); const r = A.runFactorised(c, { shots: 0 }); ok(diff(i => r.state.amplitude(i), dense(c)) < 1e-9, `seed ${s}`); }
});
test('200 qubits of independent Bell pairs stay in clusters of 2', () => {
  const c = new Circuit(200, 0, 'pairs');
  for (let q = 0; q < 200; q += 2) c.add('h', q).add('cx', [q, q + 1]);
  c.measureAll();
  const r = A.runFactorised(c.toJSON(), { shots: 20 });
  eq(r.peakCluster, 2);
  for (const k of Object.keys(r.counts)) for (let q = 0; q < 200; q += 2) eq(k[199 - q], k[198 - q]);
});
test('refuses a cluster above the limit', () => {
  const c = new Circuit(30); c.add('h', 0); for (let q = 0; q < 29; q++) c.add('cx', [q, q + 1]);
  throws(() => A.runFactorised(c.toJSON()), /exceeds/);
});

suite('sparse dynamic, noise, pruning');
test('teleportation on the sparse kernel', () => {
  const c = new Circuit(3, 3);
  c.add('x', 0).add('h', 1).add('cx', [1, 2]).add('cx', [0, 1]).add('h', 0).measure(0, 0).measure(1, 1);
  c.add('x', 2, [], { cond: { bits: [1], value: 1 } }).add('z', 2, [], { cond: { bits: [0], value: 1 } }).measure(2, 2);
  const r = A.runSparseTrajectories(c.toJSON(), { shots: 200 });
  for (const k of Object.keys(r.counts)) eq(k[0], '1');
});
test('depolarizing noise on a 60-qubit register produces errors', () => {
  const c = new Circuit(60, 60); c.add('x', 0); c.measure(0, 0);
  const r = A.runSparseTrajectories(c.toJSON(), { shots: 2000, noise: { oneQubit: [{ channel: 'depolarizing', p: 0.2 }] } });
  const zero = (r.counts['0'.repeat(60)] || 0) / 2000;
  ok(zero > 0.05 && zero < 0.25, `error rate ${zero}`);
});
test('pruning is opt-in and reports discarded weight', () => {
  const c = new Circuit(3); c.add('ry', 0, [0.01]).add('h', 1);
  throws(() => A.runPruned(c.toJSON()), /opt-in/);
  const r = A.runPruned(c.toJSON(), { threshold: 1e-3 });
  ok(r.approximate); close(r.discardedWeight, Math.sin(0.005) ** 2, 1e-12); close(r.state.norm2(), 1, 1e-12);
});

suite('observables and gradients');
test('sparse expectation equals dense', () => {
  const obs = { ZZII: 0.5, XIYI: -0.3, IIIZ: 1, YYXX: 0.25 };
  for (let s = 1; s <= 10; s++) { const c = randomCircuit(4, 25, s + 7); close(A.sparseExpectation(c, obs).value, SV.expectation(dense(c), 4, obs), 1e-9); }
});
test('parameter-shift matches finite differences (incl. controlled rotation and expression)', () => {
  const c = new Circuit(2); c.add('ry', 0, ['a']).add('crx', [0, 1], ['b']).add('rz', 1, ['2*a']).add('h', 1);
  const cj = c.toJSON(), obs = { ZZ: 1, IX: 0.4, XI: 0.7 }, p = { a: 0.37, b: 1.1 };
  const g = A.gradient(cj, obs, p);
  const f = (q) => SV.expectation(SV.evolve(Circuit.from(cj).bind(q).toJSON()).state, 2, obs);
  for (const n of ['a', 'b']) close(g.gradient[n], (f({ ...p, [n]: p[n] + 1e-5 }) - f({ ...p, [n]: p[n] - 1e-5 })) / 2e-5, 1e-6, n);
});

suite('routing and fill-in');
test('routes to stabilizer for wide Clifford, matrix/factorised otherwise', () => {
  const g = new Circuit(40, 40); g.add('h', 0); for (let q = 0; q < 39; q++) g.add('cx', [q, q + 1]); g.measureAll();
  eq(A.routeRun(g.toJSON(), { shots: 16 }).backend, 'stabilizer');
  eq(A.routeRun(randomCircuit(5, 20, 4), { shots: 16 }).backend, 'factorised');
});
test('fill-in benchmark marks adversarial rows', () => {
  const r = A.fillInBenchmark({ widths: [4, 8] });
  eq(r.rows.length, 8);
  eq(r.rows.find(x => x.family.startsWith('Hadamard') && x.qubits === 8).support, 256);
  eq(r.rows.find(x => x.family.startsWith('GHZ') && x.qubits === 8).support, 2);
});

suite('exact arithmetic, decision diagrams, recipes');
test('exact Clifford+T matches floating point and keeps norm exactly 1', () => {
  for (let s = 1; s <= 20; s++) {
    const c = randomCircuit(4, 30, s + 50, ['h', 'x', 'y', 'z', 's', 't', 'tdg', 'sdg', 'cx', 'cz', 'swap', 'ccx']);
    const r = A.runExact(c), st = dense(c);
    ok(r.normExactlyOne, `norm seed ${s}`);
    for (const a of r.amplitudes) { const i = Number(a.index); close(a.amplitude[0], st[2 * i], 1e-9); close(a.amplitude[1], st[2 * i + 1], 1e-9); }
  }
});
test('exact backend refuses arbitrary rotations', () => {
  const c = new Circuit(1); c.add('rx', 0, [0.3]); throws(() => A.runExact(c.toJSON()), /not representable|outside/);
});
test('decision diagram matches dense on random circuits', () => {
  for (let s = 1; s <= 25; s++) { const c = randomCircuit(4, 25, s + 300); const r = A.runDecisionDiagram(c); ok(diff(i => r.amplitude(i), dense(c)) < 1e-7, `seed ${s}`); close(r.norm, 1, 1e-7); }
});
test('100-qubit GHZ as a decision diagram uses about 200 nodes', () => {
  const c = new Circuit(100); c.add('h', 0); for (let q = 0; q < 99; q++) c.add('cx', [q, q + 1]);
  const r = A.runDecisionDiagram(c.toJSON(), { shots: 10 });
  ok(r.nodes <= 200, `nodes ${r.nodes}`);
  close(r.amplitude((1n << 100n) - 1n)[0], Math.SQRT1_2, 1e-9);
  for (const k of Object.keys(r.counts)) ok(/^(0+|1+)$/.test(k));
});
test('recipe tokens round-trip and detect tampering', () => {
  const c = randomCircuit(3, 10, 9), t = A.recipeToken(c);
  eq(JSON.stringify(A.openRecipe(t).ops), JSON.stringify(Circuit.from(c).toJSON().ops));
  throws(() => A.openRecipe(t.slice(0, -2) + 'AA'), /integrity/);
});

done();
